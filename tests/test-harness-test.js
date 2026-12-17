/**
 * test-harness-test.js — Harness Builder continuity test sheet and wire marker labels (harness/harness-test.js): circuits through
 * splices, continuity steps from a reference cavity, isolation pairs (cables, supply vs ground on small connectors, neighbouring
 * cavities), the system sheet across mated connectors, and label text / CSV.
 * Run: node tests/test-harness-test.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON, Map: Map });
['harness/harness-model.js', 'harness/harness-diagram.js', 'harness/harness-system.js', 'harness/harness-build.js', 'harness/harness-cable.js',
 'harness/harness-wire.js', 'harness/harness-test.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var H = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function pin(cavity, wire, fn, remote, extra) {
    return Object.assign({ cavity: cavity, terminal: 'T-1', wirePn: 'M22759/32-22-9', wire: wire, function: fn, note: '', remote: remote, chassis: '', cable: '' }, extra || {});
}
function row(end, wire, fn, extra) {
    return Object.assign({ wirePn: 'M22759/32-22-9', wire: wire, function: fn, end: end, cable: '' }, extra || {});
}

/** ECU with a 5 V reference and sensor ground spliced to two sensors, a signal, a shielded pair and a ground eyelet. */
function model() {
    return { name: 'T', sheets: [], connectors: [
        { id: 'ECU', title: 'ECU', sheet: '', connector: '', boot: '', pins: [
            pin('1', '22 AWG Red', '5V Reference A', 'SPL.5V'),
            pin('2', '22 AWG Black', 'Sensor Ground A', 'SPL.0V'),
            pin('3', '22 AWG White', 'MAP Signal', 'MAP.2'),
            pin('4', '22 AWG White', 'Knock 1 +', 'KNOCK.1', { wirePn: 'M27500-22TG2T14', wire: '22 AWG White (Shielded 2)', cable: 'KNK' }),
            pin('5', '22 AWG Blue', 'Knock 1 -', 'KNOCK.2', { wirePn: 'M27500-22TG2T14', wire: '22 AWG Blue (Shielded 2)', cable: 'KNK' }),
            pin('6', '22 AWG Black', 'Ignition Coil 1 Signal', 'Unterminated'),
            pin('7', '18 AWG Black', 'Battery Ground', 'Eyelet (block)')] },
        { id: 'MAP', title: 'MAP', sheet: '', connector: '', boot: '', pins: [
            pin('1', '22 AWG Red', '5V Reference A', 'SPL.5V'),
            pin('2', '22 AWG White', 'MAP Signal', 'ECU.3'),
            pin('3', '22 AWG Black', 'Sensor Ground A', 'SPL.0V')] },
        { id: 'TPS', title: 'TPS', sheet: '', connector: '', boot: '', pins: [
            pin('A', '22 AWG Red', '5V Reference A', 'SPL.5V'),
            pin('B', '22 AWG Black', 'Sensor Ground A', 'SPL.0V')] },
        { id: 'KNOCK', title: 'KNOCK', sheet: '', connector: '', boot: '', pins: [
            pin('1', '22 AWG White', 'Knock 1 +', 'ECU.4', { wirePn: 'M27500-22TG2T14', wire: '22 AWG White (Shielded 2)', cable: 'KNK' }),
            pin('2', '22 AWG Blue', 'Knock 1 -', 'ECU.5', { wirePn: 'M27500-22TG2T14', wire: '22 AWG Blue (Shielded 2)', cable: 'KNK' })] }],
        splices: [
            { id: 'SPL.5V', type: 'Solder', boot: '', notes: '', wires: [row('ECU.1', '22 AWG Red', '5V Reference A'), row('MAP.1', '22 AWG Red', '5V Reference A'),
                row('TPS.A', '22 AWG Red', '5V Reference A')] },
            { id: 'SPL.0V', type: 'Solder', boot: '', notes: '', wires: [row('ECU.2', '22 AWG Black', 'Sensor Ground A'), row('MAP.3', '22 AWG Black', 'Sensor Ground A'),
                row('TPS.B', '22 AWG Black', 'Sensor Ground A')] }] };
}

function plain(x) { return JSON.parse(JSON.stringify(x)); }
function labels(list) { return plain(list.map(function (x) { return x.label; })); }

test('supply and ground from the function text', function () {
    assert.strictEqual(H.htKind('Sensor Ground A'), 'ground');
    assert.strictEqual(H.htKind('5V Reference A'), 'supply');
    assert.strictEqual(H.htKind('12V Ignition'), 'supply');
    assert.strictEqual(H.htKind('Dash Power Ground'), 'ground', 'ground wins');
    assert.strictEqual(H.htKind('Ignition Coil 1 Signal'), '', 'a signal is not a supply');
    assert.strictEqual(H.htKind('Sensor 6.3V Signal'), 'supply', 'unless it names a voltage');
    assert.strictEqual(H.htKind('MAP Signal'), '');
});

test('circuits join through splices; terminals and loose ends are points', function () {
    var m = model(), nets = H.harnessNets(m, H.harnessCutList(m));
    var ref = nets.filter(function (n) { return n.name === '5V Reference A'; })[0];
    assert.deepStrictEqual(labels(ref.points), ['ECU.1', 'MAP.1', 'TPS.A']);
    assert.deepStrictEqual(plain(ref.splices), ['SPL.5V']);
    assert.strictEqual(ref.kind, 'supply');
    var gnd = nets.filter(function (n) { return n.name === 'Battery Ground'; })[0];
    assert.deepStrictEqual(labels(gnd.points), ['ECU.7', 'Eyelet (block) (wire from ECU.7)']);
    var coil = nets.filter(function (n) { return n.name === 'Ignition Coil 1 Signal'; })[0];
    assert.strictEqual(coil.points.length, 2, 'the loose end of an unterminated wire can be probed');
});

test('continuity: every other end against a reference on the busiest connector', function () {
    var m = model(), plan = H.harnessTestPlan(m);
    var five = plan.continuity.filter(function (s) { return s.net.name === '5V Reference A'; });
    assert.deepStrictEqual(plain(five.map(function (s) { return s.from.label + '>' + s.to.label + ' via ' + s.via.join(','); })),
        ['ECU.1>MAP.1 via SPL.5V', 'ECU.1>TPS.A via SPL.5V']);
    var direct = plan.continuity.filter(function (s) { return s.net.name === 'MAP Signal'; })[0];
    assert.deepStrictEqual(plain([direct.from.label, direct.to.label, direct.via.length]), ['ECU.3', 'MAP.2', 0]);
    assert.strictEqual(plan.continuity.length, 2 + 2 + 1 + 2 + 1 + 1, '5 V ×2, ground ×2, MAP, knock ×2, coil loose end, battery eyelet');
});

test('circuit numbers on the steps', function () {
    var m = model(), wires = H.harnessCutList(m);
    wires.forEach(function (w, i) { H.harnessSetWireData(m, w.key, 'circuit', String(101 + i)); });
    var s = H.harnessTestPlan(m, wires).continuity.filter(function (x) { return x.to.label === 'TPS.A'; })[0];
    assert.strictEqual(s.circuits.length, 2, 'ECU → splice and splice → TPS');
});

test('isolation: cable conductors, supply vs ground on a sensor, neighbouring cavities', function () {
    var m = model(), wires = H.harnessCutList(m), cables = H.harnessCables(m, wires).cables;
    var plan = H.harnessTestPlan(m, wires, cables);
    function find(a, b) {
        return plan.isolation.filter(function (c) { return (c.a.label === a && c.b.label === b) || (c.a.label === b && c.b.label === a); })[0];
    }
    assert.ok(plan.isolation.some(function (c) { return c.reasons.some(function (r) { return /^cable KNK/.test(r); }); }), 'knock pair');
    var sg = plan.isolation.filter(function (c) { return c.netA.name !== c.netB.name && c.reasons.some(function (r) { return /supply and ground on MAP/.test(r); }); });
    assert.strictEqual(sg.length, 1);
    assert.ok(find('ECU.1', 'ECU.2'), 'ECU.1 and ECU.2 are next to each other');
    // Every pair of circuits once: 5 V / ground meet on ECU, MAP and TPS.
    var five = plan.isolation.filter(function (c) { return /5V/.test(c.netA.name + c.netB.name) && /Sensor Ground/.test(c.netA.name + c.netB.name); });
    assert.strictEqual(five.length, 1);
    assert.ok(five[0].reasons.length >= 3, five[0].reasons.join('; '));
    var none = H.harnessTestPlan(m, wires, cables, { cables: false, supplyGround: false, neighbours: false });
    assert.strictEqual(none.isolation.length, 0, 'every kind can be switched off');
});

test('neighbours: letter case counts, prefixes must match', function () {
    var m = { name: 'N', sheets: [], splices: [], connectors: [
        { id: 'B', title: 'B', sheet: '', connector: '', boot: '', pins: [pin('a', 'w', 'x', 'C.1'), pin('A', 'w', 'y', 'C.2'), pin('A2', 'w', 'z', 'C.3'), pin('B3', 'w', 'q', 'C.4')] },
        { id: 'C', title: 'C', sheet: '', connector: '', boot: '', pins: [pin('1', 'w', 'x', 'B.a'), pin('2', 'w', 'y', 'B.A'), pin('3', 'w', 'z', 'B.A2'), pin('4', 'w', 'q', 'B.B3')] }] };
    var plan = H.harnessTestPlan(m, null, null, { cables: false, supplyGround: false });
    assert.deepStrictEqual(plain(plan.isolation.map(function (c) { return c.a.label + '|' + c.b.label; }).sort()), ['C.1|C.2', 'C.2|C.3', 'C.3|C.4']);
});

test('system sheet: only circuits that cross a mated pair, from unmated connectors', function () {
    var a = { name: 'A', sheets: [], splices: [], connectors: [
        { id: 'ECU', title: 'ECU', sheet: '', connector: '', boot: '', pins: [pin('1', 'w', 'Sensor', 'BH.1'), pin('2', 'w', 'Local', 'ECU.3'), pin('3', 'w', 'Local', 'ECU.2')] },
        { id: 'BH', title: 'BH', sheet: '', connector: 'X-P', mateConn: 'X-S', boot: '', pins: [pin('1', 'w', 'Sensor', 'ECU.1')] }] };
    var b = { name: 'B', sheets: [], splices: [], connectors: [
        { id: 'BH', title: 'BH', sheet: '', connector: 'X-S', mateConn: 'X-P', boot: '', pins: [pin('1', 'w', 'Sensor', 'SENS.1')] },
        { id: 'SENS', title: 'SENS', sheet: '', connector: '', boot: '', pins: [pin('1', 'w', 'Sensor', 'BH.1')] }] };
    var members = [{ id: 'a', name: 'Main', model: a }, { id: 'b', name: 'Engine', model: b }];
    var mates = H.harnessMates(members, {}).mates;
    assert.strictEqual(mates.length, 1);
    var plan = H.harnessSystemTestPlan(members, mates);
    assert.deepStrictEqual(plain(plan.continuity.map(function (s) { return s.from.harnessName + ' ' + s.from.label + '>' + s.to.harnessName + ' ' + s.to.label + ' via ' + s.via.join(','); })),
        ['Main ECU.1>Engine SENS.1 via BH']);
    assert.ok(/Main ECU\.1,Engine SENS\.1/.test(H.harnessTestCsv(plan)));
});

test('labels: both ends, text formats, cables, CSV', function () {
    var m = model(), wires = H.harnessCutList(m), cables = H.harnessCables(m, wires).cables;
    var map = wires.filter(function (w) { return w.from.label === 'ECU.3' || w.to.label === 'ECU.3'; })[0];
    H.harnessSetWireData(m, map.key, 'circuit', '103');
    var l = H.harnessLabels(m, wires, cables);
    var atEcu = l.filter(function (x) { return x.kind === 'wire' && x.at === 'ECU.3'; })[0], atMap = l.filter(function (x) { return x.at === 'MAP.2'; })[0];
    assert.deepStrictEqual(plain([atEcu.text, atMap.text]), ['103 MAP.2', '103 ECU.3']);
    assert.strictEqual(atEcu.gauge, '22 AWG');
    assert.strictEqual(H.harnessLabels(m, wires, cables, 'circuit').filter(function (x) { return x.at === 'ECU.3'; })[0].text, '103');
    assert.strictEqual(H.harnessLabels(m, wires, cables, 'circuit-function').filter(function (x) { return x.at === 'ECU.3'; })[0].text, '103 MAP Signal');
    assert.strictEqual(l.filter(function (x) { return x.at === 'ECU.1'; })[0].text, 'SPL.5V', 'no circuit number: the far end only');
    assert.ok(!l.some(function (x) { return x.kind === 'wire' && /^SPL/.test(x.at); }), 'no labels at splices');
    var eyelet = l.filter(function (x) { return /^Eyelet/.test(x.at); })[0];
    assert.strictEqual(eyelet.text, 'ECU.7');
    var cab = l.filter(function (x) { return x.kind === 'cable'; });
    assert.deepStrictEqual(plain(cab.map(function (x) { return x.at + ':' + x.text; }).sort()), ['ECU:KNK KNOCK', 'KNOCK:KNK ECU']);
    var csv = H.harnessLabelsCsv(l).split('\r\n');
    assert.strictEqual(csv[0], 'Label,Kind,Circuit,At,Other end,Gauge,Colour,Wire part number,Function,Cable');
    assert.ok(csv.indexOf('103 MAP.2,wire,103,ECU.3,MAP.2,22 AWG,white,M22759/32-22-9,MAP Signal,') >= 0, csv.join('\n'));
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); } catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); }
});
console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
