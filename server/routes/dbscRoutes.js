import express from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import Session from '../models/Session.js';
import logger from '../utils/logger.js';
import { setDbscSessionCookies } from '../controllers/authController.js';
import { validateSession } from '../utils/sessionHelper.js';
import { dbscLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();
router.use(dbscLimiter);

/**
 * Robustly strips RFC 8941 Structured Field quotes ("...") and byte colons (:...:)
 */
const cleanHeaderValue = (val) => {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  if (trimmed.startsWith(':') && trimmed.endsWith(':') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
};

const escapeQuotedHeaderVal = (val) => {
  if (!val || typeof val !== 'string') return 'unknown';
  return val.replace(/[\r\n"\\;]/g, '').trim() || 'unknown';
};

/**
 * Validates standard Chrome DBSC public JWK shape (ES256 EC P-256 or RS256 RSA <= 4096-bit)
 * and rejects private key parameters or malformed/oversized keys before crypto operations.
 */
const isValidDbscPublicJwk = (jwk) => {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return false;
  // Reject private key components
  if (jwk.d || jwk.p || jwk.q || jwk.dp || jwk.dq || jwk.qi || jwk.k) return false;
  if (jwk.kty === 'EC') {
    return (
      jwk.crv === 'P-256' &&
      typeof jwk.x === 'string' && jwk.x.length > 0 && jwk.x.length <= 128 &&
      typeof jwk.y === 'string' && jwk.y.length > 0 && jwk.y.length <= 128
    );
  }
  if (jwk.kty === 'RSA') {
    return (
      typeof jwk.n === 'string' && jwk.n.length >= 256 && jwk.n.length <= 1024 &&
      typeof jwk.e === 'string' && jwk.e.length > 0 && jwk.e.length <= 16
    );
  }
  return false;
};

const extractSessionId = (req) => {
  const rawId = req.headers["sec-secure-session-id"] ||
                req.headers["sec-session-id"] ||
                req.cookies?.['__Secure-session'] ||
                req.cookies?.['__Host-session'] ||
                req.cookies?.['dbsc_session'];
  return cleanHeaderValue(rawId);
};

const extractProof = (req) => {
  const raw = req.headers["secure-session-response"] ||
              req.headers["sec-session-response"] ||
              (req.body && typeof req.body === 'object' && (req.body.proof || req.body.response));
  return cleanHeaderValue(raw);
};

/**
 * 1. DBSC REGISTRATION ENDPOINT
 * Handles POST /api/dbsc/registration
 * The browser posts its ES256 JWS proof containing the new hardware public key.
 * On success:
 *  - Binds the public key to the session
 *  - Sets dbscEnforced=true on the session record
 *  - The caller should then issue a NEW access token with dbscEnforced=true embedded
 */
router.post('/registration', async (req, res) => {
  const proofHeader = extractProof(req);

  if (!proofHeader) {
    return res.status(400).json({ error: "Missing Secure-Session-Response header" });
  }

  try {
    // Decode JWS header & payload
    const decoded = jwt.decode(proofHeader, { complete: true });
    if (!decoded || !decoded.header?.jwk) {
      return res.status(400).json({ error: "Invalid JWS proof format" });
    }

    const { jwk } = decoded.header;
    const payload = decoded.payload; // Contains jti and aud
    
    // We expect jti to match the challenge we sent in the Secure-Session-Registration header
    if (!payload || !payload.jti) {
      return res.status(400).json({ error: "Missing jti in JWS payload" });
    }

    if (!isValidDbscPublicJwk(jwk)) {
      return res.status(400).json({ error: "Unsupported or invalid DBSC public JWK" });
    }

    // The browser sends the session ID via cookie or custom header
    const cleanDbscSessionId = extractSessionId(req);
    const jwtCookie = req.cookies?.['jwt'];
    
    if (!cleanDbscSessionId && !jwtCookie) {
      return res.status(400).json({ error: "Missing session identifier" });
    }

    let session;
    if (cleanDbscSessionId) {
      session = await Session.findOne({
        $or: [{ dbscSessionId: cleanDbscSessionId }, { dbscSessionId: `"${cleanDbscSessionId}"` }]
      });
    }
    if (!session && jwtCookie) {
      session = await validateSession(jwtCookie);
    }

    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }

    // Prevent overwriting an already-bound DBSC hardware key
    if (session.dbscPublicKeyJwk || session.dbscEnforced) {
      logger.warn(`[DBSC Registration] Rejected re-registration attempt for already-bound session ${session.dbscSessionId}`);
      return res.status(409).json({ error: "DBSC session is already bound to a hardware key" });
    }

    // Verify the challenge nonce — prevents a malicious JWS from registering a key to an arbitrary session
    if (!session.dbscChallenge || payload.jti !== session.dbscChallenge) {
      logger.warn(`[DBSC Registration] Challenge mismatch for session ${session.dbscSessionId}`);
      return res.status(401).json({ error: "Registration challenge mismatch: jti does not match stored nonce" });
    }

    // Convert JWK public key to normalized public key object and verify signature against challenge JTI
    const publicKeyObj = crypto.createPublicKey({ format: "jwk", key: jwk });
    const publicKeyPem = publicKeyObj.export({ format: "pem", type: "spki" });
    jwt.verify(proofHeader, publicKeyPem, { algorithms: ["ES256", "RS256"] });
    const normalizedJwk = publicKeyObj.export({ format: "jwk" });

    // Atomically bind public key ONLY if still unbound and challenge matches (prevents race/takeover)
    const nextChallenge = crypto.randomBytes(32).toString("base64url");
    const boundSession = await Session.findOneAndUpdate(
      {
        _id: session._id,
        dbscChallenge: payload.jti,
        $or: [{ dbscPublicKeyJwk: null }, { dbscPublicKeyJwk: { $exists: false } }],
        dbscEnforced: { $ne: true },
      },
      {
        $set: {
          dbscPublicKeyJwk: normalizedJwk,
          dbscEnforced: true,  // From this point, authMiddleware enforces hardware binding
          dbscChallenge: nextChallenge, // Pre-populate next challenge in DB so it is ready when Chromium triggers refresh
          dbscLastVerifiedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    if (!boundSession) {
      logger.warn(`[DBSC Registration] Concurrent or duplicate registration rejected for session ${session.dbscSessionId}`);
      return res.status(409).json({ error: "DBSC session already bound or challenge consumed" });
    }

    // Import generateAccessToken dynamically to avoid circular dependencies
    const { generateAccessToken } = await import('../utils/generateToken.js');
    const MasterAdmin = (await import('../models/MasterAdmin.js')).default;
    const isMaster = await MasterAdmin.exists({ _id: boundSession.userId });
    let role = isMaster ? 'master_admin' : 'user';
    if (!isMaster) {
      const User = (await import('../models/User.js')).default;
      const userDoc = await User.findById(boundSession.userId).select('role').lean();
      if (userDoc?.role) role = userDoc.role;
    }
    const accessToken = generateAccessToken(boundSession.userId, role, boundSession.dbscSessionId, true);

    // Set Chrome DBSC specification headers and hardware session cookie
    const safeSessionId = escapeQuotedHeaderVal(boundSession.dbscSessionId);
    const termHeader = `(continue); id="${safeSessionId}"`;
    res.setHeader("Sec-Session-Response", termHeader);
    res.setHeader("Secure-Session-Response", termHeader);

    setDbscSessionCookies(res, boundSession.dbscSessionId);

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 15 * 60 * 1000,
    });

    // Chrome DBSC specification response format
    return res.status(200).json({ 
      session_identifier: session.dbscSessionId,
      refresh_url: "/api/dbsc/refresh",
      accessToken,
      dbscEnforced: true,
      scope: {
        include_site: false
      },
      credentials: [
        {
          type: "cookie",
          name: "dbsc_session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        },
        {
          type: "cookie",
          name: "__Secure-session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        },
        {
          type: "cookie",
          name: "__Host-session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        }
      ]
    });
  } catch (err) {
    logger.error('[DBSC Registration Error]', err.message);
    return res.status(401).json({ error: "DBSC proof verification failed" });
  }
});

/**
 * 2. DBSC REFRESH ENDPOINT (Deferred & Proactive Fetch)
 * Handles POST /api/dbsc/refresh
 * The browser pauses outgoing requests when a cookie is about to expire,
 * or refreshes in the background, to prove possession of the hardware key.
 *
 * TWO-PHASE flow:
 *  Phase 1 (no proof header or expired challenge): Issue a new challenge, store it in DB. Return 401 + Sec-Session-Challenge.
 *  Phase 2 (with proof header): Verify the JWS proof's jti matches the stored challenge. If valid, return 200 + credentials + next challenge.
 *
 * Non-fatal Challenge Recovery: If a challenge expires or mismatches, the server returns 401 with a new Sec-Session-Challenge
 * instead of a fatal rejection, allowing Chromium to sign the new challenge without deleting the session from DevTools.
 */
router.post('/refresh', async (req, res) => {
  const cleanDbscSessionId = extractSessionId(req);
  const jwtCookie = req.cookies?.['jwt'];
  const proofHeader = extractProof(req);

  if (!cleanDbscSessionId && !jwtCookie) {
    return res.status(400).json({ error: "Missing session identifier" });
  }

  let session;
  if (cleanDbscSessionId) {
    session = await Session.findOne({
      $or: [{ dbscSessionId: cleanDbscSessionId }, { dbscSessionId: `"${cleanDbscSessionId}"` }]
    });
  }
  if (!session && jwtCookie) {
    session = await validateSession(jwtCookie);
  }

  if (!session || !session.dbscPublicKeyJwk) {
    // Session not found or no DBSC key registered — issue a fresh challenge
    const newChallenge = crypto.randomBytes(32).toString("base64url");
    const chalHeader = `"${newChallenge}"; id="${escapeQuotedHeaderVal(cleanDbscSessionId)}"`;
    res.setHeader("Sec-Session-Challenge", chalHeader);
    res.setHeader("Secure-Session-Challenge", chalHeader);
    return res.status(401).json({ error: "DBSC challenge required" });
  }

  const safeRefreshSessionId = escapeQuotedHeaderVal(session.dbscSessionId);

  if (!proofHeader) {
    // Phase 1: Browser is initiating refresh — issue and persist fresh challenge
    const newChallenge = crypto.randomBytes(32).toString("base64url");
    session.dbscChallenge = newChallenge;
    await session.save();
    const chalHeader = `"${newChallenge}"; id="${safeRefreshSessionId}"`;
    res.setHeader("Sec-Session-Challenge", chalHeader);
    res.setHeader("Secure-Session-Challenge", chalHeader);
    return res.status(401).json({ error: "DBSC challenge required" });
  }

  // Phase 2: Verify Proof of Possession
  try {
    const decodedProof = jwt.decode(proofHeader, { complete: true });
    if (!decodedProof?.payload?.jti) {
      const newChallenge = crypto.randomBytes(32).toString("base64url");
      session.dbscChallenge = newChallenge;
      await session.save();
      const chalHeader = `"${newChallenge}"; id="${safeRefreshSessionId}"`;
      res.setHeader("Sec-Session-Challenge", chalHeader);
      res.setHeader("Secure-Session-Challenge", chalHeader);
      return res.status(401).json({ error: "Invalid proof: missing jti claim" });
    }

    // If challenge missing or mismatched, issue a fresh challenge instead of fatal termination
    if (!session.dbscChallenge || decodedProof.payload.jti !== session.dbscChallenge) {
      logger.info(`[DBSC] Refresh challenge refresh needed for session ${session.dbscSessionId}`);
      const newChallenge = crypto.randomBytes(32).toString("base64url");
      session.dbscChallenge = newChallenge;
      await session.save();
      const chalHeader = `"${newChallenge}"; id="${safeRefreshSessionId}"`;
      res.setHeader("Sec-Session-Challenge", chalHeader);
      res.setHeader("Secure-Session-Challenge", chalHeader);
      return res.status(401).json({ error: "DBSC challenge required", challenge: newChallenge });
    }

    // Verify cryptographic signature with the hardware public key
    const publicKeyPem = crypto.createPublicKey({ format: "jwk", key: session.dbscPublicKeyJwk }).export({ format: "pem", type: "spki" });
    jwt.verify(proofHeader, publicKeyPem, { algorithms: ["ES256", "RS256"] });

    // Pre-populate the NEXT challenge so Chromium always has a fresh challenge ready
    const nextChallenge = crypto.randomBytes(32).toString("base64url");
    const updatedSession = await Session.findOneAndUpdate(
      {
        _id: session._id,
        dbscChallenge: decodedProof.payload.jti,
      },
      {
        $set: {
          dbscChallenge: nextChallenge,
          dbscLastVerifiedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
    if (!updatedSession) {
      return res.status(401).json({ error: "DBSC challenge already consumed" });
    }
    setDbscSessionCookies(res, session.dbscSessionId);

    const termHeader = `(continue); id="${safeRefreshSessionId}"`;
    res.setHeader("Sec-Session-Response", termHeader);
    res.setHeader("Secure-Session-Response", termHeader);

    const nextChalHeader = `"${nextChallenge}"; id="${safeRefreshSessionId}"`;
    res.setHeader("Sec-Session-Challenge", nextChalHeader);
    res.setHeader("Secure-Session-Challenge", nextChalHeader);

    // Return 200 OK with full session configuration to tell browser to unpause queued requests
    return res.status(200).json({ 
      session_identifier: session.dbscSessionId,
      refresh_url: "/api/dbsc/refresh",
      continue: true,
      scope: {
        include_site: false
      },
      credentials: [
        {
          type: "cookie",
          name: "dbsc_session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        },
        {
          type: "cookie",
          name: "__Secure-session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        },
        {
          type: "cookie",
          name: "__Host-session",
          attributes: "Secure; Path=/; SameSite=Lax; HttpOnly"
        }
      ]
    });
  } catch (err) {
    logger.error(`[DBSC Refresh Error] ${err.message}`);
    const newChallenge = crypto.randomBytes(32).toString("base64url");
    session.dbscChallenge = newChallenge;
    await session.save();
    const chalHeader = `"${newChallenge}"; id="${safeRefreshSessionId}"`;
    res.setHeader("Sec-Session-Challenge", chalHeader);
    res.setHeader("Secure-Session-Challenge", chalHeader);
    return res.status(401).json({ error: "Invalid device signature, new challenge issued" });
  }
});

export default router;
