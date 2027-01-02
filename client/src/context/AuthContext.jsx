import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import api, { refreshSession } from '../api/axios';
import showToast from '../utils/toastUtils';
import { clearLinksCache } from '../utils/offlineCache';
import { clearQueryCache } from '../utils/queryCache';

const clearUserLocalStorage = () => {
  try {
    localStorage.removeItem('ls_auth_user');
    localStorage.removeItem('ls_auth_cached_at');
    localStorage.removeItem('ls_bio_auth_at');
    localStorage.removeItem('linksnap_create_link_draft');
    localStorage.removeItem('changelog_draft');
    clearLinksCache();
    clearQueryCache();
  } catch {
    /* ignore storage errors */
  }
};

const AuthContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);

// ──  privacy trim ─────────────────────────────────────────────────────────
// Only non-sensitive, UI-necessary fields are cached in localStorage. PII
// (email, phone, company, website, bio) is fetched fresh from /auth/refresh
// on every load instead of sitting in storage for a week.
const CACHE_ALLOWED_FIELDS = [
  '_id', 'username', 'firstName', 'lastName', 'avatar',
  'role', 'idTier', 'eliteId', 'snapId', 'isTester',
];
const sanitizeForCache = (u) => {
  if (!u || typeof u !== 'object') return null;
  const out = {};
  for (const key of CACHE_ALLOWED_FIELDS) {
    if (u[key] !== undefined) out[key] = u[key];
  }
  // Minimal subscription info for instant tier-gating paint (no billing details)
  if (u.subscription) {
    out.subscription = { tier: u.subscription.tier, status: u.subscription.status };
  }
  return out;
};

export const AuthProvider = ({ children }) => {
  // Max age for cached auth state
  const AUTH_CACHE_MAX_AGE = 24 * 60 * 60 * 1000;

  // Persisted Auth: Try to load cached user from localStorage for instant UI
  const [user, setUser] = useState(() => {
    try {
      const cached = localStorage.getItem('ls_auth_user');
      const cachedAt = localStorage.getItem('ls_auth_cached_at');

      if (cached && cachedAt) {
        const age = Date.now() - parseInt(cachedAt, 10);
        // Only use cache if within max age
        if (age < AUTH_CACHE_MAX_AGE) {
          return JSON.parse(cached);
        } else {
          // Cache expired - clear it
          localStorage.removeItem('ls_auth_user');
          localStorage.removeItem('ls_auth_cached_at');
        }
      }
    } catch {
      /* ignore parse errors */
    }
    return null;
  });

  // Loading only true if we have no valid cached state to show
  const [loading, setLoading] = useState(() => {
    try {
      const cached = localStorage.getItem('ls_auth_user');
      const cachedAt = localStorage.getItem('ls_auth_cached_at');
      if (cached && cachedAt) {
        const age = Date.now() - parseInt(cachedAt, 10);
        return age >= AUTH_CACHE_MAX_AGE;
      }
      return true;
    } catch {
      return true;
    }
  });
  const [authModal, setAuthModal] = useState({ isOpen: false, tab: 'login' });

  // Persist user to localStorage whenever it changes (with timestamp)
  useEffect(() => {
    try {
      if (user) {
        localStorage.setItem('ls_auth_user', JSON.stringify(sanitizeForCache(user)));
        localStorage.setItem('ls_auth_cached_at', Date.now().toString());
      } else {
        localStorage.removeItem('ls_auth_user');
        localStorage.removeItem('ls_auth_cached_at');
      }
    } catch {
      /* ignore storage errors */
    }
  }, [user]);


  // Track if background auth check is in progress
  const [isAuthChecking, setIsAuthChecking] = useState(true);

  // Deduplication: prevent concurrent/rapid checkAuth calls (iOS PWA flood fix)
  const checkAuthPromiseRef = useRef(null);
  const lastCheckAuthRef = useRef(0);
  const MIN_CHECK_AUTH_INTERVAL = 5000; // 5s minimum between checks

  // Check if user is logged in (background verification)
  const checkAuth = useCallback(async (force = false) => {
    const now = Date.now();

    // If a check is already in progress, return the existing promise
    if (checkAuthPromiseRef.current) {
      return checkAuthPromiseRef.current;
    }

    // Throttle: skip if last completed check was very recent (unless forced, e.g. after payment)
    if (!force && now - lastCheckAuthRef.current < MIN_CHECK_AUTH_INTERVAL) {
      return Promise.resolve(); // Return resolved Promise so callers can safely use .finally()
    }

    const promise = new Promise((resolve) => {
      const executeCheck = async (retryCount) => {
        // If device is offline, unblock UI immediately and preserve cached user state
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setLoading(false);
          setIsAuthChecking(false);
          resolve();
          return;
        }

        // Secure Auth Load: Try to silent refresh immediately
        // Uses shared single-flight refreshSession() lock in axios.js to avoid token-rotation races
        try {
          // Attempt to get a new access token using the refresh token cookie
          const { data: refreshData } = await refreshSession();

          // OPTIMIZED: Use user data from refresh response if available
          // This avoids the redundant /auth/me call
          if (refreshData.user) {
            setUser(refreshData.user);
          } else {
            // Fallback for older backend versions (should not be needed with recent update)
            const { data: userData } = await api.get('/auth/me');
            setUser(userData);
          }

          setLoading(false);
          setIsAuthChecking(false);
          resolve();
        } catch (error) {
          // Only treat 401/403 as definitive "not logged in"
          if (error.response && (error.response.status === 401 || error.response.status === 403)) {
            localStorage.removeItem('ls_auth_user');
            localStorage.removeItem('ls_auth_cached_at');
            setUser(null);
            setLoading(false);
            setIsAuthChecking(false);
            resolve();
          } else {
            // For network errors (server restarting), retry up to 2 times (reduced from 5)
            if (retryCount < 2) {
              const delay = Math.min(1000 * Math.pow(2, retryCount), 5000);
              setTimeout(() => executeCheck(retryCount + 1), delay);
            } else {
              // After all retries fail, keep cached user state if available
              // Only clear loading - don't clear cached user on network failure
              setLoading(false);
              setIsAuthChecking(false);
              resolve();
            }
          }
        }
      };

      executeCheck(0);
    });

    checkAuthPromiseRef.current = promise;
    promise.finally(() => {
      lastCheckAuthRef.current = Date.now();
      checkAuthPromiseRef.current = null;
    });

    return promise;
  }, []);

  // User ref to prevent stale closures in event listeners
  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Handle multi-tab auth sync
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === 'ls_auth_user') {
        if (!e.newValue) {
          // User was logged out in another tab
          clearUserLocalStorage();
          setUser(null);
        } else {
          // User was logged in or updated in another tab
          try {
            setUser(JSON.parse(e.newValue));
            // We don't have the memory token, so we should refresh it
            // if we are transitioning from logged out to logged in
            if (!userRef.current) {
              checkAuth().catch(() => {
                // Ignore background check failures
              });
            }
          } catch {
            /* ignore parse errors */
          }
        }
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [checkAuth]);

  // Centralized event listener for forced logouts (e.g. from Axios interceptors)
  useEffect(() => {
    const handleAuthLogoutEvent = () => {
      clearUserLocalStorage();
      setUser(null);
      if (userRef.current) {
        api.post('/auth/logout').catch(() => {});
      }
    };

    window.addEventListener('auth:logout', handleAuthLogoutEvent);
    return () => window.removeEventListener('auth:logout', handleAuthLogoutEvent);
  }, []);

  // Initial auth check on mount - runs in background
  useEffect(() => {
    // Set a timeout to prevent infinite loading
    const timeoutId = setTimeout(() => {
      setLoading((current) => {
        if (current) {
          return false;
        }
        return current;
      });
    }, 15000);

    // Start auth check immediately - verifies cached state in background
    checkAuth();

    return () => {
      clearTimeout(timeoutId);
    };
  }, [checkAuth]);

  // Re-verify auth when coming back online
  useEffect(() => {
    const handleOnline = () => {
      checkAuth(true).catch(() => {});
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [checkAuth]);


  const openAuthModal = useCallback((tab = 'login') => {
    setAuthModal({ isOpen: true, tab });
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModal({ isOpen: false, tab: 'login' });
  }, []);

  const login = async (identifier, password, extraPayload = {}) => {
    try {
      const { data } = await api.post('/auth/login', { identifier, password, ...extraPayload });

      const userData = {
        _id: data._id,
        internalId: data.internalId,
        eliteId: data.eliteId,
        snapId: data.snapId,
        idTier: data.idTier,
        idNumber: data.idNumber,
        email: data.email,
        username: data.username,
        usernameChangedAt: data.usernameChangedAt,
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        company: data.company,
        website: data.website,
        bio: data.bio,
        avatar: data.avatar,
        role: data.role,
        createdAt: data.createdAt,
        lastLoginAt: data.lastLoginAt,
        subscription: data.subscription,
        linkUsage: data.linkUsage,
        clickUsage: data.clickUsage,
        isTester:
          data.isTester ??
          Boolean(
            ['admin', 'master_admin', 'master'].includes(data.role) ||
            data.type === 'master'
          ),
      };
      setUser(userData);
      showToast.success(
        data.firstName ? `Welcome back, ${data.firstName}!` : 'Welcome back!',
        'Logged In'
      );

      // Login already provides fresh tokens + complete user data (including subscription).
      // No separate checkAuth() needed — avoids redundant /auth/refresh calls that
      // caused API flooding on iOS PWA over local networks.

      return { success: true, user: userData };
    } catch (error) {
      const errorData = error.response?.data;

      // Handle banned user with detailed info
      if (errorData?.banned) {
        // Store ban info for the suspended page
        sessionStorage.setItem(
          'banMessage',
          errorData.message || 'Your account has been suspended.'
        );
        sessionStorage.setItem('banReason', errorData.bannedReason || '');
        sessionStorage.setItem('banSupport', JSON.stringify(errorData.support || {}));
        sessionStorage.setItem('banUserEmail', errorData.userEmail || identifier);

        if (errorData.appealToken) {
          sessionStorage.setItem('banAppealToken', errorData.appealToken);
        }

        window.location.href = '/account-suspended';
        return { success: false, banned: true };
      }

      // Handle unverified user - redirect to OTP page
      if (errorData?.unverified) {
        showToast.warning('Please verify your account to continue.', 'Verification Required');
        return { success: false, unverified: true, email: errorData.email };
      }

      showToast.error(errorData?.message || 'Login failed');
      return { success: false, error: errorData?.message };
    }
  };

  const register = async (username, email, password, additionalData = {}) => {
    try {
      const { data } = await api.post('/auth/register', {
        username,
        email,
        password,
        ...additionalData,
      });

      // Account already exists and is verified - redirect to login
      if (data.accountExists) {
        showToast.info('Check your email for further instructions', 'Email Sent');
        return { success: true, accountExists: true };
      }

      // Unverified account - redirect to OTP page
      if (data.requireVerification) {
        showToast.success('Please verify your email to continue', 'Account Created');
        return { success: true, requireVerification: true, email: data.email };
      }

      // tokens arrive as HttpOnly cookies set by the server — nothing to
      // store client-side. Build user object from response payload.
      const userData = {
        _id: data._id,
        internalId: data.internalId,
        eliteId: data.eliteId,
        snapId: data.snapId,
        idTier: data.idTier,
        idNumber: data.idNumber,
        email: data.email,
        username: data.username,
        usernameChangedAt: data.usernameChangedAt,
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        company: data.company,
        website: data.website,
        bio: data.bio,
        avatar: data.avatar,
        role: data.role,
        createdAt: data.createdAt,
        lastLoginAt: data.lastLoginAt,
        subscription: data.subscription,
        linkUsage: data.linkUsage,
        clickUsage: data.clickUsage,
        isTester:
          data.isTester ??
          Boolean(
            ['admin', 'master_admin', 'master'].includes(data.role) ||
            data.type === 'master'
          ),
      };
      setUser(userData);
      showToast.success('Your account is ready!', 'Welcome');

      // Register already provides fresh tokens + complete user data.
      // No separate checkAuth() needed — avoids redundant /auth/refresh calls.

      return { success: true, user: userData };
    } catch (error) {
      showToast.error(error.response?.data?.message || 'Registration failed');
      return { success: false, error: error.response?.data?.message };
    }
  };

  const logout = async () => {
    try {
      // 1. Post to server to invalidate HTTP session & DBSC hardware session
      await api.post('/auth/logout');
    } catch {
      /* ignore server logout errors, proceed with local cleanup */
    } finally {
      // 2. Clear user state (triggers useEffect to wipe ls_auth_user & ls_auth_cached_at)
      setUser(null);

      // 4. Clean up auxiliary & user-scoped local storage keys (prevents cross-account data leaks)
      clearUserLocalStorage();

      // 5. Navigate to homepage AFTER state and storage are completely wiped
      window.location.replace('/');
    }
  };

  const refreshUser = useCallback((force) => checkAuth(force), [checkAuth]);

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        loading,
        isAuthChecking,
        login,
        register,
        logout,
        authModal,
        openAuthModal,
        closeAuthModal,
        // Expose memoized manual refresh — pass force=true to bypass throttle (e.g., after payment)
        refreshUser,
        isAdmin:
          user?.role === 'admin' ||
          user?.role === 'master_admin' ||
          user?.role === 'master' ||
          user?.type === 'master',
        isTester: Boolean(
          user?.isTester ||
          ['admin', 'master_admin', 'master'].includes(user?.role) ||
          user?.type === 'master'
        ),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
