const fs = require('fs')
const SqliteDatabase = require('better-sqlite3')
const { EDDATA_CACHE_DIR, EDDATA_DATABASE_STATS, EDDATA_TRADE_DB, SKIP_TRADE_DB_SNAPSHOTS } = require('../../lib/consts')
const { getISOTimestamp } = require('../../lib/utils/dates')
const { createSnapshots, areSnapshotsFresh, getSnapshotPaths } = require('./snapshot-databases')

// Stats generation now uses database snapshots to avoid blocking production
// Snapshots are created hourly and provide consistent, fast stats queries
;(async () => {
  console.log('Updating database stats…')
  console.time('Update database stats')

  // Create or refresh database snapshots (only if stale)
  // Changed: Don't force refresh every time to avoid DB locks
  if (!areSnapshotsFresh()) {
    console.log('Creating database snapshots for stats generation...')
    createSnapshots()
  } else {
    console.log('Using existing database snapshots (still fresh)')
  }

  // Connect to snapshot databases (read-only, no WAL mode needed)
  const paths = getSnapshotPaths()
  const systemsDb = new SqliteDatabase(paths.systemsDb, { readonly: true })
  const locationsDb = new SqliteDatabase(paths.locationsDb, { readonly: true })
  const stationsDb = new SqliteDatabase(paths.stationsDb, { readonly: true })

  // Use snapshot if available; otherwise read live trade.db in WAL readonly mode (0 extra RAM/disk)
  const tradeDbPath = (!SKIP_TRADE_DB_SNAPSHOTS && fs.existsSync(paths.tradeDb))
    ? paths.tradeDb
    : (fs.existsSync(EDDATA_TRADE_DB) ? EDDATA_TRADE_DB : null)
  const tradeDb = tradeDbPath ? new SqliteDatabase(tradeDbPath, { readonly: true }) : null
  if (tradeDb) {
    tradeDb.pragma('busy_timeout = 5000')
    tradeDb.pragma('cache_size = -65536')
    tradeDb.pragma('temp_store = FILE')
  }

  // Optimized: Single combined query instead of 4 sub-queries for commodity stats
  // Skip if trade.db snapshot doesn't exist (SKIP_TRADE_DB_SNAPSHOTS=true)
  let commodityStats = null
  if (tradeDb) {
    commodityStats = tradeDb.prepare(`
      SELECT
        COUNT(*) AS marketOrders,
        COUNT(DISTINCT commodityName) AS uniqueCommodities,
        COUNT(DISTINCT marketId) AS tradeMarkets,
        SUM(CASE WHEN updatedAt > @last24HoursTimestamp THEN 1 ELSE 0 END) AS updatedInLast24Hours
      FROM commodities
    `).get({
      last24HoursTimestamp: getISOTimestamp(-1)
    })
  } else {
    console.log('  ⚡ Skipping trade stats (trade.db snapshot not available)')
  }

  // Optimized: Single combined query with CASE statements instead of 3 sub-queries
  const stationStats = stationsDb.prepare(`
    SELECT
      SUM(CASE WHEN stationType != 'FleetCarrier' THEN 1 ELSE 0 END) AS stations,
      SUM(CASE WHEN stationType = 'FleetCarrier' THEN 1 ELSE 0 END) AS fleetCarriers,
      SUM(CASE WHEN updatedAt > @last24HoursTimestamp THEN 1 ELSE 0 END) AS updatedInLast24Hours
    FROM stations
  `).get({
    last24HoursTimestamp: getISOTimestamp(-1)
  })

  // Simple COUNT queries for single-value stats
  const systemCount = systemsDb.prepare('SELECT COUNT(*) as count FROM systems').get().count
  const locationCount = locationsDb.prepare('SELECT COUNT(*) as count FROM locations').get().count

  // Build stats object with null-safe fallbacks
  const stats = {
    systems: systemCount || 0,
    pointsOfInterest: locationCount || 0,
    stations: {
      stations: stationStats?.stations ?? 0,
      carriers: stationStats?.fleetCarriers ?? 0,
      updatedInLast24Hours: stationStats?.updatedInLast24Hours ?? 0
    },
    trade: {
      markets: commodityStats?.tradeMarkets ?? 0,
      orders: commodityStats?.marketOrders ?? 0,
      updatedInLast24Hours: commodityStats?.updatedInLast24Hours ?? 0,
      uniqueCommodities: commodityStats?.uniqueCommodities ?? 0
    },
    updatedInLast24Hours: (commodityStats?.updatedInLast24Hours ?? 0) + (stationStats?.updatedInLast24Hours ?? 0),
    timestamp: new Date().toISOString()
  }
  if (!fs.existsSync(EDDATA_CACHE_DIR)) { fs.mkdirSync(EDDATA_CACHE_DIR, { recursive: true }) }
  fs.writeFileSync(EDDATA_DATABASE_STATS, JSON.stringify(stats, null, 2))
  console.timeEnd('Update database stats')

  // Close snapshot connections
  systemsDb.close()
  locationsDb.close()
  stationsDb.close()
  if (tradeDb) tradeDb.close()
})()
