#!/usr/bin/env python3
"""
Median speed predictions of common boat models, from public ORC certificates.

    python3 -I scripts/build-boats.py FOLDER [public/boats/boats.json]

FOLDER holds one file a year, ALL2019.json, ALL2020.json and so on: a Python literal, a list of
certificates with `boat` (type, builder, year, sizes) and `vpp` (angles 52 to 150 degrees, wind speeds,
one row of speeds an angle, and for each wind the best angle and VMG upwind and downwind).

The certificates are read as data, never run. The spellings of one model are brought together
(« J-109 », « J 109 », « J/109 »); one boat counts once, by its latest certificate; modified boats and
those far from the others are left out; what is kept is the median of the rest. Nothing written out
tells one boat from another: no owner, no boat name, no sail number.
"""
import ast
import collections
import glob
import json
import os
import re
import statistics
import sys
import unicodedata

ANGLES = [52, 60, 75, 90, 110, 120, 135, 150]
WINDS = [6, 8, 10, 12, 14, 16, 20, 24]
CURVES = ['beat_angle', 'beat_vmg', 'run_angle', 'run_vmg'] + [str(a) for a in ANGLES]

MIN_BOATS = 3
"""Fewer boats than this say nothing sure of a model."""
RARE = {'JPK', 'Pogo', 'Nitro', 'Caparos', 'RM', 'Django', 'Figaro'}
"""Asked for by name: kept with one or two boats, and the count is shown."""
MIN_OTHERS = 6
"""Models of builders not listed below."""
SAME_SPEED = 0.025
"""Two versions of a model within this mean gap are one model."""
OUTLIER = 0.05
"""A boat this far from the median of its model, on average, is something else."""
OUTLIER_LOA = 0.05

MODIFIED = re.compile(r'\bMOD(IF\w*|\.)?(?![A-Z])|\bPROTO|ONE[- ]?OFF|\bCUSTOM|SPECIAL|\bSPESI|UNKNOWN|KJOL')


def clean(text):
    text = unicodedata.normalize('NFKD', text or '').replace('Ø', 'O').encode('ascii', 'ignore').decode().upper()
    text = text.replace('^', '.').replace("'", '').replace('"', '').replace('_', ' ')
    return re.sub(r'\s+', ' ', text).strip()


def dotted(number):
    """1010 → 10.10, 12.5 → 12.50; three figures stay as they are (960)."""
    if re.fullmatch(r'1\d{3}', number):
        return f'{number[:2]}.{number[2:]}'
    if re.fullmatch(r'\d+\.\d', number):
        return f'{number}0'
    return number


def three(number):
    """9.60 → 960."""
    return number.replace('.', '') if re.fullmatch(r'\d\.\d\d', number) else number


# (brand, pattern, name): the name is made of the pattern's groups, what follows it is a version.
# The first pattern that matches wins.
N = r'(\d+(?:\.\d+)?)'
RULES = [
    # --- Class boats
    ('Class 40', r'^(?:CLASSE? ?40|AKILARIA.*CL(?:ASS)? ?40|POGO CLASSE? 40|AXION 40 CLASS 40)(?!\d)', lambda m: 'Class 40'),
    ('Mini 6.50', r'^(?:(?:CLASSE )?MINI (?:650|6\.50?)|MINI TRANSAT|ZERO 6\.50?|COCO 6\.50?|MACH 6\.50?|POGO (?:650|6\.50?|2)(?![\d.]))', lambda m: 'Mini 6.50'),
    ('TP 52', r'^(?:TP|TRANSPAC) ?-?52', lambda m: 'TP 52'),
    ('GP', r'^GP ?-?(26|42)', lambda m: f'GP {m[1]}'),
    ('IC 37', r'^IC ?-?37', lambda m: 'IC 37'),
    ('Cape 31', r'^CAPE ?31', lambda m: 'Cape 31'),
    ('SB20', r'^(?:SB ?20|LASER SB ?3)', lambda m: 'SB20'),
    ('L-30', r'^L-?30', lambda m: 'L30'),
    ('Fareast', r'^FAR ?EAST ?(\d+R?)', lambda m: f'Fareast {m[1]}'),
    # --- Beneteau
    ('Beneteau', r'^(?:BENETEAU )?FIGARO (?:BENETEAU )?(?:3|III)$|^BENETEAU FIGARO 3', lambda m: 'Figaro 3'),
    ('Beneteau', r'^(?:BENETEAU )?FIGARO (?:BENETEAU )?(?:2|II)$', lambda m: 'Figaro 2'),
    ('Beneteau', r'^(?:BENETEAU )?FIGARO(?: 1| BENETEAU)?$', lambda m: 'Figaro 1'),
    ('Beneteau', r'^(?:BENETEAU )?(?:FIRST|1ST) CL(?:ASS|\.) ?(8|10|12|7[.,]5|EUROPE|CHALLENGE)', lambda m: 'First Class ' + m[1].replace(',', '.').title()),
    ('Beneteau', r'^(?:BENETEAU )?FIRST ?(\d+) ?(S5|S7|F5)', lambda m: f'First {m[1]}{m[2].lower()}'),
    ('Beneteau', r'^(?:BENETEAU )?(?:FIRST )?10 ?R\b', lambda m: 'First 10R'),
    ('Beneteau', r'^(?:BENETEAU )?FIRST ?' + N + r'\.?', lambda m: f'First {m[1]}'),
    ('Beneteau', r'^(?:BENETEAU )?OCEANIS (?:CLIPPER )?' + N, lambda m: f'Oceanis {m[1]}'),
    ('Beneteau', r'^(?:BENETEAU )?SENSE ' + N, lambda m: f'Sense {m[1]}'),
    ('Beneteau', r'^BENETEAU (\d+) ?(S5|S7|F5)', lambda m: f'First {m[1]}{m[2].lower()}'),
    ('Beneteau', r'^BENETEAU (\d\d\.7)', lambda m: f'First {m[1]}'),
    ('Beneteau', r'^BENETEAU (\d+R?)', lambda m: f'Beneteau {m[1]}'),
    # --- Jeanneau
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?SUN ?FAST ?' + N, lambda m: f'Sun Fast {m[1]}'),
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?(?:SUN ?OD+(?:YSSEY)?|SO) ?(\d+(?:\.\d)?)(?: ?\.?(I|DS)\b)?', lambda m: f'Sun Odyssey {m[1]}' + (f"{'i' if m[2] == 'I' else ' DS'}" if m[2] else '')),
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?SUN ?(LIGHT|RISE|SHINE|LEGENDE|MAGIC|KISS|WAY|CHARM|DANCE|WIND)S? ?(\d+)', lambda m: f'Sun {m[1].title()} {m[2]}'),
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?SUN FIZZ', lambda m: 'Sun Fizz'),
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?SUN (2000|2500)', lambda m: f'Sun {m[1]}'),
    ('Jeanneau', r'^(?:JEANN(?:EAU)? )?J\.?O\.?D\.? ?35|^JEANNEAU ONE ?DESIG', lambda m: 'JOD 35'),
    ('Jeanneau', r'^(?:JEANNEAU )?(MELODY|RUSH|FANTASIA|SYMPHONIE|FLIRT)', lambda m: m[1].title()),
    ('Jeanneau', r'^(?:JEANNEAU )?GIN FIZZ', lambda m: 'Gin Fizz'),
    ('Jeanneau', r'^(?:JEANNEAU )?SELECTION(?: 37)?', lambda m: 'Sélection 37'),
    ('Jeanneau', r'^JEANNEAU (?:YACHTS? )?(5\d|6\d)', lambda m: f'Jeanneau Yachts {m[1]}'),
    # --- J Boats
    ('J/Boats', r'^J[ /-]*(\d+)', lambda m: f"J/{m[1]}{'E' if m[1] == '112' else ''}"),
    # --- JPK, Pogo and their like
    ('JPK', r'^JPK ?' + N + r'( FC)?', lambda m: f'JPK {three(dotted(m[1]))}' + (' FC' if m[2] else '')),
    ('Pogo', r'^POGO ?' + N, lambda m: f"Pogo {dotted(m[1]) if '.' in m[1] else m[1]}"),
    ('RM', r'^RM ?(\d+(?:\.\d+)?)', lambda m: f"RM {m[1].replace('.', '')}"),
    ('Django', r'^DJANGO ?(\d+(?:\.\d+)?)', lambda m: f"Django {m[1].replace('.', '')}"),
    ('Nitro', r'^NITRO ?80', lambda m: 'Nitro 80'),
    ('Caparos', r'^CAPAROS ?(\d*)', lambda m: f'Caparos {m[1]}'.strip()),
    ('Seascape', r'^SEASCAPE ?(\d+)', lambda m: f'Seascape {m[1]}'),
    ('Ofcet', r'^OFCET ?(\d+)', lambda m: f'Ofcet {m[1]}'),
    # --- Archambault
    ('Archambault', r'^(?:ARCHAMB?AULT )?GRAND[ -]*SURPRISE', lambda m: 'Grand Surprise'),
    ('Archambault', r'^(?:ARCHAMB?AULT )?SURPRISE', lambda m: 'Surprise'),
    ('Archambault', r'^(?:ARCHAMB?AULT )?M ?-?34', lambda m: 'M34'),
    ('Archambault', r'^(?:ARCHAMB?AULT )A?[ -]*(27|31|35|40)(?!\d)|^A[ -]?(27|31|35|40)(?!\d)', lambda m: f'A{m[1] or m[2]}'),
    # --- X-Yachts
    ('X-Yachts', r'^IMX[ -]*(\d+)', lambda m: f'IMX {m[1]}'),
    ('X-Yachts', r'^XP[ -]*(\d+)', lambda m: f'Xp {m[1]}'),
    ('X-Yachts', r'^XC[ -]*(\d+)', lambda m: f'Xc {m[1]}'),
    ('X-Yachts', r'^X[ -]*(\d\.\d)', lambda m: f'X{m[1]}'),
    ('X-Yachts', r'^X[ -]*(\d{2,3})(?!\d)', lambda m: f'X-{m[1]}'),
    # --- Nautor Swan
    ('Swan', r'^(?:CLUB ?SWAN|CS) ?(36|42|50|125)|^SWAN (36|42|50) ?(?:CS|CLUB|NYYC)', lambda m: f'ClubSwan {m[1] or m[2]}'),
    ('Swan', r'^(?:NAUTOR )?SWAN ?(\d+)', lambda m: f'Swan {m[1]}'),
    # --- Cruisers and cruiser-racers
    ('Bavaria', r'^BAVARIA B ?/?ONE|^B/ONE', lambda m: 'B/One'),
    ('Bavaria', r'^BAVARIA (?:CR(?:UISER)?) ?(\d+S?)', lambda m: f'Cruiser {m[1]}'),
    ('Bavaria', r'^BAVARIA C ?(\d+)', lambda m: f'C{m[1]}'),
    ('Bavaria', r'^BAVARIA (\d+) ?(MATCH|CR(?:UISER)?|HOLIDAY|VISION|OCEAN)?', lambda m: f'Bavaria {m[1]}' + (' ' + ('Cruiser' if m[2].startswith('CR') else m[2].title()) if m[2] else '')),
    ('Hanse', r'^HANSE ?(\d+)', lambda m: f'Hanse {m[1]}'),
    ('Dehler', r'^DEHLER (?:OPTIMA )?(?:DB ?1)', lambda m: 'DB1'),
    ('Dehler', r'^(?:DEHLER )?OPTIMA (\d+)', lambda m: f'Optima {m[1]}'),
    ('Dehler', r'^DEHLER ?(\d+)', lambda m: f'Dehler {m[1]}'),
    ('Elan', r'^ELAN ?((?:E|S)?\d+)', lambda m: f'Elan {m[1]}'),
    ('Dufour', r'^DUFOUR (\d+) ?(?:(P(?:ERF\w*|\b)\.?)|(E\b)|(GL|GRAND LARGE)|(CLASSIC))?', lambda m: f'Dufour {m[1]}' + (' Performance' if m[2] else ' E' if m[3] else ' GL' if m[4] else ' Classic' if m[5] else '')),
    ('Grand Soleil', r'^(?:GRAND SOLEIL|GS) ?(\d+)', lambda m: f'Grand Soleil {m[1]}'),
    ('Gib’Sea', r'^GIB ?SEA ?(\d+)', lambda m: f'Gib’Sea {m[1]}'),
    ('Comet', r'^COMET ?(\d+(?:\.\d+)?)', lambda m: f"Comet {m[1].replace('10.50', '1050')}"),
    ('Solaris', r'^SOLARIS (?:ONE ?)?(\d+)', lambda m: f'Solaris {m[1]}'),
    ('Italia', r'^ITALIA (?:YACHTS )?(\d+\.98)', lambda m: f'Italia {m[1]}'),
    ('Hallberg-Rassy', r'^(?:HALLBERG[ -]?RASSY|HR) ?(\d+)', lambda m: f'Hallberg-Rassy {m[1]}'),
    ('Wauquiez', r'^(?:WAUQUIEZ )?CENTURION ?(\d+)', lambda m: f'Centurion {m[1]}'),
    ('Allures', r'^ALLURES ' + N, lambda m: f'Allures {m[1]}'),
    ('Melges', r'^MELGES ?(\d+)', lambda m: f'Melges {m[1]}'),
    ('Farr', r'^(?:FARR )?PLATU ?25', lambda m: 'Platu 25'),
    ('Farr', r'^MUMM ?(30|36)', lambda m: f'Mumm {m[1]}'),
    ('Farr', r'^FARR ?(\d+)(?:\.(\d\d))?', lambda m: f"Farr {m[1]}{m[2] or ''}"),
    ('Tartan', r'^TAR ?10/LS ?10|^TARTAN (?:TEN|10)(?!\d)', lambda m: 'Tartan 10'),
    ('Van de Stadt', r'^VAN DE STADT (\d+)', lambda m: f'Van de Stadt {m[1]}'),
    ('C&C', r'^C ?& ?C ?(\d+)', lambda m: f'C&C {m[1]}'),
    ('Albin', r'^(?:ALBIN )?(EXPRESS|BALLAD|NOVA|CUMULUS|ALPHA|VEGA|SCAMPI)(?! \d)', lambda m: f'Albin {m[1].title()}'),
]
SIMPLE = {
    'SALONA': 'Salona', 'SYDNEY': 'Sydney', 'KER': 'Ker', 'MAT': 'M.A.T.', 'MORE': 'More', 'NAJAD': 'Najad',
    'ARCONA': 'Arcona', 'COMFORTINA': 'Comfortina', 'LUFFE': 'Luffe', 'FINNGULF': 'Finngulf',
    'FINNFLYER': 'Finnflyer', 'BALTIC': 'Baltic', 'OMEGA': 'Omega', 'MAXI': 'Maxi', 'CARTER': 'Carter',
    'CONTESSA': 'Contessa', 'SIGMA': 'Sigma', 'SADLER': 'Sadler', 'WINNER': 'Winner', 'ETAP': 'Etap',
    'ESSE': 'Esse', 'CONRAD': 'Conrad', 'ICE': 'ICE', 'SLY': 'Sly', 'NEO': 'Neo', 'FEELING': 'Feeling',
    'MOODY': 'Moody', 'OYSTER': 'Oyster', 'CONTEST': 'Contest', 'AZUREE': 'Azuree', 'SANTA CRUZ': 'Santa Cruz',
    'OLSON': 'Olson', 'TARTAN': 'Tartan', 'SABRE': 'Sabre', 'LINJETT': 'Linjett', 'WESTERLY': 'Westerly',
    'COOKSON': 'Cookson', 'SOTO': 'Soto', 'DELTA': 'Delta', 'DELPHIA': 'Delphia', 'LANDMARK': 'Landmark', 'UFO': 'UFO',
    'YOUNG': 'Young', 'PUMA': 'Puma', 'FURIA': 'Furia', 'RO': 'RO', 'BANNER': 'Banner', 'AVANCE': 'Avance',
}
RULES += [(name, '^' + word + r'[ -]?(\d+(?:\.\d+)?)', (lambda name: lambda m: f'{name} {m[1]}')(name)) for word, name in SIMPLE.items()]
RULES = [(brand, re.compile(pattern), name) for brand, pattern, name in RULES]

ALSO = {'Seascape 18': 'First 18', 'Seascape 24': 'First 24', 'Seascape 27': 'First 27', 'Platu 25': 'Beneteau 25', 'ClubSwan 42': 'NYYC 42', 'Mumm 30': 'Farr 30', 'Beneteau 25': 'Platu 25'}
"""Other names a model is looked for under."""


def identify(kind):
    """(brand, model, version) of a type as written on the certificate; brand « » for the others."""
    for brand, pattern, name in RULES:
        m = pattern.search(kind)
        if m:
            return brand, name(m), re.sub(r'[^A-Z0-9.]+', ' ', kind[m.end():]).strip()
    base = re.sub(r'\b(OD|ONE DESIGN|CLASS)\b', '', re.sub(r'\([^)]*\)', '', kind)).strip(' -').replace('H-BOOT', 'H-BOAT')
    # Short words are initials more often than names (BH 36, ILC 40, IF)
    return '', ' '.join(w if len(w) < 4 and w not in ('GAY', 'BLU') else w.title() for w in base.split()), ''


def curves(vpp):
    """The speeds of one certificate, by row then wind; None when something is missing or cannot be."""
    # Lists or tuples, and rows named by a number or by a text, depending on the year
    vpp = {str(k): v for k, v in vpp.items()}
    if list(vpp.get('angles') or ()) != ANGLES or list(vpp.get('speeds') or ()) not in (WINDS, WINDS[:-1]):
        return None
    out = {}
    for key in CURVES:
        row = vpp.get(key)
        if not isinstance(row, (list, tuple)) or len(row) != len(vpp['speeds']) or not all(isinstance(v, (int, float)) and 0 < v <= 180 for v in row):
            return None
        out[key] = row
    if any(v > 60 for key in CURVES if 'angle' not in key for v in out[key]):
        return None
    if any(not 25 <= a <= 60 for a in out['beat_angle']) or any(not 120 <= a <= 180 for a in out['run_angle']):
        return None
    return out


def median_curves(boats):
    out = {}
    for key in CURVES:
        row = [statistics.median(b['curves'][key][i] for b in boats) for i in range(7)]
        # Only the later certificates go to 24 knots: their own ratio is applied, so that the last wind
        # does not come from other boats than the rest
        far = [b['curves'][key][7] / b['curves'][key][6] for b in boats if len(b['curves'][key]) == 8]
        if len(far) >= min(MIN_BOATS, len(boats)):
            row.append(row[6] * statistics.median(far))
        out[key] = row
    return out


def gap(a, b):
    """Mean relative gap between two sets of speeds (angles apart)."""
    keys = [k for k in CURVES if 'angle' not in k]
    return statistics.mean(abs(a[k][i] / b[k][i] - 1) for k in keys for i in range(7))


def settle(boats):
    """Without the boats that are something else under the same name."""
    while True:
        middle = median_curves(boats)
        loa = statistics.median(b['loa'] for b in boats)
        kept = [b for b in boats if gap(b['curves'], middle) <= OUTLIER and abs(b['loa'] / loa - 1) <= OUTLIER_LOA]
        if len(kept) == len(boats):
            return boats
        if not kept:
            return []
        boats = kept


def read(folder):
    """One boat once, by its latest certificate: {(brand, model): {version: [boat, ...]}}."""
    latest = {}
    total = 0
    for path in sorted(glob.glob(os.path.join(folder, 'ALL[0-9][0-9][0-9][0-9].json'))):
        with open(path, encoding='utf-8') as f:
            certificates = ast.literal_eval(f.read())
        total += len(certificates)
        for c in certificates:
            boat = c.get('boat') or {}
            kind = clean(boat.get('type'))
            speeds = curves(c.get('vpp') or {})
            loa = (boat.get('sizes') or {}).get('loa') or 0
            if len(kind) < 2 or MODIFIED.search(kind) or not speeds or not 5 <= loa <= 40:
                continue
            brand, model, version = identify(kind)
            sail = re.sub(r'\W', '', str(c.get('sailnumber') or '').upper())
            year = boat.get('year') or 0
            # Only used here, to count a boat once
            latest[(brand, model, sail or id(c))] = {'version': version, 'curves': speeds, 'loa': loa, 'year': year if 1930 < year < 2100 else None}
    models = collections.defaultdict(lambda: collections.defaultdict(list))
    for (brand, model, _), boat in latest.items():
        models[(brand, model)][boat['version']].append(boat)
    return total, len(latest), models


VERSION_NAMES = {'OD': 'One Design', 'ONE DESIGN': 'One Design', 'SQ': 'SQ', 'TROPHY': 'Trophy', 'SPORT': 'Sport', 'CLASSIC': 'Classic', 'SPIRIT': 'Spirit'}


def split_versions(versions):
    """Versions of a model as fast as each other are one: [(suffix, boats)]."""
    groups = {v: settle(boats) for v, boats in versions.items()}
    groups = {v: b for v, b in groups.items() if b}
    if not groups:
        return []
    main = '' if len(groups.get('', [])) >= MIN_BOATS else max(groups, key=lambda v: len(groups[v]))
    base = median_curves(groups[main])
    loa = statistics.median(b['loa'] for b in groups[main])
    same, others = list(groups[main]), []
    for v, boats in sorted(groups.items()):
        if v == main:
            continue
        near = [b for b in boats if abs(b['loa'] / loa - 1) <= OUTLIER_LOA]
        if near and gap(median_curves(near), base) <= SAME_SPEED:
            same += near
        # A bare number or a code of the measurer says nothing to a sailor
        elif len(boats) >= MIN_BOATS and re.fullmatch(r'[A-Z]{1,8}( [A-Z]{2,8})?|E|R', v):
            others.append((VERSION_NAMES.get(v, v), boats))
    return [('', settle(same))] + others


def years(boats):
    known = sorted(b['year'] for b in boats if b['year'])
    if not known:
        return [None, None]
    cut = len(known) // 20
    return [known[cut], known[-1 - cut]]


def hundredths(values):
    return [round(v * 100) for v in values]


def main(folder, target):
    total, kept, models = read(folder)
    out = []
    for (brand, model), versions in models.items():
        for suffix, boats in split_versions(versions):
            least = 1 if brand in RARE or model.startswith('Figaro') else MIN_BOATS if brand else MIN_OTHERS
            # « 35 » alone names no boat
            if len(boats) < least or not brand and re.fullmatch(r'\d{1,2}', model):
                continue
            c = median_curves(boats)
            name = f'{model} {suffix}'.strip()
            entry = [brand, name, round(statistics.median(b['loa'] for b in boats), 2), *years(boats), len(boats),
                     [round(a) for a in c['beat_angle']], hundredths(c['beat_vmg']), [round(a) for a in c['run_angle']], hundredths(c['run_vmg']),
                     [hundredths(c[str(a)]) for a in ANGLES]]
            if name in ALSO:
                entry.append(ALSO[name])
            out.append(entry)
    natural = lambda text: [int(p) if p.isdigit() else p.lower() for p in re.split(r'(\d+)', text)]
    out.sort(key=lambda e: (e[0] == '', e[0].lower(), natural(e[1])))
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    with open(target, 'w', encoding='utf-8') as f:
        f.write('{"v":1,"twa":%s,"tws":%s,"boats":[\n' % (json.dumps(ANGLES), json.dumps(WINDS)))
        f.write(',\n'.join(json.dumps(e, ensure_ascii=False, separators=(',', ':')) for e in out))
        f.write('\n]}\n')
    print(f'{total} certificates, {kept} boats, {len(out)} models, {sum(e[5] for e in out)} boats in them, {os.path.getsize(target)} bytes')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'boats', 'boats.json'))
