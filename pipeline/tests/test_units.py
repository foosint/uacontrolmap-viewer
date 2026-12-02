from uacm.units import Lineage, resolve

NO = Lineage()


def o(side, name, number=None, lon=1.0, lat=2.0, desc=""):
    return (side, name, number, lon, lat, desc)


def test_rename_linked_by_number():
    days = [1, 2, 3, 4, 5, 6]
    obs = {d: [o("ru", "10th Regiment" if d <= 3 else "10th Brigade", "12345")] for d in days}
    units, segs, conflicts, _ = resolve(days, obs, NO)
    assert len(units) == 1 and not conflicts
    assert units[0].periods == [[1, 3, "10th Regiment"], [4, 6, "10th Brigade"]]
    assert units[0].key == "ru-12345"
    assert units[0].numbers == ["12345"]


def test_same_day_names_not_merged():
    days = [1, 2]
    obs = {d: [o("ru", "A Unit", "11111"), o("ru", "B Unit", "11111")] for d in days}
    units, _, conflicts, _ = resolve(days, obs, NO)
    assert len(units) == 2
    assert conflicts
    assert units[0].key != units[1].key


def test_alias_merges_without_numbers():
    lin = Lineage(aliases=[{"side": "ua", "names": ["Alpha Group", "Bravo Unit"], "key": "ua-x"}])
    obs = {1: [o("ua", "Alpha Group")], 2: [o("ua", "Alpha Group")], 3: [o("ua", "Bravo Unit")]}
    units, _, _, _ = resolve([1, 2, 3], obs, lin)
    assert len(units) == 1
    assert units[0].key == "ua-x"
    assert units[0].periods == [[1, 2, "Alpha Group"], [3, 3, "Bravo Unit"]]
    # without the alias they stay separate
    assert len(resolve([1, 2, 3], obs, NO)[0]) == 2


def test_segments_merge_and_split():
    days = [1, 2, 3, 4, 6, 7]  # day 5 is not an available day -> not a gap
    pos = {1: (1, 1), 2: (1, 1), 3: (2, 2), 4: (2, 2), 6: (2, 2), 7: (2, 2)}
    obs = {d: [o("ua", "U", lon=p[0], lat=p[1])] for d, p in pos.items()}
    _, segs, _, _ = resolve(days, obs, NO)
    assert segs == [[0, 1, 1, 1, 2], [0, 2, 2, 3, 7]]


def test_segment_gap_in_available_days_splits():
    days = [1, 2, 3, 4]
    obs = {1: [o("ua", "U")], 2: [o("ua", "U")], 4: [o("ua", "U")]}  # absent on day 3
    _, segs, _, _ = resolve(days, obs, NO)
    assert segs == [[0, 1.0, 2.0, 1, 2], [0, 1.0, 2.0, 4, 4]]


def test_duplicate_placemark_ignored():
    obs = {1: [o("ua", "U", lon=1, lat=1), o("ua", "U", lon=9, lat=9)]}
    units, segs, _, _ = resolve([1], obs, NO)
    assert len(units) == 1 and segs == [[0, 1, 1, 1, 1]]


def test_ignore_numbers():
    days = [1, 2]
    obs = {1: [o("ru", "A", "00000")], 2: [o("ru", "B", "00000")]}
    assert len(resolve(days, obs, NO)[0]) == 1
    lin = Lineage(split_numbers={"00000"})
    assert len(resolve(days, obs, lin)[0]) == 2


# --- succession (rename) links without unit numbers ---------------------------

MAGYAR = [
    "Birds of Magyar",
    "[UAV] Birds of Magyar",
    "[UAV] Birds of Magyar / 414th Battalion",
    "[UAV] Birds of Magyar / 414th Regiment",
    "[UAV] Birds of Magyar / 414th Brigade",
]


def test_succession_chain_links_renames_and_adopts_later_number():
    days = list(range(1, 11))
    obs = {}
    for d in days:
        name = MAGYAR[min((d - 1) // 2, 4)]
        number = "A4995" if d >= 10 else None  # number only known at the very end
        obs[d] = [o("ua", name, number)]
    units, _, _, links = resolve(days, obs, NO)
    assert len(units) == 1
    assert units[0].key == "ua-a4995"
    assert [p[2] for p in units[0].periods] == MAGYAR
    assert len(links) == 4


def test_succession_rejects_different_own_ordinal():
    days = [1, 2, 3, 4]
    obs = {1: [o("ua", "517th Battalion of 1st Ivan Bohun Brigade")],
           2: [o("ua", "517th Battalion of 1st Ivan Bohun Brigade")],
           3: [o("ua", "3rd Battalion of 1st Ivan Bohun Brigade")],
           4: [o("ua", "3rd Battalion of 1st Ivan Bohun Brigade")]}
    assert len(resolve(days, obs, NO)[0]) == 2


def test_succession_rejects_far_away_and_other_side_and_late():
    days = list(range(1, 9))
    far = {1: [o("ru", "Kaskad Group", lon=30)], 2: [o("ru", "[UAV] Kaskad Group", lon=35)]}
    side = {1: [o("ru", "Kaskad Group")], 2: [o("ua", "Kaskad Group Unit")]}
    late = {1: [o("ru", "Kaskad Group")], 6: [o("ru", "[UAV] Kaskad Group")]}  # gap > 3 days
    for obs in (far, side, late):
        assert len(resolve(days, obs, NO)[0]) == 2


def test_succession_needs_unique_candidate_and_can_be_blocked():
    days = [1, 2, 3]
    amb = {1: [o("ru", "Kaskad")], 2: [o("ru", "Kaskad North"), o("ru", "Kaskad South")]}
    assert len(resolve(days, amb, NO)[0]) == 3  # two candidates -> no link
    obs = {1: [o("ru", "Kaskad")], 2: [o("ru", "[UAV] Kaskad")], 3: [o("ru", "[UAV] Kaskad")]}
    assert len(resolve(days, obs, NO)[0]) == 1
    blocked = Lineage(block_links=[{"side": "ru", "from": "Kaskad", "to": "[UAV] Kaskad"}])
    assert len(resolve(days, obs, blocked)[0]) == 2


def test_still_present_unit_is_not_a_predecessor():
    days = [1, 2, 3]
    obs = {d: [o("ru", "Kaskad")] for d in days}
    obs[3].append(o("ru", "[UAV] Kaskad"))
    assert len(resolve(days, obs, NO)[0]) == 2
