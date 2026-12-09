/**
 * Structured verdict reasons: a stable code plus raw params, rendered to text per language.
 * Port of lennatys/reasons.py (the reference). Timestamps in params are UTC "…Z" strings,
 * rendered in Europe/Helsinki.
 */
import { roundHalfEven } from './geo'

export interface Reason {
  code: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: Record<string, any>
}
type P = Reason['params']
export type Lang = 'fi' | 'en'

const fixed = (x: number, dp: number): string => roundHalfEven(x, dp).toFixed(dp)

/** Finnish number, no trailing zeros: 2.0 -> "2", 1.5 -> "1,5". */
function kg(x: number): string {
  let s = fixed(x, 2)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s.replace('.', ',')
}
const dist = (m: number): string =>
  roundHalfEven(m) < 1000 ? `${fixed(m, 0)} m` : `${fixed(m / 1000, 1)} km`.replace('.', ',')
const mFmt = (x: number): string => fixed(x, 0)
const kgEn = (x: number): string => kg(x).replace(',', '.')
const distEn = (m: number): string => dist(m).replace(',', '.')

const LANDUSE_FI: Record<string, string> = {
  residential: 'Asuinalue', commercial: 'Liikealue', industrial: 'Teollisuusalue', recreational: 'Virkistysalue',
}
const LANDUSE_EN: Record<string, string> = {
  residential: 'Residential area', commercial: 'Commercial area',
  industrial: 'Industrial area', recreational: 'Recreational area',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const landuse = (p: P): string =>
  (LANDUSE_FI[p.land_kind] ?? 'Asuinalue') + (p.name ? ` ${p.name}` : '')
const landuseEn = (p: P): string =>
  (LANDUSE_EN[p.land_kind] ?? 'Residential area') + (p.name ? ` ${p.name}` : '')
const aerodrome = (p: P): string => (p.icao ? `${p.icao} ${p.name}` : p.name)
const labelFi = (p: P): string => (p.rule_set === 'sil16' ? `SIL16 · ${p.aircraft}` : `Avoin ${p.subcategory} · ${p.uas_class}`)
const labelEn = (p: P): string => (p.rule_set === 'sil16' ? `SIL16 · ${p.aircraft}` : `Open ${p.subcategory} · ${p.uas_class}`)

const uasName = (p: P): string => `${p.kind === 'UAS_RESTRICTIVE' ? 'Rajoittava' : 'Kieltävä'} UAS-vyöhyke ${p.name}`
const uas = (p: P): string =>
  p.kind === 'UAS_RESTRICTIVE' ? `${uasName(p)} – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää` : uasName(p)
const uasNameEn = (p: P): string =>
  `${p.kind === 'UAS_RESTRICTIVE' ? 'Restrictive' : 'Prohibiting'} UAS geographical zone ${p.name}`
const uasEn = (p: P): string =>
  p.kind === 'UAS_RESTRICTIVE'
    ? `${uasNameEn(p)} – not without permission; with permission or under the zone's conditions you can fly`
    : uasNameEn(p)

const HELSINKI = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
function helsinki(iso: string): { day: number; month: number; hh: string; mm: string } {
  const parts = Object.fromEntries(HELSINKI.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return { day: Number(parts.day), month: Number(parts.month), hh: parts.hour, mm: parts.minute }
}
const becoming = (p: P): string => {
  let when = ''
  if (p.start) {
    const t = helsinki(p.start)
    when = ` ${t.day}.${t.month}. ${t.hh}:${t.mm}`
  }
  return `Väliaikainen alue ${p.name} aktivoitumassa${when}`
}
const becomingEn = (p: P): string => {
  let when = ''
  if (p.start) {
    const t = helsinki(p.start)
    when = ` ${t.day} ${MONTHS[t.month - 1]} ${t.hh}:${t.mm} (Finnish time)`
  }
  return `Temporary area ${p.name} activating${when}`
}

const FI: Record<string, (p: P) => string> = {
  not_allowed: (p) => `Ei sallittu tällä alueella (${labelFi(p)})`,
  a3_dense: () => 'A3 ei sallittu tiheästi asutulla alueella – vähintään 150 m asuin-, liike-, teollisuus- ja virkistysalueista',
  a3_landuse_inside: (p) => `${landuse(p)} – olet alueella, A3 vaatii 150 m etäisyyden`,
  a3_landuse_near: (p) => `${landuse(p)} ${dist(p.distance_m)} – A3 vaatii 150 m etäisyyden`,
  weight_over: (p) =>
    `Paino ${kg(p.mass_kg)} kg ylittää sallitun ${kg(p.limit_kg)} kg (${p.dense ? 'tiheästi asuttu' : 'haja-asutusalue'})`,
  temp_unreadable_area: (p) => `Väliaikainen alue ${p.name} – aluetta ei voitu lukea, tarkista NOTAM`,
  temp_becoming: becoming,
  ctr_info: (p) => `${p.name} – noudata UAS-vyöhykkeen ehtoja`,
  terrain_missing: (p) => `Maaston korkeus puuttuu – ${p.name}`,
  tsa_becoming: (p) => `TSA ${p.name} aktivoitumassa – tarkista ennen lentoa`,
  uas_raised_floor: (p) => `${uasName(p)} – alaraja ${mFmt(p.floor_m)} m, max ${mFmt(p.max_m)} m`,
  prohibited: (p) => `Kieltoalue ${p.name}`,
  temp_unknown: (p) => `Väliaikainen alue ${p.name} – aktiivisuus ei tiedossa, tarkista NOTAM`,
  temp_r: (p) => `Väliaikainen rajoitusalue ${p.name}`,
  temp_d: (p) => `Väliaikainen vaara-alue ${p.name} – ei rajoita lennättämistä`,
  temp_other: (p) => `Väliaikainen alue ${p.name} – tarkista NOTAM`,
  r_unknown: (p) => `Rajoitusalue ${p.name} – tarkista aktivointi (NOTAM)`,
  r_inactive: (p) => `Rajoitusalue ${p.name} ei ole nyt aktiivinen`,
  r_becoming: (p) => `Rajoitusalue ${p.name} aktivoitumassa – tarkista ennen lentoa`,
  r_area: (p) => `Rajoitusalue ${p.name}`,
  d_area: (p) => `Vaara-alue ${p.name} – ei rajoita lennättämistä`,
  tsa_floor: (p) => `TSA ${p.name} alaraja ${mFmt(p.floor_m)} m – max ${mFmt(p.max_m)} m`,
  rmz: (p) => `RMZ ${p.name} – aktiivista liikennettä, erityistä varovaisuutta`,
  uas_restrictive: (p) => uas({ ...p, kind: 'UAS_RESTRICTIVE' }),
  uas_prohibiting: (p) => uas({ ...p, kind: 'UAS_PROHIBITING' }),
  uas_allowing: (p) => `Salliva UAS-vyöhyke ${p.name} – noudata kentän sääntöjä`,
  unknown_area: (p) => `${p.kind} ${p.name}`,
  temp_unreadable_list: (p) => `Väliaikaisia alueita ei voitu lukea: ${p.names.join(', ')} – tarkista NOTAM`,
  aerial_photo: (p) => `Ilmakuvausrajoitusalue ${p.name} – älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)`,
  aerodrome_near: (p) => `Lentopaikka ${aerodrome(p)} ${dist(p.distance_m)}`,
  stale_source: (p) => `Tieto puuttuu tai vanhentunut: ${p.source}`,
  density_unknown: () => 'Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja',
  dense: () => 'Tiheästi asuttu (asukastiheyden perusteella)',
  sparse: () => 'Haja-asutusalue (asukastiheyden perusteella)',
  vlos_exception_note: () => 'VLOS-poikkeus: FPV ilman tarkkailijaa enintään 50 m',
  a2_note: () => 'A2: vähintään 30 m sivullisiin ihmisiin (hidas tila 5 m)',
  landuse_missing: () => 'Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse',
  a3_note: () => 'A3: pidä 150 m etäisyys asuin-, liike-, teollisuus- ja virkistysalueisiin',
}

const EN: Record<string, (p: P) => string> = {
  not_allowed: (p) => `Not allowed in this area (${labelEn(p)})`,
  a3_dense: () => 'A3 not allowed in a densely populated area – at least 150 m from residential, commercial, industrial and recreational areas',
  a3_landuse_inside: (p) => `${landuseEn(p)} – you are inside it, A3 needs 150 m distance`,
  a3_landuse_near: (p) => `${landuseEn(p)} ${distEn(p.distance_m)} – A3 needs 150 m distance`,
  weight_over: (p) =>
    `Weight ${kgEn(p.mass_kg)} kg exceeds the ${kgEn(p.limit_kg)} kg limit (${p.dense ? 'densely populated' : 'sparsely populated'})`,
  temp_unreadable_area: (p) => `Temporary area ${p.name} – could not be read, check NOTAM`,
  temp_becoming: becomingEn,
  ctr_info: (p) => `${p.name} – follow the UAS geographical zone conditions`,
  terrain_missing: (p) => `Terrain elevation missing – ${p.name}`,
  tsa_becoming: (p) => `TSA ${p.name} activating – check before flight`,
  uas_raised_floor: (p) => `${uasNameEn(p)} – floor ${mFmt(p.floor_m)} m, max ${mFmt(p.max_m)} m`,
  prohibited: (p) => `Prohibited area ${p.name}`,
  temp_unknown: (p) => `Temporary area ${p.name} – activity unknown, check NOTAM`,
  temp_r: (p) => `Temporary restricted area ${p.name}`,
  temp_d: (p) => `Temporary danger area ${p.name} – does not restrict flying`,
  temp_other: (p) => `Temporary area ${p.name} – check NOTAM`,
  r_unknown: (p) => `Restricted area ${p.name} – check activation (NOTAM)`,
  r_inactive: (p) => `Restricted area ${p.name} is not active now`,
  r_becoming: (p) => `Restricted area ${p.name} becoming active – check before flying`,
  r_area: (p) => `Restricted area ${p.name}`,
  d_area: (p) => `Danger area ${p.name} – does not restrict flying`,
  tsa_floor: (p) => `TSA ${p.name} floor ${mFmt(p.floor_m)} m – max ${mFmt(p.max_m)} m`,
  rmz: (p) => `RMZ ${p.name} – active traffic, extra caution`,
  uas_restrictive: (p) => uasEn({ ...p, kind: 'UAS_RESTRICTIVE' }),
  uas_prohibiting: (p) => uasEn({ ...p, kind: 'UAS_PROHIBITING' }),
  uas_allowing: (p) => `Permissive UAS geographical zone ${p.name} – follow the aerodrome's rules`,
  unknown_area: (p) => `${p.kind} ${p.name}`,
  temp_unreadable_list: (p) => `Temporary areas could not be read: ${p.names.join(', ')} – check NOTAM`,
  aerial_photo: (p) => `Aerial photography restricted area ${p.name} – no photos or recording without Finnish Defence Forces permission (FPV recording too)`,
  aerodrome_near: (p) => `Aerodrome ${aerodrome(p)} ${distEn(p.distance_m)}`,
  stale_source: (p) => `Data missing or outdated: ${p.source}`,
  density_unknown: () => 'Population density unknown – using the densely populated limits',
  dense: () => 'Densely populated (based on population density)',
  sparse: () => 'Sparsely populated (based on population density)',
  vlos_exception_note: () => 'VLOS exception: FPV without an observer, max 50 m',
  a2_note: () => 'A2: at least 30 m from uninvolved people (5 m in slow mode)',
  landuse_missing: () => 'Built-up area data missing – check the 150 m distance yourself',
  a3_note: () => 'A3: keep 150 m from residential, commercial, industrial and recreational areas',
}

export const CODES: ReadonlySet<string> = new Set(Object.keys(FI))
const RENDERERS: Record<Lang, Record<string, (p: P) => string>> = { fi: FI, en: EN }

export function render(reason: Reason, lang: Lang = 'fi'): string {
  const table = Object.hasOwn(RENDERERS, lang) ? RENDERERS[lang] : undefined
  if (!table) throw new Error(`unsupported language: ${lang}`)
  if (!Object.hasOwn(table, reason.code)) throw new Error(`unknown reason code: ${reason.code}`)
  return table[reason.code](reason.params)
}

/** Display name of a nearestEdges Edge: LANDUSE edges carry codes (area name + landKind), rendered
 * like the a3_landuse reasons ("Asuinalue Väinölä"); zone edges are their name.
 * Port of reasons.edge_label. */
export function edgeLabel(edge: { name: string; kind: string; landKind?: string | null }, lang: Lang = 'fi'): string {
  if (!Object.hasOwn(RENDERERS, lang)) throw new Error(`unsupported language: ${lang}`)
  if (edge.kind !== 'LANDUSE') return edge.name
  const p = { land_kind: edge.landKind, name: edge.name }
  return lang === 'fi' ? landuse(p) : landuseEn(p)
}
