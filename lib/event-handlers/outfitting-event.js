const { stationsDb } = require('../db')

const deleteStationModulesStmt = stationsDb.prepare('DELETE FROM outfitting WHERE marketId = ?')
const insertModuleStmt = stationsDb.prepare(`
  INSERT OR REPLACE INTO outfitting (marketId, moduleName, updatedAt)
  VALUES (@marketId, @moduleName, @updatedAt)
`)
const markStationHasOutfittingStmt = stationsDb.prepare(
  'UPDATE stations SET outfitting = 1 WHERE marketId = ?'
)

const replaceOutfittingTx = stationsDb.transaction((marketId, modules, updatedAt) => {
  deleteStationModulesStmt.run(marketId)
  for (const moduleName of modules) {
    insertModuleStmt.run({ marketId, moduleName, updatedAt })
  }
  markStationHasOutfittingStmt.run(marketId)
})

module.exports = (payload) => {
  const msg = payload?.message
  if (!msg || !Number.isFinite(msg.marketId) || !Array.isArray(msg.modules)) return

  const modules = []
  for (const raw of msg.modules) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.trim().toLowerCase()
    if (cleaned) modules.push(cleaned)
  }

  const updatedAt = typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString()
  replaceOutfittingTx(msg.marketId, modules, updatedAt)
}
