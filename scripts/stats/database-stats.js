const fs = require('fs')
const SqliteDatabase = require('better-sqlite3')
const {
  EDDATA_CACHE_DIR,
  EDDATA_DATABASE_STATS,
  EDDATA_SYSTEMS_DB,
  EDDATA_LOCATIONS_DB,
  EDDATA_STATIONS_DB,
  EDDATA_TRADE_DB
} = require('../../lib/consts')
const { getISOTimestamp } = require('../../lib/utils/dates')

function openReadonly (dbPath) {
  if (!fs.existsSync(dbPath)) return null
  const db = new SqliteDatabase(dbPath, { readonly: true })
  db.pragma('busy_timeout = 5000')
  db.pragma('cache_size = -32768')
  db.pragma('temp_store = FILE')
  return db
}

// Read live WAL databases directly in read-only mode (0 extra disk/RAM, always fresh)
;(async () => {
  console.log('Updating database stats…')
  console.time('Update database stats')

  const systemsDb = openReadonly(EDDATA_SYSTEMS_DB)
  const locationsDb = openReadonly(EDDATA_LOCATIONS_DB)
  const stationsDb = openReadonly(EDDATA_STATIONS_DB)
  const tradeDb = openReadonly(EDDATA_TRADE_DB)

  const last24HoursTimestamp = getISOTimestamp(-1)

  const commodityStats = tradeDb
    ? tradeDb.prepare(`
        SELECT
          COUNT(*) AS marketOrders,
          COUNT(DISTINCT commodityName) AS uniqueCommodities,
          COUNT(DISTINCT marketId) AS tradeMarkets,
          SUM(CASE WHEN updatedAt > @last24HoursTimestamp THEN 1 ELSE 0 END) AS updatedInLast24Hours
        FROM commodities
      `).get({ last24HoursTimestamp })
    : null

  const stationStats = stationsDb
    ? stationsDb.prepare(`
        SELECT
          SUM(CASE WHEN stationType IS NULL OR stationType != 'FleetCarrier' THEN 1 ELSE 0 END) AS stations,
          SUM(CASE WHEN stationType = 'FleetCarrier' THEN 1 ELSE 0 END) AS fleetCarriers,
          SUM(CASE WHEN updatedAt > @last24HoursTimestamp THEN 1 ELSE 0 END) AS updatedInLast24Hours
        FROM stations
      `).get({ last24HoursTimestamp })
    : null

  const systemCount = systemsDb
    ? systemsDb.prepare('SELECT COUNT(*) as count FROM systems').get().count
    : 0
  const locationCount = locationsDb
    ? locationsDb.prepare('SELECT COUNT(*) as count FROM locations').get().count
    : 0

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

  if (systemsDb) systemsDb.close()
  if (locationsDb) locationsDb.close()
  if (stationsDb) stationsDb.close()
  if (tradeDb) tradeDb.close()
})()
