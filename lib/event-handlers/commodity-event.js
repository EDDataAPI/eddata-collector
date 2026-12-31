const { systemsDb, stationsDb, tradeDb } = require('../db')
const { insertOrReplaceInto, update } = require('../sql-helper')

const deleteMarketData = tradeDb.prepare(`
  DELETE FROM commodities WHERE marketId = @marketId
`)

const selectStationByMarketId = stationsDb.prepare(`
  SELECT * FROM stations WHERE marketId = @marketId
`)

const selectSystemsByName = systemsDb.prepare(`
  SELECT systemAddress, systemName, systemX, systemY, systemZ
  FROM systems
  WHERE systemName = @systemName COLLATE NOCASE
  LIMIT 2
`)

function resolveUnambiguousSystem (systemName) {
  if (typeof systemName !== 'string' || systemName.trim().length === 0) return null
  const matches = selectSystemsByName.all({ systemName: systemName.trim() })
  return matches.length === 1 ? matches[0] : null
}

function sanitizePrice (value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  if (value === 999999 || value < 0) return 0
  return Math.round(value)
}

function sanitizeCount (value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.round(value)
}

function sanitizeBracket (value) {
  return Number.isInteger(value) && value >= 0 ? value : 0
}

const upsertMarketCommodities = tradeDb.transaction((marketId, isFleetCarrier, commodities, updatedAt, updatedAtDay) => {
  if (isFleetCarrier) {
    // As Fleet Carriers move around and can change at any time,
    // delete old commodity data for them when new data comes in.
    deleteMarketData.run({ marketId })
  }

  for (const commodity of commodities) {
    if (!commodity?.name || typeof commodity.name !== 'string') continue

    const commodityName = commodity.name
      .toLowerCase()
      .replace(/^\$/, '')
      .replace(/_name;$/, '')
      .trim()

    // Reject path separators, traversal sequences, or invalid symbols from untrusted EDDN payloads
    if (!/^[a-z0-9_-]{1,80}$/.test(commodityName)) continue

    const newItem = {
      marketId,
      commodityName,
      buyPrice: sanitizePrice(commodity.buyPrice),
      demand: sanitizeCount(commodity.demand),
      demandBracket: sanitizeBracket(commodity.demandBracket),
      meanPrice: sanitizePrice(commodity.meanPrice),
      sellPrice: sanitizePrice(commodity.sellPrice),
      stock: sanitizeCount(commodity.stock),
      stockBracket: sanitizeBracket(commodity.stockBracket),
      updatedAt,
      updatedAtDay
    }
    insertOrReplaceInto(tradeDb, 'commodities', newItem)
  }
})

module.exports = (payload) => {
  const message = payload?.message
  const marketId = message?.marketId
  const stationName = message?.stationName
  const commodities = message?.commodities

  if (!marketId || typeof stationName !== 'string' || !Array.isArray(commodities)) return

  const isFleetCarrier = /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(stationName)
  const parsedDate = message.timestamp ? new Date(message.timestamp) : new Date()
  const updatedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
  const updatedAtDay = updatedAt.split('T')[0]

  // Resolve unambiguous system coordinates from systems.db using message.systemName
  const resolvedSystem = resolveUnambiguousSystem(message.systemName)
  const existingStation = selectStationByMarketId.get({ marketId })

  if (!existingStation) {
    addStationToDatabase(
      marketId,
      stationName,
      message.stationType,
      message.prohibited || null,
      message.carrierDockingAccess || null,
      resolvedSystem,
      message.systemName || null
    )
  } else {
    // Persist EDDN commodity/3 metadata & unambiguous system updates without wiping services
    const metadataUpdate = { marketId }
    let hasUpdates = false

    if (typeof message.carrierDockingAccess === 'string' && message.carrierDockingAccess.length > 0) {
      metadataUpdate.carrierDockingAccess = message.carrierDockingAccess
      hasUpdates = true
    }
    if (Array.isArray(message.prohibited) && message.prohibited.length > 0) {
      metadataUpdate.prohibited = JSON.stringify(message.prohibited)
      hasUpdates = true
    }
    if (!existingStation.stationType && typeof message.stationType === 'string' && message.stationType.length > 0) {
      metadataUpdate.stationType = message.stationType === 'Megaship' ? 'MegaShip' : message.stationType
      hasUpdates = true
    }

    // Backfill missing system coordinates, or relocate a Fleet Carrier whose market moved systems
    const needsSystemFill = !existingStation.systemAddress ||
      (isFleetCarrier && resolvedSystem && existingStation.systemAddress !== resolvedSystem.systemAddress)

    if (needsSystemFill && resolvedSystem) {
      metadataUpdate.systemAddress = resolvedSystem.systemAddress
      metadataUpdate.systemName = resolvedSystem.systemName
      metadataUpdate.systemX = resolvedSystem.systemX
      metadataUpdate.systemY = resolvedSystem.systemY
      metadataUpdate.systemZ = resolvedSystem.systemZ
      metadataUpdate.updatedAt = updatedAt
      hasUpdates = true
    } else if (!existingStation.systemName && typeof message.systemName === 'string' && message.systemName.trim().length > 0) {
      metadataUpdate.systemName = message.systemName.trim()
      hasUpdates = true
    }

    if (hasUpdates) {
      update(stationsDb, 'stations', metadataUpdate, 'marketId = @marketId')
    }
  }

  upsertMarketCommodities(marketId, isFleetCarrier, commodities, updatedAt, updatedAtDay)
}

function addStationToDatabase (
  marketId,
  _stationName,
  _stationType,
  prohibited = null,
  carrierDockingAccess = null,
  resolvedSystem = null,
  fallbackSystemName = null
) {
  let stationName = _stationName
  let stationType = _stationType

  if (
    stationName.startsWith('$EXT_PANEL_ColonisationShip') || stationName === 'System Colonisation Ship'
  ) return

  if (
    stationType === 'GameplayPOI' || stationType === 'DockablePlanetStation'
  ) return

  if (stationName === 'Stronghold Carrier' ||
      stationName === 'Hochburg-Carrier' ||
      stationName === 'Portanaves bastión' ||
      stationName === 'Porte-vaisseaux de forteresse' ||
      stationName === 'Transportadora da potência' ||
      stationName === 'Носитель-база' ||
      stationName.startsWith('$ShipName_StrongholdCarrier')
  ) {
    stationName = 'Stronghold Carrier'
    stationType = 'StrongholdCarrier'
  }

  if (stationType === 'Megaship') stationType = 'MegaShip'
  if (/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(stationName)) stationType = 'FleetCarrier'

  const stationData = {
    marketId,
    stationName,
    updatedAt: new Date().toISOString()
  }

  if (stationType) stationData.stationType = stationType
  if (typeof carrierDockingAccess === 'string' && carrierDockingAccess.length > 0) {
    stationData.carrierDockingAccess = carrierDockingAccess
  }
  if (Array.isArray(prohibited) && prohibited.length > 0) {
    stationData.prohibited = JSON.stringify(prohibited)
  }
  if (resolvedSystem) {
    stationData.systemAddress = resolvedSystem.systemAddress
    stationData.systemName = resolvedSystem.systemName
    stationData.systemX = resolvedSystem.systemX
    stationData.systemY = resolvedSystem.systemY
    stationData.systemZ = resolvedSystem.systemZ
  } else if (typeof fallbackSystemName === 'string' && fallbackSystemName.trim().length > 0) {
    stationData.systemName = fallbackSystemName.trim()
  }

  insertOrReplaceInto(stationsDb, 'stations', stationData)
}
