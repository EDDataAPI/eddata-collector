const path = require('path')
const fs = require('fs')
const SqlLiteDatabase = require('better-sqlite3')
const { EDDATA_SYSTEMS_DB } = require('../consts')

let database = null

function getDatabase (options = {}) {
  if (!database) {
    const dbDir = path.dirname(EDDATA_SYSTEMS_DB)
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true })
    }
    database = new SqlLiteDatabase(EDDATA_SYSTEMS_DB, options)
  }
  return database
}

function getDatabaseName () {
  return path.basename(EDDATA_SYSTEMS_DB)
}

function ensureTables () {
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS systems (
      systemAddress INT PRIMARY KEY,
      systemName TEXT COLLATE NOCASE,
      systemX REAL,
      systemY REAL,
      systemZ REAL,
      systemSector STRING,
      powerplayState TEXT,
      controllingPower TEXT,
      powers TEXT,
      powerplayUpdatedAt TEXT,
      updatedAt TEXT
    )
  `)
}

function ensureIndexes () {
  getDatabase().exec('CREATE INDEX IF NOT EXISTS systems_systemName_collate ON systems (systemName COLLATE NOCASE)')
  getDatabase().exec('CREATE INDEX IF NOT EXISTS systems_systemSector ON systems (systemSector)')
}

function migrateSchema () {
  const db = getDatabase()
  const existingColumns = new Set(db.prepare('PRAGMA table_info(systems)').all().map(col => col.name))
  const expectedColumns = [
    { name: 'powerplayState', type: 'TEXT' },
    { name: 'controllingPower', type: 'TEXT' },
    { name: 'powers', type: 'TEXT' },
    { name: 'powerplayUpdatedAt', type: 'TEXT' }
  ]

  const missing = expectedColumns.filter(col => !existingColumns.has(col.name))
  if (missing.length > 0) {
    console.log(`[systems.db] Adding ${missing.length} Powerplay column(s)...`)
    for (const col of missing) {
      db.exec(`ALTER TABLE systems ADD COLUMN ${col.name} ${col.type}`)
    }
  }
}

module.exports = {
  getDatabase,
  getDatabaseName,
  ensureTables,
  ensureIndexes,
  migrateSchema
}
