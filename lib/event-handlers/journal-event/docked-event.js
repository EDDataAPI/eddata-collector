const { stationsDb } = require('../../db')
const { update, insertOrReplaceInto } = require('../../sql-helper')
const stationTypes = require('../../station-types')

const selectStationByMarketId = stationsDb.prepare(`
  SELECT * FROM stations WHERE marketId = @marketId
`)

module.exports = (payload) => {
  const { message } = payload

  if (!message?.MarketID) {
    // Only instances I can find this for relate to some megaships
    console.error('Docked Event Missing Market ID', message)
    return
  }

  let stationName = message?.StationName
  if (typeof stationName !== 'string' || stationName.length === 0) return

  let stationType = message?.StationType
  let primaryEconomy = message?.StationEconomies?.[0]?.Name?.replace('$economy_', '').replace(';', '') ?? null
  let secondaryEconomy = message?.StationEconomies?.[1]?.Name?.replace('$economy_', '').replace(';', '') ?? null
  const isFleetCarrier = /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(stationName)

  if (isFleetCarrier) {
    stationType = 'FleetCarrier'
    primaryEconomy = null
  }

  if (primaryEconomy === 'Agri') primaryEconomy = 'Agriculture'
  if (secondaryEconomy === 'Agri') secondaryEconomy = 'Agriculture'

  if (primaryEconomy === 'High Tech') primaryEconomy = 'HighTech'
  if (secondaryEconomy === 'High Tech') secondaryEconomy = 'HighTech'

  if ( // Ignore System Colonisation Ship (at least for now)
    stationName.startsWith('$EXT_PANEL_ColonisationShip') || stationName === 'System Colonisation Ship'
  ) return

  if ( // Ignore these Colonisation related station types (at least for now)
    stationType === 'GameplayPOI' || stationType === 'DockablePlanetStation'
  ) return

  // There is no offical FDev type for Stronghold Carriers but it's useful to have one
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

  // Normalise case sensitivity of MegaShip station type
  if (stationType === 'Megaship') stationType = 'MegaShip'

  if (stationType && !stationTypes.includes(stationType)) {
    console.warn(`Unknown Station Type: ${message?.StationType} ("${message?.StationName}" in "${message?.StarSystem}")`)
  }

  let maxLandingPadSize = null
  if (message?.LandingPads?.Small > 0) maxLandingPadSize = 1
  if (message?.LandingPads?.Medium > 0) maxLandingPadSize = 2
  if (message?.LandingPads?.Large > 0) maxLandingPadSize = 3

  // Handle messages where LandingPads info is missing
  if (!maxLandingPadSize) {
    if (message?.StationType === 'Outpost') {
      maxLandingPadSize = 2 // All Outposts support up to medium pads only
    } else if (stationTypes.includes(stationType) && stationType !== 'OnFootSettlement') {
      maxLandingPadSize = 3
    }
  }

  // Normalize StationServices to lowercase (fixes 'techBroker' vs 'techbroker' mismatch)
  const services = Array.isArray(message?.StationServices)
    ? message.StationServices.map(s => String(s).toLowerCase())
    : []

  const existingStation = selectStationByMarketId.get({ marketId: message.MarketID })

  const stationData = {
    marketId: message.MarketID,
    stationName,
    distanceToArrival: message?.DistFromStarLS ?? null,
    stationType: stationType ?? null,
    allegiance: isFleetCarrier ? null : message?.StationAllegiance ?? null,
    government: isFleetCarrier ? null : (typeof message?.StationGovernment === 'string' ? message.StationGovernment.replace('$government_', '').replace(';', '') : null),
    controllingFaction: isFleetCarrier ? null : message?.StationFaction?.Name ?? null,
    primaryEconomy,
    secondaryEconomy,
    shipyard: services.includes('shipyard') ? 1 : 0,
    outfitting: services.includes('outfitting') ? 1 : 0,
    blackMarket: services.includes('blackmarket') ? 1 : 0,
    contacts: services.includes('contacts') ? 1 : 0,
    crewLounge: services.includes('crewlounge') ? 1 : 0,
    interstellarFactors: services.includes('facilitator') ? 1 : 0,
    materialTrader: services.includes('materialtrader') ? 1 : 0,
    missions: services.includes('missions') ? 1 : 0,
    refuel: services.includes('refuel') ? 1 : 0,
    repair: services.includes('repair') ? 1 : 0,
    restock: services.includes('restock') ? 1 : 0,
    searchAndRescue: services.includes('searchrescue') ? 1 : 0,
    technologyBroker: services.includes('techbroker') ? 1 : 0,
    tuning: services.includes('tuning') ? 1 : 0,
    universalCartographics: services.includes('exploration') ? 1 : 0,
    engineer: services.includes('engineer') ? 1 : 0,
    frontlineSolutions: services.includes('frontlinesolutions') ? 1 : 0,
    apexInterstellar: services.includes('apexinterstellar') ? 1 : 0,
    vistaGenomics: services.includes('vistagenomics') ? 1 : 0,
    pioneerSupplies: services.includes('pioneersupplies') ? 1 : 0,
    bartender: services.includes('bartender') ? 1 : 0,
    systemAddress: message?.SystemAddress ?? null,
    systemName: message?.StarSystem ?? null,
    systemX: message?.StarPos?.[0] ?? null,
    systemY: message?.StarPos?.[1] ?? null,
    systemZ: message?.StarPos?.[2] ?? null,
    updatedAt: new Date().toISOString()
  }

  // Only include maxLandingPadSize when known (never bind undefined or wipe existing pad size on update)
  if (maxLandingPadSize !== null) {
    stationData.maxLandingPadSize = maxLandingPadSize
  } else if (!existingStation) {
    stationData.maxLandingPadSize = null
  }

  // Preserve prohibited & carrierDockingAccess populated by commodity/3 (EDDN PR #220/#221)
  if (Array.isArray(message?.Prohibited) && message.Prohibited.length > 0) {
    stationData.prohibited = JSON.stringify(message.Prohibited)
  } else if (!existingStation) {
    stationData.prohibited = null
  }

  if (message?.CarrierDockingAccess) {
    stationData.carrierDockingAccess = message.CarrierDockingAccess
  } else if (!existingStation) {
    stationData.carrierDockingAccess = null
  }

  if (existingStation) {
    update(stationsDb, 'stations', stationData, 'marketId = @marketId')
  } else {
    insertOrReplaceInto(stationsDb, 'stations', stationData)
  }
}
