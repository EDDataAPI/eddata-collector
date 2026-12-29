const SystemsDatabase = require('./systems-db')
const LocationsDatabase = require('./locations-db')
const StationsDatabase = require('./stations-db')
const TradeDatabase = require('./trade-db')

// A generous timeout of 5 seconds helps avoid any errors in the rare case there
// is a write lock held by another process - e.g. a maintenance/stats script
const WRITE_BUSY_TIMEOUT_IN_MS = 5000

// Per-database cache and mmap budgets tuned for an 8GB total RAM server
// (Total SQLite cache ~480MB so OS page cache handles hot pages without OOM risk)
const DB_TUNING = {
  'trade.db': { cacheSizeKb: -262144, mmapSizeBytes: 536870912 }, // 256MB cache, 512MB mmap
  'systems.db': { cacheSizeKb: -131072, mmapSizeBytes: 536870912 }, // 128MB cache, 512MB mmap
  'stations.db': { cacheSizeKb: -65536, mmapSizeBytes: 268435456 }, // 64MB cache, 256MB mmap
  'locations.db': { cacheSizeKb: -32768, mmapSizeBytes: 134217728 } // 32MB cache, 128MB mmap
}

const [
  systemsDb,
  locationsDb,
  stationsDb,
  tradeDb
] = [
  SystemsDatabase,
  LocationsDatabase,
  StationsDatabase,
  TradeDatabase
].map(database => {
  const databaseName = database.getDatabaseName()
  const tuning = DB_TUNING[databaseName] || { cacheSizeKb: -65536, mmapSizeBytes: 268435456 }

  console.log(`[${databaseName}] Initializing database`)
  const db = database.getDatabase({
    // verbose: console.log
  })

  console.log(`[${databaseName}] Setting pragma options on database`)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma(`busy_timeout = ${WRITE_BUSY_TIMEOUT_IN_MS}`)
  db.pragma(`cache_size = ${tuning.cacheSizeKb}`)
  db.pragma('temp_store = FILE')
  db.pragma(`mmap_size = ${tuning.mmapSizeBytes}`)

  console.log(`[${databaseName}] Ensuring tables exist and indexes present`)
  database.ensureTables()
  database.ensureIndexes()

  // Run migrations if available
  if (database.migrateSchema) {
    console.log(`[${databaseName}] Running schema migrations`)
    database.migrateSchema()
  }

  console.log(`[${databaseName}] Database initialized`)
  return db
})

const closeAllDatabaseConnections = () => {
  for (const db of [locationsDb, stationsDb, tradeDb, systemsDb]) {
    try {
      if (db && db.open) db.close()
    } catch (error) {
      console.error('Error closing database connection:', error.message)
    }
  }
}

module.exports = {
  systemsDb,
  locationsDb,
  stationsDb,
  tradeDb,
  closeAllDatabaseConnections
}
