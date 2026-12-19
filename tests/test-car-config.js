/**
 * test-car-config.js — Car Config (car-config/): Zestek .zscp and CANisolator settings parsing, bit numbering, and the cross-checks
 * between wheel, isolator, M1 and dash, on small synthetic configurations.
 * Run: node tests/test-car-config.js
 */

'use strict';

var fs = require('fs');
var vm = require('vm');
var assert = require('assert');
var ROOT = __dirname + '/../';

var ctx = vm.createContext({ console: console, Math: Math, JSON: JSON });
['car-config/can-bits.js', 'car-config/zestek-config.js', 'car-config/isolator-config.js', 'car-config/dash-map.js', 'car-config/car-check.js', 'car-config/car-names.js', 'car-config/car-plan.js', 'car-config/config-diff.js', 'lib/ld-parser.js', 'log-viewer/log-file.js', 'car-config/wheel-log.js', 'car-config/dbc-export.js', 'car-config/isolator-edit.js', 'car-config/live-link.js', 'car-config/live-check.js', 'car-config/button-test.js', 'harness/harness-can.js', 'car-config/harness-check.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var C = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }
function bits(list) { return list.map(function (b) { return b.byte + '.' + b.bit; }).join(' '); }

var F = require('./fixtures-car-config.js')(C);
var field = F.field, empty = F.empty, zscp = F.zscp, isolator = F.isolator, m1 = F.m1, m1WithMessages = F.m1WithMessages;

function find(r, re) { return r.findings.filter(function (f) { return re.test(f.title); }); }

test('bit numbering: M1/Zestek MSB-first positions, Zestek little-endian runs, DBC Intel and Motorola', function () {
    assert.strictEqual(bits(C.cbMsbSeq(0, 1)), '0.7', 'position 0 = bit 7 of byte 0');
    assert.strictEqual(bits(C.cbMsbSeq(11, 1)), '1.4', 'position 11 = byte 1 bit 4 (dash next-screen bit)');
    assert.strictEqual(bits(C.cbMsbSeq(0, 8)), '0.7 0.6 0.5 0.4 0.3 0.2 0.1 0.0', 'M1 Big Endian start 0, 8 bits = byte 0');
    assert.strictEqual(bits(C.cbZestekLittle(3, 6)), '0.4 0.5 0.6 0.7 1.0 1.1', 'Zestek Little: down to position 0, then the next byte');
    assert.strictEqual(bits(C.cbIntel(48, 3)), '6.0 6.1 6.2');
    assert.strictEqual(bits(C.cbMotorola(7, 10)), '0.7 0.6 0.5 0.4 0.3 0.2 0.1 0.0 1.7 1.6');
    assert.strictEqual(C.cbRange(C.cbIntel(16, 16)), 'B2–B3');
    assert.strictEqual(C.cbId(0x17C), '0x17C');
});

test('Zestek: streams, outputs, key bindings and the SCX Pro control layout', function () {
    var z = C.zcParse(zscp());
    assert.strictEqual(z.wheel, 'Zestek SCX Pro');
    assert.strictEqual(z.sendRate, 20);
    assert.deepStrictEqual(plain(z.streams.map(function (s) { return s.dir; })), ['send', 'send', 'receive']);
    assert.strictEqual(z.outputs.length, 6);
    var horn = z.outputs[0];
    assert.strictEqual(horn.id, 0x178);
    assert.strictEqual(bits(horn.bits), '0.7');
    assert.strictEqual(z.keys[1].output.name, 'CruiseOn');
    assert.ok(z.keys[1].lock && z.keys[1].led.name === 'CruiseEnable');
    assert.strictEqual(z.keys[17].hubFunction, 'Brightness −');
    var stick = z.controls.filter(function (c) { return c.id === 'joystick-left'; })[0];
    assert.deepStrictEqual(plain(stick.functions.map(function (f) { return f.key.key; })), [12, 13, 14, 15, 16, 17, 18]);
    assert.strictEqual(stick.functions[4].slot, 'Right');
    assert.strictEqual(z.controls.filter(function (c) { return c.id === 'knob-right'; })[0].functions[0].key.key, 29);
    assert.deepStrictEqual(plain(z.warnings), []);
    assert.throws(function () { C.zcParse({}); }, /Not a Zestek/);
});

test('Zestek: button light colours at rest and on, blink, and when the indicator shows', function () {
    var j = zscp(), white = function (off) { return { power_off: off ? 1 : 0, rgb: [255, 255, 255] }; };
    j.single_led_config = [];
    for (var i = 0; i < 12; i++) j.single_led_config.push({ color: [white(), white(), white(), white()] });
    j.single_led_config[0].color[0] = { power_off: 0, rgb: [255, 107, 0] };
    j.single_led_config[0].color[1] = white(true);
    j.single_led_config[1].color[0] = white(true);
    j.single_led_config[1].color[1] = { power_off: 0, rgb: [0, 255, 0] };
    j.key_config[1].config_buffer = [1, 1, 0, 0];   // button 2: tap mode, blinks, LED from CruiseEnable
    var z = C.zcParse(j), ctl = function (id) { return z.controls.filter(function (c) { return c.id === id; })[0]; };
    assert.deepStrictEqual(plain(ctl('button-1').light), { rest: { color: '#ff6b00', on: true }, active: { color: '#ffffff', on: false, blink: false }, when: 'while held' });
    assert.deepStrictEqual(plain(ctl('button-2').light), { rest: { color: '#ffffff', on: false }, active: { color: '#00ff00', on: true, blink: true }, when: 'while CruiseEnable is 1' });
    j.key_config[1].config_buffer = [1, 0, 1, 0];   // lock mode: the input channel no longer applies
    assert.strictEqual(C.zcParse(j).controls.filter(function (c) { return c.id === 'button-2'; })[0].light.when, 'while toggled on');
    assert.strictEqual(ctl('paddle-left').light, null, 'paddles have no light');
    delete j.single_led_config;
    assert.strictEqual(C.zcParse(j).controls[0].light, null, 'older files without colours');
});

test('Zestek: an output past the end of its frame is a warning', function () {
    var j = zscp();
    j.can_config.out_boolean_data[5].start_position = 20;   // 0x178 is 2 bytes
    assert.ok(/runs past the 2-byte frame 0x178/.test(C.zcParse(j).warnings.join()));
});

test('CANisolator: routes, first match and the defaults per direction', function () {
    var m = C.icParse(isolator());
    assert.strictEqual(m.routes[0].transform.name, 'ABS + wheel');
    assert.strictEqual(m.routes[2].last, 0x6FF);
    assert.deepStrictEqual(plain(m.defaults), { AB: 'drop', BA: 'pass' });
    assert.strictEqual(C.icDecide(m, 0x178, false, 'B').route.row, 2);
    assert.strictEqual(C.icDecide(m, 0x178, false, 'A').pass, false, 'A → B unrouted: dropped');
    assert.strictEqual(C.icDecide(m, 0x6A8, false, 'A').route.row, 3, 'range route');
    assert.strictEqual(C.icDecide(m, 0x123, false, 'B').pass, true, 'B → A default pass');
    assert.strictEqual(bits(m.transforms[0].ops[1].src.bits).split(' ')[0], '6.0', 'Intel start 48 = byte 6 bit 0');
    assert.throws(function () { C.icParse({ format: 'x' }); });
});

test('cross-check: wheel buttons reach the M1 functions and the dash through the isolator', function () {
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator()), m1: m1(), dash: C.DASH_MAP });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.sides)), { m1: 'A', zestek: 'B', dash: 'B', pdm: 'B', bcm: 'B' }, 'sides from the routes');
    var row = function (ctl, slot) { return r.wheel.filter(function (w) { return w.control.id === ctl && (w.slot || null) === (slot || null); })[0]; };
    var horn = row('button-1');
    assert.strictEqual(horn.level, 'ok');
    assert.strictEqual(horn.consumers[0].reader.name, 'FIRMWARE10');
    assert.ok(/route 2/.test(horn.consumers[0].path.how));
    assert.strictEqual(row('joystick-left', 'Right').consumers[0].reader.name, 'Keypad: next screen', '0x17C B1 bit 4 → dash');
    assert.strictEqual(row('joystick-left', 'Right').consumers[0].path.how, 'same bus (B)');
    assert.strictEqual(row('joystick-left', 'Up').level, 'warn', 'a bit nothing reads');
    var twoStep = row('paddle-left');
    assert.strictEqual(twoStep.level, 'info');
    assert.ok(/Driver.Switch 2.*no function/.test(twoStep.note), twoStep.note);
    assert.strictEqual(row('joystick-left', 'Rotate left').level, 'none');
});

test('cross-check: a transform copying bytes the wheel frame does not have, into bytes nothing reads', function () {
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator()), m1: m1(), dash: null });
    var bad = find(r, /copies bytes 0x178 does not have/);
    assert.strictEqual(bad.length, 1);
    assert.strictEqual(bad[0].level, 'bad');
    assert.ok(/only 2 bytes long/.test(bad[0].text));
    var unread = find(r, /nothing reads the bits it writes/);
    assert.ok(unread.length && /FIRMWARE4 B0/.test(unread[0].text), JSON.stringify(unread));
});

test('cross-check: the whitelist facing away from the M1, OEM Adapter keys, and an M1 signal the wheel does not send', function () {
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator()), m1: m1(), dash: null });
    assert.strictEqual(find(r, /Unrouted frames from bus B all pass to the M1/).length, 1);
    assert.strictEqual(find(r, /OEM Adapter mode/).length, 1);
    assert.ok(find(r, /FIRMWARE20 reads bits the wheel does not send/).length, 'bit 12 of 0x178 is not a wheel output');
    var safe = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator(0)), m1: m1(), dash: null });
    assert.strictEqual(find(safe, /Unrouted frames/).length, 0);
});

test('cross-check: a copy step reading the wheel frame from the wrong bus, and what a missing source does', function () {
    var iso = isolator();
    iso.settings.xforms[0].ops[1].srcBus = 0;    // reads 0x178 from bus A; the wheel is on B
    iso.settings.xforms[0].ops[1].srcStart = 0;  // inside the 2-byte frame, so only the bus is wrong
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(iso), m1: m1(), dash: null });
    var f = find(r, /reads 0x178 from the wrong bus/);
    assert.strictEqual(f.length, 1, JSON.stringify(r.findings.map(function (x) { return x.title; })));
    assert.ok(/sends it on bus B/.test(f[0].text) && /always writes 0/.test(f[0].text) && /a Bus B frame/.test(f[0].text), f[0].text);
    var ops = C.icParse(iso).transforms[0].ops;
    assert.ok(/writes 0/.test(C.icMissingEffect(ops[1])));
    ops[1].flags = 0;
    assert.strictEqual(C.icMissingEffect(ops[1]), 'drops the whole frame');
    ops[1].flags = 1;
    assert.ok(/skips the step/.test(C.icMissingEffect(ops[1])));
    iso.settings.xforms[0].ops[1].srcBus = 2;    // this frame: no cache, no bus
    var self = C.icParse(iso).transforms[0].ops[1].src;
    assert.ok(self.fromThisFrame && self.bus === null);
});

test('cross-check: CAN speeds per bus, from the isolator, the M1, the wheel and the dash', function () {
    assert.deepStrictEqual([C.ccKbit(500000), C.ccKbit('1Mbps'), C.ccKbit('500 kbit/s'), C.ccKbit('125kbps'), C.ccKbit(null)], [500, 1000, 500, 125, null]);
    var model = m1();
    model.busRates = { 'CAN Bus 2': '500kbps' };
    var ok = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator()), m1: model, dash: C.DASH_MAP });
    assert.strictEqual(find(ok, /CAN speeds differ/).length, 0);
    assert.strictEqual(ok.speeds.length, 5);
    model.busRates['CAN Bus 2'] = '1Mbps';
    var j = zscp(); j.can_config.bit_rate = 2;  // 250 kbit/s
    var bad = C.ccAnalyze({ zestek: C.zcParse(j), isolator: C.icParse(isolator()), m1: model, dash: C.DASH_MAP });
    var f = find(bad, /CAN speeds differ/);
    assert.deepStrictEqual(plain(f.map(function (x) { return x.title; })), ['CAN speeds differ on bus A', 'CAN speeds differ on bus B']);
    assert.ok(/M1 CAN Bus 2 1 Mbit\/s/.test(f[0].text) && /Set them all to 500 kbit\/s/.test(f[0].text), f[0].text);
    assert.ok(/Zestek wheel 250 kbit\/s/.test(f[1].text), f[1].text);
});

test('wheel names for the M1 Config Viewer: each FIRMWARE channel the wheel reaches, with your caption', function () {
    var car = { zestek: { model: C.zcParse(zscp()) }, isolator: { model: C.icParse(isolator()) }, dash: null, captions: { 'button-1': 'Horn' } };
    var names = plain(C.cnFirmwareNames(car, m1()));
    assert.deepStrictEqual(Object.keys(names).sort(), ['FIRMWARE10', 'FIRMWARE12', 'FIRMWARE16']);
    assert.deepStrictEqual(names.FIRMWARE10.map(function (w) { return [w.control, w.caption, w.output]; }), [['Button 1', 'Horn', 'Horn']]);
    assert.ok(/route 2/.test(names.FIRMWARE10[0].how));
    assert.deepStrictEqual(plain(C.cnFirmwareNames({ zestek: null }, m1())), {});
});

/** m1() plus its receive messages as M1 Tune has them: Message 1 = 0x2B2 (byte 0 used), Message 3 = 0x178 (4 of 8 signals used). */
test('planner: free slots in the message that reads the wheel frame, then a copy into another frame through the isolator', function () {
    var z = C.zcParse(zscp()), iso = C.icParse(isolator());
    var plan = C.cpPlan({ zestek: z, isolator: iso, m1: m1WithMessages(), sides: { m1: 'A', zestek: 'B', dash: 'B' } }, 2);
    assert.deepStrictEqual(plain(plan.spare.firmware), [7, 8, 9]);
    assert.deepStrictEqual(plain(plan.options.map(function (o) { return [o.kind, o.capacity]; })), [['direct', 3], ['copy', 3]]);
    var d = plan.options[0];
    // Free positions in 0x178 (Horn 0, CruiseOn 2, TwoStep 6, Spare 9 are taken): 1 and 3; M1 Big Endian start = position.
    assert.deepStrictEqual(plain(d.rows.map(function (r) { return [r.position, r.wheel, r.signal, r.start, r.firmware]; })),
        [[1, '0x178 B0 bit 6', 'Message 3 · Signal 5', 1, 7], [3, '0x178 B0 bit 4', 'Message 3 · Signal 6', 3, 8]]);
    assert.ok(!d.zestek.some(function (t) { return /raise the size/.test(t); }), 'inside the 2-byte frame');
    var c = plan.options[1];
    // 0x2B2 B0 is read by the M1, B3 is written by the old copy from 0x178 (replaced): first free byte = B1; the wheel's first whole free byte = B2.
    assert.deepStrictEqual(plain(c.rows.map(function (r) { return [r.position, r.wheel, r.frame, r.start]; })),
        [[16, '0x178 B2 bit 7', '0x2B2 B1 bit 7', 8], [17, '0x178 B2 bit 6', '0x2B2 B1 bit 6', 9]]);
    assert.ok(c.zestek.some(function (t) { return /raise the size from 2 to 3 bytes/.test(t); }));
    assert.ok(c.isolator.some(function (t) { return /delete step 2 /.test(t); }), JSON.stringify(c.isolator));
    assert.ok(c.isolator.some(function (t) { return /a Bus B frame” 0x178, Intel, start 16, length 8 → destination Intel, start 8/.test(t); }), JSON.stringify(c.isolator));
    assert.ok(c.cautions.some(function (t) { return /does not use 0x2B2 B1/.test(t); }));
});

test('planner: full messages and no FIRMWARE channels leave no room, and Little Endian start bits', function () {
    var z = C.zcParse(zscp()), iso = C.icParse(isolator());
    var none = C.cpPlan({ zestek: z, isolator: iso, m1: m1WithMessages([]), sides: { m1: 'A', zestek: 'B' } }, 1);
    assert.ok(none.options.every(function (o) { return o.capacity === 0 && o.full; }));
    var m = m1WithMessages();
    m.messages[0].format = 'Little Endian';
    var c = C.cpPlan({ zestek: z, isolator: iso, m1: m, sides: { m1: 'A', zestek: 'B' } }, 1).options.filter(function (o) { return o.kind === 'copy'; })[0];
    assert.strictEqual(c.rows[0].start, 15, 'Intel: B1 bit 7 = start 15');
});

test('compare versions: isolator routes keyed by ID and direction, so inserting a row changes nothing else', function () {
    var a = isolator(), b = isolator();
    b.settings.def[1] = 0;
    b.settings.xforms[0].ops[1].srcBus = 0;
    b.settings.routes.unshift({ first: 0x100, last: 0, ext: 0, dir: 2, action: 1, xf: 0, minMs: 0, onChange: 0, hbMs: 0, note: 'Block' });
    var d = plain(C.cdCompare('isolator', C.icParse(a), C.icParse(b)));
    assert.deepStrictEqual(d.map(function (x) { return x.change + ' ' + x.key; }),
        ['changed Unrouted B → A', 'added Route 0x100 B → A', 'changed Transform “ABS + wheel” step 2']);
    assert.ok(/bus B/.test(d[2].before) && /bus A/.test(d[2].after), JSON.stringify(d[2]));
    assert.deepStrictEqual(plain(C.cdCompare('isolator', C.icParse(a), C.icParse(a))), []);
});

test('compare versions: Zestek outputs, buttons, streams and lights', function () {
    var a = zscp(), b = zscp();
    b.can_config.stream_config[0].size = 3;
    b.can_config.out_boolean_data[6] = field('NewButton', 0, 16);
    b.key_config[2].config_buffer = [6, 0, 0, 255];
    b.single_led_config = [{ color: [{ power_off: 0, rgb: [255, 0, 0] }, { power_off: 1, rgb: [0, 0, 0] }] }];
    var d = plain(C.cdCompare('zestek', C.zcParse(a), C.zcParse(b)));
    assert.deepStrictEqual(d.map(function (x) { return x.change + ' ' + x.key; }),
        ['changed Stream 1', 'added Output 7', 'changed Button 3', 'added Button 1 light']);
    assert.strictEqual(d[1].after, 'NewButton · 0x178 B2 bit 7');
    assert.strictEqual(d[3].section, 'Lights');
});

test('dash map: tools/sync-dash-map.js reads the dash README tables and CAN speed', function () {
    var os = require('os'), path = require('path'), cp = require('child_process');
    var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
    fs.writeFileSync(path.join(dir, 'README.md'), ['# Dash', '', '### CAN keypad (0x17C, byte 1)', '', '| Bit | Function |', '|-----|----------|',
        '| 4 | Next screen (rising edge) |', '', '## CAN Messages', '', '| ID | Signals used | Scaling |', '|----|----|----|',
        '| 0x640 | Inlet_Manifold_Pressure (B2-3), Inlet_Air_Temperature (B4-5, signed) | x |',
        '| 0x64C | Warning flags (B5 bits 0–7, B6 bit 7) | flags |', '| 0x661 | Cruise_Speed_Display (B1 bits 3-0 + B2) | x |',
        '| 0x65A | Ignition_Cyl_9..12_Trim_Knock (B0-3), only for engines with more than 8 cylinders | x |', ''].join('\n'));
    fs.writeFileSync(path.join(dir, 'CANBus_Driver.h'), '#define CANBUS_SPEED    1000000   // 1 Mbit/s\n');
    var out = path.join(dir, 'dash-map.js');
    cp.execFileSync(process.execPath, [ROOT + 'tools/sync-dash-map.js', dir, out]);
    var map = require(out).DASH_MAP;
    assert.strictEqual(map.bitRate, '1 Mbit/s');
    var by = {};
    map.signals.forEach(function (x) { by[x.name] = x; });
    assert.deepStrictEqual(Object.keys(by), ['Keypad: next screen', 'Inlet Manifold Pressure', 'Inlet Air Temperature', 'Warning flags', 'Cruise Speed Display', 'Ignition Cyl 9..12 Trim Knock']);
    assert.deepStrictEqual(by['Keypad: next screen'].bits, [{ byte: 1, bit: 4 }]);
    assert.strictEqual(by['Inlet Air Temperature'].note, 'signed');
    assert.strictEqual(bits(by['Warning flags'].bits), '5.7 5.6 5.5 5.4 5.3 5.2 5.1 5.0 6.7');
    assert.strictEqual(bits(by['Cruise Speed Display'].bits), '1.3 1.2 1.1 1.0 2.7 2.6 2.5 2.4 2.3 2.2 2.1 2.0');
    assert.strictEqual(by['Ignition Cyl 9..12 Trim Knock'].optional, 'only for engines with more than 8 cylinders');
    fs.rmSync(dir, { recursive: true });
});

test('wheel against a log: presses counted per switch channel as episodes, missing channels listed', function () {
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(isolator()), m1: m1(), dash: null });
    // 10 Hz: Driver Switch 5 (horn) pressed twice (0.3 s and 0.5 s); Driver Switch 6 logged but never on.
    var horn = new Float64Array(100), cruise = new Float64Array(100);
    for (var i = 20; i < 23; i++) horn[i] = 1;
    for (i = 60; i < 65; i++) horn[i] = 1;
    var log = { kind: 'csv', baseFreq: 10, duration: 10, channels: [
        { name: 'Driver Switch 5 State', unit: '', freq: 10, n: 100, data: horn }, { name: 'Driver Switch 6', unit: '', freq: 10, n: 100, data: cruise }] };
    var w = C.wlCheck(r, log), row = function (c) { return w.rows.filter(function (x) { return x.control === c; })[0]; };
    assert.strictEqual(row('Button 1').status, 'seen');
    assert.strictEqual(row('Button 1').channel, 'Driver Switch 5 State', 'a channel that starts with the switch name');
    assert.deepStrictEqual([row('Button 1').presses, Math.round(row('Button 1').onSeconds * 10) / 10, row('Button 1').firstAt], [2, 0.8, 2]);
    assert.strictEqual(row('Button 2').status, 'never');
    assert.strictEqual(row('Left paddle').status, 'not logged');
    assert.deepStrictEqual(plain(w.missing), ['Driver Switch 2']);
    var sub = C.wlCandidates({ consumers: [{ reader: { dev: 'm1', ref: { readers: [{ group: 'Driver.Counter Switch 2.Input 2', usedBy: ['Driver.Launch Aim Switch'] }] } }, path: { ok: true } }] });
    assert.deepStrictEqual(plain(sub), ['Driver Counter Switch 2', 'Driver Launch Aim Switch']);
});

test('DBC export: wheel outputs and LED inputs, M1 receive messages named from the wheel or the tune', function () {
    var z = C.zcParse(zscp()), m = m1WithMessages();
    m.messages[1].signals[0].resource = 'Firmware 10';
    m.messages[0].signals[0].resource = 'Firmware 4';
    var names = C.cnFirmwareNames({ zestek: { model: z }, isolator: { model: C.icParse(isolator()) }, dash: null }, m);
    var dbc = C.dbExport({ zestek: z, m1: m, names: names });
    assert.ok(/^BO_ 376 Zestek_Out_0x178: 2 Zestek$/m.test(dbc), dbc);
    assert.ok(/^ SG_ Horn : 7\|1@1\+ \(1,0\) \[0\|1\] "" M1$/m.test(dbc), 'Horn = position 0 = B0 bit 7');
    assert.ok(/^ SG_ Spare : 14\|1@1\+/m.test(dbc), 'position 9 = B1 bit 6');
    assert.ok(/^BO_ 1616 Zestek_In_0x650: 8 M1$/m.test(dbc) && /^ SG_ CruiseEnable : 58\|1@1\+/m.test(dbc), 'LED input, B7 bit 2');
    assert.ok(/^BO_ 690 M1_Rx_1_0x2B2: 8/m.test(dbc) && /^ SG_ FIRMWARE4_Brake_Pressure : 7\|8@0\+/m.test(dbc), dbc);
    assert.ok(!/M1_Rx_3_0x178/.test(dbc), 'the wheel frame is described once, by the wheel');
    assert.ok(/CM_ SG_ 376 Horn "Zestek output 1 Horn";/.test(dbc));
});

var SIDES = { m1: 'A', zestek: 'B', dash: 'B' };

test('write the planner’s copy into a copy of the settings: old wheel steps out, one byte copy in, checks follow', function () {
    var z = C.zcParse(zscp()), file = isolator(), iso = C.icParse(file);
    var plan = C.cpPlan({ zestek: z, isolator: iso, m1: m1WithMessages(), sides: SIDES }, 2);
    var opt = plan.options.filter(function (o) { return o.kind === 'copy'; })[0];
    var out = C.ieApplyPlan(file, opt);
    assert.notStrictEqual(out, file);
    assert.strictEqual(file.settings.xforms[0].ops.length, 2, 'the original is untouched');
    var ops = out.settings.xforms[0].ops;
    assert.deepStrictEqual(plain(ops.map(function (o) { return [o.kind, o.srcBus, o.srcId, o.srcStart, o.dstStart, o.flags, o.value]; })),
        [[2, 0, 0, 0, 0, 0, 8], [4, 1, 0x178, 16, 8, 6, 0]], 'set length kept; copy B2 → B1, zero if missing + catch taps');
    assert.strictEqual(out.settings.routes.length, 3, 'the route already passes: no new route');
    var after = C.cdCompare('isolator', iso, C.icParse(out));
    assert.deepStrictEqual(plain(after.map(function (d) { return d.change; })), ['changed']);
    // No route for the frame: a new pass route with a new transform, before nothing (default drop → appended).
    var f2 = isolator(0); f2.settings.routes.splice(0, 1); f2.settings.xforms = [];
    var p2 = C.cpPlan({ zestek: z, isolator: C.icParse(f2), m1: m1WithMessages(), sides: SIDES }, 1).options.filter(function (o) { return o.kind === 'copy'; })[0];
    var o2 = C.ieApplyPlan(f2, p2);
    var r = o2.settings.routes[o2.settings.routes.length - 1];
    assert.deepStrictEqual(plain([r.first, r.dir, r.action, r.xf]), [0x2B2, 2, 0, 2]);
    assert.deepStrictEqual(plain(o2.settings.xforms[0].ops.map(function (o) { return [o.kind, o.value]; })), [[2, 8], [4, 0]]);
    var full = isolator(); full.settings.xforms[0].ops = [1, 2, 3, 4, 5, 6].map(function () { return Object.assign({}, file.settings.xforms[0].ops[0]); });
    assert.throws(function () { C.ieApplyPlan(full, Object.assign({}, opt, { edit: Object.assign({}, opt.edit, { remove: [] }) })); }, /7 steps; the board allows 6/);
});

test('fix a copy step that reads the wrong bus in a copy of the settings', function () {
    var file = isolator();
    file.settings.xforms[0].ops[1].srcBus = 0;
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(file), m1: m1(), dash: null, sides: SIDES });
    var f = find(r, /wrong bus/)[0];
    assert.deepStrictEqual(plain(f.fix), { kind: 'src-bus', transformIndex: 0, step: 1, bus: 'B', text: 'Set step 2 of “ABS + wheel” to read bus B' });
    var out = C.ieApplyFix(file, f.fix);
    assert.strictEqual(out.settings.xforms[0].ops[1].srcBus, 1);
    var r2 = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(out), m1: m1(), dash: null, sides: SIDES });
    assert.strictEqual(find(r2, /wrong bus/).length, 0);
});

function capture(list) {
    var buses = [[], []];
    list.forEach(function (e) { buses[e[0] === 'A' ? 0 : 1].push({ id: e[1], ext: 0, hz: e[3] || 20, len: e[2], data: '00'.repeat(e[2]), age: e[4] || 50 }); });
    return { buses: buses, at: 0 };
}

test('live bus check: missing, short, wrong-bus and unknown frames from the sniffer', function () {
    var z = C.zcParse(zscp()), iso = C.icParse(isolator()), m = m1();
    var res = C.ccAnalyze({ zestek: z, isolator: iso, m1: m, dash: null, sides: SIDES });
    var opts = { result: res, zestek: z, isolator: iso, m1: m, dash: null };
    var L = C.lcCheck(opts, capture([['B', 0x178, 2], ['B', 0x17C, 8], ['B', 0x2B2, 8, 50], ['B', 0x123, 8, 10], ['A', 0x640, 8]]));
    var row = function (id) { return L.rows.filter(function (r) { return r.id === id; })[0]; };
    assert.strictEqual(row(0x178).level, 'bad', 'the copy step reads byte 6 of a 2-byte frame');
    assert.ok(find(L, /0x178 is 2 bytes long on the bus/).length);
    assert.strictEqual(row(0x2B2).level, 'ok');
    assert.deepStrictEqual(plain(L.others.map(function (o) { return [o.id, o.bus, o.verdict]; })), [[0x640, 'A', 'passes to bus B (route 3 “Gauges”)'], [0x123, 'B', 'passes to bus A (default)']]);
    assert.ok(find(L, /1 frame no config reads pass to the M1/).length);
    // The wheel's frame on the M1's side instead: wired to the wrong side (or the sides are wrong).
    var W = C.lcCheck(opts, capture([['A', 0x178, 2], ['B', 0x2B2, 8]]));
    assert.ok(find(W, /0x178 is on bus A, not bus B/).length, JSON.stringify(W.findings));
    // Gone: a frame the M1 reads that the bus no longer carries; and a rate far from the wheel's file.
    var G = C.lcCheck(opts, capture([['B', 0x178, 2, 20, 9000], ['B', 0x17C, 8, 5]]));
    assert.ok(/stopped/.test(row.call(null, 0x178) && G.rows.filter(function (r) { return r.id === 0x178; })[0].notes.join()));
    assert.ok(find(G, /0x2B2 is not on bus B/).length);
    assert.ok(find(G, /0x17C arrives at 5.0 Hz, the wheel’s file says 20 Hz/).length);
});

test('button test: the wheel bit and the bit the isolator sends the M1, presses counted on both', function () {
    var z = C.zcParse(zscp()), iso = C.icParse(isolator());
    var res = C.ccAnalyze({ zestek: z, isolator: iso, m1: m1(), dash: null, sides: SIDES });
    var plan = C.btPlan(res);
    assert.deepStrictEqual(plain(plan.filters), [{ where: 2, ext: 0, first: 0x178, last: 0x178 }, { where: 4, ext: 0, first: 0x178, last: 0x178 },
                                                 { where: 2, ext: 0, first: 0x17C, last: 0x17C }]);
    var horn = plan.controls.filter(function (c) { return c.label === 'Button 1'; })[0];
    assert.deepStrictEqual(plain([horn.wheel.where, horn.wheel.label, horn.m1.map(function (w) { return [w.where, w.label]; }), horn.firmware]),
        [2, '0x178 B0 bit 7', [[4, '0x178 B0 bit 7']], ['FIRMWARE10']]);
    var t = C.btNew(plan), fr = [], at = 0;
    // Horn pressed twice and forwarded; Cruise On (B0 bit 5) pressed on the wheel but the forwarded frame never shows it.
    [[0, 0], [0x80, 0x80], [0, 0], [0x80, 0x80], [0, 0], [0x20, 0], [0, 0]].forEach(function (v) {
        fr.push([at, 2, 0x178, 0, ('0' + v[0].toString(16)).slice(-2) + '00']);
        fr.push([at + 0.001, 4, 0x178, 0, ('0' + v[1].toString(16)).slice(-2) + '00']);
        at += 0.1;
    });
    fr.push([at, 2, 0x178, 0, '0040']); fr.push([at + 0.1, 2, 0x178, 0, '0000']);   // B1 bit 6 = output Spare, on no control
    fr.push([at + 0.2, 2, 0x178, 0, '0001']); fr.push([at + 0.3, 2, 0x178, 0, '0000']);   // B1 bit 0: no output at all
    C.btFeed(t, fr, 0);
    var rep = C.btReport(t), r = function (label) { return rep.rows.filter(function (x) { return x.label === label; })[0]; };
    assert.deepStrictEqual(plain([r('Button 1').level, r('Button 1').note]), ['ok', 'pressed 2×, arrived every time']);
    assert.strictEqual(r('Button 2').level, 'bad');
    assert.ok(/never changed on the M1’s bus/.test(r('Button 2').note), r('Button 2').note);
    assert.strictEqual(rep.rows.filter(function (x) { return /paddle/i.test(x.label); })[0].level, 'untested', JSON.stringify(rep.rows.map(function (x) { return x.label; })));
    assert.ok(rep.other.some(function (o) { return o.byte === 1 && o.bit === 0; }), 'B1 bit 0 changed with no output on it');
});

test('harness check: device sides, speeds and isolator terminators against the harness CAN network', function () {
    var z = C.zcParse(zscp()), file = isolator(), iso = C.icParse(file);
    var res = C.ccAnalyze({ zestek: z, isolator: iso, m1: m1(), dash: C.DASH_MAP, sides: SIDES });
    var net = { id: 'n1', name: 'CAN 2', bitrate: 500, notes: '', hubLinks: [{ a: 'hB', b: 'h3', data: true }], terminators: [], feeds: [], powerLinks: [],
        hubs: [{ id: 'hA', name: 'Iso 1A', type: 'isolator', side: 'A', termination: true, bridge: { net: 'n1', hub: 'hB' }, ports: [] },
               { id: 'hB', name: 'Iso 1B–5B', type: 'isolator', side: 'B', termination: false, bridge: { net: 'n1', hub: 'hA' }, ports: [] },
               { id: 'h3', name: '3 Port Hub', ports: [] }],
        devices: [{ id: 'd1', name: 'M142', hub: 'hA', termination: true, bitrate: '' }, { id: 'd2', name: 'Zestek Wheel', hub: 'h3', termination: true, bitrate: '' },
                  { id: 'd3', name: 'Dashboard (LCD)', hub: 'hA', termination: false, bitrate: '1000' }] };
    file.settings.term = [1, 1];
    var h = C.hcCheck([{ name: 'Car', canNetworks: [net] }], { result: res, isolator: iso, raw: file.settings });
    assert.strictEqual(h.network, 'CAN 2');
    assert.deepStrictEqual(plain(h.rows.map(function (r) { return [r.dev, r.harnessSide, r.carSide, r.level]; })),
        [['m1', 'A', 'A', 'ok'], ['zestek', 'B', 'B', 'ok'], ['dash', 'A', 'B', 'bad']]);
    assert.ok(find(h, /Dash LCD: the harness and Car Config disagree/).length);
    assert.ok(find(h, /Harness speeds differ from the isolator’s bus A/).length, 'the LCD at 1 Mbit/s');
    assert.ok(find(h, /terminator on ports 1B–5B: the harness says off, the settings on/).length);
    assert.ok(!find(h, /Bus A has/).length, 'M142 + the isolator’s 1A terminator');
    assert.ok(find(h, /Bus B has 1 termination in the harness/).length, 'only the wheel terminates bus B');
    // Swap buses: connector 0 (1A) is bus B in the settings.
    file.settings.swap = 1;
    var hs = C.hcCheck([{ name: 'Car', canNetworks: [net] }], { result: res, isolator: iso, raw: file.settings });
    assert.strictEqual(hs.rows[0].harnessSide, 'B');
    assert.deepStrictEqual(plain(C.hcCheck([{ name: 'x', canNetworks: [] }], { result: res }).rows), []);
});

test('cross-check: a frame the M1 needs that the isolator drops', function () {
    var iso = isolator();
    iso.settings.routes[1].action = 1;   // drop 0x178 B → A
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: C.icParse(iso), m1: m1(), dash: null, sides: { m1: 'A', zestek: 'B', dash: 'B' } });
    var horn = r.wheel.filter(function (w) { return w.control.id === 'button-1'; })[0];
    assert.strictEqual(horn.level, 'warn');
    assert.ok(/blocked: route 2/.test(horn.note), horn.note);
});

test('cross-check without an isolator: everything on one bus', function () {
    var r = C.ccAnalyze({ zestek: C.zcParse(zscp()), isolator: null, m1: m1(), dash: C.DASH_MAP });
    assert.strictEqual(r.wheel.filter(function (w) { return w.control.id === 'button-1'; })[0].level, 'ok');
    assert.strictEqual(find(r, /Unrouted/).length, 0);
});

var failed = 0;
tests.forEach(function (t) {
    try { t.fn(); console.log('  ✓ ' + t.name); } catch (e) { failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); }
});
console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
