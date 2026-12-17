/**
 * harness/harness-parts.js — Connector and contact parts: Deutsch DT / DTM / DTP part numbers decoded from TE's numbering, a table of
 * Deutsch contacts, and the user's own parts library for everything else (OEM housings, SuperSeal, MX150, "CONN-…" numbers).
 * Needs harness-model.js; harness-wire.js (hwSpec) for the wire-size checks.
 *
 * Deutsch housings decode themselves: <series><style>-<count><P|S>[key][-modifier]
 *   DTM06-4S-E007 = DTM plug, 4 sockets (modifier E007 kept as written); DT04-08PA = DT receptacle, 8 pins, key A.
 *   P = pin contacts, S = socket contacts. The series gives the contact size, wire range and current, the wedgelock
 *   (DT W4P / W4S, DTM WM-4P / WM-4S, DTP WP-4P / WP-4S), the sealing plug for an empty cavity, and the mating half.
 * Deutsch contacts: 0460-… solid pins, 0462-… solid sockets, 1060-… stamped pins, 1062-… stamped sockets (HP_CONTACTS). The size
 *   is in the number (0462-005-20141 = size 20), the crimp barrel's wire range comes from the table.
 *   Sources: TE/Deutsch part numbering as listed by distributors (DigiKey "Common Contacts for TE ICT Deutsch Housings",
 *   element14, RS). Size 20 -201/-202 contacts are listed as 20 AWG by DigiKey and 24–20 AWG by RS; 24–20 is used here.
 *
 * Library: { key (part number, lower case): part }, part = { pn, kind: 'housing' | 'contact', description, cavities, gender: 'pin' |
 *   'socket' | '', size (contact size, text), awgThick, awgThin (wire range, AWG numbers — 14 thick … 20 thin), amps, contacts (part
 *   numbers that fit, comma separated), seal, plug, lock, mate, notes }. A library entry wins over decoding, so a wrong decode can be
 *   corrected by adding the part. Stored as resource names 'part|<key>' (JSON), so the server and backups carry it.
 *
 * hpHousing(pn, lib)  → { pn, series, label, cavities, gender, size, awgThick, awgThin, amps, lock, plug, seal, mate, contacts: [pn],
 *                          source: 'deutsch' | 'library' } | null
 * hpContact(pn, lib)  → { pn, gender, size, awgThick, awgThin, plating, form, label, source } | null
 * harnessPartChecks(model, lib) → [{ severity, where, message, ref: pin record, block }]
 *   one issue per connector and kind of problem (not per cavity), on its first cavity:
 *   contact gender or size that doesn't fit the housing, wire outside the contact's range (with the contact that fits),
 *   more cavities than the housing has, contacts not listed for a library housing, a mate that isn't the housing's mating half.
 * hpFill(connector, lib) → { lock, plug, seal } for the connector's empty BOM fields, from its housing.
 * harnessPartsUsed(model, lib) → [{ pn, kind, count, used: [block ids], info: housing/contact or null }]
 */

/** Deutsch series: contact size, wire range (AWG), current per contact (A), counts made, wedgelock prefix, sealing plug. */
var HP_SERIES = {
    DT:  { size: '16', awgThick: 14, awgThin: 20, amps: 13, counts: [2, 3, 4, 6, 8, 12], lock: 'W', plug: '114017' },
    DTM: { size: '20', awgThick: 16, awgThin: 24, amps: 7.5, counts: [2, 3, 4, 6, 8, 12], lock: 'WM-', plug: '0413-204-2005' },
    DTP: { size: '12', awgThick: 10, awgThin: 14, amps: 25, counts: [2, 4], lock: 'WP-', plug: '114017' }
};

/**
 * Wire sizes a contact holds in practice though they are outside its rated range (from building harnesses), so the check doesn't
 * warn about them: { part (lower case): [awg, …] }. Suggestions still follow the rated range.
 */
var HP_WORKS_OUTSIDE_SPEC = { '0460-202-20141': [18] };

/** Deutsch contacts: [part, 'pin' | 'socket', size, awgThick, awgThin, plating, 'solid' | 'stamped']. */
var HP_CONTACTS = [
    ['0460-202-20141', 'pin', '20', 20, 24, 'nickel', 'solid'], ['0460-202-2031', 'pin', '20', 20, 24, 'gold', 'solid'],
    ['0460-010-20141', 'pin', '20', 16, 18, 'nickel', 'solid'], ['0460-010-2031', 'pin', '20', 16, 18, 'gold', 'solid'],
    ['0462-201-20141', 'socket', '20', 20, 24, 'nickel', 'solid'], ['0462-201-2031', 'socket', '20', 20, 24, 'gold', 'solid'],
    ['0462-005-20141', 'socket', '20', 16, 18, 'nickel', 'solid'], ['0462-005-2031', 'socket', '20', 16, 18, 'gold', 'solid'],
    ['0460-202-16141', 'pin', '16', 16, 20, 'nickel', 'solid'], ['0460-202-1631', 'pin', '16', 16, 20, 'gold', 'solid'],
    ['0460-002-1631', 'pin', '16', 16, 20, 'gold', 'solid'], ['0460-247-16141', 'pin', '16', 16, 20, 'nickel', 'solid'],
    ['0460-247-1631', 'pin', '16', 16, 20, 'gold', 'solid'], ['0460-264-16141', 'pin', '16', 16, 20, 'nickel', 'solid'],
    ['0460-215-16141', 'pin', '16', 14, 14, 'nickel', 'solid'], ['0460-215-1631', 'pin', '16', 14, 14, 'gold', 'solid'],
    ['0462-201-16141', 'socket', '16', 16, 20, 'nickel', 'solid'], ['0462-201-1631', 'socket', '16', 16, 20, 'gold', 'solid'],
    ['0462-004-1631', 'socket', '16', 16, 20, 'gold', 'solid'], ['0462-221-1631', 'socket', '16', 16, 20, 'gold', 'solid'],
    ['0462-209-16141', 'socket', '16', 14, 14, 'nickel', 'solid'], ['0462-209-1631', 'socket', '16', 14, 14, 'gold', 'solid'],
    ['0460-204-12141', 'pin', '12', 12, 14, 'nickel', 'solid'], ['0460-220-1231', 'pin', '12', 12, 14, 'gold', 'solid'],
    ['0460-256-12233', 'pin', '12', 16, 18, 'gold', 'solid'],
    ['0462-203-12141', 'socket', '12', 12, 14, 'nickel', 'solid'], ['0462-210-1231', 'socket', '12', 12, 14, 'gold', 'solid'],
    ['0460-204-08141', 'pin', '8', 8, 10, 'nickel', 'solid'], ['0462-203-08141', 'socket', '8', 8, 10, 'nickel', 'solid'],
    ['0460-204-0490', 'pin', '4', 6, 6, 'nickel', 'solid'], ['0462-203-04141', 'socket', '4', 6, 6, 'nickel', 'solid'],
    ['1060-20-0122', 'pin', '20', 16, 22, 'nickel', 'stamped'], ['1060-20-0144', 'pin', '20', 16, 22, 'gold', 'stamped'],
    ['1060-20-0222', 'pin', '20', 16, 22, 'nickel', 'stamped'], ['1060-20-0244', 'pin', '20', 16, 22, 'gold', 'stamped'],
    ['1062-20-0122', 'socket', '20', 16, 22, 'nickel', 'stamped'], ['1062-20-0144', 'socket', '20', 16, 22, 'gold', 'stamped'],
    ['1062-20-0222', 'socket', '20', 16, 22, 'nickel', 'stamped'], ['1062-20-0244', 'socket', '20', 16, 22, 'gold', 'stamped'],
    ['1062-20-0322', 'socket', '20', 16, 22, 'nickel', 'stamped'], ['1062-20-0344', 'socket', '20', 16, 22, 'gold', 'stamped'],
    ['1062-20-0377', 'socket', '20', 16, 22, 'tin', 'stamped'], ['1062-20-0622', 'socket', '20', 14, 16, 'nickel', 'stamped'],
    ['1060-16-0122', 'pin', '16', 14, 18, 'nickel', 'stamped'], ['1060-16-0144', 'pin', '16', 14, 18, 'gold', 'stamped'],
    ['1060-16-0622', 'pin', '16', 16, 20, 'nickel', 'stamped'], ['1060-16-0644', 'pin', '16', 16, 20, 'gold', 'stamped'],
    ['1060-16-1222', 'pin', '16', 12, 16, 'nickel', 'stamped'],
    ['1062-16-0122', 'socket', '16', 14, 18, 'nickel', 'stamped'], ['1062-16-0144', 'socket', '16', 14, 18, 'gold', 'stamped'],
    ['1062-16-0622', 'socket', '16', 16, 20, 'nickel', 'stamped'], ['1062-16-0644', 'socket', '16', 16, 20, 'gold', 'stamped'],
    ['1062-16-1222', 'socket', '16', 12, 16, 'nickel', 'stamped'],
    ['1060-12-0166', 'pin', '12', 12, 14, 'nickel', 'stamped'], ['1060-12-0144', 'pin', '12', 12, 14, 'gold', 'stamped'],
    ['1060-12-0222', 'pin', '12', 10, 10, 'nickel', 'stamped'],
    ['1062-12-0166', 'socket', '12', 12, 14, 'nickel', 'stamped'], ['1062-12-0144', 'socket', '12', 12, 14, 'gold', 'stamped'],
    ['1062-12-0222', 'socket', '12', 10, 10, 'nickel', 'stamped']
];
/** Sealing plugs for empty cavities, by contact size. */
var HP_SEAL_PLUGS = { '20': '0413-204-2005', '16': '114017', '12': '114017', '8': '114018', '4': '114019' };
var HP_NO_PART = /^(|n\/a|na|none|-|tbd|\?|empty|unused|not used)$/i;
var HP_LIBRARY_PREFIX = 'part|';
var HP_PHOTO_PREFIX = 'photo|';   // photos of built-in (Deutsch) parts: JSON { images: [{ id, mime, w, h, caption, source }] }
var HP_LIBRARY_FIELDS = ['pn', 'kind', 'description', 'cavities', 'gender', 'size', 'awgThick', 'awgThin', 'amps', 'contacts', 'seal', 'plug',
    'lock', 'mate', 'notes'];

var hpContactIndex = null;

function hpKey(pn) {
    return harnessText(pn).replace(/\s+/g, ' ').toLowerCase();
}

function hpLib(lib, pn) {
    return lib && lib[hpKey(pn)] || null;
}

function hpRange(thick, thin) {
    if (thick === null || thick === undefined || thick === '') return '';
    return thick === thin || thin === null || thin === undefined || thin === '' ? thick + ' AWG' : thick + '–' + thin + ' AWG';
}

function hpNum(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
}

function hpList(text) {
    return harnessText(text).split(/[,;\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

/** A Deutsch housing from its part number, or null. */
function hpDeutsch(pn) {
    var t = harnessText(pn).replace(/\s+/g, '').toUpperCase();
    var m = t.match(/^(DTM|DTP|DT)(\d{2})-(\d{1,2})([PS])([A-D])?(?:-([A-Z0-9]+))?$/);
    if (!m) return null;
    var s = HP_SERIES[m[1]], n = parseInt(m[3], 10);
    if (s.counts.indexOf(n) < 0) return null;
    var g = m[4], key = m[5] || '', count = n >= 8 ? (n < 10 ? '0' + n : String(n)) : String(n);
    var gender = g === 'P' ? 'pin' : 'socket', other = g === 'P' ? 'S' : 'P';
    return {
        pn: harnessText(pn), series: m[1], cavities: n, gender: gender, key: key, size: s.size, awgThick: s.awgThick, awgThin: s.awgThin,
        amps: s.amps, lock: s.lock + n + g, plug: s.plug, seal: '', contacts: [],
        mate: m[1] + (g === 'P' ? '06' : '04') + '-' + count + other + key, modifier: m[6] || '',
        label: m[1] + ' ' + (g === 'P' ? 'receptacle' : 'plug') + ', ' + n + ' ' + (g === 'P' ? 'pins' : 'sockets') + (key ? ', key ' + key : '') +
            ' (size ' + s.size + ' contacts, ' + hpRange(s.awgThick, s.awgThin) + ', ' + s.amps + ' A)',
        source: 'deutsch'
    };
}

/**
 * Connector systems named by their contact size: a housing's size may be the system ("Kompakt 1.1") and its contact's the blade
 * ("2.8 mm Bosch"). Bosch Kompakt 1.1 / Kompakt 4, BDK and Jetronic, and TE Junior Power Timer all use 2.8 mm contacts.
 */
var HP_SIZE_SYSTEMS = [[/\bkompakt ?(1\.1|4)\b|\bbdk\b|\bjetronic\b|\bjunior power timer\b|\bjpt\b/i, '2.8mm']];

/** Comparable form of a contact size: a system's contact size, else the millimetre figure ("2.8 mm Bosch" → 2.8mm), else the text. */
function hpSizeKey(size) {
    var t = harnessText(size), m;
    for (var i = 0; i < HP_SIZE_SYSTEMS.length; i++) if (HP_SIZE_SYSTEMS[i][0].test(t)) return HP_SIZE_SYSTEMS[i][1];
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*mm\b/i) || t.match(/^(\d+\.\d+)$/))) return parseFloat(m[1]) + 'mm';   // "1.0" = 1.0 mm; Deutsch "20" stays a size
    return t.toLowerCase().replace(/\s+/g, ' ');
}

function hpHousing(pn, lib) {
    var l = hpLib(lib, pn);
    if (l && l.kind === 'housing') {
        var n = parseInt(l.cavities, 10), thick = hpNum(l.awgThick), thin = hpNum(l.awgThin);
        var parts = [harnessText(l.description), n ? n + ' cavities' : '', l.gender ? l.gender + ' contacts' : '',
            l.size ? 'size ' + l.size : '', hpRange(thick, thin), hpNum(l.amps) ? hpNum(l.amps) + ' A' : ''].filter(Boolean);
        return { pn: l.pn, series: '', cavities: n || null, gender: l.gender || '', key: '', size: harnessText(l.size), awgThick: thick, awgThin: thin,
                 amps: hpNum(l.amps), lock: harnessText(l.lock), plug: harnessText(l.plug), seal: harnessText(l.seal), mate: harnessText(l.mate),
                 contacts: hpList(l.contacts), label: parts.join(', '), source: 'library' };
    }
    return hpDeutsch(pn);
}

function hpContact(pn, lib) {
    var l = hpLib(lib, pn);
    if (l && l.kind === 'contact') {
        var thick = hpNum(l.awgThick), thin = hpNum(l.awgThin);
        return { pn: l.pn, gender: l.gender || '', size: harnessText(l.size), awgThick: thick, awgThin: thin, plating: '', form: '',
                 label: [harnessText(l.description), l.gender, l.size ? 'size ' + l.size : '', hpRange(thick, thin)].filter(Boolean).join(', '), source: 'library' };
    }
    if (!hpContactIndex) {
        hpContactIndex = {};
        HP_CONTACTS.forEach(function (c) { hpContactIndex[c[0].toLowerCase()] = c; });
    }
    var c = hpContactIndex[hpKey(pn).replace(/\s+/g, '')];
    if (!c) return null;
    var also = HP_WORKS_OUTSIDE_SPEC[c[0].toLowerCase()] || [];
    return { pn: c[0], gender: c[1], size: c[2], awgThick: c[3], awgThin: c[4], plating: c[5], form: c[6], alsoAwg: also,
             label: c[6] + ' ' + c[1] + ', size ' + c[2] + ', ' + hpRange(c[3], c[4]) + ', ' + c[5] +
                 (also.length ? ' (also holds ' + also.join(', ') + ' AWG, outside the rating)' : ''), source: 'deutsch' };
}

/** A Deutsch contact like `c` (same gender, size, form, plating if possible) whose barrel takes `awg`, or null. */
function hpContactFor(c, awg) {
    var fits = HP_CONTACTS.filter(function (x) { return x[1] === c.gender && x[2] === c.size && awg >= x[3] && awg <= x[4]; });
    function score(x) { return (x[6] === c.form ? 2 : 0) + (x[5] === c.plating ? 1 : 0); }
    fits.sort(function (a, b) { return score(b) - score(a); });
    return fits.length ? fits[0][0] : null;
}

/** A shield / drain row (cavity or terminal "Shield"): not a contact in a cavity of the housing. */
function hpShieldRow(p) {
    return /^(shield|drain)/i.test(harnessText(p.cavity)) || /^(shield|drain)/i.test(harnessText(p.terminal));
}

function hpWireAwg(rec) {
    if (typeof hwSpec !== 'function') return null;
    var s = hwSpec(rec.wirePn, rec.wire);
    return s.awg !== null ? s.awg : s.mm2 ? Math.round(hwAwgFor(s.mm2)) : null;
}

function hpFill(connector, lib) {
    var h = hpHousing(connector.connector, lib), out = {};
    if (!h) return out;
    if (h.lock && !harnessText(connector.lock)) out.lock = h.lock;
    if (h.plug && !harnessText(connector.plug)) out.plug = h.plug;
    if (h.seal && !harnessText(connector.seal)) out.seal = h.seal;
    return out;
}

function harnessPartChecks(model, lib) {
    var issues = [];
    model.connectors.forEach(function (c) {
        var h = hpHousing(c.connector, lib), groups = {}, order = [];
        function group(key, severity, first, make) {
            if (!groups[key]) { groups[key] = { severity: severity, ref: first, where: [], make: make }; order.push(key); }
            return groups[key];
        }
        c.pins.forEach(function (p) {
            if (!harnessHasWire(p) || !harnessText(p.terminal) || hpShieldRow(p)) return;
            var k = hpContact(p.terminal, lib), awg = hpWireAwg(p), term = harnessText(p.terminal);
            if (h && k) {
                if (h.gender && k.gender && h.gender !== k.gender) {
                    group('gender|' + term, 'error', p, function (w) {
                        return w + ': ' + term + ' is a ' + k.gender + ' contact, but ' + harnessText(c.connector) + ' takes ' + h.gender + ' contacts.';
                    }).where.push(p.cavity);
                } else if (h.size && k.size && hpSizeKey(h.size) !== hpSizeKey(k.size) &&
                           !h.contacts.some(function (x) { return hpKey(x) === hpKey(term); })) {   // a contact the housing lists fits it
                    group('size|' + term, 'error', p, function (w) {
                        return w + ': ' + term + ' is a size ' + k.size + ' contact, but ' + harnessText(c.connector) + ' takes size ' + h.size + '.';
                    }).where.push(p.cavity);
                }
            }
            if (h && h.contacts.length && !h.contacts.some(function (x) { return hpKey(x) === hpKey(term); })) {
                group('listed|' + term, 'warning', p, function (w) {
                    return w + ': ' + term + ' is not one of the contacts listed for ' + h.pn + ' in your parts library (' + h.contacts.join(', ') + ').';
                }).where.push(p.cavity);
            }
            if (awg !== null && k && k.awgThick !== null && k.awgThin !== null && (awg < k.awgThick || awg > k.awgThin) &&
                (k.alsoAwg || []).indexOf(awg) < 0) {
                var better = k.source === 'deutsch' ? hpContactFor(k, awg) : null;
                group('awg|' + term + '|' + awg, 'warning', p, function (w) {
                    return w + ': ' + awg + ' AWG wire in ' + term + ', which takes ' + hpRange(k.awgThick, k.awgThin) +
                        (better ? ' — use ' + better + '.' : awg > k.awgThin ? ' — the crimp won\'t grip a wire this thin.' : ' — the wire is too big for the barrel.');
                }).where.push(p.cavity);
            } else if (awg !== null && !k && h && h.awgThick !== null && (awg < h.awgThick || awg > h.awgThin)) {
                group('hawg|' + awg, 'warning', p, function (w) {
                    return w + ': ' + awg + ' AWG wire, but ' + h.pn + ' takes ' + hpRange(h.awgThick, h.awgThin) + ' (the seal may not seal).';
                }).where.push(p.cavity);
            }
        });
        if (h && h.cavities) {
            var listed = c.pins.filter(function (p) { return harnessText(p.cavity) && !hpShieldRow(p); }).length;
            if (listed > h.cavities) {
                issues.push({ severity: 'warning', where: c.id, block: c.id, ref: null,
                    message: c.id + ' lists ' + listed + ' cavities, but ' + h.pn + ' has ' + h.cavities + '.' });
            }
        }
        var mate = harnessText(c.mateConn);
        if (HP_NO_PART.test(mate)) mate = '';
        if (h && h.mate && mate) {
            var m = hpHousing(mate, lib), want = hpHousing(h.mate, lib);
            var fits = h.source === 'library' ? hpKey(mate) === hpKey(h.mate) || (m && m.mate && hpKey(m.mate) === hpKey(h.pn)) :
                m && want && m.series === want.series && m.cavities === want.cavities && m.gender === want.gender && (!want.key || !m.key || m.key === want.key);
            if (!fits) {
                issues.push({ severity: 'warning', where: c.id, block: c.id, ref: null,
                    message: c.id + ': mate connector ' + mate + ' doesn\'t mate with ' + h.pn + ' — its mating half is ' + h.mate + '.' });
            }
        }
        order.forEach(function (k) {
            var g = groups[k], n = g.where.length;
            var where = n === 1 ? harnessEndpointName(c.id, g.where[0]) : c.id + ' cavities ' + g.where.join(', ');
            issues.push({ severity: g.severity, where: harnessEndpointName(c.id, g.where[0]), block: c.id, ref: g.ref, message: g.make(where) });
        });
    });
    return issues;
}

function harnessPartsUsed(model, lib) {
    var by = {}, list = [];
    function add(pn, kind, block) {
        var t = harnessText(pn).replace(/\s+/g, ' ');
        if (HP_NO_PART.test(t) || /^shield$/i.test(t)) return;
        var k = kind + '|' + t.toLowerCase();
        if (!by[k]) {
            by[k] = { pn: t, kind: kind, count: 0, used: [], info: kind === 'housing' ? hpHousing(t, lib) : hpContact(t, lib) };
            list.push(by[k]);
        }
        by[k].count++;
        if (by[k].used.indexOf(block) < 0) by[k].used.push(block);
    }
    model.connectors.forEach(function (c) {
        add(c.connector, 'housing', c.id);
        add(c.mateConn, 'housing', c.id + ' (mate)');
        c.pins.forEach(function (p) { if (harnessHasWire(p)) add(p.terminal, 'contact', c.id); });
    });
    return list.sort(function (a, b) {
        return (a.kind === b.kind ? 0 : a.kind === 'housing' ? -1 : 1) || (!!a.info === !!b.info ? 0 : a.info ? 1 : -1) || b.count - a.count;
    });
}

// ---- The library in storage (resource names 'part|<key>', JSON) ----------------------------------------------------------

/** { key: part } from stored resource names. Needs harness-store.js (hsResourceNames). */
function hpLoadLibrary() {
    return hsResourceNames().catch(function () { return {}; }).then(function (names) {
        var lib = {};
        Object.keys(names || {}).forEach(function (k) {
            if (k.indexOf(HP_LIBRARY_PREFIX) !== 0) return;
            try { var p = JSON.parse(names[k]); if (p && p.pn) lib[k.slice(HP_LIBRARY_PREFIX.length)] = p; } catch (e) { /* not ours */ }
        });
        return lib;
    });
}

/**
 * Key of the stored photos for a part the built-in Deutsch reference knows: a housing by series, side and cavity count ('dt04-12p' =
 * DT 12-way receptacle, 'dtm06-4s' = DTM 4-way plug; keying letters and modifiers share it), a contact by its part number. '' for
 * anything else.
 */
function hpPhotoKey(pn) {
    var d = hpDeutsch(pn);
    if (d) return d.series.toLowerCase() + (d.gender === 'pin' ? '04' : '06') + '-' + d.cavities + (d.gender === 'pin' ? 'p' : 's');
    var c = hpContact(pn, null);
    return c ? c.pn.toLowerCase() : '';
}

/** { key: { images } } — photos of built-in parts, from stored resource names ('photo|<key>'). */
function hpLoadPhotos() {
    return hsResourceNames().catch(function () { return {}; }).then(function (names) {
        var out = {};
        Object.keys(names || {}).forEach(function (k) {
            if (k.indexOf(HP_PHOTO_PREFIX) !== 0) return;
            try { var r = JSON.parse(names[k]); if (r && r.images && r.images.length) out[k.slice(HP_PHOTO_PREFIX.length)] = r; } catch (e) { /* not ours */ }
        });
        return out;
    });
}

/** Store the photos of a built-in part (null or no images removes them). */
function hpSavePhotos(key, rec) {
    var text = rec && rec.images && rec.images.length ? JSON.stringify(rec) : '';
    if (hsBackend === 'server') return apiSaveResourceName(HP_PHOTO_PREFIX + key, text);
    if (hsBackend === 'browser') return saveResourceName(HP_PHOTO_PREFIX + key, text);
    return Promise.resolve();
}

/** Store one part (null removes the part under `key`). In-memory storage keeps nothing. */
function hpSavePart(key, part) {
    var text = part ? JSON.stringify(part) : '';
    if (hsBackend === 'server') return apiSaveResourceName(HP_LIBRARY_PREFIX + key, text);
    if (hsBackend === 'browser') return saveResourceName(HP_LIBRARY_PREFIX + key, text);
    return Promise.resolve();
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { hpSizeKey: hpSizeKey, HP_WORKS_OUTSIDE_SPEC: HP_WORKS_OUTSIDE_SPEC, hpDeutsch: hpDeutsch, hpHousing: hpHousing, hpContact: hpContact, hpContactFor: hpContactFor, hpFill: hpFill,
        harnessPartChecks: harnessPartChecks, harnessPartsUsed: harnessPartsUsed, hpPhotoKey: hpPhotoKey, HP_CONTACTS: HP_CONTACTS, HP_SERIES: HP_SERIES };
}
