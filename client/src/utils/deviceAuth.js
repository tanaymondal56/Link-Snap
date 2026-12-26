import {
  startAuthentication,
  startRegistration,
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  sendSignal,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import api from '../api/axios';

// LocalStorage key - slightly obfuscated
// Uses a hash-like key to be less obvious in DevTools
const DEVICE_KEY = '_lsa_' + btoa('dk').slice(0, 4);

// Timeout for network requests (10 seconds)
const AUTH_TIMEOUT = 10000;

// Cached server-authoritative WebAuthn RP ID (populated from server options / GET /.d/devices)
let cachedServerRpId = null;

/**
 * Check if device has a valid trusted marker
 * Validates that the marker exists and is a valid non-empty string
 */
export const hasTrustedDeviceMarker = () => {
  if (typeof window === 'undefined') return false;
  try {
    const marker = localStorage.getItem(DEVICE_KEY);
    // Validate: must exist, be non-empty, and look like a valid ID (alphanumeric/base64)
    if (!marker || typeof marker !== 'string' || marker.length < 10) {
      return false;
    }
    return true;
  } catch {
    // localStorage access can fail in some contexts (e.g., incognito on some browsers)
    return false;
  }
};

/**
 * Get the trusted device marker value (for debug/comparison purposes)
 */
export const getTrustedDeviceMarker = () => {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
};

/**
 * Set trusted device marker after successful registration
 */
export const setTrustedDeviceMarker = (credentialId) => {
  try {
    localStorage.setItem(DEVICE_KEY, credentialId);
  } catch (error) {
    console.warn('[DeviceAuth] Could not save device marker:', error);
  }
};

/**
 * Clear trusted device marker (on revocation or logout from device)
 */
export const clearTrustedDeviceMarker = () => {
  try {
    localStorage.removeItem(DEVICE_KEY);
    localStorage.removeItem(BIO_AUTH_TIME_KEY);
  } catch (error) {
    console.warn('[DeviceAuth] Could not clear device marker:', error);
  }
};

// Bio auth timestamp key for 24h re-auth policy
const BIO_AUTH_TIME_KEY = 'ls_bio_auth_at';
// Configurable re-auth duration (default 24 hours)
// Set VITE_BIO_REAUTH_HOURS in .env to override
const parsedHours = parseInt(import.meta.env.VITE_BIO_REAUTH_HOURS, 10);
const BIO_AUTH_EXPIRY_HOURS = Number.isNaN(parsedHours) ? 24 : parsedHours;
const BIO_AUTH_EXPIRY_MS = BIO_AUTH_EXPIRY_HOURS * 60 * 60 * 1000;

/**
 * Set last biometric auth timestamp
 */
export const setLastBioAuthTime = () => {
  try {
    localStorage.setItem(BIO_AUTH_TIME_KEY, Date.now().toString());
  } catch (error) {
    console.warn('[DeviceAuth] Could not save bio auth time:', error);
  }
};

/**
 * Get last biometric auth timestamp
 * @returns {number|null} Timestamp in ms or null if not set
 */
export const getLastBioAuthTime = () => {
  try {
    const time = localStorage.getItem(BIO_AUTH_TIME_KEY);
    const parsed = time ? parseInt(time, 10) : null;
    return (parsed && !Number.isNaN(parsed)) ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * Check if biometric auth has expired (>24h since last bio auth)
 * @returns {boolean} True if expired or never authenticated via bio
 */
export const isBioAuthExpired = () => {
  const lastAuth = getLastBioAuthTime();
  if (!lastAuth) return true; // Never authenticated via bio
  return (Date.now() - lastAuth) > BIO_AUTH_EXPIRY_MS;
};

/**
 * Check if browser supports WebAuthn
 */
export const supportsWebAuthn = () => {
  return browserSupportsWebAuthn();
};

/**
 * Robust asynchronous check for passkey / platform authenticator support
 */
export const checkBiometricsAvailable = async () => {
  if (!browserSupportsWebAuthn()) return false;
  try {
    // Server strictly enforces authenticatorAttachment: 'platform'
    return await platformAuthenticatorIsAvailable();
  } catch {
    return false;
  }
};

/**
 * Safely cancel any in-flight WebAuthn prompt (e.g. on unmount or tab switch)
 */
export const cancelWebAuthnCeremony = () => {
  try {
    WebAuthnAbortService.cancelCeremony();
  } catch (e) {
    console.warn('[DeviceAuth] Could not cancel ceremony:', e);
  }
};

/**
 * Detects whether an error was caused by a user cancelling, dismissing, or aborting the passkey prompt.
 */
export const isWebAuthnCancellation = (error) => {
  if (!error) return false;
  return (
    error.name === 'NotAllowedError' ||
    error.name === 'AbortError' ||
    error.code === 'ERROR_CEREMONY_ABORTED' ||
    (error.code === 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY' &&
      (error.cause?.name === 'NotAllowedError' || error.cause?.name === 'AbortError')) ||
    error.cause?.name === 'NotAllowedError' ||
    error.cause?.name === 'AbortError' ||
    (typeof error.message === 'string' &&
      (error.message.toLowerCase().includes('not allowed') || error.message.toLowerCase().includes('aborted')))
  );
};

/**
 * Get device info for registration
 */
export const getDeviceInfo = () => {
  const ua = navigator.userAgent;
  
  // Detect OS
  let os = 'Unknown';
  if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac')) os = 'macOS';
  else if (ua.includes('Linux')) os = 'Linux';

  // Detect browser
  let browser = 'Unknown';
  if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Edge')) browser = 'Edge';
  else if (ua.includes('Chrome')) browser = 'Chrome';

  // Detect device model (simplified)
  let model = 'Unknown Device';
  if (ua.includes('iPhone')) {
    model = 'iPhone';
  } else if (ua.includes('iPad')) {
    model = 'iPad';
  } else if (ua.includes('Android')) {
    model = 'Android Device';
  } else if (ua.includes('Windows')) {
    model = 'Windows PC';
  } else if (ua.includes('Mac')) {
    model = 'Mac';
  }

  // Check if PWA
  const isPWA = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  if (isPWA) {
    browser = `${browser} (PWA)`;
  }

  return { os, browser, model };
};

/**
 * Helper: Create timeout promise
 */
const createTimeout = (ms) => {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error('timeout')), ms);
  });
};

/**
 * Start biometric authentication
 * Returns: { success: boolean, userId?: string, accessToken?: string, error?: string }
 */
export const authenticateWithBiometric = async () => {
  // Check if online first
  if (!navigator.onLine) {
    return { success: false, error: 'You appear to be offline. Check your connection.' };
  }

  try {
    // 1. Get challenge from server with timeout
    const challengePromise = api.post('/.d/challenge');
    const { data: rawOptions } = await Promise.race([
      challengePromise,
      createTimeout(AUTH_TIMEOUT)
    ]);
    
    // Separate backend tracking challengeId from WebAuthn options
    const { challengeId, ...authOptions } = rawOptions || {};
    if (!authOptions || !authOptions.challenge) {
      throw new Error('Invalid authentication options received from server');
    }

    // 2. Start WebAuthn authentication (has its own timeout via options.timeout)
    const authResponse = await startAuthentication({ optionsJSON: authOptions });
    
    // 3. Verify with server with timeout
    const verifyPromise = api.post('/.d/verify', {
      response: authResponse,
      challengeId,
    });
    
    const { data: result } = await Promise.race([
      verifyPromise,
      createTimeout(AUTH_TIMEOUT)
    ]);
    
    if (result.success) {
      // Token is managed via httpOnly cookies
      // Save/Refresh the trusted device marker so we default to bio next time
      setTrustedDeviceMarker(result.deviceId);
      // Save bio auth timestamp for 24h re-auth policy
      setLastBioAuthTime();
      
      // The setAccessToken in axios is handled by the caller via setUser
      
      return { 
        success: true, 
        userId: result._id,
        accessToken: result.accessToken,
        user: {
          _id: result._id,
          email: result.email,
          firstName: result.firstName,
          lastName: result.lastName,
          role: result.role,
        }
      };
    }
    
    return { success: false, error: 'Verification failed' };
  } catch (error) {
    cancelWebAuthnCeremony();
    
    // User cancelled or aborted
    if (isWebAuthnCancellation(error)) {
      return { success: false, error: 'cancelled' };
    }

    console.error('[Biometric Auth] Error:', error);
    
    // Invalid authenticator state (e.g., credential not found on device) -> purge stale marker
    if (error.name === 'InvalidStateError') {
      clearTrustedDeviceMarker();
      return { success: false, error: 'Device credential not found. Please re-register this device.' };
    }
    
    if (error.response?.status === 400 && error.response.data?.message?.includes('credential')) {
      clearTrustedDeviceMarker();
    }
    if (error.response?.status === 404) {
      clearTrustedDeviceMarker();
    }
    
    // Timeout
    if (error.message === 'timeout') {
      return { success: false, error: 'Request timed out. Please try again.' };
    }
    
    // Network error (no response from server)
    if (!error.response) {
      if (!navigator.onLine) {
        return { success: false, error: 'You appear to be offline. Check your connection.' };
      }
      return { success: false, error: 'Cannot reach server. Please try again later.' };
    }
    
    // Rate limited
    if (error.response?.status === 429) {
      const retryAfter = error.response.data?.retryAfter || 30;
      return { success: false, error: `Too many attempts. Try again in ${retryAfter} seconds.` };
    }
    
    // Challenge expired
    if (error.response?.status === 410) {
      return { success: false, error: 'Session expired. Please try again.' };
    }
    
    // Server errors
    if (error.response?.status >= 500) {
      return { success: false, error: 'Server error. Please try again later.' };
    }
    
    // Device not found (credential ID not in database) -> purge stale marker
    if (error.response?.status === 400 && error.response.data?.message?.includes('credential')) {
      clearTrustedDeviceMarker();
      return { success: false, error: 'Device not recognized. Please re-register this device.' };
    }
    
    return { success: false, error: error.response?.data?.message || error.message || 'Authentication failed' };
  }
};

/**
 * Register a new device (requires admin to be logged in and on whitelisted IP)
 */
export const registerDevice = async (deviceName = null) => {
  // Check if online first
  if (!navigator.onLine) {
    return { success: false, error: 'You appear to be offline. Check your connection.' };
  }

  try {
    const deviceInfo = getDeviceInfo();
    
    // 1. Get registration options from server with timeout
    const optionsPromise = api.post('/.d/register/options');
    const { data: options } = await Promise.race([
      optionsPromise,
      createTimeout(AUTH_TIMEOUT)
    ]);
    
    if (!options || !options.challenge) {
      throw new Error('Invalid registration options received from server');
    }

    if (options.rp?.id) {
      cachedServerRpId = options.rp.id;
    }

    // 2. Start WebAuthn registration
    const regResponse = await startRegistration({ optionsJSON: options });
    
    // 3. Verify with server with timeout
    const verifyPromise = api.post('/.d/register/verify', {
      response: regResponse,
      deviceName: deviceName || `${deviceInfo.model} - ${deviceInfo.browser}`,
      deviceInfo,
    });
    
    const { data: result } = await Promise.race([
      verifyPromise,
      createTimeout(AUTH_TIMEOUT)
    ]);
    
    if (result.success) {
      // Store device marker in localStorage
      setTrustedDeviceMarker(result.deviceId);
      setLastBioAuthTime();
      return { success: true, deviceId: result.deviceId };
    }
    
    return { success: false, error: 'Registration failed' };
  } catch (error) {
    cancelWebAuthnCeremony();
    
    // User cancelled or aborted
    if (isWebAuthnCancellation(error)) {
      return { success: false, error: 'cancelled' };
    }

    console.error('[Device Registration] Error:', error);
    
    // Credential already exists on this device (trying to register same authenticator twice)
    if (error.name === 'InvalidStateError') {
      return { success: false, error: 'This authenticator is already registered. Try a different one.' };
    }
    
    // Timeout
    if (error.message === 'timeout') {
      return { success: false, error: 'Request timed out. Please try again.' };
    }
    
    // Network error (no response from server)
    if (!error.response) {
      if (!navigator.onLine) {
        return { success: false, error: 'You appear to be offline. Check your connection.' };
      }
      return { success: false, error: 'Cannot reach server. Please try again later.' };
    }
    
    // Device limit reached
    if (error.response?.status === 400 && error.response.data?.message?.includes('Maximum')) {
      return { success: false, error: error.response.data.message };
    }
    
    // IP not whitelisted (shouldn't happen if UI is correct, but just in case)
    if (error.response?.status === 403 || error.response?.status === 404) {
      return { success: false, error: 'Registration only allowed from whitelisted IPs.' };
    }
    
    // Unauthorized (session expired)
    if (error.response?.status === 401) {
      return { success: false, error: 'Session expired. Please log in again.' };
    }
    
    // Server errors
    if (error.response?.status >= 500) {
      return { success: false, error: 'Server error. Please try again later.' };
    }
    
    return { success: false, error: error.response?.data?.message || error.message || 'Registration failed' };
  }
};

/**
 * Get list of registered devices
 */
export const getDevices = async () => {
  try {
    const response = await api.get('/.d/devices');
    const { data, headers } = response;
    const devices = Array.isArray(data)
      ? data
      : Array.isArray(data?.devices)
        ? data.devices
        : [];
    const serverRpId =
      (!Array.isArray(data) && (data?.rpId || data?.rpID)) ||
      headers?.['x-webauthn-rp-id'] ||
      null;
    if (serverRpId) {
      cachedServerRpId = serverRpId;
    }
    return { success: true, devices, rpId: serverRpId || cachedServerRpId };
  } catch (error) {
    if (!error.response) {
      return { success: false, error: 'Cannot reach server. Please try again later.' };
    }
    if (error.response?.status === 401) {
      return { success: false, error: 'Session expired. Please log in again.' };
    }
    if (error.response?.status >= 500) {
      return { success: false, error: 'Server error. Please try again later.' };
    }
    return { success: false, error: error.response?.data?.message || error.message || 'Failed to load devices' };
  }
};

/**
 * Update device name
 */
export const updateDeviceName = async (deviceId, newName) => {
  try {
    const { data } = await api.patch(`/.d/devices/${deviceId}`, { deviceName: newName });
    return { success: true, deviceName: data.deviceName };
  } catch (error) {
    if (error.response?.status === 401) {
      return { success: false, error: 'Session expired. Please log in again.' };
    }
    if (error.response?.status === 404) {
      return { success: false, error: 'Device not found. It may have been revoked.' };
    }
    return { success: false, error: error.response?.data?.message || error.message || 'Failed to update device' };
  }
};

/**
 * Revoke a specific device
 */
export const revokeDevice = async (deviceId, credentialId = null) => {
  try {
    const response = await api.delete(`/.d/devices/${deviceId}`);
    const credIdToSignal = credentialId || response.data?.credentialId;
    
    // If revoking current device, clear marker
    try {
      const currentMarker = localStorage.getItem(DEVICE_KEY);
      if (currentMarker === deviceId) {
        clearTrustedDeviceMarker();
      }
    } catch {
      // localStorage access failed, marker may already be gone
    }

    // WebAuthn Signal API (v14): notify credential manager that this passkey is revoked
    try {
      if (
        credIdToSignal &&
        typeof window !== 'undefined' &&
        typeof window.PublicKeyCredential?.signalUnknownCredential === 'function'
      ) {
        const rpId =
          response.data?.rpId ||
          response.data?.rpID ||
          cachedServerRpId ||
          (window.location.hostname === 'localhost'
            ? 'localhost'
            : window.location.hostname.replace(/^beta\./, ''));
        await sendSignal({
          signalName: 'unknownCredential',
          rpID: rpId,
          credentialID: credIdToSignal,
        });
      }
    } catch {
      // Signal API is non-blocking enhancement
    }
    
    return { success: true };
  } catch (error) {
    if (error.response?.status === 401) {
      return { success: false, error: 'Session expired. Please log in again.' };
    }
    if (error.response?.status === 404) {
      return { success: true }; // Device already gone, treat as success
    }
    if (error.response?.status >= 500) {
      return { success: false, error: 'Server error. Please try again later.' };
    }
    return { success: false, error: error.response?.data?.message || error.message || 'Failed to revoke device' };
  }
};

/**
 * Revoke all devices
 */
export const revokeAllDevices = async () => {
  try {
    await api.delete('/.d/devices');
    clearTrustedDeviceMarker();
    return { success: true };
  } catch (error) {
    if (error.response?.status === 401) {
      return { success: false, error: 'Session expired. Please log in again.' };
    }
    if (error.response?.status >= 500) {
      return { success: false, error: 'Server error. Please try again later.' };
    }
    return { success: false, error: error.response?.data?.message || error.message || 'Failed to revoke devices' };
  }
};

/**
 * Verify that the current user's passkey is still present and valid
 * (health-check — performs a real WebAuthn assertion but creates NO session).
 * Returns: { success: boolean, device?: { _id, deviceName }, error?: string }
 */
export const verifyPasskey = async (deviceId = null) => {
  if (!supportsWebAuthn()) {
    return { success: false, error: 'This browser does not support passkeys.' };
  }
  if (!navigator.onLine) {
    return { success: false, error: 'You appear to be offline. Check your connection.' };
  }

  try {
    // 1. Get a user-scoped challenge (optionally narrowed to a specific deviceId)
    const targetDeviceId = typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : null;
    const payload = {};
    if (targetDeviceId) {
      payload.deviceId = targetDeviceId;
    }

    const optionsPromise = api.post('/.d/verify-passkey/options', payload);
    const { data: rawOptions } = await Promise.race([optionsPromise, createTimeout(AUTH_TIMEOUT)]);

    const { challengeId, ...authOptions } = rawOptions || {};
    if (!authOptions || !authOptions.challenge) {
      throw new Error('Invalid verification options received from server');
    }

    // 2. User gesture: browser prompts for the passkey (biometric/PIN)
    const authResponse = await startAuthentication({ optionsJSON: authOptions });

    // 3. Server verifies the assertion — no tokens, counter updated
    const verifyPromise = api.post('/.d/verify-passkey', {
      response: authResponse,
      challengeId,
    });
    const { data: result } = await Promise.race([verifyPromise, createTimeout(AUTH_TIMEOUT)]);

    if (result.verified) {
      setLastBioAuthTime();
      return { success: true, device: result.device };
    }
    return { success: false, error: 'Verification failed' };
  } catch (error) {
    cancelWebAuthnCeremony();

    // User cancelled or aborted
    if (isWebAuthnCancellation(error)) {
      return { success: false, error: 'cancelled' };
    }

    console.error('[Passkey Verify] Error:', error);
    if (error.name === 'InvalidStateError') {
      clearTrustedDeviceMarker();
      return { success: false, error: 'Passkey not found on this device. It may have been removed.' };
    }
    if (error.message === 'timeout') {
      return { success: false, error: 'Request timed out. Please try again.' };
    }
    if (!error.response) {
      return { success: false, error: navigator.onLine ? 'Cannot reach server. Please try again later.' : 'You appear to be offline.' };
    }
    if (error.response?.status === 400 && error.response.data?.message?.includes('passkey')) {
      clearTrustedDeviceMarker();
      return { success: false, error: error.response.data.message };
    }
    if (error.response?.status === 404) {
      clearTrustedDeviceMarker();
      return { success: false, error: error.response?.data?.message || 'No active passkey registered for your account.' };
    }
    if (error.response?.status === 429) {
      const retryAfter = error.response.data?.retryAfter || 30;
      return { success: false, error: 'Too many attempts. Try again in ' + retryAfter + ' seconds.' };
    }
    if (error.response?.status === 410) {
      return { success: false, error: 'Challenge expired. Please try again.' };
    }
    return { success: false, error: error.response?.data?.message || error.message || 'Verification failed' };
  }
};
