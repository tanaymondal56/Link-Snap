/**
 * Input Sanitizer Middleware
 * Protects against NoSQL injection by sanitizing req.body, req.query, and req.params
 * Works alongside Zod validation for defense in depth
 */

// Dangerous keys that could lead to prototype pollution
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Maximum recursion depth to prevent stack overflow on deeply nested/circular objects
const MAX_DEPTH = 20;

// Recursively sanitize an object by removing keys starting with $ or containing .
const sanitize = (obj, depth = 0) => {
    // Prevent stack overflow on deeply nested or circular objects.
    // Security: return an EMPTY object rather than the raw input — the
    // old behaviour passed unsanitized data through at depth > MAX_DEPTH,
    // letting $gt/$where operators survive nested 21+ levels deep.
    if (depth > MAX_DEPTH) {
        return {};
    }

    if (obj === null || typeof obj !== 'object') {
        return obj;
    }

    if (Array.isArray(obj)) {
        return obj.map(item => sanitize(item, depth + 1));
    }

    const sanitized = {};
    for (const key of Object.keys(obj)) {
        // Block MongoDB operators (keys starting with $), dot notation attacks, and prototype pollution
        if (key.startsWith('$') || key.includes('.') || BLOCKED_KEYS.has(key)) {
            continue; // Skip malicious keys
        }

        const value = obj[key];

        // Recursively sanitize nested objects
        if (typeof value === 'object' && value !== null) {
            sanitized[key] = sanitize(value, depth + 1);
        } else if (typeof value === 'string') {
            // Remove any $ at the start of string values (potential injection)
            sanitized[key] = value.startsWith('$') ? value.slice(1) : value;
        } else {
            sanitized[key] = value;
        }
    }

    return sanitized;
};

export const mongoSanitize = (req, res, next) => {
    // Sanitize req.body (mutable)
    if (req.body) {
        req.body = sanitize(req.body);
    }

    // Sanitize req.query (Express 5 defines req.query as a prototype getter that
    // returns a fresh object on every read, so in-place mutation is discarded).
    if (req.query) {
        const sanitizedQuery = sanitize(req.query);
        try {
            Object.defineProperty(req, 'query', {
                value: sanitizedQuery,
                writable: true,
                enumerable: true,
                configurable: true,
            });
        } catch {
            for (const key in req.query) {
                delete req.query[key];
            }
            Object.assign(req.query, sanitizedQuery);
        }
    }

    // Sanitize req.params
    if (req.params) {
        const sanitizedParams = sanitize(req.params);
        // Same safety for req.params
        for (const key in req.params) {
            delete req.params[key];
        }
        Object.assign(req.params, sanitizedParams);
    }

    next();
};

export default mongoSanitize;
