/**
 * fixtures-car-config.js — Small synthetic Car Config inputs shared by test-car-config.js and test-car-config-ui.js: a Zestek
 * wheel like the Aston's, a CANisolator settings file and an M1 model (ccM1 shape). Not a test itself (run-all skips it).
 *   require('./fixtures-car-config.js')(C) with C = a vm context holding can-bits.js → { field, empty, zscp, isolator, m1, m1WithMessages }
 */

'use strict';

module.exports = function (C) {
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

    function m1WithMessages(firmware) {
        var m = m1(), slot = function (n, start, len) { return { n: n, start: start, length: len, resource: len ? 'Firmware x' : 'Display Only', used: len > 0 }; };
        var free = function (from) { var a = []; for (var i = from; i <= 8; i++) a.push(slot(i, 0, 0)); return a; };
        m.messages = [
            { n: 1, bus: 'CAN Bus 2', id: 0x2B2, ext: false, format: 'Big Endian', signals: [slot(1, 0, 8)].concat(free(2)) },
            { n: 3, bus: 'CAN Bus 2', id: 0x178, ext: false, format: 'Big Endian', signals: [slot(1, 0, 1), slot(2, 2, 1), slot(3, 6, 1), slot(4, 12, 1)].concat(free(5)) }
        ];
        m.freeFirmware = firmware || [7, 8, 9];
        return m;
    }

    return { field: field, empty: empty, zscp: zscp, isolator: isolator, m1: m1, m1WithMessages: m1WithMessages };
};
