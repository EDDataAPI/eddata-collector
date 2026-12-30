const RING_CLASS_MAP = {
  eringclass_metallic: 'Metallic',
  eringclass_metalic: 'Metallic',
  metallic: 'Metallic',
  metalic: 'Metallic',
  eringclass_metalrich: 'MetalRich',
  metalrich: 'MetalRich',
  'metal rich': 'MetalRich',
  eringclass_rocky: 'Rocky',
  rocky: 'Rocky',
  eringclass_icy: 'Icy',
  icy: 'Icy'
}

const RESERVE_LEVEL_MAP = {
  pristineresources: 'Pristine',
  pristine: 'Pristine',
  majorresources: 'Major',
  major: 'Major',
  commonresources: 'Common',
  common: 'Common',
  lowresources: 'Low',
  low: 'Low',
  depletedresources: 'Depleted',
  depleted: 'Depleted'
}

const NON_MINING_PREFIXES = [
  '$saa_signaltype_',
  '$fixed_event_life_',
  '$codex_'
]

const COMMODITY_ALIASES = {
  'low temperature diamonds': 'lowtemperaturediamond',
  'low temperature diamond': 'lowtemperaturediamond',
  'void opals': 'opal',
  'void opal': 'opal',
  'grand idierite': 'grandidierite',
  'liquid oxygen': 'liquidoxygen',
  water: 'water',
  bromellite: 'bromellite',
  tritium: 'tritium',
  platinum: 'platinum',
  painite: 'painite',
  osmium: 'osmium',
  monazite: 'monazite',
  musgravite: 'musgravite',
  alexandrite: 'alexandrite',
  benitoite: 'benitoite',
  serendibite: 'serendibite',
  rhodplumsite: 'rhodplumsite',
  grandidierite: 'grandidierite',
  'methanol monohydrate crystals': 'methanolmonohydratecrystals',
  'lithium hydroxide': 'lithiumhydroxide',
  'methane clathrate': 'methaneclathrate',
  'hydrogen peroxide': 'hydrogenperoxide'
}

function normalizeRingClass (raw) {
  if (!raw || typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase()
  return RING_CLASS_MAP[key] || raw.trim()
}

function normalizeReserveLevel (raw) {
  if (!raw || typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase()
  return RESERVE_LEVEL_MAP[key] || raw.trim()
}

function isRingBodyName (bodyName) {
  if (!bodyName || typeof bodyName !== 'string') return false
  return /\s+[A-Z]\s+Ring$/i.test(bodyName.trim())
}

function normalizeHotspotCommodity (rawType) {
  if (!rawType || typeof rawType !== 'string') return null
  let cleaned = rawType.trim().toLowerCase()
  if (!cleaned) return null

  for (const prefix of NON_MINING_PREFIXES) {
    if (cleaned.startsWith(prefix)) return null
  }

  // Strip Frontier localization wrappers e.g. $Platinum_Name; -> platinum
  if (cleaned.startsWith('$')) cleaned = cleaned.slice(1)
  if (cleaned.endsWith('_name;')) cleaned = cleaned.slice(0, -6)
  if (cleaned.endsWith(';')) cleaned = cleaned.slice(0, -1)

  if (COMMODITY_ALIASES[cleaned]) return COMMODITY_ALIASES[cleaned]

  // Strip spaces/hyphens for standard EDData commodity slugs (e.g. "Low Temperature Diamonds" -> "lowtemperaturediamond")
  const compact = cleaned.replace(/[\s_-]+/g, '')
  if (compact === 'lowtemperaturediamonds') return 'lowtemperaturediamond'
  if (compact === 'voidopals' || compact === 'voidopal') return 'opal'
  return compact || null
}

module.exports = {
  normalizeRingClass,
  normalizeReserveLevel,
  isRingBodyName,
  normalizeHotspotCommodity
}
