import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import mongoose from 'mongoose';
import Session from '../models/Session.js';
import { safeCompare } from '../utils/cryptoUtils.js';
import { decodeSearchHashesResponse, readVarint } from '../utils/protoDecoder.js';
import { mongoSanitize } from '../middleware/sanitizer.js';
import { frontendGate } from '../middleware/frontendGate.js';
import { ipWhitelist } from '../middleware/ipWhitelist.js';
import { validateUrlSecurity } from '../utils/urlSecurity.js';
import { hashOtp } from '../controllers/authController.js';
import { createInterstitialConfirmToken, verifyInterstitialConfirmToken } from '../controllers/redirectController.js';
import { extractReferrerHost } from '../services/analyticsService.js';
import { safeCsvCell, parseAnalyticsDateRange } from '../controllers/analyticsController.js';
import { resolveLemonSqueezyVariant } from '../controllers/webhookProcessor.js';
import { verifyTurnstileToken } from '../utils/turnstile.js';
import { getRealUserIP } from '../middleware/strictProxyGate.js';
import { isCloudflareEgressIP } from '../utils/ipUtils.js';
import Url from '../models/Url.js';
import Settings from '../models/Settings.js';

describe('cryptoUtils.safeCompare', () => {
  it('returns true for identical non-empty strings', () => {
    assert.equal(safeCompare('super-secret-token-123', 'super-secret-token-123'), true);
  });

  it('returns false for different strings of same or different lengths', () => {
    assert.equal(safeCompare('secret-a', 'secret-b'), false);
    assert.equal(safeCompare('short', 'much-longer-secret'), false);
  });

  it('returns false for empty or non-string inputs', () => {
    assert.equal(safeCompare('', ''), false);
    assert.equal(safeCompare(null, 'abc'), false);
    assert.equal(safeCompare(undefined, undefined), false);
    assert.equal(safeCompare(123, '123'), false);
  });
});

describe('protoDecoder varint overflow & bounds safety', () => {
  it('decodes unsigned varints > 2^31 without signed 32-bit overflow', () => {
    // 0x80000000 (2147483648) encoded as protobuf varint: 0x80 0x80 0x80 0x80 0x08
    const buf = Buffer.from([0x80, 0x80, 0x80, 0x80, 0x08]);
    const { value, valueBigInt, newOffset } = readVarint(buf, 0);
    assert.equal(valueBigInt, 2147483648n);
    assert.equal(value, 2147483648);
    assert.equal(newOffset, 5);
  });

  it('terminates immediately on malicious negative-overflow length-delimited payload (no DoS loop)', () => {
    // Field 1, wire type 2 (tag = 0x0a), followed by varint 0x80000000 (would overflow to -2147483648 in 32-bit JS)
    const malicious = Buffer.from([0x0a, 0x80, 0x80, 0x80, 0x80, 0x08, 0x41, 0x42]);
    const start = Date.now();
    const res = decodeSearchHashesResponse(malicious);
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 500, `Decoder took too long (${elapsed}ms)`);
    assert.deepEqual(res.fullHashes, []);
    assert.ok(res.cacheDurationSeconds >= 60);
  });

  it('skips wire types 1 (64-bit) and 5 (32-bit) and decodes valid cacheDuration', () => {
    // Field 9 wire type 5 (tag = (9<<3)|5 = 0x4d) + 4 bytes
    // Field 10 wire type 1 (tag = (10<<3)|1 = 0x51) + 8 bytes
    // Field 2 wire type 2 (cache_duration, tag = 0x12), len = 3, inner field 1 varint 600 (0x08, 0xd8, 0x04)
    const buf = Buffer.from([
      0x4d, 0x01, 0x02, 0x03, 0x04,
      0x51, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
      0x12, 0x03, 0x08, 0xd8, 0x04,
    ]);
    const res = decodeSearchHashesResponse(buf);
    assert.equal(res.cacheDurationSeconds, 600);
  });
});

describe('mongoSanitize with Express 5 prototype req.query getter', () => {
  it('sanitizes req.query even when req.query is a prototype getter returning a fresh object each read', () => {
    const rawQuery = () => ({
      search: '$ne',
      '$where': '1==1',
      'nested.dot': 'bad',
      filter: { $gt: '', ok: 'yes' },
      safe: 'hello',
    });

    const proto = {};
    Object.defineProperty(proto, 'query', {
      get() {
        return rawQuery();
      },
      configurable: true,
      enumerable: true,
    });

    const req = Object.create(proto);
    req.body = { email: 'user@example.com', $set: { role: 'admin' }, __proto__: { polluted: true } };
    req.params = { id: 'abc', $gt: 'x' };

    let nextCalled = false;
    mongoSanitize(req, {}, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(req.query.safe, 'hello');
    assert.equal(req.query.search, 'ne');
    assert.equal(req.query['$where'], undefined);
    assert.equal(req.query['nested.dot'], undefined);
    assert.deepEqual(req.query.filter, { ok: 'yes' });
    // Subsequent read must still return the sanitized object, not the raw prototype getter
    assert.equal(req.query['$where'], undefined);
    assert.equal(req.body.$set, undefined);
    assert.equal(req.body.email, 'user@example.com');
  });
});

describe('frontendGate exemption and spoof rejection', () => {
  const prevEnv = {};

  beforeEach(() => {
    prevEnv.NODE_ENV = process.env.NODE_ENV;
    prevEnv.BFF_SECRET = process.env.BFF_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.BFF_SECRET = 'test-bff-secret-value';
  });

  afterEach(() => {
    process.env.NODE_ENV = prevEnv.NODE_ENV;
    if (prevEnv.BFF_SECRET === undefined) delete process.env.BFF_SECRET;
    else process.env.BFF_SECRET = prevEnv.BFF_SECRET;
  });

  const runGate = (reqOverrides) => {
    let statusCode = 200;
    let body = null;
    let nextCalled = false;
    const req = {
      method: 'POST',
      path: '/url/shorten',
      originalUrl: '/api/url/shorten',
      headers: {},
      ...reqOverrides,
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(data) { body = data; return this; },
    };
    frontendGate(req, res, () => { nextCalled = true; });
    return { statusCode, body, nextCalled };
  };

  it('exempts /api/webhooks/razorpay even when mounted at /api (req.path stripped)', () => {
    const result = runGate({
      method: 'POST',
      path: '/webhooks/razorpay',
      originalUrl: '/api/webhooks/razorpay?retry=1',
      headers: { 'user-agent': 'Razorpay-Webhook/1.0' },
    });
    assert.equal(result.nextCalled, true);
  });

  it('rejects spoofed x-linksnap-bff: true and bare cf-access-client-id without cryptographic secret', () => {
    const spoofBff = runGate({
      headers: {
        'x-linksnap-bff': 'true',
        'user-agent': 'Mozilla/5.0 Chrome/130.0',
      },
    });
    assert.equal(spoofBff.nextCalled, false);
    assert.equal(spoofBff.statusCode, 403);

    const spoofCfId = runGate({
      headers: {
        'cf-access-client-id': 'arbitrary-fake-id',
        'user-agent': 'curl/8.7.1',
      },
    });
    assert.equal(spoofCfId.nextCalled, false);
    assert.equal(spoofCfId.statusCode, 403);
  });

  it('allows valid BFF_SECRET, CF-Access-Jwt-Assertion, and legitimate direct CF Pages browser requests', () => {
    const validSecret = runGate({
      headers: {
        'x-linksnap-bff-secret': 'test-bff-secret-value',
        'user-agent': 'Mozilla/5.0',
      },
    });
    assert.equal(validSecret.nextCalled, true);

    const validCfJwt = runGate({
      headers: {
        'cf-access-jwt-assertion': 'eyJhbGciOiJSUzI1NiJ9.payload.sig',
        'user-agent': 'Mozilla/5.0',
      },
    });
    assert.equal(validCfJwt.nextCalled, true);

    const directPagesBrowser = runGate({
      headers: {
        origin: 'https://lksnp.qzz.io',
        'sec-fetch-site': 'same-origin',
        'x-linksnap-client': 'web-app',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36',
      },
    });
    assert.equal(directPagesBrowser.nextCalled, true);
  });
});

describe('ipWhitelist untrusted-socket spoofing rejection', () => {
  const runWhitelist = async (reqOverrides) => {
    let statusCode = 200;
    let body = null;
    let nextCalled = false;
    const req = {
      headers: {},
      cookies: {},
      socket: { remoteAddress: '203.0.113.50' },
      ...reqOverrides,
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(data) { body = data; return this; },
    };
    await ipWhitelist(req, res, () => { nextCalled = true; });
    return { statusCode, body, nextCalled, isWhitelistedIP: req.isWhitelistedIP };
  };

  it('rejects untrusted socket spoofing CF-Connecting-IP: 127.0.0.1 and CF-Visitor-IP: 127.0.0.1', async () => {
    const res1 = await runWhitelist({
      socket: { remoteAddress: '203.0.113.50' },
      headers: { 'cf-connecting-ip': '127.0.0.1' },
    });
    assert.equal(res1.nextCalled, false);
    assert.equal(res1.statusCode, 404);
    assert.equal(res1.isWhitelistedIP, false);

    const res2 = await runWhitelist({
      socket: { remoteAddress: '203.0.113.50' },
      headers: { 'cf-visitor-ip': '127.0.0.1' },
    });
    assert.equal(res2.nextCalled, false);
    assert.equal(res2.statusCode, 404);
  });

  it('does not grant localhost bypass to a remote client forwarded via K8s pod subnet with spoofed 127.0.0.1', async () => {
    const res = await runWhitelist({
      socket: { remoteAddress: '10.42.0.15' },
      headers: { 'cf-visitor-ip': '127.0.0.1' },
    });
    assert.equal(res.nextCalled, false);
    assert.equal(res.statusCode, 404);
  });

  it('allows direct loopback connections without forwarded headers', async () => {
    const res = await runWhitelist({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
    });
    assert.equal(res.nextCalled, true);
    assert.equal(res.isWhitelistedIP, true);
  });
});

describe('hashOtp, urlSecurity & interstitial confirmation tokens', () => {
  it('hashes OTP deterministically using SHA-256 and never matches raw plaintext', () => {
    const otp = '482910';
    const digest = hashOtp(otp);
    const expected = crypto.createHash('sha256').update(otp).digest('hex');
    assert.equal(digest.length, 64);
    assert.equal(digest, expected);
    assert.notEqual(digest, otp);
    assert.equal(safeCompare(hashOtp(otp), digest), true);
  });

  it('blocks Tailscale/CGNAT 100.64.0.0/10 and single-label K8s hostnames in validateUrlSecurity', () => {
    assert.equal(validateUrlSecurity('http://100.64.0.1/internal').valid, false);
    assert.equal(validateUrlSecurity('http://100.127.255.254/admin').valid, false);
    assert.equal(validateUrlSecurity('http://redis/').valid, false);
    assert.equal(validateUrlSecurity('http://linksnap-backend.linksnap.svc/health').valid, false);
    assert.equal(validateUrlSecurity('https://example.com/path').valid, true);
  });

  it('rejects static ?confirmed=1 and verifies short-lived HMAC interstitial tokens bound to shortId', () => {
    assert.equal(verifyInterstitialConfirmToken('abc123', '1'), false);
    const token = createInterstitialConfirmToken('abc123');
    assert.equal(verifyInterstitialConfirmToken('abc123', token), true);
    assert.equal(verifyInterstitialConfirmToken('other999', token), false);
    const expired = createInterstitialConfirmToken('abc123', Math.floor(Date.now() / 1000) - 10);
    assert.equal(verifyInterstitialConfirmToken('abc123', expired), false);
  });

  it('casts DBSC atomic registration filter without sanitizeFilter CastError', () => {
    const indexSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    assert.doesNotMatch(indexSrc, /^\s*mongoose\.set\(['"]sanitizeFilter['"]\s*,\s*true\)/m);

    const query = Session.findOneAndUpdate(
      {
        _id: new mongoose.Types.ObjectId(),
        dbscChallenge: 'nonce-123',
        $or: [{ dbscPublicKeyJwk: null }, { dbscPublicKeyJwk: { $exists: false } }],
        dbscEnforced: { $ne: true },
      },
      { $set: { dbscEnforced: true } },
      { returnDocument: 'after' }
    );
    query._castConditions();
    assert.equal(query.error(), undefined);
    assert.deepEqual(query.getFilter().dbscEnforced, { $ne: true });
    assert.deepEqual(query.getFilter().$or[1], { dbscPublicKeyJwk: { $exists: false } });
  });
});

describe('Track 3 analytics, CSV, variant mapping & date-range guards', () => {
  it('sanitizes referrer URLs to hostname-only and strips query tokens / non-http protocols', () => {
    assert.equal(extractReferrerHost('https://www.Example.COM/path/secret?token=abc123#frag'), 'example.com');
    assert.equal(extractReferrerHost('http://sub.reddit.com/r/node?utm_source=x'), 'sub.reddit.com');
    assert.equal(extractReferrerHost('javascript:alert(1)'), 'direct');
    assert.equal(extractReferrerHost('not-a-valid-url'), 'direct');
    assert.equal(extractReferrerHost(''), 'direct');
    assert.equal(extractReferrerHost(null), 'direct');
    const longHost = `https://${'a'.repeat(150)}.example.com/path`;
    assert.ok(extractReferrerHost(longHost).length <= 120);
  });

  it('neutralizes CWE-1236 CSV formula prefixes and quotes embedded commas/quotes', () => {
    assert.equal(safeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
    assert.equal(safeCsvCell('+1+1'), `"'${'+1+1'}"`);
    assert.equal(safeCsvCell('-1+2'), `"'${'-1+2'}"`);
    assert.equal(safeCsvCell('@SUM(A1:A5)'), `"'@SUM(A1:A5)"`);
    assert.equal(safeCsvCell('\tpayload'), `"'\tpayload"`);
    assert.equal(safeCsvCell('\rpayload'), `"'\rpayload"`);
    assert.equal(safeCsvCell('hello, "world"'), '"hello, ""world"""');
    assert.equal(safeCsvCell(null), '""');
  });

  it('maps Business & Pro LemonSqueezy variants and never falsely matches undefined env vars', () => {
    const emptyEnv = {};
    assert.deepEqual(resolveLemonSqueezyVariant(undefined, emptyEnv), { tier: 'free', cycle: 'monthly' });
    assert.deepEqual(resolveLemonSqueezyVariant(null, emptyEnv), { tier: 'free', cycle: 'monthly' });
    assert.deepEqual(resolveLemonSqueezyVariant('', emptyEnv), { tier: 'free', cycle: 'monthly' });
    assert.deepEqual(resolveLemonSqueezyVariant('undefined', emptyEnv), { tier: 'free', cycle: 'monthly' });

    const env = {
      LEMONSQUEEZY_PRO_MONTHLY_VARIANT_ID: '101',
      LEMONSQUEEZY_PRO_YEARLY_VARIANT_ID: '102',
      LEMONSQUEEZY_PRO_ONETIME_VARIANT_ID: '103',
      LEMONSQUEEZY_BUSINESS_MONTHLY_VARIANT_ID: '201',
      LEMONSQUEEZY_BUSINESS_YEARLY_VARIANT_ID: '202',
      LEMONSQUEEZY_BUSINESS_ONETIME_VARIANT_ID: '203',
    };
    assert.deepEqual(resolveLemonSqueezyVariant('101', env), { tier: 'pro', cycle: 'monthly' });
    assert.deepEqual(resolveLemonSqueezyVariant('201', env), { tier: 'business', cycle: 'monthly' });
    assert.deepEqual(resolveLemonSqueezyVariant('202', env), { tier: 'business', cycle: 'yearly' });
    assert.deepEqual(resolveLemonSqueezyVariant('203', env), { tier: 'business', cycle: 'one_time' });
    assert.deepEqual(resolveLemonSqueezyVariant('999', env), { tier: 'free', cycle: 'monthly' });
  });

  it('bounds analytics date ranges strictly within tier retention and ignores invalid dates', () => {
    const now = new Date('2026-12-26T12:00:00.000Z');
    const retention7d = new Date('2026-12-19T12:00:00.000Z');

    // Requesting 90d cannot escape 7d retention clamp
    const clamped = parseAnalyticsDateRange({ range: '90d', retentionDate: retention7d, now });
    assert.equal(clamped.normalizedRange, '90d');
    assert.equal(clamped.startDate.toISOString(), retention7d.toISOString());

    // Requesting 24h narrows inside 7d retention
    const dayRange = parseAnalyticsDateRange({ range: '24h', retentionDate: retention7d, now });
    assert.equal(dayRange.startDate.toISOString(), '2026-12-25T12:00:00.000Z');

    // Valid custom from/to within retention
    const custom = parseAnalyticsDateRange({
      range: 'all',
      from: '2026-12-21T00:00:00.000Z',
      to: '2026-12-25T00:00:00.000Z',
      retentionDate: retention7d,
      now,
    });
    assert.equal(custom.startDate.toISOString(), '2026-12-21T00:00:00.000Z');
    assert.equal(custom.endDate.toISOString(), '2026-12-25T00:00:00.000Z');

    // Invalid range & invalid dates fall back safely; inverted to < from is dropped
    const malformed = parseAnalyticsDateRange({
      range: '999y',
      from: 'not-a-date',
      to: '2026-12-01T00:00:00.000Z',
      retentionDate: retention7d,
      now,
    });
    assert.equal(malformed.normalizedRange, 'all');
    assert.equal(malformed.startDate.toISOString(), retention7d.toISOString());
    assert.equal(malformed.endDate, null);
  });
});

describe('Phase 3 Cloudflare Turnstile verification & Url.qrCode cleanup', () => {
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;

  beforeEach(() => {
    process.env.TURNSTILE_SECRET_KEY = 'test-turnstile-secret';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevSecret;
  });

  it('verifies a valid Turnstile token via form-urlencoded siteverify POST', async () => {
    let capturedUrl = null;
    let capturedInit = null;
    const mockFetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    };

    const result = await verifyTurnstileToken('valid-token-xyz', '203.0.113.10', mockFetch);
    assert.equal(result.success, true);
    assert.deepEqual(result.errorCodes, []);
    assert.equal(capturedUrl, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(capturedInit.method, 'POST');
    assert.equal(capturedInit.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const bodyParams = new URLSearchParams(capturedInit.body);
    assert.equal(bodyParams.get('secret'), 'test-turnstile-secret');
    assert.equal(bodyParams.get('response'), 'valid-token-xyz');
    assert.equal(bodyParams.get('remoteip'), '203.0.113.10');
  });

  it('rejects failed Turnstile verification and returns Cloudflare error codes', async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
    });

    const result = await verifyTurnstileToken('bad-token', null, mockFetch);
    assert.equal(result.success, false);
    assert.deepEqual(result.errorCodes, ['invalid-input-response']);
  });

  it('rejects missing or non-string token without making a network request', async () => {
    let called = false;
    const mockFetch = async () => { called = true; return { ok: true, json: async () => ({ success: true }) }; };

    assert.equal((await verifyTurnstileToken('', null, mockFetch)).success, false);
    assert.equal((await verifyTurnstileToken(null, null, mockFetch)).success, false);
    assert.equal((await verifyTurnstileToken(12345, null, mockFetch)).success, false);
    assert.equal(called, false);
  });

  it('fails closed cleanly on network errors, non-2xx responses, or timeouts', async () => {
    const httpErrFetch = async () => ({ ok: false, status: 502, json: async () => ({}) });
    assert.equal((await verifyTurnstileToken('tok', null, httpErrFetch)).success, false);

    const timeoutFetch = async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };
    const timeoutResult = await verifyTurnstileToken('tok', null, timeoutFetch);
    assert.equal(timeoutResult.success, false);
    assert.deepEqual(timeoutResult.errorCodes, ['timeout']);
  });

  it('removes dead Url.qrCode field and defaults Settings.turnstileAnonEnabled to false', () => {
    assert.equal(Url.schema.path('qrCode'), undefined);
    assert.equal(Settings.schema.path('turnstileAnonEnabled')?.options?.default, false);
    assert.equal(Settings.schema.path('clientCacheEpoch')?.options?.default, 1);
    assert.ok(Settings.schema.path('clientCacheEpochUpdatedAt'));
  });
});

describe('True client IP extraction behind Cloudflare Pages BFF', () => {
  const prevBffSecret = process.env.BFF_SECRET;

  afterEach(() => {
    if (prevBffSecret === undefined) delete process.env.BFF_SECRET;
    else process.env.BFF_SECRET = prevBffSecret;
  });

  it('detects Cloudflare IPv4 and IPv6 egress CIDRs without matching normal user IPs', () => {
    assert.equal(isCloudflareEgressIP('2a06:98c0:3600::103'), true);
    assert.equal(isCloudflareEgressIP('2606:4700:4700::1111'), true);
    assert.equal(isCloudflareEgressIP('172.70.114.25'), true);
    assert.equal(isCloudflareEgressIP('162.158.165.42'), true);
    assert.equal(isCloudflareEgressIP('203.0.113.42'), false);
    assert.equal(isCloudflareEgressIP('49.36.120.15'), false);
  });

  it('prioritizes cf-visitor-ip for cryptographically authenticated Pages BFF requests', () => {
    process.env.BFF_SECRET = 'super-secret-bff-token-for-unit-test';
    const req = {
      socket: { remoteAddress: '::ffff:10.42.0.18' },
      headers: {
        'x-linksnap-bff': 'true',
        'x-linksnap-bff-secret': 'super-secret-bff-token-for-unit-test',
        'cf-connecting-ip': '172.70.114.25', // CF Worker egress IP overwriting cf-connecting-ip
        'cf-visitor-ip': '49.36.120.15', // True browser IP captured by Pages BFF
      },
    };
    assert.equal(getRealUserIP(req), '49.36.120.15');
  });

  it('ignores spoofed cf-visitor-ip and cf-connecting-ip from untrusted direct sockets', () => {
    process.env.BFF_SECRET = 'super-secret-bff-token-for-unit-test';
    const req = {
      socket: { remoteAddress: '198.51.100.77' },
      headers: {
        'x-linksnap-bff': 'true',
        'x-linksnap-bff-secret': 'super-secret-bff-token-for-unit-test',
        'cf-connecting-ip': '127.0.0.1',
        'cf-visitor-ip': '49.36.120.15',
      },
    };
    assert.equal(getRealUserIP(req), '198.51.100.77');
  });
});
