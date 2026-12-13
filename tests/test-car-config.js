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
['car-config/can-bits.js', 'car-config/zestek-config.js', 'car-config/isolator-config.js', 'car-config/dash-map.js', 'car-config/car-check.js'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(ROOT + f, 'utf8'), ctx, { filename: f });
});
var C = ctx;

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function plain(x) { return JSON.parse(JSON.stringify(x)); }
function bits(list) { return list.map(function (b) { return b.byte + '.' + b.bit; }).join(' '); }

function field(name, stream, pos, width, order) {
    return { byte_order: order === undefined ? 1 : order, division: 1, is_active: 1, multiplier: 1, name: name, offset: 0, start_position: pos,
             stream_id: stream, width: width || 1 };
}
function empty(n) { var a = []; for (var i = 0; i < n; i++) a.push({ byte_order: 0, division: 0, is_active: 0, multiplier: 0, name: '', offset: 0, start_position: 0, stream_id: 0, width: 0 }); return a; }

/** A wheel like the Aston's: 0x178 (2 bytes) with Horn, Cruise On, 2-Step; 0x17C with the dash keypad bits; LEDs from 0x650. */
function zscp() {
    var streams = [];
    for (var i = 0; i < 120; i++) streams.push({ can_id: 0, is_active: 0, size: 0 });
    streams[0] = { can_id: 0x178, is_active: 1, size: 2 };
    streams[1] = { can_id: 0x17C, is_active: 1, size: 8 };
    streams[2] = { can_id: 0x650, is_active: 2, size: 8 };
    var out = [field('Horn', 0, 0), field('CruiseOn', 0, 2), field('TwoStep', 0, 6), field('ScreenNext', 1, 11), field('Unread', 1, 15), field('Spare', 0, 9)]
        .concat(empty(58));
    var inp = [field('CruiseEnable', 2, 61, 1, 0)].concat(empty(15));
    var keys = [];
    for (var k = 0; k < 32; k++) keys.push({ device_type: 6, config_buffer: [255, 0, 0, 255] });
    keys[0].config_buffer = [0, 0, 0, 255];          // button 1: Horn, momentary
    keys[1].config_buffer = [1, 0, 1, 0];            // button 2: Cruise On, toggle, LED = CruiseEnable
    keys[10].config_buffer = [2, 0, 0, 255];         // left paddle: 2-step
    keys[16].config_buffer = [3, 0, 0, 255];         // left joystick right: next screen
    keys[13].config_buffer = [4, 0, 0, 255];         // left joystick up: bit nobody reads
    keys[17] = { device_type: 5, config_buffer: [2, 0, 0, 0] };   // left joystick rotate left: brightness −
    keys[19] = { device_type: 0, config_buffer: [1, 0, 0, 0] };   // right joystick press: OEM Adapter
    return { can_config: { bit_rate: 3, speed: 4, stream_config: streams, out_boolean_data: out, out_integer_data: empty(32),
                           in_boolean_data: inp, in_integer_data: empty(8) }, key_config: keys };
}

/** Isolator with the M1 on bus A: wheel 0x178 B → A, a merge transform reading 0x178 bytes 6–7, gauges A → B. */
function isolator(defBA) {
    var op = function (kind, o) {
        return Object.assign({ kind: kind, srcBus: 0, srcId: 0, srcExt: 0, srcStart: 0, srcLen: 0, srcOrder: 0, srcSigned: 0, dstStart: 0, dstLen: 0,
            dstOrder: 0, dstSigned: 0, value: 0, factor: 1, offset: 0, staleMs: 0, cmp: 0, step: 0, flags: 0 }, o);
    };
    return { format: 'CanIsolatorC6-settings', version: 1, saved: '2026-12-13T17:32:00Z', firmware: '2.11.4', settings: {
        baud: [500000, 500000], swap: 0, def: [0, defBA === undefined ? 1 : defBA], txMaxAge: 50, btnStale: 250, btnId: 0, btnExt: 0, btn: [],
        xforms: [{ name: 'ABS + wheel', ops: [op(2, { value: 8 }), op(4, { srcBus: 1, srcId: 0x178, srcStart: 48, srcLen: 8, srcOrder: 1, dstStart: 24, dstLen: 8, dstOrder: 1, flags: 2 })] }],
        gens: [],
        routes: [
            { first: 0x2B2, last: 0, ext: 0, dir: 2, action: 0, xf: 2, minMs: 0, onChange: 0, hbMs: 0, note: 'ABS + buttons' },
            { first: 0x178, last: 0, ext: 0, dir: 2, action: 0, xf: 0, minMs: 0, onChange: 0, hbMs: 0, note: 'Wheel' },
            { first: 0x640, last: 0x6FF, ext: 0, dir: 1, action: 0, xf: 0, minMs: 0, onChange: 0, hbMs: 0, note: 'Gauges' }
        ] } };
}

/** M1 reading 0x178 bits 0–15 (Big Endian, start bit = position) and 0x2B2 byte 0. */
function m1() {
    var sig = function (n, id, start, len, readers) {
        return { firmware: n, title: 'FIRMWARE' + n, key: 'r:firmware' + n, signal: 'CAN.Receive.Custom.Message 1.Signal ' + n, bus: 'CAN Bus 2',
                 id: id, ext: false, bits: C.cbMsbSeq(start, len), readers: readers || [] };
    };
    return { transmitStandard: 'CAN Bus 2', signals: [
        sig(4, 0x2B2, 0, 8, [{ group: 'Brake.Pressure', usedBy: ['Brake'] }]),
        sig(10, 0x178, 0, 1, [{ group: 'Driver.Switch 5', usedBy: ['Auxiliary.Output 8.Activate.Switch'] }]),
        sig(12, 0x178, 2, 1, [{ group: 'Driver.Switch 6', usedBy: ['Driver.Cruise On Switch'] }]),
        sig(16, 0x178, 6, 1, [{ group: 'Driver.Switch 2', usedBy: [] }]),
        sig(20, 0x178, 12, 1, [])
    ] };
}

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
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.sides)), { m1: 'A', zestek: 'B', dash: 'B' }, 'sides from the routes');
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
