const { uploadDownloadsToR2 } = require('../lib/r2-upload')

;(async () => {
  try {
    const result = await uploadDownloadsToR2()
    if (result.skipped) {
      process.exit(0)
    }
    process.exit(0)
  } catch (error) {
    console.error('[R2] Upload failed:', error)
    process.exit(1)
  }
})()
