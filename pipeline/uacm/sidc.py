"""Convert military unit names into 20-digit MIL-STD-2525D / APP-6D SIDC strings.

Ported from owlmaps/map-data ``sidc.py`` as a pure function
(``to_sidc(name, side) -> (sidc, custom_text)``); the unit-map I/O helpers
(``check``/``update``) were dropped.

Behavioural changes relative to the original (all intentional):

 1. ``uav``/``drone`` words are now really rewritten to ``[uav]`` (the original
    discarded the ``str.replace`` result). Only whole words are rewritten, and
    never when ``[uav]`` is already present (no ``[[uav]]``).
 2. Name fix ``'wasp unit'`` produced ``'[uav] was unit'``; now ``'[uav] wasp unit'``.
 3. Whitespace is normalized (NBSP, tabs, repeated spaces), before and after
    removing ``(...)`` groups.
 4. Short/ambiguous keywords match on word boundaries instead of substrings
    (army, corps, sof, sbu, sso, bars, omon, pmc, tdf, nbc, cbrn, tank, ship,
    boat, tanker, asw, recon, guard, marine, minsk, saratov, ...). E.g. "Freikorps"
    is no longer a corps, "tanker" is no longer a tank, "leadership" no ship,
    "submarine" no longer a marine.
 5. "army aviation" is not an army echelon.
 6. Echelon word priority is smallest first for the amplifier digit as well
    (original used brigade first, so "Brigade Reconnaissance Battalion"
    became a brigade; now a battalion).
 7. Added echelons: squad (12), platoon (14), battery (15), front (24, like army group).
 8. BARS/OMON/PMC/Wagner echelon overrides only apply when no explicit echelon
    word is present (original could yield inconsistent pairs), and plain "omon"
    (without brackets) now also gets the echelon, like its custom text.
 9. "division of <regiment>" is treated like "division of <brigade>"
    (divizion = battalion).
10. Land unit rules: the trailing ``elif "assault":`` etc. were always true
    (non-empty strings are truthy), making every following branch unreachable
    and turning every unmatched name into infantry. They are now real ``in``
    tests, so unmatched names keep entity 12 / type 00 (maneuver, unspecified).
    Also: duplicate "mountain assault" branch removed; "anti-aircraft missile"
    was shadowed by "missile" (anti-aircraft is now tested first).
11. modifier2 typo 'air asault' fixed (air assault -> modifier2 01).
12. Infantry subtype motorized/mechanized also recognises "motor rifle" and the
    -ised spellings ("mechanised").
13. Added "special forces" -> SOF (12/18), previously only "sof"/"sbu"/"sso".
14. Sea surface: "tanker" no longer gets the ISR modifier (copy/paste bug).
15. Status is a proper string digit; destroyed-ship names match whole words only.
"""
from __future__ import annotations

import re

__all__ = ['to_sidc']

_VERSION = '30'  # APP-6D / 2525D


def _rx(*alts: str, boundary: bool = True) -> re.Pattern[str]:
    """Compile regex alternatives into one pattern, optionally word-bounded."""
    body = '(?:' + '|'.join(alts) + ')'
    if boundary:
        body = rf'(?<!\w){body}(?!\w)'
    return re.compile(body)


# --------------------------------------------------------------------------
# name preparation
# --------------------------------------------------------------------------
_NAME_FIXES = {
    'birds of magyar': '[uav] birds of magyar',
    'hornets of dovbush': '[uav] hornets of dovbush',
    'sons of thunder': '[uav] sons of thunder',
    'wasp unit': '[uav] wasp unit',
}
_OF_EXCEPTIONS = {
    '[uav] birds of magyar',
    'legion of russia battalion',
    '[uav] sons of thunder',
    '[uav] hornets of dovbush',
    'freedom of russia legion',
    'legion of russia legion',
}
_UAV_WORD = re.compile(r'(?<![\w\[])(?:uavs?|drones?)(?![\w\]])')
_PARENS = re.compile(r'\(.+?\)')
_WS = re.compile(r'\s+')  # str patterns: \s includes \xa0


def _normalize_ws(text: str) -> str:
    return _WS.sub(' ', text).strip()


def _prepare_unit_name(name: str) -> tuple[str, str | None]:
    name = _normalize_ws(name.lower())
    name = _NAME_FIXES.get(name, name)

    if '[uav]' not in name:
        name = _UAV_WORD.sub('[uav]', name)

    name = _normalize_ws(_PARENS.sub('', name))

    if ' of ' in name and name not in _OF_EXCEPTIONS:
        child, parent = name.split(' of ', 1)
        return child.strip(), parent.strip()
    return name, None


# --------------------------------------------------------------------------
# side / status
# --------------------------------------------------------------------------
def _get_side(side: str) -> str:
    side = side.lower()
    if side == 'ua':
        return '03'  # friend
    if side == 'ru':
        return '06'  # hostile
    return '00'  # unknown


_DESTROYED = _rx(*(re.escape(n.lower()) for n in (
    'Moskva', 'Ondatra', 'Ivanovets', 'Minsk', 'Rostov na Donu', 'Cesar Kunikov',
    'Novocherkassk', 'Sergey Kotov', 'Askold', 'Saratov',
    'A-50 AEWC RF-93966 / 37 Red', 'A-50U AEWC RF-50610 / 42-Red')))


def _get_status(name: str) -> str:
    return '4' if _DESTROYED.search(name) else '0'


# --------------------------------------------------------------------------
# symbol set
# --------------------------------------------------------------------------
_SS_UAV = _rx(r'\[uav\]', boundary=False)
_SS_INSTALLATION = _rx('air ?base', 'air ?field', 'military base', 'command post',
                       'testing centre', 'aviation center', 'training center')
_SS_ANTI_AIRCRAFT = _rx('anti-aircraft')
_SS_ASW_AIR = _rx('anti-submarine helicopter', 'anti-submarine aviation')
_SS_SUBMARINE = _rx('submarines?')
_SS_AIR = _rx('aviation', 'helicopters?', 'aircraft', 'a-50', 'su-25')
_SS_SEA = _rx('minesweepers?', 'ships?', 'corvettes?', 'tankers?', 'frigates?', 'boats?',
              'cruisers?', 'flotilla', 'oilers?', 'buyan-m')


def _get_symbol_set(name: str) -> str:
    if _SS_UAV.search(name):
        return '10'  # uav units are land units
    if _SS_INSTALLATION.search(name):
        return '20'
    if _SS_ANTI_AIRCRAFT.search(name):
        return '10'
    if _SS_ASW_AIR.search(name):
        return '01'
    if _SS_SUBMARINE.search(name):
        return '35'
    if _SS_AIR.search(name):  # before sea surface
        return '01'
    if _SS_SEA.search(name):
        return '30'
    return '10'


# --------------------------------------------------------------------------
# amplifiers (echelon)
# --------------------------------------------------------------------------
# amplifier1 '1' (brigade and below); smallest first
_SMALL = [
    (_rx('squad'), '2'),
    (_rx('platoon', 'detachment'), '4'),
    (_rx('company', 'batter(?:y|ies)'), '5'),
    (_rx('battalion', 'squadron'), '6'),
    (_rx('regiment'), '7'),
    (_rx('brigade'), '8'),
]
# amplifier1 '2' (division and above)
_LARGE = [
    (_rx('army group', 'front'), '4'),
    (_rx('army corps'), '2'),
    (_rx(r'army(?! aviation)'), '3'),
    (_rx('corps'), '2'),
    (_rx('division'), '1'),
]
_ECHELON_EXCEPTIONS = _rx('bars', 'omon', 'pmc', 'wagner group')
_BATTALION_LIKE = _rx('bars', 'omon', 'pmc')
_WAGNER = _rx('wagner group')
_FAKE_CORPS = {'freikorps volunteer corps', 'russian volunteer corps',
               'muslim corps kavkaz', 'polish volunteer corps'}
_PARENT_BRIGADE_LIKE = _rx('brigade', 'regiment')


def _get_amplifiers(name: str, parent: str | None) -> str:
    a1, a2 = '0', '0'
    for rx, digit in _SMALL:
        if rx.search(name):
            a1, a2 = '1', digit
            break
    if a1 == '0':
        for rx, digit in _LARGE:
            if rx.search(name):
                a1, a2 = '2', digit
                break
    if a1 == '0' and _ECHELON_EXCEPTIONS.search(name):
        a1 = '1'

    # special groups without an explicit echelon word
    if a2 == '0':
        if _BATTALION_LIKE.search(name):
            a1, a2 = '1', '6'
        elif _WAGNER.search(name):
            a1, a2 = '1', '8'  # wagner group was a brigade

    # "64th artillery division of 406th artillery brigade": 'divizion' = battalion
    if parent is not None and a2 == '1' and _PARENT_BRIGADE_LIKE.search(parent):
        a1, a2 = '1', '6'

    if a2 == '2' and name in _FAKE_CORPS:
        a1, a2 = '1', '0'
    return f'{a1}{a2}'


# --------------------------------------------------------------------------
# set B
# --------------------------------------------------------------------------
SetB = tuple[str, str, str, str, str]  # entity, type, subtype, modifier1, modifier2


def _rules(*items: tuple[tuple[str, ...], str, str]) -> list[tuple[re.Pattern[str], str, str]]:
    return [(_rx(*alts), ent, typ) for alts, ent, typ in items]


# First match wins, so order matters (specific before generic).
_LAND_RULES = _rules(
    (('infantry',), '12', '11'),
    ((r'\[uav\]', 'uavs?', 'drones?'), '12', '19'),
    (('air assault', 'mountain assault'), '12', '11'),
    (('tanks?',), '12', '05'),
    (('air defen[sc]e',), '13', '01'),
    (('anti-aircraft',), '13', '01'),  # must precede missile
    (('missiles?', 'rockets?'), '13', '07'),
    (('sof', 'sbu', 'sso', 'special forces'), '12', '18'),
    (('mechani[sz]ed',), '12', '11'),
    (('engineering', 'engineers?', 'support', 'pontoon'), '14', '07'),
    (('artillery',), '13', '03'),
    (('army corps', 'combined arms'), '12', '10'),
    ((r'\[np\]',), '20', '07'),
    (('border guard',), '20', '02'),
    (('rifle',), '12', '11'),
    ((r'\[ng\]',), '14', '17'),
    (('omon',), '14', '00'),
    (('bars',), '12', '00'),
    (('territorial defen[sc]e', 'tdf', 'airborne', 'motori[sz]ed', r'\[territorial\]'), '12', '11'),
    (('cbrn', 'nbc'), '14', '01'),
    (('pmc',), '12', '00'),
    ((r'\[vol\]', 'volunteers?'), '12', '00'),
    (('signal',), '11', '10'),
    (('railway',), '16', '36'),
    (('logistics?',), '16', '02'),
    (('reconnaissance', 'reconnaisse', 'recon'), '12', '13'),
    (('electronic warfare',), '15', '05'),
    (('communications',), '11', '10'),
    (('spetsnaz', 'marines?', 'jager'), '12', '11'),
    (('combined',), '12', '10'),
    ((r'\[dpr\]', r'\[lpr\]'), '12', '11'),
    (('wagner group',), '12', '10'),
    (('special purpose',), '12', '17'),
    (('regiment', 'battalion'), '12', '11'),  # catch-alls
    (('assault', 'airmobile', 'coastal defen[sc]e', 'guards?'), '12', '11'),
)

_LAND_SUBTYPES = [
    (_rx('motori[sz]ed', 'motor rifle'), '04'),
    (_rx('mechani[sz]ed'), '02'),
    (_rx('coastal defen[sc]e'), '05'),
]
_NAVAL = _rx('marines?', 'naval')
_MOUNTAIN = _rx('mountain')
_AIRMOBILE = _rx('airmobile', 'air assault')


def _get_set_b_land_unit(name: str) -> SetB:
    entity, etype, subtype, mod1, mod2 = '12', '00', '00', '00', '00'
    for rx, ent, typ in _LAND_RULES:
        if rx.search(name):
            entity, etype = ent, typ
            break
    if entity == '12' and etype == '11':
        for rx, sub in _LAND_SUBTYPES:
            if rx.search(name):
                subtype = sub
                break
    if _NAVAL.search(name):
        mod1 = '46'
    if _MOUNTAIN.search(name):
        mod2 = '27'
    elif _AIRMOBILE.search(name):
        mod2 = '01'
    return entity, etype, subtype, mod1, mod2


_AIR_FIXED = [(_rx(k), v) for k, v in {
    'mixed': '05', 'bomber': '03', 'fighter': '04', 'tanker': '09', 'transport': '07',
    'assault': '02', 'reconnaissance': '11', 'training': '12', 'combat control': '15',
    'a-50': '16', 'su-25': '04', 'army aviation': '00', 'tactical aviation': '00',
    'naval attack': '18', 'early warning': '16', 'anti-submarine': '18',
}.items()]
_AIR_ROTARY = _rx('helicopters?')


def _get_set_b_air(name: str) -> SetB:
    etype, subtype = '00', '00'
    for rx, sub in _AIR_FIXED:
        if rx.search(name):
            etype, subtype = '01', sub
            break
    if _AIR_ROTARY.search(name):  # rotary wing wins (e.g. anti-submarine helicopter)
        etype, subtype = '02', '00'
    return '11', etype, subtype, '00', '00'


_INSTALL_MILITARY = _rx('training center', 'military base', 'aviation center',
                        'testing centre', 'command post')
_INSTALL_TRANSPORT = _rx('air ?base', 'air ?field')


def _get_set_b_land_installation(name: str) -> SetB:
    etype, subtype = '00', '00'
    if _INSTALL_MILITARY.search(name):
        etype, subtype = '08', '02'
    if _INSTALL_TRANSPORT.search(name):  # overrides, as in the original
        etype, subtype = '13', '01'
    return '12', etype, subtype, '00', '00'


def _get_set_b_sea_subsurface(name: str) -> SetB:
    etype = '01' if _SS_SUBMARINE.search(name) else '00'
    mod1, mod2 = ('08', '02') if 'kilo class' in name else ('00', '00')
    return '11', etype, '00', mod1, mod2


# Groups are evaluated in order, later groups override earlier ones;
# inside a group the first match wins.
_SEA_GROUPS: list[list[tuple[re.Pattern[str], str, str, str]]] = [
    [(_rx('corvettes?'), '12', '02', '05'), (_rx('frigates?'), '12', '02', '04'),
     (_rx('destroyers?'), '12', '02', '03'), (_rx('cruisers?'), '12', '02', '02'),
     (_rx('buyan-m'), '12', '02', '05')],
    [(_rx('landing ship', 'ropucha'), '12', '03', '07')],
    [(_rx('minesweepers?'), '12', '04', '02')],
    [(_rx('patrol'), '12', '05', '02')],
    [(_rx('oilers?', 'tankers?'), '13', '01', '10'), (_rx('intelligence'), '13', '01', '04')],
]
_SEA_MOD1 = [
    (_rx('guided missile', 'karakurt', 'askold', 'tsiklon', 'steregushchiy', 'orekhovo-zuyevo'), '15'),
    (_rx('tarantul'), '16'),
    (_rx('asw'), '03'),
    (_rx('minesweepers?'), '07'),
    (_rx('intelligence'), '06'),
]


def _get_set_b_sea_surface(name: str) -> SetB:
    entity, etype, subtype, mod1 = '12', '00', '00', '00'
    for group in _SEA_GROUPS:
        for rx, ent, typ, sub in group:
            if rx.search(name):
                entity, etype, subtype = ent, typ, sub
                break
    if 'dnieper river flotilla' in name:
        entity, etype, subtype = '12', '05', '02'
    for rx, mod in _SEA_MOD1:
        if rx.search(name):
            mod1 = mod
            break
    return entity, etype, subtype, mod1, '00'


_SET_B = {
    '01': _get_set_b_air,
    '10': _get_set_b_land_unit,
    '20': _get_set_b_land_installation,
    '30': _get_set_b_sea_surface,
    '35': _get_set_b_sea_subsurface,
}


# --------------------------------------------------------------------------
# custom text
# --------------------------------------------------------------------------
_CUSTOM_TEXT = [(_rx(k), v) for k, v in (
    ('bars', 'BARS'), ('omon', 'OMON'), ('pmc', 'PMC'), ('wagner group', 'PMC'),
    (r'\[vol\]', 'VOL'), ('volunteers?', 'VOL'),
)]


def _get_custom_text(name: str) -> str:
    for rx, txt in _CUSTOM_TEXT:
        if rx.search(name):
            return txt
    return ''


# --------------------------------------------------------------------------
# public API
# --------------------------------------------------------------------------
def to_sidc(name: str, side: str) -> tuple[str, str]:
    """Return (20-digit SIDC, custom_text) for a unit name; side is 'ru' or 'ua'."""
    unit, parent = _prepare_unit_name(name)
    symbolset = _get_symbol_set(unit)
    entity, etype, subtype, mod1, mod2 = _SET_B[symbolset](unit)
    sidc = (f'{_VERSION}{_get_side(side)}{symbolset}{_get_status(unit)}0'
            f'{_get_amplifiers(unit, parent)}{entity}{etype}{subtype}{mod1}{mod2}')
    return sidc, _get_custom_text(unit)
