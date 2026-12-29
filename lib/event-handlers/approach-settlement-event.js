const crypto = require('crypto')
const { insertOrReplaceInto, update } = require('../sql-helper')
const { systemsDb, locationsDb, stationsDb } = require('../db')
const { getSystemSector } = require('../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT * FROM systems WHERE systemAddress = @systemAddress
`)

const selectStationByMarketId = stationsDb.prepare(`
  SELECT * FROM stations WHERE marketId = @marketId
`)

module.exports = (payload) => {
  const approachSettlementEvent = payload?.message
  if (!approachSettlementEvent) return

  const starPos = approachSettlementEvent.StarPos
  if (!Array.isArray(starPos) || starPos.length < 3) return

  const stationName = approachSettlementEvent.Name
  const systemAddress = approachSettlementEvent.SystemAddress
  const systemName = approachSettlementEvent.StarSystem

  if (!systemAddress || !systemName || !stationName) return

  // Ignore systems submitted without valid positions.
  // This should never happen.
  if ((starPos[0] ?? 0) === 0 &&
      (starPos[1] ?? 0) === 0 &&
      (starPos[2] ?? 0) === 0 &&
      (systemName !== 'Sol')) { return }

  const systemX = starPos[0]
  const systemY = starPos[1]
  const systemZ = starPos[2]

  // Add system if it doesn't exist (it should, but in case it's missing for any reason!)
  if (!selectSystemByAddress.get({ systemAddress })) {
    insertOrReplaceInto(systemsDb, 'systems', {
      systemAddress,
      systemName,
      systemX,
      systemY,
      systemZ,
      systemSector: getSystemSector(systemX, systemY, systemZ),
      updatedAt: new Date().toISOString()
    })
  }

  const newItem = {
    systemAddress,
    systemName,
    systemX,
    systemY,
    systemZ,
    bodyId: approachSettlementEvent.BodyID ?? null,
    bodyName: approachSettlementEvent.BodyName ?? null,
    latitude: approachSettlementEvent.Latitude ?? null,
    longitude: approachSettlementEvent.Longitude ?? null,
    updatedAt: new Date().toISOString()
  }

  if (approachSettlementEvent?.MarketID) {
    // If has Market ID log to list of stations
    newItem.marketId = approachSettlementEvent.MarketID
    newItem.stationName = stationName

    if (selectStationByMarketId.get({ marketId: approachSettlementEvent.MarketID })) {
      // If station exists, update only location/body fields without wiping services or station metadata
      update(stationsDb, 'stations', newItem, 'marketId = @marketId')
    } else {
      // If station does not exist, insert it
      insertOrReplaceInto(stationsDb, 'stations', newItem)
    }
  } else {
    // If does not have Market ID (e.g. is a tourist location, Guardian site,
    // etc) then log to list of interesting locations. We generate a hash from
    // a compound key so we have some sort of unique identifer for them.
    newItem.locationName = stationName

    // These started appearing since the Trailblazer update, but are not interesting POI
    if (newItem.locationName.startsWith('Planetary Construction Site :')) return

    newItem.locationId = crypto.createHash('shake256', { outputLength: 8 })
      .update(`${newItem.systemAddress}/${newItem.locationName}/${newItem.bodyId}/${newItem.latitude}/${newItem.longitude}`)
      .digest('hex')

    insertOrReplaceInto(locationsDb, 'locations', newItem)
  }
}
