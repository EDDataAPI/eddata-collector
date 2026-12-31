const fs = require('fs')
const SqliteDatabase = require('better-sqlite3')
const { getISODate, getISOTimestamp } = require('../lib/utils/dates')
const {
  EDDATA_SYSTEMS_DB,
  EDDATA_LOCATIONS_DB,
  EDDATA_STATIONS_DB,
  EDDATA_TRADE_DB,
  TRADE_DATA_MAX_AGE_DAYS,
  RESCUE_SHIP_MAX_AGE_DAYS,
  FLEET_CARRIER_MAX_AGE_DAYS,
  OUTFITTING_SHIPYARD_MAX_AGE_DAYS,
  MAINTENANCE_BATCH_SIZE,
  INCREMENTAL_VACUUM_PAGES
} = require('../lib/consts')

const args = new Set(process.argv.slice(2))
const mode = args.has('--mode=weekly') ? 'weekly' : 'daily'
const enableIncrementalVacuum = args.has('--enable-incremental-vacuum')

// Open a single SQLite DB with a lean cache budget (no redundant DDL/migrations or 480MB multi-DB cache)
function openMaintenanceDb (dbPath) {
  if (!fs.existsSync(dbPath)) return null
  const db = new SqliteDatabase(dbPath)
  db.pragma('busy_timeout = 10000')
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('cache_size = -65536') // 64MB cap per sequential DB pass
  db.pragma('temp_store = FILE')
  return db
}

function fileSizeMB (filePath) {
  try {
    return (fs.statSync(filePath).size / (1024 * 1024)).toFixed(2)
  } catch {
    return '0.00'
  }
}

function yieldEventLoop () {
  return new Promise(resolve => setImmediate(resolve))
}

async function batchedDelete (db, label, sql, params = {}) {
  const stmt = db.prepare(sql)
  let totalDeleted = 0
  let batchNum = 0

  while (true) {
    const info = stmt.run({ ...params, batchSize: MAINTENANCE_BATCH_SIZE })
    const deleted = info.changes || 0
    totalDeleted += deleted
    batchNum++

    if (deleted < MAINTENANCE_BATCH_SIZE) break

    // Periodically checkpoint WAL passively so the WAL file stays small during large purges
    if (batchNum % 5 === 0) {
      db.pragma('wal_checkpoint(PASSIVE)')
    }
    await yieldEventLoop()
  }

  if (totalDeleted > 0) {
    console.log(`  [${label}] Deleted ${totalDeleted.toLocaleString()} row(s) in ${batchNum} batch(es)`)
  } else {
    console.log(`  [${label}] Nothing to delete`)
  }

  return totalDeleted
}

function ensureIncrementalAutoVacuum (db, name) {
  const currentMode = db.pragma('auto_vacuum', { simple: true })
  if (currentMode === 2) {
    console.log(`  [${name}] auto_vacuum=INCREMENTAL already active`)
    return
  }

  console.log(`  [${name}] Switching auto_vacuum from ${currentMode} -> 2 (INCREMENTAL) via one-time safe VACUUM...`)
  const start = Date.now()
  db.pragma('temp_store = FILE')
  db.pragma('cache_size = -131072') // 128MB cap during one-time conversion
  db.pragma('auto_vacuum = INCREMENTAL')
  db.exec('VACUUM')
  console.log(`  [${name}] Converted to INCREMENTAL in ${Math.round((Date.now() - start) / 1000)}s`)
}

function finalizeDb (db, name, dbPath, { runAnalyze = false, runIncrementalVacuum = false } = {}) {
  const beforeMB = fileSizeMB(dbPath)
  const walBeforeMB = fileSizeMB(`${dbPath}-wal`)

  if (runIncrementalVacuum) {
    const avMode = db.pragma('auto_vacuum', { simple: true })
    if (avMode === 2) {
      const freelistBefore = db.pragma('freelist_count', { simple: true })
      if (freelistBefore > 0) {
        db.pragma(`incremental_vacuum(${INCREMENTAL_VACUUM_PAGES})`)
        const freelistAfter = db.pragma('freelist_count', { simple: true })
        console.log(`  [${name}] incremental_vacuum reclaimed ${(freelistBefore - freelistAfter).toLocaleString()} page(s) (${freelistAfter.toLocaleString()} remaining)`)
      }
    } else {
      console.log(`  [${name}] auto_vacuum=${avMode} (run with --enable-incremental-vacuum once during a maintenance window to enable automatic space reclamation)`)
    }
  }

  db.pragma('wal_checkpoint(TRUNCATE)')
  db.pragma('optimize')

  if (runAnalyze) {
    db.pragma('analysis_limit = 1000')
    db.exec('ANALYZE')
  }

  const afterMB = fileSizeMB(dbPath)
  const walAfterMB = fileSizeMB(`${dbPath}-wal`)
  console.log(`  [${name}] Size: ${beforeMB} MB -> ${afterMB} MB | WAL: ${walBeforeMB} MB -> ${walAfterMB} MB`)
}

async function runMaintenance () {
  const startedAt = Date.now()
  const runAnalyze = mode === 'weekly'

  console.log('========================================')
  console.log(`EDData Database Maintenance (mode=${mode}${enableIncrementalVacuum ? ', enable-incremental-vacuum' : ''})`)
  console.log(`Retention: trade=${TRADE_DATA_MAX_AGE_DAYS}d, outfitting/shipyard=${OUTFITTING_SHIPYARD_MAX_AGE_DAYS}d, rescue=${RESCUE_SHIP_MAX_AGE_DAYS}d, carriers=${FLEET_CARRIER_MAX_AGE_DAYS}d`)
  console.log('========================================')

  // 1. trade.db — batched purge by updatedAtDay (uses commodities_updated_recent index)
  console.log('\n[1/4] Maintaining trade.db...')
  const tradeDb = openMaintenanceDb(EDDATA_TRADE_DB)
  if (tradeDb) {
    try {
      const tradeCutoffDay = getISODate(-TRADE_DATA_MAX_AGE_DAYS)
      await batchedDelete(
        tradeDb,
        'trade.commodities',
        'DELETE FROM commodities WHERE rowid IN (SELECT rowid FROM commodities WHERE updatedAtDay < @cutoffDay LIMIT @batchSize)',
        { cutoffDay: tradeCutoffDay }
      )
      if (enableIncrementalVacuum) ensureIncrementalAutoVacuum(tradeDb, 'trade.db')
      finalizeDb(tradeDb, 'trade.db', EDDATA_TRADE_DB, { runAnalyze, runIncrementalVacuum: true })
    } finally {
      tradeDb.close()
    }
  }

  // 2. stations.db — purge stale carriers/rescue ships/POIs + orphaned/stale shipyard & outfitting rows
  console.log('\n[2/4] Maintaining stations.db...')
  const stationsDb = openMaintenanceDb(EDDATA_STATIONS_DB)
  if (stationsDb) {
    try {
      const rescueCutoff = getISOTimestamp(-RESCUE_SHIP_MAX_AGE_DAYS)
      const carrierCutoff = getISOTimestamp(-FLEET_CARRIER_MAX_AGE_DAYS)
      const equipCutoff = getISOTimestamp(-OUTFITTING_SHIPYARD_MAX_AGE_DAYS)

      await batchedDelete(
        stationsDb,
        'stations.rescue_ships',
        "DELETE FROM stations WHERE rowid IN (SELECT rowid FROM stations WHERE stationType = 'MegaShip' AND stationName LIKE 'Rescue Ship - %' AND updatedAt <= @cutoff LIMIT @batchSize)",
        { cutoff: rescueCutoff }
      )
      await batchedDelete(
        stationsDb,
        'stations.fleet_carriers',
        "DELETE FROM stations WHERE rowid IN (SELECT rowid FROM stations WHERE stationType = 'FleetCarrier' AND updatedAt <= @cutoff LIMIT @batchSize)",
        { cutoff: carrierCutoff }
      )
      await batchedDelete(
        stationsDb,
        'stations.invalid_poi',
        "DELETE FROM stations WHERE rowid IN (SELECT rowid FROM stations WHERE stationType IN ('GameplayPOI', 'DockablePlanetStation') LIMIT @batchSize)"
      )
      await batchedDelete(
        stationsDb,
        'stations.shipyard_stale_or_orphan',
        'DELETE FROM shipyard WHERE rowid IN (SELECT s.rowid FROM shipyard s LEFT JOIN stations st ON s.marketId = st.marketId WHERE st.marketId IS NULL OR s.updatedAt <= @cutoff LIMIT @batchSize)',
        { cutoff: equipCutoff }
      )
      await batchedDelete(
        stationsDb,
        'stations.outfitting_stale_or_orphan',
        'DELETE FROM outfitting WHERE rowid IN (SELECT o.rowid FROM outfitting o LEFT JOIN stations st ON o.marketId = st.marketId WHERE st.marketId IS NULL OR o.updatedAt <= @cutoff LIMIT @batchSize)',
        { cutoff: equipCutoff }
      )
      if (enableIncrementalVacuum) ensureIncrementalAutoVacuum(stationsDb, 'stations.db')
      finalizeDb(stationsDb, 'stations.db', EDDATA_STATIONS_DB, { runAnalyze, runIncrementalVacuum: true })
    } finally {
      stationsDb.close()
    }
  }

  // 3. locations.db — static galaxy/ring/hotspot data (checkpoint + optimize only, never purge)
  console.log('\n[3/4] Maintaining locations.db...')
  const locationsDb = openMaintenanceDb(EDDATA_LOCATIONS_DB)
  if (locationsDb) {
    try {
      finalizeDb(locationsDb, 'locations.db', EDDATA_LOCATIONS_DB, { runAnalyze, runIncrementalVacuum: false })
    } finally {
      locationsDb.close()
    }
  }

  // 4. systems.db — static galaxy/system data (checkpoint + optimize only, never purge)
  console.log('\n[4/4] Maintaining systems.db...')
  const systemsDb = openMaintenanceDb(EDDATA_SYSTEMS_DB)
  if (systemsDb) {
    try {
      finalizeDb(systemsDb, 'systems.db', EDDATA_SYSTEMS_DB, { runAnalyze, runIncrementalVacuum: false })
    } finally {
      systemsDb.close()
    }
  }

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`\nMaintenance (${mode}) completed in ${durationSec}s`)
  process.exit(0)
}

runMaintenance().catch(error => {
  console.error('Database maintenance failed:', error)
  process.exit(1)
})
