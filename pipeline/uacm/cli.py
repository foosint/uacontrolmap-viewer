"""Command line entry: `uv run uacm update [--full] [--limit N] [--workers N]`, `uacm forts [--force]`."""

from __future__ import annotations

import argparse
from pathlib import Path

from . import build, forts, static

REPO_ROOT = Path(__file__).resolve().parents[2]
LINEAGE = REPO_ROOT / "pipeline" / "overrides" / "unit_lineage.yaml"


def main() -> None:
    ap = argparse.ArgumentParser(prog="uacm")
    sub = ap.add_subparsers(dest="cmd", required=True)
    up = sub.add_parser("update", help="extract new KMZs and rebuild public data")
    up.add_argument("--full", action="store_true", help="reprocess every KMZ from scratch")
    up.add_argument("--limit", type=int, help="only process the N most recent pending KMZs (dev)")
    up.add_argument("--workers", type=int, default=4)
    up.add_argument("--no-cache", action="store_true", help="don't keep downloaded KMZs in .cache/")
    up.add_argument("--root", type=Path, default=REPO_ROOT, help="folder holding state/ and data/")
    sub.add_parser("aggregate", help="rebuild public data from state/ only").add_argument(
        "--root", type=Path, default=REPO_ROOT)
    sub.add_parser("static", help="build data/static/ (country polygon, oblast borders)").add_argument(
        "--root", type=Path, default=REPO_ROOT)
    fo = sub.add_parser("forts", help="update data/forts/ if the fortification source changed")
    fo.add_argument("--force", action="store_true", help="re-download even if unchanged")
    fo.add_argument("--root", type=Path, default=REPO_ROOT)
    a = ap.parse_args()

    if a.cmd == "forts":
        for k, v in forts.update_forts(a.root, force=a.force).items():
            print(f"forts {k}: {v}")
        return

    if a.cmd == "static":
        print(static.build_static(a.root))
        return
    if a.cmd == "update":
        build.extract(a.root, full=a.full, workers=a.workers, cache=not a.no_cache, limit=a.limit)
    print(build.aggregate(a.root, LINEAGE))
    if a.cmd == "update":
        static.ensure_static(a.root)


if __name__ == "__main__":
    main()
