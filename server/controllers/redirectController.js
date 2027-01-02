import crypto from 'node:crypto';
import User from '../models/User.js';
import Url from '../models/Url.js';
import { trackVisit } from '../services/analyticsService.js';
import { getFromCache, setInCache, setNegativeCache, getSubscriptionCache, setSubscriptionCache } from '../services/cacheService.js';
import { checkAndIncrementClickUsage } from '../middleware/subscriptionMiddleware.js';
import { getDeviceRedirectUrl } from '../services/deviceDetector.js';
import { queueClickIncrement } from '../services/clickStatsService.js';
import { isLinkActive, getTimeBasedDestination } from '../services/timeService.js';
import { hasFeature } from '../services/subscriptionService.js';
import { sanitizeAlias, getPreviewUnlockToken } from '../utils/urlSecurity.js';
import { bloomExists } from '../services/bloomFilterService.js';
import { isBotRequest } from '../utils/botDetector.js';
import { recordClickBurst } from '../services/restrictedZoneService.js';
import { getUserIP } from '../middleware/strictProxyGate.js';
import { safeCompare } from '../utils/cryptoUtils.js';

// Short-lived HMAC confirmation token for anonymous anti-phishing interstitials
// Prevents attackers from bypassing the warning page with a static ?confirmed=1 query param.
const INTERSTITIAL_TOKEN_TTL_SEC = 120;
const getInterstitialSecret = () => process.env.JWT_ACCESS_SECRET || process.env.SESSION_SECRET || 'linksnap-interstitial-dev';

export const createInterstitialConfirmToken = (shortId, exp = Math.floor(Date.now() / 1000) + INTERSTITIAL_TOKEN_TTL_SEC) => {
    const sig = crypto.createHmac('sha256', getInterstitialSecret()).update(`${shortId}:${exp}`).digest('base64url');
    return `${exp}.${sig}`;
};

export const verifyInterstitialConfirmToken = (shortId, token) => {
    if (!token || typeof token !== 'string') return false;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return false;
    const exp = Number(token.slice(0, dotIdx));
    const providedSig = token.slice(dotIdx + 1);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const expectedSig = crypto.createHmac('sha256', getInterstitialSecret()).update(`${shortId}:${exp}`).digest('base64url');
    return safeCompare(providedSig, expectedSig);
};

// Helper to escape HTML to prevent XSS
const escapeHtml = (unsafe) => {
    if (!unsafe) return '';
    return unsafe
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
};

export const isInternalDomain = (domain) => {
    if (!domain || typeof domain !== 'string') return false;
    let host = domain.trim();
    if (/^https?:\/\//i.test(host)) {
        try {
            host = new URL(host).hostname;
        } catch {
            return false;
        }
    }
    const clean = host.toLowerCase().replace(/:\d+$/, '').trim();
    return clean === 'lksnp.qzz.io' ||
           clean.endsWith('.lksnp.qzz.io') ||
           clean === 'link-snap.pages.dev' ||
           clean.endsWith('.link-snap.pages.dev') ||
           clean === 'localhost' ||
           clean === '127.0.0.1';
};

// Domain and URL helpers to guarantee public client host resolution
export const getPublicHost = (req) => {
    let rawHost = (req.headers['x-forwarded-host'] || req.get('host') || '').trim();
    if (rawHost.includes(',')) {
        rawHost = rawHost.split(',')[0].trim();
    }
    // Strip upstream internal API subdomains
    if (rawHost.startsWith('api-beta.')) {
        rawHost = rawHost.replace(/^api-beta\./, 'beta.');
    } else if (rawHost.startsWith('api.')) {
        rawHost = rawHost.replace(/^api\./, '');
    }

    // Security: Validate host against allowed domain patterns to prevent Host Header Poisoning
    if (rawHost && isInternalDomain(rawHost)) {
        return rawHost;
    }

    // Fallback to configured canonical host
    const fallback = process.env.BASE_URL || process.env.CLIENT_URL || 'https://lksnp.qzz.io';
    try {
        return new URL(fallback).host;
    } catch {
        return 'lksnp.qzz.io';
    }
};

export const getPublicProtocol = (req) => {
    const forwardedProto = req.headers['x-forwarded-proto'];
    if (forwardedProto) {
        const proto = forwardedProto.split(',')[0].trim().toLowerCase();
        if (proto === 'https' || proto === 'http') {
            return proto;
        }
    }
    return req.protocol || (req.secure ? 'https' : 'http');
};

export const getPublicBaseUrl = (req) => {
    return `${getPublicProtocol(req)}://${getPublicHost(req)}`;
};

export const getDisplayTitle = (title, shortId, customAlias = null) => {
    if (title && !isInternalDomain(title) && title !== 'Untitled Link') {
        return title;
    }
    return customAlias ? `/${customAlias}` : `/${shortId}`;
};

// Malicious safety statuses check
export const isMaliciousStatus = (status) => ['malware', 'phishing', 'unwanted'].includes(status);

const formatThreatType = (details) => {
    if (!details) return null;
    const clean = String(details).trim().toUpperCase();
    if (clean === 'SOCIAL_ENGINEERING') return 'Social Engineering (Phishing)';
    if (clean === 'MALWARE') return 'Malicious Software (Malware)';
    if (clean === 'UNWANTED_SOFTWARE') return 'Unwanted Software';
    if (clean === 'POTENTIALLY_HARMFUL_APPLICATION') return 'Potentially Harmful Application';
    return details;
};

// Threat details formatter
export const getThreatInfo = (safetyStatus, safetyDetails) => {
    const formattedCategory = formatThreatType(safetyDetails);
    switch (safetyStatus) {
        case 'phishing':
            return {
                badgeText: 'Phishing Detected',
                title: 'Deceptive Site Ahead',
                description: 'This destination has been flagged as a phishing hazard. Attackers may attempt to trick you into revealing sensitive personal info, passwords, or banking details.',
                hazardType: formattedCategory || 'Social Engineering (Phishing)',
                iconColor: '#ef4444'
            };
        case 'malware':
            return {
                badgeText: 'Malware Detected',
                title: 'Malicious Site Ahead',
                description: 'This destination has been flagged as distributing harmful software. Accessing this site may attempt to infect your device, steal sensitive data, or install ransomware.',
                hazardType: formattedCategory || 'Malicious Software (Malware)',
                iconColor: '#ef4444'
            };
        case 'unwanted':
            return {
                badgeText: 'Harmful Site Detected',
                title: 'Unwanted Software Warning',
                description: 'This destination has been flagged for hosting unwanted or deceptive software that may modify system settings or inject unauthorized behavior.',
                hazardType: formattedCategory || 'Unwanted Software / Harmful Programs',
                iconColor: '#f97316'
            };
        default:
            return {
                badgeText: 'Security Warning',
                title: 'Potentially Hazardous Link',
                description: 'This destination has been flagged by security analysis systems as potentially unsafe.',
                hazardType: formattedCategory || 'Flagged Security Hazard',
                iconColor: '#ef4444'
            };
    }
};

// Interstitial security warning page when user navigates directly to a malicious link
export const getDirectRedirectWarningPage = (urlData, shortId, nonce = '', req = null) => {
    const threatInfo = getThreatInfo(urlData.safetyStatus, urlData.safetyDetails);
    const { targetUrl } = getDeviceRedirectUrl(urlData, req?.headers?.['user-agent']);
    const destination = targetUrl || urlData.originalUrl;
    const safeDestination = escapeHtml(destination);
    const safeShortId = escapeHtml(shortId);
    const publicBaseUrl = req ? getPublicBaseUrl(req) : 'https://lksnp.qzz.io';
    const previewLink = `${publicBaseUrl}/${safeShortId}+`;
    const safePreviewLink = escapeHtml(previewLink);

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Security Warning: Redirection Intercepted - Link Snap</title>
    <meta name="robots" content="noindex, nofollow">
    <link rel="icon" href="/favicon.ico">
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }

        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            background: linear-gradient(135deg, #0b0709 0%, #170709 50%, #0d0a14 100%);
            color: #fff;
            padding: 20px;
            overflow-x: hidden;
        }

        .orb {
            position: fixed;
            border-radius: 50%;
            filter: blur(90px);
            opacity: 0.35;
            animation: float 8s ease-in-out infinite;
        }

        .orb-1 {
            width: 500px;
            height: 500px;
            background: linear-gradient(135deg, #ef4444 0%, #b91c1c 100%);
            top: -150px;
            left: -150px;
        }

        .orb-2 {
            width: 450px;
            height: 450px;
            background: linear-gradient(135deg, #dc2626 0%, #7f1d1d 100%);
            bottom: -120px;
            right: -120px;
            animation-delay: -4s;
        }

        @keyframes float {
            0%, 100% { transform: translateY(0) scale(1); }
            50% { transform: translateY(-25px) scale(1.04); }
        }

        .container {
            position: relative;
            z-index: 10;
            max-width: 580px;
            width: 100%;
        }

        .card {
            background: rgba(26, 11, 14, 0.7);
            backdrop-filter: blur(24px);
            -webkit-backdrop-filter: blur(24px);
            border: 1px solid rgba(239, 68, 68, 0.35);
            border-radius: 28px;
            padding: 44px 36px;
            box-shadow: 0 0 60px rgba(239, 68, 68, 0.18), 0 25px 50px -12px rgba(0, 0, 0, 0.8);
            text-align: center;
        }

        .hazard-icon-wrapper {
            width: 84px;
            height: 84px;
            margin: 0 auto 24px;
            background: linear-gradient(135deg, rgba(239, 68, 68, 0.25) 0%, rgba(185, 28, 28, 0.35) 100%);
            border: 2px solid rgba(239, 68, 68, 0.5);
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            box-shadow: 0 0 30px rgba(239, 68, 68, 0.3);
            animation: pulse-danger 2.5s infinite;
        }

        @keyframes pulse-danger {
            0%, 100% { box-shadow: 0 0 25px rgba(239, 68, 68, 0.3); }
            50% { box-shadow: 0 0 45px rgba(239, 68, 68, 0.55); }
        }

        .hazard-icon-wrapper svg {
            width: 44px;
            height: 44px;
            stroke: #ef4444;
        }

        .threat-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 16px;
            background: rgba(239, 68, 68, 0.15);
            border: 1px solid rgba(239, 68, 68, 0.45);
            border-radius: 100px;
            font-size: 0.8rem;
            font-weight: 700;
            color: #f87171;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin-bottom: 16px;
        }

        h1 {
            font-size: 1.75rem;
            font-weight: 800;
            margin-bottom: 12px;
            background: linear-gradient(135deg, #fff 0%, #fca5a5 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
            line-height: 1.25;
        }

        .subtitle {
            color: #cbd5e1;
            font-size: 0.95rem;
            line-height: 1.55;
            margin-bottom: 24px;
        }

        .destination-box {
            background: rgba(0, 0, 0, 0.45);
            border: 1px solid rgba(239, 68, 68, 0.3);
            border-radius: 16px;
            padding: 18px;
            margin-bottom: 24px;
            text-align: left;
        }

        .destination-label {
            display: flex;
            align-items: center;
            gap: 6px;
            font-size: 0.75rem;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: #f87171;
            margin-bottom: 8px;
            font-weight: 600;
        }

        .destination-url {
            font-family: 'SF Mono', Monaco, monospace;
            font-size: 0.88rem;
            color: #fecaca;
            word-break: break-all;
            line-height: 1.5;
            padding: 10px 12px;
            background: rgba(239, 68, 68, 0.08);
            border-radius: 8px;
            border: 1px dashed rgba(239, 68, 68, 0.3);
        }

        .threat-details-box {
            background: rgba(239, 68, 68, 0.08);
            border: 1px solid rgba(239, 68, 68, 0.25);
            border-radius: 14px;
            padding: 16px;
            margin-bottom: 28px;
            text-align: left;
        }

        .threat-details-box p {
            font-size: 0.86rem;
            color: #fca5a5;
            line-height: 1.5;
        }

        .threat-details-box strong {
            display: block;
            margin-bottom: 6px;
            font-size: 0.8rem;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: #f87171;
        }

        .cta-section {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            padding: 16px 24px;
            border-radius: 14px;
            font-size: 1rem;
            font-weight: 600;
            text-decoration: none;
            transition: all 0.3s ease;
            cursor: pointer;
            border: none;
        }

        .btn-safety {
            background: linear-gradient(135deg, #10b981 0%, #059669 100%);
            color: #fff;
            box-shadow: 0 4px 20px rgba(16, 185, 129, 0.4);
        }

        .btn-safety:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 30px rgba(16, 185, 129, 0.5);
        }

        .btn-secondary {
            background: rgba(255, 255, 255, 0.06);
            border: 1px solid rgba(255, 255, 255, 0.15);
            color: #e2e8f0;
        }

        .btn-secondary:hover {
            background: rgba(255, 255, 255, 0.12);
            border-color: rgba(255, 255, 255, 0.25);
        }

        .btn-danger-link {
            display: block;
            margin-top: 10px;
            font-size: 0.85rem;
            color: #94a3b8;
            text-decoration: underline;
            text-align: center;
            background: none;
            border: none;
            cursor: pointer;
            transition: color 0.2s;
        }

        .btn-danger-link:hover {
            color: #f87171;
        }

        .footer-text {
            color: #64748b;
            font-size: 0.78rem;
            margin-top: 24px;
        }

        .footer-text a {
            color: #f87171;
            text-decoration: none;
        }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="container">
        <div class="card">
            <div class="hazard-icon-wrapper">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                    <line x1="12" y1="8" x2="12" y2="12"/>
                    <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
            </div>

            <div class="threat-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                    <line x1="12" y1="9" x2="12" y2="13"/>
                    <line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
                ${escapeHtml(threatInfo.badgeText)}
            </div>

            <h1>${escapeHtml(threatInfo.title)}</h1>
            <p class="subtitle">
                Link Snap detected a high-risk security hazard and intercepted this redirect before your browser visited the destination.
            </p>

            <div class="destination-box">
                <div class="destination-label">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10"/>
                        <line x1="15" y1="9" x2="9" y2="15"/>
                        <line x1="9" y1="9" x2="15" y2="15"/>
                    </svg>
                    Flagged Destination URL
                </div>
                <div class="destination-url">${safeDestination}</div>
            </div>

            <div class="threat-details-box">
                <strong>Threat Explanation</strong>
                <p>${escapeHtml(threatInfo.description)}</p>
                <p style="margin-top: 8px; font-size: 0.78rem; color: #f87171;">Security Classification: <strong>${escapeHtml(threatInfo.hazardType)}</strong></p>
            </div>

            <div class="cta-section">
                <a href="/" class="btn btn-safety" id="returnSafetyBtn">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                        <polyline points="9 12 11 14 15 10"/>
                    </svg>
                    Return to Safety (Recommended)
                </a>
                <a href="${safePreviewLink}" class="btn btn-secondary">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10"/>
                        <line x1="12" y1="16" x2="12" y2="12"/>
                        <line x1="12" y1="8" x2="12.01" y2="8"/>
                    </svg>
                    Inspect Link Details (Safe Preview)
                </a>
                <a href="${safeDestination}" class="btn-danger-link" rel="noopener noreferrer nofollow">
                    I understand the risks, proceed to destination anyway
                </a>
            </div>

            <p class="footer-text">Protected by <a href="/">Link Snap</a> Security Shield</p>
        </div>
    </div>

    <script data-cfasync="false" nonce="${nonce}">
        const returnBtn = document.getElementById('returnSafetyBtn');
        if (returnBtn && window.history.length > 1) {
            returnBtn.addEventListener('click', (e) => {
                e.preventDefault();
                window.history.back();
            });
        }
    </script>
</body>
</html>
`;
};

// Beautiful HTML page for link preview (when user adds + or / at end)
const getLinkPreviewPage = (url, shortUrl, randomUrl, customUrl, viewingViaCustom, nonce = '', continueHref = null) => {
    const isMalicious = isMaliciousStatus(url.safetyStatus);
    const threatInfo = isMalicious ? getThreatInfo(url.safetyStatus, url.safetyDetails) : null;
    const displayTitle = getDisplayTitle(url.title, url.shortId, url.customAlias);
    const safeTitle = escapeHtml(displayTitle);
    const safeOriginalUrl = escapeHtml(url.originalUrl);
    // Escape user-controllable URLs to prevent XSS
    const safeShortUrl = escapeHtml(shortUrl);
    const safeContinueHref = escapeHtml(continueHref || shortUrl);
    const safeRandomUrl = escapeHtml(randomUrl || '');
    const safeCustomUrl = escapeHtml(customUrl || '');

    let faviconDomain;
    try {
        faviconDomain = new URL(url.originalUrl).hostname;
    } catch {
        faviconDomain = '';
    }

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${isMalicious ? '⚠️ Security Warning - ' : 'Link Preview - '}${safeTitle} | Link Snap</title>
    <meta name="description" content="Preview for ${safeOriginalUrl}">
    <link rel="icon" href="/favicon.ico">
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
            overflow-x: hidden;
        }
        
        /* Animated background orbs */
        .orb {
            position: fixed;
            border-radius: 50%;
            filter: blur(80px);
            opacity: 0.4;
            animation: float 8s ease-in-out infinite;
        }
        
        .orb-1 {
            width: 500px;
            height: 500px;
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
            top: -150px;
            left: -150px;
            animation-delay: 0s;
        }
        
        .orb-2 {
            width: 400px;
            height: 400px;
            background: linear-gradient(135deg, #ec4899 0%, #f43f5e 100%);
            bottom: -100px;
            right: -100px;
            animation-delay: -4s;
        }
        
        .orb-3 {
            width: 300px;
            height: 300px;
            background: linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%);
            top: 60%;
            left: 20%;
            animation-delay: -2s;
        }

        .orb-threat-1 {
            background: linear-gradient(135deg, #ef4444 0%, #991b1b 100%) !important;
            opacity: 0.3 !important;
        }

        .orb-threat-2 {
            background: linear-gradient(135deg, #dc2626 0%, #7f1d1d 100%) !important;
            opacity: 0.25 !important;
        }
        
        @keyframes float {
            0%, 100% { transform: translateY(0) scale(1); }
            50% { transform: translateY(-30px) scale(1.05); }
        }
        
        .container {
            position: relative;
            z-index: 10;
            max-width: 600px;
            width: 100%;
        }
        
        .card {
            background: rgba(255, 255, 255, 0.03);
            backdrop-filter: blur(20px);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 28px;
            padding: 40px;
            box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
        }

        .card.threat {
            background: rgba(26, 11, 14, 0.7);
            border-color: rgba(239, 68, 68, 0.4);
            box-shadow: 0 0 50px rgba(239, 68, 68, 0.2), 0 25px 50px -12px rgba(0, 0, 0, 0.7);
        }
        
        .header {
            text-align: center;
            margin-bottom: 32px;
        }

        .header-badges {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            margin-bottom: 24px;
            flex-wrap: wrap;
        }
        
        .logo {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            height: 32px;
            padding: 0 14px;
            background: rgba(99, 102, 241, 0.1);
            border: 1px solid rgba(99, 102, 241, 0.25);
            border-radius: 100px;
            font-size: 0.8rem;
            font-weight: 600;
            line-height: 1;
            margin: 0;
            box-sizing: border-box;
        }
        
        .logo svg {
            width: 16px;
            height: 16px;
            flex-shrink: 0;
        }
        
        .logo span {
            font-weight: 600;
            font-size: 0.85rem;
            background: linear-gradient(135deg, #6366f1, #ec4899);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        
        .badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            height: 32px;
            padding: 0 14px;
            background: rgba(34, 197, 94, 0.1);
            border: 1px solid rgba(34, 197, 94, 0.3);
            border-radius: 100px;
            font-size: 0.8rem;
            font-weight: 600;
            line-height: 1;
            color: #22c55e;
            margin: 0;
            box-sizing: border-box;
        }
        
        .badge.inactive {
            background: rgba(239, 68, 68, 0.1);
            border-color: rgba(239, 68, 68, 0.3);
            color: #ef4444;
        }

        .badge.threat {
            background: rgba(239, 68, 68, 0.15);
            border-color: rgba(239, 68, 68, 0.5);
            color: #f87171;
            box-shadow: 0 0 12px rgba(239, 68, 68, 0.25);
        }
        
        .badge svg {
            width: 14px;
            height: 14px;
            flex-shrink: 0;
        }
        
        h1 {
            font-size: 1.5rem;
            font-weight: 700;
            margin-bottom: 8px;
            color: #fff;
        }
        
        .short-url {
            font-size: 1.1rem;
            color: #818cf8;
            font-family: 'SF Mono', Monaco, monospace;
        }

        .threat-alert-box {
            display: flex;
            align-items: flex-start;
            gap: 14px;
            background: rgba(239, 68, 68, 0.1);
            border: 1px solid rgba(239, 68, 68, 0.35);
            border-radius: 16px;
            padding: 20px;
            margin-top: 18px;
            margin-bottom: 24px;
            text-align: left;
        }

        .threat-alert-icon {
            width: 40px;
            height: 40px;
            border-radius: 10px;
            background: rgba(239, 68, 68, 0.2);
            border: 1px solid rgba(239, 68, 68, 0.4);
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        .threat-alert-icon svg {
            width: 22px;
            height: 22px;
            stroke: #ef4444;
        }

        .threat-alert-content {
            flex: 1;
        }

        .threat-alert-title {
            font-size: 1.05rem;
            font-weight: 700;
            color: #f87171;
            margin-bottom: 6px;
        }

        .threat-alert-desc {
            font-size: 0.875rem;
            color: #fca5a5;
            line-height: 1.5;
            margin-bottom: 10px;
        }

        .threat-alert-tag {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 10px;
            background: rgba(0, 0, 0, 0.3);
            border: 1px solid rgba(239, 68, 68, 0.3);
            border-radius: 6px;
            font-size: 0.75rem;
            color: #f87171;
            font-family: 'SF Mono', Monaco, monospace;
        }
        
        .destination-section {
            background: rgba(0, 0, 0, 0.2);
            border: 1px solid rgba(255, 255, 255, 0.05);
            border-radius: 16px;
            padding: 20px;
            margin-bottom: 24px;
        }

        .destination-section.threat {
            background: rgba(239, 68, 68, 0.05);
            border-color: rgba(239, 68, 68, 0.25);
        }

        .destination-section.threat .destination-label {
            color: #f87171;
        }

        .destination-section.threat .destination-label svg {
            stroke: #ef4444;
        }

        .destination-section.threat .destination-url {
            border-color: rgba(239, 68, 68, 0.2);
        }
        
        .destination-label {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 0.75rem;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: #64748b;
            margin-bottom: 12px;
        }
        
        .destination-label svg {
            width: 14px;
            height: 14px;
        }
        
        .destination-url {
            display: flex;
            align-items: center;
            gap: 12px;
            background: rgba(255, 255, 255, 0.03);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 12px;
            padding: 16px;
            word-break: break-all;
        }
        
        .favicon {
            width: 32px;
            height: 32px;
            border-radius: 8px;
            background: rgba(255, 255, 255, 0.1);
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        
        .favicon img {
            width: 20px;
            height: 20px;
            border-radius: 4px;
        }
        
        .favicon svg {
            width: 16px;
            height: 16px;
            stroke: #64748b;
        }
        
        .url-text {
            flex: 1;
            font-size: 0.95rem;
            color: #e2e8f0;
            line-height: 1.5;
        }
        
        .stats-grid {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 12px;
            margin-bottom: 24px;
        }
        
        .stat-card {
            background: rgba(255, 255, 255, 0.03);
            border: 1px solid rgba(255, 255, 255, 0.06);
            border-radius: 12px;
            padding: 16px;
            text-align: center;
        }
        
        .stat-value {
            font-size: 1.5rem;
            font-weight: 700;
            background: linear-gradient(135deg, #fff 0%, #94a3b8 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        
        .stat-label {
            font-size: 0.7rem;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: #64748b;
            margin-top: 4px;
        }
        
        .warning-box {
            display: flex;
            align-items: flex-start;
            gap: 12px;
            background: rgba(251, 191, 36, 0.1);
            border: 1px solid rgba(251, 191, 36, 0.2);
            border-radius: 12px;
            padding: 16px;
            margin-bottom: 24px;
        }
        
        .warning-box svg {
            width: 20px;
            height: 20px;
            stroke: #fbbf24;
            flex-shrink: 0;
            margin-top: 2px;
        }
        
        .warning-box p {
            font-size: 0.85rem;
            color: #fcd34d;
            line-height: 1.5;
        }
        
        .cta-section {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            padding: 16px 24px;
            border-radius: 14px;
            font-size: 1rem;
            font-weight: 600;
            text-decoration: none;
            transition: all 0.3s ease;
            cursor: pointer;
            border: none;
        }

        .btn-safety {
            background: linear-gradient(135deg, #10b981 0%, #059669 100%);
            color: #fff;
            box-shadow: 0 4px 20px rgba(16, 185, 129, 0.4);
        }

        .btn-safety:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 30px rgba(16, 185, 129, 0.5);
        }
        
        .btn-primary {
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #ec4899 100%);
            background-size: 200% 200%;
            animation: gradient-shift 3s ease infinite;
            color: #fff;
            box-shadow: 0 4px 20px rgba(99, 102, 241, 0.4);
        }
        
        @keyframes gradient-shift {
            0%, 100% { background-position: 0% 50%; }
            50% { background-position: 100% 50%; }
        }
        
        .btn-primary:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 30px rgba(99, 102, 241, 0.5);
        }
        
        .btn-secondary {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            color: #e2e8f0;
        }
        
        .btn-secondary:hover {
            background: rgba(255, 255, 255, 0.1);
            border-color: rgba(255, 255, 255, 0.2);
        }
        
        .btn svg {
            width: 20px;
            height: 20px;
        }

        .btn-danger-link {
            display: block;
            margin-top: 14px;
            font-size: 0.85rem;
            color: #94a3b8;
            text-decoration: underline;
            text-align: center;
            background: none;
            border: none;
            cursor: pointer;
            transition: color 0.2s;
        }

        .btn-danger-link:hover {
            color: #f87171;
        }
        
        .footer {
            text-align: center;
            margin-top: 32px;
            padding-top: 24px;
            border-top: 1px solid rgba(255, 255, 255, 0.05);
        }
        
        .footer p {
            color: #475569;
            font-size: 0.8rem;
        }
        
        .footer a {
            color: #818cf8;
            text-decoration: none;
        }
        
        .footer a:hover {
            text-decoration: underline;
        }
        
        .copy-toast {
            position: fixed;
            bottom: 30px;
            left: 50%;
            transform: translateX(-50%) translateY(100px);
            background: rgba(34, 197, 94, 0.9);
            color: #fff;
            padding: 12px 24px;
            border-radius: 100px;
            font-size: 0.9rem;
            font-weight: 500;
            opacity: 0;
            transition: all 0.3s ease;
            z-index: 100;
        }
        
        .copy-toast.show {
            transform: translateX(-50%) translateY(0);
            opacity: 1;
        }
        
        .alternate-link {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            margin-top: 12px;
            padding: 10px 16px;
            background: rgba(99, 102, 241, 0.1);
            border: 1px solid rgba(99, 102, 241, 0.2);
            border-radius: 10px;
        }
        
        .alternate-link-label {
            font-size: 0.75rem;
            color: #94a3b8;
            text-transform: uppercase;
            letter-spacing: 0.05em;
        }
        
        .alternate-link-url {
            font-family: 'SF Mono', Monaco, monospace;
            font-size: 0.9rem;
            color: #a78bfa;
            cursor: pointer;
            transition: color 0.2s;
        }
        
        .alternate-link-url:hover {
            color: #c4b5fd;
        }
        
        .alternate-link-copy {
            background: none;
            border: none;
            cursor: pointer;
            padding: 4px;
            border-radius: 6px;
            transition: background 0.2s;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        
        .alternate-link-copy:hover {
            background: rgba(99, 102, 241, 0.2);
        }
        
        .alternate-link-copy svg {
            width: 14px;
            height: 14px;
            stroke: #a78bfa;
        }
        
        @media (max-width: 480px) {
            .card {
                padding: 28px 20px;
            }
            
            .stats-grid {
                grid-template-columns: repeat(3, 1fr);
                gap: 8px;
            }
            
            .stat-card {
                padding: 12px 8px;
            }
            
            .stat-value {
                font-size: 1.2rem;
            }
        }
    </style>
</head>
<body>
    <div class="orb orb-1 ${isMalicious ? 'orb-threat-1' : ''}"></div>
    <div class="orb orb-2 ${isMalicious ? 'orb-threat-2' : ''}"></div>
    <div class="orb orb-3" ${isMalicious ? 'style="display:none"' : ''}></div>
    
    <div class="container">
        <div class="card ${isMalicious ? 'threat' : ''}">
            <div class="header">
                <div class="header-badges">
                    <div class="logo">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                        </svg>
                        <span>Link Snap</span>
                    </div>
                    
                    ${isMalicious ? `
                        <div class="badge threat">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                                <line x1="12" y1="8" x2="12" y2="12"/>
                                <line x1="12" y1="16" x2="12.01" y2="16"/>
                            </svg>
                            ${escapeHtml(threatInfo.badgeText)}
                        </div>
                    ` : `
                        <div class="badge ${url.isActive ? '' : 'inactive'}">
                            ${url.isActive ? `
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                                    <polyline points="22 4 12 14.01 9 11.01"/>
                                </svg>
                                Active Link
                            ` : `
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <circle cx="12" cy="12" r="10"/>
                                    <line x1="15" y1="9" x2="9" y2="15"/>
                                    <line x1="9" y1="9" x2="15" y2="15"/>
                                </svg>
                                Inactive Link
                            `}
                        </div>
                    `}
                </div>
                
                <h1>${safeTitle}</h1>
                <p class="short-url">${safeShortUrl}</p>
                ${viewingViaCustom && randomUrl ? `
                    <div class="alternate-link">
                        <span class="alternate-link-label">Also available at:</span>
                        <span class="alternate-link-url" id="alternateLinkUrl">${safeRandomUrl}</span>
                        <button class="alternate-link-copy" id="alternateLinkCopy" title="Copy random link">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                            </svg>
                        </button>
                    </div>
                ` : ''}
                ${!viewingViaCustom && customUrl ? `
                    <div class="alternate-link">
                        <span class="alternate-link-label">Custom alias:</span>
                        <span class="alternate-link-url" id="customLinkUrl">${safeCustomUrl}</span>
                        <button class="alternate-link-copy" id="customLinkCopy" title="Copy custom link">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                            </svg>
                        </button>
                    </div>
                ` : ''}
                ${isMalicious ? `
                    <div class="threat-alert-box">
                        <div class="threat-alert-icon">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                                <line x1="12" y1="9" x2="12" y2="13"/>
                                <line x1="12" y1="17" x2="12.01" y2="17"/>
                            </svg>
                        </div>
                        <div class="threat-alert-content">
                            <div class="threat-alert-title">${escapeHtml(threatInfo.title)}</div>
                            <div class="threat-alert-desc">${escapeHtml(threatInfo.description)}</div>
                            <div class="threat-alert-tag">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                                </svg>
                                Security Hazard: ${escapeHtml(threatInfo.hazardType)}
                            </div>
                        </div>
                    </div>
                ` : ''}
            </div>
            
            <div class="destination-section ${isMalicious ? 'threat' : ''}">
                <div class="destination-label">
                    ${isMalicious ? `
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                            <line x1="12" y1="9" x2="12" y2="13"/>
                            <line x1="12" y1="17" x2="12.01" y2="17"/>
                        </svg>
                        Flagged Malicious Destination
                    ` : `
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                            <polyline points="15 3 21 3 21 9"/>
                            <line x1="10" y1="14" x2="21" y2="3"/>
                        </svg>
                        Destination URL
                    `}
                </div>
                <div class="destination-url">
                    <div class="favicon">
                        <img src="${faviconDomain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(faviconDomain)}&sz=64` : ''}" ${!faviconDomain ? 'style="display:none"' : ''} alt="">
                        <svg ${faviconDomain ? 'style="display:none"' : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="10"/>
                            <line x1="2" y1="12" x2="22" y2="12"/>
                            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                        </svg>
                    </div>
                    <span class="url-text">${safeOriginalUrl}</span>
                </div>
            </div>
            
            <div class="stats-grid">
                <div class="stat-card">
                    <div class="stat-value">${url.clicks.toLocaleString()}</div>
                    <div class="stat-label">Total Clicks</div>
                </div>
                <div class="stat-card">
                    <div class="stat-value">${formatDate(url.createdAt)}</div>
                    <div class="stat-label">Created</div>
                </div>
                <div class="stat-card">
                    <div class="stat-value">${getDaysAgo(url.createdAt)}</div>
                    <div class="stat-label">Days Active</div>
                </div>
            </div>
            
            ${isMalicious ? `
                <div class="cta-section">
                    <a href="/" class="btn btn-safety">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                            <polyline points="9 12 11 14 15 10"/>
                        </svg>
                        Return to Safety (Recommended)
                    </a>
                    <button class="btn btn-secondary" id="copyShortLinkBtn">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                        </svg>
                        Copy Short Link
                    </button>
                    <a href="${safeOriginalUrl}" class="btn-danger-link" rel="noopener noreferrer nofollow">
                        I understand the risks, continue to unsafe destination anyway
                    </a>
                </div>
            ` : `
                <div class="warning-box">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                        <line x1="12" y1="9" x2="12" y2="13"/>
                        <line x1="12" y1="17" x2="12.01" y2="17"/>
                    </svg>
                    <p>
                        <strong>You're about to leave Link Snap.</strong><br>
                        Make sure you trust this destination before proceeding. We're not responsible for external content.
                    </p>
                </div>
                
                <div class="cta-section">
                    ${url.isActive ? `
                        <a href="${safeContinueHref}" class="btn btn-primary">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                                <polyline points="15 3 21 3 21 9"/>
                                <line x1="10" y1="14" x2="21" y2="3"/>
                            </svg>
                            Continue to Destination
                        </a>
                    ` : `
                        <button class="btn btn-primary" disabled style="opacity: 0.5; cursor: not-allowed;">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <circle cx="12" cy="12" r="10"/>
                                <line x1="15" y1="9" x2="9" y2="15"/>
                                <line x1="9" y1="9" x2="15" y2="15"/>
                            </svg>
                            Link is Disabled
                        </button>
                    `}
                    <button class="btn btn-secondary" id="copyShortLinkBtn">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                        </svg>
                        Copy Short Link
                    </button>
                </div>
            `}
            
            <div class="footer">
                <p>Powered by <a href="/">Link Snap</a> — Fast, secure URL shortening</p>
            </div>
        </div>
    </div>
    
    <div class="copy-toast" id="copyToast">✓ Link copied to clipboard!</div>
    
    <script data-cfasync="false" nonce="${nonce}">
        const safeShortUrlJS = ${JSON.stringify(shortUrl || '')};
        const safeRandomUrlJS = ${JSON.stringify(randomUrl || '')};
        const safeCustomUrlJS = ${JSON.stringify(customUrl || '')};

        if (window.location.search.includes('unlocked=')) {
            const cleanUrl = window.location.pathname;
            window.history.replaceState({}, document.title, cleanUrl);
        }

        // Favicon error handler
        document.querySelectorAll('.favicon img').forEach(img => {
            img.addEventListener('error', function() {
                this.style.display = 'none';
                if (this.nextElementSibling) {
                    this.nextElementSibling.style.display = 'block';
                }
            });
        });

        // Copy functionality
        function showToast() {
            const toast = document.getElementById('copyToast');
            if (!toast) return;
            toast.classList.add('show');
            setTimeout(() => toast.classList.remove('show'), 2000);
        }

        function fallbackCopy(text) {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
                showToast();
            } catch (e) {
                console.warn('Fallback copy failed', e);
            }
        }

        function copyToClipboard(text) {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(showToast).catch(() => fallbackCopy(text));
            } else {
                fallbackCopy(text);
            }
        }

        const copyShortLinkBtn = document.getElementById('copyShortLinkBtn');
        if (copyShortLinkBtn) {
            copyShortLinkBtn.addEventListener('click', () => {
                copyToClipboard(safeShortUrlJS);
            });
        }

        const altLinkUrl = document.getElementById('alternateLinkUrl');
        const altLinkCopy = document.getElementById('alternateLinkCopy');
        if (altLinkUrl) {
            const copyAlt = () => copyToClipboard(safeRandomUrlJS);
            altLinkUrl.addEventListener('click', copyAlt);
            if (altLinkCopy) altLinkCopy.addEventListener('click', copyAlt);
        }

        const custLinkUrl = document.getElementById('customLinkUrl');
        const custLinkCopy = document.getElementById('customLinkCopy');
        if (custLinkUrl) {
            const copyCust = () => copyToClipboard(safeCustomUrlJS);
            custLinkUrl.addEventListener('click', copyCust);
            if (custLinkCopy) custLinkCopy.addEventListener('click', copyCust);
        }
    </script>
</body>
</html>
`;
};

// Helper functions for preview page
const formatDate = (date) => {
    const d = new Date(date);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[d.getMonth()]} ${d.getDate()}`;
};

const getDaysAgo = (date) => {
    const now = new Date();
    const created = new Date(date);
    const diffTime = Math.abs(now - created);
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    return diffDays;
};

// Beautiful HTML page for link not found (404)
const getLinkNotFoundPage = (shortId) => {
    const safeShortId = escapeHtml(shortId);
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Link Not Found - Link Snap</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
        }
        .orb { position: fixed; border-radius: 50%; filter: blur(80px); opacity: 0.5; animation: float 8s ease-in-out infinite; }
        .orb-1 { width: 400px; height: 400px; background: linear-gradient(135deg, #64748b 0%, #475569 100%); top: -100px; left: -100px; }
        .orb-2 { width: 300px; height: 300px; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); bottom: -50px; right: -50px; animation-delay: -4s; }
        @keyframes float { 0%, 100% { transform: translateY(0) scale(1); } 50% { transform: translateY(-30px) scale(1.05); } }
        .container { position: relative; z-index: 10; max-width: 500px; width: 100%; text-align: center; }
        .card { background: rgba(255, 255, 255, 0.05); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 48px 32px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5); }
        .icon-container { width: 80px; height: 80px; margin: 0 auto 24px; background: linear-gradient(135deg, rgba(100, 116, 139, 0.2) 0%, rgba(71, 85, 105, 0.2) 100%); border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid rgba(100, 116, 139, 0.3); }
        .icon { width: 40px; height: 40px; stroke: #94a3b8; stroke-width: 2; fill: none; }
        .error-code { font-size: 4rem; font-weight: 800; color: #475569; margin-bottom: 8px; }
        h1 { font-size: 1.5rem; font-weight: 700; margin-bottom: 12px; color: #e2e8f0; }
        .subtitle { color: #94a3b8; font-size: 1rem; line-height: 1.6; margin-bottom: 24px; }
        .link-id { display: inline-block; background: rgba(255, 255, 255, 0.1); padding: 6px 14px; border-radius: 8px; font-family: monospace; font-size: 0.95rem; color: #94a3b8; margin-bottom: 24px; }
        .info-box { background: rgba(100, 116, 139, 0.1); border: 1px solid rgba(100, 116, 139, 0.3); border-radius: 16px; padding: 20px; margin-bottom: 28px; text-align: left; }
        .info-box p { color: #94a3b8; font-size: 0.9rem; line-height: 1.6; }
        .info-box strong { display: block; margin-bottom: 6px; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; }
        .btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 14px 24px; border-radius: 14px; font-size: 1rem; font-weight: 600; text-decoration: none; transition: all 0.3s ease; cursor: pointer; border: none; width: 100%; margin-bottom: 10px; }
        .btn-primary { background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #fff; box-shadow: 0 4px 20px rgba(99, 102, 241, 0.4); }
        .btn-primary:hover { transform: translateY(-2px); box-shadow: 0 8px 30px rgba(99, 102, 241, 0.5); }
        .btn-secondary { background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1); color: #e2e8f0; }
        .footer-text { color: #475569; font-size: 0.8rem; margin-top: 24px; }
        .footer-text a { color: #818cf8; text-decoration: none; }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="container">
        <div class="card">
            <div class="error-code">404</div>
            <h1>Link Not Found</h1>
            <p class="subtitle">The short link you're looking for doesn't exist or may have been removed.</p>
            <div class="link-id">/${safeShortId}</div>
            <div class="info-box">
                <p>
                    <strong>What happened?</strong>
                    This link may have never existed, was deleted by its creator, or you might have mistyped the URL. Double-check the link and try again.
                </p>
            </div>
            <div class="cta-section">
                <a href="/" class="btn btn-primary">Go to Homepage</a>
                <a href="/dashboard" class="btn btn-secondary">Create Your Own Link</a>
            </div>
            <p class="footer-text">Powered by <a href="/">Link Snap</a> — Fast, secure URL shortening</p>
        </div>
    </div>
</body>
</html>
`;
};

// Beautiful HTML page for inactive links
const getInactiveLinkPage = () => `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Link Unavailable - Link Snap</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
            overflow: hidden;
        }
        
        /* Animated background orbs */
        .orb {
            position: fixed;
            border-radius: 50%;
            filter: blur(80px);
            opacity: 0.5;
            animation: float 8s ease-in-out infinite;
        }
        
        .orb-1 {
            width: 400px;
            height: 400px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            top: -100px;
            left: -100px;
            animation-delay: 0s;
        }
        
        .orb-2 {
            width: 300px;
            height: 300px;
            background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%);
            bottom: -50px;
            right: -50px;
            animation-delay: -4s;
        }
        
        .orb-3 {
            width: 200px;
            height: 200px;
            background: linear-gradient(135deg, #4facfe 0%, #00f2fe 100%);
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            animation-delay: -2s;
        }
        
        @keyframes float {
            0%, 100% { transform: translateY(0) scale(1); }
            50% { transform: translateY(-30px) scale(1.05); }
        }
        
        .container {
            position: relative;
            z-index: 10;
            max-width: 500px;
            width: 100%;
            text-align: center;
        }
        
        .card {
            background: rgba(255, 255, 255, 0.05);
            backdrop-filter: blur(20px);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 24px;
            padding: 48px 32px;
            box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
        }
        
        .icon-container {
            width: 80px;
            height: 80px;
            margin: 0 auto 24px;
            background: linear-gradient(135deg, rgba(239, 68, 68, 0.2) 0%, rgba(220, 38, 38, 0.2) 100%);
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            border: 2px solid rgba(239, 68, 68, 0.3);
        }
        
        .icon {
            width: 40px;
            height: 40px;
            stroke: #ef4444;
            stroke-width: 2;
            fill: none;
        }
        
        h1 {
            font-size: 1.75rem;
            font-weight: 700;
            margin-bottom: 12px;
            background: linear-gradient(135deg, #fff 0%, #a5b4fc 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        
        .subtitle {
            color: #94a3b8;
            font-size: 1rem;
            line-height: 1.6;
            margin-bottom: 32px;
        }
        
        .info-box {
            background: rgba(99, 102, 241, 0.1);
            border: 1px solid rgba(99, 102, 241, 0.2);
            border-radius: 12px;
            padding: 16px;
            margin-bottom: 24px;
        }
        
        .info-box p {
            color: #a5b4fc;
            font-size: 0.875rem;
            line-height: 1.5;
        }
        
        .link-id {
            display: inline-block;
            background: rgba(255, 255, 255, 0.1);
            padding: 4px 12px;
            border-radius: 6px;
            font-family: monospace;
            font-size: 0.875rem;
            color: #e2e8f0;
            margin-top: 8px;
        }
        
        .divider {
            height: 1px;
            background: linear-gradient(90deg, transparent, rgba(255,255,255,0.2), transparent);
            margin: 24px 0;
        }
        
        .cta-section {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 14px 24px;
            border-radius: 12px;
            font-size: 0.95rem;
            font-weight: 600;
            text-decoration: none;
            transition: all 0.3s ease;
            cursor: pointer;
            border: none;
        }
        
        .btn-primary {
            background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
            color: #fff;
            box-shadow: 0 4px 15px rgba(99, 102, 241, 0.4);
        }
        
        .btn-primary:hover {
            transform: translateY(-2px);
            box-shadow: 0 6px 20px rgba(99, 102, 241, 0.5);
        }
        
        .btn-secondary {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            color: #e2e8f0;
        }
        
        .btn-secondary:hover {
            background: rgba(255, 255, 255, 0.1);
        }
        
        .footer-text {
            margin-top: 32px;
            color: #64748b;
            font-size: 0.8rem;
        }
        
        .footer-text a {
            color: #818cf8;
            text-decoration: none;
        }
        
        .footer-text a:hover {
            text-decoration: underline;
        }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="orb orb-3"></div>
    
    <div class="container">
        <div class="card">
            <div class="icon-container">
                <svg class="icon" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10"/>
                    <line x1="15" y1="9" x2="9" y2="15"/>
                    <line x1="9" y1="9" x2="15" y2="15"/>
                </svg>
            </div>
            
            <h1>Link Unavailable</h1>
            <p class="subtitle">
                This shortened link has been deactivated and is no longer redirecting to its destination.
            </p>
            
            <div class="info-box">
                <p>
                    <strong>Why am I seeing this?</strong><br>
                    This link has been deactivated by the owner or an administrator. It may be due to a violation of our terms of service or a manual deactivation.
                </p>
            </div>
            
            <div class="divider"></div>
            
            <div class="cta-section">
                <a href="/" class="btn btn-primary">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
                        <polyline points="9 22 9 12 15 12 15 22"/>
                    </svg>
                    Go to Homepage
                </a>
                <a href="/dashboard" class="btn btn-secondary">
                    Create Your Own Links
                </a>
            </div>
            
            <p class="footer-text">
                Powered by <a href="/">Link Snap</a> — Fast, secure URL shortening
            </p>
        </div>
    </div>
</body>
</html>
`;

// HTML page for expired links
const getExpiredLinkPage = (shortId, expiresAt, nonce = '') => {
    const isoDate = expiresAt ? new Date(expiresAt).toISOString() : '';
    const utcFallback = expiresAt ? new Date(expiresAt).toUTCString() : '';
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Link Expired - Link Snap</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
        }
        .orb { position: fixed; border-radius: 50%; filter: blur(80px); opacity: 0.5; animation: float 8s ease-in-out infinite; }
        .orb-1 { width: 400px; height: 400px; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); top: -100px; left: -100px; }
        .orb-2 { width: 300px; height: 300px; background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); bottom: -50px; right: -50px; animation-delay: -4s; }
        @keyframes float { 0%, 100% { transform: translateY(0) scale(1); } 50% { transform: translateY(-30px) scale(1.05); } }
        .container { position: relative; z-index: 10; max-width: 500px; width: 100%; text-align: center; }
        .card { background: rgba(255, 255, 255, 0.05); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 48px 32px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5); }
        .icon-container { width: 80px; height: 80px; margin: 0 auto 24px; background: linear-gradient(135deg, rgba(245, 158, 11, 0.2) 0%, rgba(217, 119, 6, 0.2) 100%); border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid rgba(245, 158, 11, 0.3); }
        .icon { width: 40px; height: 40px; stroke: #f59e0b; stroke-width: 2; fill: none; }
        h1 { font-size: 1.75rem; font-weight: 700; margin-bottom: 12px; background: linear-gradient(135deg, #fff 0%, #fcd34d 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
        .subtitle { color: #94a3b8; font-size: 1rem; line-height: 1.6; margin-bottom: 32px; }
        .info-box { background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: 16px; padding: 24px; margin-bottom: 32px; text-align: left; }
        .info-box p { color: #fbbf24; font-size: 1.1rem; line-height: 1.6; font-weight: 500; }
        .info-box strong { display: block; margin-bottom: 8px; font-size: 0.9rem; text-transform: uppercase; letter-spacing: 0.05em; color: #d97706; }
        .link-id { display: inline-block; background: rgba(255, 255, 255, 0.1); padding: 4px 12px; border-radius: 6px; font-family: monospace; color: #f59e0b; margin: 8px 0; }
        .btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 16px 28px; border-radius: 14px; font-size: 1rem; font-weight: 600; text-decoration: none; transition: all 0.3s ease; cursor: pointer; border: none; width: 100%; margin-bottom: 12px; }
        .btn-primary { background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: #fff; box-shadow: 0 4px 20px rgba(245, 158, 11, 0.4); }
        .btn-primary:hover { transform: translateY(-2px); box-shadow: 0 8px 30px rgba(245, 158, 11, 0.5); }
        .btn-secondary { background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1); color: #e2e8f0; }
        .footer-text { color: #475569; font-size: 0.8rem; margin-top: 32px; }
        .footer-text a { color: #818cf8; text-decoration: none; }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="container">
        <div class="card">
            <div class="icon-container">
                <svg class="icon" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10"/>
                    <polyline points="12 6 12 12 16 14"/>
                </svg>
            </div>
            <h1>Link Expired</h1>
            <p class="subtitle">The secure link you are trying to access is no longer active as its designated validity period has lapsed.</p>
            <div class="info-box">
                <p>
                    <strong>Reason for Deactivation</strong><br>
                    This link was configured with an automatic expiration timer which has now reached its conclusion. Access to the destination URL is permanently disabled for this link.
                </p>
                ${expiresAt ? `<p style="font-size: 0.75rem; margin-top: 8px; color: #94a3b8;">Expiration Timestamp: <span id="expiredDate">${utcFallback}</span></p>` : ''}
            </div>
            <div class="cta-section">
                <a href="/" class="btn btn-primary">Go to Homepage</a>
                <a href="/dashboard" class="btn btn-secondary">Create Your Own Links</a>
            </div>
            <p class="footer-text">Powered by <a href="/">Link Snap</a> — Fast, secure URL shortening</p>
        </div>
    </div>
    ${isoDate ? `
    <script data-cfasync="false"${nonce ? ` nonce="${nonce}"` : ''}>
        (function() {
            try {
                var el = document.getElementById('expiredDate');
                if (el) {
                    var d = new Date('${isoDate}');
                    el.textContent = d.toLocaleString(undefined, {
                        weekday: 'short',
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                        timeZoneName: 'short'
                    });
                }
            } catch (e) {}
        })();
    </script>` : ''}
</body>
</html>
`;
};

// HTML page for scheduled/pending links (not yet active)
const getScheduledLinkPage = (shortId, activeStartTime, nonce = '', req = null) => {
    const safeShortId = escapeHtml(shortId);
    const activateDate = new Date(activeStartTime);
    const isoDate = activateDate.toISOString();
    // Get base URL for display (use public base URL if req is present)
    const baseUrl = req
        ? getPublicBaseUrl(req)
        : (process.env.BASE_URL || process.env.CLIENT_URL || 'https://lksnp.qzz.io').replace(/\/$/, '');
    const shortLink = `${baseUrl}/${safeShortId}`;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Link Activates Soon - Link Snap</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
        }
        .orb { position: fixed; border-radius: 50%; filter: blur(80px); opacity: 0.5; animation: float 8s ease-in-out infinite; }
        .orb-1 { width: 400px; height: 400px; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); top: -100px; left: -100px; }
        .orb-2 { width: 300px; height: 300px; background: linear-gradient(135deg, #22c55e 0%, #16a34a 100%); bottom: -50px; right: -50px; animation-delay: -4s; }
        @keyframes float { 0%, 100% { transform: translateY(0) scale(1); } 50% { transform: translateY(-30px) scale(1.05); } }
        .container { position: relative; z-index: 10; max-width: 500px; width: 100%; text-align: center; }
        .card { background: rgba(255, 255, 255, 0.05); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 48px 32px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5); }
        .icon-container { width: 80px; height: 80px; margin: 0 auto 24px; background: linear-gradient(135deg, rgba(34, 197, 94, 0.2) 0%, rgba(22, 163, 74, 0.2) 100%); border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid rgba(34, 197, 94, 0.3); }
        .icon { width: 40px; height: 40px; stroke: #22c55e; stroke-width: 2; fill: none; }
        h1 { font-size: 1.75rem; font-weight: 700; margin-bottom: 12px; background: linear-gradient(135deg, #fff 0%, #86efac 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
        .subtitle { color: #94a3b8; font-size: 1rem; line-height: 1.6; margin-bottom: 24px; }
        .countdown-box { background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 16px; padding: 24px; margin-bottom: 24px; }
        .countdown-label { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; color: #22c55e; margin-bottom: 12px; }
        .countdown { display: flex; justify-content: center; gap: 12px; margin-bottom: 16px; }
        .countdown-item { background: rgba(255, 255, 255, 0.05); border-radius: 12px; padding: 12px 16px; min-width: 60px; }
        .countdown-value { font-size: 1.75rem; font-weight: 700; color: #fff; }
        .countdown-unit { font-size: 0.7rem; color: #94a3b8; text-transform: uppercase; }
        .activate-date { font-size: 0.9rem; color: #86efac; font-weight: 500; }
        .short-link { display: inline-block; background: rgba(255, 255, 255, 0.1); padding: 8px 16px; border-radius: 8px; font-family: monospace; font-size: 0.9rem; color: #a78bfa; margin-top: 12px; word-break: break-all; }
        .btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 16px 28px; border-radius: 14px; font-size: 1rem; font-weight: 600; text-decoration: none; transition: all 0.3s ease; cursor: pointer; border: none; width: 100%; margin-top: 8px; }
        .btn-primary { background: linear-gradient(135deg, #22c55e 0%, #16a34a 100%); color: #fff; box-shadow: 0 4px 20px rgba(34, 197, 94, 0.4); }
        .btn-primary:hover { transform: translateY(-2px); box-shadow: 0 8px 30px rgba(34, 197, 94, 0.5); }
        .btn-secondary { background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1); color: #e2e8f0; margin-top: 12px; }
        .footer-text { color: #475569; font-size: 0.8rem; margin-top: 24px; }
        .footer-text a { color: #818cf8; text-decoration: none; }
        .ready { display: none; }
        .ready.show { display: block; }
        .pending.hide { display: none; }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="container">
        <div class="card">
            <div class="icon-container">
                <svg class="icon" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10"/>
                    <polyline points="12 6 12 12 16 14"/>
                </svg>
            </div>
            
            <div class="pending">
                <h1>Link Activates Soon</h1>
                <p class="subtitle">This link is scheduled to go live shortly. The countdown below shows when it will become available.</p>
                
                <div class="countdown-box">
                    <div class="countdown-label">Activates in</div>
                    <div class="countdown" id="countdown">
                        <div class="countdown-item">
                            <div class="countdown-value" id="days">--</div>
                            <div class="countdown-unit">Days</div>
                        </div>
                        <div class="countdown-item">
                            <div class="countdown-value" id="hours">--</div>
                            <div class="countdown-unit">Hours</div>
                        </div>
                        <div class="countdown-item">
                            <div class="countdown-value" id="mins">--</div>
                            <div class="countdown-unit">Mins</div>
                        </div>
                        <div class="countdown-item">
                            <div class="countdown-value" id="secs">--</div>
                            <div class="countdown-unit">Secs</div>
                        </div>
                    </div>
                    <div class="activate-date" id="localDate">Loading...</div>
                </div>
                
                <div class="short-link">${shortLink}</div>
            </div>
            
            <div class="ready" id="readySection">
                <h1>Link is Now Live!</h1>
                <p class="subtitle">The link is ready to use. Click below to continue.</p>
                <a href="/${safeShortId}" class="btn btn-primary">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M5 12h14"/>
                        <path d="m12 5 7 7-7 7"/>
                    </svg>
                    Go to ${shortLink}
                </a>
            </div>
            
            <a href="/" class="btn btn-secondary">Go to Homepage</a>
            
            <p class="footer-text">Powered by <a href="/">Link Snap</a> — Fast, secure URL shortening</p>
        </div>
    </div>
    
    <script data-cfasync="false" nonce="${nonce}">
        const targetDate = new Date('${isoDate}');
        
        // Display date in user's local timezone
        document.getElementById('localDate').textContent = targetDate.toLocaleString(undefined, {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName: 'short'
        });
        
        function updateCountdown() {
            const now = new Date();
            const diff = targetDate - now;
            
            if (diff <= 0) {
                // Link is now active - show ready section
                document.querySelector('.pending').classList.add('hide');
                document.getElementById('readySection').classList.add('show');
                return;
            }
            
            const days = Math.floor(diff / (1000 * 60 * 60 * 24));
            const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
            const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
            const secs = Math.floor((diff % (1000 * 60)) / 1000);
            
            document.getElementById('days').textContent = days.toString().padStart(2, '0');
            document.getElementById('hours').textContent = hours.toString().padStart(2, '0');
            document.getElementById('mins').textContent = mins.toString().padStart(2, '0');
            document.getElementById('secs').textContent = secs.toString().padStart(2, '0');
        }
        
        updateCountdown();
        setInterval(updateCountdown, 1000);
    </script>
</body>
</html>
`;
};

// HTML page for password-protected links
const getPasswordEntryPage = (shortId, title, nonce = '', isPreview = false) => {
    const displayTitle = getDisplayTitle(title, shortId);
    const safeTitle = escapeHtml(displayTitle);
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${safeTitle} - Link Snap</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%);
            color: #fff;
            padding: 20px;
        }
        .orb { position: fixed; border-radius: 50%; filter: blur(80px); opacity: 0.5; animation: float 8s ease-in-out infinite; }
        .orb-1 { width: 400px; height: 400px; background: linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%); top: -100px; left: -100px; }
        .orb-2 { width: 300px; height: 300px; background: linear-gradient(135deg, #ec4899 0%, #be185d 100%); bottom: -50px; right: -50px; animation-delay: -4s; }
        @keyframes float { 0%, 100% { transform: translateY(0) scale(1); } 50% { transform: translateY(-30px) scale(1.05); } }
        .container { position: relative; z-index: 10; max-width: 450px; width: 100%; text-align: center; }
        .card { background: rgba(255, 255, 255, 0.05); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 24px; padding: 48px 32px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5); }
        .icon-container { width: 80px; height: 80px; margin: 0 auto 24px; background: linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(99, 102, 241, 0.2) 100%); border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid rgba(139, 92, 246, 0.3); }
        .icon { width: 40px; height: 40px; stroke: #a78bfa; stroke-width: 2; fill: none; }
        h1 { font-size: 1.5rem; font-weight: 700; margin-bottom: 8px; background: linear-gradient(135deg, #fff 0%, #c4b5fd 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
        .link-title { color: #818cf8; font-size: 0.9rem; margin-bottom: 8px; font-weight: 500; }
        .subtitle { color: #94a3b8; font-size: 0.9rem; line-height: 1.5; margin-bottom: 24px; }
        .form-group { margin-bottom: 20px; text-align: left; }
        .form-group label { display: block; font-size: 0.8rem; color: #94a3b8; margin-bottom: 8px; }
        .password-wrapper { position: relative; }
        .password-input { width: 100%; padding: 14px 48px 14px 16px; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(0, 0, 0, 0.2); color: #fff; font-size: 1rem; outline: none; transition: border-color 0.2s; }
        .password-input:focus { border-color: #8b5cf6; }
        .toggle-password { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); background: none; border: none; cursor: pointer; padding: 4px; }
        .toggle-password svg { width: 20px; height: 20px; stroke: #64748b; }
        .toggle-password:hover svg { stroke: #94a3b8; }
        .error-msg { color: #f87171; font-size: 0.8rem; margin-top: 8px; display: none; }
        .error-msg.show { display: block; }
        .btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 14px 24px; border-radius: 12px; font-size: 1rem; font-weight: 600; text-decoration: none; transition: all 0.3s ease; cursor: pointer; border: none; width: 100%; }
        .btn-primary { background: linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%); color: #fff; box-shadow: 0 4px 20px rgba(139, 92, 246, 0.4); }
        .btn-primary:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 8px 30px rgba(139, 92, 246, 0.5); }
        .btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
        .btn svg { width: 18px; height: 18px; }
        .loading { display: none; }
        .loading.show { display: flex; }
        .btn-text.hide { display: none; }
        .footer-text { color: #475569; font-size: 0.75rem; margin-top: 24px; }
        .footer-text a { color: #818cf8; text-decoration: none; }
        @keyframes shake { 0%, 100% { transform: translateX(0); } 25% { transform: translateX(-8px); } 75% { transform: translateX(8px); } }
        .shake { animation: shake 0.3s ease; }
    </style>
</head>
<body>
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="container">
        <div class="card" id="card">
            <div class="icon-container">
                <svg class="icon" viewBox="0 0 24 24">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                </svg>
            </div>
            <h1>Password Protected</h1>
            <p class="subtitle">This link is protected. Enter the password to continue.</p>
            <form id="passwordForm">
                <div class="form-group">
                    <label for="password">Password</label>
                    <div class="password-wrapper">
                        <input type="password" id="password" class="password-input" placeholder="Enter password" autocomplete="off" required />
                        <button type="button" class="toggle-password" id="togglePasswordBtn">
                            <svg id="eyeIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8z"/>
                                <circle cx="12" cy="12" r="3"/>
                            </svg>
                        </button>
                    </div>
                    <p class="error-msg" id="errorMsg"></p>
                </div>
                <button type="submit" class="btn btn-primary" id="submitBtn">
                    <span class="btn-text" id="btnText">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>
                            <polyline points="10 17 15 12 10 7"/>
                            <line x1="15" y1="12" x2="3" y2="12"/>
                        </svg>
                        Access Link
                    </span>
                    <span class="loading" id="loading">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation: spin 1s linear infinite;">
                            <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                        </svg>
                        Verifying...
                    </span>
                </button>
            </form>
            <p class="footer-text">Powered by <a href="/">Link Snap</a></p>
        </div>
    </div>
    <style>@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }</style>
    <script data-cfasync="false" nonce="${nonce}">
        const targetShortId = ${JSON.stringify(shortId)};
        const isPreview = ${JSON.stringify(Boolean(isPreview))};
        const form = document.getElementById('passwordForm');
        const passwordInput = document.getElementById('password');
        const errorMsg = document.getElementById('errorMsg');
        const submitBtn = document.getElementById('submitBtn');
        const btnText = document.getElementById('btnText');
        const loading = document.getElementById('loading');
        const card = document.getElementById('card');
        
        const toggleBtn = document.getElementById('togglePasswordBtn');
        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => {
                const type = passwordInput.type === 'password' ? 'text' : 'password';
                passwordInput.type = type;
                const eyeIcon = document.getElementById('eyeIcon');
                eyeIcon.innerHTML = type === 'password' 
                    ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8z"/><circle cx="12" cy="12" r="3"/>'
                    : '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>';
            });
        }
        
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const password = passwordInput.value;
            if (!password) return;
            
            submitBtn.disabled = true;
            btnText.classList.add('hide');
            loading.classList.add('show');
            errorMsg.classList.remove('show');
            
            try {
                const res = await fetch('/api/url/' + encodeURIComponent(targetShortId) + '/verify-password', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password, preview: isPreview })
                });
                const data = await res.json();
                
                if (res.ok && data.success) {
                    if (isPreview) {
                        const target = window.location.pathname + (data.token ? '?unlocked=' + encodeURIComponent(data.token) : '');
                        window.location.href = target;
                    } else {
                        const separator = data.originalUrl.includes('?') ? '&' : '?';
                        const qs = window.location.search.substring(1);
                        window.location.href = qs ? data.originalUrl + separator + qs : data.originalUrl;
                    }
                } else {
                    throw new Error(data.message || 'Incorrect password');
                }
            } catch (err) {
                errorMsg.textContent = err.message;
                errorMsg.classList.add('show');
                card.classList.add('shake');
                setTimeout(() => card.classList.remove('shake'), 300);
                passwordInput.value = '';
                passwordInput.focus();
            } finally {
                submitBtn.disabled = false;
                btnText.classList.remove('hide');
                loading.classList.remove('show');
            }
        });
        
        passwordInput.focus();
    </script>
</body>
</html>
`;
};

// HTML page for limit exceeded
const getLimitReachedPage = () => `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Link Unavailable - Link Snap</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, system-ui, sans-serif;
            background: #0f172a;
            color: #fff;
        }
        .card {
            background: rgba(30, 41, 59, 0.7);
            padding: 2rem;
            border-radius: 1rem;
            text-align: center;
            max-width: 400px;
            border: 1px solid rgba(255,255,255,0.1);
        }
        h1 { margin-bottom: 1rem; color: #f87171; }
        p { color: #94a3b8; margin-bottom: 1.5rem; line-height: 1.5; }
        .btn {
            display: inline-block;
            background: #3b82f6;
            color: white;
            padding: 0.75rem 1.5rem;
            border-radius: 0.5rem;
            text-decoration: none;
            font-weight: 500;
        }
    </style>
</head>
<body>
    <div class="card">
        <h1>Link Temporarily Unavailable</h1>
        <p>This link has reached its monthly traffic limit. Please contact the link owner or try again next month.</p>
        <a href="/" class="btn">Go to Link Snap</a>
    </div>
</body>
</html>
`;

// HTML page for anonymous redirect safety interstitial (anti-phishing window)
const getAnonymousRedirectInterstitialPage = (destinationUrl, shortId, nonce) => {
    let domain;
    try {
        domain = new URL(destinationUrl).hostname;
    } catch {
        domain = 'external destination';
    }
    const safeDestination = escapeHtml(destinationUrl);
    const safeDomain = escapeHtml(domain);

    const safeDestJson = JSON.stringify(destinationUrl).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Redirecting... - Link Snap</title>
    <meta name="robots" content="noindex, nofollow">
    <link rel="icon" href="/favicon.ico">
    <style nonce="${nonce || ''}">
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #090d16 0%, #0d1527 100%);
            color: #fff;
            padding: 20px;
        }
        .card {
            background: rgba(15, 23, 42, 0.85);
            backdrop-filter: blur(16px);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 20px;
            padding: 36px 32px;
            max-width: 480px;
            width: 100%;
            text-align: center;
            box-shadow: 0 20px 40px rgba(0, 0, 0, 0.5);
        }
        .badge {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            background: rgba(59, 130, 246, 0.15);
            border: 1px solid rgba(59, 130, 246, 0.3);
            color: #60a5fa;
            font-size: 12px;
            font-weight: 600;
            padding: 6px 12px;
            border-radius: 9999px;
            margin-bottom: 20px;
            text-transform: uppercase;
            letter-spacing: 0.05em;
        }
        h1 { font-size: 20px; margin-bottom: 12px; font-weight: 600; color: #f1f5f9; }
        p { font-size: 14px; color: #94a3b8; margin-bottom: 24px; line-height: 1.5; }
        .dest-box {
            background: rgba(0, 0, 0, 0.3);
            border: 1px solid rgba(255, 255, 255, 0.07);
            border-radius: 12px;
            padding: 14px;
            font-family: monospace;
            font-size: 14px;
            color: #38bdf8;
            word-break: break-all;
            margin-bottom: 24px;
        }
        .btn {
            display: block;
            width: 100%;
            padding: 12px 20px;
            border-radius: 10px;
            font-size: 15px;
            font-weight: 600;
            cursor: pointer;
            text-decoration: none;
            transition: all 0.2s;
            border: none;
        }
        .btn-primary {
            background: #2563eb;
            color: #fff;
            margin-bottom: 12px;
        }
        .btn-primary:hover { background: #1d4ed8; }
        .footer-note { font-size: 12px; color: #64748b; margin-top: 16px; }
        .countdown { font-weight: bold; color: #38bdf8; }
    </style>
</head>
<body>
    <div class="card">
        <div class="badge">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            Security Notice
        </div>
        <h1>Leaving Link Snap</h1>
        <p>This anonymous link is redirecting you to an external destination. You will be automatically redirected in <span class="countdown" id="timer">3</span>s.</p>
        <div class="dest-box">${safeDomain}</div>
        <a id="proceedBtn" href="${safeDestination}" class="btn btn-primary">Proceed Immediately</a>
        <div class="footer-note">Link verified by Link-Snap Safe Browsing</div>
    </div>
    <script nonce="${nonce || ''}">
        let timeLeft = 3;
        const timerEl = document.getElementById('timer');
        const dest = ${safeDestJson};
        const countdown = setInterval(() => {
            timeLeft--;
            if (timerEl) timerEl.textContent = timeLeft;
            if (timeLeft <= 0) {
                clearInterval(countdown);
                window.location.href = dest;
            }
        }, 1000);
    </script>
</body>
</html>`;
};

const inflightRequests = new Map();

const hasValidPasswordUnlockToken = async (req, urlDoc, shortId) => {
    const unlockCookie = req.cookies?.[`pwd_unlocked_${urlDoc.shortId}`] || req.cookies?.[`pwd_unlocked_${shortId}`];
    const unlockQuery = typeof req.query?.unlocked === 'string' ? req.query.unlocked : null;
    if (!unlockCookie && !unlockQuery) return false;

    let passwordHash = urlDoc.passwordHash;
    if (!passwordHash && urlDoc._id) {
        const fresh = await Url.findById(urlDoc._id).select('+passwordHash').lean();
        passwordHash = fresh?.passwordHash;
    }
    if (!passwordHash) return false;

    const expectedToken = getPreviewUnlockToken(urlDoc._id.toString(), passwordHash);
    return safeCompare(unlockCookie, expectedToken) || safeCompare(unlockQuery, expectedToken);
};

export const redirectUrl = async (req, res, next) => {
    const { shortId } = req.params;

    // Security: NoSQL Injection Prevention - Validate shortId contains only safe characters
    const aliasCheck = sanitizeAlias(shortId);
    if (!aliasCheck.valid) {
        // Invalid alias format - treat as not found
        return next();
    }

    // Check Bloom Filter first: if definitely doesn't exist, bypass cache/DB entirely
    try {
        const existsBloom = await bloomExists('urls', shortId);
        if (!existsBloom) {
            return next();
        }
    } catch (err) {
        console.warn('[BloomFilter] Check failed, falling back to DB lookup', err.message);
    }

    try {
        // 1. Check cache first (fast path)
        const cached = await getFromCache(shortId);
        if (cached) {
            if (cached.__notFound) {
                return res.status(404).send(getLinkNotFoundPage(shortId));
            }
            if (!cached.isActive) {
                return res.status(410).send(getInactiveLinkPage(shortId));
            }

            // check cached ban status FIRST to avoid DB hit
            if (cached.ownerBanned && cached.disableLinksOnBan) {
                return res.status(410).send(getInactiveLinkPage(shortId));
            }

            // If we have ownerId but no ban status in cache, we might need to check (once) 
            // and then update cache. But ideally, we should have stored it.
            // For safety during migration, if 'ownerBanned' is undefined, we could check DB
            // OR strictly trust the cache if we ensure cache invalidation on ban works.
            // Given the 'invalidateMultiple' called in AdminController, cache should be fresh.
            // However, to be robust:
            if (cached.ownerId && cached.ownerBanned === undefined) {
                const owner = await User.findById(cached.ownerId).select('isActive disableLinksOnBan').lean();
                if (owner) {
                    // Update cache with this info to prevent future lookups
                    const isBanned = !owner.isActive;
                    cached.ownerBanned = isBanned;
                    cached.disableLinksOnBan = owner.disableLinksOnBan;
                    await setInCache(shortId, cached);

                    if (isBanned && owner.disableLinksOnBan) {
                        return res.status(410).send(getInactiveLinkPage(shortId));
                    }
                }
            }

            // Check if link is ready to go live (activeStartTime)
            if (cached.activeStartTime && !isLinkActive(cached.activeStartTime)) {
                // Show countdown page until link activates
                return res.status(200).send(getScheduledLinkPage(shortId, cached.activeStartTime, res.locals.nonce, req));
            }

            // Check if link has expired
            if (cached.expiresAt && new Date() > new Date(cached.expiresAt)) {
                return res.status(410).send(getExpiredLinkPage(shortId, cached.expiresAt, res.locals.nonce));
            }

            // Check if link safetyStatus is present; if legacy cached entry, load from DB
            if (cached.safetyStatus === undefined && cached._id) {
                const freshDoc = await Url.findById(cached._id).select('safetyStatus safetyDetails').lean();
                if (freshDoc) {
                    cached.safetyStatus = freshDoc.safetyStatus || 'unchecked';
                    cached.safetyDetails = freshDoc.safetyDetails || null;
                    await setInCache(shortId, cached);
                }
            }

            // Check if link is malicious -> Intercept direct redirect with security warning page
            if (isMaliciousStatus(cached.safetyStatus)) {
                return res.status(200).send(getDirectRedirectWarningPage(cached, shortId, res.locals.nonce, req));
            }

            // Check if link is password protected (allow seamless pass-through if already unlocked via preview cookie)
            let isPasswordUnlocked = false;
            if (cached.isPasswordProtected) {
                const isUnlocked = await hasValidPasswordUnlockToken(req, cached, shortId);
                if (!isUnlocked) {
                    return res.send(getPasswordEntryPage(shortId, cached.title, res.locals.nonce));
                }
                isPasswordUnlocked = true;
            }

            // Check if visitor is a known bot/crawler or burst clicker (Anti-EDoS & Quota Shield)
            const clientIP = getUserIP(req);
            const burstCheck = await recordClickBurst(clientIP, shortId);
            const isKnownBot = isBotRequest(req);
            const isBot = isKnownBot || burstCheck.isBurst;

            // CHECK & INCREMENT USER USAGE (Atomic) - Only for legitimate non-bot visitors!
            if (cached.ownerId && !isBot) {
                const usageCheck = await checkAndIncrementClickUsage(cached.ownerId);
                if (!usageCheck.allowed) {
                    return res.status(403).send(getLimitReachedPage());
                }
            }

            // Async: Update clicks in DB (buffered) - only human clicks increment user count
            if (!isBot) {
                queueClickIncrement(cached._id);
            }

            // Time-Based Redirect logic (Pro/Business feature)
            // Only apply if owner has time_redirects feature
            if (cached.timeRedirects?.enabled && cached.ownerId) {
                // Check subscription cache first (24h TTL)
                let ownerSub = await getSubscriptionCache(cached.ownerId.toString());
                if (!ownerSub) {
                    // Cache miss - fetch from DB and cache
                    const owner = await User.findById(cached.ownerId).select('subscription role');
                    if (owner) {
                        ownerSub = { subscription: owner.subscription, role: owner.role };
                        await setSubscriptionCache(cached.ownerId.toString(), ownerSub);
                    }
                }

                if (ownerSub && (ownerSub.role === 'admin' || hasFeature(ownerSub, 'time_redirects'))) {
                    const timeDestination = getTimeBasedDestination(cached.timeRedirects);
                    if (timeDestination) {
                        if (!burstCheck.isBurst) {
                            const matchedTimeRule = cached.timeRedirects?.rules?.find(
                                (r) => r.destination === timeDestination
                            );
                            const timeMatchType = matchedTimeRule?.label?.trim()
                                || (matchedTimeRule?.startTime && matchedTimeRule?.endTime
                                    ? `${matchedTimeRule.startTime}-${matchedTimeRule.endTime}`
                                    : 'time_window');
                            trackVisit(cached._id, req, {
                                deviceMatchType: 'time_redirect',
                                timeMatchType,
                                isPasswordUnlocked,
                                ownerId: cached.ownerId || null,
                                destinationUrl: timeDestination,
                                isBot: isKnownBot,
                            });
                        }
                        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
                        return res.redirect(timeDestination);
                    }
                }
            }

            // Device-based redirect logic
            const { targetUrl, deviceMatchType } = getDeviceRedirectUrl(cached, req.headers['user-agent']);

            // Async Analytics Tracking — record legitimate visits & non-burst bots (bots never consume user quota)
            if (!burstCheck.isBurst) {
                trackVisit(cached._id, req, {
                    deviceMatchType,
                    timeMatchType: null,
                    isPasswordUnlocked,
                    ownerId: cached.ownerId || null,
                    destinationUrl: targetUrl,
                    isBot: isKnownBot,
                });
            }

            // Preserve query parameters (UTM tags, etc.), stripping internal confirmation/unlock tokens
            const forwardQueryEntries = Object.entries(req.query).filter(
                ([key]) => key !== 'confirmed' && key !== 'confirm_token' && key !== 'unlocked'
            );
            let finalUrl = targetUrl;
            if (forwardQueryEntries.length > 0) {
                try {
                    const urlObj = new URL(targetUrl);
                    for (const [key, value] of forwardQueryEntries) {
                        urlObj.searchParams.append(key, value);
                    }
                    finalUrl = urlObj.toString();
                } catch {
                    // If targetUrl is relative or invalid, simplistic append (fallback)
                    const separator = targetUrl.includes('?') ? '&' : '?';
                    const queryString = new URLSearchParams(forwardQueryEntries).toString();
                    finalUrl = `${targetUrl}${separator}${queryString}`;
                }
            }

            // Zero-Day Phishing Interstitial for Anonymous Links (requires HMAC-signed short-lived token)
            const isAnonymousLink = !cached.ownerId;
            const isConfirmed = verifyInterstitialConfirmToken(shortId, req.query.confirm_token || req.query.confirmed);
            if (isAnonymousLink && !isConfirmed && !isBot && !isInternalDomain(finalUrl)) {
                return res.send(getAnonymousRedirectInterstitialPage(finalUrl, shortId, res.locals.nonce));
            }

            if (cached.timeRedirects?.rules?.length > 0 || cached.activeStartTime) {
                res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
            }
            return res.redirect(finalUrl);
        }

        // 2. Cache miss - query database (with request coalescing to prevent Cache Stampede)
        let url;
        if (inflightRequests.has(shortId)) {
            url = await inflightRequests.get(shortId);
        } else {
            const fetchPromise = Url.findOne({
                $or: [{ shortId }, { customAlias: shortId }],
            }).lean().finally(() => inflightRequests.delete(shortId));
            
            if (inflightRequests.size < 10000) {
                inflightRequests.set(shortId, fetchPromise);
            }
            url = await fetchPromise;
        }

        // Removed case-insensitive fallback to prevent alias hijacking

        if (!url) {
            // Negative cache 404 for 60s to prevent Cache Penetration against MongoDB
            await setNegativeCache(shortId, 60);
            return res.status(404).send(getLinkNotFoundPage(shortId));
        }

        // 3. Fetch owner status alongside URL
        let ownerBanned = false;
        let disableLinksOnBan = false;

        if (url.createdBy) {
            const owner = await User.findById(url.createdBy).select('isActive disableLinksOnBan').lean();
            if (owner) {
                ownerBanned = !owner.isActive;
                disableLinksOnBan = owner.disableLinksOnBan;
            }
        }

        if (!url.isActive) {
            return res.status(410).send(getInactiveLinkPage(shortId));
        }

        if (ownerBanned && disableLinksOnBan) {
            return res.status(410).send(getInactiveLinkPage(shortId));
        }

        // Store in cache with ban status and safety status so fast-path handles all subsequent requests
        await setInCache(shortId, {
            ...url,
            ownerId: url.createdBy,
            ownerBanned,
            disableLinksOnBan
        });

        // Check if link is ready to go live (activeStartTime)
        if (url.activeStartTime && !isLinkActive(url.activeStartTime)) {
            // Show countdown page until link activates
            return res.status(200).send(getScheduledLinkPage(shortId, url.activeStartTime, res.locals.nonce, req));
        }

        // Check if link has expired
        if (url.expiresAt && new Date() > new Date(url.expiresAt)) {
            return res.status(410).send(getExpiredLinkPage(shortId, url.expiresAt, res.locals.nonce));
        }

        // Check if link is malicious -> Intercept direct redirect with security warning page
        if (isMaliciousStatus(url.safetyStatus)) {
            return res.status(200).send(getDirectRedirectWarningPage(url, shortId, res.locals.nonce, req));
        }

        // Check if link is password protected (allow seamless pass-through if already unlocked via preview cookie)
        let isPasswordUnlocked = false;
        if (url.isPasswordProtected) {
            const isUnlocked = await hasValidPasswordUnlockToken(req, url, shortId);
            if (!isUnlocked) {
                return res.send(getPasswordEntryPage(shortId, url.title, res.locals.nonce));
            }
            isPasswordUnlocked = true;
        }

        // Check if visitor is a known bot/crawler or burst clicker (Anti-EDoS & Quota Shield)
        const clientIP = getUserIP(req);
        const burstCheck = await recordClickBurst(clientIP, shortId);
        const isKnownBot = isBotRequest(req);
        const isBot = isKnownBot || burstCheck.isBurst;

        // CHECK & INCREMENT USER USAGE (Atomic) - Only for legitimate non-bot visitors!
        if (url.createdBy && !isBot) {
            const usageCheck = await checkAndIncrementClickUsage(url.createdBy);
            if (!usageCheck.allowed) {
                return res.status(403).send(getLimitReachedPage());
            }
        }

        // Increment clicks (buffered) - only human clicks increment user count
        if (!isBot) {
            queueClickIncrement(url._id);
        }

        // Time-Based Redirect logic (Pro/Business feature)
        // Only apply if owner has time_redirects feature
        if (url.timeRedirects?.enabled && url.createdBy) {
            // Fetch owner subscription and cache it (24h TTL)
            const ownerFull = await User.findById(url.createdBy).select('subscription role');
            if (ownerFull) {
                // Cache for future requests
                await setSubscriptionCache(url.createdBy.toString(), {
                    subscription: ownerFull.subscription,
                    role: ownerFull.role
                });

                if (ownerFull.role === 'admin' || hasFeature(ownerFull, 'time_redirects')) {
                    const timeDestination = getTimeBasedDestination(url.timeRedirects);
                    if (timeDestination) {
                        if (!burstCheck.isBurst) {
                            const matchedTimeRule = url.timeRedirects?.rules?.find(
                                (r) => r.destination === timeDestination
                            );
                            const timeMatchType = matchedTimeRule?.label?.trim()
                                || (matchedTimeRule?.startTime && matchedTimeRule?.endTime
                                    ? `${matchedTimeRule.startTime}-${matchedTimeRule.endTime}`
                                    : 'time_window');
                            trackVisit(url._id, req, {
                                deviceMatchType: 'time_redirect',
                                timeMatchType,
                                isPasswordUnlocked,
                                ownerId: url.createdBy || null,
                                destinationUrl: timeDestination,
                                isBot: isKnownBot,
                            });
                        }
                        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
                        return res.redirect(timeDestination);
                    }
                }
            }
        }

        // Device-based redirect logic
        const { targetUrl, deviceMatchType } = getDeviceRedirectUrl(url, req.headers['user-agent']);

        // Async Analytics Tracking — record legitimate visits & non-burst bots (bots never consume user quota)
        if (!burstCheck.isBurst) {
            trackVisit(url._id, req, {
                deviceMatchType,
                timeMatchType: null,
                isPasswordUnlocked,
                ownerId: url.createdBy || null,
                destinationUrl: targetUrl,
                isBot: isKnownBot,
            });
        }

        // Preserve query parameters (UTM tags, etc.), stripping internal confirmation/unlock tokens
        const forwardQueryEntries = Object.entries(req.query).filter(
            ([key]) => key !== 'confirmed' && key !== 'confirm_token' && key !== 'unlocked'
        );
        let finalUrl = targetUrl;
        if (forwardQueryEntries.length > 0) {
            try {
                const urlObj = new URL(targetUrl);
                for (const [key, value] of forwardQueryEntries) {
                    urlObj.searchParams.append(key, value);
                }
                finalUrl = urlObj.toString();
            } catch {
                // If targetUrl is relative or invalid, simplistic append (fallback)
                const separator = targetUrl.includes('?') ? '&' : '?';
                const queryString = new URLSearchParams(forwardQueryEntries).toString();
                finalUrl = `${targetUrl}${separator}${queryString}`;
            }
        }

        // Zero-Day Phishing Interstitial for Anonymous Links (requires HMAC-signed short-lived token)
        const isAnonymousLink = !url.createdBy;
        const isConfirmed = verifyInterstitialConfirmToken(shortId, req.query.confirm_token || req.query.confirmed);
        if (isAnonymousLink && !isConfirmed && !isBot && !isInternalDomain(finalUrl)) {
            return res.send(getAnonymousRedirectInterstitialPage(finalUrl, shortId, res.locals.nonce));
        }

        if (url.timeRedirects?.rules?.length > 0 || url.activeStartTime) {
            res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        }
        return res.redirect(finalUrl);
    } catch (error) {
        console.error('Redirect Error:', error);
        return res.status(500).send('Server Error');
    }
};

// Preview page handler (when user adds + at the end of URL)
export const previewUrl = async (req, res) => {
    // Extract shortId from regex match or params
    let shortId = req.params[0] || req.params.shortId;

    // Clean up: Remove any + or trailing slash using linear-time approach
    // Avoids ReDoS vulnerability from /[+/]+$/ regex
    while (shortId.length > 0 && (shortId.endsWith('+') || shortId.endsWith('/'))) {
        shortId = shortId.slice(0, -1);
    }

    // Check Bloom Filter first: if definitely doesn't exist, skip DB lookup
    try {
        const existsBloom = await bloomExists('urls', shortId);
        if (!existsBloom) {
            return res.status(404).send(getLinkNotFoundPage(shortId));
        }
    } catch (err) {
        console.warn('[BloomFilter] Check failed, falling back to DB lookup', err.message);
    }

    try {
        // Query database for the URL (include passwordHash for unlock verification)
        let url = await Url.findOne({
            $or: [{ shortId }, { customAlias: shortId }],
        }).select('+passwordHash').lean();

        // Removed case-insensitive fallback to prevent alias hijacking

        if (!url) {
            // Return proper 404 page for preview of non-existent links
            return res.status(404).send(getLinkNotFoundPage(shortId));
        }

        // Check if link is inactive
        if (!url.isActive) {
            return res.status(410).send(getInactiveLinkPage(shortId));
        }

        // Check if owner is banned and has links disabled
        if (url.createdBy) {
            const owner = await User.findById(url.createdBy).select('isActive disableLinksOnBan');
            if (owner && !owner.isActive && owner.disableLinksOnBan) {
                return res.status(410).send(getInactiveLinkPage(shortId));
            }
        }

        // Check if link has expired
        if (url.expiresAt && new Date() > new Date(url.expiresAt)) {
            return res.status(410).send(getExpiredLinkPage(shortId, url.expiresAt, res.locals.nonce));
        }

        // Check if link is password protected
        if (url.isPasswordProtected) {
            const isUnlocked = await hasValidPasswordUnlockToken(req, url, shortId);

            if (!isUnlocked) {
                return res.send(getPasswordEntryPage(shortId, url.title, res.locals.nonce, true));
            }
        }

        // Generate the short URLs using public base URL
        const publicBaseUrl = getPublicBaseUrl(req);
        const accessedUrl = `${publicBaseUrl}/${shortId}`;
        const randomUrl = `${publicBaseUrl}/${url.shortId}`;
        const customUrl = url.customAlias ? `${publicBaseUrl}/${url.customAlias}` : null;

        // Route "Continue to Destination" through the short link so clicks, analytics,
        // device targeting, and time-based redirects are properly applied.
        // For anonymous links, include a short-lived HMAC confirm token so users aren't
        // shown a duplicate interstitial right after the preview warning.
        const continueHref = !url.createdBy
            ? `${accessedUrl}?confirm_token=${encodeURIComponent(createInterstitialConfirmToken(shortId))}`
            : accessedUrl;

        // Determine if we're viewing via custom alias
        const viewingViaCustom = url.customAlias && shortId === url.customAlias;

        // Send the preview page with both URLs
        return res.send(
            getLinkPreviewPage(url, accessedUrl, randomUrl, customUrl, viewingViaCustom, res.locals.nonce, continueHref)
        );
    } catch (error) {
        console.error('Preview Error:', error);
        return res.status(500).send('Server Error');
    }
};
