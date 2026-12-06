from uacm.forts import encode


def test_encode_drops_z_empty_and_rounds():
    fc = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"fid": 1}, "geometry": {"type": "MultiLineString", "coordinates": [
            [[37.7084789272, 48.7284426697, 0.0], [37.7089895561, 48.7288987954, 0.0], [37.7068570600, 48.7309132266, 0.0]],
            [[37.0, 48.0, 0.0]],  # single point: dropped
        ]}},
        {"type": "Feature", "properties": {}, "geometry": None},
        {"type": "Feature", "properties": {}, "geometry": {"type": "MultiLineString", "coordinates": []}},
        {"type": "Feature", "properties": {}, "geometry": {"type": "LineString", "coordinates": [[30.0, 50.0], [30.001, 50.001]]}},
    ]}
    out, n = encode(fc)
    assert n == 2
    (feat,) = out["features"]
    assert feat["properties"] == {}
    lines = feat["geometry"]["coordinates"]
    assert lines[0][0] == [37.70848, 48.72844] and all(len(p) == 2 for p in lines[0])
    assert lines[1] == [[30.0, 50.0], [30.001, 50.001]]


def test_encode_simplifies_collinear_points():
    line = [[30 + i * 1e-4, 50.0] for i in range(11)]
    out, _ = encode({"features": [{"geometry": {"type": "LineString", "coordinates": line}}]})
    assert out["features"][0]["geometry"]["coordinates"] == [[[30.0, 50.0], [30.001, 50.0]]]
