"""Fortification lines (data/forts/): anti-tank ditches, dragon's teeth, barbed wire.

Source: https://github.com/playframap/playframap.github.io (by @Playfra0), three GeoJSON files in the
repository root (ditches.geojson, teeth.geojson, wire.geojson; MultiLineStrings, no attributes we use).
The repository has no licence file; the data is credited to its author in the viewer.

Update check: the latest commit touching each file (GitHub API) is compared with the commit recorded
in state/forts.json; only changed files are downloaded (from that exact commit) and re-encoded.
Output per type: one FeatureCollection with a single MultiLineString (z dropped, ~1 m precision,
lightly simplified) -- static data, the same for every map day.
"""

from __future__ import annotations

import os
from pathlib import Path

import requests
from shapely.geometry import LineString

from .build import _dump, _load

REPO = "playframap/playframap.github.io"
BRANCH = "main"
FILES = {"ditches": "ditches.geojson", "teeth": "teeth.geojson", "wire": "wire.geojson"}
ND = 5  # decimals: ~1 m
SIMPLIFY = 0.000008  # degrees, ~0.6-0.9 m: removes redundant digitising vertices only


def _headers(auth: bool = True) -> dict:
    h = {"Accept": "application/vnd.github+json", "User-Agent": "uacm-pipeline"}
    tok = os.environ.get("GITHUB_TOKEN") if auth else None
    if tok:
        h["Authorization"] = f"Bearer {tok}"
    return h


def latest_commit(path: str) -> tuple[str, str]:
    """(sha, ISO commit date) of the latest commit on BRANCH that touched `path`."""
    url, params = f"https://api.github.com/repos/{REPO}/commits", {"path": path, "sha": BRANCH, "per_page": 1}
    r = requests.get(url, params=params, headers=_headers(), timeout=60)
    if r.status_code == 401:  # stale/foreign token in the environment: anonymous works for public repos
        r = requests.get(url, params=params, headers=_headers(auth=False), timeout=60)
    r.raise_for_status()
    c = r.json()
    if not c:
        raise RuntimeError(f"no commits for {path}")
    return c[0]["sha"], c[0]["commit"]["committer"]["date"]


def _lines(geom: dict | None):
    if not geom or not geom.get("coordinates"):
        return
    t = geom["type"]
    if t == "LineString":
        yield geom["coordinates"]
    elif t in ("MultiLineString", "Polygon"):
        yield from geom["coordinates"]
    elif t == "MultiPolygon":
        for poly in geom["coordinates"]:
            yield from poly


def encode(fc: dict) -> tuple[dict, int]:
    """Source FeatureCollection -> (compact FeatureCollection with one MultiLineString, line count)."""
    out: list[list[list[float]]] = []
    for f in fc.get("features", []):
        for line in _lines(f.get("geometry")):
            pts = [(p[0], p[1]) for p in line if p is not None and len(p) >= 2]
            if len(pts) < 2:
                continue
            ls = LineString(pts).simplify(SIMPLIFY, preserve_topology=False)
            coords: list[list[float]] = []
            for x, y in ls.coords:
                q = [round(x, ND), round(y, ND)]
                if not coords or coords[-1] != q:
                    coords.append(q)
            if len(coords) >= 2:
                out.append(coords)
    feat = {"type": "Feature", "properties": {},
            "geometry": {"type": "MultiLineString", "coordinates": out}}
    return {"type": "FeatureCollection", "features": [feat]}, len(out)


def update_forts(root: Path, force: bool = False) -> dict:
    """Refresh data/forts/ from the source repo if it changed; returns a per-type summary."""
    out = root / "data" / "forts"
    spath = root / "state" / "forts.json"
    state = _load(spath, {})
    summary = {}
    for kind, path in FILES.items():
        sha, when = latest_commit(path)
        prev = state.get(kind, {})
        target = out / f"{kind}.json"
        if not force and prev.get("sha") == sha and target.exists():
            summary[kind] = "unchanged"
            continue
        raw = requests.get(f"https://raw.githubusercontent.com/{REPO}/{sha}/{path}", timeout=300)
        raw.raise_for_status()
        fc, n = encode(raw.json())
        _dump(target, fc)
        state[kind] = {"sha": sha, "date": when, "lines": n}
        summary[kind] = f"updated ({n} lines, {target.stat().st_size} bytes, commit {sha[:7]} {when})"
    _dump(spath, state)

    # public metadata: source commit date per type (shown as "updated ..." in the viewer)
    mpath = root / "data" / "manifest.json"
    man = _load(mpath, {})
    man["forts"] = {
        "source": f"https://github.com/{REPO}",
        "updated": max(v["date"] for v in state.values()),
        "types": {k: {"date": v["date"], "lines": v["lines"], "sha": v["sha"][:12]} for k, v in state.items()},
    }
    _dump(mpath, man)
    return summary
