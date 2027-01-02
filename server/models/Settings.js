import mongoose from 'mongoose';
import crypto from 'node:crypto';
import '../config/env.js';
import logger from '../utils/logger.js';

// Ensure environment variables are loaded
// This is needed because ES module imports are hoisted

// Dev-only fallback key (NEVER permitted when NODE_ENV === 'production')
const DEV_FALLBACK_KEY = 'default-32-char-encryption-key!';
const GCM_PREFIX = 'gcm:';
const GCM_IV_LENGTH = 12;
const GCM_AUTH_TAG_LENGTH = 16;

let keyWarningLogged = false;

const getKeyBuffer = () => {
    const rawEnvKey = process.env.ENCRYPTION_KEY?.trim();

    if (!rawEnvKey) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error('ENCRYPTION_KEY environment variable is required in production');
        }
        if (!keyWarningLogged) {
            keyWarningLogged = true;
            logger.warn('[Settings] ENCRYPTION_KEY is not set; using development fallback key.');
        }
        const fallbackBuf = Buffer.alloc(32);
        Buffer.from(DEV_FALLBACK_KEY, 'utf8').copy(fallbackBuf);
        return fallbackBuf;
    }

    const byteLen = Buffer.byteLength(rawEnvKey, 'utf8');
    if (byteLen !== 32) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error(`ENCRYPTION_KEY must be exactly 32 UTF-8 bytes in production (got ${byteLen})`);
        }
        if (!keyWarningLogged) {
            keyWarningLogged = true;
            logger.warn(`[Settings] ENCRYPTION_KEY should be exactly 32 UTF-8 bytes (got ${byteLen}); padding/truncating for non-production use.`);
        }
    }

    const keyBuffer = Buffer.alloc(32);
    Buffer.from(rawEnvKey, 'utf8').copy(keyBuffer);
    return keyBuffer;
};

// Fail fast at startup in production if ENCRYPTION_KEY is missing or malformed
if (process.env.NODE_ENV === 'production') {
    getKeyBuffer();
}

// Encrypt using authenticated AES-256-GCM: "gcm:<ivHex>:<authTagHex>:<ciphertextHex>"
const encrypt = (text) => {
    if (!text) return '';
    try {
        const keyBuffer = getKeyBuffer();
        const iv = crypto.randomBytes(GCM_IV_LENGTH);
        const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv, {
            authTagLength: GCM_AUTH_TAG_LENGTH,
        });
        const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
        const authTag = cipher.getAuthTag();
        return `${GCM_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
    } catch (error) {
        logger.error(`[Settings] Encryption error: ${error.message}`);
        throw new Error('Failed to encrypt data. Check ENCRYPTION_KEY configuration.', { cause: error });
    }
};

// Dual-read decryptor: supports modern AES-256-GCM ("gcm:iv:tag:ct") and legacy AES-256-CBC ("iv:ct")
const decrypt = (text) => {
    if (!text || typeof text !== 'string') return '';
    try {
        const keyBuffer = getKeyBuffer();

        if (text.startsWith(GCM_PREFIX)) {
            const parts = text.slice(GCM_PREFIX.length).split(':');
            if (parts.length !== 3) {
                throw new Error('Malformed AES-256-GCM ciphertext');
            }
            const [ivHex, tagHex, ctHex] = parts;
            const iv = Buffer.from(ivHex, 'hex');
            const authTag = Buffer.from(tagHex, 'hex');
            const encryptedText = Buffer.from(ctHex, 'hex');
            const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, iv, {
                authTagLength: GCM_AUTH_TAG_LENGTH,
            });
            decipher.setAuthTag(authTag);
            const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
            return decrypted.toString('utf8');
        }

        // Legacy AES-256-CBC fallback ("<16-byte-iv-hex>:<ciphertext-hex>")
        const textParts = text.split(':');
        const iv = Buffer.from(textParts.shift(), 'hex');
        const encryptedText = Buffer.from(textParts.join(':'), 'hex');
        const decipher = crypto.createDecipheriv('aes-256-cbc', keyBuffer, iv);
        const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
        return decrypted.toString('utf8');
    } catch (error) {
        logger.error(`[Settings] Decryption error: ${error.message}`);
        return '';
    }
};

const settingsSchema = new mongoose.Schema({
    requireEmailVerification: {
        type: Boolean,
        default: true,
    },
    emailProvider: {
        type: String,
        default: 'gmail',
        enum: ['gmail', 'outlook', 'yahoo', 'smtp'],
    },
    emailUsername: {
        type: String,
        default: '',
    },
    emailPassword: {
        type: String,
        default: '',
    },
    // Custom SMTP settings
    smtpHost: {
        type: String,
        default: '',
    },
    smtpPort: {
        type: Number,
        default: 587,
    },
    smtpSecure: {
        type: Boolean,
        default: false, // true for 465, false for other ports
    },
    emailConfigured: {
        type: Boolean,
        default: false,
    },
    // Safe Browsing Configuration
    safeBrowsingEnabled: {
        type: Boolean,
        default: false, // Disabled by default until API key is provided
    },
    safeBrowsingAutoCheck: {
        type: Boolean,
        default: true, // Auto-check new links immediately
    },
    // Cloudflare Turnstile for Anonymous Link Shortening (disabled by default)
    turnstileAnonEnabled: {
        type: Boolean,
        default: false,
    },
    // Remote Client Cache Epoch — incremented by admins to force all browsers & PWAs
    // to clear Service Workers + Cache Storage and pull the latest frontend build.
    clientCacheEpoch: {
        type: Number,
        default: 1,
    },
    clientCacheEpochUpdatedAt: {
        type: Date,
        default: null,
    },
}, { timestamps: true });

// Pre-save hook to encrypt password and set emailConfigured
settingsSchema.pre('save', async function () {
    if (this.emailUsername && this.emailPassword) {
        this.emailConfigured = true;
    } else {
        this.emailConfigured = false;
    }

    // Encrypt password if modified and strictly if it has a value
    // We trust isModified to tell us if it's a new plaintext password
    if (this.isModified('emailPassword') && this.emailPassword) {
        this.emailPassword = encrypt(this.emailPassword);
    }
});

// Method to get decrypted password
settingsSchema.methods.getDecryptedPassword = function () {
    return decrypt(this.emailPassword);
};

const Settings = mongoose.model('Settings', settingsSchema);

export const encryptEmailPassword = encrypt;
export const decryptEmailPassword = decrypt;
export default Settings;
