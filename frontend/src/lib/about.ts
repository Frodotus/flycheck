// Data sources shown in the About sheet: provider, what the app uses it for (catalogue key
// `about.src.<id>`) and its licence. A source without a named open licence is used under the
// provider's terms of use (shown as such, never left blank).

export interface DataSource {
  id: string
  /** Provider name; a catalogue key when it differs by language. */
  provider: string | { key: string }
  url: string
  licence: { name: string; url: string } | null
}

const CC_BY = { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }
const ODBL = { name: 'ODbL 1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/' }

export const SOURCES: DataSource[] = [
  { id: 'traficom', provider: 'Traficom', url: 'https://www.traficom.fi/', licence: null },
  { id: 'openaip', provider: 'OpenAIP', url: 'https://www.openaip.net/',
    licence: { name: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/' } },
  { id: 'fintraffic', provider: 'Fintraffic', url: 'https://www.fintraffic.fi/', licence: null },
  { id: 'puolustusvoimat', provider: { key: 'about.provider.puolustusvoimat' }, url: 'https://puolustusvoimat.fi/',
    licence: null },
  { id: 'osm', provider: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright', licence: ODBL },
  { id: 'mml', provider: 'Maanmittauslaitos', url: 'https://www.maanmittauslaitos.fi/', licence: CC_BY },
  { id: 'statfi', provider: { key: 'about.provider.statfi' }, url: 'https://stat.fi/', licence: CC_BY },
  { id: 'flyk', provider: 'Flyk', url: 'https://flyk.com/', licence: null },
  { id: 'openmeteo', provider: 'Open-Meteo', url: 'https://open-meteo.com/', licence: CC_BY },
  { id: 'adsblol', provider: 'adsb.lol', url: 'https://adsb.lol/', licence: ODBL },
]
