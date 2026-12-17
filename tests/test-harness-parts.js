/**
 * test-harness-parts.js — Harness Builder parts (harness/harness-parts.js): Deutsch DT/DTM/DTP housings decoded from their part numbers,
 * Deutsch contacts, the user's parts library, and the checks (contact gender/size vs housing, wire vs contact range, cavity count,
 * mating half), plus filling a connector's lock and plug.
 * Run: node tests/test-harness-parts.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON });
['harness/harness-model.js', 'harness/harness-diagram.js', 'harness/harness-build.js', 'harness/harness-wire.js', 'harness/harness-parts.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var H = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }

function pin(cavity, terminal, wire, remote) {
    return { cavity: cavity, terminal: terminal, wirePn: '', wire: wire, function: '', note: '', remote: remote || 'Unterminated', chassis: '', cable: '' };
}
function conn(id, part, pins, mate) {
    return { id: id, title: id, sheet: '', connector: part, boot: '', mateConn: mate || '', matePin: '', notes: '', pins: pins };
}
function messages(model, lib) { return H.harnessPartChecks(model, lib || {}).map(function (i) { return i.severity + ' ' + i.message; }); }

test('Deutsch housings decode from the part number', function () {
    var h = H.hpDeutsch('DTM06-4S-E007');
    assert.deepStrictEqual(plain([h.series, h.cavities, h.gender, h.size, h.awgThick, h.awgThin, h.amps, h.lock, h.plug, h.mate, h.modifier]),
        ['DTM', 4, 'socket', '20', 16, 24, 7.5, 'WM-4S', '0413-204-2005', 'DTM04-4P', 'E007']);
    h = H.hpDeutsch('DT04-08PA');
    assert.deepStrictEqual(plain([h.series, h.cavities, h.gender, h.key, h.lock, h.plug, h.mate]), ['DT', 8, 'pin', 'A', 'W8P', '114017', 'DT06-08SA']);
    assert.strictEqual(H.hpDeutsch('DTP06-2S').lock, 'WP-2S');
    assert.strictEqual(H.hpDeutsch('dtm 04-12pb').mate, 'DTM06-12SB', 'case and spaces are ignored');
    assert.strictEqual(H.hpDeutsch('DT06-5S'), null, 'no 5-way DT');
    assert.strictEqual(H.hpDeutsch('DTM12'), null, 'shorthand is not a part number');
    assert.strictEqual(H.hpDeutsch('AMP Superseal 34 Pin'), null);
});

test('Deutsch contacts and the contact that fits a wire', function () {
    var c = H.hpContact('0462-005-20141');
    assert.deepStrictEqual(plain([c.gender, c.size, c.awgThick, c.awgThin, c.form]), ['socket', '20', 16, 18, 'solid']);
    assert.strictEqual(H.hpContactFor(c, 22), '0462-201-20141');
    assert.strictEqual(H.hpContactFor(H.hpContact('0462-005-2031'), 22), '0462-201-2031', 'keeps gold plating');
    assert.strictEqual(H.hpContactFor(H.hpContact('1060-16-0622'), 14), '1060-16-0122', 'keeps stamped');
    assert.strictEqual(H.hpContact('SSC-N'), null);
});

test('checks: wrong gender, wrong size, wire outside the contact range — one issue per connector and problem', function () {
    var m = { name: 'T', sheets: [], splices: [], connectors: [
        conn('A', 'DTM06-4S-E007', [pin('1', '0462-005-20141', '22 AWG White'), pin('2', '0462-005-20141', '22 AWG Green'),
                                     pin('3', '0462-005-20141', '18 AWG Red'), pin('4', '0460-202-20141', '22 AWG Black')]),
        conn('B', 'DTM04-6P', [pin('1', '0460-202-16141', '18 AWG Red')]),
        conn('C', 'DT06-2S', [pin('1', 'SSC-N', '12 AWG Red')])] };
    var got = messages(m);
    assert.ok(got.indexOf('warning A cavities 1, 2: 22 AWG wire in 0462-005-20141, which takes 16–18 AWG — use 0462-201-20141.') >= 0, got.join('\n'));
    assert.ok(got.indexOf('error A.4: 0460-202-20141 is a pin contact, but DTM06-4S-E007 takes socket contacts.') >= 0, got.join('\n'));
    assert.ok(got.indexOf('error B.1: 0460-202-16141 is a size 16 contact, but DTM04-6P takes size 20.') >= 0, got.join('\n'));
    assert.ok(got.indexOf('warning C.1: 12 AWG wire, but DT06-2S takes 14–20 AWG (the seal may not seal).') >= 0, 'unknown contact: the housing range', got.join('\n'));
    var first = H.harnessPartChecks(m, {})[0];
    assert.strictEqual(first.ref, m.connectors[0].pins[0], 'tied to the first cavity');
});

test('checks: cavity count and the mating half', function () {
    var m = { name: 'T', sheets: [], splices: [], connectors: [
        conn('A', 'DTM06-2S', [pin('1', '', ''), pin('2', '', ''), pin('3', '', '')], 'DTM04-2P'),
        conn('B', 'DTM06-2S', [pin('1', '', '')], 'DT04-2P'),
        conn('C', 'DTM06-12SA', [pin('1', '', '')], 'DTM04-12PB'),
        conn('D', 'DTM06-12SA', [pin('1', '', '')], 'N/A')] };
    m.connectors[1].pins.push(pin('SHIELD', 'SHIELD', 'Shield'));   // a drain row is not a cavity of the housing
    var got = messages(m);
    assert.ok(got.indexOf('warning A lists 3 cavities, but DTM06-2S has 2.') >= 0, got.join('\n'));
    assert.ok(!got.some(function (t) { return /^warning B lists/.test(t) || /SHIELD/.test(t); }), got.join('\n'));
    assert.ok(got.some(function (t) { return /B: mate connector DT04-2P doesn't mate with DTM06-2S — its mating half is DTM04-2P/.test(t); }));
    assert.ok(got.some(function (t) { return /C: mate connector DTM04-12PB .* DTM04-12PA/.test(t); }), 'key must match');
    assert.strictEqual(got.filter(function (t) { return /^warning (A|D): mate/.test(t); }).length, 0, 'the right mate, and N/A, are fine');
});

test('parts library: own housings and contacts, overrides, listed contacts', function () {
    var lib = {
        'amp superseal 34': { pn: 'AMP Superseal 34', kind: 'housing', description: 'SuperSeal 1.0 34 way', cavities: '34', gender: 'socket',
                              size: '1.0', awgThick: '18', awgThin: '22', contacts: 'SSC-N', lock: 'LOCK-34', plug: 'PLUG-1.0' },
        'ssc-n': { pn: 'SSC-N', kind: 'contact', gender: 'socket', size: '1.0', awgThick: '18', awgThin: '22' },
        'dtm06-2s': { pn: 'DTM06-2S', kind: 'housing', cavities: '2', gender: 'socket', size: '20', lock: 'MY-LOCK' }
    };
    var h = H.hpHousing('amp superseal 34', lib);
    assert.deepStrictEqual(plain([h.source, h.cavities, h.lock, h.contacts]), ['library', 34, 'LOCK-34', ['SSC-N']]);
    assert.strictEqual(H.hpHousing('DTM06-2S', lib).lock, 'MY-LOCK', 'a library entry overrides the decoded part number');
    var m = { name: 'T', sheets: [], splices: [], connectors: [
        conn('M1', 'AMP Superseal 34', [pin('1', 'SSC-N', '22 AWG White'), pin('2', 'SSC-N', '14 AWG Red'), pin('3', 'OTHER-1', '22 AWG White')])] };
    var got = messages(m, lib);
    assert.ok(got.indexOf('warning M1.2: 14 AWG wire in SSC-N, which takes 18–22 AWG — the wire is too big for the barrel.') >= 0, got.join('\n'));
    assert.ok(got.some(function (t) { return /M1\.3: OTHER-1 is not one of the contacts listed/.test(t); }));
    assert.deepStrictEqual(plain(H.hpFill(m.connectors[0], lib)), { lock: 'LOCK-34', plug: 'PLUG-1.0' });
    m.connectors[0].lock = 'KEEP';
    assert.deepStrictEqual(plain(H.hpFill(m.connectors[0], lib)), { plug: 'PLUG-1.0' }, 'filled fields are kept');
});

test('parts used: housings, mates and contacts, unknown first', function () {
    var m = { name: 'T', sheets: [], splices: [], connectors: [
        conn('A', 'DTM06-2S', [pin('1', '0462-201-20141', '22 AWG White'), pin('2', 'XYZ', '22 AWG White')], 'DTM04-2P'),
        conn('B', 'Mystery', [pin('1', 'XYZ', '22 AWG White')], 'N/A')] };
    var used = H.harnessPartsUsed(m, {}).map(function (u) { return u.kind + ' ' + u.pn + ' ' + u.count + ' ' + (u.info ? 'known' : '?'); });
    assert.deepStrictEqual(plain(used), ['housing Mystery 1 ?', 'housing DTM06-2S 1 known', 'housing DTM04-2P 1 known', 'contact XYZ 2 ?', 'contact 0462-201-20141 1 known']);
});

test('photo keys of built-in parts: one per Deutsch series, side and count, one per contact', function () {
    assert.strictEqual(H.hpPhotoKey('DT04-2P'), 'dt04-2p');
    assert.strictEqual(H.hpPhotoKey('DT04-12PA'), 'dt04-12p');
    assert.strictEqual(H.hpPhotoKey('DTM06-4S-E007'), 'dtm06-4s');
    assert.strictEqual(H.hpPhotoKey('dtp06-2s'), 'dtp06-2s');
    assert.strictEqual(H.hpPhotoKey('DT04-08PA'), 'dt04-8p', '08 and 8 are the same count');
    assert.strictEqual(H.hpPhotoKey('0462-201-16141'), '0462-201-16141');
    assert.strictEqual(H.hpPhotoKey('33472-1206'), '');
    assert.strictEqual(H.hpPhotoKey(''), '');
});

test('sizes: a connector system matches its contact size; a listed contact fits', function () {
    assert.strictEqual(H.hpSizeKey('Kompakt 1.1'), H.hpSizeKey('2.8 mm Bosch'));
    assert.strictEqual(H.hpSizeKey('1.0'), H.hpSizeKey('1.0 mm'));
    assert.notStrictEqual(H.hpSizeKey('20'), H.hpSizeKey('16'));
    assert.notStrictEqual(H.hpSizeKey('1.5 mm'), H.hpSizeKey('2.8 mm'));
    var lib = {
        'bosch 1928403968': { pn: 'Bosch 1928403968', kind: 'housing', cavities: '3', gender: 'socket', size: 'Kompakt 1.1' },
        'conn-11561': { pn: 'CONN-11561', kind: 'contact', gender: 'socket', size: '2.8 mm Bosch', awgThick: '16', awgThin: '20' },
        'other-hsg': { pn: 'OTHER-HSG', kind: 'housing', cavities: '1', gender: 'socket', size: 'Odd name', contacts: 'CONN-11561' } };
    var m = { name: 'S', sheets: [], splices: [], connectors: [
        { id: 'INMAP', title: 'INMAP', sheet: '', connector: 'Bosch 1928403968', boot: '', pins: ['1', '2', '3'].map(function (n) {
            return { cavity: n, terminal: 'CONN-11561', wirePn: 'M22759/32-20-9', wire: '20 AWG White', function: '', note: '', remote: '', chassis: '', cable: '' }; }) },
        { id: 'X', title: 'X', sheet: '', connector: 'OTHER-HSG', boot: '', pins: [
            { cavity: '1', terminal: 'CONN-11561', wirePn: 'M22759/32-20-9', wire: '20 AWG White', function: '', note: '', remote: '', chassis: '', cable: '' }] }] };
    var got = H.harnessPartChecks(m, lib).map(function (i) { return i.message; });
    assert.ok(!got.some(function (t) { return /takes size/.test(t); }), got.join('\n'));
});

test('wire sizes a contact holds outside its rating: no warning', function () {
    function m(pn, wire) {
        return { name: 'W', sheets: [], splices: [], connectors: [{ id: 'P', title: 'P', sheet: '', connector: 'DTM04-2P', boot: '', pins: [
            { cavity: '1', terminal: pn, wirePn: '', wire: wire, function: '', note: '', remote: '', chassis: '', cable: '' }] }] };
    }
    function awgIssues(model) { return H.harnessPartChecks(model, {}).filter(function (i) { return /AWG wire/.test(i.message); }).length; }
    assert.strictEqual(awgIssues(m('0460-202-20141', '18 AWG Red')), 0, '18 AWG in 0460-202-20141 works');
    assert.strictEqual(awgIssues(m('0460-202-20141', '16 AWG Red')), 1, '16 AWG still warns');
    assert.strictEqual(awgIssues(m('0462-201-20141', '18 AWG Red')), 1, 'only the listed contact');
    assert.ok(/also holds 18 AWG/.test(H.hpContact('0460-202-20141').label));
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); } catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); }
});
console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
