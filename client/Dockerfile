# syntax=docker/dockerfile:1
# ── Stage 1: Build the React SPA ──────────────────────────────────────────────
FROM --platform=$BUILDPLATFORM node:24-alpine AS builder

WORKDIR /app

# Install dependencies first (cache layer — only invalidated when package.json changes)
COPY --link client/package.json client/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci

# Copy source (invalidates cache when source changes)
COPY --link client/ ./

# Build-time env vars (public values only — these are baked into the JS bundle)
ARG VITE_BASE_URL=https://lksnp.qzz.io
ARG VITE_DOMAIN=lksnp.qzz.io
ARG VITE_API_URL=/api

ENV VITE_BASE_URL=$VITE_BASE_URL \
    VITE_DOMAIN=$VITE_DOMAIN \
    VITE_API_URL=$VITE_API_URL

RUN --mount=type=cache,target=/app/node_modules/.vite \
    npm run build


# ── Stage 2: Serve with Nginx ──────────────────────────────────────────────────
FROM nginx:1.31-alpine AS production

# Update system packages to patch vulnerabilities (like CVE-2026-31789)
RUN apk update && apk upgrade --no-cache

LABEL org.opencontainers.image.source="https://github.com/tanaymondal56/Link-Snap" \
      org.opencontainers.image.description="Link-Snap Frontend SPA" \
      org.opencontainers.image.licenses="MIT"

# Remove default Nginx page
RUN rm -rf /usr/share/nginx/html/*

# Copy compiled assets from builder and strip Cloudflare Pages control files
COPY --link --from=builder /app/dist /usr/share/nginx/html
RUN rm -f /usr/share/nginx/html/_headers /usr/share/nginx/html/_routes.json

# Copy Nginx SPA config (the one already in client/)
COPY --link client/nginx.conf /etc/nginx/conf.d/default.conf

# Align non-root UID 101 (built-in nginx user) with K8s frontend-deployment.yaml
# and move PID file to writable /tmp for readOnlyRootFilesystem compatibility
RUN sed -i '/^user /d; s|/run/nginx.pid|/tmp/nginx.pid|g; s|/var/run/nginx.pid|/tmp/nginx.pid|g' /etc/nginx/nginx.conf \
    && chown -R 101:101 /usr/share/nginx/html /var/cache/nginx /var/log/nginx

USER 101

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["wget", "--no-verbose", "--tries=1", "--spider", "http://127.0.0.1:8080/index.html"]

CMD ["nginx", "-g", "daemon off;"]
