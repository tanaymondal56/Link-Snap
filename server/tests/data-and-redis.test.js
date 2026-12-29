import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';

import MasterAdmin from '../models/MasterAdmin.js';
import Session from '../models/Session.js';
import User from '../models/User.js';
import Url from '../models/Url.js';
import Feedback from '../models/Feedback.js';
import Appeal from '../models/Appeal.js';
import RedeemCode from '../models/RedeemCode.js';
import {
    encryptEmailPassword,
    decryptEmailPassword,
} from '../models/Settings.js';
import redisDefault, {
    maskRedisUrl,
    deserialize,
    scanAllWithClient,
    isRedisConfigured,
    connectRedis,
    getRedisClient,
    getRedisDriver,
    checkRedisConnection,
    disconnectRedis,
    redisGet,
    redisSet,
    redisDel,
    redisUnlink,
    redisMGet,
    redisIncr,
    redisGetDel,
    redisScan,
    redisScanAll,
    redisAcquireLock,
    redisReleaseLock,
} from '../config/redis.js';
import cacheDefault, {
    getFromCache,
    setInCache,
    invalidateCache,
    invalidateMultiple,
    clearCache,
    getCacheStats,
    getSubscriptionCache,
    setSubscriptionCache,
    invalidateSubscriptionCache,
    invalidateUserCaches,
} from '../services/cacheService.js';

const hasIndexWithKeys = (schema, expectedKeys) => {
    const expectedEntries = Object.entries(expectedKeys);
    return schema.indexes().some(([fields]) => {
        const entries = Object.entries(fields);
        if (entries.length !== expectedEntries.length) return false;
        return expectedEntries.every(([k, v], idx) => entries[idx][0] === k && entries[idx][1] === v);
    });
};

describe('MasterAdmin Mongoose 9 pre-save hook', () => {
    it('hashes modified password cleanly without calling next()', async () => {
        const admin = new MasterAdmin({
            email: 'root@example.com',
            username: 'rootadmin',
            password: 'SuperSecretPassword!123',
        });

        await MasterAdmin.schema.s.hooks.execPre('save', admin, []);

        assert.notEqual(admin.password, 'SuperSecretPassword!123');
        assert.match(admin.password, /^\$2[aby]\$12\$/);
        assert.equal(await admin.matchPassword('SuperSecretPassword!123'), true);
        assert.equal(await admin.matchPassword('WrongPassword'), false);
    });

    it('skips hashing when password is unmodified without throwing next is not a function', async () => {
        const existingHash = '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
        const admin = new MasterAdmin({
            email: 'root2@example.com',
            username: 'rootadmin2',
            password: existingHash,
        });
        admin.unmarkModified('password');

        await MasterAdmin.schema.s.hooks.execPre('save', admin, []);

        assert.equal(admin.password, existingHash);
    });
});

describe('MongoDB / Mongoose schema index integrity', () => {
    it('Session previousTokenHash index uses partialFilterExpression without illegal sparse:true (Error 67)', () => {
        const matching = Session.schema
            .indexes()
            .filter(([fields]) => Object.prototype.hasOwnProperty.call(fields, 'previousTokenHash'));

        assert.equal(matching.length, 1);
        const [, opts] = matching[0];
        assert.ok(opts.partialFilterExpression, 'expected partialFilterExpression on previousTokenHash');
        assert.notEqual(opts.sparse, true, 'sparse: true must not be combined with partialFilterExpression');
    });

    it('User has single unique+sparse index on subscription.razorpay.orderId (Error 85) and required query indexes', () => {
        const orderIdIndexes = User.schema
            .indexes()
            .filter(([fields]) => Object.prototype.hasOwnProperty.call(fields, 'subscription.razorpay.orderId'));

        assert.equal(orderIdIndexes.length, 1, 'expected exactly one index on subscription.razorpay.orderId');
        const [, opts] = orderIdIndexes[0];
        assert.equal(opts.name, 'razorpay_order_idempotency');
        assert.equal(opts.unique, true);
        assert.equal(opts.sparse, true);

        assert.equal(hasIndexWithKeys(User.schema, { verificationToken: 1 }), true);
        assert.equal(hasIndexWithKeys(User.schema, { resetPasswordToken: 1 }), true);
        assert.equal(
            hasIndexWithKeys(User.schema, { 'subscription.tier': 1, 'subscription.currentPeriodStart': -1 }),
            true
        );
    });

    it('Url, Feedback, and Appeal define required compound indexes', () => {
        assert.equal(hasIndexWithKeys(Url.schema, { isActive: 1, lastCheckedAt: 1 }), true);
        assert.equal(hasIndexWithKeys(Url.schema, { safetyStatus: 1, manualSafetyOverride: 1 }), true);
        assert.equal(
            hasIndexWithKeys(Feedback.schema, { isDeleted: 1, type: 1, status: 1, voteCount: -1, createdAt: -1 }),
            true
        );
        assert.equal(hasIndexWithKeys(Appeal.schema, { userId: 1, bannedAt: 1 }), true);
    });
});

describe('Settings AES-256-GCM + legacy CBC dual-read encryption', () => {
    const valid32ByteKey = '0123456789abcdef0123456789abcdef';

    it('encrypts with AES-256-GCM (gcm: prefix) and round-trips UTF-8 plaintext', () => {
        const prevKey = process.env.ENCRYPTION_KEY;
        const prevEnv = process.env.NODE_ENV;
        try {
            process.env.ENCRYPTION_KEY = valid32ByteKey;
            process.env.NODE_ENV = 'test';

            const secret = 'smtp-app-password-🔐-2026';
            const encrypted = encryptEmailPassword(secret);
            assert.ok(encrypted.startsWith('gcm:'), `expected gcm: prefix, got ${encrypted}`);

            const parts = encrypted.slice(4).split(':');
            assert.equal(parts.length, 3);
            assert.equal(parts[0].length, 24); // 12-byte IV hex
            assert.equal(parts[1].length, 32); // 16-byte auth tag hex

            assert.equal(decryptEmailPassword(encrypted), secret);
        } finally {
            if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
            else process.env.ENCRYPTION_KEY = prevKey;
            if (prevEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevEnv;
        }
    });

    it('decrypts legacy AES-256-CBC ciphertexts cleanly for zero-downtime migration', () => {
        const prevKey = process.env.ENCRYPTION_KEY;
        const prevEnv = process.env.NODE_ENV;
        try {
            process.env.ENCRYPTION_KEY = valid32ByteKey;
            process.env.NODE_ENV = 'test';

            const secret = 'legacy-smtp-password-123';
            const keyBuf = Buffer.from(valid32ByteKey, 'utf8');
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipheriv('aes-256-cbc', keyBuf, iv);
            const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
            const legacyCiphertext = `${iv.toString('hex')}:${ct.toString('hex')}`;

            assert.equal(decryptEmailPassword(legacyCiphertext), secret);
        } finally {
            if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
            else process.env.ENCRYPTION_KEY = prevKey;
            if (prevEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevEnv;
        }
    });

    it('rejects tampered AES-256-GCM ciphertext and returns empty string', () => {
        const prevKey = process.env.ENCRYPTION_KEY;
        const prevEnv = process.env.NODE_ENV;
        try {
            process.env.ENCRYPTION_KEY = valid32ByteKey;
            process.env.NODE_ENV = 'test';

            const encrypted = encryptEmailPassword('super-secret-smtp-pass');
            const [ivHex, tagHex, ctHex] = encrypted.slice(4).split(':');
            const flippedByte = (parseInt(ctHex.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0');
            const tampered = `gcm:${ivHex}:${tagHex}:${flippedByte}${ctHex.slice(2)}`;

            assert.equal(decryptEmailPassword(tampered), '');
        } finally {
            if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
            else process.env.ENCRYPTION_KEY = prevKey;
            if (prevEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevEnv;
        }
    });

    it('fails fast in production when ENCRYPTION_KEY is missing or not 32 UTF-8 bytes', () => {
        const prevKey = process.env.ENCRYPTION_KEY;
        const prevEnv = process.env.NODE_ENV;
        try {
            process.env.NODE_ENV = 'production';
            delete process.env.ENCRYPTION_KEY;
            assert.throws(() => encryptEmailPassword('secret'), /ENCRYPTION_KEY/);

            process.env.ENCRYPTION_KEY = 'too-short-key';
            assert.throws(() => encryptEmailPassword('secret'), /ENCRYPTION_KEY/);
        } finally {
            if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
            else process.env.ENCRYPTION_KEY = prevKey;
            if (prevEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevEnv;
        }
    });
});

describe('RedeemCode atomic single-use per user guard', () => {
    it('includes atomic usedBy.user $ne userId filter in findOneAndUpdate', async () => {
        const origFindOneAndUpdate = RedeemCode.findOneAndUpdate;
        const userId = new mongoose.Types.ObjectId();
        let capturedFilter = null;

        RedeemCode.findOneAndUpdate = async (filter) => {
            capturedFilter = filter;
            return { code: 'SAVE50', usedCount: 1 };
        };

        try {
            const doc = await RedeemCode.redeem('save50', userId);
            assert.equal(doc.code, 'SAVE50');
            assert.equal(capturedFilter.code, 'SAVE50');
            assert.deepEqual(capturedFilter['usedBy.user'], { $ne: userId });
        } finally {
            RedeemCode.findOneAndUpdate = origFindOneAndUpdate;
        }
    });

    it('throws clear duplicate-use error when same user retries an active multi-use code', async () => {
        const origFindOneAndUpdate = RedeemCode.findOneAndUpdate;
        const origFindOne = RedeemCode.findOne;
        const userId = new mongoose.Types.ObjectId();

        RedeemCode.findOneAndUpdate = async () => null;
        RedeemCode.findOne = async () => ({
            code: 'MULTI10',
            isActive: true,
            expiresAt: null,
            maxUses: 10,
            usedCount: 1,
            usedBy: [{ user: userId }],
        });

        try {
            await assert.rejects(
                () => RedeemCode.redeem('MULTI10', userId),
                /already used this code/
            );
        } finally {
            RedeemCode.findOneAndUpdate = origFindOneAndUpdate;
            RedeemCode.findOne = origFindOne;
        }
    });
});

describe('Redis helpers & export contracts', () => {
    it('maskRedisUrl redacts embedded credentials while preserving host/port/db', () => {
        assert.equal(maskRedisUrl('redis://:secretPass@127.0.0.1:6379'), 'redis://:***@127.0.0.1:6379');
        assert.equal(
            maskRedisUrl('rediss://default:p%40ssword!@redis.upstash.io:6379/2'),
            'rediss://***:***@redis.upstash.io:6379/2'
        );
        assert.equal(maskRedisUrl('redis://127.0.0.1:6379'), 'redis://127.0.0.1:6379');
        assert.equal(maskRedisUrl(''), '');
    });

    it('scanAllWithClient terminates on ioredis string "0" cursors and deduplicates keys', async () => {
        const pages = [
            ['12', ['ls:url:a', 'ls:url:b']],
            ['42', ['ls:url:b', 'ls:url:c']],
            ['0', ['ls:url:d']],
        ];
        let calls = 0;
        const mockScan = async (cursor) => {
            const page = pages[calls++];
            assert.ok(cursor === '0' || cursor === '12' || cursor === '42');
            return page;
        };

        const keys = await scanAllWithClient(mockScan, 'ls:url:*', 100);
        assert.equal(calls, 3);
        assert.deepEqual(keys, ['ls:url:a', 'ls:url:b', 'ls:url:c', 'ls:url:d']);
    });

    it('scanAllWithClient terminates immediately when first call returns string "0"', async () => {
        let calls = 0;
        const mockScan = async () => {
            calls++;
            return ['0', ['ls:sub:1']];
        };

        const keys = await scanAllWithClient(mockScan, 'ls:sub:*', 100);
        assert.equal(calls, 1);
        assert.deepEqual(keys, ['ls:sub:1']);
    });

    it('deserialize preserves numeric/null strings while parsing booleans, objects, and arrays', () => {
        assert.strictEqual(deserialize('123456'), '123456');
        assert.strictEqual(deserialize('012345'), '012345');
        assert.strictEqual(deserialize('null'), 'null');
        assert.strictEqual(deserialize('gzip:H4sIAAAAAAAA'), 'gzip:H4sIAAAAAAAA');
        assert.strictEqual(deserialize('true'), true);
        assert.strictEqual(deserialize('false'), false);
        assert.deepEqual(deserialize('{"tier":"pro","active":true}'), { tier: 'pro', active: true });
        assert.deepEqual(deserialize('[1,"two",false]'), [1, 'two', false]);
        assert.strictEqual(deserialize('{not valid json}'), '{not valid json}');
        assert.strictEqual(deserialize(null), null);
    });

    it('exports all backward-compatible and cross-agent contract helpers from redis.js and cacheService.js', () => {
        const redisExports = [
            isRedisConfigured, connectRedis, getRedisClient, getRedisDriver,
            checkRedisConnection, disconnectRedis, redisGet, redisSet, redisDel,
            redisUnlink, redisMGet, redisIncr, redisGetDel, redisScan, redisScanAll,
            redisAcquireLock, redisReleaseLock, maskRedisUrl, deserialize, scanAllWithClient,
        ];
        for (const fn of redisExports) {
            assert.equal(typeof fn, 'function');
        }
        assert.equal(typeof redisDefault.acquireLock, 'function');
        assert.equal(typeof redisDefault.releaseLock, 'function');
        assert.equal(typeof redisDefault.safeScanAll, 'function');
        assert.equal(typeof redisDefault.safeUnlink, 'function');
        assert.equal(typeof redisDefault.safeMGet, 'function');

        const cacheExports = [
            getFromCache, setInCache, invalidateCache, invalidateMultiple,
            clearCache, getCacheStats, getSubscriptionCache, setSubscriptionCache,
            invalidateSubscriptionCache, invalidateUserCaches,
        ];
        for (const fn of cacheExports) {
            assert.equal(typeof fn, 'function');
        }
        assert.equal(typeof cacheDefault.invalidateUserCaches, 'function');
        assert.equal(typeof cacheDefault.invalidateSubscription, 'function');
        assert.equal(typeof cacheDefault.applyJitter, 'function');
        assert.equal(typeof cacheDefault.coalesceInflight, 'function');
        assert.equal(typeof cacheDefault.setNegative, 'function');
    });
});

describe('Cache stampede, penetration & avalanche guards', () => {
    it('applyJitter bounds TTL within expected ±jitterFactor range and >= 1', () => {
        for (let i = 0; i < 50; i++) {
            const ttl = cacheDefault.applyJitter(600, 0.15);
            assert.ok(ttl >= 510 && ttl <= 690, `expected 510..690, got ${ttl}`);
        }
        assert.equal(cacheDefault.applyJitter(0), 1);
        assert.equal(cacheDefault.applyJitter(-10), 1);
    });

    it('coalesceInflight deduplicates concurrent calls for the same key and cleans up after resolution', async () => {
        const map = new Map();
        let invocations = 0;
        const loader = async () => {
            invocations++;
            await new Promise((r) => setTimeout(r, 15));
            return { value: 'shared-result' };
        };

        const results = await Promise.all([
            cacheDefault.coalesceInflight(map, 'hot-key', loader),
            cacheDefault.coalesceInflight(map, 'hot-key', loader),
            cacheDefault.coalesceInflight(map, 'hot-key', loader),
        ]);

        assert.equal(invocations, 1);
        assert.equal(map.size, 0);
        for (const r of results) {
            assert.deepEqual(r, { value: 'shared-result' });
        }
    });

    it('setNegative stores a __notFound sentinel in fallback cache that invalidateCache clears', async () => {
        await cacheDefault.setNegative('missing-slug-xyz', 60);
        const cached = await getFromCache('missing-slug-xyz');
        assert.deepEqual(cached, { __notFound: true });

        await invalidateCache('missing-slug-xyz');
        const afterInvalidate = await getFromCache('missing-slug-xyz');
        assert.equal(afterInvalidate, null);
    });
});
