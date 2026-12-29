const { stationsDb } = require('../db')

const deleteStationShipsStmt = stationsDb.prepare('DELETE FROM shipyard WHERE marketId = ?')
const insertShipStmt = stationsDb.prepare(`
  INSERT OR REPLACE INTO shipyard (marketId, shipName, updatedAt)
  VALUES (@marketId, @shipName, @updatedAt)
`)
const markStationHasShipyardStmt = stationsDb.prepare(
  'UPDATE stations SET shipyard = 1 WHERE marketId = ?'
)

const replaceShipyardTx = stationsDb.transaction((marketId, ships, updatedAt) => {
  deleteStationShipsStmt.run(marketId)
  for (const shipName of ships) {
    insertShipStmt.run({ marketId, shipName, updatedAt })
  }
  markStationHasShipyardStmt.run(marketId)
})

module.exports = (payload) => {
  const msg = payload?.message
  if (!msg || !Number.isFinite(msg.marketId) || !Array.isArray(msg.ships)) return

  const ships = []
  for (const raw of msg.ships) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.trim().toLowerCase()
    if (cleaned) ships.push(cleaned)
  }

  const updatedAt = typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString()
  replaceShipyardTx(msg.marketId, ships, updatedAt)
}
