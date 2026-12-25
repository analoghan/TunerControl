/**
 * test-harness-layout.js — Harness Builder layout (harness/harness-layout.js): wire routes and cut lengths from branch lengths,
 * bundle diameters (M22759 table, M27500 cable jackets, estimates), heat shrink sizing, sleeving pieces on the BOM, lengths used by the
 * BOM and voltage drop, renames and the drawing.
 * Run: node tests/test-harness-layout.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON });
['harness/harness-model.js', 'harness/harness-diagram.js', 'harness/harness-build.js', 'harness/harness-cable.js', 'harness/harness-wire.js',
 'harness/harness-layout.js', 'harness/harness-diff.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var H = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= (tol || 0.01), (msg || '') + ' ' + a + ' ≠ ' + b); }

function pin(cavity, wirePn, wire, remote) {
    return { cavity: cavity, terminal: '', wirePn: wirePn, wire: wire, function: '', note: '', remote: remote, chassis: '', cable: '' };
}
function conn(id, pins) {
    return { id: id, title: id, sheet: '', connector: '', boot: '', mateConn: '', matePin: '', notes: '', pins: pins };
}
/** ECU → SENS (a wire and a shielded pair), ECU and SENS grounds to splice SPL, an ECU ground to an eyelet. */
function model() {
    return { name: 'T', sheets: [], lengthUnit: 'mm', connectors: [
        conn('ECU', [pin('1', 'M22759/32-22-9', '22 AWG White', 'SENS.1'), pin('2', 'M22759/32-22-0', '22 AWG Black', 'SPL'),
            pin('3', 'M22759/32-18-0', '18 AWG Black', 'Eyelet (engine block)'), pin('4', 'M27500-22TG2T14', '22 AWG White', 'SENS.3'),
            pin('5', 'M27500-22TG2T14', '22 AWG Blue', 'SENS.4')]),
        conn('SENS', [pin('1', 'M22759/32-22-9', '22 AWG White', 'ECU.1'), pin('2', 'M22759/32-22-0', '22 AWG Black', 'SPL'),
            pin('3', 'M27500-22TG2T14', '22 AWG White', 'ECU.4'), pin('4', 'M27500-22TG2T14', '22 AWG Blue', 'ECU.5')])],
        splices: [{ id: 'SPL', sheet: '', type: 'Solder sleeve', boot: '', wires: [
            { end: 'ECU.2', wirePn: 'M22759/32-22-0', wire: '22 AWG Black', function: '' },
            { end: 'SENS.2', wirePn: 'M22759/32-22-0', wire: '22 AWG Black', function: '' }] }] };
}
/** ECU —1000— B1 —500— SENS, B1 —200— GND; the splice sits at B1. */
function laidOut() {
    var m = model();
    var e = H.hlAddPoint(m, 'ECU', ['ECU']), b = H.hlAddPoint(m, 'B1', ['SPL']), s = H.hlAddPoint(m, 'SENS', ['SENS']), g = H.hlAddPoint(m, 'GND');
    H.hlAddSegment(m, e.id, b.id, 1000);
    H.hlAddSegment(m, b.id, s.id, 500);
    H.hlAddSegment(m, b.id, g.id, 200);
    return { m: m, ids: { ecu: e.id, b1: b.id, sens: s.id, gnd: g.id } };
}
function wires(m) {
    var w = H.harnessCutList(m);
    H.harnessCables(m, w);
    return w;
}
function byFrom(w, label, to) { return w.filter(function (x) { return x.from.label === label && (!to || x.to.label === to); })[0]; }

test('routes and cut lengths come from the branch lengths', function () {
    var L = laidOut(), m = L.m, w = wires(m), r = H.harnessApplyLayout(m, w);
    assert.strictEqual(byFrom(w, 'ECU.1').layoutMm, 1500, 'ECU – B1 – SENS');
    assert.strictEqual(byFrom(w, 'ECU.2').layoutMm, 1000, 'to the splice at B1');
    assert.strictEqual(byFrom(w, 'ECU.1').lengthFrom, 'layout');
    assert.strictEqual(byFrom(w, 'ECU.1').length, 1500);
    assert.strictEqual(H.hlRouteText(r, byFrom(w, 'ECU.1').route), 'ECU – B1 – SENS');
    var eyelet = byFrom(w, 'ECU.3');
    assert.strictEqual(eyelet.layoutMm, null, 'the eyelet end has no point yet');
    assert.ok(r.problems.some(function (p) { return /at no connector or splice/.test(p.message) && p.keys.indexOf(eyelet.key) >= 0; }), 'eyelet end reported');
    m.layout.ends[eyelet.key] = L.ids.gnd;
    w = wires(m); H.harnessApplyLayout(m, w);
    assert.strictEqual(byFrom(w, 'ECU.3').layoutMm, 1200);
});

test('end allowance, service loop and rounding', function () {
    var L = laidOut(), m = L.m;
    m.layout.settings = { endMm: 20, servicePct: 10, roundMm: 10 };
    var w = wires(m);
    H.harnessApplyLayout(m, w);
    assert.strictEqual(byFrom(w, 'ECU.1').layoutMm, 1700, '(1500 + 2 × 20) × 1.1 = 1694 → 1700');
    // A wire to an eyelet gets the end allowance at both ends; a wire into "nothing" (outside) only at its cavity.
    m.layout.ends[byFrom(w, 'ECU.3').key] = L.ids.gnd;
    w = wires(m); H.harnessApplyLayout(m, w);
    assert.strictEqual(byFrom(w, 'ECU.3').layoutMm, 1370, '(1200 + 40) × 1.1 = 1364 → 1370');
});

test('a length entered on the cut list wins; BOM and voltage drop use the length in use', function () {
    var L = laidOut(), m = L.m, w = wires(m);
    var k = byFrom(w, 'ECU.1').key;
    H.harnessSetLength(m, k, 1800);
    H.harnessApplyLayout(m, w);
    assert.deepStrictEqual([byFrom(w, 'ECU.1').length, byFrom(w, 'ECU.1').lengthFrom, byFrom(w, 'ECU.1').layoutMm], [1800, 'entered', 1500]);
    var bom = H.harnessBom(m, w), white = bom.wire.filter(function (x) { return x.part.indexOf('M22759/32-22-9') === 0; })[0];
    assert.strictEqual(white.length, 1800);
    m.layout.settings.wastePct = 10;
    bom = H.harnessBom(m, w);
    white = bom.wire.filter(function (x) { return x.part.indexOf('M22759/32-22-9') === 0; })[0];
    assert.strictEqual(white.length, 1980, 'waste % on the BOM total');
    H.harnessSetWireData(m, byFrom(w, 'ECU.2').key, 'load', '2');
    var row = H.harnessElectrical(m, w)[0];
    assert.strictEqual(row.length, 1, 'ECU.2 to the splice: 1000 mm from the layout');
    assert.ok(row.dropV > 0);
});

test('wire and cable diameters', function () {
    var m = model();
    near(H.hlWireOd(m, 'M22759/32-22-9', '').mm, 0.043 * 25.4);
    assert.strictEqual(H.hlWireOd(m, 'M22759/32-22-9', '').from, 'table');
    near(H.hlWireOd(m, 'M22759/16-18-6', '').mm, 0.071 * 25.4);
    var est = H.hlWireOd(m, 'TXL-18', '18 AWG Red');
    assert.strictEqual(est.from, 'estimate');
    assert.ok(est.mm > 1.3 && est.mm < 1.8, 'about the size of 18 AWG thin-wall wire: ' + est.mm);
    assert.strictEqual(H.hlWireOd(m, 'Mystery', 'Mystery').from, 'unknown');
    var cable = { pn: 'M27500-22TG2T14', conductors: [], shields: [], type: { conductors: 2, shielded: true } };
    near(H.hlCableOd(m, cable).mm, 2 * 0.043 * 25.4 + 0.8, 0.01, 'two /32 conductors + shield + jacket ≈ 3.0 mm');
    near(H.hlCableOd(m, { pn: 'M27500-22TG3U00', conductors: [], shields: [], type: null }).mm, 2.155 * 0.043 * 25.4, 0.01, 'no shield, no jacket');
    H.hlEnsure(m).od['m27500-22tg2t14'] = 3.2;
    assert.deepStrictEqual(plain(H.hlCableOd(m, cable)), { mm: 3.2, from: 'entered', note: '' });
    assert.strictEqual(H.hlBundleMm([2]), 2);
    near(H.hlBundleMm([1, 1]), 2);
    near(H.hlBundleMm([1, 1, 1, 1, 1, 1, 1]), 3, 0.001, 'seven equal wires: one in the middle, six round it');
    near(H.hlBundleMm(new Array(30).fill(1)), Math.sqrt(30 / 0.75));
    assert.strictEqual(H.hlBundleMm([5, 1]), 6, 'two items side by side');
    assert.ok(H.hlBundleMm([5, 1, 1]) >= 5, 'never smaller than the largest item');
});

test('bundle diameter per branch counts a cable once', function () {
    var L = laidOut(), m = L.m, w = wires(m);
    m.layout.ends[byFrom(w, 'ECU.3').key] = L.ids.gnd;
    var r = H.harnessLayout(m, w), trunk = r.segments[0];
    // ECU.1, ECU.2, ECU.3 and the pair's jacket.
    assert.deepStrictEqual([trunk.wires.length, trunk.bundle.items, trunk.bundle.estimated], [5, 4, 1]);
    var d22 = 0.043 * 25.4, d18 = 0.060 * 25.4, pair = 2 * d22 + 0.8;
    near(trunk.bundle.mm, 2.414 * Math.sqrt((2 * d22 * d22 + d18 * d18 + pair * pair) / 4), 0.001);
    assert.strictEqual(r.segments[2].bundle.items, 1, 'only the eyelet wire runs to GND');
});

test('heat shrink sizing', function () {
    var fit = H.hlSleeveFit({ type: 'DR-25', size: '' }, 4.45, 15);
    assert.strictEqual(fit.recommended.size, '1/4"', '4.45 mm + 15 % = 5.1 mm: 3/16" (4.8 mm) is too tight');
    assert.strictEqual(fit.problem, '');
    fit = H.hlSleeveFit({ type: 'DR-25', size: '3/16"' }, 4.45, 15);
    assert.strictEqual(fit.severity, 'warning');
    assert.ok(/less than 15 % room/.test(fit.problem));
    fit = H.hlSleeveFit({ type: 'DR-25', size: '1/8"' }, 4.45, 15);
    assert.strictEqual(fit.severity, 'error');
    fit = H.hlSleeveFit({ type: 'DR-25', size: '3/8"' }, 4.45, 15);
    assert.ok(/stays loose/.test(fit.problem), '3/8" shrinks only to 4.8 mm');
    fit = H.hlSleeveFit({ type: 'DR-25', size: '1/4"' }, 4.45, 15);
    assert.deepStrictEqual([fit.problem, fit.chosen.size], ['', '1/4"']);
    fit = H.hlSleeveFit({ type: 'DR-25', size: '' }, 60, 15);
    assert.ok(/bigger than the largest/.test(fit.problem));
    assert.strictEqual(H.hlSleeveFit({ type: 'Techflex 1/2', size: '' }, 4, 15).problem, '', 'sleeving we have no sizes for is not checked');
});

test('sleeving on the BOM: one piece through a bend, a new piece at each fork', function () {
    var L = laidOut(), m = L.m;
    m.layout.segments[0].sleeve = { type: 'DR-25', size: '' };
    m.layout.segments[1].sleeve = { type: 'DR-25', size: '' };
    var w = wires(m), r = H.harnessLayout(m, w);
    var parts = plain(r.sleeving);
    // ECU – B1 (bundle 4.0 mm → 3/16"? no: recommended per branch) and B1 – SENS are different sizes or split at the fork at B1.
    var total = parts.reduce(function (s, x) { return s + x.count; }, 0);
    assert.strictEqual(total, 2, JSON.stringify(parts));
    // Take GND off: B1 is now a bend, and the two branches with the same sleeve and size are one piece.
    m.layout.segments[0].sleeve = { type: 'DR-25', size: '1/4"' };
    m.layout.segments[1].sleeve = { type: 'DR-25', size: '1/4"' };
    H.hlRemoveSegment(m, m.layout.segments[2].id);
    r = H.harnessLayout(m, w);
    assert.deepStrictEqual(plain(r.sleeving), [{ part: 'DR-25 1/4"', count: 1, mm: 1500, missingLengths: 0 }]);
    var bom = H.harnessBom(m, w);
    assert.deepStrictEqual(plain(bom.sleeving.map(function (x) { return [x.part, x.count, x.length]; })), [['DR-25 1/4"', 1, 1500]]);
    assert.ok(H.harnessBomCsv(m, bom).indexOf('Sleeving,"DR-25 1/4""",1,1500 mm,') >= 0, 'quoted for the inch mark');
});

test('problems: not placed, no route, no length, loops and pieces', function () {
    var m = model();
    var e = H.hlAddPoint(m, 'ECU', ['ECU']), s = H.hlAddPoint(m, 'SENS', ['SENS']);
    var w = wires(m), r = H.harnessLayout(m, w);
    function has(re, sev) { return r.problems.some(function (p) { return re.test(p.message) && (!sev || p.severity === sev); }); }
    assert.ok(has(/SPL/, 'warning') && has(/not placed/), 'the splice has no point');
    assert.ok(has(/can't be routed/, 'error'), 'no branch joins ECU and SENS');
    var seg = H.hlAddSegment(m, e.id, s.id, null);
    r = H.harnessLayout(m, w);
    assert.ok(has(/has no length/, 'warning'));
    assert.strictEqual(byFrom(w, 'ECU.1').route, undefined, 'harnessLayout alone does not touch the wires');
    assert.strictEqual(r.routes[byFrom(w, 'ECU.1').key].cutMm, null);
    seg.mm = 900;
    var b = H.hlAddPoint(m, 'B');
    H.hlAddSegment(m, e.id, b.id, 100);
    H.hlAddSegment(m, b.id, s.id, 100);
    r = H.harnessLayout(m, w);
    assert.ok(has(/loop/, 'info'));
    assert.strictEqual(r.routes[byFrom(w, 'ECU.1').key].mm, 200, 'the shorter way round the loop');
    H.hlAddSegment(m, b.id, b.id, 10);
    r = H.harnessLayout(m, w);
    assert.ok(has(/starts and ends at B/, 'warning'));
    H.hlRemoveSegment(m, m.layout.segments[m.layout.segments.length - 1].id);
    H.hlAddPoint(m, 'Lonely', ['SPL']);
    r = H.harnessLayout(m, w);
    assert.ok(has(/2 pieces/, 'info'));
});

test('placing every block, moving and removing points, and renames', function () {
    var m = model();
    assert.strictEqual(H.hlPlaceAll(m), 3);
    assert.strictEqual(H.hlPlaceAll(m), 0, 'nothing left to place');
    var ecu = m.layout.points[0];
    H.hlPlaceBlock(m, 'SPL', ecu.id);
    assert.deepStrictEqual(plain(ecu.blocks), ['ECU', 'SPL']);
    assert.deepStrictEqual(plain(m.layout.points[2].blocks), [], 'taken off its old point');
    var w = wires(m), eyelet = byFrom(w, 'ECU.3');
    m.layout.ends[eyelet.key] = ecu.id;
    H.hlRenameBlock(m, 'ECU', 'M142.A');
    assert.deepStrictEqual([ecu.name, plain(ecu.blocks)], ['M142.A', ['M142.A', 'SPL']]);
    assert.strictEqual(m.layout.ends[H.hbWireKey('M142.A.3', '~M142.A.3')], ecu.id, 'wire-end keys follow the rename');
    H.hlAddSegment(m, ecu.id, m.layout.points[1].id, 300);
    H.hlRemovePoint(m, ecu.id);
    assert.deepStrictEqual([m.layout.points.length, m.layout.segments.length, Object.keys(m.layout.ends).length], [2, 0, 0]);
});

test('drawing: every point placed, branches drawn, positions kept once moved', function () {
    var L = laidOut(), m = L.m, w = wires(m), r = H.harnessLayout(m, w);
    var pos = H.hlPositions(m);
    assert.strictEqual(Object.keys(pos).length, 4);
    Object.keys(pos).forEach(function (k) { assert.ok(isFinite(pos[k].x) && isFinite(pos[k].y)); });
    assert.ok(pos[L.ids.sens].x > pos[L.ids.ecu].x, 'the longest run goes across');
    var svg = H.hlDrawSvg(m, r, { selected: m.layout.segments[0].id });
    assert.strictEqual((svg.match(/data-segment=/g) || []).length, 3);
    assert.ok(svg.indexOf('1000 mm · 4 wires · Ø4.2') >= 0, svg.slice(0, 400));
    assert.ok(/hl-sel/.test(svg));
    m.layout.points.forEach(function (p, i) { p.x = i * 10; p.y = 5; });
    assert.deepStrictEqual(plain(H.hlPositions(m)[L.ids.gnd]), { x: 30, y: 5 });
    m.lengthUnit = 'in';
    assert.ok(H.hlDrawSvg(m, r, {}).indexOf('39.37 in') >= 0);
});

test('the revision compare lists layout changes, not moved points', function () {
    var a = laidOut().m, b = JSON.parse(JSON.stringify(a));
    b.layout.points.forEach(function (p, i) { p.x = i; p.y = i; });
    assert.strictEqual(H.harnessDiff(a, b).same, true, 'dragging the drawing is not a change');
    b.layout.segments[0].mm = 1100;
    b.layout.segments[1].sleeve = { type: 'DR-25', size: '1/4"' };
    b.layout.settings.endMm = 20;
    H.hlPlaceBlock(b, 'SPL', b.layout.points[3].id);
    H.hlAddSegment(b, b.layout.points[0].id, b.layout.points[3].id, 50);
    var d = H.harnessDiff(a, b);
    assert.deepStrictEqual(plain(d.layout), [
        { item: 'Branch B1 – ECU length', before: 1000, after: 1100 },
        { item: 'Branch B1 – SENS sleeving', before: '', after: 'DR-25 1/4"' },
        { item: 'Branch ECU – GND', before: '', after: 50 },
        { item: 'SPL sits at', before: 'B1', after: 'GND' },
        { item: 'Extra at each end (mm)', before: '', after: '20' }]);
    assert.ok(/5 layout changes/.test(H.harnessDiffSummary(d)));
    // A connector renamed between the revisions: its branches and placement follow.
    var c = JSON.parse(JSON.stringify(a));
    c.connectors[0].id = 'M142.A';
    c.connectors[1].pins.forEach(function (p) { p.remote = p.remote.replace(/^ECU\./, 'M142.A.'); });
    c.splices[0].wires[0].end = 'M142.A.2';
    H.hlRenameBlock(c, 'ECU', 'M142.A');
    assert.deepStrictEqual(plain(H.harnessDiff(a, c).layout), []);
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); } catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 30).join('\n    ')); }
});
console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
