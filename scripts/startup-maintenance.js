// Initialize databases to ensure tables and migrations are run before stats generation
const { systemsDb, locationsDb, stationsDb, tradeDb } = require('../lib/db') // eslint-disable-line no-unused-vars
// const { getISOTimestamp } = require('../lib/utils/dates')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const { EDDATA_STATIONS_DB, EDDATA_SYSTEMS_DB, EDDATA_TRADE_DB, EDDATA_CACHE_DIR, SKIP_STARTUP_MAINTENANCE, SKIP_INTEGRITY_CHECKS } = require('../lib/consts')

function runNpmScriptAsync (scriptName) {
  return new Promise((resolve, reject) => {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const child = spawn(npmCmd, ['run', scriptName], {
      stdio: 'inherit',
      shell: false
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`npm run ${scriptName} exited with code ${code}`))
    })
  })
}

// The purpose of this is to be a place for any logic that needs to run at
// startup, before the service goes back online. It is not a script in the
// typical sense, in that it can / should only be invoked from the main
// thread, when the database is not otherwise being written to.
//
// The use case is primarily to support releases that involve changes to data
// in any of the databases (e.g. after refactoring, bug fixes, etc).
//
// The intention is that it should be safe to run any of these tasks multiple
// times, and that once they have been run at least once in production, any
// actions configured to run here will be removed from subsequent releases.

module.exports = async () => {
  console.time('Startup maintenance')

  // Performance optimization: Allow skipping all startup maintenance
  if (SKIP_STARTUP_MAINTENANCE) {
    console.log('⚡ Skipping startup maintenance (SKIP_STARTUP_MAINTENANCE=true)')
    console.log('   Stats will be regenerated via cron schedule')
    console.timeEnd('Startup maintenance')
    return
  }

  console.log('Performing maintenance tasks...')

  // Check database integrity before proceeding
  // Performance: Can be skipped on production for faster startup (only needed after crashes)
  if (SKIP_INTEGRITY_CHECKS) {
    console.log('⚡ Skipping database integrity checks (SKIP_INTEGRITY_CHECKS=true)')
    console.log('   Integrity checks only needed after crashes or corruption')
  } else {
    console.log('Checking database integrity...')
    const databases = [
      { name: 'systems.db', db: systemsDb, path: EDDATA_SYSTEMS_DB },
      { name: 'stations.db', db: stationsDb, path: EDDATA_STATIONS_DB },
      { name: 'trade.db', db: tradeDb, path: EDDATA_TRADE_DB }
    ]

    for (const { name, db, path: dbPath } of databases) {
      if (fs.existsSync(dbPath)) {
        try {
          // Show progress for large databases
          if (name === 'trade.db') {
            console.log(`Checking ${name} integrity (may take 5-10 minutes for large DB)...`)
          }

          const startTime = Date.now()
          const result = db.prepare('PRAGMA integrity_check').get()
          const duration = Math.round((Date.now() - startTime) / 1000)

          if (result.integrity_check !== 'ok') {
            console.error(`❌ Database ${name} is CORRUPTED: ${result.integrity_check}`)
            console.error('   Consider restoring from backup or rebuilding database')
          } else {
            console.log(`✓ Database ${name} integrity OK (${duration}s)`)
          }
        } catch (error) {
          console.error(`❌ Failed to check ${name} integrity:`, error.message)
        }
      }
    }
  }

  // Generate database statistics and cache on startup only if needed
  const hasDatabases = fs.existsSync(EDDATA_STATIONS_DB) ||
                       fs.existsSync(EDDATA_SYSTEMS_DB) ||
                       fs.existsSync(EDDATA_TRADE_DB)

  if (hasDatabases) {
    // Check if we need to regenerate stats or if existing cache is still fresh
    const { areSnapshotsFresh } = require('./stats/snapshot-databases')
    const cacheStatsPath = path.join(EDDATA_CACHE_DIR, 'database-stats.json')
    const cacheExists = fs.existsSync(cacheStatsPath)
    const snapshotsFresh = areSnapshotsFresh()

    if (!cacheExists || !snapshotsFresh) {
      console.log('Generating database statistics and cache...')
      console.log(`  Cache exists: ${cacheExists}, Snapshots fresh: ${snapshotsFresh}`)
      try {
        await runNpmScriptAsync('stats')
        console.log('Database statistics and cache generated successfully')
      } catch (error) {
        console.error('Failed to generate database statistics:', error.message)
      }
    } else {
      console.log('✓ Skipping stats generation - cache and snapshots are still fresh')
      console.log('  Stats will be regenerated automatically via cron schedule')
    }
  } else {
    console.log('No databases found, creating empty cache files...')

    // Ensure cache directory exists
    if (!fs.existsSync(EDDATA_CACHE_DIR)) {
      fs.mkdirSync(EDDATA_CACHE_DIR, { recursive: true })
    }

    // Create empty cache files matching the production schema to prevent API errors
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
        fs.writeFileSync(filePath, JSON.stringify(file.data, null, 2))
        console.log(`Created empty cache file: ${file.name}`)
      }
    }

    // Run galnet-news to fetch real data (doesn't require database)
    try {
      await runNpmScriptAsync('stats:galnet')
    } catch (error) {
      console.error('Failed to fetch GalNet news:', error.message)
    }
  }

  console.timeEnd('Startup maintenance')
}
