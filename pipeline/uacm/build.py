"""Incremental build: KMZ sources -> state/ (per-day extracts) -> data/ (public).

state/                       (persisted on the `data` branch, not deployed)
  processed.json             {source path: blob sha}
  days/YYYY-MM-DD.json.gz    units + area refs of one map day
  geos.json.gz               union of all geolocations ever seen
data/                        (deployed under /data/)
  manifest.json
  units/registry.json, units/positions.json
  geos/index.json, geos/YYYY-MM.json
  areas/index.json, areas/g/<hash>.json
Day numbers in public files = days since 1970-01-01 (JS: Date.UTC(...)/864e5).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import traceback
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict
from datetime import date, datetime, timezone
from pathlib import Path

from . import kml, sidc, sources
from lxml import etree

from .units import Lineage, resolve

EPOCH = date(1970, 1, 1)


def dn(d: date) -> int:
    return (d - EPOCH).days


def from_dn(n: int) -> date:
    return date.fromordinal(EPOCH.toordinal() + n)


def _dump(path: Path, obj, gz: bool = False) -> bool:
    """Write compact JSON; returns True if the content changed."""
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=False).encode()
    if gz:
        raw = gzip.compress(raw, mtime=0)
    try:
        if path.exists() and path.read_bytes() == raw:
            return False
    except PermissionError:  # Windows: file is being replaced by another worker
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f"{path.suffix}.{os.getpid()}.tmp")  # unique per worker process
    tmp.write_bytes(raw)
    try:
        tmp.replace(path)
    except PermissionError:
        # Windows: another worker is replacing the same content-addressed file
        tmp.unlink(missing_ok=True)
        if not path.exists():
            raise
    return True


def _load(path: Path, default=None):
    if not path.exists():
        return default
    raw = path.read_bytes()
    if path.suffix == ".gz":
        raw = gzip.decompress(raw)
    return json.loads(raw)


def geom_hash(geom: dict) -> str:
    raw = json.dumps(geom, separators=(",", ":")).encode()
    return hashlib.sha1(raw).hexdigest()[:16]


# --- stage 1: extract one KMZ --------------------------------------------------

def _extract(args) -> tuple[str, str, dict | None, list, list[str]]:
    src, cache_dir, data_dir = args
    try:
        return _extract_one(src, cache_dir, data_dir)
    except (zipfile.BadZipFile, ValueError, etree.XMLSyntaxError):
        # corrupt upstream file: remember by sha so it isn't re-downloaded every run
        print(f"BAD {src.path}: corrupt/truncated KMZ, skipped", flush=True)
        return src.path, src.day.isoformat(), {"bad": True}, [], []
    except Exception:  # noqa: BLE001 - e.g. network; not marked processed -> retried next run
        print(f"FAILED {src.path}:\n{traceback.format_exc()}", flush=True)
        return src.path, src.day.isoformat(), None, [], []


def _extract_one(src, cache_dir, data_dir) -> tuple[str, str, dict, list, list[str]]:
    snap = kml.parse_kml(kml.read_kml_bytes(sources.fetch(src, cache_dir)), src.day)
    areas = []
    for a in snap.areas:
        h = geom_hash(a.geometry)
        gpath = data_dir / "areas" / "g" / f"{h}.json"
        if not gpath.exists():
            _dump(gpath, a.geometry)
        areas.append([a.group, a.name, a.side, list(asdict(a.style).values()), h])
    day = {
        "units": [[u.side, u.name, u.number, u.lon, u.lat, u.desc] for u in snap.units],
        "areas": areas,
    }
    geos = [[dn(g.day), g.side, g.lon, g.lat, g.desc] for g in snap.geos]
    return src.path, src.day.isoformat(), day, geos, sorted(snap.unknown_folders)


def extract(root: Path, full: bool = False, workers: int = 4, cache: bool = True,
            limit: int | None = None) -> int:
    state, data = root / "state", root / "data"
    processed: dict[str, str] = {} if full else _load(state / "processed.json", {})
    geos: dict[str, list] = {} if full else _load(state / "geos.json.gz", {})

    bad: dict[str, str] = {} if full else _load(state / "bad_sources.json", {})
    srcs = sources.list_sources()
    todo = [s for s in srcs if processed.get(s.path) != s.sha]
    if limit:
        todo = todo[-limit:]
    print(f"{len(srcs)} sources, {len(todo)} to process")
    if not todo:
        return 0

    cache_dir = root / ".cache" / "kmz" if cache else None
    jobs = [(s, cache_dir, data) for s in todo]
    sha_by_path = {s.path: s.sha for s in todo}
    unknown: set[str] = set()
    with ProcessPoolExecutor(max_workers=workers) as ex:
        # map() preserves order -> geos merged chronologically, newest desc wins
        for i, (path, day, dayobj, glist, unk) in enumerate(ex.map(_extract, jobs, chunksize=1)):
            if dayobj is None:
                continue  # transient failure -> not marked processed, retried next run
            sha = sha_by_path[path]
            if dayobj.get("bad"):
                processed[path] = sha
                bad[path] = sha
                continue
            bad.pop(path, None)
            _dump(state / "days" / f"{day}.json.gz", dayobj, gz=True)
            for g in glist:
                key = f"{g[0]}|{g[1]}|{g[2]:.4f}|{g[3]:.4f}"
                geos[key] = g
            processed[path] = sha
            unknown.update(unk)
            if (i + 1) % 25 == 0:
                print(f"  {i + 1}/{len(todo)} ({day})")
                _dump(state / "geos.json.gz", geos, gz=True)
                _dump(state / "processed.json", processed)
    _dump(state / "geos.json.gz", geos, gz=True)
    _dump(state / "processed.json", processed)
    _dump(state / "bad_sources.json", bad)
    if bad:
        print(f"{len(bad)} corrupt upstream KMZs skipped:", sorted(bad))
    if unknown:
        print("unclassified folders:", sorted(unknown))
    return len(todo)


def _parking_zones(path: Path) -> list[tuple[float, float, float, float]]:
    if not path.exists():
        return []
    import yaml
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [tuple(z["box"]) for z in data.get("zones") or []]


# --- stage 2: aggregate to public data ------------------------------------------

def aggregate(root: Path, lineage_path: Path) -> dict:
    state, data = root / "state", root / "data"
    day_files = sorted((state / "days").glob("*.json.gz"))
    days: list[int] = []
    obs_by_day: dict[int, list] = {}
    areas_by_day: dict[int, list] = {}
    for f in day_files:
        d = dn(date.fromisoformat(f.name[:10]))
        obj = _load(f)
        days.append(d)
        obs_by_day[d] = [tuple(u) for u in obj["units"]]
        areas_by_day[d] = obj["areas"]

    # units
    units, segments, conflicts, links = resolve(days, obs_by_day, Lineage.load(lineage_path))
    sidc_cache: dict[tuple[str, str], tuple[str, str]] = {}
    reg = []
    for u in units:
        periods = []
        for f, t, name in u.periods:
            k = (name, u.side)
            if k not in sidc_cache:
                sidc_cache[k] = sidc.to_sidc(name, u.side)
            code, txt = sidc_cache[k]
            periods.append([f, t, name, code, txt] if txt else [f, t, name, code])
        entry = {"k": u.key, "s": u.side, "p": periods}
        if u.numbers:
            entry["no"] = u.numbers[0]
        if u.desc:
            entry["d"] = u.desc
        reg.append(entry)
    _dump(data / "units" / "registry.json", {"units": reg})
    zones = _parking_zones(lineage_path.parent / "parking_zones.yaml")
    flat = []
    for s in segments:  # [unit, lon, lat, from, to, parked(0/1)]
        flat.extend(s)
        flat.append(1 if any(x0 <= s[1] <= x1 and y0 <= s[2] <= y1 for x0, y0, x1, y1 in zones) else 0)
    _dump(data / "units" / "positions.json", {"stride": 6, "seg": flat})
    _dump(state / "unit_conflicts.json", conflicts)
    _dump(state / "unit_successions.json", links)  # auto rename links, for review

    # areas: dedupe styles and per-day feature sets
    styles: list[list] = []
    style_ix: dict[str, int] = {}
    sets: list[list] = []
    set_ix: dict[str, int] = {}
    day_set: list[list[int]] = []
    for d in days:
        feats = []
        for group, name, side, style, h in areas_by_day[d]:
            if group == "fortification":  # replaced by data/forts/ (see forts.py)
                continue
            sk = json.dumps(style)
            if sk not in style_ix:
                style_ix[sk] = len(styles)
                styles.append(style)
            feats.append([group, name, side, style_ix[sk], h])
        fk = json.dumps(feats)
        if fk not in set_ix:
            set_ix[fk] = len(sets)
            sets.append(feats)
        day_set.append([d, set_ix[fk]])
    _dump(data / "areas" / "index.json", {
        "styleFields": ["line", "lineOpacity", "width", "fill", "fillOpacity"],
        "styles": styles, "sets": sets, "days": day_set,
    })

    # geos: monthly chunks [day, side(0=ru,1=ua), lon, lat, desc]
    geos = _load(state / "geos.json.gz", {})
    months: dict[str, list] = {}
    for g in sorted(geos.values(), key=lambda g: (g[0], g[1], g[2], g[3])):
        m = from_dn(g[0]).strftime("%Y-%m")
        months.setdefault(m, []).append([g[0], 0 if g[1] == "ru" else 1, g[2], g[3], g[4]])
    gindex = {}
    for m, rows in months.items():
        _dump(data / "geos" / f"{m}.json", rows)
        gindex[m] = len(rows)
    _dump(data / "geos" / "index.json", gindex)

    # remove unreferenced area geometries
    used = {f[4] for s in sets for f in s}
    for p in (data / "areas" / "g").glob("*.json"):
        if p.stem not in used:
            p.unlink()

    manifest = {
        "first": days[0] if days else None,
        "last": days[-1] if days else None,
        "days": days,
        "counts": {"units": len(reg), "segments": len(segments), "geos": len(geos),
                   "areaGeoms": len(used), "unitConflicts": len(conflicts), "renameLinks": len(links)},
    }
    prev = _load(data / "manifest.json", {})
    for k in ("static", "forts"):  # written by `uacm static` / `uacm forts`
        if k in prev:
            manifest[k] = prev[k]
    old = dict(prev)
    old.pop("generated", None)
    # only bump the timestamp when content changed, so "no new data" == no diff
    manifest["generated"] = (
        _load(data / "manifest.json", {}).get("generated") if old == manifest else None
    ) or datetime.now(timezone.utc).isoformat(timespec="seconds")
    _dump(data / "manifest.json", manifest)
    return manifest["counts"]
