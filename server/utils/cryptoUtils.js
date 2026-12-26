import crypto from 'node:crypto';

/**
 * Constant-time string comparison using SHA-256 digests and crypto.timingSafeEqual.
 * Prevents timing side-channel leaks (including secret length leaks) when comparing
 * API secrets, webhook tokens, or cryptographic digests.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export const safeCompare = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
};

export default { safeCompare };
