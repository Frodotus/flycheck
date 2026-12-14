// UI language (fi | en): catalogue, `t()`, the `lang` store and the stored choice.
// Reasons are language-neutral codes rendered by the engine (`render` / `edgeLabel`); everything
// else the user reads goes through the catalogue below. Finnish is the reference wording.
import { derived, get, writable } from 'svelte/store'
import { render, type Lang, type Reason } from '@flycheck/engine'
import type { ReasonCode } from './types'

export type { Lang }
export const LANG_KEY = 'flycheck.lang'

type Cat = Record<string, string>

export const FI: Cat = {
  'verdict.voit': 'Voit lentää', 'verdict.tarkista': 'Tarkista', 'verdict.ei': 'Ei',
  'status.noGps': 'Sijainti ei käytössä – napauta karttaa',
  'status.missing': 'Tietoja puuttuu',
  'status.checking': 'Tarkistetaan…',
  'status.offline': 'Ei yhteyttä – tieto voi olla vanhentunut',
  'status.offlineShort': 'Ei yhteyttä',
  'status.inaccurate': 'Sijainti epätarkka',
  'status.locating': 'Haetaan sijaintia…',
  'status.point': 'Valittu piste',
  'place.gps': 'Sijaintisi', 'place.point': 'Valittu piste',
  'place.dense': 'tiheästi asuttu', 'place.sparse': 'haja-asutus', 'place.unknown': 'asukastiheys ei tiedossa',
  'place.aerial': 'Ilmakuvausrajoitusalue', 'zone.kind.CTR': 'Lennonjohtovyöhyke (CTR)', 'zone.kind.RMZ': 'Radiopakkoalue (RMZ)',
  'panel.menu': 'Valikko', 'panel.share': 'Jaa sijainti', 'share.copied': 'Linkki kopioitu', 'share.failed': 'Jakaminen ei onnistunut', 'ann.ended': 'Ilmoitus on päättynyt', 'panel.types': 'Tyypit', 'panel.typesAria': 'Valitse lennokkityypit',
  'panel.line': 'siima {n}',
  'panel.notAllowed': 'ei sallittu',
  'panel.check': 'tarkista',
  'panel.noObserver': 'ilman tarkkailijaa – max {n} m',

  'sheet.close': 'Sulje',
  'update.available': 'Uusi versio saatavilla', 'update.reload': 'Päivitä',
  'details.title': 'Tiedot',
  'details.maxHeight': 'Maksimikorkeus', 'details.maxWeight': 'Maksimipaino',
  'details.residents': 'Asukkaita (ruutu)',
  'details.observer': 'Tarkkailija tarvitaan yli {n} m korkeudessa',
  'details.announcements': 'Ilmoitetut lennot lähellä',
  'details.traffic': 'Lentoliikenne lähellä',
  'details.noTrafficData': 'Liikennetietoja ei saatavilla',
  'details.noTraffic': 'Ei havaittua liikennettä',
  'details.missing': 'Puuttuvat tiedot',
  'source.airspace': 'Ilmatila', 'source.uas': 'UAS-vyöhykkeet', 'source.population': 'Väestötiheys',
  'source.flyk': 'Flyk-ilmoitukset', 'source.reservations': 'Varaukset', 'source.temporary': 'Väliaikaiset alueet',
  'source.aerial': 'Ilmakuvausrajoitukset', 'source.aerodromes': 'Lentopaikat', 'source.obstacles': 'Esteet',
  'source.powerlines': 'Voimalinjat',
  'layers.title': 'Karttatasot',
  'layers.aerialNote': 'Kartta ei sisällä kaikkia kuvauskieltokohteita',
  'layer.uas': 'UAS-vyöhykkeet', 'layer.pr': 'P/R-alueet', 'layer.d': 'Vaara-alueet (D)',
  'layer.tsa': 'Varatut TSA/TRA', 'layer.ctr': 'Lennonjohtoalueet (CTR)', 'layer.temporary': 'Väliaikaiset alueet',
  'layer.aerial': 'Ilmakuvausrajoitukset', 'layer.aerodromes': 'Lentopaikat', 'layer.obstacles': 'Esteet',
  'layer.powerlines': 'Voimalinjat', 'layer.landuse': 'Asutusalueet (A3 150 m)', 'layer.density': 'Tiheästi asutut',
  'layer.announcements': 'Lennätysilmoitukset', 'layer.traffic': 'Liikenne', 'layer.showAll': 'Näytä myös korkeutesi yläpuolella olevat alueet',
  'lang.label': 'Kieli', 'lang.fi': 'Suomi', 'lang.en': 'English',
  'cats.title': 'Lennokkityypit',
  'cats.hint': 'Valitse lennokkityypit, joille tarkistus tehdään. Vähintään yksi.',
  'cats.sil16': 'SIL16', 'cats.open': 'Avoin',
  'spotter.label': 'Tarkkailija', 'spotter.on': 'Tarkkailija mukana', 'spotter.off': 'Ei tarkkailijaa',
  'item.aircraft': 'Lentoliikenne (ADS-B)', 'item.obstacle': 'Lentoeste', 'item.aerodrome': 'Lentopaikka',
  'item.altitude': 'Lentokorkeus', 'item.speed': 'Nopeus', 'item.track': 'Suunta', 'item.seen': 'Tieto',
  'item.secondsAgo': '{n} s sitten', 'item.minutesAgo': '{m} min {n} s sitten', 'item.hex': 'ICAO-osoite', 'item.adsbLink': 'Näytä adsb.lol-kartalla',
  'item.heightAgl': 'Korkeus maasta', 'item.topMsl': 'Huippu merenpinnasta', 'item.lit': 'Valaistu', 'item.id': 'Tunnus',
  'item.yes': 'Kyllä', 'item.no': 'Ei', 'item.icao': 'ICAO-tunnus', 'item.type': 'Tyyppi',
  'item.obstacleType.Wind turbine': 'Tuulivoimala', 'item.obstacleType.Mast': 'Masto', 'item.obstacleType.Chimney': 'Savupiippu',
  'item.obstacleType.Crane': 'Nosturi', 'item.obstacleType.Building': 'Rakennus', 'item.obstacleType.Tower': 'Torni',
  'item.obstacleType.Built structure': 'Rakennelma', 'item.obstacleType.Pylon': 'Pylväs', 'item.obstacleType.Pole': 'Tolppa',
  'item.aerodromeType.0': 'Lentoasema', 'item.aerodromeType.1': 'Purjelentopaikka', 'item.aerodromeType.2': 'Lentopaikka',
  'item.aerodromeType.3': 'Kansainvälinen lentoasema', 'item.aerodromeType.4': 'Sotilaskäytön helikopterikenttä',
  'item.aerodromeType.5': 'Sotilaslentoasema', 'item.aerodromeType.6': 'Ultrakevyiden lentopaikka',
  'item.aerodromeType.7': 'Helikopterikenttä', 'item.aerodromeType.8': 'Suljettu lentopaikka', 'item.aerodromeType.9': 'Mittarilentopaikka (IFR)',
  'item.aerodromeType.10': 'Vesilentopaikka', 'item.aerodromeType.11': 'Laskeutumiskaista', 'item.aerodromeType.12': 'Maatalouslentokaista',
  'zone.title': 'Ilmatila tällä korkeudella', 'zone.range': '{floor}–{ceiling} m maanpinnasta',
  'zone.rangeOpen': '{floor} m maanpinnasta ylöspäin',
  'zone.lower': 'Alaraja', 'zone.upper': 'Yläraja', 'zone.here': 'Tässä kohdassa', 'zone.uasMax': 'Lennokin enimmäiskorkeus',
  'zone.valid': 'Voimassa', 'zone.permanent': 'Pysyvästi', 'zone.active': 'Aktiivinen nyt', 'zone.inactive': 'Ei aktiivinen', 'zone.becoming': 'Aktivoitumassa', 'zone.activity': 'Aktivointi',
  'zone.unknownActivation': 'Ei tiedossa', 'zone.code': 'Tunnus', 'zone.source': 'Lähde',
  'zone.kind.P': 'Kieltoalue (P)', 'zone.kind.R': 'Rajoitusalue (R)', 'zone.kind.D': 'Vaara-alue (D)',
  'zone.kind.TSA': 'Varattu alue (TSA/TRA)', 'zone.kind.OTHER': 'Väliaikainen alue',
  'zone.kind.UAS_PROHIBITING': 'UAS-vyöhyke: lennot kielletty', 'zone.kind.UAS_RESTRICTIVE': 'UAS-vyöhyke: rajoituksia',
  'zone.kind.UAS_ALLOWING': 'UAS-vyöhyke: sallittu ehdoin',
  'ann.title': 'Ilmoitettu lento', 'ann.time': 'Aika', 'ann.maxHeight': 'Maksimikorkeus', 'ann.radius': 'Säde',
  'ann.operation': 'Toiminta', 'ann.art16': 'Art. 16 (kerho tai yhdistys)',
  'ann.noContact': 'Yhteystietoja ei saatu',
  'bar.traffic': 'Lentoliikennettä lähellä',
  'app.layers': 'Karttatasot', 'app.locate': 'Palaa omaan sijaintiin',
  'disclaimer': 'Ei operatiiviseen käyttöön – vastuu on lennättäjällä',
  'edge.out': 'ulos',
  'circle.hits': '{r} – osuu: {list}', 'circle.clear': '{r} – ei rajoittavia alueita',
  'circle.failed': '{r} – aluetta ei voitu tarkistaa', 'circle.landuseShort': 'asuinaluetieto ei ulotu koko ympyrään',
  'circle.announcement': 'toimintailmoitus', 'circle.remove': 'Poista ympyrä',
  'about.title': 'Tietoja', 'about.privacy': 'Yksityisyys', 'about.sources': 'Aineistot ja lisenssit',
  'about.licence': 'Lisenssi',
  'about.terms.traficom': 'Aineistolle ei ole ilmoitettu lisenssiä · © Traficom',
  'about.terms.fintraffic': 'Vapaasti jalostettavissa, ei jälleenmyyntiä ({link}) · © Fintraffic ANS',
  'about.terms.puolustusvoimat': 'Ei julkaistuja käyttöehtoja; julkaistu ilmakuvaajille',
  'about.terms.flyk': 'Ei julkaistuja käyttöehtoja; julkinen kartta-aineisto',
  'about.privacy.1': 'Ei käyttäjätiliä eikä mainoksia. Tarkistus tehdään laitteellasi. Verkkosivusto flycheck.fi laskee käynnit Cloudflare Web Analyticsilla: ei evästeitä, IP-osoitteita ei tallenneta eikä sinua seurata sivustolta toiselle. Android- ja iOS-sovelluksissa ei ole analytiikkaa. FlyCheckillä ei ole käyttäjätilejä eikä tietokantaa. Sovellus (flycheck.fi) ja aineisto (data.flycheck.fi) tarjoillaan Cloudflaren kautta, ja välittäjä api.flycheck.fi välittää lentoliikennekyselyt kirjaamatta niitä.',
  'about.privacy.2': 'Tarkka sijaintisi (GPS-sijainti tai napauttamasi piste) lähtee laitteelta vain kahteen paikkaan: Open-Meteolle (maaston korkeus) ja lentoliikennevälittäjälle api.flycheck.fi (lähellä oleva lentoliikenne, adsb.lol; piste pyöristetään 0,01 asteeseen). Välittäjä ei kirjaa sijaintiasi ja välittää adsb.lolille vain pyöristetyn pisteen, ei IP-osoitettasi. Sijaintia ei lähetetä Flykille. FlyCheck itse ei tallenna sijaintiasi palvelimelle, mutta kolmannen osapuolen palvelut (esim. Open-Meteo, enintään 90 vuorokautta) voivat säilyttää palvelinlokeja IP-osoitteesi kanssa.',
  'about.privacy.3': 'Taustakartan karttatiilien palvelin (katukartta: OpenFreeMap; maastokartta ja ilmakuva: Maanmittauslaitos) näkee suunnilleen, mitä aluetta kartalla katsot. Aineistopalvelin (data.flycheck.fi, Cloudflare) näkee suunnilleen sekä katsomasi alueen että tarkistamiesi paikkojen alueen (noin 10–15 km:n tarkkuudella), myös GPS-sijaintisi ympäristön, koska se lähettää vain näiden alueiden tiedot. Tarkkaa sijaintiasi kumpikaan ei saa.',
  'about.privacy.4': 'Flyk-ilmoitukset, varaukset, alueiden aktiivisuus ja väliaikaiset alueet haetaan suoraan Flykistä ilman sijaintiasi. Ilmoitusten yhteystiedot näytetään ilmoituksen tiedoissa; niitä ei tallenneta laitteelle.',
  'about.policy': 'Tietosuojaseloste',
  'about.privacy.5': 'Ladattu aineisto, viimeisimmät tilatiedot, väliaikaisten alueiden tila ja tarkistamiesi pisteiden maaston korkeudet (enintään 30 vuorokautta) tallennetaan vain tähän laitteeseen (selaimen tai sovelluksen tallennustila), jotta sovellus toimii myös ilman yhteyttä. Sovelluksen poistaminen tai tietojen tyhjentäminen poistaa ne.',
  'about.provider.puolustusvoimat': 'Puolustusvoimat', 'about.provider.statfi': 'Tilastokeskus',
  'about.src.traficom': 'UAS-ilmatilan vyöhykkeet', 'about.src.openaip': 'Ilmatila ja lentopaikat',
  'about.src.fintraffic': 'Lentoesteet (AIP)', 'about.src.puolustusvoimat': 'Ilmakuvausrajoitukset',
  'about.src.osm': 'Asutusalueet, voimalinjat ja katukartta (OpenFreeMap, © OpenMapTiles)', 'about.src.mml': 'Maastokartta ja ilmakuva', 'about.src.statfi': 'Väestöruudukko 1 km',
  'about.src.flyk': 'Lennätysilmoitukset, varaukset, rajoitusalueiden aktiivisuus ja väliaikaiset alueet', 'about.src.openmeteo': 'Maaston korkeus',
  'about.src.adsblol': 'Lentoliikenne',
  'menu.title': 'Valikko', 'menu.about': 'Tietoja ja tietosuoja',
  'menu.install': 'Asenna sovellus',
  'menu.installIos': 'Napauta Safarin Jaa-painiketta ja lisää sivu kotinäytölle.',
  'menu.installAndroid': 'Avaa selaimen ⋮-valikko ja valitse ”Asenna sovellus” tai ”Lisää aloitusnäytölle”. Jos valikossa lukee ”Avaa sovelluksessa”, FlyCheck on jo asennettu.',
  'theme.label': 'Teema', 'theme.auto': 'Auto', 'theme.dark': 'Tumma', 'theme.light': 'Vaalea',
  'basemap.label': 'Taustakartta', 'basemap.street': 'Katukartta', 'basemap.topo': 'Maastokartta', 'basemap.aerial': 'Ilmakuva',
  'layers.group.air': 'Ilmatila', 'layers.group.ground': 'Maassa', 'layers.group.flights': 'Lennot',
  'cat.fpv_1_5': 'FPV / monikopteri ≤ 1,5 kg', 'cat.fpv_5': 'FPV / monikopteri 1,5–5 kg',
  'cat.wing_fpv_1_5': 'Kiinteäsiipinen FPV ≤ 1,5 kg', 'cat.wing_fpv_5': 'Kiinteäsiipinen FPV 1,5–5 kg',
  'cat.rc_1_5': 'RC-lennokki / helikopteri ≤ 1,5 kg', 'cat.rc_10': 'RC-lennokki / helikopteri 1,5–10 kg',
  'cat.free_1': 'Vapaasti lentävä ≤ 1 kg', 'cat.line_3': 'Siimaohjattava ≤ 3 kg', 'cat.rocket_1': 'Pienoisraketti ≤ 1 kg',
  'cat.a1_c0': 'Avoin A1 · C0 / < 250 g', 'cat.a1_c1': 'Avoin A1 · C1', 'cat.a2_c2': 'Avoin A2 · C2',
  'cat.a3_c3': 'Avoin A3 · C3 / C4 / < 25 kg',
  'short.fpv_1_5': 'FPV ≤1,5', 'short.fpv_5': 'FPV 1,5–5', 'short.wing_fpv_1_5': 'Siipi-FPV ≤1,5',
  'short.wing_fpv_5': 'Siipi-FPV 1,5–5', 'short.rc_1_5': 'RC ≤1,5', 'short.rc_10': 'RC 1,5–10',
  'short.free_1': 'Vapaa ≤1', 'short.line_3': 'Siima ≤3', 'short.rocket_1': 'Raketti ≤1',
  'short.a1_c0': 'A1 C0', 'short.a1_c1': 'A1 C1', 'short.a2_c2': 'A2', 'short.a3_c3': 'A3',
}

export const EN: Cat = {
  'verdict.voit': 'You can fly', 'verdict.tarkista': 'Check', 'verdict.ei': 'No',
  'status.noGps': 'Location off – tap the map',
  'status.missing': 'Data missing',
  'status.checking': 'Checking…',
  'status.offline': 'No connection – data may be outdated',
  'status.offlineShort': 'No connection',
  'status.inaccurate': 'Position inaccurate',
  'status.locating': 'Finding your position…',
  'status.point': 'Selected point',
  'place.gps': 'Your position', 'place.point': 'Selected point',
  'place.dense': 'densely populated', 'place.sparse': 'sparsely populated', 'place.unknown': 'population density unknown',
  'place.aerial': 'Aerial photography restriction', 'zone.kind.CTR': 'Control zone (CTR)', 'zone.kind.RMZ': 'Radio mandatory zone (RMZ)',
  'panel.menu': 'Menu', 'panel.share': 'Share location', 'share.copied': 'Link copied', 'share.failed': 'Could not share', 'ann.ended': 'The announcement has ended', 'panel.types': 'Types', 'panel.typesAria': 'Choose aircraft types',
  'panel.line': 'line {n}',
  'panel.notAllowed': 'not allowed',
  'panel.check': 'check',
  'panel.noObserver': 'without an observer – max {n} m',

  'sheet.close': 'Close',
  'update.available': 'New version available', 'update.reload': 'Update',
  'details.title': 'Details',
  'details.maxHeight': 'Maximum height', 'details.maxWeight': 'Maximum weight',
  'details.residents': 'Residents (grid cell)',
  'details.observer': 'An observer is required above {n} m',
  'details.announcements': 'Announced flights nearby',
  'details.traffic': 'Air traffic nearby',
  'details.noTrafficData': 'Traffic data not available',
  'details.noTraffic': 'No traffic detected',
  'details.missing': 'Missing data',
  'source.airspace': 'Airspace', 'source.uas': 'UAS zones', 'source.population': 'Population density',
  'source.flyk': 'Flyk announcements', 'source.reservations': 'Reservations', 'source.temporary': 'Temporary areas',
  'source.aerial': 'Aerial photography restrictions', 'source.aerodromes': 'Aerodromes', 'source.obstacles': 'Obstacles',
  'source.powerlines': 'Power lines',
  'layers.title': 'Map layers',
  'layers.aerialNote': 'The map does not show every no-photography site',
  'layer.uas': 'UAS zones', 'layer.pr': 'Prohibited / restricted areas', 'layer.d': 'Danger areas (D)',
  'layer.tsa': 'Reserved TSA/TRA', 'layer.ctr': 'Control zones (CTR)', 'layer.temporary': 'Temporary areas',
  'layer.aerial': 'Aerial photography restrictions', 'layer.aerodromes': 'Aerodromes', 'layer.obstacles': 'Obstacles',
  'layer.powerlines': 'Power lines', 'layer.landuse': 'Built-up areas (A3 150 m)', 'layer.density': 'Densely populated',
  'layer.announcements': 'Announced flights', 'layer.traffic': 'Traffic', 'layer.showAll': 'Also show areas above your altitude',
  'lang.label': 'Language', 'lang.fi': 'Suomi', 'lang.en': 'English',
  'cats.title': 'Aircraft types',
  'cats.hint': 'Choose the aircraft types to check for. At least one.',
  'cats.sil16': 'SIL16', 'cats.open': 'Open',
  'spotter.label': 'Observer', 'spotter.on': 'Observer on board', 'spotter.off': 'No observer',
  'item.aircraft': 'Air traffic (ADS-B)', 'item.obstacle': 'Aviation obstacle', 'item.aerodrome': 'Aerodrome',
  'item.altitude': 'Altitude', 'item.speed': 'Speed', 'item.track': 'Track', 'item.seen': 'Data',
  'item.secondsAgo': '{n} s ago', 'item.minutesAgo': '{m} min {n} s ago', 'item.hex': 'ICAO address', 'item.adsbLink': 'Show on the adsb.lol map',
  'item.heightAgl': 'Height above ground', 'item.topMsl': 'Top above sea level', 'item.lit': 'Lit', 'item.id': 'ID',
  'item.yes': 'Yes', 'item.no': 'No', 'item.icao': 'ICAO code', 'item.type': 'Type',
  'item.obstacleType.Wind turbine': 'Wind turbine', 'item.obstacleType.Mast': 'Mast', 'item.obstacleType.Chimney': 'Chimney',
  'item.obstacleType.Crane': 'Crane', 'item.obstacleType.Building': 'Building', 'item.obstacleType.Tower': 'Tower',
  'item.obstacleType.Built structure': 'Built structure', 'item.obstacleType.Pylon': 'Pylon', 'item.obstacleType.Pole': 'Pole',
  'item.aerodromeType.0': 'Airport', 'item.aerodromeType.1': 'Glider site', 'item.aerodromeType.2': 'Airfield',
  'item.aerodromeType.3': 'International airport', 'item.aerodromeType.4': 'Military heliport',
  'item.aerodromeType.5': 'Military aerodrome', 'item.aerodromeType.6': 'Ultralight site',
  'item.aerodromeType.7': 'Heliport', 'item.aerodromeType.8': 'Closed aerodrome', 'item.aerodromeType.9': 'IFR aerodrome',
  'item.aerodromeType.10': 'Water aerodrome', 'item.aerodromeType.11': 'Landing strip', 'item.aerodromeType.12': 'Agricultural strip',
  'zone.title': 'Airspace at this height', 'zone.range': '{floor}–{ceiling} m above ground',
  'zone.rangeOpen': 'from {floor} m above ground upwards',
  'zone.lower': 'Lower limit', 'zone.upper': 'Upper limit', 'zone.here': 'At this point', 'zone.uasMax': 'Drone maximum height',
  'zone.valid': 'Valid', 'zone.permanent': 'Permanently', 'zone.active': 'Active now', 'zone.inactive': 'Not active', 'zone.becoming': 'Becoming active', 'zone.activity': 'Activation',
  'zone.unknownActivation': 'Not known', 'zone.code': 'Code', 'zone.source': 'Source',
  'zone.kind.P': 'Prohibited area (P)', 'zone.kind.R': 'Restricted area (R)', 'zone.kind.D': 'Danger area (D)',
  'zone.kind.TSA': 'Reserved area (TSA/TRA)', 'zone.kind.OTHER': 'Temporary area',
  'zone.kind.UAS_PROHIBITING': 'UAS zone: flights prohibited', 'zone.kind.UAS_RESTRICTIVE': 'UAS zone: restrictions',
  'zone.kind.UAS_ALLOWING': 'UAS zone: allowed with conditions',
  'ann.title': 'Announced flight', 'ann.time': 'Time', 'ann.maxHeight': 'Maximum height', 'ann.radius': 'Radius',
  'ann.operation': 'Operation', 'ann.art16': 'Art. 16 (club or association)',
  'ann.noContact': 'Contact details not available',
  'bar.traffic': 'Air traffic nearby',
  'app.layers': 'Map layers', 'app.locate': 'Back to my position',
  'disclaimer': 'Not for operational use – the pilot is responsible',
  'edge.out': 'out',
  'circle.hits': '{r} – touches: {list}', 'circle.clear': '{r} – no restricting areas',
  'circle.failed': '{r} – could not check the area', 'circle.landuseShort': 'residential data does not cover the whole circle',
  'circle.announcement': 'announcement', 'circle.remove': 'Remove circle',
  'about.title': 'About', 'about.privacy': 'Privacy', 'about.sources': 'Data and licences',
  'about.licence': 'Licence',
  'about.terms.traficom': 'No licence stated for this dataset · © Traficom',
  'about.terms.fintraffic': 'Free for further refining, no resale ({link}) · © Fintraffic ANS',
  'about.terms.puolustusvoimat': 'No published terms; published for aerial photographers',
  'about.terms.flyk': 'No published terms; public map data',
  'about.privacy.1': 'No accounts, no ads. The check runs on your device. The website flycheck.fi counts visits with Cloudflare Web Analytics: no cookies, no IP addresses stored, no tracking across sites. The Android and iOS apps have no analytics. FlyCheck has no user accounts and no database. The app (flycheck.fi) and the data (data.flycheck.fi) are served from Cloudflare, and the relay api.flycheck.fi forwards air traffic queries without logging them.',
  'about.privacy.2': 'Your exact position (GPS position or a point you tap) leaves the device only to two places: Open-Meteo (terrain elevation) and the air traffic relay at api.flycheck.fi (air traffic nearby, adsb.lol; the point is rounded to 0.01 degrees). The relay does not log your position and forwards to adsb.lol only the rounded point, never your IP address. Your position is never sent to Flyk. FlyCheck itself stores your position on no server, but third-party services (e.g. Open-Meteo, up to 90 days) may keep server logs with your IP address.',
  'about.privacy.3': "The background map tile server (street map: OpenFreeMap; topographic map and aerial photo: National Land Survey of Finland) sees roughly which area you are viewing on the map. The data server (data.flycheck.fi, Cloudflare) sees roughly both the area you are viewing and the area of the places you check (to about 10–15 km), including the surroundings of your GPS position, because it sends only those areas' data. Neither gets your exact position.",
  'about.privacy.4': 'Flyk announcements, reservations, area activity and temporary areas are fetched straight from Flyk without your position. The contact details of announcements are shown in the announcement details and never stored on the device.',
  'about.policy': 'Privacy policy',
  'about.privacy.5': 'Downloaded data, the latest status, the state of temporary areas and the terrain heights of the places you checked (up to 30 days) are stored only on this device (browser or app storage), so the app also works offline. Uninstalling the app or clearing its data removes them.',
  'about.provider.puolustusvoimat': 'Finnish Defence Forces (Puolustusvoimat)', 'about.provider.statfi': 'Statistics Finland',
  'about.src.traficom': 'UAS geographical zones', 'about.src.openaip': 'Airspace and aerodromes',
  'about.src.fintraffic': 'Aviation obstacles (AIP)', 'about.src.puolustusvoimat': 'Aerial photography restrictions',
  'about.src.osm': 'Built-up areas, power lines and the street map (OpenFreeMap, © OpenMapTiles)', 'about.src.mml': 'Topographic map and aerial photo', 'about.src.statfi': 'Population grid 1 km',
  'about.src.flyk': 'Flight announcements, reservations, restricted-area activity and temporary areas', 'about.src.openmeteo': 'Terrain elevation',
  'about.src.adsblol': 'Air traffic',
  'menu.title': 'Menu', 'menu.about': 'About and privacy',
  'menu.install': 'Install app',
  'menu.installIos': 'Tap Safari\'s Share button and choose Add to Home Screen.',
  'menu.installAndroid': 'Open the browser\'s ⋮ menu and choose “Install app” or “Add to Home screen”. If it says “Open in app”, FlyCheck is already installed.',
  'theme.label': 'Theme', 'theme.auto': 'Auto', 'theme.dark': 'Dark', 'theme.light': 'Light',
  'basemap.label': 'Base map', 'basemap.street': 'Street map', 'basemap.topo': 'Topographic', 'basemap.aerial': 'Aerial photo',
  'layers.group.air': 'Airspace', 'layers.group.ground': 'On the ground', 'layers.group.flights': 'Flights',
  'cat.fpv_1_5': 'FPV / multirotor ≤ 1.5 kg', 'cat.fpv_5': 'FPV / multirotor 1.5–5 kg',
  'cat.wing_fpv_1_5': 'Fixed-wing FPV ≤ 1.5 kg', 'cat.wing_fpv_5': 'Fixed-wing FPV 1.5–5 kg',
  'cat.rc_1_5': 'RC model / helicopter ≤ 1.5 kg', 'cat.rc_10': 'RC model / helicopter 1.5–10 kg',
  'cat.free_1': 'Free flight ≤ 1 kg', 'cat.line_3': 'Control line ≤ 3 kg', 'cat.rocket_1': 'Model rocket ≤ 1 kg',
  'cat.a1_c0': 'Open A1 · C0 / < 250 g', 'cat.a1_c1': 'Open A1 · C1', 'cat.a2_c2': 'Open A2 · C2',
  'cat.a3_c3': 'Open A3 · C3 / C4 / < 25 kg',
  'short.fpv_1_5': 'FPV ≤1.5', 'short.fpv_5': 'FPV 1.5–5', 'short.wing_fpv_1_5': 'Wing FPV ≤1.5',
  'short.wing_fpv_5': 'Wing FPV 1.5–5', 'short.rc_1_5': 'RC ≤1.5', 'short.rc_10': 'RC 1.5–10',
  'short.free_1': 'Free ≤1', 'short.line_3': 'Line ≤3', 'short.rocket_1': 'Rocket ≤1',
  'short.a1_c0': 'A1 C0', 'short.a1_c1': 'A1 C1', 'short.a2_c2': 'A2', 'short.a3_c3': 'A3',
}

export const CATALOGUES: Record<Lang, Cat> = { fi: FI, en: EN }

/** fi for Finnish devices (fi, fi-FI), en for everything else (sv-FI included); a stored choice wins. */
export function detectLang(navLang: string | undefined | null, stored?: string | null): Lang {
  if (stored === 'fi' || stored === 'en') return stored
  return /^fi(\b|$)/i.test(navLang ?? '') ? 'fi' : 'en'
}

function readStored(): string | null {
  try { return localStorage.getItem(LANG_KEY) } catch { return null }
}
const initial = (): Lang =>
  detectLang(typeof navigator === 'undefined' ? '' : navigator.language, readStored())

export const lang = writable<Lang>(initial())

// <html lang> follows the choice (screen readers, hyphenation, translation prompts)
if (typeof document !== 'undefined') lang.subscribe((l) => { document.documentElement.lang = l })

/** The user's choice: switches every string at once and is remembered. */
export function setLang(l: Lang): void {
  lang.set(l)
  try { localStorage.setItem(LANG_KEY, l) } catch { /* choice lasts for this session only */ }
}

export function t(key: string, params: Record<string, string | number> = {}, l: Lang = get(lang)): string {
  const s = CATALOGUES[l][key] ?? FI[key] ?? key
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
}

/** Reactive translator for components: `{$T('key', {n: 1})}`. */
export const T = derived(lang, (l) => (key: string, params: Record<string, string | number> = {}) => t(key, params, l))

/** Category label: the engine's Finnish label for fi (identical to today), the catalogue for en. */
export function categoryLabel(id: string, fallback: string, l: Lang = get(lang)): string {
  return l === 'fi' ? fallback : (EN[`cat.${id}`] ?? fallback)
}
export const categoryShort = (id: string, fallback: string, l: Lang = get(lang)): string =>
  CATALOGUES[l][`short.${id}`] ?? fallback

/** One reason in `l`: engine renderer for codes; the given text when no (known) code. */
export function reasonText(code: ReasonCode | null | undefined, fallback: string, l: Lang = get(lang)): string {
  if (!code) return fallback
  try {
    return render(code as Reason, l)
  } catch {
    return fallback
  }
}

/** Strings paired with optional parallel codes → rendered in `l`. */
export function reasonTexts(texts: string[], codes: ReasonCode[] | undefined, l: Lang = get(lang)): string[] {
  return texts.map((s, i) => reasonText(codes?.[i], s, l))
}
