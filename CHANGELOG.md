# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Updated `@koa/router` to `^16.1.0`, `lru-cache` to `^11.6.9`, and refreshed transitive dependencies in `package-lock.json` (`npm audit` = 0 vulnerabilities).

### Security & Fixed (1.14.0) — Deep Audit Hardening & Reliability
- **Path Traversal Prevention (`lib/event-handlers/commodity-event.js`, `lib/stats/commodity-stats.js`):** Strictly validated untrusted EDDN `commodity.name` against `/^[a-z0-9_-]{1,80}$/` and confined `_saveReport` strictly within `EDDATA_CACHE_DIR` with atomic writes.
- **Zip-Bomb & Write-Lock Safety (`index.js`):** Added 4 MB `maxOutputLength` cap to `zlib.inflate`, removed ineffective per-message `AbortController` timers, and checked `databaseWriteLocked`/`shuttingDown` inside inflate callbacks.
- **Backup & Cron Race Fixes (`index.js`, `lib/backup.js`, `scripts/backup.js`, `scripts/restore.js`, `scripts/download.js`):** Triggered initial backup cleanly after startup maintenance finishes, synchronized `backupRunning` across weekly maintenance & compression, opened backups read-only in `verifyBackup()` (preventing WAL mutation of clean `VACUUM INTO` dumps), verified all tables (`rings`, `ring_hotspots`, `shipyard`, `outfitting`), added pre-flight source verification in `restore.js`, and enforced HTTPS + origin allowlist on remote manifest URLs in `download.js`.
- **ZeroMQ Resilience & Metrics (`index.js`, `lib/metrics.js`):** Wrapped ZeroMQ receive loop in auto-reconnecting backoff loop, incremented `metrics.eddnReconnectsTotal` on reconnects, enabled `app.proxy = true` for real client IP rate limiting behind Traefik, and hardened `/metrics` internal check with private/loopback socket IP verification.
- **SQLite Performance & Dead Code Cleanup (`lib/db/trade-db.js`, `lib/db/stations-db.js`, `lib/consts.js`, `lib/utils/write-json-atomic.js`):** Removed startup full-table `ANALYZE` and redundant `commodities_commodityName` index on `trade.db`, added missing maintenance/spatial indexes on `stations.db` (`stations_type_updatedAt`, `stations_coords`, `shipyard_updatedAt`, `outfitting_updatedAt`), added random tmp suffix + cleanup in `writeJsonAtomic`, and removed dead `SAVE_PAYLOAD_EXAMPLES` and `SKIP_TRADE_DB_SNAPSHOTS`.

### Changed (1.13.0) — Maintenance & Stats Pipeline Cleanup
- **Single-Pass Commodity Aggregation (`lib/stats/commodity-stats.js`):** Replaced 400+ sequential per-commodity SQLite queries (`N+1` loop) with a single `GROUP BY commodityName` query, drastically reducing hourly stats CPU & I/O time.
- **Lean Sequential DB Opening (`scripts/maintenance.js`, `scripts/backup.js`):** Removed `require('../lib/db')` from maintenance & backup subprocesses (which previously re-opened all 4 DBs at once with 480 MB SQLite cache + 1.4 GB mmap + redundant DDL/migrations). Each DB is now opened sequentially with a 64 MB cache cap and closed immediately after processing (~400 MB lower peak RAM).
- **Centralized Task Runner & `startup-maintenance.js` Fix (`lib/task-runner.js`, `scripts/startup-maintenance.js`):** Eliminated the last remaining `spawn('npm', ...)` calls in `startup-maintenance.js` (which failed with `ENOENT` in the hardened Docker image) and switched optional startup integrity checks from blocking `PRAGMA integrity_check` to fast `PRAGMA quick_check`.
- **Atomic Cache & Manifest Writes (`lib/utils/write-json-atomic.js`):** All JSON cache/report outputs (`database-stats.json`, `commodities.json`, `commodity-ticker.json`, `galnet-news.json`, `backup.json`, `downloads.json`) now write via `.tmp` + `renameSync` to prevent partial reads by `eddata-api`.
- Updated `User-Agent` headers in `galnet-news.js` and `lib/stats/commodity-stats.js` to use `Package.version` instead of hardcoded `1.2`.

### Added (1.12.0) — Cloudflare R2 Auto-Upload & Critical Hardened-Image Cron Fix
- **Cloudflare R2 Upload (`lib/r2-upload.js`, `scripts/backup-upload.js`, `scripts/backup-compress.js`):** Added official AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/lib-storage`) streaming multipart upload (16 MB parts, queue 2 for low RAM on 8 GB VPS) to Cloudflare R2. Uploads `.db.gz` archives first and `downloads.json` last for atomic client switch-over, plus optional dated snapshot mirroring to `R2_BACKUPS_BUCKET`. Cleanly skipped when `R2_*` credentials are unset.
- **Daily Backup & Manual Trigger (`index.js`):** Added optional `R2_DAILY_BACKUP=true` daily backup + R2 sync schedule (`04:00 UTC`), admin-protected `POST /backup-now` endpoint (`EDDATA_ADMIN_TOKEN` + rate limiting), and `r2Enabled`/`backupRunning` fields in `GET /health`.
- **Critical Fix — Hardened Docker Runner (`index.js`):** Replaced `spawn('npm', ['run', ...])` with direct `spawn(process.execPath, [scriptPath, ...args])` (`runCollectorTask`) so all scheduled tasks (`stats`, `maintenance:daily`, `maintenance:weekly`, `backup`, `backup:compress`) work reliably inside the hardened production Docker image (where global `npm` is stripped for Trivy CVE hardening) while saving ~60 MB RAM per subprocess.
- **Fixed (`index.js`, `scripts/backup-compress.js`):** Unified `maintenanceStartTime` to `Date.now()` (fixing negative `maintenance.duration` in `/health`), scoped `performance.clearMarks()` to message marks only, and guarded `backup-compress.js` against missing backup files or directories.

### Changed (1.11.0) — EDDN TCP Keepalive & Leaner `stations.db` Retention
- Enabled ZeroMQ TCP keepalive (`tcpKeepalive: 1`, idle 60s, interval 15s, count 4) on the EDDN subscriber socket (`index.js`) to prevent silent NAT/firewall idle drops and reduce reconnect churn.
- Lowered default `OUTFITTING_SHIPYARD_MAX_AGE_DAYS` from `30` to `14` days (`lib/consts.js`, aligned with `trade.db` retention) to keep `stations.db` compact and reduce SQLite page-cache memory pressure.

### Security (1.10.1)
- Added `SECURITY.md` and `.github/dependabot.yml` (npm, docker, github-actions).
- Hardened production `Dockerfile` (`apt-get upgrade -y` and removed unused global `npm`/`corepack`/`yarn` binaries from the runtime stage to eliminate bundled `node-tar`/`glob`/`minimatch` Trivy CVEs).
- Configured `ignore-unfixed: true` on Trivy image scans in `.github/workflows/docker-build-deploy.yml` so GitHub Code Scanning only reports actionable vulnerabilities.

### Added (1.10.0)
- Added a dark Elite-Dangerous-styled live HTML telemetry status page (`lib/status-page.js`) served on `GET /` (`https://collector.eddata.app/`) for browser requests (`Accept: text/html`, auto-refreshing every 30s), while keeping `text/plain` backward compatibility for `curl`/scripts and `/?format=text`.
- Suppressed noisy `npm notice` update banners during Docker builds via `ENV npm_config_update_notifier=false`.

### Changed (1.9.0) — Node.js 26 Modernization & Full Legacy Cleanup
- Removed dead `/usr/bin/vmtouch` cache trigger code (`databaseCacheTrigger`), obsolete `scripts/stats/snapshot-databases.js` (`VACUUM INTO` `.snapshots/` copies — stats now read live WAL DBs directly in read-only mode), obsolete `scripts/build-docker.*`, and legacy `--disable-warning=DEP0180` flags.
- Replaced manual CORS middleware in `index.js` with official `@koa/cors`.
- Adopted native Node.js 26 APIs: `process.loadEnvFile()` (removed `dotenv`), `fs.promises.statfs()` in `scripts/backup.js` (removed `check-disk-space`), and one-shot `crypto.hash('sha1', chunk, 'hex')` for EDDN deduplication.
- Optimized `Dockerfile` to install production dependencies directly (`npm ci --omit=dev`) and run `CMD ["node", "index.js"]` for lower RAM overhead and direct `SIGTERM` graceful shutdown; bumped `engines.node` to `>=26.0.0`.

### Changed (1.8.0) — Unified Batched DB Maintenance & Incremental Vacuum
- Replaced the three overlapping legacy maintenance scripts (`scripts/optimize.js`, `scripts/safe-vacuum.js`, `scripts/cleanup-old-trades.js`) with a single unified `scripts/maintenance.js` (`npm run maintenance:daily` / `npm run maintenance:weekly`).
- Switched `trade.db` retention default from 30 days to **15 days** (configurable via `TRADE_DATA_MAX_AGE_DAYS`, aligned with the API's 14-day max query window) and added **10,000-row batched deletes** with periodic passive WAL checkpoints to eliminate WAL spikes and API lock stalls.
- Added automated **orphan & stale cleanup for `stations.db` (`shipyard` & `outfitting`)** (default 30 days via `OUTFITTING_SHIPYARD_MAX_AGE_DAYS` or missing parent `marketId`) so `stations.db` cannot grow unbounded.
- Enabled `PRAGMA auto_vacuum = INCREMENTAL` on new `trade.db` / `stations.db` databases (plus `--enable-incremental-vacuum` one-time converter for existing DBs) and replaced the risky Sunday full-`VACUUM` cron with a daily `03:30 UTC` zero-downtime `maintenance:daily` job (`PRAGMA incremental_vacuum` + `wal_checkpoint(TRUNCATE)` + `PRAGMA optimize`).

### Added (1.7.3)
- Added `powerplayUpdatedAt` (`TEXT`, ISO 8601 UTC) column and automatic schema migration to `systems.db` (`lib/db/systems-db.js`).
- Updated `FSDJump` and `Location` journal event handlers (`lib/event-handlers/journal-event/fsdjump-event.js`, `location-event.js`) to record `powerplayUpdatedAt` on every message (including messages that confirm unchanged values or clear Powerplay fields) while never overwriting newer Powerplay values with an older message.

### Fixed (1.7.2)
- Fixed `hotTrades` SQL query in `scripts/stats/commodity-stats.js` using `ROW_NUMBER() OVER (PARTITION BY commodityName ...)` so the top 20 profitable commodities always populate `/v2/news/commodities` and `https://eddata.app/trading`.

### Fixed (1.7.1)
- Normalized Frontier's single-`l` `eRingClass_Metalic` journal typo to `Metallic` in `mining-utils.js`.

### Added (1.7.0)
- Added EDDN `shipyard/2` (`lib/event-handlers/shipyard-event.js`) and `outfitting/2` (`lib/event-handlers/outfitting-event.js`) ingestion into `stations.db` (`shipyard` and `outfitting` tables with `NOCASE` indexes) and Prometheus schema labels.

### Added (1.6.0)
- Added planetary ring & mining hotspot ingestion into `locations.db` (`rings` and `ring_hotspots` tables with composite/coordinate indexes):
  - `lib/event-handlers/journal-event/scan-event.js` ingests `Scan` events exclusively for ringed bodies (ring class, reserve level, radii, mass, distance to arrival) to keep disk and RAM usage minimal.
  - `lib/event-handlers/journal-event/saa-signals-event.js` ingests ring mining hotspots from both `journal/1` (`SAASignalsFound`) and `fssbodysignals/1`, normalizing commodity slugs to match `trade.db`.
  - Added streaming Spansh seed importer (`scripts/import-mining-spansh.js`, `npm run import:mining`) to seed thousands of populated-bubble rings and hotspots with `<60 MB` RAM.

### Added (1.5.0)
- Added internal-only Prometheus `/metrics` endpoint (`@prometheus-io/client`, `lib/metrics.js`) exposing default Node.js runtime metrics, EDDN live message counts by schema, EDDN error & connection gauges, SQLite database file sizes (`systems.db`, `locations.db`, `stations.db`, `trade.db`), and live entity counts from `database-stats.json`.

### Changed (1.4.2)
- Moved `cross-env` to `devDependencies` and removed obsolete legacy scripts (`scripts/deploy.js`, `scripts/seed/stations-eddb.js`, `scripts/seed/stations-edsm.js`).

### Fixed (1.4.1)
- Explicitly cleared `powerplayState`, `controllingPower`, and `powers` to `NULL` in `fsdjump-event.js` and `location-event.js` when newer EDDN `FSDJump`/`Location` events omit them.

### Added (1.4.0)
- Added Powerplay columns (`powerplayState`, `controllingPower`, `powers`) to `systems.db` with automatic schema migration and ingestion from EDDN `journal/1` `FSDJump` & `Location` events.
- Resolved unambiguous `message.systemName` lookups against `systems.db` in `commodity-event.js` to populate missing station coordinates and update Fleet Carrier locations when markets move systems.

### Fixed (1.3.1)
- Updated `scripts/stats/database-stats.js` to read all 4 live SQLite WAL databases directly in `readonly` mode instead of reusing stale 6-hour snapshots that showed `0` systems/stations/carriers.

### Added (1.3.0)
- Added `CarrierJump` event handler (`lib/event-handlers/journal-event/carrierjump-event.js`) aligned with EDDN `journal/1` to keep Fleet Carrier system coordinates up to date on jump.
- Persisted `carrierDockingAccess`, `prohibited`, and `stationType` from EDDN `commodity/3` (EDDN PR `#220`/`#221`) on both new and existing stations in `commodity-event.js`.

### Fixed (1.3.0)
- Fixed case-sensitivity bug in `docked-event.js` (`techBroker` → lowercase `techbroker`) so Technology Broker stations are properly indexed.
- Fixed `undefined` `maxLandingPadSize` bind crash in `docked-event.js` that silently dropped `Docked` events for `OnFootSettlement` and unknown station types.
- Preserved `prohibited` and `carrierDockingAccess` in `docked-event.js` on existing stations instead of overwriting `commodity/3` metadata with `NULL`.
- Added strict coordinate and `StarSystem` guards (including `(0, 0, 0)` non-Sol check) in `fsdjump-event.js` and `location-event.js`.
- Sanitized numeric prices, counts, and empty-string brackets (`""`) in `commodity-event.js` for EDDN `commodity/3` CAPI edge cases.

### Changed (1.2.0)
- Replaced custom `console` timestamp monkey-patching with `pino` structured logging (`lib/logger.js`).
- Replaced manual HTTP security headers with `koa-helmet`.
- Replaced manual cooldown tracking with `rate-limiter-flexible` (`RateLimiterMemory` for global and `/refresh-stats` limits).
- Replaced manual `Set` message deduplication cache with `lru-cache` (`LRUCache`, max 50,000 entries, 10-minute TTL).
- Replaced raw `https.get` wrappers in `lib/stats/commodity-stats.js` and `scripts/stats/galnet-news.js` with native `fetch` + `AbortSignal.timeout()`.
- Replaced custom recursive `getFolderSizeSync` in `scripts/backup.js` with `get-folder-size`.
- Replaced hand-rolled CLI flag parser in `scripts/import-data.js` with Node.js built-in `node:util` `parseArgs`.

### Added
- Admin token authentication (`EDDATA_ADMIN_TOKEN`), in-flight execution lock, and 60-second cooldown on `POST /refresh-stats`.
- Configurable CORS allowlist (`EDDATA_ALLOWED_ORIGINS`, defaulting to `https://eddata.app,https://www.eddata.app`) and HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).
- EDDN ZeroMQ idle watchdog (`EDDN_IDLE_TIMEOUT_MS`) with automatic reconnect and connection status reporting in `GET /health`.
- Graceful shutdown handler closing HTTP server, ZeroMQ socket, cron tasks, and SQLite connections cleanly on `SIGTERM`/`SIGINT`.
- `npm run vacuum` (`scripts/safe-vacuum.js`) and `npm run lint:fix` scripts.
- `.gitattributes` (enforcing LF line endings for `*.sh` and `Dockerfile`), `CONTRIBUTORS.md`, `.github/FUNDING.yml`, and `CHANGELOG.md`.

### Changed
- Switched default domain configuration to `eddata.app` (`collector.eddata.app`, `downloads.eddata.app`).
- Migrated `Dockerfile` to multi-stage Debian 13 (`node:26-trixie-slim`) without compilers or dev headers in the final production image.
- Updated GitHub Actions workflows to Node.js 26 and latest action major versions (`actions/checkout@v7`, `actions/setup-node@v7`, `docker/*@v4/@v6/@v7`, `github/codeql-action/upload-sarif@v4`).
- Upgraded `better-sqlite3` to `^13.2.0` for full Node.js 26 compatibility.
- Tuned per-database SQLite cache and `mmap_size` budgets in `lib/db/index.js` to prevent RAM over-allocation across 4 databases.
- Wrapped bulk writes in `commodity-event.js` and `navroute-event.js` in SQLite transactions for significantly lower WAL I/O.
- Moved database snapshot storage into `EDDATA_DATA_DIR/.snapshots` so snapshots stay inside the persistent Docker volume.
- Replaced blocking `execSync` in `scripts/startup-maintenance.js` and main-thread `VACUUM` in `index.js` with asynchronous child processes.
- Removed unused `koa-bodyparser` middleware.

### Fixed
- Added WAL read-only fallback in `scripts/stats/database-stats.js` and `scripts/stats/commodity-stats.js` so trade stats, `commodities.json`, and `commodity-ticker.json` are generated memory-safely even when `SKIP_TRADE_DB_SNAPSHOTS=true`.
- Fixed critical `getSystemSector()` argument bug across all 6 call sites (passing `(x, y, z)` coordinates instead of `systemName`).
- Fixed data loss in `approach-settlement-event.js` where existing station rows were overwritten with `NULL` values instead of updated.
- Fixed Sol `(0, 0, 0)` coordinate check in `lib/stats/commodity-stats.js` treating `0` as missing coordinates.
- Fixed operator precedence bug in `maxPriceDelta` calculation in `lib/stats/commodity-stats.js`.
- Fixed `-journal}` filename typo in `lib/backup.js`, `scripts/restore.js`, and `scripts/download.js`.
- Fixed `areSnapshotsFresh()` always returning `false` when `SKIP_TRADE_DB_SNAPSHOTS=true`.
- Fixed `lib/consts.js` ignoring `EDDATA_*_DB` and `MAINTENANCE_*` environment variables.
- Fixed missing null/array guards in EDDN event handlers and missing `try/catch` around `JSON.parse` in `zlib.inflate` callback.
- Fixed message deduplication cache key collisions by hashing message content instead of `schema + timestamp`.
- Fixed `scripts/stats/galnet-news.js` missing HTTP timeout and overwriting valid cached articles on transient API failures.
- Fixed EDSM API timeout handler not destroying timed-out sockets.
- Fixed `.dockerignore` excluding legacy `ardent-*` folders instead of `eddata-*` and `data/.snapshots/`.
- Fixed column name mismatches (`controllingFaction`, `interstellarFactors`) in `scripts/seed/stations-edsm.js`.
- Fixed `--mode=update` and `--mode=append` behavior and SQL identifier quoting in `scripts/import-data.js`.

### Security
- Resolved all 10 `npm audit` vulnerabilities (including Koa host header injection, `path-to-regexp` ReDoS, `qs` DoS, and `cross-spawn` command injection).
- Protected `POST /refresh-stats` with constant-time token comparison (`crypto.timingSafeEqual`).
- Eliminated SQL string interpolation in `VACUUM INTO`, `ATTACH DATABASE`, `scripts/optimize.js`, `scripts/cleanup-old-trades.js`, and added identifier validation to `lib/sql-helper.js`.
- Replaced shell-interpolated `exec` for `vmtouch` with `execFile`.
- Added path traversal validation and HTTP status checks to `scripts/download.js`.

### Removed
- Removed Cloudflare R2 upload script (`scripts/upload-to-r2.js`) and setup documentation (`docs/CLOUDFLARE-R2-SETUP.md`).

## [1.0.0] - 2025-11-17

### Added
- Initial release of EDData Collector with EDDN ZeroMQ ingestion, 4 SQLite databases, snapshot-based stats generation, and Docker deployment support.
