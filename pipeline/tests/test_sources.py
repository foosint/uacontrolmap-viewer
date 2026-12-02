from datetime import date

from uacm.sources import parse_archive_entries


def blob(path, sha="x"):
    return {"type": "blob", "path": path, "sha": sha}


def test_years_including_future_and_ignored_paths():
    tree = [
        blob("2022/220301_0601.kmz"),
        blob("2026/261130_0601.kmz"),
        blob("2027/270101_0601.kmz"),
        blob("2031/310615_0601.kmz"),
        blob("README.md"),
        blob("fetch.sh"),
        blob("2026/foo.kmz"),
        blob("latest.kmz"),
        {"type": "tree", "path": "2026/261201_0601.kmz", "sha": "t"},
    ]
    out = parse_archive_entries(tree)
    assert [s.path for s in out] == [
        "2022/220301_0601.kmz", "2026/261130_0601.kmz",
        "2027/270101_0601.kmz", "2031/310615_0601.kmz",
    ]


def test_day_is_capture_minus_one():
    (s,) = parse_archive_entries([blob("2027/270101_0601.kmz", "abc")])
    assert s.day == date(2026, 12, 31)
    assert s.stamp == "270101_0601"
    assert s.sha == "abc"
    assert not s.is_latest


def test_later_capture_wins_and_sorted():
    tree = [
        blob("2026/260503_0601.kmz", "b"),
        blob("2026/260502_0601.kmz", "a1"),
        blob("2026/260502_1800.kmz", "a2"),
        blob("2026/260502_0030.kmz", "a0"),
    ]
    out = parse_archive_entries(tree)
    assert [s.day for s in out] == [date(2026, 5, 1), date(2026, 5, 2)]
    assert out[0].sha == "a2"
