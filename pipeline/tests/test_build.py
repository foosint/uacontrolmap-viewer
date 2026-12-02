import gzip
import json
from datetime import date

from uacm import build
from uacm.build import aggregate, dn

NOLIN = None  # set in fixture (nonexistent path -> empty lineage)


def write_gz(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(gzip.compress(json.dumps(obj).encode(), mtime=0))


STYLE = ["#a52714", 1.0, 2.0, "#a52714", 0.5]


def setup_state(root):
    state = root / "state"
    d1, d2, d3 = date(2026, 5, 1), date(2026, 5, 2), date(2026, 5, 3)
    area = ["area", "Russian Occupied", "ru", STYLE, "aaaaaaaaaaaaaaaa"]
    write_gz(state / "days" / "2026-05-01.json.gz", {
        "units": [["ru", "10th Regiment", "12345", 30.0, 50.0, "d"]], "areas": [area]})
    write_gz(state / "days" / "2026-05-02.json.gz", {
        "units": [["ru", "10th Brigade", "12345", 30.0, 50.0, "d"]], "areas": [area]})
    write_gz(state / "days" / "2026-05-03.json.gz", {
        "units": [["ru", "10th Brigade", "12345", 31.0, 51.0, "d"]],
        "areas": [["area", "Russian Occupied", "ru", STYLE, "bbbbbbbbbbbbbbbb"]]})
    write_gz(state / "geos.json.gz", {
        "k1": [dn(date(2026, 4, 20)), "ru", 30.1, 50.1, "a"],
        "k2": [dn(date(2026, 4, 21)), "ua", 30.2, 50.2, "b"],
        "k3": [dn(date(2026, 5, 2)), "ru", 30.3, 50.3, "c"],
    })
    g = root / "data" / "areas" / "g"
    for h in ("aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"):
        g.mkdir(parents=True, exist_ok=True)
        (g / f"{h}.json").write_text('{"type":"Point","coordinates":[0,0]}')
    return [dn(d1), dn(d2), dn(d3)]


def test_aggregate(tmp_path):
    days = setup_state(tmp_path)
    counts = aggregate(tmp_path, tmp_path / "none.yaml")
    data = tmp_path / "data"

    man = json.loads((data / "manifest.json").read_text())
    assert man["days"] == days and man["first"] == days[0] and man["last"] == days[-1]
    assert counts["units"] == 1 and counts["geos"] == 3

    reg = json.loads((data / "units" / "registry.json").read_text())["units"]
    assert len(reg) == 1
    u = reg[0]
    assert u["s"] == "ru" and u["no"] == "12345"
    assert [p[:3] for p in u["p"]] == [
        [days[0], days[0], "10th Regiment"], [days[1], days[2], "10th Brigade"]]
    for p in u["p"]:
        assert len(p[3]) == 20 and p[3].isdigit()

    pos = json.loads((data / "units" / "positions.json").read_text())
    assert pos["stride"] == 6
    assert pos["seg"] == [0, 30.0, 50.0, days[0], days[1], 0, 0, 31.0, 51.0, days[2], days[2], 0]

    gidx = json.loads((data / "geos" / "index.json").read_text())
    assert gidx == {"2026-04": 2, "2026-05": 1}
    apr = json.loads((data / "geos" / "2026-04.json").read_text())
    assert [r[1] for r in apr] == [0, 1]
    assert (data / "geos" / "2026-05.json").exists()

    ai = json.loads((data / "areas" / "index.json").read_text())
    assert len(ai["styles"]) == 1
    assert len(ai["sets"]) == 2  # days 1 and 2 share the same set
    assert ai["days"] == [[days[0], 0], [days[1], 0], [days[2], 1]]

    # unreferenced geometry removed
    assert not (data / "areas" / "g" / "cccccccccccccccc.json").exists()
    assert (data / "areas" / "g" / "aaaaaaaaaaaaaaaa.json").exists()


def test_aggregate_idempotent_generated(tmp_path, monkeypatch):
    setup_state(tmp_path)
    aggregate(tmp_path, tmp_path / "none.yaml")
    mpath = tmp_path / "data" / "manifest.json"
    first = mpath.read_bytes()
    gen = json.loads(first)["generated"]
    assert gen

    # make timestamps differ if they were regenerated
    class FakeDT:
        @staticmethod
        def now(tz=None):
            raise AssertionError("timestamp regenerated although content unchanged")
    monkeypatch.setattr(build, "datetime", FakeDT)
    aggregate(tmp_path, tmp_path / "none.yaml")
    assert mpath.read_bytes() == first
