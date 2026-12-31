const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function writeJsonAtomic (filePath, data) {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const suffix = crypto.randomBytes(4).toString('hex')
  const tmpPath = `${filePath}.${process.pid}.${suffix}.tmp`
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2))
    fs.renameSync(tmpPath, filePath)
  } catch (error) {
    try { fs.rmSync(tmpPath, { force: true }) } catch {}
    throw error
  }
}

module.exports = writeJsonAtomic
