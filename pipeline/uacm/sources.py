"""Discovery and download of KMZ snapshots from owlmaps/UAControlMapBackups.

Archive files live in year folders (``2022/``, ``2023/``, ... and any future
year) named ``yyMMdd_HHMM.kmz``. A file fetched on day X at 06:01 holds the
map state of day X-1. ``latest.kmz`` on the ``latest`` branch is the
in-progress state of the day after the newest archive.
"""

from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

import requests

REPO = "owlmaps/UAControlMapBackups"
ARCHIVE_BRANCH = "master"
LATEST_BRANCH = "latest"
RAW = "https://raw.githubusercontent.com/{repo}/{ref}/{path}"
API = "https://api.github.com/repos/{repo}/git/trees/{ref}?recursive=1"

# Any 4-digit year folder, so new years (2027/, ...) are picked up automatically.
ARCHIVE_RE = re.compile(r"^(?P<year>\d{4})/(?P<d>\d{6})_(?P<t>\d{4})\.kmz$")


@dataclass(frozen=True)
class KmzSource:
    path: str  # path inside repo
    ref: str  # branch
    sha: str  # git blob sha (changes when content changes)
    day: date  # map date this snapshot represents
    stamp: str  # yyMMdd_HHMM of capture (for ordering), 'latest' for latest

    @property
    def url(self) -> str:
        return RAW.format(repo=REPO, ref=self.ref, path=self.path)

    @property
    def is_latest(self) -> bool:
        return self.stamp == "latest"


def _session() -> requests.Session:
    s = requests.Session()
    s.headers["User-Agent"] = "uacm-pipeline"
    token = os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN")
    if token:
        s.headers["Authorization"] = f"Bearer {token}"
    return s


_S = _session()


def _get(url: str, *, json: bool = False, tries: int = 5):
    last: Exception | None = None
    for i in range(tries):
        try:
            r = _S.get(url, timeout=60)
            r.raise_for_status()
            return r.json() if json else r.content
        except requests.RequestException as e:  # noqa: PERF203
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"GET failed after {tries} tries: {url}") from last


def parse_archive_entries(tree: list[dict]) -> list[KmzSource]:
    """Map git-tree entries to one source per map day (latest capture wins)."""
    by_day: dict[date, KmzSource] = {}
    for e in tree:
        if e.get("type") != "blob":
            continue
        m = ARCHIVE_RE.match(e["path"])
        if not m:
            continue
        captured = datetime.strptime(m["d"], "%y%m%d").date()
        src = KmzSource(
            path=e["path"],
            ref=ARCHIVE_BRANCH,
            sha=e["sha"],
            day=captured - timedelta(days=1),
            stamp=f"{m['d']}_{m['t']}",
        )
        prev = by_day.get(src.day)
        if prev is None or src.stamp > prev.stamp:
            by_day[src.day] = src
    return [by_day[d] for d in sorted(by_day)]


def list_sources(include_latest: bool = True) -> list[KmzSource]:
    tree = _get(API.format(repo=REPO, ref=ARCHIVE_BRANCH), json=True)
    if tree.get("truncated"):
        raise RuntimeError("git tree listing truncated; switch to per-folder listing")
    sources = parse_archive_entries(tree["tree"])
    if include_latest and sources:
        ltree = _get(API.format(repo=REPO, ref=LATEST_BRANCH), json=True)
        entry = next((e for e in ltree["tree"] if e["path"] == "latest.kmz"), None)
        if entry is not None:
            sources.append(
                KmzSource(
                    path="latest.kmz",
                    ref=LATEST_BRANCH,
                    sha=entry["sha"],
                    day=sources[-1].day + timedelta(days=1),
                    stamp="latest",
                )
            )
    return sources


def fetch(src: KmzSource, cache_dir: Path | None) -> bytes:
    """Download a KMZ, using an on-disk cache keyed by blob sha."""
    if cache_dir is not None:
        p = cache_dir / f"{src.sha}.kmz"
        if p.exists():
            return p.read_bytes()
    data = _get(src.url)
    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = cache_dir / f"{src.sha}.part"
        tmp.write_bytes(data)
        tmp.replace(cache_dir / f"{src.sha}.kmz")
    return data
