const { systemsDb, stationsDb } = require('../../db')
const { insertOrReplaceInto, update } = require('../../sql-helper')
const { getSystemSector } = require('../../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT * FROM systems WHERE systemAddress = @systemAddress
`)

const selectStationByMarketId = stationsDb.prepare(`
  SELECT * FROM stations WHERE marketId = @marketId
`)

module.exports = (payload) => {
  const { message } = payload
  if (!message) return

  const systemAddress = message.SystemAddress
  const systemName = message.StarSystem
  const starPos = message.StarPos

  const hasValidPos = Array.isArray(starPos) &&
    starPos.length >= 3 &&
    Number.isFinite(starPos[0]) &&
    Number.isFinite(starPos[1]) &&
    Number.isFinite(starPos[2]) &&
    !(starPos[0] === 0 && starPos[1] === 0 && starPos[2] === 0 && systemName !== 'Sol')

  const parsedDate = message.timestamp ? new Date(message.timestamp) : new Date()
  const updatedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()

  // Ensure destination system exists in systems.db
  if (systemAddress && systemName && hasValidPos && !selectSystemByAddress.get({ systemAddress })) {
    insertOrReplaceInto(systemsDb, 'systems', {
      systemAddress,
      systemName,
      systemX: starPos[0],
      systemY: starPos[1],
      systemZ: starPos[2],
      systemSector: getSystemSector(starPos[0], starPos[1], starPos[2]),
      updatedAt
    })
  }

  // Update Fleet Carrier location in stations.db if MarketID is present
  const marketId = message.MarketID
  if (!marketId || !systemAddress || !systemName || !hasValidPos) return

  const carrierUpdate = {
    marketId,
    stationType: 'FleetCarrier',
    systemAddress,
    systemName,
    systemX: starPos[0],
    systemY: starPos[1],
    systemZ: starPos[2],
    bodyId: message.BodyID ?? null,
    bodyName: message.Body ?? null,
    updatedAt
  }

  if (typeof message.StationName === 'string' && message.StationName.length > 0) {
    carrierUpdate.stationName = message.StationName
  }

  if (selectStationByMarketId.get({ marketId })) {
    update(stationsDb, 'stations', carrierUpdate, 'marketId = @marketId')
  } else if (carrierUpdate.stationName) {
    carrierUpdate.maxLandingPadSize = 3
    insertOrReplaceInto(stationsDb, 'stations', carrierUpdate)
  }
}
