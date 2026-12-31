const path = require('path')
const fs = require('fs')
const os = require('os')
const byteSize = require('byte-size')
const SqliteDatabase = require('better-sqlite3')
const getFolderSize = require('get-folder-size').default || require('get-folder-size')
const writeJsonAtomic = require('../lib/utils/write-json-atomic')

const {
  writeBackupLog,
  backupDatabase,
  verifyBackup
} = require('../lib/backup')

const {
  EDDATA_DATA_DIR,
  EDDATA_BACKUP_DIR,
  EDDATA_BACKUP_LOG,
  EDDATA_LOCATIONS_DB,
  EDDATA_TRADE_DB,
  EDDATA_STATIONS_DB,
  EDDATA_SYSTEMS_DB
} = require('../lib/consts')

const TEN_KB_IN_BYTES = 10000
const TEN_MB_IN_BYTES = 10000000

function openSourceDb (dbPath) {
  const db = new SqliteDatabase(dbPath, { readonly: true })
  db.pragma('busy_timeout = 10000')
  db.pragma('cache_size = -65536') // 64MB cap per sequential backup
  db.pragma('temp_store = FILE')
  return db
}

;(async () => {
  console.log(`Writing backup log to ${EDDATA_BACKUP_LOG}`)
  if (!fs.existsSync(EDDATA_BACKUP_DIR)) { fs.mkdirSync(EDDATA_BACKUP_DIR, { recursive: true }) }

  const started = new Date().toISOString()
  const verifyResults = []

  writeBackupLog(`Starting backup at ${started}`, true)

  const targets = [
    { source: EDDATA_LOCATIONS_DB, target: path.join(EDDATA_BACKUP_DIR, 'locations.db'), tables: ['locations', 'rings', 'ring_hotspots'], minBytes: TEN_KB_IN_BYTES },
    { source: EDDATA_TRADE_DB, target: path.join(EDDATA_BACKUP_DIR, 'trade.db'), tables: ['commodities'], minBytes: TEN_MB_IN_BYTES },
    { source: EDDATA_STATIONS_DB, target: path.join(EDDATA_BACKUP_DIR, 'stations.db'), tables: ['stations', 'shipyard', 'outfitting'], minBytes: TEN_MB_IN_BYTES },
    { source: EDDATA_SYSTEMS_DB, target: path.join(EDDATA_BACKUP_DIR, 'systems.db'), tables: ['systems'], minBytes: TEN_MB_IN_BYTES }
  ]

  const dataDirSizeInBytes = (os.platform() !== 'win32' && fs.existsSync(EDDATA_DATA_DIR))
    ? await getFolderSize.loose(EDDATA_DATA_DIR)
    : 0
  const fsStats = await fs.promises.statfs(EDDATA_BACKUP_DIR)
  const freeDiskSpaceInBytes = Number(fsStats.bavail) * Number(fsStats.bsize)

  writeBackupLog('Checking disk space')
  if (os.platform() !== 'win32') {
    writeBackupLog(`Total data size: ${byteSize(dataDirSizeInBytes)} (${dataDirSizeInBytes} bytes)`)
  }
  writeBackupLog(`Free disk space on backup volume: ${byteSize(freeDiskSpaceInBytes)} (${freeDiskSpaceInBytes} bytes)`)

  if (dataDirSizeInBytes > freeDiskSpaceInBytes) { throw Error('Insufficient free disk space to perform backup') }

  console.time('Backup complete')
  writeBackupLog(`Creating backups in ${EDDATA_BACKUP_DIR}`)

  for (const { source, target, tables, minBytes } of targets) {
    if (!fs.existsSync(source)) {
      writeBackupLog(`Skipping missing database: ${source}`)
      continue
    }
    writeBackupLog(`Backing up ${path.basename(target)}`)
    const db = openSourceDb(source)
    try {
      backupDatabase(db, target)
    } finally {
      db.close()
    }
    verifyResults.push(verifyBackup(target, tables, minBytes))
  }

  console.timeEnd('Backup complete')
  writeBackupLog(`Completed backup at ${new Date().toISOString()}`)

  const backupReport = {
    started,
    completed: new Date().toISOString(),
    dataDir: EDDATA_DATA_DIR,
    backupDir: EDDATA_BACKUP_DIR,
    pathToSystemsDbBackup: path.join(EDDATA_BACKUP_DIR, 'systems.db'),
    pathToLocationsDbBackup: path.join(EDDATA_BACKUP_DIR, 'locations.db'),
    pathToTradeDbBackup: path.join(EDDATA_BACKUP_DIR, 'trade.db'),
    pathToStationsDbBackup: path.join(EDDATA_BACKUP_DIR, 'stations.db'),
    dataDirSizeInBytes,
    freeDiskSpaceInBytes,
    databases: verifyResults,
    timestamp: new Date().toISOString()
  }
  writeJsonAtomic(path.join(EDDATA_DATA_DIR, 'backup.json'), backupReport)
  writeJsonAtomic(path.join(EDDATA_BACKUP_DIR, 'backup.json'), backupReport)

  process.exit(0)
})()
