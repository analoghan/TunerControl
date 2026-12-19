/**
 * test-car-config-pdm.js — Car Config's APEX PDM16 project reader (pdm-config.js), DBC reader and BCM map (dbc-read.js, bcm-map.js),
 * and how both join the car check, the live bus check and the stalk test, on small synthetic files.
 * Run: node tests/test-car-config-pdm.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON });
['car-config/can-bits.js', 'car-config/zestek-config.js', 'car-config/isolator-config.js', 'car-config/dash-map.js', 'car-config/dbc-read.js',
 'car-config/bcm-map.js', 'car-config/pdm-config.js', 'car-config/car-check.js', 'car-config/config-diff.js', 'car-config/live-link.js',
 'car-config/live-check.js', 'car-config/stalk-test.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var C = ctx;
var F = require('./fixtures-car-config.js')(C);

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }
function bits(list) { return list.map(function (b) { return b.byte + '.' + b.bit; }).join(' '); }
function find(r, re) { return r.findings.filter(function (f) { return re.test(f.title); }); }

var DBC = [
    'VERSION ""', '', 'BU_: WSC PDM', '',
    'BO_ 1776 WiperStalkStatus: 8 WSC',
    ' SG_ Stalk_Slow : 2|1@1+ (1,0) [0|1] "" PDM',
    ' SG_ Motor_Parked : 7|1@1+ (1,0) [0|1] "" PDM',
    ' SG_ Wiper_Mode : 8|4@1+ (1,0) [0|3] "" PDM',
    ' SG_ Int_Delay : 16|8@1+ (0.1,0) [0|25.5] "s" PDM',
    ' SG_ Temp : 39|16@0- (0.5,-40) [-40|200] "C" PDM',
    '',
    'BO_ 2566852608 Ext: 2 WSC',
    ' SG_ A : 0|8@1+ (1,0) [0|255] "" PDM',
    '',
    'CM_ BO_ 1776 "0x6F0. Sent every 20 ms and on change.";',
    'CM_ SG_ 1776 Stalk_Slow"1 in slow";',
    'BA_ "GenMsgCycleTime" BO_ 2566852608 50;',
    'VAL_ 1776 Wiper_Mode 0 "Off" 1 "Intermittent" 2 "Slow" 3 "Fast" ;'
].join('\r\n');

test('DBC reader: messages, Intel and Motorola bits, comments, value tables, periods, extended IDs, decoding', function () {
    var d = C.dbcParse(DBC);
    assert.deepStrictEqual(plain(d.nodes), ['WSC', 'PDM']);
    assert.strictEqual(d.messages.length, 2);
    var m = d.messages[0];
    assert.strictEqual(m.id, 0x6F0);
    assert.strictEqual(m.periodMs, 20, 'period from the comment');
    assert.strictEqual(m.signals[0].comment, '1 in slow', 'comment written without a space before the quote');
    assert.strictEqual(m.signals[2].values['2'], 'Slow');
    assert.strictEqual(bits(m.signals[2].bits), '1.0 1.1 1.2 1.3');
    assert.strictEqual(bits(m.signals[4].bits.slice(0, 2)), '4.7 4.6', 'Motorola: from the start bit down');
    assert.ok(m.signals[4].signed);
    assert.strictEqual(d.messages[1].ext, true);
    assert.strictEqual(d.messages[1].id, 0x18FF1000);
    assert.strictEqual(d.messages[1].periodMs, 50, 'period from GenMsgCycleTime');
    var data = [0x84, 0x02, 25, 0, 0xFF, 0xB0, 0, 0];
    assert.strictEqual(C.dbcValue(m.signals[0], data), 1);
    assert.strictEqual(C.dbcValue(m.signals[1], data), 1);
    assert.strictEqual(C.dbcValue(m.signals[2], data), 2);
    assert.ok(Math.abs(C.dbcValue(m.signals[3], data) - 2.5) < 1e-9);
    assert.strictEqual(C.dbcRaw(m.signals[4], data), -80, 'signed Motorola 0xFFB0');
    assert.strictEqual(C.dbcValue(m.signals[4], [0, 0, 0, 0, 0x01]), null, 'missing bytes');
});

test('BCM map: generated from the BCM project DBC, with bits filled in', function () {
    var f0 = C.BCM_MAP.frames.filter(function (f) { return f.id === 0x6F0; })[0];
    var f1 = C.BCM_MAP.frames.filter(function (f) { return f.id === 0x6F1; })[0];
    assert.ok(f0 && f1);
    assert.strictEqual(f0.periodMs, 20);
    assert.strictEqual(f1.periodMs, 100);
    var park = f0.signals.filter(function (s) { return s.name === 'Motor_Parked'; })[0];
    assert.strictEqual(bits(park.bits), '0.7');
    assert.strictEqual(bits(f1.signals.filter(function (s) { return s.name === 'Dim_Request'; })[0].bits), '0.3');
    assert.strictEqual(C.ccKbit(C.BCM_MAP.bitRate), 500);
});

var pdmProject = F.pdmProject;

test('PDM project: CAN frames and bit numbering, sources traced to frames, outputs and wiper module', function () {
    var m = C.pdParse(JSON.stringify(pdmProject({ park: true })));
    assert.deepStrictEqual(plain(m.bitRates), [500000, 1000000]);
    assert.strictEqual(m.receives.length, 2);
    var rx = m.receives[0];
    assert.strictEqual(rx.id, 0x6F0);
    assert.strictEqual(bits(rx.signals[0].bits), '0.2', 'little endian start 2 = B0 bit 2 (DBC Intel)');
    assert.strictEqual(C.cbRange(m.receives[1].signals[0].bits), 'B4–B5', 'big endian start 32, 16 bits = B4–B5, as the M1 numbers it');
    assert.deepStrictEqual(plain(rx.signals[0].users), ['V_Stalk_Slow']);
    assert.deepStrictEqual(plain(rx.signals[3].users), [], 'Int_Delay read by nothing');
    var w = m.wipers[0];
    assert.strictEqual(w.sources.slow.text, 'V_Stalk_Slow ← CAN1 0x6F0 Stalk_Slow');
    assert.strictEqual(w.sources.slow.can.id, 0x6F0);
    assert.strictEqual(w.sources.park.can.signal, 'Motor_Parked');
    assert.strictEqual(w.sources.int, null);
    assert.deepStrictEqual(plain(w.outputs.map(function (x) { return x.output.pin + ' ' + x.role; })), ['A5 slow motor', 'A7 fast motor', 'A6 washer']);
    assert.strictEqual(m.sends[0].id, 0x168);
    assert.strictEqual(m.sends[0].signals[0].source.name, 'V_Stalk_Slow');
    assert.deepStrictEqual(plain(C.pdIssues(C.pdParse(pdmProject({ park: true, timeout: 150 })))), [], 'a clean project has no issues');
    assert.throws(function () { C.pdParse({}); }, /Not an APEX PDM project/);
});

test('PDM project checks: pin used twice, wiper module without park, slow CAN timeouts, leftover wiper modules', function () {
    var issues = C.pdIssues(C.pdParse(pdmProject({ extra: true })));
    var t = issues.map(function (i) { return i.level + ' ' + i.title; });
    assert.ok(t.indexOf('bad PDM output A5 is used by 2 output blocks') >= 0, t.join('\n'));
    assert.ok(t.indexOf('bad Wiper module “AstonWipers” has no park input') >= 0);
    assert.ok(/receives CAN1 0x6F0 Motor_Parked/.test(issues.filter(function (i) { return /no park/.test(i.title); })[0].text), 'points at the park signal it already has');
    assert.ok(t.indexOf('warn The PDM project has 2 wiper modules') >= 0);
    var slow = issues.filter(function (i) { return /time out slowly/.test(i.title); })[0];
    assert.ok(slow && /Stalk_Slow 5000 ms, then 0/.test(slow.text) && !/Vehicle_Speed/.test(slow.text), 'stalk inputs listed, vehicle speed not');
    assert.ok(!issues.some(function (i) { return /input has no pin/.test(i.title); }), 'leftover module covered by the modules warning');
});

test('car check: PDM and BCM on the wheel side, bits and scaling against the BCM, frame table, speeds', function () {
    var iso = C.icParse(F.isolator());
    var bcm = C.BCM_MAP;
    var r = C.ccAnalyze({ zestek: C.zcParse(F.zscp()), isolator: iso, m1: F.m1(), pdm: C.pdParse(pdmProject({ park: true, timeout: 150 })), bcm: bcm });
    assert.strictEqual(r.sides.zestek, 'B');
    assert.strictEqual(r.sides.pdm, 'B', 'the PDM reads 0x659 through the A → B gauge route');
    assert.strictEqual(r.sides.bcm, 'B');
    assert.deepStrictEqual(plain(find(r, /does not match the BCM|scaling differs|byte order/).map(function (f) { return f.title; })), []);
    var f0 = r.frames.filter(function (f) { return f.id === 0x6F0; })[0];
    assert.strictEqual(f0.senders[0].dev, 'bcm');
    assert.ok(/Stalk_Slow, Stalk_Fast, Motor_Parked \(3 of 4 signals used\)/.test(f0.receivers[0].what), f0.receivers[0].what);
    assert.ok(f0.route.sameBus === 'B');
    assert.ok(r.speeds.some(function (s) { return s.dev === 'pdm' && s.kbit === 500 && s.side === 'B'; }));
    var dim = find(r, /0x6F1/);
    assert.strictEqual(dim.length, 1, plain(dim.map(function (f) { return f.title; })).join('; '));
    assert.ok(/Nothing reads BCM 0x6F1/.test(dim[0].title) && /export the wheel’s settings again/.test(dim[0].text), dim[0].title + ' ' + dim[0].text);
});

test('car check: PDM signal off the BCM bits, wrong scaling, blocked frames and two senders of one ID', function () {
    var iso = C.icParse(F.isolator());
    var r = C.ccAnalyze({ isolator: iso, m1: F.m1(), pdm: C.pdParse(pdmProject({ park: true, slowStart: 4, delayFactor: 1 })), bcm: C.BCM_MAP,
                          sides: { m1: 'A', zestek: 'B', dash: 'B', pdm: 'B', bcm: 'B' } });
    var off = find(r, /Stalk_Slow reads the BCM’s Stalk_Flick/)[0];
    assert.ok(off && off.level === 'bad' && /BCM sends Stalk_Slow at B0 bit 2/.test(off.text), off && off.text);
    var r1 = C.ccAnalyze({ isolator: iso, pdm: C.pdParse(pdmProject({ park: true, slowStart: 54 })), bcm: C.BCM_MAP, sides: { m1: 'A', zestek: 'B', dash: 'B', pdm: 'B', bcm: 'B' } });
    var part = find(r1, /Stalk_Slow does not match/)[0];
    assert.ok(part && /covers part of Fault_Code/.test(part.text), part && part.text);
    var sc = find(r, /Int_Delay: scaling differs/)[0];
    assert.ok(sc && /× 0.1 s; the PDM reads it × 1/.test(sc.text), sc && sc.text);
    // PDM on the M1's side: B → A drops unrouted frames, and nothing routes 0x6F0 across.
    var r2 = C.ccAnalyze({ isolator: C.icParse(F.isolator(0)), m1: F.m1(), pdm: C.pdParse(pdmProject({ park: true })), bcm: C.BCM_MAP,
                           sides: { m1: 'A', zestek: 'B', dash: 'B', pdm: 'A', bcm: 'B' } });
    var blocked = find(r2, /0x6F0 does not reach the PDM/)[0];
    assert.ok(blocked && blocked.level === 'bad', plain(r2.findings.map(function (f) { return f.title; })).join('\n'));
    // The PDM sending an ID the wheel sends too.
    var p = pdmProject({ park: true });
    p.Objects.filter(function (o) { return o.ClassType === 10; })[0].MessageID = 0x178;
    var r3 = C.ccAnalyze({ zestek: C.zcParse(F.zscp()), isolator: iso, pdm: C.pdParse(p), bcm: C.BCM_MAP });
    var clash = find(r3, /0x178 is sent by 2 devices on bus B/)[0];
    assert.ok(clash && clash.level === 'bad', plain(r3.findings.map(function (f) { return f.title; })).join('\n'));
});

test('compare: PDM projects by page and block name', function () {
    var a = C.pdParse(pdmProject({ park: false })), b = C.pdParse(pdmProject({ park: true, timeout: 150 }));
    var rows = C.cdCompare('pdm', a, b);
    var keys = rows.map(function (x) { return x.change + ' ' + x.key; });
    assert.ok(keys.indexOf('added Wipers · AstonWipers · Park position') >= 0, keys.join('\n'));
    assert.ok(keys.indexOf('changed CAN1 0x6F0 Stalk_Slow') >= 0);
    assert.deepStrictEqual(plain(C.cdCompare('pdm', a, a)), []);
});

test('live bus check: BCM frames read out, faults and slow rates flagged', function () {
    var iso = C.icParse(F.isolator());
    var opts = { isolator: iso, pdm: C.pdParse(pdmProject({ park: true })), bcm: C.BCM_MAP };
    var res = C.ccAnalyze(opts);
    opts.result = res;
    // Slow + parked, 12.4 V, fault 0; lights: dipped beam, dim request.
    var cap = { buses: [[], [{ id: 0x6F0, ext: 0, hz: 50, len: 8, data: '84021910277C0001', age: 10 }, { id: 0x6F1, ext: 0, hz: 10, len: 4, data: '0A007800', age: 10 }]] };
    var lc = C.lcCheck(opts, cap);
    var row0 = lc.rows.filter(function (x) { return x.id === 0x6F0; })[0], row1 = lc.rows.filter(function (x) { return x.id === 0x6F1; })[0];
    assert.strictEqual(row0.level, 'ok', row0.notes.join('; '));
    assert.strictEqual(row0.decoded, 'mode Slow · parked · 12.4 V · firmware 1');
    assert.strictEqual(row1.decoded, 'dipped beam on · dim request on · DIPSTAT ≈ 12.0 V');
    cap.buses[1][0] = { id: 0x6F0, ext: 0, hz: 12, len: 8, data: '84021910277C3001', age: 10 };
    lc = C.lcCheck(opts, cap);
    var t = lc.findings.map(function (f) { return f.title; });
    assert.ok(t.indexOf('BCM 0x6F0 reports fault 3 SupplyLow') >= 0, t.join('\n'));
    assert.ok(t.indexOf('0x6F0 arrives at 12.0 Hz, the BCM sends 50 Hz') >= 0, t.join('\n'));
});

test('stalk test: positions ticked, intermittent detents, park changes while wiping, frame gaps and alive counter', function () {
    var res = C.ccAnalyze({ isolator: C.icParse(F.isolator()), pdm: C.pdParse(pdmProject({ park: true })), bcm: C.BCM_MAP });
    var plan = C.stPlan(res, C.BCM_MAP, C.pdParse(pdmProject({ park: true })));
    assert.strictEqual(plan.where, 2, 'BCM on bus B: monitor B RX');
    assert.deepStrictEqual(plain(plan.filters), [{ where: 2, ext: 0, first: 0x6F0, last: 0x6F1 }]);
    assert.strictEqual(plan.drives.Stalk_Slow, 'AstonWipers slow');
    function f0(t, mode, step, parked, alive, flick) {
        var b0 = (mode === 0 ? 1 : 0) | (mode === 1 ? 2 : 0) | (mode === 2 ? 4 : 0) | (mode === 3 ? 8 : 0) | (flick ? 16 : 0) | (parked ? 128 : 0);
        var bytes = [b0, mode | (step << 4), 30, 0, 0, 124, alive & 15, 1];
        return [t, 2, 0x6F0, 0, bytes.map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join('')];
    }
    var test0 = C.stNew(plan);
    C.stFeed(test0, [f0(0, 0, 0, 1, 0), f0(0.02, 1, 0, 1, 1), f0(0.04, 1, 3, 1, 2), f0(0.06, 2, 0, 0, 3), f0(0.08, 2, 0, 1, 4), f0(0.30, 0, 0, 1, 6, true),
                         [0.31, 1, 0x6F0, 0, '0000000000000000'], [0.32, 2, 0x6F1, 0, '08000000'], [0.42, 2, 0x6F1, 0, '00000000']]);
    var rep = C.stReport(test0);
    function item(k) { return rep.items.filter(function (x) { return x.key === k; })[0]; }
    assert.ok(item('mode0').done && item('mode1').done && item('mode2').done && !item('mode3').done);
    assert.ok(item('steps').done && item('steps').note === 'steps 0, 3');
    assert.ok(item('flick').done && item('park').done && !item('wash').done);
    assert.ok(item('lights').done);
    assert.strictEqual(item('mode2').drives, 'AstonWipers slow');
    var h = rep.health.map(function (x) { return x.level + ' ' + x.text; });
    assert.ok(h.some(function (x) { return /^warn 0x6F0: longest gap 220 ms .* 1 gap over the 100 ms failsafe/.test(x); }), h.join('\n'));
    assert.ok(h.some(function (x) { return /^warn Alive counter: 1 skip in 5 frames/.test(x); }), h.join('\n'));
    assert.strictEqual(rep.frames, 8, 'the bus A frame is ignored');
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); }
    catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    ')); }
});
console.log((tests.length - failed) + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
