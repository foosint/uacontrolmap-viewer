import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from uacm.sidc import _prepare_unit_name, to_sidc  # noqa: E402


def parts(sidc: str) -> dict[str, str]:
    return {
        'identity': sidc[2:4], 'symbolset': sidc[4:6], 'status': sidc[6], 'amp': sidc[8:10],
        'entity': sidc[10:12], 'type': sidc[12:14], 'subtype': sidc[14:16],
        'mod1': sidc[16:18], 'mod2': sidc[18:20],
    }


# (name, side, expected subset of fields, custom_text)
CASES = [
    # echelons
    ('1st Rifle Squad', 'ua', {'amp': '12'}, ''),
    ('2nd Tank Platoon', 'ua', {'amp': '14', 'entity': '12', 'type': '05'}, ''),
    ('3rd Rifle Company', 'ua', {'amp': '15', 'type': '11'}, ''),
    ('4th Infantry Battalion', 'ua', {'amp': '16', 'entity': '12', 'type': '11'}, ''),
    ('5th Tank Regiment', 'ru', {'amp': '17', 'type': '05'}, ''),
    ('6th Mechanized Brigade', 'ua', {'amp': '18', 'type': '11', 'subtype': '02'}, ''),
    ('7th Airborne Division', 'ru', {'amp': '21', 'type': '11'}, ''),
    ('8th Army Corps', 'ru', {'amp': '22', 'type': '10'}, ''),
    ('1st Guards Tank Army', 'ru', {'amp': '23', 'type': '05'}, ''),
    ('Southern Army Group', 'ru', {'amp': '24'}, ''),
    ('Southern Front', 'ua', {'amp': '24'}, ''),
    ('Brigade Reconnaissance Battalion', 'ru', {'amp': '16', 'type': '13'}, ''),
    ('Leadership Group', 'ua', {'amp': '00'}, ''),  # no 'ship'/'army' false positives
    ('Freikorps Volunteer Corps', 'ru', {'amp': '10', 'entity': '12'}, 'VOL'),
    # sides
    ('93rd Mechanized Brigade', 'ua', {'identity': '03'}, ''),
    ('93rd Mechanized Brigade', 'ru', {'identity': '06'}, ''),
    # parent splitting
    ('64th Artillery Division of 406th Artillery Brigade', 'ua',
     {'amp': '16', 'entity': '13', 'type': '03'}, ''),
    ('64th Artillery Division', 'ua', {'amp': '21', 'entity': '13', 'type': '03'}, ''),
    ('1st Reconnaissance Company of 4th Tank Brigade', 'ua', {'amp': '15', 'type': '13'}, ''),
    # UAV
    ('Birds of Magyar', 'ua', {'symbolset': '10', 'type': '19'}, ''),
    ('Wasp Unit', 'ua', {'symbolset': '10', 'type': '19'}, ''),
    ('UAV Battalion', 'ua', {'symbolset': '10', 'type': '19', 'amp': '16'}, ''),
    ('Drone Regiment', 'ru', {'type': '19', 'amp': '17'}, ''),
    ('[UAV] Madyar Company', 'ua', {'type': '19', 'amp': '15'}, ''),
    # naval
    ('Black Sea Fleet Corvette Askold', 'ru', {'symbolset': '30', 'entity': '12', 'type': '02',
                                              'subtype': '05', 'mod1': '15', 'status': '4'}, ''),
    ('Frigate Admiral Makarov', 'ru', {'symbolset': '30', 'type': '02', 'subtype': '04'}, ''),
    ('Kilo Class Submarine Rostov na Donu', 'ru', {'symbolset': '35', 'entity': '11',
                                                  'type': '01', 'mod1': '08', 'mod2': '02', 'status': '4'}, ''),
    ('Landing Ship Yamal', 'ru', {'symbolset': '30', 'type': '03', 'subtype': '07'}, ''),
    ('Dnieper River Flotilla', 'ua', {'symbolset': '30', 'type': '05', 'subtype': '02'}, ''),
    ('Fuel Tanker Sergey Osipov', 'ru', {'symbolset': '30', 'entity': '13', 'subtype': '10', 'mod1': '00'}, ''),
    # air
    ('14th Fighter Aviation Regiment', 'ru', {'symbolset': '01', 'entity': '11', 'type': '01',
                                              'subtype': '04', 'amp': '17'}, ''),
    ('Army Aviation Helicopter Brigade', 'ru', {'symbolset': '01', 'type': '02', 'amp': '18'}, ''),
    ('Army Aviation Squadron', 'ru', {'symbolset': '01', 'amp': '16'}, ''),  # not an army
    ('Engels Air Base', 'ru', {'symbolset': '20', 'type': '13', 'subtype': '01'}, ''),
    # artillery / ground branches
    ('Rocket Artillery Brigade', 'ru', {'entity': '13', 'type': '07'}, ''),
    ('Anti-Aircraft Missile Regiment', 'ru', {'symbolset': '10', 'entity': '13', 'type': '01'}, ''),
    ('Motor Rifle Brigade', 'ru', {'type': '11', 'subtype': '04', 'amp': '18'}, ''),
    ('Mechanised Infantry Battalion', 'ua', {'type': '11', 'subtype': '02'}, ''),
    ('Marine Brigade', 'ua', {'type': '11', 'mod1': '46', 'amp': '18'}, ''),
    ('Naval Infantry Regiment', 'ru', {'type': '11', 'mod1': '46'}, ''),
    ('Mountain Assault Brigade', 'ua', {'type': '11', 'mod2': '27'}, ''),
    ('Air Assault Brigade', 'ua', {'type': '11', 'mod2': '01'}, ''),
    ('Special Forces Regiment', 'ru', {'type': '18', 'amp': '17'}, ''),
    ('SOF Detachment', 'ua', {'type': '18', 'amp': '14'}, ''),
    ('Engineer Battalion', 'ua', {'entity': '14', 'type': '07'}, ''),
    ('Sofia Battalion', 'ua', {'type': '11'}, ''),  # 'sof' inside a word is not SOF
    ('Coastal Defense Brigade', 'ua', {'type': '11', 'subtype': '05'}, ''),
    ('Guards Unit', 'ru', {'entity': '12', 'type': '11'}, ''),  # formerly unreachable branch
    ('Mystery Unit', 'ru', {'entity': '12', 'type': '00'}, ''),
    # custom text / special groups
    ('Wagner Group', 'ru', {'amp': '18', 'type': '10'}, 'PMC'),
    ('Some PMC', 'ru', {'amp': '16'}, 'PMC'),
    ('Chechen OMON', 'ru', {'amp': '16', 'entity': '14'}, 'OMON'),
    ('[BARS] Battalion', 'ru', {'amp': '16'}, 'BARS'),
    ('Russian Volunteer Corps', 'ru', {'amp': '10'}, 'VOL'),
    ('Ukrainian Volunteer Army', 'ua', {'amp': '23'}, 'VOL'),
    ('Barsuk Company', 'ua', {'amp': '15'}, ''),  # 'bars' only as a whole word
]


@pytest.mark.parametrize('name,side,expected,custom', CASES, ids=[f'{c[0]}|{c[1]}' for c in CASES])
def test_to_sidc(name, side, expected, custom):
    sidc, text = to_sidc(name, side)
    assert re.fullmatch(r'\d{20}', sidc), sidc
    p = parts(sidc)
    for key, value in expected.items():
        assert p[key] == value, f'{key}: {p[key]} != {value} ({sidc})'
    assert text == custom


def test_rename_regiment_to_brigade_changes_echelon():
    reg, _ = to_sidc('155th Marine Regiment', 'ru')
    brig, _ = to_sidc('155th Marine Brigade', 'ru')
    assert reg != brig
    assert parts(reg)['amp'] == '17'
    assert parts(brig)['amp'] == '18'
    assert reg[:8] == brig[:8] and reg[10:] == brig[10:]


def test_whitespace_normalized():
    assert to_sidc('1st\xa0Tank   Brigade', 'ua') == to_sidc('1st Tank Brigade', 'ua')


def test_uav_replacement_not_doubled_or_in_words():
    assert _prepare_unit_name('UAV Company') == ('[uav] company', None)
    assert _prepare_unit_name('[UAV] Company') == ('[uav] company', None)
    assert _prepare_unit_name('Drone Group of 3rd Brigade') == ('[uav] group', '3rd brigade')
    assert _prepare_unit_name('Quadrone Company')[0] == 'quadrone company'
    assert _prepare_unit_name('Wasp Unit')[0] == '[uav] wasp unit'


def test_of_exceptions_not_split():
    assert _prepare_unit_name('Freedom of Russia Legion') == ('freedom of russia legion', None)


def test_unknown_side_and_pure():
    assert to_sidc('1st Tank Brigade', 'xx')[0][2:4] == '00'
    assert to_sidc('1st Tank Brigade', 'ua') == to_sidc('1st Tank Brigade', 'ua')
