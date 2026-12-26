import logger from './logger.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 5000;

/**
 * Verify a Cloudflare Turnstile challenge response token server-side.
 *
 * @param {string} token - Client-submitted Turnstile response token
 * @param {string|null} [remoteIp=null] - Optional client IP address
 * @param {typeof fetch} [fetchImpl=fetch] - Injectable fetch implementation for unit tests
 * @returns {Promise<{ success: boolean, errorCodes: string[] }>}
 */
export const verifyTurnstileToken = async (token, remoteIp = null, fetchImpl = fetch) => {
    const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
    if (!secret) {
        return { success: false, errorCodes: ['missing-input-secret'] };
    }
    if (typeof token !== 'string' || !token.trim()) {
        return { success: false, errorCodes: ['missing-input-response'] };
    }

    const params = new URLSearchParams();
    params.set('secret', secret);
    params.set('response', token.trim());
    if (typeof remoteIp === 'string' && remoteIp.trim()) {
        params.set('remoteip', remoteIp.trim());
    }

    try {
        const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: params.toString(),
            signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
        });

        if (!res || !res.ok) {
            logger.warn(`[Turnstile] Verification HTTP failure: status=${res?.status}`);
            return { success: false, errorCodes: ['http-error'] };
        }

        const data = await res.json();
        if (data?.success === true) {
            return { success: true, errorCodes: [] };
        }

        const errorCodes = Array.isArray(data?.['error-codes']) ? data['error-codes'] : ['verification-failed'];
        return { success: false, errorCodes };
    } catch (err) {
        logger.warn(`[Turnstile] Verification request error: ${err.message}`);
        return { success: false, errorCodes: [err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timeout' : 'network-error'] };
    }
};

export default { verifyTurnstileToken };
