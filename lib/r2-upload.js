const fs = require('node:fs')
const path = require('node:path')
const byteSize = require('byte-size')
const { S3Client } = require('@aws-sdk/client-s3')
const { Upload } = require('@aws-sdk/lib-storage')

const {
  EDDATA_DOWNLOADS_DIR,
  EDDATA_BACKUP_DIR,
  R2_ENDPOINT,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_DOWNLOADS_BUCKET,
  R2_BACKUPS_BUCKET
} = require('./consts')

const DOWNLOAD_ARCHIVE_FILES = [
  'locations.db.gz',
  'trade.db.gz',
  'stations.db.gz',
  'systems.db.gz'
]

function isR2Configured () {
  return Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_DOWNLOADS_BUCKET)
}

function createR2Client () {
  return new S3Client({
    region: 'auto',
    endpoint: R2_ENDPOINT,
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY
    },
    forcePathStyle: true
  })
}

async function uploadFileToR2 (client, { bucket, key, filePath, contentType, cacheControl }) {
  const stats = fs.statSync(filePath)
  const fileStream = fs.createReadStream(filePath)
  const startedAt = Date.now()

  const upload = new Upload({
    client,
    params: {
      Bucket: bucket,
      Key: key,
      Body: fileStream,
      ContentType: contentType,
      CacheControl: cacheControl
    },
    queueSize: 2,
    partSize: 16 * 1024 * 1024, // 16MB parts keep RAM low on 8GB VPS
    leavePartsOnError: false
  })

  await upload.done()
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`  [R2] Uploaded ${bucket}/${key} (${byteSize(stats.size)}) in ${elapsedSec}s`)
}

async function uploadDownloadsToR2 ({ downloadsDir = EDDATA_DOWNLOADS_DIR, backupDir = EDDATA_BACKUP_DIR } = {}) {
  if (!isR2Configured()) {
    console.log('[R2] Skipping upload: R2_ACCOUNT_ID/R2_ENDPOINT, R2_ACCESS_KEY_ID, or R2_SECRET_ACCESS_KEY not configured')
    return { uploaded: 0, skipped: true }
  }

  const client = createR2Client()
  let uploaded = 0

  try {
    console.log(`[R2] Uploading compressed dumps to bucket "${R2_DOWNLOADS_BUCKET}" (${R2_ENDPOINT}) …`)

    // Upload archive files first so downloads.json never references an incomplete archive
    for (const fileName of DOWNLOAD_ARCHIVE_FILES) {
      const filePath = path.join(downloadsDir, fileName)
      if (!fs.existsSync(filePath)) {
        console.warn(`  [R2] Skipping missing archive: ${filePath}`)
        continue
      }
      await uploadFileToR2(client, {
        bucket: R2_DOWNLOADS_BUCKET,
        key: fileName,
        filePath,
        contentType: 'application/gzip',
        cacheControl: 'public, max-age=3600'
      })
      uploaded++
    }

    // Upload downloads.json manifest last (atomic switch-over for download clients)
    const manifestPath = path.join(downloadsDir, 'downloads.json')
    if (fs.existsSync(manifestPath)) {
      await uploadFileToR2(client, {
        bucket: R2_DOWNLOADS_BUCKET,
        key: 'downloads.json',
        filePath: manifestPath,
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'public, max-age=300'
      })
      uploaded++
    }

    // Optional: also mirror compressed archives + backup.json to dedicated private backups bucket
    if (R2_BACKUPS_BUCKET && R2_BACKUPS_BUCKET !== R2_DOWNLOADS_BUCKET) {
      const datePrefix = new Date().toISOString().slice(0, 10)
      console.log(`[R2] Mirroring snapshot "${datePrefix}" to backups bucket "${R2_BACKUPS_BUCKET}" …`)

      for (const fileName of DOWNLOAD_ARCHIVE_FILES) {
        const filePath = path.join(downloadsDir, fileName)
        if (!fs.existsSync(filePath)) continue
        await uploadFileToR2(client, {
          bucket: R2_BACKUPS_BUCKET,
          key: `${datePrefix}/${fileName}`,
          filePath,
          contentType: 'application/gzip',
          cacheControl: 'private, no-store'
        })
        uploaded++
      }

      const backupJsonPath = path.join(backupDir, 'backup.json')
      if (fs.existsSync(backupJsonPath)) {
        await uploadFileToR2(client, {
          bucket: R2_BACKUPS_BUCKET,
          key: `${datePrefix}/backup.json`,
          filePath: backupJsonPath,
          contentType: 'application/json; charset=utf-8',
          cacheControl: 'private, no-store'
        })
        uploaded++
      }
    }

    console.log(`[R2] Upload complete (${uploaded} file(s))`)
    return { uploaded, skipped: false }
  } finally {
    client.destroy()
  }
}

module.exports = {
  isR2Configured,
  uploadDownloadsToR2
}
