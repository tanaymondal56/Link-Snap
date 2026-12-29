import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import MasterAdmin from '../models/MasterAdmin.js';
import { redisGet, redisSet, getRedisClient } from '../config/redis.js';
import { applyJitter, coalesceInflight } from '../services/cacheService.js';

const inflightUserLookups = new Map();
import logger from '../utils/logger.js';

const protect = async (req, res, next) => {
  let token;

  if (req.cookies && req.cookies.access_token) {
    token = req.cookies.access_token;
  } else if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
      if (decoded.type === 'appeal' || (decoded.aud && decoded.aud !== 'link-snap-client')) {
        res.status(401);
        throw new Error('Not authorized, invalid token scope');
      }
      req.jwtDecoded = decoded;

      // DBSC & Session Cookie Integrity Check.
      // 1. If dbscEnforced is true (hardware key registered), require the DBSC session ID to match.
      // 2. Even if not yet enforced, if session cookies (__Secure-session, __Host-session or dbsc_session) are present,
      // they MUST match the dbscSessionId embedded in the JWT access token to prevent session alteration.
      if (decoded.dbscSessionId) {
        const rawClientSessionId = req.cookies?.['__Secure-session'] || req.cookies?.['__Host-session'] || req.cookies?.['dbsc_session'] || req.headers['sec-secure-session-id'] || req.headers['sec-session-id'];
        const clientSessionId = typeof rawClientSessionId === 'string' ? rawClientSessionId.replace(/^["']|["']$/g, '').trim() : rawClientSessionId;
        const cleanDecodedId = typeof decoded.dbscSessionId === 'string' ? decoded.dbscSessionId.replace(/^["']|["']$/g, '').trim() : decoded.dbscSessionId;
        if (decoded.dbscEnforced === true && (!clientSessionId || clientSessionId !== cleanDecodedId)) {
          res.status(401);
          throw new Error('DBSC Binding Failed: Session cookie mismatch or missing');
        } else if (clientSessionId && clientSessionId !== cleanDecodedId) {
          res.status(401);
          throw new Error('DBSC Binding Failed: Session cookie mismatch or missing');
        }
      }

      if (decoded.type === 'master' || decoded.role === 'master_admin') {
          // --- MASTER ADMIN LOOKUP ---
          req.user = await MasterAdmin.findById(decoded.id).select('-password');
          
          if (!req.user) {
              res.status(401);
              throw new Error('Master Admin not found');
          }
          
          // Inject mock subscription for Master Admin (honors active beta sandbox testing state)
          let mockSub = null;
          try {
            const mockKey = `ls:tester:mock_sub:${String(req.user.email || req.user._id).toLowerCase().trim()}`;
            mockSub = await redisGet(mockKey);
          } catch {
            // Redis fallback
          }
          req.user.subscription = (mockSub && typeof mockSub === 'object')
            ? mockSub
            : { tier: 'pro', status: 'active', plan: 'pro_annual' };
      } else {
          // --- STANDARD USER LOOKUP ---
          const redis = getRedisClient();
          const cacheKey = `ls:user:${decoded.id}`;
          let userData = null;

          if (redis) {
              userData = await redisGet(cacheKey);
          }

          if (userData) {
              req.user = User.hydrate(userData);
          } else {
              const userObj = await coalesceInflight(inflightUserLookups, String(decoded.id), async () => {
                  const dbUser = await User.findById(decoded.id).select('-password -refreshTokens');
                  if (!dbUser) return null;
                  const plain = dbUser.toObject();
                  if (redis) {
                      await redisSet(cacheKey, applyJitter(300), plain);
                  }
                  return plain;
              });

              if (!userObj) {
                res.status(401);
                throw new Error('User not found');
              }

              req.user = User.hydrate(userObj);
          }

          if (!req.user.isActive) {
            // Return ban response immediately without going through error handler
            return res.status(403).json({
              message: 'Your account has been suspended. Please contact support for assistance.',
              banned: true,
              bannedAt: req.user.bannedAt,
              bannedUntil: req.user.bannedUntil,
              bannedReason: req.user.bannedReason,
              userEmail: req.user.email
            });
          }
      }

      next();
    } catch (error) {
      // Propagate TokenExpiredError with a specific code so the Axios interceptor
      // can distinguish expired tokens (trigger refresh) from tampered tokens (force logout).
      if (error.name === 'TokenExpiredError') {
        if (!res.headersSent) {
          return res.status(401).json({ 
            message: 'Token expired', 
            code: 'TOKEN_EXPIRED' 
          });
        }
        return;
      }

      if (error.message !== 'DBSC Binding Failed: Session cookie mismatch or missing') {
        logger.warn(`[Auth] Token verification failed: ${error.message}`);
      }
      
      // Check if response already sent (for ban case)
      if (!res.headersSent) {
        res.status(401);
        const err = new Error('Not authorized, token failed');
        next(err);
      }
    }
  } else if (!token) {
    res.status(401);
    const err = new Error('Not authorized, no token');
    next(err);
  }
};


const admin = (req, res, next) => {
  if (req.user && (req.user.role === 'admin' || req.user.role === 'master_admin')) {
    next();
  } else {
    res.status(403); // Forbidden
    const err = new Error('Not authorized as an admin');
    next(err);
  }
};

// Alias for protect (used in admin routes)
const verifyToken = protect;

export { protect, admin, verifyToken };
