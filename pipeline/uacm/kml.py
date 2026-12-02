"""Parse one UA Control Map KMZ/KML snapshot into plain observations.

Folder classification is pattern based (folder names drift over time, e.g.
"Archive Geos (May 2026-Aug 2026"), and area semantics come from the
resolved KML style colour + name rather than hard-coded placemark lists.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date

from lxml import etree

Q = 5  # coordinate decimals kept (~1 m)


@dataclass(slots=True)
class UnitObs:
    side: str  # 'ru' | 'ua'
    name: str
    number: str | None  # military unit number (в/ч), normalized
    lon: float
    lat: float
    desc: str


@dataclass(slots=True)
class GeoObs:
    day: date
    side: str  # 'ru' | 'ua'
    lon: float
    lat: float
    desc: str


@dataclass(slots=True)
class Style:
    line: str | None = None  # '#rrggbb'
    line_opacity: float = 1.0
    width: float = 1.0
    fill: str | None = None
    fill_opacity: float = 0.0

    def key(self) -> tuple:
        return (self.line, round(self.line_opacity, 2), round(self.width, 1),
                self.fill, round(self.fill_opacity, 2))


@dataclass(slots=True)
class AreaFeature:
    group: str  # 'area' | 'frontline' | 'fortification'
    name: str
    side: str  # 'ru' | 'ua' | 'other'
    style: Style
    geometry: dict  # GeoJSON geometry


@dataclass
class Snapshot:
    units: list[UnitObs] = field(default_factory=list)
    geos: list[GeoObs] = field(default_factory=list)
    areas: list[AreaFeature] = field(default_factory=list)
    unknown_folders: set[str] = field(default_factory=set)


# --- folder classification ------------------------------------------------

def classify_folder(name: str) -> str | None:
    n = norm_space(name).lower()
    if "unit position" in n:
        if n.startswith("russian"):
            return "units_ru"
        if n.startswith("ukrain"):
            return "units_ua"
    if "geoloc" in n or re.search(r"\bgeos?\b", n):
        return "geos"
    if n.startswith("frontline"):
        return "frontline"
    if "important areas" in n:
        return "areas"
    if n.startswith("fortification"):
        return "fortifications"
    return None


# --- helpers ---------------------------------------------------------------

_WS = re.compile(r"\s+")


def norm_space(s: str | None) -> str:
    return _WS.sub(" ", (s or "").replace("\xa0", " ")).strip()


def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _child(el, name):
    for c in el:
        if _local(c.tag) == name:
            return c
    return None


def _children(el, name):
    return [c for c in el if _local(c.tag) == name]


def _text(el, name) -> str:
    c = _child(el, name)
    return (c.text or "") if c is not None else ""


def _ext(pm) -> dict[str, str]:
    out: dict[str, str] = {}
    ed = _child(pm, "ExtendedData")
    if ed is None:
        return out
    for d in _children(ed, "Data"):
        out[norm_space(d.get("name"))] = (_text(d, "value") or "").strip()
    return out


def _coords(text: str) -> list[list[float]]:
    pts = []
    for tok in text.split():
        parts = tok.split(",")
        if len(parts) >= 2:
            try:
                pts.append([round(float(parts[0]), Q), round(float(parts[1]), Q)])
            except ValueError:
                continue
    return pts


def _geom(el) -> dict | None:
    """Convert a KML geometry element to GeoJSON (flattening MultiGeometry)."""
    t = _local(el.tag)
    if t == "Point":
        c = _coords(_text(el, "coordinates"))
        return {"type": "Point", "coordinates": c[0]} if c else None
    if t == "LineString":
        c = _coords(_text(el, "coordinates"))
        return {"type": "LineString", "coordinates": c} if len(c) >= 2 else None
    if t == "Polygon":
        rings = []
        for bname in ("outerBoundaryIs", "innerBoundaryIs"):
            for b in _children(el, bname):
                lr = _child(b, "LinearRing")
                if lr is not None:
                    c = _coords(_text(lr, "coordinates"))
                    if len(c) >= 4:
                        rings.append(c)
        return {"type": "Polygon", "coordinates": rings} if rings else None
    if t == "MultiGeometry":
        polys, lines, points = [], [], []
        for c in el:
            g = _geom(c)
            if g is None:
                continue
            {"Polygon": polys, "LineString": lines, "Point": points}.get(g["type"], []).append(g["coordinates"])
            if g["type"] == "MultiPolygon":
                polys.extend(g["coordinates"])
            elif g["type"] == "MultiLineString":
                lines.extend(g["coordinates"])
        if polys:
            return {"type": "MultiPolygon", "coordinates": polys}
        if lines:
            return {"type": "MultiLineString", "coordinates": lines}
        if points:
            return {"type": "Point", "coordinates": points[0]}
        return None
    return None


def _placemark_geom(pm) -> dict | None:
    for c in pm:
        if _local(c.tag) in ("Point", "LineString", "Polygon", "MultiGeometry"):
            return _geom(c)
    return None


def _kml_color(abgr: str) -> tuple[str, float]:
    abgr = abgr.strip().lstrip("#")
    if len(abgr) != 8:
        return "#000000", 1.0
    a, b, g, r = abgr[0:2], abgr[2:4], abgr[4:6], abgr[6:8]
    return f"#{r}{g}{b}".lower(), round(int(a, 16) / 255, 2)


def _parse_styles(doc) -> dict[str, Style]:
    styles: dict[str, Style] = {}
    for st in doc.iter("{*}Style"):
        sid = st.get("id")
        if not sid:
            continue
        s = Style()
        ls = _child(st, "LineStyle")
        if ls is not None:
            if _child(ls, "color") is not None:
                s.line, s.line_opacity = _kml_color(_text(ls, "color"))
            try:
                s.width = float(_text(ls, "width") or 1)
            except ValueError:
                pass
        ps = _child(st, "PolyStyle")
        if ps is not None:
            if _child(ps, "color") is not None:
                s.fill, s.fill_opacity = _kml_color(_text(ps, "color"))
            if _text(ps, "fill").strip() == "0":
                s.fill_opacity = 0.0
        styles["#" + sid] = s
    for sm in doc.iter("{*}StyleMap"):
        sid = sm.get("id")
        for pair in _children(sm, "Pair"):
            if _text(pair, "key").strip() == "normal":
                target = _text(pair, "styleUrl").strip()
                if target in styles:
                    styles["#" + sid] = styles[target]
    return styles


# Colour families used by the source map. RU-held: reds; UA gains: blue/yellow.
_RU_COLORS = {"#a52714", "#880e4f", "#c2185b", "#e65100", "#ff5252"}
_UA_COLORS = {"#01579b", "#0288d1", "#ffd600", "#1a237e", "#3949ab"}


def area_side(name: str, style: Style) -> str:
    n = name.lower()
    if n.startswith("russian"):
        return "ru"
    if n.startswith("ukrain"):
        return "ua"
    color = style.fill or style.line
    if color in _RU_COLORS:
        return "ru"
    if color in _UA_COLORS:
        return "ua"
    return "other"


# --- geolocations ------------------------------------------------------------

GEO_NAME_RE = re.compile(
    r"\[\s*(\d{1,2})\s*/\s*(\d{1,2})\s*(?:/\s*(\d{1,2})\s*)?\]\s*(ru|ua)?", re.I)


def _safe_date(y: int, m: int, d: int) -> date | None:
    try:
        return date(y, m, d)
    except ValueError:
        return None


def parse_geo_name(name: str, ref: date | None = None) -> tuple[date, str | None] | None:
    """Parse the date prefix of a geolocation name.

    Formats changed over time: '[dd/mm]' (2022), '[dd/mm/yy]' (early 2023),
    '[yy/mm/dd]' (since 2023-09). For ambiguous cases pick the candidate that is
    <= the snapshot day ``ref`` and closest to it. Placeholders like
    '[XX/12/22]' and '#REF!' are rejected.
    """
    m = GEO_NAME_RE.search(name)
    if not m:
        return None
    a, b = int(m.group(1)), int(m.group(2))
    c = int(m.group(3)) if m.group(3) else None
    ref = ref or date.today()
    if c is None:  # dd/mm without year -> most recent such date not after ref
        cands = [_safe_date(ref.year - k, b, a) for k in (0, 1)]
    else:
        cands = [_safe_date(2000 + a, b, c), _safe_date(2000 + c, b, a)]  # yy/mm/dd, dd/mm/yy
    cands = [d for d in cands if d and d <= ref and d.year >= 2014]
    if not cands:
        return None
    side = m.group(4).lower() if m.group(4) else None
    return max(cands), side


# --- unit numbers --------------------------------------------------------------

_NUM_KEY_RE = re.compile(r"(unit\s*number|в/ч|в\\ч|military\s*unit)", re.I)
_NUM_VAL_RE = re.compile(r"(?<![\w])([A-ZА-ЯІЇЄ]?\s?\d{4,5})(?!\d)", re.I)
_CYR2LAT = str.maketrans("АВЕКМНОРСТХ", "ABEKMHOPCTX")


_VCH_TEXT_RE = re.compile(r"в\s*/\s*ч\s*:?\s*([A-ZА-Я]?\s?\d{4,5})", re.I)


def _norm_number(v: str) -> str:
    return v.replace(" ", "").upper().translate(_CYR2LAT)


def unit_number(ext: dict[str, str], desc_html: str = "") -> str | None:
    """Structured field (since 2024-09) or free-text 'в/ч NNNNN' in descriptions."""
    for k, v in ext.items():
        if _NUM_KEY_RE.search(k) and v:
            m = _NUM_VAL_RE.search(v)
            if m:
                return _norm_number(m.group(1))
    for text in (*ext.values(), desc_html):
        m = _VCH_TEXT_RE.search(text or "")
        if m:
            return _norm_number(m.group(1))
    return None


def representative_point(geom: dict) -> tuple[float, float] | None:
    """Point for point geoms, vertex-average of the outer ring for (multi)polygons."""
    t, c = geom["type"], geom["coordinates"]
    if t == "Point":
        return c[0], c[1]
    ring = c[0] if t == "Polygon" else c[0][0] if t == "MultiPolygon" else None
    if not ring:
        return None
    pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    return (round(sum(p[0] for p in pts) / len(pts), Q), round(sum(p[1] for p in pts) / len(pts), Q))


# --- main entry ----------------------------------------------------------------

def read_kml_bytes(kmz: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(kmz)) as zf:
        name = next((n for n in zf.namelist() if n.lower().endswith(".kml")), None)
        if name is None:
            raise ValueError("no .kml in kmz")
        return zf.read(name)


FORT_RE = re.compile(r"trench|tank\s*ditch|dragon\s*teeth|dragonteeth|fortification", re.I)


def parse_kml(kml: bytes, snap_day: date | None = None) -> Snapshot:
    root = etree.fromstring(kml, parser=etree.XMLParser(huge_tree=True, recover=True))
    doc = next(root.iter("{*}Document"), root)
    styles = _parse_styles(doc)
    snap = Snapshot()

    for folder in _children(doc, "Folder"):
        fname = norm_space(_text(folder, "name"))
        kind = classify_folder(fname)
        if kind is None:
            snap.unknown_folders.add(fname)
            continue
        for pm in folder.iter("{*}Placemark"):
            name = norm_space(_text(pm, "name"))
            geom = _placemark_geom(pm)
            if geom is None:
                continue
            ext = _ext(pm)

            if kind in ("units_ru", "units_ua"):
                if geom["type"] != "Point" or not name:
                    continue
                lon, lat = geom["coordinates"]
                snap.units.append(UnitObs(
                    side=kind[-2:], name=name, number=unit_number(ext, _text(pm, "description")),
                    lon=lon, lat=lat, desc=ext.get("description", "") or ext.get("Description", ""),
                ))

            elif kind == "geos":
                pt = representative_point(geom)  # early geos (2022-23) are polygons
                if pt is None:
                    continue
                parsed = parse_geo_name(name, snap_day)
                if parsed is None:
                    continue
                day, side = parsed
                code = (ext.get("code") or "").strip().lower()
                side = code if code in ("ru", "ua") else side
                if side not in ("ru", "ua"):
                    continue
                desc = ext.get("Description") or ext.get("description") or ""
                if not desc:
                    desc = re.sub(r"<br\s*/?>", "\n", _text(pm, "description"))
                lon, lat = pt
                snap.geos.append(GeoObs(day=day, side=side, lon=lon, lat=lat, desc=desc.strip()))

            else:  # areas / frontline
                if geom["type"] == "Point":
                    continue
                style = styles.get(_text(pm, "styleUrl").strip(), Style())
                group = ("frontline" if kind == "frontline"
                         else "fortification" if kind == "fortifications" or FORT_RE.search(name)
                         else "area")
                side = "other" if group == "frontline" else area_side(name, style)
                snap.areas.append(AreaFeature(group=group, name=name, side=side, style=style, geometry=geom))
    return snap
