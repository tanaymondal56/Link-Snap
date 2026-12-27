import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import logger from '../utils/logger.js';
import { isCloudflareEgressIP } from '../utils/ipUtils.js';
import { safeCompare } from '../utils/cryptoUtils.js';

// IP Whitelist Middleware for Admin Panel Protection
// Only localhost is allowed by default. Add trusted IPs to .env
const envAllowedIPs = process.env.ADMIN_WHITELIST_IPS ? process.env.ADMIN_WHITELIST_IPS.split(',').map(ip => ip.trim()) : [];
const envTrustedProxies = process.env.TRUSTED_PROXIES ? process.env.TRUSTED_PROXIES.split(',').map(ip => ip.trim()) : [];

const allowedIPs = [
  ...envAllowedIPs
];

// Security: Only log count of configured IPs, not the actual sensitive IP values
if (allowedIPs.length > 0) {
  logger.info(`🛡️ [Security Config] Admin Whitelist configured with ${allowedIPs.length} custom IP(s)`);
}
if (envTrustedProxies.length > 0) {
  logger.info(`🛡️ [Security Config] Trusted Proxies configured with ${envTrustedProxies.length} proxy(ies)`);
}

// Localhost IP patterns (these are always allowed)
const localhostPatterns = [
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
];

/**
 * Check if IP is in K8s CNI or Tailscale subnet
 */
const isInternalProxySubnet = (ip) => {
  if (!ip || typeof ip !== 'string') return false;
  const normalized = ip.replace(/^::ffff:/, '');
  
  // K8s Flannel/Calico/VPC subnets (10.42.*, 10.244.*, 10.0.*)
  if (normalized.startsWith('10.42.') || normalized.startsWith('10.244.') || normalized.startsWith('10.0.')) return true;

  // Docker/OCI internal bridge (172.16.0.0/12) & Tailscale CGNAT subnet (100.64.0.0/10)
  const parts = normalized.split('.');
  if (parts.length === 4) {
    const first = parseInt(parts[0], 10);
    const second = parseInt(parts[1], 10);
    if (first === 172 && second >= 16 && second <= 31) return true;
    if (first === 100 && second >= 64 && second <= 127) return true;
  }
  return false;
};

const isAuthenticatedBFF = (req) => {
  const bffSecret = process.env.BFF_SECRET?.trim();
  if (!bffSecret) return false;
  return (
    req.headers?.['x-linksnap-bff'] === 'true' &&
    safeCompare(req.headers?.['x-linksnap-bff-secret'], bffSecret)
  );
};

// Helper: Check IP Logic
const checkIpAccess = (req) => {
  // Get the actual connection IP (not from headers - can't be spoofed)
  const socketIP = req.socket?.remoteAddress || req.connection?.remoteAddress || '';
  const normalizedSocketIP = socketIP.replace(/^::ffff:/, '');

  // Check if request is coming from a trusted proxy:
  const isDirectLocalhost = localhostPatterns.includes(socketIP) ||
    localhostPatterns.includes(normalizedSocketIP) ||
    normalizedSocketIP === '127.0.0.1' ||
    normalizedSocketIP.startsWith('127.');

  const isFromTrustedProxy = isDirectLocalhost ||
    envTrustedProxies.includes(normalizedSocketIP) ||
    isInternalProxySubnet(normalizedSocketIP);

  // Only read forwarded headers AFTER verifying the direct socket is a trusted proxy
  let clientIP;
  let usedForwardedHeader = false;
  if (isFromTrustedProxy) {
    const cfConnectingIP = typeof req.headers['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'].trim() : null;
    const cfVisitorIP = typeof req.headers['cf-visitor-ip'] === 'string' ? req.headers['cf-visitor-ip'].trim() : null;
    const authenticatedBFF = isAuthenticatedBFF(req);

    if (authenticatedBFF && cfVisitorIP && !isInternalProxySubnet(cfVisitorIP) && !isCloudflareEgressIP(cfVisitorIP)) {
      clientIP = cfVisitorIP;
      usedForwardedHeader = true;
    } else if (cfConnectingIP && !isInternalProxySubnet(cfConnectingIP) && !isCloudflareEgressIP(cfConnectingIP)) {
      clientIP = cfConnectingIP;
      usedForwardedHeader = true;
    } else if (cfVisitorIP && !isInternalProxySubnet(cfVisitorIP) && !isCloudflareEgressIP(cfVisitorIP)) {
      clientIP = cfVisitorIP;
      usedForwardedHeader = true;
    } else if (req.realUserIP && !isInternalProxySubnet(req.realUserIP) && !isCloudflareEgressIP(req.realUserIP)) {
      clientIP = req.realUserIP;
      usedForwardedHeader = Boolean(cfConnectingIP || cfVisitorIP);
    } else {
      clientIP = cfConnectingIP || cfVisitorIP || req.realUserIP || req.ip || socketIP || 'unknown';
      usedForwardedHeader = Boolean(cfConnectingIP || cfVisitorIP);
    }
  } else {
    // Direct untrusted connection - use socket IP, ignore all spoofable proxy headers
    clientIP = socketIP || 'unknown';
  }

  // Normalize IPv6-mapped IPv4 addresses (e.g., ::ffff:192.168.1.5 -> 192.168.1.5)
  const normalizedIP = clientIP.replace(/^::ffff:/, '');

  // Only grant localhost bypass when the direct connection itself is loopback (never via spoofed proxy headers)
  const isLocalhost = isDirectLocalhost && !usedForwardedHeader && (
    localhostPatterns.includes(clientIP) ||
    localhostPatterns.includes(normalizedIP) ||
    normalizedIP === '127.0.0.1' ||
    normalizedIP.startsWith('127.')
  );

  // Check if IP is in the allowed list
  const isInAllowedList = allowedIPs.some(ip => {
    return normalizedIP === ip || clientIP === ip;
  });

  const isAllowed = isLocalhost || isInAllowedList;

  return { isAllowed, clientIP, socketIP, normalizedIP };
};

// 1. Standard IP Whitelist (With Token Bypass)
export const ipWhitelist = async (req, res, next) => {
  try {
    const { isAllowed, clientIP, socketIP, normalizedIP } = checkIpAccess(req);

    // Set the flag on the request object
    req.isWhitelistedIP = isAllowed;

    if (isAllowed) {
      logger.debug(`[IP Whitelist] ✅ Allowed: ${clientIP} (socket: ${socketIP}, normalized: ${normalizedIP})`);
      return next();
    }

    // === BYPASS: Check for valid Admin Token (Cookie or Bearer header) ===
    let token = req.cookies?.access_token;
    if (!token && req.headers.authorization?.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
        if (decoded.type === 'appeal' || decoded.aud === 'ban-appeal') {
          return res.status(404).json({ message: 'Not Found' });
        }

        // Check if user is a regular admin
        const user = await User.findById(decoded.id).select('role isActive').lean();

        if (user && user.role === 'admin' && user.isActive) {
          logger.info(`[IP Whitelist] 🔓 Bypass by Admin Token: ${user._id} (${clientIP})`);
          return next();
        }

        // Also check if it's a MasterAdmin (different model)
        if (decoded.type === 'master' || decoded.role === 'master_admin') {
          // Import dynamically to avoid circular dependency issues
          const MasterAdmin = (await import('../models/MasterAdmin.js')).default;
          const masterAdmin = await MasterAdmin.findById(decoded.id).select('_id');
          
          if (masterAdmin) {
            logger.info(`[IP Whitelist] 🔓 Bypass by Master Admin Token: ${masterAdmin._id} (${clientIP})`);
            return next();
          }
        }
      } catch (jwtErr) {
        // Return 404 (not 401) to preserve Ghost Mode — 401 would confirm the admin route exists
        logger.warn(`[IP Whitelist] Token bypass failed from non-whitelisted IP ${clientIP}: ${jwtErr.message}`);
        return res.status(404).json({ message: 'Not Found' });
      }
    }

    // Return 404 to hide the existence of admin routes
    logger.warn(`[IP Whitelist] 🚫 BLOCKED admin access from: ${clientIP} (socket: ${socketIP}, normalized: ${normalizedIP}).`);
    return res.status(404).json({ message: 'Not Found' });
  } catch (error) {
    logger.error(`[IP Whitelist] ERROR: ${error.message}`);
    // On crash, fail closed (404/500)
    // Return explicit error in dev for debugging
    if (process.env.NODE_ENV === 'development') {
      return res.status(500).json({ message: 'Middleware Error', error: error.message, stack: error.stack });
    }
    return res.status(404).json({ message: 'Not Found' });
  }
};

// 2. Strict IP Whitelist (With Token Bypass for Authenticated Admins)
export const strictIpWhitelist = async (req, res, next) => {
  try {
    const { isAllowed, clientIP, socketIP, normalizedIP } = checkIpAccess(req);

    req.isWhitelistedIP = isAllowed;

    if (isAllowed) {
      logger.debug(`[Strict IP] ✅ Allowed: ${clientIP} (socket: ${socketIP}, normalized: ${normalizedIP})`);
      return next();
    }

    // === BYPASS: Check for valid Admin Token ===
    let token = req.cookies?.access_token;
    if (!token && req.headers.authorization?.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
        if (decoded.type === 'appeal' || decoded.aud === 'ban-appeal') {
          return res.status(404).json({ message: 'Not Found' });
        }
        const user = await User.findById(decoded.id).select('role isActive').lean();

        if (user && user.role === 'admin' && user.isActive) {
          logger.info(`[Strict IP] 🔓 Bypass by Admin Token: ${user._id} (${clientIP})`);
          return next();
        }

        if (decoded.type === 'master' || decoded.role === 'master_admin') {
          const MasterAdmin = (await import('../models/MasterAdmin.js')).default;
          const masterAdmin = await MasterAdmin.findById(decoded.id).select('_id');
          if (masterAdmin) {
            logger.info(`[Strict IP] 🔓 Bypass by Master Admin Token: ${masterAdmin._id} (${clientIP})`);
            return next();
          }
        }
      } catch (jwtErr) {
        logger.warn(`[Strict IP] Token bypass failed from non-whitelisted IP ${clientIP}: ${jwtErr.message}`);
        return res.status(404).json({ message: 'Not Found' });
      }
    }

    logger.warn(`[Strict IP] 🚫 BLOCKED critical action from: ${clientIP} (socket: ${socketIP}, normalized: ${normalizedIP})`);
    return res.status(404).json({ message: 'Not Found' });
  } catch (error) {
    logger.error(`[Strict IP] ERROR: ${error.message}`);
    if (process.env.NODE_ENV === 'development') {
      return res.status(500).json({ message: 'Middleware Error', error: error.message, stack: error.stack });
    }
    return res.status(404).json({ message: 'Not Found' });
  }
};

export default ipWhitelist;
