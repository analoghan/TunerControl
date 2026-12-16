/**
 * test-harness-wire.js — Harness Builder wire data (harness/harness-wire.js): gauge and colour from part numbers and descriptions,
 * circuit numbers, load / protection / voltage drop checks, and the BOM parts added with it (wire seals, cavity plugs, secondary locks,
 * wire-end parts) in harness-build.js, the workbook header rows, and the revision diff.
 * Run: node tests/test-harness-wire.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON, Map: Map });
['harness/harness-model.js', 'harness/harness-diagram.js', 'harness/harness-build.js', 'harness/harness-cable.js', 'harness/harness-wire.js',
 'harness/harness-diff.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var H = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }

function pin(cavity, wirePn, wire, remote, terminal) {
    return { cavity: cavity, terminal: terminal || 'T-1', wirePn: wirePn, wire: wire, function: '', note: '', remote: remote, chassis: '', cable: '' };
}

function model() {
    return { name: 'T', sheets: [], connectors: [
        { id: 'PDM', title: 'PDM', sheet: '', connector: 'DTM06-4S', boot: '', seal: 'SEAL-20', plug: 'PLUG-20', lock: 'WM-4S', pins: [
            pin('1', 'M22759/32-14-2', '14 AWG Red', 'FAN.1'),
            pin('2', 'M22759/32-22-2', '22 AWG Gray', 'SENS.1'),
            pin('3', 'M22759/32-18-0', '18 AWG Black', 'Eyelet (engine block)'),
            pin('4', 'N/A', 'N/A', 'N/A', '')] },
        { id: 'FAN', title: 'FAN', sheet: '', connector: 'DT04-2P', boot: '', pins: [
            pin('1', 'M22759/32-14-2', '14 AWG Red', 'PDM.1'),
            pin('2', '', '', '', '')] },
        { id: 'SENS', title: 'SENS', sheet: '', connector: 'DTM04-2P', boot: '', pins: [
            pin('1', 'M22759/32-22-2', '22 AWG Gray', 'PDM.2')] }],
        splices: [] };
}

function key(a, b) { return H.hbWireKey(a, b); }

test('gauge and colour: M22759 and M27500 part numbers, descriptions', function () {
    var s = H.hwSpec('M22759/32-22-9', '');
    assert.deepStrictEqual(plain([s.awg, s.gaugeLabel, s.colors, s.from]), [22, '22 AWG', ['white'], 'part']);
    assert.deepStrictEqual(plain(H.hwSpec('M22759/32-18-9PK', '18 AWG White/Pink').colors), ['white', 'pink'], 'letters after the digits are a stripe');
    assert.deepStrictEqual(plain(H.hwSpec('M22759/16-18-96', '').colors), ['white', 'blue'], 'MIL-STD-681: base colour, then stripes');
    assert.strictEqual(H.hwSpec('M27500/22TG2T14', '22 AWG White (Shielded 2)').awg, 22);
    var d = H.hwSpec('Ethernet Cable', '0.5 mm² Grey/Red');
    assert.deepStrictEqual(plain([d.mm2, d.gaugeLabel, d.colors, d.from]), [0.5, '0.5 mm²', ['gray', 'red'], 'description']);
    assert.strictEqual(H.hwSpec('TSB-3C', 'Shield').area, null, 'a shield row has no size');
    assert.ok(Math.abs(H.hwArea(18) - 0.823) < 0.002, 'AWG 18 ≈ 0.823 mm²');
});

test('row checks: part number and description disagree', function () {
    var m = model();
    m.connectors[1].pins[0].wire = '18 AWG Red';             // FAN.1: 14 AWG by part number
    m.connectors[2].pins[0].wire = '22 AWG Gray';            // SENS.1: part number says red (code 2)
    var issues = H.harnessWireChecks(m, H.harnessCutList(m)).map(function (i) { return i.where + ': ' + i.message; });
    assert.ok(issues.some(function (t) { return /^FAN\.1: .*14 AWG, but the description says 18 AWG/.test(t); }), issues.join('\n'));
    assert.ok(issues.some(function (t) { return /^SENS\.1: .*is red, but the description says gray/.test(t); }), issues.join('\n'));
    assert.ok(issues.some(function (t) { return /^PDM\.2: .*is red/.test(t); }), 'both ends are checked');
});

test('circuit numbers: numbering continues from the highest, duplicates are errors', function () {
    var m = model(), wires = H.harnessCutList(m);
    H.harnessSetWireData(m, wires[1].key, 'circuit', 'C7');
    assert.strictEqual(H.harnessNumberWires(m, wires), wires.length - 1);
    assert.deepStrictEqual(plain(wires.map(function (w) { return H.harnessWireData(m, w.key).circuit; })), ['8', 'C7', '9']);
    H.harnessSetWireData(m, wires[2].key, 'circuit', 'c7');
    var dup = H.harnessWireChecks(m, wires).filter(function (i) { return /Circuit number/.test(i.message); });
    assert.strictEqual(dup.length, 2, 'both wires are flagged (case is ignored)');
    assert.strictEqual(dup[0].severity, 'error');
    H.harnessSetWireData(m, wires[2].key, 'circuit', '');
    assert.strictEqual(H.harnessWireData(m, wires[2].key).circuit, undefined, 'blank clears it');
    var fresh = model(), fw = H.harnessCutList(fresh);
    H.harnessNumberWires(fresh, fw, 100);
    assert.strictEqual(H.harnessWireData(fresh, fw[0].key).circuit, '100', 'start number when none is used yet');
});

test('load and protection: wire too thin, fuse too big, fuse too close to the load, voltage drop', function () {
    var m = model(), k = key('PDM.1', 'FAN.1');
    var fan = function () { return H.harnessElectrical(m, H.harnessCutList(m)).filter(function (r) { return r.wire.key === k; })[0]; };
    H.harnessSetWireData(m, k, 'load', '12');
    H.harnessSetWireData(m, k, 'protection', '15');
    var r = fan();
    assert.strictEqual(r.ampacity, 17, '14 AWG');
    assert.deepStrictEqual(plain(r.problems), [], '12 A on 14 AWG with a 15 A fuse is fine');

    H.harnessSetWireData(m, k, 'protection', '25');
    r = fan();
    assert.ok(/Protected at 25 A, but 14 AWG carries about 17 A.*Use a 15 A fuse or 10 AWG wire/.test(r.problems[0].message), r.problems[0].message);
    assert.strictEqual(r.problems[0].severity, 'error');

    H.harnessSetWireData(m, k, 'load', '20');
    r = fan();
    assert.ok(/carries about 17 A; the load is 20 A — use 10 AWG/.test(r.problems[0].message), r.problems[0].message);

    H.harnessSetWireData(m, k, 'load', '10');
    H.harnessSetWireData(m, k, 'protection', '10');
    r = fan();
    assert.ok(/less than 125 %.*15 A suits/.test(r.problems[0].message), r.problems[0].message);
    assert.strictEqual(r.problems[0].severity, 'warning');

    H.harnessSetWireData(m, k, 'protection', '15');
    H.harnessSetLength(m, k, '8000');   // 8 m of 14 AWG at 10 A ≈ 0.66 V
    r = fan();
    assert.ok(Math.abs(r.dropV - 10 * 8 * 0.01724 / H.hwArea(14)) < 1e-9);
    assert.ok(/Drops 0\.66 V .* above the 0\.5 V limit — 12 AWG keeps it under/.test(r.problems[0].message), r.problems[0].message);
    H.harnessSetElectrical(m, 'dropLimit', '1');
    assert.deepStrictEqual(plain(fan().problems), [], 'a higher limit clears it');

    H.harnessSetElectrical(m, 'awg:14', '9');
    assert.strictEqual(fan().ampacity, 9, 'the ampacity table can be changed per harness');
    H.harnessSetElectrical(m, 'awg:14', '17');
    assert.strictEqual(m.electrical.ampacity, undefined, 'setting a value back to the default drops the override');

    var noLoad = model(), k2 = key('PDM.1', 'FAN.1');
    H.harnessSetWireData(noLoad, k2, 'load', '8');
    var row = H.harnessElectrical(noLoad, H.harnessCutList(noLoad))[0];
    assert.strictEqual(row.suggestFuse, 10, 'no protection given: smallest standard fuse ≥ 125 % of the load');

    var unknown = model();
    unknown.connectors[0].pins[0].wirePn = 'XYZ'; unknown.connectors[0].pins[0].wire = 'Red';
    unknown.connectors[1].pins[0].wirePn = 'XYZ'; unknown.connectors[1].pins[0].wire = 'Red';
    H.harnessSetWireData(unknown, k2, 'load', '8');
    var issues = H.harnessWireChecks(unknown, H.harnessCutList(unknown));
    assert.ok(issues.some(function (i) { return /size is unknown/.test(i.message); }));
});

test('BOM: wire seals, cavity plugs, secondary locks and wire-end parts', function () {
    var m = model(), wires = H.harnessCutList(m);
    H.harnessSetWireData(m, key('PDM.3', '~PDM.3'), 'endPart', 'Ring M8 18 AWG');
    var bom = H.harnessBom(m, wires);
    assert.deepStrictEqual(plain(bom.seals.map(function (x) { return [x.part, x.count]; })), [['SEAL-20', 3]], 'one per wired cavity');
    assert.deepStrictEqual(plain(bom.plugs.map(function (x) { return [x.part, x.count]; })), [['PLUG-20', 1]], 'one per empty cavity');
    assert.deepStrictEqual(plain(bom.locks.map(function (x) { return [x.part, x.count]; })), [['WM-4S', 1]]);
    assert.deepStrictEqual(plain(bom.ends.map(function (x) { return x.part; })), ['Ring M8 18 AWG']);
    var csv = H.harnessBomCsv(m, bom);
    assert.ok(/Wire seal,SEAL-20,3/.test(csv) && /Secondary lock,WM-4S,1/.test(csv), csv);
    var cut = H.harnessCutListCsv(m, wires).split('\r\n');
    assert.ok(/^#,Circuit,From,.*End part,.*Gauge,.*Load \(A\),Protection \(A\),Note$/.test(cut[0]), cut[0]);
    assert.ok(cut.some(function (l) { return /PDM\.3,.*Ring M8 18 AWG,.*18 AWG/.test(l); }), cut.join('\n'));
    delete m.connectors[0].plug;
    m.connectors[0].pins[3].wirePn = 'Sealing Pin';
    assert.deepStrictEqual(plain(H.harnessBom(m).plugs.map(function (x) { return x.part; })), ['Sealing Pin'], 'without a connector plug part, the row names it');
});

test('workbook: seal, plug and lock rows written only when given, and read back', function () {
    var m = model();
    var sheets = H.harnessToWorkbook(m, {});
    var keys = sheets[0].rows.map(function (r) { return r[0]; });
    assert.strictEqual(keys.filter(function (k) { return k === 'WIRE SEAL'; }).length, 1, 'only PDM has one');
    var back = H.harnessFromWorkbook({ sheets: sheets.map(function (s) { return { name: s.name, rows: s.rows }; }) }, 'T');
    var pdm = back.connectors.filter(function (c) { return c.id === 'PDM'; })[0];
    assert.deepStrictEqual([pdm.seal, pdm.plug, pdm.lock], ['SEAL-20', 'PLUG-20', 'WM-4S']);
    assert.strictEqual(pdm.pins.length, 4, 'the header rows are not read as cavities');
});

test('renames and revision compare follow the wire data', function () {
    var before = model(), k = key('PDM.1', 'FAN.1');
    H.harnessSetWireData(before, k, 'circuit', '101');
    H.harnessSetWireData(before, k, 'load', '12');
    var after = JSON.parse(JSON.stringify(before));
    H.harnessSetWireData(after, k, 'load', '14');
    after.connectors[0].lock = 'WM-4S-B';
    var d = H.harnessDiff(before, after);
    assert.deepStrictEqual(plain(d.wireData), [{ key: k, field: 'load', label: 'Load (A)', before: '12', after: '14' }]);
    assert.ok(/1 circuit, load or protection value changed/.test(H.harnessDiffSummary(d)), H.harnessDiffSummary(d));
    assert.ok(d.connectors.changed[0].fields.some(function (f) { return f.field === 'lock'; }));
    H.harnessRenameWireData(after, 'PDM', 'PDM30');
    assert.strictEqual(H.harnessWireData(after, key('PDM30.1', 'FAN.1')).circuit, '101');
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); } catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); }
});
console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
