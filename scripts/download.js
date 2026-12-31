const fs = require('fs')
const { mkdir, rm } = require('fs/promises')
const { Readable } = require('stream')
const { finished } = require('stream/promises')
const zlib = require('zlib')
const stream = require('stream')
const { promisify } = require('util')
const pipeline = promisify(stream.pipeline)

const path = require('path')
const byteSize = require('byte-size')
const getFileHash = require('../lib/utils/get-file-hash')

const { EDDATA_DATA_DIR, EDDATA_DOWNLOADS_BASE_URL } = require('../lib/consts')
const TMP_DOWNLOAD_DIR = path.join(EDDATA_DATA_DIR, 'tmp')
const BACKUP_DOWNLOAD_MANIFEST = `${EDDATA_DOWNLOADS_BASE_URL.replace(/\/+$/, '')}/downloads.json`

function resolveSafePath (baseDir, unsafeName) {
  const safeName = path.basename(String(unsafeName || ''))
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error(`Invalid file name in manifest: ${unsafeName}`)
  }
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(resolvedBase, safeName)
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal detected for file: ${unsafeName}`)
  }
  return resolvedTarget
}

async function download (url, pathToDestination) {
  if (fs.existsSync(pathToDestination)) await rm(pathToDestination)
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status} ${res.statusText}`)
  }
  const fileStream = fs.createWriteStream(pathToDestination, { flags: 'wx' })
  await finished(Readable.fromWeb(res.body).pipe(fileStream))
}

function syncToDataDir (copyFrom, copyTo) {
  fs.rmSync(copyTo, { force: true })
  fs.rmSync(`${copyTo}-journal`, { force: true })
  fs.rmSync(`${copyTo}-shm`, { force: true })
  fs.rmSync(`${copyTo}-wal`, { force: true })
  fs.renameSync(copyFrom, copyTo)
}

;(async () => {
  if (!fs.existsSync(EDDATA_DATA_DIR)) await mkdir(EDDATA_DATA_DIR, { recursive: true })
  if (!fs.existsSync(TMP_DOWNLOAD_DIR)) await mkdir(TMP_DOWNLOAD_DIR, { recursive: true })

  const res = await fetch(BACKUP_DOWNLOAD_MANIFEST)
  if (!res.ok) {
    throw new Error(`Failed to fetch manifest ${BACKUP_DOWNLOAD_MANIFEST}: HTTP ${res.status} ${res.statusText}`)
  }
  const files = await res.json()

  const expectedOrigin = new URL(BACKUP_DOWNLOAD_MANIFEST).origin

  for (const f in files) {
    const file = files[f]
    const parsedUrl = new URL(file.url)
    if (parsedUrl.protocol !== 'https:' || parsedUrl.origin !== expectedOrigin) {
      throw new Error(`Refusing untrusted download URL in manifest: ${file.url}`)
    }
    const urlFileName = path.basename(parsedUrl.pathname)

    const pathToDownload = resolveSafePath(TMP_DOWNLOAD_DIR, urlFileName)
    const pathToUncompressedFile = resolveSafePath(TMP_DOWNLOAD_DIR, file.name)
    const pathToFinalTarget = resolveSafePath(EDDATA_DATA_DIR, file.name)

    console.log(`Downloading ${file.url} (${(byteSize(file.size))}) …`)
    console.time(`Downloaded ${urlFileName}`)
    await download(file.url, pathToDownload)
    console.timeEnd(`Downloaded ${urlFileName}`)

    const checksum = await getFileHash(pathToDownload)
    if (checksum === file.sha256) {
      console.log(`Checksum verified: ${file.sha256}`)
    } else {
      console.error(`ERROR: Checksum did not match expected value\nExpected: ${file.sha256}\nActual: ${checksum}`)
      continue
    }

    console.log(`Uncompressing ${path.basename(file.url)} …`)
    console.time(`Uncompressed ${path.basename(file.url)}`)
    await pipeline(
      fs.createReadStream(pathToDownload),
      zlib.createGunzip(),
      fs.createWriteStream(pathToUncompressedFile)
    )
    const stats = fs.statSync(pathToUncompressedFile, { bigint: false })
    console.log(`Uncompressed file size is ${(byteSize(Number(stats.size)))}`)
    console.timeEnd(`Uncompressed ${path.basename(file.url)}`)

    console.time(`Saved ${path.basename(pathToFinalTarget)} to ${EDDATA_DATA_DIR}`)
    syncToDataDir(pathToUncompressedFile, pathToFinalTarget)
    console.timeEnd(`Saved ${path.basename(pathToFinalTarget)} to ${EDDATA_DATA_DIR}`)
  }
})()
