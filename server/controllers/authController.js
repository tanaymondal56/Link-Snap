import User from '../models/User.js';
import MasterAdmin from '../models/MasterAdmin.js';
import Settings from '../models/Settings.js';
import { getSettings } from '../utils/getSettings.js';
import { redisDel, redisSet, redisGet, redisIncr } from '../config/redis.js';
import Session from '../models/Session.js';
import LoginHistory from '../models/LoginHistory.js';
import UsernameHistory from '../models/UsernameHistory.js';
import { generateAccessToken } from '../utils/generateToken.js';
import { createSession, validateSession, terminateSession, hashToken, terminateAllUserSessions, rotateRefreshToken, findSessionByPreviousTokenHash } from '../utils/sessionHelper.js';
import { registerSchema, loginSchema, updateProfileSchema, verifyOtpSchema, forgotPasswordSchema, resetPasswordSchema } from '../validators/authValidator.js';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import sendEmail from '../utils/sendEmail.js';
import { welcomeEmail, verificationEmail, accountExistsEmail, passwordResetEmail } from '../utils/emailTemplates.js';
import { isReservedWord } from '../config/reservedWords.js';
import logger from '../utils/logger.js';
import { generateUserIdentity } from '../services/idService.js';
import NotificationService from '../services/notificationService.js';
import { resolveCurrentLinkUsage } from '../middleware/subscriptionMiddleware.js';
import { bloomAdd } from '../services/bloomFilterService.js';
import { getEffectiveTier } from '../services/subscriptionService.js';
import { recordFailedAuthAttempt, recordSuccessfulAuthAttempt, recordUsernameCheck } from '../middleware/dualLayerAuthRateLimiter.js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { isUserAuthorizedTester } from '../middleware/testerMiddleware.js';
import { safeCompare } from '../utils/cryptoUtils.js';

const getSubscriptionResponse = (user) => {
  if (!user.subscription) return { tier: 'free', status: 'active' };
  const sub = typeof user.subscription.toObject === 'function' ? user.subscription.toObject() : user.subscription;
  return {
    ...sub,
    tier: getEffectiveTier(user)
  };
};

// ── OTPs are hashed at rest (SHA-256), consistent with reset tokens. ────
// A DB leak must not expose live 6-digit verification codes. Verification
// hashes the incoming OTP and compares against the stored hash.
export const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

// Simple email validation - ReDoS safe
const isValidEmail = (email) => {
  if (!email || typeof email !== 'string') return false;
  // Basic checks without complex regex
  const atIndex = email.indexOf('@');
  const dotIndex = email.lastIndexOf('.');
  return atIndex > 0 && dotIndex > atIndex + 1 && dotIndex < email.length - 1 && email.length <= 254;
};

// Cookie settings - use 'strict' for permanent domains, 'lax' for tunnels/dev
// Set COOKIE_SAMESITE=lax in .env if using temporary tunnels
const getCookieSameSite = () => {
  if (process.env.COOKIE_SAMESITE) {
    return process.env.COOKIE_SAMESITE;
  }
  // Default: strict for production (most secure), lax for development
  return process.env.NODE_ENV === 'production' ? 'strict' : 'lax';
};

export const clearAllAuthCookies = (res) => {
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: getCookieSameSite(),
    path: '/'
  };
  res.clearCookie('jwt', cookieOptions);
  res.clearCookie('access_token', cookieOptions);
  res.clearCookie('__Host-session', cookieOptions);
  res.clearCookie('__Secure-session', cookieOptions);
  res.clearCookie('dbsc_session', cookieOptions);
  res.clearCookie('session', cookieOptions);
  res.clearCookie('session.sig', cookieOptions);
  res.clearCookie('XSRF-TOKEN', {
    ...cookieOptions,
    httpOnly: false
  });
};

export const setDbscSessionCookies = (res, dbscSessionId) => {
  if (!dbscSessionId) return;
  res.cookie('__Host-session', dbscSessionId, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/'
  });
  res.cookie('__Secure-session', dbscSessionId, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/'
  });
  res.cookie('dbsc_session', dbscSessionId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/'
  });
};

/**
 * Atomically generate a DBSC registration challenge, persist it to the session document,
 * set the required __Host-session / dbsc_session cookies, and emit the Sec-Session-Registration
 * header to Chrome. Must be called BEFORE the response is sent.
 *
 * @param {import('express').Response} res - Express response object
 * @param {import('mongoose').Document} session - Mongoose session document (must be saveable)
 * @returns {Promise<string>} The challengeNonce that was persisted
 */
export const issueDbscRegistration = async (res, session) => {
  const challengeNonce = crypto.randomBytes(32).toString('base64url');
  // Persist nonce so /api/dbsc/registration can verify the signed jti matches
  session.dbscChallenge = challengeNonce;
  await session.save();
  // Sec-Session-Registration: (ES256 RS256); path="..."; challenge="<base64url-nonce>"; id="<id>"
  // Algorithm list prefix IS correct here (only on Registration, NOT on Challenge)
  const regHeader = `(ES256 RS256); path="/api/dbsc/registration"; challenge="${challengeNonce}"; id="${session.dbscSessionId}"`;
  res.setHeader('Sec-Session-Registration', regHeader);
  res.setHeader('Secure-Session-Registration', regHeader);
  setDbscSessionCookies(res, session.dbscSessionId);
  return challengeNonce;
};

// @desc    Register a new user
// @route   POST /api/auth/register
// @access  Public
const registerUser = async (req, res, next) => {
  try {
    // Note: Zod schema validation for username should ideally be added to authValidator.js
    // For now, we manually validate or rely on DB validation, but it's cleaner to add to schema
    const result = registerSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { email, password, firstName, lastName, phone, company, website, username } = result.data;

    // Validate username if provided (required by schema update, but handle safely)
    if (!username) {
      await recordFailedAuthAttempt(email, req);
      res.status(400);
      throw new Error('Username is required');
    }

    const usernameClean = String(username).toLowerCase().trim();
    const emailClean = String(email).toLowerCase().trim();

    // Check reserved words
    if (isReservedWord(usernameClean)) {
      await recordFailedAuthAttempt(emailClean, req);
      // Only penalize by email — counting username separately leads to false IP blocks
      res.status(400);
      throw new Error('This username is not available');
    }

    // Check for existing user by email and username concurrently
    const [userExists, usernameExists] = await Promise.all([
      User.findOne({ email: emailClean }).select('+otpExpires'),
      User.findOne({ username: usernameClean }).select('_id').lean()
    ]);
    if (usernameExists) {
      await recordFailedAuthAttempt(email, req);
      // Only penalize by email — counting username separately leads to false IP blocks
      res.status(400);
      // Explicitly reveal this error as it's a public conflict check
      throw new Error('Username is already taken');
    }

    // SECURITY: Return generic message to prevent email enumeration attacks
    // Don't reveal whether the email is already registered
    if (userExists) {
      if (userExists.isVerified) {
        // Option 1: User is already verified - Send "Account Exists" email
        logger.debug(`[Auth] Registration attempt for existing verified user: ${email}`);

        try {
          const emailContent = accountExistsEmail(userExists);
          await sendEmail({
            email: userExists.email,
            subject: emailContent.subject,
            message: emailContent.html,
          });
        } catch (error) {
          logger.error('[Auth] Failed to send account exists email:', error);
          // Don't error out, just continue to return the generic message
        }
      } else {
        // SECURITY: Do NOT overwrite any existing profile data (password, name, etc.)
        // Doing so would allow an attacker to silently change an unverified user's
        // password and hijack their account when they later complete verification.
        // Only regenerate and resend OTP tokens.
        logger.debug(`[Auth] Registration attempt for existing unverified user: ${email}`);

        // Rate limiting: Prevent spamming OTP resends via the registration endpoint
        // (60 second debounce window - OTP valid for 10 min, this blocks the last 9 min)
        if (userExists.otpExpires && userExists.otpExpires > Date.now() + 9 * 60 * 1000) {
          return res.status(429).json({
            message: 'Please wait before requesting another verification email.',
            requireVerification: true,
            email: email
          });
        }

        // Generate new verification tokens
        const otp = crypto.randomInt(100000, 1000000).toString();
        const verificationToken = crypto.randomBytes(20).toString('hex');
        const otpExpiresTime = Date.now() + 10 * 60 * 1000; // 10 minutes

        userExists.otp = hashOtp(otp); // hashed at rest
        userExists.otpExpires = otpExpiresTime;
        userExists.verificationToken = verificationToken;
        userExists.verificationTokenExpires = Date.now() + 24 * 60 * 60 * 1000;

        // Primary: cache OTP in Redis (hashed)
        await redisSet(`ls:otp:verify:${email.toLowerCase()}`, 600, hashOtp(otp));

        logger.debug(`[Auth] Before save - OTP for ${email}, expires: ${new Date(otpExpiresTime).toISOString()}`);

        await userExists.save();

        try {
          const emailContent = verificationEmail(userExists, verificationToken, otp);
          await sendEmail({
            email: userExists.email,
            subject: emailContent.subject,
            message: emailContent.html,
          });
          logger.debug(`[Auth] Verification email sent for ${email}`);
        } catch (error) {
          logger.error('[Auth] Failed to resend verification email:', error);
        }
      }

      // Return appropriate response based on verification status
      // For verified users: redirect to login (no verification needed)
      // For unverified users: redirect to OTP page
      if (userExists.isVerified) {
        // Verified user - tell frontend to go to login, not OTP
        // Use a flag that indicates account handling was done
        return res.status(201).json({
          message: 'If this email is already registered, you will receive an email with further instructions.',
          accountExists: true, // Frontend should redirect to login
          requireVerification: false
        });
      } else {
        // Unverified user - redirect to OTP page
        return res.status(201).json({
          message: 'If this email is not already registered, you will receive a verification email shortly.',
          requireVerification: true,
          email: email
        });
      }
    }

    // Check global settings
    let settings = await getSettings();
    if (!settings) {
      settings = await Settings.create({});
    }

    // === FIRST-USER AUTO-ADMIN SETUP ===
    // On a fresh install (empty DB), the very first user to register
    // is automatically promoted to admin and bypasses email verification.
    // This prevents lockout when SMTP isn't configured yet.
    const isFirstUser = await User.countDocuments({}) === 0;

    if (isFirstUser) {
      logger.info('🚀 [SETUP] First user detected on fresh install! Auto-promoting to admin with verification bypass.');
    }

    const requireVerification = isFirstUser ? false : settings.requireEmailVerification;

    // Generate Elite ID for new user (atomic sequence)
    // generateEliteId is deprecated wrapper, using generateUserIdentity
    const eliteIdData = await generateUserIdentity(isFirstUser); // true = admin tier for first user

    // Common user data
    const userData = {
      username,
      email,
      password,
      firstName,
      lastName,
      phone,
      company,
      website,
      role: isFirstUser ? 'admin' : 'user', // First user gets admin role
      // Elite ID system
      eliteId: eliteIdData.eliteId,
      snapId: eliteIdData.snapId,
      idTier: eliteIdData.idTier,
      idNumber: eliteIdData.idNumber,
      // Legacy support (optional, can be removed if model allows sparse)
      // internalId: eliteIdData.eliteId 
    };

    let user;
    if (requireVerification) {
      const verificationToken = crypto.randomBytes(20).toString('hex');
      // Generate 6-digit OTP and hash at rest (matches verifyOTP & resendOTP)
      const otp = crypto.randomInt(100000, 1000000).toString();
      const hashedOtp = hashOtp(otp);

      user = await User.create({
        ...userData,
        isVerified: false,
        verificationToken,
        verificationTokenExpires: Date.now() + 24 * 60 * 60 * 1000, // 24 hours
        otp: hashedOtp,
        otpExpires: Date.now() + 10 * 60 * 1000, // 10 minutes
      });

      // Primary: cache hashed OTP in Redis
      await redisSet(`ls:otp:verify:${email.toLowerCase()}`, 600, hashedOtp);
      // Seed the username negative-cache so check-username queries skip DB for this username
      if (userData.username) {
        redisSet(`ls:username:taken:${userData.username.toLowerCase()}`, 300, true).catch(() => {});
        bloomAdd('usernames', userData.username).catch(() => {});
      }

      // Generate beautiful verification email
      const emailContent = verificationEmail(user, verificationToken, otp);

      try {
        await sendEmail({
          email: user.email,
          subject: emailContent.subject,
          message: emailContent.html,
        });

        // Send admin notification (non-blocking)
        NotificationService.userSignup(user._id, user.email).catch(err => {
          logger.error(`[Auth] Failed to send signup notification: ${err.message}`);
        });

        res.status(201).json({
          message: 'Registration successful! Please check your email to verify your account.',
          requireVerification: true,
          email: user.email // Return email for the OTP page
        });
      } catch {
        await user.deleteOne();
        res.status(500);
        throw new Error('Email could not be sent');
      }

    } else {
      // ... existing no-verification logic ...
      user = await User.create({
        ...userData,
        isVerified: true,
      });

      const { refreshToken, session: newSession, dbscSessionId } = await createSession(user._id, req);
      await issueDbscRegistration(res, newSession);

      const accessToken = generateAccessToken(user._id, user.role, dbscSessionId);

      // Seed the username negative-cache & Bloom Filter
      if (userData.username) {
        redisSet(`ls:username:taken:${userData.username.toLowerCase()}`, 300, true).catch(() => {});
        bloomAdd('usernames', userData.username).catch(() => {});
      }

      // Send welcome email (non-blocking)
      try {
        const settings = await getSettings();
        if (settings?.emailConfigured) {
          const emailContent = welcomeEmail(user);
          await sendEmail({
            email: user.email,
            subject: emailContent.subject,
            message: emailContent.html,
          });
        }
      } catch (emailError) {
        logger.error('[Auth] Failed to send welcome email:', emailError.message);
      }

      // Send admin notification (non-blocking)
      NotificationService.userSignup(user._id, user.email).catch(err => {
        logger.error(`[Auth] Failed to send signup notification: ${err.message}`);
      });

      res.cookie('jwt', refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: getCookieSameSite(),
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 15 * 60 * 1000,
    });

    res.status(201).json({
      _id: user._id,
      internalId: user.internalId,
      eliteId: user.eliteId,
      snapId: user.snapId,
      idTier: user.idTier,
      idNumber: user.idNumber,
      email: user.email,
      username: user.username,
      usernameChangedAt: user.usernameChangedAt,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      company: user.company,
      website: user.website,
      bio: user.bio,
      avatar: user.avatar,
      role: user.role,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      subscription: getSubscriptionResponse(user),
      isTester: await isUserAuthorizedTester(user),
      linkUsage: user.linkUsage || { count: 0, hardCount: 0, resetAt: new Date() },
      clickUsage: user.clickUsage || { count: 0, resetAt: new Date() },
      requireVerification: false
    });
  }

} catch (error) {
  if (error.code === 11000) {
    // TOCTOU Race Condition Mitigation
    // If concurrent requests create the same user, DB unique index throws 11000.
    if (error.keyPattern && error.keyPattern.username) {
      return res.status(400).json({ message: 'Username is already taken' });
    }
    // For email duplicates, we return generic success to prevent email enumeration
    return res.status(201).json({
      message: 'If this email is not already registered, you will receive a verification email shortly.',
      requireVerification: true,
      email: req.body.email
    });
  }
  next(error);
}
};

// @desc    Verify Email via OTP
// @route   POST /api/auth/verify-otp
// @access  Public
const verifyOTP = async (req, res, next) => {
  try {
    const result = verifyOtpSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { email, otp } = result.data;

    const user = await User.findOne({ email }).select('+otp +otpExpires');

    if (!user) {
      // ── no enumeration signal ──────────────────────────────────────────
      // Previously returned 404 "User not found", revealing which emails are
      // registered. Mirror the expired-code response exactly and perform
      // comparable hashing work so timing doesn't become the oracle.
      crypto.timingSafeEqual(Buffer.from(hashOtp(otp)), Buffer.from(hashOtp(String(crypto.randomInt(100000, 1000000)))));
      await recordFailedAuthAttempt(email, req);
      return res.status(400).json({
        message: 'Your verification code has expired or is invalid. Please request a new one.',
        expired: true
      });
    }

    if (user.isVerified) {
      return res.status(200).json({ message: 'Email already verified' });
    }

    // Check if user is banned
    if (!user.isActive) {
      res.status(403);
      throw new Error('Your account has been suspended. Please contact support.');
    }

    // Debug: Log OTP verification attempt (exclude actual OTP for security)
    logger.debug(`[Auth] OTP verification attempt for: ${email}`);

    // Primary: Check OTP in Redis
    let otpValid = false;
    let checkedWithRedis = false;
    const redisOtp = await redisGet(`ls:otp:verify:${email.toLowerCase()}`);
    if (redisOtp !== undefined) {
      checkedWithRedis = true;
      if (redisOtp !== null) {
        const attemptsKey = `ls:otp:verify:attempts:${email.toLowerCase()}`;
        const attempts = await redisIncr(attemptsKey, 600);

        // both sides are SHA-256 hex digests now
        const incomingHash = hashOtp(otp);
        const storedHash = String(redisOtp);
        const otpBuffer = Buffer.from(incomingHash);
        const storedOtpBuffer = Buffer.from(storedHash);
        if (storedHash.length === incomingHash.length && crypto.timingSafeEqual(otpBuffer, storedOtpBuffer)) {
          otpValid = true;
          await redisDel(`ls:otp:verify:${email.toLowerCase()}`, attemptsKey);
        } else {
          await recordFailedAuthAttempt(email, req);
          if (attempts >= 3) {
            await redisDel(`ls:otp:verify:${email.toLowerCase()}`, attemptsKey);
            res.status(400);
            throw new Error('Too many failed attempts. Your verification code has been invalidated. Please request a new one.');
          } else {
            const remaining = 3 - attempts;
            res.status(400);
            throw new Error(`Invalid verification code. ${remaining} attempt${remaining > 1 ? 's' : ''} remaining.`);
          }
        }
      }
    }

    if (checkedWithRedis) {
      if (!otpValid) {
        await recordFailedAuthAttempt(email, req);
        return res.status(400).json({
          message: 'Your verification code has expired or is invalid. Please request a new one.',
          expired: true
        });
      }
    } else {
      // Fallback: Check OTP in MongoDB
      if (!user.otp || user.otpExpires < Date.now()) {
        logger.debug(`[Auth] OTP expired for ${email} in MongoDB fallback`);
        await recordFailedAuthAttempt(email, req);
        return res.status(400).json({
          message: 'Your verification code has expired. Please request a new one.',
          expired: true
        });
      }
      // stored OTP is a SHA-256 hex digest — hash the incoming code to compare
      const incomingHash = hashOtp(otp);
      const storedHash = String(user.otp || '');
      if (storedHash.length !== incomingHash.length ||
          !crypto.timingSafeEqual(Buffer.from(incomingHash), Buffer.from(storedHash))) {
        await recordFailedAuthAttempt(email, req);
        res.status(400);
        throw new Error('Invalid verification code. Please check and try again.');
      }
    }

    // Verify User & Clear Rate Limit Locks
    await recordSuccessfulAuthAttempt(email, req);
    user.isVerified = true;
    user.verificationToken = undefined;
    user.verificationTokenExpires = undefined;
    user.otp = undefined;
    user.otpExpires = undefined;
    await user.save();

    // Create session and generate access token (preserve user.role)
    const { refreshToken, session: verifySession, dbscSessionId } = await createSession(user._id, req);
    await issueDbscRegistration(res, verifySession);
    const accessToken = generateAccessToken(user._id, user.role || 'user', dbscSessionId);
    res.cookie('jwt', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 15 * 60 * 1000,
    });

    res.status(200).json({
      _id: user._id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      subscription: getSubscriptionResponse(user),
      isTester: await isUserAuthorizedTester(user),
      linkUsage: await resolveCurrentLinkUsage(user),
    });

  } catch (error) {
    next(error);
  }
};

// @desc    Verify Email
// @route   GET /api/auth/verify-email/:token
// @access  Public
const verifyEmail = async (req, res, next) => {
  try {
    const { token } = req.params;

    // First, try to find user with valid token
    let user = await User.findOne({
      verificationToken: token,
      verificationTokenExpires: { $gt: Date.now() },
    });

    if (!user) {
      // Strictly check only if a user record still carries this exact token (never match unrelated verified users)
      const matchingTokenUser = await User.findOne({ verificationToken: token }).select('isVerified').lean();
      if (matchingTokenUser?.isVerified) {
        return res.status(200).json({
          message: 'Your email has already been verified. You can now login.',
          alreadyVerified: true
        });
      }

      res.status(400);
      throw new Error('Invalid or expired verification token');
    }

    // Check if user is banned before allowing verification
    if (!user.isActive) {
      res.status(403);
      throw new Error('Your account has been suspended. Please contact support.');
    }

    user.isVerified = true;
    user.verificationToken = undefined;
    user.verificationTokenExpires = undefined;
    user.otp = undefined;
    user.otpExpires = undefined;
    await user.save();

    // Create session and generate access token (preserve user.role)
    const { refreshToken, session: otpSession, dbscSessionId } = await createSession(user._id, req);
    await issueDbscRegistration(res, otpSession);
    const accessToken = generateAccessToken(user._id, user.role || 'user', dbscSessionId);
    // Set refresh token cookie
    res.cookie('jwt', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 15 * 60 * 1000,
    });

    res.status(200).json({
      message: 'Email verified successfully!',
      _id: user._id,
      internalId: user.internalId,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      subscription: getSubscriptionResponse(user),
      isTester: await isUserAuthorizedTester(user),
      linkUsage: await resolveCurrentLinkUsage(user),
    });
  } catch (error) {
    next(error);
  }
};


// @desc    Auth user & get token
// @route   POST /api/auth/login
// @access  Public
const loginUser = async (req, res, next) => {
  try {
    const result = loginSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { identifier, password } = result.data;

    // Find user by email OR username (case-insensitive)
    // identifier is already lowercased and trimmed by schema

    // --- MASTER ADMIN ROUTING ---
    let user = null;
    let role = 'user';

    if (identifier.endsWith('-ma')) {
      // Master Admin Detected
      const realEmail = identifier.slice(0, -3); // Strip '-ma'
      user = await MasterAdmin.findOne({ email: realEmail });
      role = 'master_admin';
      console.log(`[Auth] Attempting Master Admin Login: ${realEmail}`);
    } else {
      // Standard User
      user = await User.findOne({
        $or: [
          { email: identifier },
          { username: identifier }
        ]
      });
    }

    // SECURITY: Always perform password comparison to prevent timing attacks
    // If user doesn't exist, compare against a dummy hash to maintain consistent timing
    const dummyHash = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/X4.SJGPLvXqKBZ.xC';
    const isValidPassword = user
      ? await user.matchPassword(password)
      : await bcrypt.compare(password, dummyHash);

    if (user && isValidPassword) {

      // Check if user is banned
      if (!user.isActive) {
        // Log failed login attempt (banned)
        await LoginHistory.create({
          userId: user._id,
          email: user.email,
          ip: getUserIP(req),
          userAgent: req.headers['user-agent'],
          status: 'failed',
          failureReason: 'User is banned'
        });

        // Generate a temporary scoped appeal token (rejected by standard protect/optionalAuth routes)
        const appealToken = jwt.sign(
          { id: user._id, type: 'appeal' },
          process.env.JWT_ACCESS_SECRET,
          { expiresIn: '1h', audience: 'ban-appeal', algorithm: 'HS256' }
        );

        return res.status(403).json({
          message: 'Your account has been suspended.',
          banned: true,
          bannedReason: user.bannedReason || 'Account suspended by administrator',
          bannedAt: user.bannedAt,
          bannedUntil: user.bannedUntil,
          userEmail: user.email,
          appealToken,
          support: {
            email: process.env.SUPPORT_EMAIL || 'support@example.com',
            message: 'If you believe this is a mistake, please contact our support team.'
          }
        });
      }

      // Check verification status if required
      let settings = await getSettings();
      if (!settings) settings = await Settings.create({});

      if (settings.requireEmailVerification && !user.isVerified) {
        // Log failed login attempt (unverified)
        await LoginHistory.create({
          userId: user._id,
          email: user.email,
          ip: getUserIP(req),
          userAgent: req.headers['user-agent'],
          status: 'failed',
          failureReason: 'Email not verified'
        });

        return res.status(403).json({
          message: 'Please verify your email address before logging in.',
          unverified: true,
          email: user.email
        });
      }

      // --- MASTER ADMIN CHECK ---
      if (role === 'master_admin') {
        // Create session for Master Admin
        const { refreshToken, session: maSession, dbscSessionId } = await createSession(user._id, req);
        await issueDbscRegistration(res, maSession);
        const accessToken = generateAccessToken(user._id, 'master_admin', dbscSessionId);

        // Helper for lastLoginAt
        await MasterAdmin.findByIdAndUpdate(user._id, { $set: { lastLoginAt: new Date() } });

        res.cookie('jwt', refreshToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: getCookieSameSite(),
          maxAge: 30 * 24 * 60 * 60 * 1000,
        });

        res.cookie('access_token', accessToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: getCookieSameSite(),
          maxAge: 15 * 60 * 1000,
        });

        return res.json({
          _id: user._id,
          email: user.email, // Real email (no -ma)
          username: user.username,
          firstName: user.firstName,
          lastName: user.lastName,
          role: 'master_admin',
          isTester: true,
          subscription: { tier: 'pro', status: 'active' },
          linkUsage: { count: 0, resetAt: new Date() },
        });
      }

      // --- STANDARD USER LOGIN ---
      // Create session with device info
      const { refreshToken, session: loginSession, dbscSessionId } = await createSession(user._id, req);
      await issueDbscRegistration(res, loginSession);
      const accessToken = generateAccessToken(user._id, user.role, dbscSessionId);

      // Update lastLoginAt and log successful login in parallel
      await Promise.all([
        User.findByIdAndUpdate(user._id, { $set: { lastLoginAt: new Date() } }),
        redisDel(`ls:user:${user._id}`),
        LoginHistory.create({
          userId: user._id,
          email: user.email,
          ip: getUserIP(req),
          userAgent: req.headers['user-agent'],
          status: 'success'
        })
      ]);

      await recordSuccessfulAuthAttempt(user.email, req);
      if (user.username) await recordSuccessfulAuthAttempt(user.username, req);

      res.cookie('jwt', refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: getCookieSameSite(),
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      res.cookie('access_token', accessToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: getCookieSameSite(),
        maxAge: 15 * 60 * 1000, // 15 minutes
      });

      res.json({
        _id: user._id,
        internalId: user.internalId,
        eliteId: user.eliteId,
        snapId: user.snapId,
        idTier: user.idTier,
        idNumber: user.idNumber,
        email: user.email,
        username: user.username,
        usernameChangedAt: user.usernameChangedAt,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        company: user.company,
        website: user.website,
        bio: user.bio,
        avatar: user.avatar,
        role: user.role,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
        subscription: getSubscriptionResponse(user),
        isTester: await isUserAuthorizedTester(user),
        linkUsage: await resolveCurrentLinkUsage(user),
        clickUsage: user.clickUsage || { count: 0, resetAt: new Date() },
      });
    } else {
      // Log failed login attempt (invalid credentials)
      await LoginHistory.create({
        userId: user ? user._id : null,
        email: user ? user.email : identifier,
        ip: getUserIP(req),
        userAgent: req.headers['user-agent'],
        status: 'failed',
        failureReason: 'Invalid credentials'
      });

      await recordFailedAuthAttempt(identifier, req);
      if (user && user.email !== identifier) {
        await recordFailedAuthAttempt(user.email, req);
      }

      res.status(401);
      throw new Error('Invalid email or password');
    }
  } catch (error) {
    next(error);
  }
};

// @desc    Logout user / clear cookie
// @route   POST /api/auth/logout
// @access  Public
const logoutUser = async (req, res, next) => {
  try {
    const refreshToken = req.cookies.jwt;
    
    // 1. Terminate DBSC hardware session & DB record if token is present
    if (refreshToken) {
      const terminatedSession = await terminateSession(refreshToken);
      if (terminatedSession?.dbscSessionId) {
        // Inform Chrome DBSC engine to immediately purge the hardware key binding across all specification header variants
        const termHeader = `(terminate); id="${terminatedSession.dbscSessionId}"`;
        res.setHeader("Sec-Session-Response", termHeader);
        res.setHeader("Secure-Session-Response", termHeader);
        res.setHeader("Sec-Session-Registration", termHeader);
        res.setHeader("Secure-Session-Registration", termHeader);
      }
    }

    // 2. Clear cookie-session middleware state
    req.session = null;

    // 3. Clear all auth and session cookies
    clearAllAuthCookies(res);

    res.status(200).json({ message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
};

// @desc    Refresh Access Token
// @route   GET /api/auth/refresh
// @access  Public (Cookie based)
const refreshAccessToken = async (req, res, next) => {
  try {
    const cookies = req.cookies;
    if (!cookies?.jwt) return res.sendStatus(401);
    const refreshToken = cookies.jwt;

    // Validate session using Session model
    const session = await validateSession(refreshToken);

    if (!session) {
      // Session not found or expired
      res.clearCookie('jwt', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: getCookieSameSite(),
      });
      return res.sendStatus(403);
    }

    // Get the user (Dual Lookup — preserve actual user.role)
    let user = await User.findById(session.userId);
    let role = user ? (user.role || 'user') : 'user';

    if (!user) {
      // Try Master Admin if not found in User table
      user = await MasterAdmin.findById(session.userId);
      if (user) role = 'master_admin';
    }

    if (!user) {
      // User was deleted
      await terminateSession(refreshToken);
      clearAllAuthCookies(res);
      return res.sendStatus(403);
    }

    // Check if user is banned - immediately reject token refresh
    if (!user.isActive) {
      // Terminate all sessions for banned user
      await terminateAllUserSessions(user._id);
      clearAllAuthCookies(res);
      return res.status(403).json({
        message: 'Your account has been suspended. Please contact support for assistance.',
        banned: true,
        userEmail: user.email
      });
    }

    // Verify the JWT (for additional security)
    try {
      const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
      if (user._id.toString() !== decoded.id) {
        // Token user ID mismatch
        await terminateSession(refreshToken);
        clearAllAuthCookies(res);
        return res.sendStatus(403);
      }
    } catch {
      // JWT verification failed (expired or invalid)
      await terminateSession(refreshToken);
      clearAllAuthCookies(res);
      return res.sendStatus(403);
    }

    // Check session validity before rotation
    const existingSession = await validateSession(refreshToken);
    if (!existingSession) {
      clearAllAuthCookies(res);
      return res.sendStatus(403);
    }

    // DBSC Session Cookie Binding Check on rotation:
    // Ensure the client session cookie is present and matches existingSession.dbscSessionId before allowing rotation.
    if (existingSession.dbscSessionId) {
      const rawClientSessionId = req.cookies?.['__Secure-session'] || req.cookies?.['__Host-session'] || req.cookies?.['dbsc_session'] || req.headers['sec-secure-session-id'] || req.headers['sec-session-id'];
      const clientSessionId = typeof rawClientSessionId === 'string' ? rawClientSessionId.replace(/^["']|["']$/g, '').trim() : rawClientSessionId;
      const cleanDbscId = typeof existingSession.dbscSessionId === 'string' ? existingSession.dbscSessionId.replace(/^["']|["']$/g, '').trim() : existingSession.dbscSessionId;
      if (existingSession.dbscEnforced === true && (!clientSessionId || clientSessionId !== cleanDbscId)) {
        clearAllAuthCookies(res);
        return res.status(403).json({ error: "DBSC binding failed: session cookie missing or mismatched on token refresh" });
      } else if (clientSessionId && clientSessionId !== cleanDbscId) {
        clearAllAuthCookies(res);
        return res.status(403).json({ error: "DBSC binding failed: session cookie mismatched on token refresh" });
      }
    }

    // Security: Rotate the refresh token to prevent replay attacks
    const rotationResult = await rotateRefreshToken(refreshToken, req);
    if (!rotationResult) {
      // ── Distinguish benign race loss from genuine replay/invalid token ──
      // Two tabs refreshing simultaneously: one wins the atomic rotation, the
      // loser previously got ALL cookies wiped + 403 (forced re-login). The
      // 30s previousTokenHash grace window exists precisely for this case, so
      // instead of a wipe we re-issue an access token and keep the client's
      // existing refresh cookie valid until the grace window closes.
      const racedSession = await findSessionByPreviousTokenHash(refreshToken);
      if (racedSession && racedSession.userId.toString() === user._id.toString()) {
        logger.info(`[Auth] Refresh race detected for user ${user._id} — re-issuing access token without logout.`);
        const accessToken = generateAccessToken(user._id, role, racedSession.dbscSessionId, racedSession.dbscEnforced);

        res.cookie('access_token', accessToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: getCookieSameSite(),
          maxAge: 15 * 60 * 1000,
        });
        setDbscSessionCookies(res, racedSession.dbscSessionId);

        if (typeof req.csrfToken === 'function') {
          const isCrossOrigin = process.env.CROSS_ORIGIN_FRONTEND === 'true';
          res.cookie('XSRF-TOKEN', req.csrfToken(), {
            httpOnly: false,
            secure: process.env.NODE_ENV === 'production' || isCrossOrigin,
            sameSite: isCrossOrigin ? 'lax' : getCookieSameSite(),
            maxAge: 30 * 24 * 60 * 60 * 1000,
          });
        }

        const racedUserPayload = {
          _id: user._id,
          eliteId: user.eliteId,
          snapId: user.snapId,
          idTier: user.idTier,
          idNumber: user.idNumber,
          email: user.email,
          username: user.username,
          usernameChangedAt: user.usernameChangedAt,
          firstName: user.firstName,
          lastName: user.lastName,
          phone: user.phone,
          company: user.company,
          website: user.website,
          bio: user.bio,
          avatar: user.avatar,
          role,
          createdAt: user.createdAt,
          lastLoginAt: user.lastLoginAt,
          isTester: role === 'master_admin' || role === 'admin' ? true : await isUserAuthorizedTester(user),
          subscription: role === 'master_admin' ? { tier: 'pro', status: 'active' } : getSubscriptionResponse(user),
          linkUsage: role === 'master_admin' ? { count: 0, resetAt: new Date() } : await resolveCurrentLinkUsage(user),
          clickUsage: user.clickUsage || { count: 0, resetAt: new Date() },
        };

        return res.status(200).json({
          ...racedUserPayload,
          user: racedUserPayload,
          refreshRaced: true, // Client keeps its current refresh cookie
        });
      }

      clearAllAuthCookies(res);
      return res.sendStatus(403);
    }

    if (!rotationResult.session?.dbscEnforced) {
      if (!rotationResult.session.dbscSessionId) {
        rotationResult.session.dbscSessionId = crypto.randomUUID();
      }
      // Persist challenge nonce and set cookies so Chrome can complete the registration flow
      await issueDbscRegistration(res, rotationResult.session);
    }

    // Generate new access token
    const accessToken = generateAccessToken(user._id, role, rotationResult.session?.dbscSessionId, rotationResult.session?.dbscEnforced);

    // Set new refresh token cookie
    res.cookie('jwt', rotationResult.newRefreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: getCookieSameSite(),
      maxAge: 15 * 60 * 1000,
    });

    // Ensure session cookies are set so legacy existing users receive them for DBSC binding
    setDbscSessionCookies(res, rotationResult.session?.dbscSessionId);

    // Re-seed XSRF-TOKEN cookie on refresh so long-lived tabs stay synced with 30d session
    if (typeof req.csrfToken === 'function') {
      const isCrossOrigin = process.env.CROSS_ORIGIN_FRONTEND === 'true';
      res.cookie('XSRF-TOKEN', req.csrfToken(), {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production' || isCrossOrigin,
        sameSite: isCrossOrigin ? 'lax' : getCookieSameSite(),
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
    }

    // Prepare user data (unified with getMe response)
    let userDataResponse;

    if (role === 'master_admin') {
      let masterSub = { tier: 'pro', status: 'active' };
      try {
        const mockKey = `ls:tester:mock_sub:${String(user.email || user._id).toLowerCase().trim()}`;
        const mockSub = await redisGet(mockKey);
        if (mockSub && typeof mockSub === 'object') {
          masterSub = mockSub;
        }
      } catch {
        // Fallback
      }

      userDataResponse = {
        _id: user._id,
        username: user.username,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: 'master_admin',
        isTester: true,
        avatar: user.avatar,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
        subscription: masterSub,
        linkUsage: { count: 0, resetAt: new Date() },
        clickUsage: { count: 0, resetAt: new Date() },
      };
    } else {
      userDataResponse = {
        _id: user._id,
        eliteId: user.eliteId,
        snapId: user.snapId,
        idTier: user.idTier,
        idNumber: user.idNumber,
        username: user.username,
        usernameChangedAt: user.usernameChangedAt,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        company: user.company,
        website: user.website,
        bio: user.bio,
        avatar: user.avatar,
        role: user.role,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
        subscription: getSubscriptionResponse(user),
        isTester: role === 'admin' ? true : await isUserAuthorizedTester(user),
        linkUsage: await resolveCurrentLinkUsage(user),
        clickUsage: user.clickUsage || { count: 0, resetAt: new Date() },
      };
    }

    res.json({
      accessToken: undefined, // ensure it's fully omitted if referenced
      user: userDataResponse,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get current user profile
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
  // Proactive DBSC Session Upgrade for existing sessions during /api/auth/me
  if (req.jwtDecoded && !req.jwtDecoded.dbscEnforced && req.cookies?.jwt) {
    try {
      const session = await validateSession(req.cookies.jwt);
      if (session && !session.dbscEnforced && !session.dbscChallenge) {
        if (!session.dbscSessionId) {
          session.dbscSessionId = crypto.randomUUID();
        }
        // issueDbscRegistration persists the nonce AND sets cookies — critical for Chrome to find the session
        await issueDbscRegistration(res, session);
      }
    } catch {
      // Ignore if session check fails during getMe
    }
  }

  if (req.user.role === 'master_admin') {
    let masterSub = req.user.subscription || { tier: 'pro', status: 'active' };
    try {
      const mockKey = `ls:tester:mock_sub:${String(req.user.email || req.user._id).toLowerCase().trim()}`;
      const mockSub = await redisGet(mockKey);
      if (mockSub && typeof mockSub === 'object') {
        masterSub = mockSub;
      }
    } catch {
      // Fallback
    }

    // Simplified profile for Master Admin
    return res.status(200).json({
      _id: req.user._id,
      username: req.user.username,
      email: req.user.email,
      firstName: req.user.firstName,
      lastName: req.user.lastName,
      role: 'master_admin',
      avatar: req.user.avatar,
      createdAt: req.user.createdAt,
      lastLoginAt: req.user.lastLoginAt,
      isTester: true,
      subscription: masterSub,
      linkUsage: { count: 0, resetAt: new Date() },
      clickUsage: { count: 0, resetAt: new Date() },
    });
  }

  const user = {
    _id: req.user._id,
    eliteId: req.user.eliteId,
    snapId: req.user.snapId,
    idTier: req.user.idTier,
    idNumber: req.user.idNumber,
    username: req.user.username,
    usernameChangedAt: req.user.usernameChangedAt,
    email: req.user.email,
    firstName: req.user.firstName,
    lastName: req.user.lastName,
    phone: req.user.phone,
    company: req.user.company,
    website: req.user.website,
    bio: req.user.bio,
    avatar: req.user.avatar,
    role: req.user.role,
    createdAt: req.user.createdAt,
    lastLoginAt: req.user.lastLoginAt,
    // Subscription & Usage data for frontend
    subscription: getSubscriptionResponse(req.user),
    isTester: req.user.role === 'admin' ? true : await isUserAuthorizedTester(req.user),
    linkUsage: await resolveCurrentLinkUsage(req.user),
    clickUsage: req.user.clickUsage || { count: 0, resetAt: new Date() },
  };
  res.status(200).json(user);
};

// @desc    Update user profile
// @route   PUT /api/auth/me
// @access  Private
const updateProfile = async (req, res, next) => {
  try {
    const result = updateProfileSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { firstName, lastName, phone, company, website, bio, username } = result.data;

    const user = await User.findById(req.user._id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    // Update Username if provided and different
    if (username && username !== user.username) {
      // 30-day cooldown check
      if (user.usernameChangedAt) {
        const daysSinceChange = (Date.now() - user.usernameChangedAt.getTime()) / (1000 * 60 * 60 * 24);
        if (daysSinceChange < 30) {
          const nextChangeDate = new Date(user.usernameChangedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
          res.status(400);
          throw new Error(`Username change cooldown active. You can change your username again on ${nextChangeDate.toLocaleDateString()}`);
        }
      }

      // Check reserved words
      if (isReservedWord(username)) {
        res.status(400);
        throw new Error('This username is not available');
      }

      // Check format
      if (!/^[a-z0-9_-]+$/.test(username)) {
        res.status(400);
        throw new Error('Username must be alphanumeric');
      }

      // Check uniqueness
      const usernameExists = await User.findOne({ username: username.toLowerCase() });
      if (usernameExists) {
        res.status(400);
        throw new Error('Username is already taken');
      }

      // Log username change to history
      await UsernameHistory.create({
        userId: user._id,
        userInternalId: user.internalId,
        previousUsername: user.username,
        newUsername: username.toLowerCase(),
        changedBy: null  // self-initiated
      });

      const oldUsername = user.username;
      // Update username and cooldown timestamp
      user.username = username.toLowerCase();
      user.usernameChangedAt = new Date();

      // Cache: mark new username as taken; release old username cache
      // Fire-and-forget — not critical for correctness, just a performance hint
      redisDel(`ls:username:taken:${oldUsername}`).catch(() => {});
      redisSet(`ls:username:taken:${user.username}`, 300, true).catch(() => {});
      bloomAdd('usernames', user.username).catch(() => {});
      // Also invalidate the bio cache since username changed
      redisDel(`ls:bio:${oldUsername}`).catch(() => {});
    }

    // Update fields
    if (firstName !== undefined) user.firstName = firstName;
    if (lastName !== undefined) user.lastName = lastName;
    if (phone !== undefined) user.phone = phone;
    if (company !== undefined) user.company = company;
    if (website !== undefined) user.website = website;
    if (bio !== undefined) user.bio = bio;

    await user.save();

    // Invalidate the auth middleware's user cache so next request picks up fresh profile
    await redisDel(`ls:user:${user._id}`);

    res.json({
      _id: user._id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      company: user.company,
      website: user.website,
      bio: user.bio,
      role: user.role,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Change user password
// @route   PUT /api/auth/change-password
// @access  Private
const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword || typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400);
      throw new Error('Current password and new password are required');
    }

    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400);
      throw new Error('New password must be between 8 and 128 characters');
    }

    if (!/[a-z]/.test(newPassword) || !/[A-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      res.status(400);
      throw new Error('New password must contain at least one lowercase letter, one uppercase letter, and one number');
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      res.status(404);
      throw new Error('User not found');
    }

    // Verify current password
    const isMatch = await user.matchPassword(currentPassword);
    if (!isMatch) {
      await recordFailedAuthAttempt(req.user.email, req);
      res.status(401);
      throw new Error('Current password is incorrect');
    }

    // Update password
    user.password = newPassword;
    await user.save();
    await redisDel(`ls:user:${req.user._id}`).catch(() => {});
    
    // Clear only email failed attempt lock (do not double-count username)
    await recordSuccessfulAuthAttempt(req.user.email);

    // Security: Terminate all other sessions after password change (preserve current session including 30s grace window)
    const currentToken = req.cookies.jwt;
    if (currentToken) {
      const currentTokenHash = hashToken(currentToken);
      const result = await Session.deleteMany({
        userId: req.user._id,
        tokenHash: { $ne: currentTokenHash },
        previousTokenHash: { $ne: currentTokenHash },
      });
      logger.info(`[Security] Password changed for user ${req.user._id}, terminated ${result.deletedCount} other sessions`);
    } else {
      const terminatedCount = await terminateAllUserSessions(req.user._id);
      logger.info(`[Security] Password changed for user ${req.user._id}, terminated ${terminatedCount} active sessions`);
    }

    res.json({
      message: 'Password changed successfully',
      sessionsTerminated: true
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Resend OTP for email verification
// @route   POST /api/auth/resend-otp
// @access  Public
const resendOTP = async (req, res, next) => {
  try {
    const { email } = req.body;

    // Validate email format using simple checks (ReDoS-safe)
    // Avoid vulnerable regex /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    // Validate email using Zod schema (reusing registerSchema's email part or similar)
    // Here we just check minimal validity since we look up by exact match anyway
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      res.status(400);
      throw new Error('Please provide a valid email address');
    }

    if (!email || !isValidEmail(email)) {
      res.status(400);
      throw new Error('Please provide a valid email address');
    }

    // Normalize and sanitize email for database query
    const sanitizedEmail = String(email).toLowerCase().trim();

    const user = await User.findOne({ email: sanitizedEmail }).select('+otpExpires');

    // Security: Don't reveal if user exists, is verified, or is banned
    if (!user || user.isVerified || !user.isActive) {
      return res.status(200).json({
        message: 'If an unverified account exists with this email, a new code has been sent.'
      });
    }

    // Rate limiting: Prevent spamming resend requests (60 second debounce)
    // otpExpires is 10 mins. If it expires in > 9 mins, it was just sent < 1 min ago.
    if (user.otpExpires && user.otpExpires > Date.now() + 9 * 60 * 1000) {
      return res.status(429).json({ error: 'Please wait before requesting another code' });
    }

    // Generate new OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const verificationToken = crypto.randomBytes(20).toString('hex');

    user.otp = hashOtp(otp); // hashed at rest
    user.otpExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
    user.verificationToken = verificationToken;
    user.verificationTokenExpires = Date.now() + 24 * 60 * 60 * 1000;
    await user.save();

    // Primary: cache OTP in Redis (hashed)
    await redisSet(`ls:otp:verify:${email.toLowerCase()}`, 600, hashOtp(otp));

    // Send email
    const emailContent = verificationEmail(user, verificationToken, otp);
    await sendEmail({
      email: user.email,
      subject: emailContent.subject,
      message: emailContent.html,
    });

    res.status(200).json({
      message: 'A new verification code has been sent to your email.'
    });

  } catch (error) {
    next(error);
  }
};

// @desc    Forgot Password - Send reset email
// @route   POST /api/auth/forgot-password
// @access  Public
const forgotPassword = async (req, res, next) => {
  try {
    // 1. Zod validation FIRST (no DB query yet)
    const result = forgotPasswordSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { email } = result.data;
    const normalizedEmail = email.toLowerCase().trim();
    const neutralResponse = {
      message: 'If an account exists with this email, you will receive password reset instructions shortly.',
      success: true,
    };

    // Per-email 60s cooldown (applied uniformly BEFORE revealing account existence)
    const cooldownKey = `ls:otp:reset:cooldown:${normalizedEmail}`;
    const inCooldown = await redisGet(cooldownKey);
    if (inCooldown) {
      return res.status(429).json({
        message: 'Please wait 60 seconds before requesting another password reset email.',
      });
    }
    await redisSet(cooldownKey, 60, '1').catch(() => {});

    // 2. Now query DB (include expiry fields for DB-level cooldown fallback when Redis is offline)
    const user = await User.findOne({ email: normalizedEmail }).select('+otpExpires +resetPasswordOtpExpires');

    // 3. Uniform neutral response for nonexistent or banned accounts
    if (!user || !user.isActive) {
      return res.status(200).json(neutralResponse);
    }

    // Unverified user: silently re-send verification email (if not within 60s DB debounce) and return SAME neutral response
    if (!user.isVerified) {
      if (!user.otpExpires || user.otpExpires <= Date.now() + 9 * 60 * 1000) {
        const otp = crypto.randomInt(100000, 1000000).toString();
        const hashedOtp = hashOtp(otp);
        const verificationToken = crypto.randomBytes(20).toString('hex');

        user.otp = hashedOtp;
        user.otpExpires = Date.now() + 10 * 60 * 1000;
        user.verificationToken = verificationToken;
        user.verificationTokenExpires = Date.now() + 24 * 60 * 60 * 1000;
        await user.save();

        await redisSet(`ls:otp:verify:${normalizedEmail}`, 600, hashedOtp);

        const emailContent = verificationEmail(user, verificationToken, otp);
        await sendEmail({
          email: user.email,
          subject: emailContent.subject,
          message: emailContent.html,
        });
      }

      return res.status(200).json(neutralResponse);
    }

    // DB-level 60s fallback debounce when Redis is unavailable
    if (user.resetPasswordOtpExpires && user.resetPasswordOtpExpires > Date.now() + 9 * 60 * 1000) {
      return res.status(429).json({
        message: 'Please wait 60 seconds before requesting another password reset email.',
      });
    }

    // 4. Generate reset tokens (hash OTP at rest in both MongoDB and Redis)
    const resetOtp = crypto.randomInt(100000, 1000000).toString();
    const hashedResetOtp = hashOtp(resetOtp);
    const resetToken = crypto.randomBytes(32).toString('hex');
    const hashedResetToken = crypto.createHash('sha256').update(resetToken).digest('hex');

    user.resetPasswordOtp = hashedResetOtp;
    user.resetPasswordOtpExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
    user.resetPasswordToken = hashedResetToken;
    user.resetPasswordExpires = Date.now() + 60 * 60 * 1000; // 1 hour
    await user.save();

    // Primary: cache hashed Reset OTP in Redis
    await redisSet(`ls:otp:reset:${normalizedEmail}`, 600, hashedResetOtp);

    // 5. Send reset email
    const emailContent = passwordResetEmail(user, resetToken, resetOtp);
    await sendEmail({
      email: user.email,
      subject: emailContent.subject,
      message: emailContent.html,
    });

    res.status(200).json(neutralResponse);

  } catch (error) {
    next(error);
  }
};

// @desc    Reset Password
// @route   POST /api/auth/reset-password
// @access  Public
const resetPassword = async (req, res, next) => {
  try {
    // 1. Zod validation FIRST (no DB query)
    const result = resetPasswordSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400);
      throw new Error(result.error.issues[0].message);
    }

    const { email, token, otp, newPassword } = result.data;
    let user;

    // 2. Find user by token OR by email+OTP
    if (token) {
      const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
      user = await User.findOne({
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: Date.now() }
      }).select('+resetPasswordToken +resetPasswordExpires');

      if (!user) {
        res.status(400);
        throw new Error('Invalid or expired reset link. Please request a new one.');
      }
    } else if (email && otp) {
      user = await User.findOne({ email: email.toLowerCase() }).select('+resetPasswordOtp +resetPasswordOtpExpires');

      if (!user) {
        res.status(400);
        throw new Error('Invalid email or OTP.');
      }

      // Primary: Check Reset OTP in Redis
      let otpValid = false;
      let checkedWithRedis = false;
      const redisOtp = await redisGet(`ls:otp:reset:${email.toLowerCase()}`);

      if (redisOtp !== undefined) {
        checkedWithRedis = true;
        if (redisOtp !== null) {
          const attemptsKey = `ls:otp:reset:attempts:${email.toLowerCase()}`;
          const attempts = await redisIncr(attemptsKey, 600);

          const incomingHash = hashOtp(otp);
          const storedVal = String(redisOtp);
          // Compare SHA-256 hash (also tolerate pre-deploy 6-digit values already in TTL window)
          const matchesHash = safeCompare(incomingHash, storedVal);
          const matchesLegacyPlain = storedVal.length === 6 && safeCompare(String(otp), storedVal);
          if (matchesHash || matchesLegacyPlain) {
            otpValid = true;
            await redisDel(`ls:otp:reset:${email.toLowerCase()}`, attemptsKey);
          } else {
            await recordFailedAuthAttempt(email, req);
            if (attempts >= 3) {
              await redisDel(`ls:otp:reset:${email.toLowerCase()}`, attemptsKey);
              res.status(400);
              throw new Error('Too many failed attempts. Your reset code has been invalidated. Please request a new one.');
            } else {
              const remaining = 3 - attempts;
              res.status(400);
              throw new Error(`Invalid reset code. ${remaining} attempt${remaining > 1 ? 's' : ''} remaining.`);
            }
          }
        }
      }

      if (checkedWithRedis) {
        if (!otpValid) {
          await recordFailedAuthAttempt(email, req);
          res.status(400);
          throw new Error('Your reset code has expired or is invalid. Please request a new one.');
        }
      } else {
        // Fallback: Check OTP in MongoDB
        if (!user.resetPasswordOtp || user.resetPasswordOtpExpires < Date.now()) {
          await recordFailedAuthAttempt(email, req);
          res.status(400);
          throw new Error('Your reset code has expired. Please request a new one.');
        }
        const incomingHash = hashOtp(otp);
        const storedVal = String(user.resetPasswordOtp || '');
        const matchesHash = safeCompare(incomingHash, storedVal);
        const matchesLegacyPlain = storedVal.length === 6 && safeCompare(String(otp), storedVal);
        if (!matchesHash && !matchesLegacyPlain) {
          await recordFailedAuthAttempt(email, req);
          res.status(400);
          throw new Error('Invalid reset code. Please check and try again.');
        }
      }
    } else {
      res.status(400);
      throw new Error('Provide either reset token or email + OTP.');
    }

    // 3. Update password & clear security rate limits
    await recordSuccessfulAuthAttempt(user.email, req);
    user.password = newPassword; // Will be hashed by pre-save hook
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    user.resetPasswordOtp = undefined;
    user.resetPasswordOtpExpires = undefined;
    await user.save();
    await redisDel(`ls:user:${user._id}`).catch(() => {});

    // Security: Terminate all active sessions on password reset
    const terminatedCount = await terminateAllUserSessions(user._id);
    logger.info(`[Security] Password reset for user ${user._id}, terminated ${terminatedCount} sessions`);

    // Optionally clear all refresh tokens to force re-login everywhere
    // user.refreshTokens = [];

    res.status(200).json({
      message: 'Password reset successful. You can now log in with your new password.'
    });

  } catch (error) {
    next(error);
  }
};

// @desc    Check username availability
// @route   GET /api/auth/check-username/:username
// @access  Public (rate limited)
const checkUsernameAvailability = async (req, res) => {
  try {
    const { username } = req.params;
    const ip = getUserIP(req);
    await recordUsernameCheck(ip);

    if (!username) {
      return res.json({ available: false, reason: 'invalid' });
    }

    const usernameLower = username.toLowerCase().trim();

    // Validate length
    if (usernameLower.length < 3 || usernameLower.length > 30) {
      return res.json({ available: false, reason: 'invalid' });
    }

    // Validate format
    if (!/^[a-z0-9_-]+$/.test(usernameLower)) {
      return res.json({ available: false, reason: 'invalid' });
    }

    // Check reserved words (no DB needed)
    if (isReservedWord(usernameLower)) {
      return res.json({ available: false, reason: 'reserved' });
    }

    // Check Redis negative-cache: if we know the username is taken, skip DB
    // We only cache "taken" results — never "available" to avoid stale false-positives.
    const cacheKey = `ls:username:taken:${usernameLower}`;
    const cachedTaken = await redisGet(cacheKey);
    if (cachedTaken === true) {
      return res.json({ available: false, reason: 'taken' });
    }

    // Check if exists in database (authoritative check via unique index)
    const exists = await User.findOne({ username: usernameLower }).select('_id').lean();

    if (exists) {
      // Cache "taken" for 5 minutes — username won't suddenly become available
      await redisSet(cacheKey, 300, true);
      // Self-healing: add to Bloom filter in case it was missing
      bloomAdd('usernames', usernameLower).catch(() => {});
      return res.json({ available: false, reason: 'taken' });
    }

    res.json({ available: true, reason: null });
  } catch (error) {
    logger.error('[Auth] Username check error:', error);
    res.status(500).json({ available: false, reason: 'error' });
  }
};

export { registerUser, loginUser, logoutUser, refreshAccessToken, getMe, updateProfile, changePassword, verifyEmail, verifyOTP, resendOTP, forgotPassword, resetPassword, checkUsernameAvailability };
