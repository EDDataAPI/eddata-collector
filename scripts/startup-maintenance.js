// Startup maintenance runs asynchronously in the background after DB initialization
const fs = require('fs')
const path = require('path')
const { systemsDb, stationsDb, tradeDb } = require('../lib/db')
const { runCollectorTask } = require('../lib/task-runner')
const writeJsonAtomic = require('../lib/utils/write-json-atomic')
const {
  EDDATA_STATIONS_DB,
  EDDATA_SYSTEMS_DB,
  EDDATA_TRADE_DB,
  EDDATA_CACHE_DIR,
  SKIP_STARTUP_MAINTENANCE,
  SKIP_INTEGRITY_CHECKS
} = require('../lib/consts')

module.exports = async () => {
  console.time('Startup maintenance')

  if (SKIP_STARTUP_MAINTENANCE) {
    console.log('⚡ Skipping startup maintenance (SKIP_STARTUP_MAINTENANCE=true)')
    console.log('   Stats will be regenerated via cron schedule')
    console.timeEnd('Startup maintenance')
    return
  }

  console.log('Performing startup maintenance tasks...')

  if (SKIP_INTEGRITY_CHECKS) {
    console.log('⚡ Skipping database integrity checks (SKIP_INTEGRITY_CHECKS=true)')
  } else {
    console.log('Running fast SQLite quick_check on databases...')
    const databases = [
      { name: 'systems.db', db: systemsDb, path: EDDATA_SYSTEMS_DB },
      { name: 'stations.db', db: stationsDb, path: EDDATA_STATIONS_DB },
      { name: 'trade.db', db: tradeDb, path: EDDATA_TRADE_DB }
    ]

    for (const { name, db, path: dbPath } of databases) {
      if (!fs.existsSync(dbPath)) continue
      try {
        const startTime = Date.now()
        const result = db.prepare('PRAGMA quick_check').get()
        const duration = Math.round((Date.now() - startTime) / 1000)

        if (result.quick_check !== 'ok') {
          console.error(`❌ Database ${name} failed quick_check: ${result.quick_check}`)
          console.error('   Consider restoring from backup or rebuilding database')
        } else {
          console.log(`✓ Database ${name} quick_check OK (${duration}s)`)
        }
      } catch (error) {
        console.error(`❌ Failed to check ${name} integrity:`, error.message)
      }
    }
  }

  const hasDatabases =
    fs.existsSync(EDDATA_STATIONS_DB) ||
    fs.existsSync(EDDATA_SYSTEMS_DB) ||
    fs.existsSync(EDDATA_TRADE_DB)

  if (hasDatabases) {
    const cacheStatsPath = path.join(EDDATA_CACHE_DIR, 'database-stats.json')
    if (!fs.existsSync(cacheStatsPath)) {
      console.log('Generating initial database statistics and cache...')
      try {
        await runCollectorTask('stats')
        console.log('Database statistics and cache generated successfully')
      } catch (error) {
        console.error('Failed to generate database statistics:', error.message)
      }
    } else {
      console.log('✓ Skipping startup stats generation - cache already exists (refreshed hourly via cron)')
    }
  } else {
    console.log('No databases found, creating empty cache files...')

    const emptyCacheFiles = [
      { name: 'commodities.json', data: { commodities: [], timestamp: new Date().toISOString() } },
      {
        name: 'database-stats.json',
        data: {
          systems: 0,
          pointsOfInterest: 0,
          stations: { stations: 0, carriers: 0, updatedInLast24Hours: 0 },
          trade: { markets: 0, orders: 0, updatedInLast24Hours: 0, uniqueCommodities: 0 },
          updatedInLast24Hours: 0,
          timestamp: new Date().toISOString()
        }
      },
      { name: 'commodity-ticker.json', data: { hotTrades: [], highValue: [], mostActive: [], timestamp: new Date().toISOString() } },
      { name: 'galnet-news.json', data: [] }
    ]

    for (const file of emptyCacheFiles) {
      const filePath = path.join(EDDATA_CACHE_DIR, file.name)
      if (!fs.existsSync(filePath)) {
        writeJsonAtomic(filePath, file.data)
        console.log(`Created empty cache file: ${file.name}`)
      }
    }

    try {
      await runCollectorTask('stats:galnet')
    } catch (error) {
      console.error('Failed to fetch GalNet news:', error.message)
    }
  }

  console.timeEnd('Startup maintenance')
}
