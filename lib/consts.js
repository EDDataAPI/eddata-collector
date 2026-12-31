const path = require('path')
const fs = require('fs')

// Valid config file locations
const EDDATA_CONFIG_LOCATIONS = [
  '/etc/eddata.config',
  path.join(__dirname, '../../eddata.config'),
  path.join(__dirname, '../eddata.config')
]

for (const configPath of EDDATA_CONFIG_LOCATIONS.reverse()) {
  if (fs.existsSync(configPath)) process.loadEnvFile(configPath)
}

// Note: EDDATA_DOMAIN is not used when EDDATA_DOWNLOADS_BASE_URL is explicitly set
const EDDATA_DOMAIN = process.env?.EDDATA_DOMAIN ?? 'eddata.app'

const EDDATA_DOWNLOADS_BASE_URL = process.env?.EDDATA_DOWNLOADS_BASE_URL ?? `https://downloads.${EDDATA_DOMAIN}`

const EDDN_SERVER = process.env?.EDDN_SERVER ?? 'tcp://eddn.edcd.io:9500'
const EDDN_IDLE_TIMEOUT_MS = parseInt(process.env?.EDDN_IDLE_TIMEOUT_MS ?? `${5 * 60 * 1000}`, 10)

const EDDATA_COLLECTOR_LOCAL_PORT = parseInt(process.env?.EDDATA_COLLECTOR_LOCAL_PORT ?? '3002', 10)
const EDDATA_COLLECTOR_DEFAULT_CACHE_CONTROL = `public, max-age=${60 * 15}, stale-while-revalidate=${60 * 60}, stale-if-error=${60 * 60}`

const EDDATA_ALLOWED_ORIGINS = (process.env?.EDDATA_ALLOWED_ORIGINS ?? `https://${EDDATA_DOMAIN},https://www.${EDDATA_DOMAIN}`)
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean)

const EDDATA_ADMIN_TOKEN = process.env?.EDDATA_ADMIN_TOKEN ?? ''

// Detect container environment and adjust paths accordingly
const isContainerEnv =
  process.env.NODE_ENV === 'production' ||
  fs.existsSync('/.dockerenv') ||
  fs.existsSync('/run/.containerenv') ||
  !!process.env.KUBERNETES_SERVICE_HOST ||
  fs.existsSync('/home/container') // Retain for compatibility with container platforms
const defaultDataDir = isContainerEnv
  ? path.join(process.cwd(), 'eddata-data')
  : path.join(__dirname, '../eddata-data')
const defaultBackupDir = isContainerEnv
  ? path.join(process.cwd(), 'eddata-backup')
  : path.join(__dirname, '../eddata-backup')
const defaultDownloadsDir = isContainerEnv
  ? path.join(process.cwd(), 'eddata-downloads')
  : path.join(__dirname, '../eddata-downloads')

const EDDATA_DATA_DIR = process.env?.EDDATA_DATA_DIR ?? defaultDataDir
const EDDATA_CACHE_DIR = process.env?.EDDATA_CACHE_DIR ?? path.join(EDDATA_DATA_DIR, 'cache')
const EDDATA_BACKUP_DIR = process.env?.EDDATA_BACKUP_DIR ?? defaultBackupDir
const EDDATA_DOWNLOADS_DIR = process.env?.EDDATA_DOWNLOADS_DIR ?? defaultDownloadsDir
const EDDATA_BACKUP_LOG = path.join(EDDATA_BACKUP_DIR, 'backup.log')
const EDDATA_DATABASE_STATS = path.join(EDDATA_CACHE_DIR, 'database-stats.json')

const EDDATA_SYSTEMS_DB = process.env?.EDDATA_SYSTEMS_DB ?? path.join(EDDATA_DATA_DIR, 'systems.db')
const EDDATA_LOCATIONS_DB = process.env?.EDDATA_LOCATIONS_DB ?? path.join(EDDATA_DATA_DIR, 'locations.db')
const EDDATA_STATIONS_DB = process.env?.EDDATA_STATIONS_DB ?? path.join(EDDATA_DATA_DIR, 'stations.db')
const EDDATA_TRADE_DB = process.env?.EDDATA_TRADE_DB ?? path.join(EDDATA_DATA_DIR, 'trade.db')

// Data in the Systems DB assumes these values and needs rebuilding if changes
const SYSTEM_GRID_SIZE = 100 // In light years
const SYSTEM_SECTOR_HASH_LENGTH = 8 // Enough to minimise sector ID collisions

const TRADE_DATA_MAX_AGE_DAYS = parseIntInRange(process.env?.TRADE_DATA_MAX_AGE_DAYS, 15, 7, 60)
const RESCUE_SHIP_MAX_AGE_DAYS = parseIntInRange(process.env?.RESCUE_SHIP_MAX_AGE_DAYS, 7, 1, 30)
const FLEET_CARRIER_MAX_AGE_DAYS = parseIntInRange(process.env?.FLEET_CARRIER_MAX_AGE_DAYS, 90, 7, 365)
const OUTFITTING_SHIPYARD_MAX_AGE_DAYS = parseIntInRange(process.env?.OUTFITTING_SHIPYARD_MAX_AGE_DAYS, 14, 7, 180)
const MAINTENANCE_BATCH_SIZE = parseIntInRange(process.env?.MAINTENANCE_BATCH_SIZE, 10000, 1000, 50000)
const INCREMENTAL_VACUUM_PAGES = parseIntInRange(process.env?.INCREMENTAL_VACUUM_PAGES, 4000, 500, 50000)

// Automatic maintenance starts at 7 AM UTC on Thursdays, which is aligned with
// the weekly maintenance window for the game itself. It takes around an hour
// to purge old data, optimise the databases and create backups, two hours
// is allocated to provide a buffer.
//
// When the maintenance window offically ends at at 9 AM UTC the services will
// be reloaded so they take advantage of the recently performed database
// optimisations - a quirk of SQLite is that connections need to be restablished
// after a database has been optimized and that's the easiest way to do that.
//
// During the maintenance window the site and the API remain fully operational;
// the service stops ingesting new data until the maintenance tasks are done,
// but the game is offline at the same time anyway so no new data is coming in.
function parseIntInRange (value, fallback, min, max) {
  const parsed = parseInt(value, 10)
  if (Number.isNaN(parsed) || parsed < min || parsed > max) return fallback
  return parsed
}

const MAINTENANCE_DAY_OF_WEEK = parseIntInRange(process.env?.MAINTENANCE_DAY_OF_WEEK, 4, 0, 6) // 4 is Thursdays
const MAINTENANCE_WINDOW_START_HOUR = parseIntInRange(process.env?.MAINTENANCE_WINDOW_START_HOUR, 7, 0, 23) // Starts at 7 AM UTC
const MAINTENANCE_WINDOW_END_HOUR = parseIntInRange(process.env?.MAINTENANCE_WINDOW_END_HOUR, 9, 0, 23) // Ends at 9 AM UTC

// Performance: Skip startup maintenance for faster restarts when cache is fresh
// Set to 'true' to completely skip integrity checks and stats generation on startup
const SKIP_STARTUP_MAINTENANCE = process.env?.SKIP_STARTUP_MAINTENANCE === 'true'

// Performance: Skip slow regional commodity reports (Core Systems, Colonia)
// These reports take 5-10 minutes to generate and are rarely used
// Set to 'true' to skip them and speed up stats generation by 80%
const SKIP_REGIONAL_COMMODITY_REPORTS = process.env?.SKIP_REGIONAL_COMMODITY_REPORTS === 'true'

// Performance: Skip expensive index creation on startup
// Useful for faster first-time startup (indexes can be created later)
const SKIP_EXPENSIVE_INDEXES = process.env?.SKIP_EXPENSIVE_INDEXES === 'true'

// Performance: Skip database integrity checks on startup
// Only needed after crashes or corruption, safe to skip in production
const SKIP_INTEGRITY_CHECKS = process.env?.SKIP_INTEGRITY_CHECKS === 'true'

// Performance: Skip trade.db snapshots to prevent OOM on servers with limited RAM
// trade.db can be 7GB+ and snapshotting requires significant RAM
// Set to 'true' on servers with <16GB RAM to prevent OOM kills
const SKIP_TRADE_DB_SNAPSHOTS = process.env?.SKIP_TRADE_DB_SNAPSHOTS === 'true'

// Cloudflare R2 S3-compatible upload settings (optional — skipped cleanly when credentials are unset)
const R2_ACCOUNT_ID = (process.env?.R2_ACCOUNT_ID ?? '').trim()
const R2_ENDPOINT = (process.env?.R2_ENDPOINT ?? (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')).trim()
const R2_ACCESS_KEY_ID = (process.env?.R2_ACCESS_KEY_ID ?? '').trim()
const R2_SECRET_ACCESS_KEY = (process.env?.R2_SECRET_ACCESS_KEY ?? '').trim()
const R2_DOWNLOADS_BUCKET = (process.env?.R2_DOWNLOADS_BUCKET ?? 'eddata-downloads').trim()
const R2_BACKUPS_BUCKET = (process.env?.R2_BACKUPS_BUCKET ?? '').trim()
const R2_DAILY_BACKUP = process.env?.R2_DAILY_BACKUP === 'true'

module.exports = {
  EDDN_SERVER,
  EDDN_IDLE_TIMEOUT_MS,
  EDDATA_DOMAIN,
  EDDATA_ALLOWED_ORIGINS,
  EDDATA_ADMIN_TOKEN,
  EDDATA_COLLECTOR_LOCAL_PORT,
  EDDATA_COLLECTOR_DEFAULT_CACHE_CONTROL,
  EDDATA_DATA_DIR,
  EDDATA_CACHE_DIR,
  EDDATA_BACKUP_DIR,
  EDDATA_BACKUP_LOG,
  EDDATA_DOWNLOADS_BASE_URL,
  EDDATA_DOWNLOADS_DIR,
  EDDATA_DATABASE_STATS,
  EDDATA_SYSTEMS_DB,
  EDDATA_LOCATIONS_DB,
  EDDATA_STATIONS_DB,
  EDDATA_TRADE_DB,
  SYSTEM_GRID_SIZE,
  SYSTEM_SECTOR_HASH_LENGTH,
  TRADE_DATA_MAX_AGE_DAYS,
  RESCUE_SHIP_MAX_AGE_DAYS,
  MAINTENANCE_DAY_OF_WEEK,
  MAINTENANCE_WINDOW_START_HOUR,
  MAINTENANCE_WINDOW_END_HOUR,
  FLEET_CARRIER_MAX_AGE_DAYS,
  OUTFITTING_SHIPYARD_MAX_AGE_DAYS,
  MAINTENANCE_BATCH_SIZE,
  INCREMENTAL_VACUUM_PAGES,
  SKIP_STARTUP_MAINTENANCE,
  SKIP_REGIONAL_COMMODITY_REPORTS,
  SKIP_EXPENSIVE_INDEXES,
  SKIP_INTEGRITY_CHECKS,
  SKIP_TRADE_DB_SNAPSHOTS,
  R2_ACCOUNT_ID,
  R2_ENDPOINT,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_DOWNLOADS_BUCKET,
  R2_BACKUPS_BUCKET,
  R2_DAILY_BACKUP
}
