# SQLite Storage & Maintenance Architecture (`eddata-collector v1.9+`)

## Overview
`eddata-collector` stores all Elite Dangerous data across four WAL-mode SQLite databases (`systems.db`, `locations.db`, `stations.db`, `trade.db`) tuned for an 8 GB RAM server.

## Key Optimizations
- **WAL Mode + Direct Read-Only Queries:** `eddata-api` (via `piscina` worker pool) and `eddata-collector` stats scripts (`database-stats.js`, `commodity-stats.js`) read live WAL databases directly with `{ readonly: true }`. No `.snapshots/` copies are needed.
- **Incremental Auto-Vacuum (`PRAGMA auto_vacuum = INCREMENTAL`):** Enabled on `trade.db` and `stations.db` so deleted pages are reclaimed incrementally without blocking `eddata-api` or requiring 2× disk space.
- **Batched Deletes (`10,000` rows/batch):** `scripts/maintenance.js` purges expired rows in 10k batches with periodic `PRAGMA wal_checkpoint(PASSIVE)` to keep WAL files small and prevent API lock stalls.
- **Aligned Retention Defaults:**
  - `TRADE_DATA_MAX_AGE_DAYS=15` (matches `eddata-api`'s 14-day max query window)
  - `OUTFITTING_SHIPYARD_MAX_AGE_DAYS=30` (plus automatic orphan purge when a parent `marketId` is removed)
  - `RESCUE_SHIP_MAX_AGE_DAYS=7`, `FLEET_CARRIER_MAX_AGE_DAYS=90`
  - `systems.db` and `locations.db` (`rings`, `ring_hotspots`) are never purged — only checkpointed and optimized.

## Schedules & Manual Commands
- **Daily (`03:30 UTC`, zero downtime):** `npm run maintenance:daily` (batched purge + `PRAGMA incremental_vacuum(4000)` + `wal_checkpoint(TRUNCATE)` + `PRAGMA optimize`).
- **Weekly (`Thursday 07:00 UTC`):** `npm run maintenance:weekly` (adds `ANALYZE`) followed by `VACUUM INTO` backups (`npm run backup` & `npm run backup:compress`).
- **One-time migration for older DBs:** `node scripts/maintenance.js --mode=daily --enable-incremental-vacuum`.
