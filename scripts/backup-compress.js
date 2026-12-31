const path = require('path')
const fs = require('fs')
const getFileHash = require('../lib/utils/get-file-hash')
const writeJsonAtomic = require('../lib/utils/write-json-atomic')
const byteSize = require('byte-size')
const zlib = require('zlib')
const stream = require('stream')
const { promisify } = require('util')
const pipeline = promisify(stream.pipeline)

const {
  EDDATA_DOWNLOADS_BASE_URL,
  EDDATA_BACKUP_DIR,
  EDDATA_DOWNLOADS_DIR
} = require('../lib/consts')
const { uploadDownloadsToR2 } = require('../lib/r2-upload')

const pathToBackupDownloadManifest = path.join(EDDATA_DOWNLOADS_DIR, 'downloads.json')

const databasesToBackup = [
  path.join(EDDATA_BACKUP_DIR, 'locations.db'),
  path.join(EDDATA_BACKUP_DIR, 'trade.db'),
  path.join(EDDATA_BACKUP_DIR, 'stations.db'),
  path.join(EDDATA_BACKUP_DIR, 'systems.db')
]

;(async () => {
  if (!fs.existsSync(EDDATA_DOWNLOADS_DIR)) {
    fs.mkdirSync(EDDATA_DOWNLOADS_DIR, { recursive: true })
  }

  console.log('Compressing backups …')
  console.time('Compressed backups')
  const backupDownloadManifest = {}

  for (const pathToDatabase of databasesToBackup) {
    if (!fs.existsSync(pathToDatabase)) {
      console.warn(`Skipping missing backup file: ${pathToDatabase}`)
      continue
    }

    console.log(`Compressing ${path.basename(pathToDatabase)} …`)
    console.time(`Compressed ${path.basename(pathToDatabase)}`)

    // Note: Does not overwrite existing compressed version until the new
    // version has been created so that the switch over is atomic
    const pathToOutput = path.join(EDDATA_DOWNLOADS_DIR, `${path.basename(pathToDatabase)}.gz`)
    const pathToTmpOutput = path.join(EDDATA_DOWNLOADS_DIR, `${path.basename(pathToDatabase)}.tmp.gz`)
    await pipeline(
      fs.createReadStream(pathToDatabase),
      zlib.createGzip({ level: 1 }), // Favour faster compression over smaller files, latter takes way too long for large files
      fs.createWriteStream(pathToTmpOutput)
    )
    fs.renameSync(pathToTmpOutput, pathToOutput)

    const oldStats = fs.statSync(pathToDatabase, { bigint: false })
    const newStats = fs.statSync(pathToOutput, { bigint: false })
    const oldSize = Number(oldStats.size)
    const newSize = Number(newStats.size)
    const created = newStats.ctime
    console.log(`Created ${path.basename(pathToOutput)} (${byteSize(newSize)}), saved ${byteSize(oldSize - newSize)}`)
    console.timeEnd(`Compressed ${path.basename(pathToDatabase)}`)
    try {
      backupDownloadManifest[path.basename(pathToDatabase)] = {
        name: path.basename(pathToDatabase),
        url: `${EDDATA_DOWNLOADS_BASE_URL}/${path.basename(pathToOutput)}`,
        size: newSize,
        created,
        sha256: await getFileHash(pathToOutput)
      }
    } catch (e) {
      console.error(e)
    }
  }

  // Update list of compressed backups available for download (atomic write)
  writeJsonAtomic(pathToBackupDownloadManifest, backupDownloadManifest)
  console.log(`Saved backup download manifest to ${pathToBackupDownloadManifest}`)

  console.timeEnd('Compressed backups')

  // Upload compressed dumps + manifest to Cloudflare R2 if configured
  try {
    await uploadDownloadsToR2()
  } catch (error) {
    console.error('[R2] Upload failed (local dumps preserved):', error.message)
    process.exit(1)
  }

  process.exit(0)
})()
