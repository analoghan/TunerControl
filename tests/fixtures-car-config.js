/**
 * fixtures-car-config.js — Small synthetic Car Config inputs shared by test-car-config.js and test-car-config-ui.js: a Zestek
 * wheel like the Aston's, a CANisolator settings file, an M1 model (ccM1 shape) and an APEX PDM16 project. Not a test itself (run-all skips it).
 *   require('./fixtures-car-config.js')(C) with C = a vm context holding can-bits.js (and pdm-config.js for pdmProject)
 *   → { field, empty, zscp, isolator, m1, m1WithMessages, pdmProject }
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

    // ---- A small APEX PDM16 project (pdm-config.js) ------------------------------------------------------------------------
    function src(id, link) { return { SourceObjectID: id || 0, OutputLinkID: link || 0, sourceOutputLink: null }; }
    function rxVar(id, name, start, len, factor, timeout) {
        return { StartBit: start, BitLength: len, Offset: 0, Multiplier: factor || 1, DisplayUnit: '-', TimeOutMs: String(timeout || 5000), FallbackValue: 0,
                 DataFormat: len === 1 ? 2 : 1, ObjectID: id, OwnerTab: 0, Name: name };
    }
    function value(id, name, from) { return { ValueSource: src(from), ConstantOffset: 0, Multiplier: 1, ObjectID: id, OwnerTab: 1, Name: name, ClassType: 8 }; }
    function output(id, name, pin, fuse, trig, link, tab) {
        return { OutputPin: pin, FuseCurrent: fuse, TriggerMode: 0, Trigger: src(trig, link), RetryAttempts: 3, SoftStart: false, ObjectID: id, OwnerTab: tab === undefined ? 1 : tab, Name: name, ClassType: 1 };
    }
    function wiper(id, name, srcs, tab) {
        var w = { RunTillPark: true, Braking: true, BrakingStartDelay: 0.5, IntermittentDelayTime: 3, WashWipeTimeWipers: 5, WashWipeTimeWashers: 2,
                  ObjectID: id, OwnerTab: tab === undefined ? 1 : tab, Name: name, ClassType: 6 };
        C.PD_WIPER_SOURCES.forEach(function (s) { w[s[1]] = src(srcs[s[0]]); });
        return w;
    }

    /** Wipers from the BCM's 0x6F0 on CAN1; opts: park (connect Motor_Parked), timeout, slowStart (Stalk_Slow start bit), extra (leftover module) */
    function pdmProject(opts) {
        opts = opts || {};
        var objs = [
            { CAN1Baud: 500000, CAN2Baud: 1000000, CAN1ResistorEnabled: false, CAN2ResistorEnabled: false, Pages: [{ ID: 0, Name: 'Main' }, { ID: 1, Name: 'Wipers' }],
              ObjectID: 1, OwnerTab: 0, Name: 'System Stats FW', ClassType: 7 },
            { CANID: 0x6F0, LittleEndian: true, CANBus: 0, IsExtended: false, ObjectID: 52, OwnerTab: 0, Name: 'CB1:0x6F0', ClassType: 9,
              Variables: [rxVar(28, 'Stalk_Slow', opts.slowStart === undefined ? 2 : opts.slowStart, 1, 1, opts.timeout), rxVar(32, 'Stalk_Fast', 3, 1, 1, opts.timeout),
                          rxVar(36, 'Motor_Parked', 7, 1, 1, opts.timeout), rxVar(39, 'Int_Delay', 16, 8, opts.delayFactor || 0.1)] },
            { CANID: 0x659, LittleEndian: false, CANBus: 0, IsExtended: false, ObjectID: 59, OwnerTab: 0, Name: 'CB1:0x659', ClassType: 9,
              Variables: [rxVar(58, 'Vehicle_Speed', 32, 16, 0.1)] },
            value(56, 'V_Stalk_Slow', 28), value(55, 'V_Stalk_Fast', 32), value(60, 'V_Speed', 58), value(61, 'V_Park', 36),
            wiper(78, 'AstonWipers', { slow: 56, fast: 55, speed: 60, park: opts.park ? 61 : 0 }),
            output(29, 'SlowWiperPwr', 'A5', 7, 78, 1), output(30, 'FastWiperPwr', 'A7', 15, 78, 2), output(63, 'WasherMotor', 'A6', 15, 78, 4),
            { CANBus: 0, IDFormat: 0, MessageID: 0x168, SendMode: 0, SendFrequencyHz: 50, ObjectID: 91, OwnerTab: 0, Name: 'CB1:0x168', ClassType: 10,
              Variables: [{ Enabled: true, StartBit: 9, BitLength: 1, LittleEndian: true, IsSigned: false, Multiplier: 1, Offset: 0, TriggerSource: src(56), Name: 'SlowOut' }] }
        ];
        if (opts.extra) objs.push({ Type: 1, SourcePin: '0', Pullup: 2, ObjectID: 11, OwnerTab: 0, Name: 'Wiper SlowMode Tr', ClassType: 3 },
                                  { Type: 1, SourcePin: 'A12', Pullup: 1, ObjectID: 26, OwnerTab: 0, Name: 'Wiper Park Switch', ClassType: 3 },
                                  wiper(31, 'Wiper Module', { slow: 11, park: 26 }, 0), output(65, 'Wipers Slow', 'A5', 7, 31, 1, 0));
        return { ObjectVersion: 1, Objects: objs };
    }

    return { field: field, empty: empty, zscp: zscp, isolator: isolator, m1: m1, m1WithMessages: m1WithMessages, pdmProject: pdmProject };
};
