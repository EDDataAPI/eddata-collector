const { spawn } = require('node:child_process')
const path = require('node:path')

const COLLECTOR_ROOT = path.join(__dirname, '..')

function runNodeScript (relativeScriptPath, args = []) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(COLLECTOR_ROOT, relativeScriptPath)
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: 'inherit',
      shell: false
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`node ${relativeScriptPath} ${args.join(' ')} exited with code ${code}`.trim()))
      }
    })
  })
}

async function runCollectorTask (taskName) {
  switch (taskName) {
    case 'stats':
      await runNodeScript('scripts/stats/database-stats.js')
      await runNodeScript('scripts/stats/commodity-stats.js')
      await runNodeScript('scripts/stats/galnet-news.js')
      return
    case 'stats:database':
      return runNodeScript('scripts/stats/database-stats.js')
    case 'stats:commodity':
      return runNodeScript('scripts/stats/commodity-stats.js')
    case 'stats:galnet':
      return runNodeScript('scripts/stats/galnet-news.js')
    case 'maintenance:daily':
      return runNodeScript('scripts/maintenance.js', ['--mode=daily'])
    case 'maintenance:weekly':
      return runNodeScript('scripts/maintenance.js', ['--mode=weekly'])
    case 'backup':
      return runNodeScript('scripts/backup.js')
    case 'backup:compress':
      return runNodeScript('scripts/backup-compress.js')
    case 'backup:upload':
      return runNodeScript('scripts/backup-upload.js')
    default:
      throw new Error(`Unknown collector task: ${taskName}`)
  }
}

module.exports = {
  runNodeScript,
  runCollectorTask
}
