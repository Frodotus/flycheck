"""Structured verdict reasons: a stable code plus raw params, rendered to text per language.

Params hold raw values (names, metres, kg, ISO timestamps); the renderer does all number and
date formatting. Params are JSON-serialisable (str, int, float, bool, None, list[str]).

Conventions: `kind` always means an AreaKind; land-use kinds are `land_kind`. Params never hold
pre-composed display text. Time convention: timestamps are UTC, seconds precision, "Z" suffix
(e.g. "2026-12-08T08:00:00Z"); renderers convert to Europe/Helsinki for display.

Codes (one per reason the rules produce; params in brackets):
  not_allowed [rule_set, aircraft, subcategory, uas_class]  profile not allowed here (generic);
                                           rule_set: "sil16" | "open"; the renderer composes the label
  a3_dense                                 A3 in a dense cell
  a3_landuse_inside [land_kind, name]      A3, inside a residential/etc. area
  a3_landuse_near [land_kind, name, distance_m] A3, within 150 m of such an area
  landuse_missing                          A3, land-use data missing: check the 150 m distance yourself
  weight_over [mass_kg, limit_kg, dense]
  temp_unreadable_area [name]              active temporary area we could not read
  temp_becoming [name, start]              temporary area about to activate (start: UTC "YYYY-MM-DDTHH:MM:SSZ" or None)
  ctr_info [name]
  terrain_missing [name]
  tsa_becoming [name]
  uas_raised_floor [kind, name, floor_m, max_m]  kind: UAS_RESTRICTIVE | UAS_PROHIBITING
  prohibited, temp_unknown, temp_r, temp_d, temp_other, r_unknown, r_becoming, r_area, d_area [name]
  r_inactive [name, activity] (TS engine only: Flyk airspaces feed)
  tsa_floor [name, floor_m, max_m]
  rmz, uas_restrictive, uas_prohibiting, uas_allowing [name]
  unknown_area [kind, name]               kind: AreaKind

  temp_unreadable_list [names]
  aerial_photo [name]
  aerodrome_near [icao (str|None), name, distance_m]
  stale_source [source]
  density_unknown, dense, sparse
  vlos_exception_note, a2_note, a3_note
"""
import json
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo

_HELSINKI = ZoneInfo("Europe/Helsinki")


@dataclass(frozen=True)
class Reason:
    code: str
    params: dict = field(default_factory=dict)

    def __hash__(self) -> int:
        return hash((self.code, json.dumps(self.params, sort_keys=True)))

    def to_json(self) -> dict:
        return {"code": self.code, "params": dict(self.params)}


def _kg(x: float) -> str:
    """Finnish number, no trailing zeros: 2.0 -> "2", 1.5 -> "1,5"."""
    return f"{x:.2f}".rstrip("0").rstrip(".").replace(".", ",")


def _dist(m: float) -> str:
    return f"{m:.0f} m" if round(m) < 1000 else f"{m / 1000:.1f} km".replace(".", ",")


def _m(x: float) -> str:
    return f"{x:.0f}"


_LANDUSE_FI = {"residential": "Asuinalue", "commercial": "Liikealue",
               "industrial": "Teollisuusalue", "recreational": "Virkistysalue"}


def _landuse(p: dict) -> str:
    return _LANDUSE_FI.get(p["land_kind"], "Asuinalue") + (f" {p['name']}" if p.get("name") else "")


def _aerodrome(p: dict) -> str:
    return f"{p['icao']} {p['name']}" if p.get("icao") else p["name"]


def _label_fi(p: dict) -> str:
    if p["rule_set"] == "sil16":
        return f"SIL16 · {p['aircraft']}"
    return f"Avoin {p['subcategory']} · {p['uas_class']}"


def _label_en(p: dict) -> str:
    if p["rule_set"] == "sil16":
        return f"SIL16 · {p['aircraft']}"
    return f"Open {p['subcategory']} · {p['uas_class']}"


def _uas_name(p: dict) -> str:
    return f"{'Rajoittava' if p['kind'] == 'UAS_RESTRICTIVE' else 'Kieltävä'} UAS-vyöhyke {p['name']}"


def _uas(p: dict) -> str:
    if p["kind"] == "UAS_RESTRICTIVE":
        return f"{_uas_name(p)} – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää"
    return _uas_name(p)


def _becoming(p: dict) -> str:
    when = ""
    if p.get("start"):
        when = f" {datetime.fromisoformat(p['start']).astimezone(_HELSINKI):%-d.%-m. %H:%M}"
    return f"Väliaikainen alue {p['name']} aktivoitumassa{when}"


_FI = {
    "not_allowed": lambda p: f"Ei sallittu tällä alueella ({_label_fi(p)})",
    "a3_dense": lambda p: ("A3 ei sallittu tiheästi asutulla alueella – "
                           "vähintään 150 m asuin-, liike-, teollisuus- ja virkistysalueista"),
    "a3_landuse_inside": lambda p: f"{_landuse(p)} – olet alueella, A3 vaatii 150 m etäisyyden",
    "a3_landuse_near": lambda p: f"{_landuse(p)} {_dist(p['distance_m'])} – A3 vaatii 150 m etäisyyden",
    "weight_over": lambda p: (f"Paino {_kg(p['mass_kg'])} kg ylittää sallitun {_kg(p['limit_kg'])} kg "
                              f"({'tiheästi asuttu' if p['dense'] else 'haja-asutusalue'})"),
    "temp_unreadable_area": lambda p: f"Väliaikainen alue {p['name']} – aluetta ei voitu lukea, tarkista NOTAM",
    "temp_becoming": _becoming,
    "ctr_info": lambda p: f"{p['name']} – noudata UAS-vyöhykkeen ehtoja",
    "terrain_missing": lambda p: f"Maaston korkeus puuttuu – {p['name']}",
    "tsa_becoming": lambda p: f"TSA {p['name']} aktivoitumassa – tarkista ennen lentoa",
    "uas_raised_floor": lambda p: f"{_uas_name(p)} – alaraja {_m(p['floor_m'])} m, max {_m(p['max_m'])} m",
    "prohibited": lambda p: f"Kieltoalue {p['name']}",
    "temp_unknown": lambda p: f"Väliaikainen alue {p['name']} – aktiivisuus ei tiedossa, tarkista NOTAM",
    "temp_r": lambda p: f"Väliaikainen rajoitusalue {p['name']}",
    "temp_d": lambda p: f"Väliaikainen vaara-alue {p['name']} – ei rajoita lennättämistä",
    "temp_other": lambda p: f"Väliaikainen alue {p['name']} – tarkista NOTAM",
    "r_unknown": lambda p: f"Rajoitusalue {p['name']} – tarkista aktivointi (NOTAM)",
    "r_inactive": lambda p: f"Rajoitusalue {p['name']} ei ole nyt aktiivinen",
    "r_becoming": lambda p: f"Rajoitusalue {p['name']} aktivoitumassa – tarkista ennen lentoa",
    "r_area": lambda p: f"Rajoitusalue {p['name']}",
    "d_area": lambda p: f"Vaara-alue {p['name']} – ei rajoita lennättämistä",
    "tsa_floor": lambda p: f"TSA {p['name']} alaraja {_m(p['floor_m'])} m – max {_m(p['max_m'])} m",
    "rmz": lambda p: f"RMZ {p['name']} – aktiivista liikennettä, erityistä varovaisuutta",
    "uas_restrictive": lambda p: _uas({**p, "kind": "UAS_RESTRICTIVE"}),
    "uas_prohibiting": lambda p: _uas({**p, "kind": "UAS_PROHIBITING"}),
    "uas_allowing": lambda p: f"Salliva UAS-vyöhyke {p['name']} – noudata kentän sääntöjä",
    "unknown_area": lambda p: f"{p['kind']} {p['name']}",
    "temp_unreadable_list": lambda p: (f"Väliaikaisia alueita ei voitu lukea: "
                                       f"{', '.join(p['names'])} – tarkista NOTAM"),
    "aerial_photo": lambda p: (f"Ilmakuvausrajoitusalue {p['name']} – "
                               "älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)"),
    "aerodrome_near": lambda p: f"Lentopaikka {_aerodrome(p)} {_dist(p['distance_m'])}",
    "stale_source": lambda p: f"Tieto puuttuu tai vanhentunut: {p['source']}",
    "density_unknown": lambda p: "Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja",
    "dense": lambda p: "Tiheästi asuttu (asukastiheyden perusteella)",
    "sparse": lambda p: "Haja-asutusalue (asukastiheyden perusteella)",
    "vlos_exception_note": lambda p: "VLOS-poikkeus: FPV ilman tarkkailijaa enintään 50 m",
    "a2_note": lambda p: "A2: vähintään 30 m sivullisiin ihmisiin (hidas tila 5 m)",
    "landuse_missing": lambda p: "Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse",
    "a3_note": lambda p: "A3: pidä 150 m etäisyys asuin-, liike-, teollisuus- ja virkistysalueisiin",
}

def _kg_en(x: float) -> str:
    return _kg(x).replace(",", ".")


def _dist_en(m: float) -> str:
    return _dist(m).replace(",", ".")


_LANDUSE_EN = {"residential": "Residential area", "commercial": "Commercial area",
               "industrial": "Industrial area", "recreational": "Recreational area"}
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _landuse_en(p: dict) -> str:
    return _LANDUSE_EN.get(p["land_kind"], "Residential area") + (f" {p['name']}" if p.get("name") else "")


def _uas_name_en(p: dict) -> str:
    return f"{'Restrictive' if p['kind'] == 'UAS_RESTRICTIVE' else 'Prohibiting'} UAS geographical zone {p['name']}"


def _uas_en(p: dict) -> str:
    if p["kind"] == "UAS_RESTRICTIVE":
        return f"{_uas_name_en(p)} – not without permission; with permission or under the zone's conditions you can fly"
    return _uas_name_en(p)


def _becoming_en(p: dict) -> str:
    when = ""
    if p.get("start"):
        t = datetime.fromisoformat(p["start"]).astimezone(_HELSINKI)
        when = f" {t.day} {_MONTHS[t.month - 1]} {t:%H:%M} (Finnish time)"
    return f"Temporary area {p['name']} activating{when}"


_EN = {
    "not_allowed": lambda p: f"Not allowed in this area ({_label_en(p)})",
    "a3_dense": lambda p: ("A3 not allowed in a densely populated area – "
                           "at least 150 m from residential, commercial, industrial and recreational areas"),
    "a3_landuse_inside": lambda p: f"{_landuse_en(p)} – you are inside it, A3 needs 150 m distance",
    "a3_landuse_near": lambda p: f"{_landuse_en(p)} {_dist_en(p['distance_m'])} – A3 needs 150 m distance",
    "weight_over": lambda p: (f"Weight {_kg_en(p['mass_kg'])} kg exceeds the {_kg_en(p['limit_kg'])} kg limit "
                              f"({'densely populated' if p['dense'] else 'sparsely populated'})"),
    "temp_unreadable_area": lambda p: f"Temporary area {p['name']} – could not be read, check NOTAM",
    "temp_becoming": _becoming_en,
    "ctr_info": lambda p: f"{p['name']} – follow the UAS geographical zone conditions",
    "terrain_missing": lambda p: f"Terrain elevation missing – {p['name']}",
    "tsa_becoming": lambda p: f"TSA {p['name']} activating – check before flight",
    "uas_raised_floor": lambda p: f"{_uas_name_en(p)} – floor {_m(p['floor_m'])} m, max {_m(p['max_m'])} m",
    "prohibited": lambda p: f"Prohibited area {p['name']}",
    "temp_unknown": lambda p: f"Temporary area {p['name']} – activity unknown, check NOTAM",
    "temp_r": lambda p: f"Temporary restricted area {p['name']}",
    "temp_d": lambda p: f"Temporary danger area {p['name']} – does not restrict flying",
    "temp_other": lambda p: f"Temporary area {p['name']} – check NOTAM",
    "r_unknown": lambda p: f"Restricted area {p['name']} – check activation (NOTAM)",
    "r_inactive": lambda p: f"Restricted area {p['name']} is not active now",
    "r_becoming": lambda p: f"Restricted area {p['name']} becoming active – check before flying",
    "r_area": lambda p: f"Restricted area {p['name']}",
    "d_area": lambda p: f"Danger area {p['name']} – does not restrict flying",
    "tsa_floor": lambda p: f"TSA {p['name']} floor {_m(p['floor_m'])} m – max {_m(p['max_m'])} m",
    "rmz": lambda p: f"RMZ {p['name']} – active traffic, extra caution",
    "uas_restrictive": lambda p: _uas_en({**p, "kind": "UAS_RESTRICTIVE"}),
    "uas_prohibiting": lambda p: _uas_en({**p, "kind": "UAS_PROHIBITING"}),
    "uas_allowing": lambda p: f"Permissive UAS geographical zone {p['name']} – follow the aerodrome's rules",
    "unknown_area": lambda p: f"{p['kind']} {p['name']}",
    "temp_unreadable_list": lambda p: (f"Temporary areas could not be read: "
                                       f"{', '.join(p['names'])} – check NOTAM"),
    "aerial_photo": lambda p: (f"Aerial photography restricted area {p['name']} – "
                               "no photos or recording without Finnish Defence Forces permission (FPV recording too)"),
    "aerodrome_near": lambda p: f"Aerodrome {_aerodrome(p)} {_dist_en(p['distance_m'])}",
    "stale_source": lambda p: f"Data missing or outdated: {p['source']}",
    "density_unknown": lambda p: "Population density unknown – using the densely populated limits",
    "dense": lambda p: "Densely populated (based on population density)",
    "sparse": lambda p: "Sparsely populated (based on population density)",
    "vlos_exception_note": lambda p: "VLOS exception: FPV without an observer, max 50 m",
    "a2_note": lambda p: "A2: at least 30 m from uninvolved people (5 m in slow mode)",
    "landuse_missing": lambda p: "Built-up area data missing – check the 150 m distance yourself",
    "a3_note": lambda p: "A3: keep 150 m from residential, commercial, industrial and recreational areas",
}

CODES: frozenset[str] = frozenset(_FI)
_RENDERERS = {"fi": _FI, "en": _EN}


def render(reason: Reason, lang: str = "fi") -> str:
    if lang not in _RENDERERS:
        raise ValueError(f"unsupported language: {lang}")
    return _RENDERERS[lang][reason.code](reason.params)


def edge_label(edge, lang: str = "fi") -> str:
    """Display name of a nearest_edges Edge: LANDUSE edges carry codes (area name + land_kind),
    rendered like the a3_landuse reasons ("Asuinalue Väinölä"); zone edges are their name."""
    if lang not in _RENDERERS:
        raise ValueError(f"unsupported language: {lang}")
    if edge.kind != "LANDUSE":
        return edge.name
    p = {"land_kind": edge.land_kind, "name": edge.name}
    return _landuse(p) if lang == "fi" else _landuse_en(p)
