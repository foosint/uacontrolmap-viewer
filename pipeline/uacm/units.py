"""Unit identity resolution, name periods (lineage) and position segments.

Identity: a unit is a connected component of *name nodes* (side + normalized
name) linked by
  1. a shared military unit number (в/ч / А-number) from ExtendedData,
  2. manual aliases in ``overrides/unit_lineage.yaml``.
Number links are only applied when the two components never appear on the
same day (two names present simultaneously cannot be the same unit), which
protects against shared/wrong numbers merging distinct units.

Each unit then gets
  * ``periods``: consecutive runs of the same displayed name; the SIDC is
    computed per period, so a Regiment -> Brigade rename changes the symbol
    exactly on the rename day;
  * position ``segments``: runs of consecutive available days at the same
    coordinate.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import yaml

Obs = tuple[str, str, str | None, float, float, str]  # side, name, number, lon, lat, desc


def norm_name(name: str) -> str:
    n = name.replace("\xa0", " ").lower()
    n = re.sub(r"[\"'«»“”„`’]", "", n)
    return re.sub(r"\s+", " ", n).strip()


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9а-яіїє]+", "-", s.lower()).strip("-")[:60]


@dataclass
class Lineage:
    aliases: list[dict] = field(default_factory=list)  # {side, names:[...], key?}
    split_numbers: set[str] = field(default_factory=set)  # numbers never to link on
    block_links: list[dict] = field(default_factory=list)  # {side, from, to}: wrong auto renames

    @classmethod
    def load(cls, path: Path) -> "Lineage":
        if not path.exists():
            return cls()
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        return cls(
            aliases=data.get("aliases") or [],
            split_numbers={str(x).upper() for x in data.get("ignore_numbers") or []},
            block_links=data.get("block_links") or [],
        )


# Words that say *what kind* of unit something is, not *which* unit it is.
_GENERIC = set("""
a an and of the for in on to de
army armies corps division divisions brigade brigades regiment regiments battalion battalions
battalion-tactical btg group groups company companies detachment detachments unit units squadron
battery batteries platoon squad center centre centers command district front fleet flotilla
separate independent guards guard motor motorized motorised rifle rifles tank tanks artillery
mechanized mechanised heavy light assault airborne air airmobile mobile marine marines naval
infantry special forces force purpose operations operational spetsnaz recon reconnaissance
uav uavs drone drones strike unmanned aviation systems system aerial vehicle vehicles
territorial defense defence national police border engineer engineering sapper signal signals
missile rocket anti-aircraft antiaircraft aircraft logistics support training reserve volunteer
volunteers ex new old jager jaeger mountain coastal combat attack tactical
dpr lpr pmc tdf ngu sbu gur sso bars omon rosgvardia
""".split())
_ORD_RE = re.compile(r"\b(\d+)(?:st|nd|rd|th)?\b")
_TOKEN_RE = re.compile(r"[a-zа-яіїє0-9-]+")


def _core(name: str) -> tuple[set[str], set[str]]:
    """(distinctive words, the unit's *own* ordinal numbers) of a unit name.

    Own ordinals come from the part before " of " so that the parent in
    "517th Battalion of 1st Brigade" doesn't make it match "3rd Battalion of 1st Brigade".
    """
    n = norm_name(name)
    n = re.sub(r"\[[^\]]*\]", " ", n)  # [UAV], [DPR] ... tags
    ords = set(_ORD_RE.findall(n.split(" of ", 1)[0]))
    words = {t for t in _TOKEN_RE.findall(n) if not t[0].isdigit() and t not in _GENERIC and len(t) >= 3}
    return words, ords


def _km(lon1, lat1, lon2, lat2) -> float:
    from math import cos, radians, sqrt
    x = (lon2 - lon1) * cos(radians((lat1 + lat2) / 2)) * 111.32
    y = (lat2 - lat1) * 110.57
    return sqrt(x * x + y * y)


def _successions(days, day_idx, obs_by_day, lineage, max_gap: int = 3, max_km: float = 50.0):
    """Candidate rename links (node_a, node_b, info), oldest first.

    A -> B when, on the same side, A is last seen at available-day index i, B is
    first seen at i+1..i+max_gap, B's first position is within max_km of A's last
    position, the distinctive words of one name are contained in the other's
    (sharing at least one), and their ordinal numbers don't contradict.
    Ambiguous cases (several candidates) are skipped.
    """
    first: dict[str, tuple[int, float, float, str]] = {}
    last: dict[str, tuple[int, float, float, str]] = {}
    for d in days:
        i = day_idx[d]
        for side, name, _num, lon, lat, _desc in obs_by_day.get(d, []):
            node = f"{side}|{norm_name(name)}"
            first.setdefault(node, (i, lon, lat, name))
            last[node] = (i, lon, lat, name)
    blocked = {
        (f"{b['side']}|{norm_name(b['from'])}", f"{b['side']}|{norm_name(b['to'])}")
        for b in lineage.block_links
    }
    starts_at: dict[int, list[str]] = defaultdict(list)
    for node, (i, *_rest) in first.items():
        starts_at[i].append(node)

    out = []
    final_day = len(days) - 1
    for a, (ia, lon_a, lat_a, name_a) in last.items():
        if ia >= final_day:
            continue  # still present today: not disappeared
        side = a.split("|", 1)[0]
        wa, oa = _core(name_a)
        if not wa:
            continue
        cands = []
        for j in range(ia + 1, min(ia + max_gap, final_day) + 1):
            for b in starts_at.get(j, []):
                if not b.startswith(side + "|") or b == a:
                    continue
                _, lon_b, lat_b, name_b = first[b]
                wb, ob = _core(name_b)
                shared = wa & wb
                if not shared or not (wa <= wb or wb <= wa):
                    continue
                if oa and ob and not (oa & ob):
                    continue  # e.g. 414th vs 47th
                km = _km(lon_a, lat_a, lon_b, lat_b)
                if km > max_km or (a, b) in blocked:
                    continue
                cands.append((b, km, sorted(shared)))
            if cands:
                break  # only the earliest successor day counts
        if len(cands) == 1:  # several names starting that day -> ambiguous, skip
            b, km, shared = cands[0]
            out.append((a, b, {"gapDays": first[b][0] - ia, "km": round(km, 1), "shared": shared}))
    out.sort(key=lambda t: first[t[1]][0])
    return out


class _DSU:
    def __init__(self):
        self.p: dict[str, str] = {}
        self.mask: dict[str, int] = {}  # bitmask of day indices a component is present

    def add(self, x: str, mask: int = 0):
        if x not in self.p:
            self.p[x] = x
            self.mask[x] = 0
        self.mask[self.find(x)] |= mask

    def find(self, x: str) -> str:
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a: str, b: str, force: bool = False) -> bool:
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return True
        if not force and self.mask[ra] & self.mask[rb]:
            return False  # both present on a common day -> different units
        if ra > rb:
            ra, rb = rb, ra
        self.p[rb] = ra
        self.mask[ra] |= self.mask[rb]
        return True


@dataclass
class Unit:
    key: str
    side: str
    periods: list[list] = field(default_factory=list)  # [from, to, name]
    desc: str = ""
    numbers: list[str] = field(default_factory=list)


def resolve(days: list[int], obs_by_day: dict[int, list[Obs]], lineage: Lineage):
    """Return (units, segments, conflicts, succession_links).

    days: sorted available day numbers. segments: [uidx, lon, lat, from, to].
    """
    day_idx = {d: i for i, d in enumerate(days)}
    dsu = _DSU()

    # name-node presence masks and number edges (first seen order)
    edges: dict[tuple[str, str], int] = {}
    for d in days:
        bit = 1 << day_idx[d]
        for side, name, number, *_ in obs_by_day.get(d, []):
            node = f"{side}|{norm_name(name)}"
            dsu.add(node, bit)
            if number and number not in lineage.split_numbers:
                edges.setdefault((node, f"{side}#{number}"), d)

    # forced aliases first
    for a in lineage.aliases:
        side = a["side"]
        nodes = [f"{side}|{norm_name(n)}" for n in a["names"]]
        for n in nodes:
            dsu.add(n)
        for n in nodes[1:]:
            dsu.union(nodes[0], n, force=True)

    conflicts: list[tuple[str, str]] = []
    for (node, num), _ in sorted(edges.items(), key=lambda kv: kv[1]):
        dsu.add(num)
        if not dsu.union(node, num):
            conflicts.append((node, num))

    # succession links: a name disappears and a closely related name of the same
    # side appears 1-3 available days later at (nearly) the same place -> rename.
    successions = _successions(days, day_idx, obs_by_day, lineage)
    linked: list[dict] = []
    for a, b, info in successions:
        if dsu.union(a, b):
            linked.append({"from": a, "to": b, **info})

    # alias keys requested explicitly
    forced_key: dict[str, str] = {}
    for a in lineage.aliases:
        if a.get("key"):
            forced_key[dsu.find(f"{a['side']}|{norm_name(a['names'][0])}")] = a["key"]

    # build per-component day series
    comp_days: dict[str, list[tuple[int, Obs]]] = defaultdict(list)
    comp_numbers: dict[str, Counter] = defaultdict(Counter)
    for d in days:
        seen: set[str] = set()
        for o in obs_by_day.get(d, []):
            root = dsu.find(f"{o[0]}|{norm_name(o[1])}")
            if root in seen:  # duplicate placemark of same unit on same day
                continue
            seen.add(root)
            comp_days[root].append((d, o))
            if o[2]:
                comp_numbers[root][o[2]] += 1

    units: list[Unit] = []
    segments: list[list] = []
    used_keys: set[str] = set()
    for root in sorted(comp_days, key=lambda r: (comp_days[r][0][0], r)):
        series = comp_days[root]
        side = series[0][1][0]
        nums = [n for n, _ in comp_numbers[root].most_common()]
        if root in forced_key:
            key = forced_key[root]
        elif nums:
            key = f"{side}-{nums[0].lower()}"
        else:
            key = f"{side}-{slug(series[-1][1][1])}"
        base, i = key, 2
        while key in used_keys:
            key = f"{base}-{i}"
            i += 1
        used_keys.add(key)

        u = Unit(key=key, side=side, desc=series[-1][1][5], numbers=nums)
        uidx = len(units)
        prev_i = None
        seg = None
        for d, (_, name, _, lon, lat, _) in series:
            # periods: break on name change only (gaps keep the name)
            if u.periods and u.periods[-1][2] == name:
                u.periods[-1][1] = d
            else:
                u.periods.append([d, d, name])
            # segments: break on move or on a gap in available days
            i_d = day_idx[d]
            if seg and seg[1] == lon and seg[2] == lat and prev_i == i_d - 1:
                seg[4] = d
            else:
                seg = [uidx, lon, lat, d, d]
                segments.append(seg)
            prev_i = i_d
        units.append(u)
    return units, segments, conflicts, linked
