# Multi-stage build on Debian 13 (Trixie) with Node.js 26
# Keeps compilers and build headers out of the final production image
FROM node:26-trixie-slim AS builder

ENV npm_config_update_notifier=false

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    pkg-config \
    libzmq3-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package manifests first for optimal layer caching
COPY package*.json ./

# Install production dependencies only and ensure native modules match target arch
RUN npm ci --omit=dev && \
    npm rebuild better-sqlite3 zeromq && \
    npm cache clean --force

# Production stage (no compilers or dev headers)
FROM node:26-trixie-slim AS production

RUN apt-get update && \
    apt-get upgrade -y --no-install-recommends && \
    apt-get install -y --no-install-recommends libzmq5 && \
    rm -rf /var/lib/apt/lists/* && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
           /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
           /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg && \
    groupadd -g 1001 -r eddata && \
    useradd -r -u 1001 -g eddata -m -d /home/eddata eddata

WORKDIR /app

# Copy production node_modules from builder stage
COPY --from=builder --chown=eddata:eddata /app/node_modules ./node_modules

# Copy package files and application source
COPY --chown=eddata:eddata package*.json ./
COPY --chown=eddata:eddata . .

# Create required runtime directories with proper ownership
RUN mkdir -p /app/eddata-data/cache /app/eddata-backup /app/eddata-downloads && \
    chown -R eddata:eddata /app

USER eddata

EXPOSE 3002

LABEL org.opencontainers.image.title="EDData Collector"
LABEL org.opencontainers.image.description="Elite Dangerous Data Collector for EDDN data"
LABEL org.opencontainers.image.vendor="EDDataAPI"
LABEL org.opencontainers.image.source="https://github.com/EDDataAPI/eddata-collector"

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD node -e " \
        const http = require('http'); \
        const options = { \
            hostname: '127.0.0.1', \
            port: process.env.EDDATA_COLLECTOR_LOCAL_PORT || 3002, \
            path: '/health', \
            timeout: 5000 \
        }; \
        const req = http.request(options, (res) => { \
            process.exit(res.statusCode === 200 ? 0 : 1); \
        }); \
        req.on('error', () => process.exit(1)); \
        req.on('timeout', () => { req.destroy(); process.exit(1); }); \
        req.end();" || exit 1

CMD ["node", "index.js"]
