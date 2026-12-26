// Load environment variables first
// This file should be imported before anything else
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Get the directory of this file to ensure .env is found correctly
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Try to load .env from server directory first, then from root
const serverEnvPath = path.resolve(__dirname, '../.env');
const rootEnvPath = path.resolve(__dirname, '../../.env');

// Try server/.env first, then root/.env
const envResult = dotenv.config({ path: serverEnvPath, quiet: true, fast: true });
if (envResult.error) {
  dotenv.config({ path: rootEnvPath, quiet: true, fast: true });
}

// Define required environment variables for each category
const CRITICAL_VARS = [
  'MONGO_URI',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ENCRYPTION_KEY',
  'SESSION_SECRET',
];

const IMPORTANT_VARS = [
  'NODE_ENV',
  'PORT',
  'LEMONSQUEEZY_API_KEY',
  'LEMONSQUEEZY_STORE_ID',
  'LEMONSQUEEZY_WEBHOOK_SECRET',
  'LEMONSQUEEZY_PRO_MONTHLY_VARIANT_ID',
  'LEMONSQUEEZY_PRO_YEARLY_VARIANT_ID',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'CLIENT_URL',
];

// eslint-disable-next-line no-unused-vars -- Kept for reference/documentation
const OPTIONAL_VARS = [
  'CLIENT_URL',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'EMAIL_FROM',
  'SUPPORT_EMAIL',
  // Redis — Upstash serverless Redis (required for K8s horizontal scaling)
  // Get these from your Upstash console: https://console.upstash.com
  'REDIS_URL',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  // K8s: set to 'true' to skip versionSync.js filesystem writes in containers
  'K8S_DISABLE_VERSION_SYNC',
];

// Validate environment variables on startup
const validateEnvVars = () => {
  const missing = [];
  const warnings = [];

  // Check critical variables (server won't function without these)
  for (const varName of CRITICAL_VARS) {
    if (!process.env[varName]) {
      missing.push(varName);
    }
  }

  // ── Secret strength validation ─────────────────────────────────────
  // Presence alone is not enough: placeholder or short secrets must never boot
  // in production, otherwise tokens are forgeable by anyone who guesses them.
  const SECRET_MIN_LENGTH = 32;
  const secretChecks = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'SESSION_SECRET'];
  for (const name of secretChecks) {
    const value = process.env[name];
    if (!value) continue; // already captured by the missing check above
    if (value.toLowerCase().startsWith('change_this')) {
      console.error(`❌ [ENV ERROR] ${name} is still set to a PLACEHOLDER value. Generate a real secret: openssl rand -base64 48`);
      if (process.env.NODE_ENV === 'production') process.exit(1);
      warnings.push(`${name} (placeholder value)`);
    } else if (value.length < SECRET_MIN_LENGTH) {
      console.error(`❌ [ENV ERROR] ${name} must be at least ${SECRET_MIN_LENGTH} characters (got ${value.length}). Generate one: openssl rand -base64 48`);
      if (process.env.NODE_ENV === 'production') process.exit(1);
      warnings.push(`${name} (too short)`);
    }
  }

  // Check important variables (warn but continue)
  for (const varName of IMPORTANT_VARS) {
    if (!process.env[varName]) {
      warnings.push(varName);
    }
  }

  // Validate ENCRYPTION_KEY is exactly 32 UTF-8 bytes if provided.
  // Missing ENCRYPTION_KEY is fatal in production — without it SMTP credentials
  // could not be safely encrypted at rest.
  if (process.env.ENCRYPTION_KEY) {
    const trimmedKey = process.env.ENCRYPTION_KEY.trim();
    const keyByteLength = Buffer.byteLength(trimmedKey, 'utf8');
    if (keyByteLength !== 32) {
      console.error(`❌ [ENV ERROR] ENCRYPTION_KEY must be exactly 32 UTF-8 bytes (got ${keyByteLength} bytes)`);
      if (process.env.NODE_ENV === 'production') {
        process.exit(1);
      }
    }
  }

  // Log warnings
  if (warnings.length > 0) {
    console.warn(`⚠️  [ENV WARNING] Missing recommended variables: ${warnings.join(', ')}`);
  }

  // Handle missing critical variables
  if (missing.length > 0) {
    console.error(`❌ [ENV ERROR] Missing critical environment variables: ${missing.join(', ')}`);
    
    if (process.env.NODE_ENV === 'production') {
      process.exit(1);
    }
  } else {
    console.log('✅ [ENV] All critical environment variables loaded successfully');
  }
};

// Run validation
validateEnvVars();

export default process.env;
