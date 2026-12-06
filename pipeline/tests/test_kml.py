from datetime import date

from uacm.kml import classify_folder, parse_geo_name, parse_kml, unit_number

NS = 'xmlns="http://www.opengis.net/kml/2.2"'


def kml(body: str, styles: str = "") -> bytes:
    return f'<?xml version="1.0" encoding="UTF-8"?><kml {NS}><Document>{styles}{body}</Document></kml>'.encode()


def folder(name, *pms):
    return f"<Folder><name>{name}</name>{''.join(pms)}</Folder>"


def point_pm(name, lon, lat, ext=None, desc=""):
    ed = ""
    if ext:
        ed = "<ExtendedData>" + "".join(
            f'<Data name="{k}"><value>{v}</value></Data>' for k, v in ext.items()) + "</ExtendedData>"
    d = f"<description><![CDATA[{desc}]]></description>" if desc else ""
    return f"<Placemark><name>{name}</name>{d}{ed}<Point><coordinates>{lon},{lat},0</coordinates></Point></Placemark>"


def poly_pm(name, ring, style=""):
    c = " ".join(f"{x},{y},0" for x, y in ring)
    s = f"<styleUrl>{style}</styleUrl>" if style else ""
    return (f"<Placemark><name>{name}</name>{s}<Polygon><outerBoundaryIs><LinearRing>"
            f"<coordinates>{c}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>")


SQ = [(0, 0), (4, 0), (4, 4), (0, 4), (0, 0)]
DAY = date(2026, 12, 1)


def test_classify_folder():
    assert classify_folder("Russian Unit Positions") == "units_ru"
    assert classify_folder("Ukrainian Unit Positions") == "units_ua"
    assert classify_folder("Archive Geos (May 2026-Aug 2026") == "geos"
    assert classify_folder("Russian Federation & Pro-Russian Areas Geolocations") == "geos"
    assert classify_folder("Frontline") == "frontline"
    assert classify_folder("Important Areas") == "areas"
    assert classify_folder("Something else") is None


def test_folders_and_unknown():
    body = (
        folder("Russian Unit Positions", point_pm("1st Rifle Brigade", 30.5, 50.25))
        + folder("Ukrainian Unit Positions", point_pm("2nd Tank Brigade", 31, 51))
        + folder("Mystery Stuff", point_pm("x", 1, 1))
    )
    s = parse_kml(kml(body), DAY)
    assert [(u.side, u.name) for u in s.units] == [("ru", "1st Rifle Brigade"), ("ua", "2nd Tank Brigade")]
    assert s.unknown_folders == {"Mystery Stuff"}


def test_unit_numbers():
    assert unit_number({"Military Unit Number в/ч": "А0222"}) == "A0222"  # Cyrillic A
    assert unit_number({"Military Unit Number": "41680 / 08801"}) == "41680"
    assert unit_number({}, "<p>в/ч 29297</p>") == "29297"
    assert unit_number({}, "nothing") is None
    body = folder("Russian Unit Positions",
                  point_pm("U1", 1, 2, {"Military Unit Number в/ч": "А0222"}),
                  point_pm("U2", 1, 2, {}, desc="Some text в/ч 29297 here"))
    s = parse_kml(kml(body), DAY)
    assert [u.number for u in s.units] == ["A0222", "29297"]


def test_geos_point_and_polygon():
    body = folder(
        "Archive Geos (May 2026-Aug 2026",
        point_pm("[26/11/30] Ru Position", 35.0, 48.0, {"Description": "hello"}),
        poly_pm("[26/11/29] Ua Position", SQ),
        point_pm("[XX/12/22] Ru Position", 1, 1),
        point_pm("#REF!", 1, 1),
    )
    s = parse_kml(kml(body), DAY)
    assert len(s.geos) == 2
    g0, g1 = s.geos
    assert (g0.day, g0.side, g0.lon, g0.lat, g0.desc) == (date(2026, 11, 30), "ru", 35.0, 48.0, "hello")
    assert (g1.day, g1.side) == (date(2026, 11, 29), "ua")
    assert (g1.lon, g1.lat) == (2.0, 2.0)  # centroid of the square


def test_parse_geo_name_formats():
    ref = date(2026, 12, 1)
    assert parse_geo_name("[26/11/30] Ru Position", ref) == (date(2026, 11, 30), "ru")
    assert parse_geo_name("[28/02/23] Ru Position", date(2023, 3, 10)) == (date(2023, 2, 28), "ru")
    assert parse_geo_name("[08/12] Ru Position", date(2022, 12, 20)) == (date(2022, 12, 8), "ru")
    # year rollover
    assert parse_geo_name("[30/12] Ru", date(2023, 1, 5)) == (date(2022, 12, 30), "ru")
    assert parse_geo_name("[XX/12/22] Ru Position", ref) is None
    assert parse_geo_name("#REF!", ref) is None
    assert parse_geo_name("[05/01] Ua x", date(2023, 1, 5)) == (date(2023, 1, 5), "ua")


STYLES = """
<Style id="s1"><LineStyle><color>ff1427a5</color><width>2</width></LineStyle>
<PolyStyle><color>801427a5</color></PolyStyle></Style>
<StyleMap id="m1"><Pair><key>normal</key><styleUrl>#s1</styleUrl></Pair>
<Pair><key>highlight</key><styleUrl>#other</styleUrl></Pair></StyleMap>
<Style id="s2"><LineStyle><color>ff9b5701</color></LineStyle></Style>
"""


def test_styles_and_area_sides():
    body = folder(
        "Important Areas",
        poly_pm("Russian Occupied", SQ, "#m1"),
        poly_pm("Ukrainian Gains", SQ, "#s2"),
        poly_pm("Some zone", SQ, "#m1"),     # colour a52714 -> ru
        poly_pm("Other zone", SQ, "#s2"),    # colour 01579b -> ua
        poly_pm("Neutral", SQ),
        poly_pm("Trenches near X", SQ, "#s2"),
        poly_pm("Tank Ditch 3", SQ),
        poly_pm("Dragon Teeth line", SQ),
    ) + folder("Frontline", poly_pm("Frontline", SQ, "#s2"))
    s = parse_kml(kml(body, STYLES), DAY)
    by = {a.name: a for a in s.areas}
    ru = by["Russian Occupied"]
    assert ru.style.line == "#a52714" and ru.style.line_opacity == 1.0
    assert ru.style.width == 2.0
    assert ru.style.fill == "#a52714" and abs(ru.style.fill_opacity - 0.5) < 0.01
    assert by["Ukrainian Gains"].side == "ua"
    assert by["Some zone"].side == "ru" and by["Some zone"].group == "area"
    assert by["Other zone"].side == "ua"
    assert by["Neutral"].side == "other"
    for n in ("Trenches near X", "Tank Ditch 3", "Dragon Teeth line"):
        assert n not in by  # fortifications come from forts.py, not the KMZ
    fl = [a for a in s.areas if a.group == "frontline"]
    assert len(fl) == 1 and fl[0].side == "other"
