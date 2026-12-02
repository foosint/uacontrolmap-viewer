"""Static reference data (data/static/): country clip polygon, oblast border lines and labels.

Source: geoBoundaries gbOpen (https://www.geoboundaries.org), which for UKR/RUS is derived from
OpenStreetMap (Wambacher) and licensed ODbL 1.0 (checked from the API's boundaryLicense field).
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import requests
from shapely.geometry import MultiLineString, Point, box, mapping, shape
from shapely.ops import linemerge, unary_union

from .build import _dump, _load

API = "https://www.geoboundaries.org/api/current/gbOpen/{iso}/{lvl}/"
# The theatre is in the west of Russia: keep only what lies west of this longitude so the
# lines file stays small.
RU_MAX_LON = 60.0
UA_TOL, RU_TOL = 0.002, 0.005
CRIMEA_PT = Point(34.1, 44.95)


def _fetch(iso: str, lvl: str) -> tuple[dict, dict]:
    meta = requests.get(API.format(iso=iso, lvl=lvl), timeout=60).json()
    gj = requests.get(meta["simplifiedGeometryGeoJSON"], timeout=120).json()
    return meta, gj


def _round(coords, nd=5):
    if isinstance(coords[0], (int, float)):
        return [round(c, nd) for c in coords[:2]]
    return [_round(c, nd) for c in coords]


def _name(props: dict) -> str:
    return props.get("shapeName") or props.get("shapeNameEn") or props.get("name") or ""


def border_lines(polys: list, tol: float):
    """Dissolve polygon boundaries into lines so every shared edge appears exactly once."""
    merged = unary_union([p.boundary for p in polys])
    if merged.geom_type == "LineString":
        merged = MultiLineString([merged])
    merged = linemerge(merged)
    return merged.simplify(tol, preserve_topology=False)


def line_features(geom, country: str) -> list[dict]:
    lines = [geom] if geom.geom_type == "LineString" else list(geom.geoms)
    return [
        {"type": "Feature", "properties": {"country": country},
         "geometry": {"type": "LineString", "coordinates": _round(list(ln.coords))}}
        for ln in lines if not ln.is_empty and len(ln.coords) >= 2
    ]


def build_static(root: Path) -> dict:
    out = root / "data" / "static"
    ua_meta, ua0 = _fetch("UKR", "ADM0")
    ru_meta, _ = _fetch("RUS", "ADM0")  # provenance only
    ua1_meta, ua1 = _fetch("UKR", "ADM1")
    ru1_meta, ru1 = _fetch("RUS", "ADM1")

    ua_poly = unary_union([shape(f["geometry"]).buffer(0) for f in ua0["features"]])
    if not ua_poly.contains(CRIMEA_PT):  # de jure Ukraine includes Crimea
        crimea = [shape(f["geometry"]).buffer(0) for f in ua1["features"]
                  if any(k in _name(f["properties"]).lower() for k in ("crim", "sevastopol"))]
        ua_poly = unary_union([ua_poly, *crimea])
        if not ua_poly.contains(CRIMEA_PT):
            raise RuntimeError("Crimea is not inside the Ukraine polygon")
    ua_poly = ua_poly.simplify(0.01, preserve_topology=True)
    g = mapping(ua_poly)
    _dump(out / "ukraine.json", {"type": "Feature", "properties": {"country": "UA"},
                                 "geometry": {"type": g["type"], "coordinates": _round(g["coordinates"], 4)}})

    west = box(-180, 0, RU_MAX_LON, 90)
    feats: list[dict] = []
    labels: list[dict] = []
    for fc, country, tol in ((ua1, "UA", UA_TOL), (ru1, "RU", RU_TOL)):
        polys = []
        for f in fc["features"]:
            geom = shape(f["geometry"]).buffer(0)
            if country == "RU":
                geom = geom.intersection(west)
                if geom.is_empty:
                    continue
            polys.append(geom)
            rp = geom.representative_point()
            labels.append({"type": "Feature", "properties": {"name": _name(f["properties"]), "country": country},
                           "geometry": {"type": "Point", "coordinates": [round(rp.x, 4), round(rp.y, 4)]}})
        feats += line_features(border_lines(polys, tol), country)
    _dump(out / "oblast_lines.json", {"type": "FeatureCollection", "features": feats})
    _dump(out / "oblast_labels.json", {"type": "FeatureCollection", "features": labels})

    lic = ua_meta["boundaryLicense"]
    text = (
        "Reference layers (data/static/)\n\n"
        "Country polygon and oblast/region borders: geoBoundaries gbOpen "
        "(https://www.geoboundaries.org; Runfola et al. 2020, PLoS ONE), datasets UKR ADM0/ADM1 and RUS ADM1.\n"
        f"Licence reported by the geoBoundaries API: {lic} (source: {ua_meta['boundarySource']}, "
        f"{ua_meta['licenseSource']}).\n"
        "Attribution: Boundaries (c) OpenStreetMap contributors via geoBoundaries, ODbL 1.0.\n"
        "Russia is clipped to west of 60 deg E; lines are simplified and shared borders dissolved.\n\n"
        "Rivers and railways are rendered from OpenFreeMap / OpenMapTiles vector tiles "
        "(c) OpenMapTiles (c) OpenStreetMap contributors; no data is stored here.\n"
    )
    out.mkdir(parents=True, exist_ok=True)
    (out / "ATTRIBUTION.txt").write_text(text, encoding="utf-8")
    info = {
        "source": "geoBoundaries gbOpen", "license": lic,
        "datasets": [m["boundaryID"] for m in (ua_meta, ru_meta, ua1_meta, ru1_meta)],
    }
    mpath = root / "data" / "manifest.json"
    man = _load(mpath, {})
    man["static"] = info
    _dump(mpath, man)
    return {p.name: p.stat().st_size for p in out.iterdir()}


def ensure_static(root: Path) -> None:
    out = root / "data" / "static"
    need = ["ukraine.json", "oblast_lines.json", "oblast_labels.json", "ATTRIBUTION.txt"]
    if all((out / n).exists() for n in need):
        return
    try:
        print("static:", build_static(root))
    except Exception as e:  # reference layers are optional; never fail the data update
        print("static build failed:", e)
