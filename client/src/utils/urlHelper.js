/**
 * Get the full short URL for a given shortId
 * Used for: copying to clipboard, href links, QR codes
 */
export const getShortUrl = (shortId) => {
    const serverUrl = import.meta.env.VITE_SERVER_URL;
    const isProduction = import.meta.env.PROD;

    // In production: ALWAYS use the frontend domain (current browser origin).
    // This ensures short URLs point to the CF Pages frontend, avoiding the hidden backend URL.
    if (isProduction) {
        return `${window.location.origin}/${shortId}`;
    }

    // In development: use env vars or fallback to localhost:5000
    if (serverUrl) {
        const cleanUrl = serverUrl.replace(/\/$/, '');
        return `${cleanUrl}/${shortId}`;
    }

    // Fallback: Try to derive from API URL
    const apiUrl = import.meta.env.VITE_API_URL;
    if (apiUrl && !apiUrl.startsWith('/')) {
        return `${apiUrl.replace('/api', '')}/${shortId}`;
    }

    // Last resort fallback (Development default)
    return `http://localhost:5000/${shortId}`;
};

/**
 * Get the domain portion only (without protocol)
 * Used for display purposes where space is limited
 */
export const getDomain = () => {
    const fullUrl = getShortUrl('');
    return fullUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
};

/**
 * Get a display-friendly truncated version of the short URL
 * For long domains (like Azure), shows: domain.../shortId
 * 
 * @param {string} shortId - The short ID or custom alias
 * @param {object} options - Configuration options
 * @param {number} options.maxDomainLength - Max chars to show from domain (default: 15)
 * @param {boolean} options.showProtocol - Whether to show https:// (default: false)
 * @returns {string} Display-friendly short URL
 */
export const getDisplayShortUrl = (shortId, options = {}) => {
    const { maxDomainLength = 15, showProtocol = false } = options;

    const fullUrl = getShortUrl(shortId);
    const domain = fullUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');

    // If domain is short enough, show it all
    if (domain.length <= maxDomainLength) {
        return showProtocol ? fullUrl : `${domain}/${shortId}`;
    }

    // For long domains, truncate intelligently
    // Show first part + ellipsis + /<shortId>
    const truncatedDomain = domain.slice(0, maxDomainLength - 3) + '...';
    return `${truncatedDomain}/${shortId}`;
};

/**
 * Get just the path portion for compact display
 * Shows: /<shortId> or /<customAlias>
 */
export const getShortPath = (shortId) => {
    return `/${shortId}`;
};

/**
 * Strictly sanitize a URL before using it in an href attribute or navigation target.
 * Uses an explicit protocol allowlist (http:, https:, mailto:, or single-slash relative paths)
 * to block javascript:, data:, vbscript:, file:, blob:, and protocol-relative // URLs.
 *
 * @param {string} url
 * @returns {string} Safe URL or '#'
 */
export const sanitizeHref = (url) => {
    if (!url || typeof url !== 'string') return '#';
    const trimmed = url.trim();
    if (!trimmed) return '#';

    // Reject control characters anywhere in scheme/start
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
        return '#';
    }

    // Allow safe same-origin relative paths (e.g. '/pricing'), explicitly blocking protocol-relative '//'
    if (trimmed.startsWith('/')) {
        return trimmed.startsWith('//') ? '#' : trimmed;
    }

    try {
        const parsed = new URL(trimmed);
        const protocol = parsed.protocol.toLowerCase();
        if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') {
            return trimmed;
        }
        return '#';
    } catch {
        return '#';
    }
};
