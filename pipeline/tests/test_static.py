from shapely.geometry import box

from uacm.static import border_lines, line_features


def _length(g):
    return g.length


def test_shared_edge_drawn_once():
    a, b = box(0, 0, 1, 1), box(1, 0, 2, 1)
    lines = border_lines([a, b], 0.0001)
    # outer ring perimeter 6 + one shared edge 1 = 7 (a naive union of both rings would give 8)
    assert abs(_length(lines) - 7) < 1e-9


def test_simplify_and_rounding():
    a = box(0, 0, 1, 1).buffer(0.0, 1)
    coords = list(a.exterior.coords)
    coords.insert(1, (0.5, 0.0000001))  # near-collinear vertex is dropped by simplification
    from shapely.geometry import Polygon
    lines = border_lines([Polygon(coords)], 0.001)
    feats = line_features(lines, "UA")
    assert feats and all(f["properties"]["country"] == "UA" for f in feats)
    n = sum(len(f["geometry"]["coordinates"]) for f in feats)
    assert n <= 6
    assert all(len(str(c).split(".")[-1]) <= 5 for f in feats for p in f["geometry"]["coordinates"] for c in p)
