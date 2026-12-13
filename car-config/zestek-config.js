/**
 * car-config/zestek-config.js — Reads a Zestek wheel configuration (.zscp, JSON saved by Zestek Workstation) in Open CAN mode.
 * Needs can-bits.js.
 *
 * File layout (SCX Pro, verified against Zestek Workstation 1.0.14's own reader):
 *   can_config.stream_config[i]  { can_id, is_active: 0 off | 1 send | 2 receive, size: bytes }; send rate = can_config.speed
 *   can_config.out_boolean_data[i] / out_integer_data[i]  what the wheel sends: { name, is_active, stream_id, start_position, width,
 *                                 byte_order: 0 Big | 1 Little }; positions are MSB-first (0 = bit 7 of byte 0), see can-bits.js
 *   can_config.in_boolean_data[i] / in_integer_data[i]    what it reads (button LEDs, knob lights) from received streams
 *   key_config[k]  { device_type, config_buffer: [function, blink, lock, input channel] } for physical key k (0–31):
 *     device_type 6 = Open CAN custom: function = out_boolean_data index (255 = none), blink/lock = 1/0, input channel =
 *     in_boolean_data index that lights the button (255 = none); 5 = Hub Control (brightness…); 0 = OEM Adapter (unused here)
 *   Keys of the SCX Pro: 0–9 buttons, 10/11 left/right paddle, 12–18 left joystick and 19–25 right joystick (press, up, down,
 *   left, right, rotate left, rotate right), 26–28 left knob and 29–31 right knob (press, up, down).
 *
 *   zcParse(json)  → model { wheel, sendRate, bitRate, streams, outputs, inputs, keys, controls (each with .light for buttons 1–10), warnings }
 *   ZC_SCX_PRO     the SCX Pro layout: controls with their keys and default label positions on a front photo (fractions)
 */

var ZC_BIT_RATES = ['100 kbit/s', '125 kbit/s', '250 kbit/s', '500 kbit/s', '1 Mbit/s'];
var ZC_SEND_RATES = [1, 2, 5, 10, 20, 50, 100, 200];
var ZC_HUB_FUNCTIONS = { 1: 'Brightness +', 2: 'Brightness −', 3: 'Switch all lights', 4: 'Shift light boost +', 5: 'Shift light boost −', 55: 'None' };
var ZC_DEVICE_TYPES = { 0: 'OEM Adapter', 2: 'VeloSwitch', 4: 'Aux Control', 5: 'Hub Control', 6: 'Open CAN', 7: 'Open CAN (Haltech)', 8: 'VeloBridge' };
var ZC_NONE = 255;

var ZC_JOYSTICK_SLOTS = ['Press', 'Up', 'Down', 'Left', 'Right', 'Rotate left', 'Rotate right'];
var ZC_KNOB_SLOTS = ['Press', 'Up', 'Down'];

/** Default positions are fractions of a straight-on front photo of the wheel (x right, y down); users can move them. */
var ZC_SCX_PRO = {
    id: 'scx-pro', name: 'Zestek SCX Pro',
    controls: [
        { id: 'button-1', label: 'Button 1', where: 'Top left cluster, left', keys: [0], x: 0.279, y: 0.264 },
        { id: 'button-2', label: 'Button 2', where: 'Top left cluster, top', keys: [1], x: 0.332, y: 0.190 },
        { id: 'button-3', label: 'Button 3', where: 'Top left cluster, right', keys: [2], x: 0.375, y: 0.252 },
        { id: 'button-4', label: 'Button 4', where: 'Top right cluster, left', keys: [3], x: 0.607, y: 0.250 },
        { id: 'button-5', label: 'Button 5', where: 'Top right cluster, top', keys: [4], x: 0.651, y: 0.190 },
        { id: 'button-6', label: 'Button 6', where: 'Top right cluster, right', keys: [5], x: 0.704, y: 0.264 },
        { id: 'button-7', label: 'Button 7', where: 'Bottom left cluster, lower', keys: [6], x: 0.281, y: 0.792 },
        { id: 'button-8', label: 'Button 8', where: 'Bottom left cluster, upper', keys: [7], x: 0.310, y: 0.667 },
        { id: 'button-9', label: 'Button 9', where: 'Bottom right cluster, upper', keys: [8], x: 0.677, y: 0.667 },
        { id: 'button-10', label: 'Button 10', where: 'Bottom right cluster, lower', keys: [9], x: 0.703, y: 0.796 },
        { id: 'paddle-left', label: 'Left paddle', where: 'Left paddle', keys: [10], x: 0.172, y: 0.500 },
        { id: 'paddle-right', label: 'Right paddle', where: 'Right paddle', keys: [11], x: 0.828, y: 0.500 },
        { id: 'joystick-left', label: 'Left joystick', where: 'Bottom left cluster, gold cap', keys: [12, 13, 14, 15, 16, 17, 18],
          slots: ZC_JOYSTICK_SLOTS, x: 0.370, y: 0.778 },
        { id: 'joystick-right', label: 'Right joystick', where: 'Bottom right cluster, gold cap', keys: [19, 20, 21, 22, 23, 24, 25],
          slots: ZC_JOYSTICK_SLOTS, x: 0.619, y: 0.778 },
        { id: 'knob-left', label: 'Left knob', where: 'Left side, gold knob', keys: [26, 27, 28], slots: ZC_KNOB_SLOTS, x: 0.229, y: 0.694 },
        { id: 'knob-right', label: 'Right knob', where: 'Right side, gold knob', keys: [29, 30, 31], slots: ZC_KNOB_SLOTS, x: 0.750, y: 0.694 }
    ]
};

function zcFields(list, streams, dir) {
    return (list || []).map(function (f, i) {
        var s = streams[f.stream_id] || null;
        var used = f.is_active === 1 && f.width > 0;
        var bits = used ? ((f.byte_order & 1) === 1 ? cbZestekLittle(f.start_position, f.width) : cbMsbSeq(f.start_position, f.width)) : [];
        return { index: i, name: f.name || '', active: used, stream: f.stream_id, id: s ? s.id : null, ext: s ? s.ext : false,
                 streamDir: s ? s.dir : null, dir: dir, width: f.width, bits: bits, intel: (f.byte_order & 1) === 1,
                 scale: { multiplier: f.multiplier, division: f.division, offset: f.offset },
                 inFrame: s ? bits.every(function (b) { return b.byte < s.size; }) : false };
    });
}

function zcParse(json) {
    var c = json && json.can_config;
    if (!c || !Array.isArray(c.stream_config) || !Array.isArray(json.key_config)) {
        throw new Error('Not a Zestek Open CAN configuration (.zscp): can_config or key_config is missing');
    }
    var warnings = [];
    var streams = c.stream_config.map(function (s, i) {
        return { index: i, id: s.can_id, ext: s.can_id > 0x7FF, size: s.size,
                 dir: s.is_active === 1 ? 'send' : s.is_active === 2 ? 'receive' : null };
    });
    var outBool = zcFields(c.out_boolean_data, streams, 'send');
    var outInt = zcFields(c.out_integer_data, streams, 'send');
    var inBool = zcFields(c.in_boolean_data, streams, 'receive');
    var inInt = zcFields(c.in_integer_data, streams, 'receive');
    [outBool, outInt, inBool, inInt].forEach(function (list, li) {
        var want = li < 2 ? 'send' : 'receive';
        list.forEach(function (f) {
            if (!f.active) return;
            var what = (li < 2 ? 'Output' : 'Input') + ' ' + (f.index + 1) + ' “' + f.name + '”';
            if (f.streamDir !== want) warnings.push(what + ' is on stream ' + (f.stream + 1) + ', which is not a ' + want + ' stream.');
            else if (!f.inFrame) warnings.push(what + ' runs past the ' + streams[f.stream].size + '-byte frame ' + cbId(f.id, f.ext) + '.');
        });
    });
    var keys = json.key_config.map(function (k, i) {
        var buf = k.config_buffer || [], type = k.device_type, key = { key: i, deviceType: type, typeName: ZC_DEVICE_TYPES[type] || 'Type ' + type };
        if (type === 6 || type === 7) {
            key.kind = 'open-can';
            key.output = buf[0] === ZC_NONE ? null : outBool[buf[0]] || null;
            key.functionIndex = buf[0];
            key.blink = buf[1] === 1;
            key.lock = buf[2] === 1;
            key.led = buf[3] === ZC_NONE ? null : inBool[buf[3]] || null;
            if (key.output && !key.output.active) warnings.push('Key ' + (i + 1) + ' is bound to output ' + (buf[0] + 1) + ', which is switched off.');
        } else if (type === 5) {
            key.kind = 'hub';
            key.hubFunction = ZC_HUB_FUNCTIONS[buf[0]] || 'Hub function ' + buf[0];
        } else {
            key.kind = 'other';
            key.functionIndex = buf[0];
        }
        return key;
    });
    var leds = Array.isArray(json.single_led_config) ? json.single_led_config : [];
    var controls = ZC_SCX_PRO.controls.map(function (ctl) {
        var key = ctl.keys.length === 1 ? keys[ctl.keys[0]] : null;
        return { id: ctl.id, label: ctl.label, where: ctl.where, x: ctl.x, y: ctl.y,
                 light: key && key.key < ZC_LIT_BUTTONS ? zcLight(leds[key.key], key) : null,
                 functions: ctl.keys.map(function (k, j) { return { slot: ctl.slots ? ctl.slots[j] : null, key: keys[k] }; }) };
    });
    return {
        wheel: json.key_config.length === 32 ? ZC_SCX_PRO.name : 'Zestek wheel (' + json.key_config.length + ' keys)',
        layoutKnown: json.key_config.length === 32,
        bitRate: ZC_BIT_RATES[c.bit_rate] || 'code ' + c.bit_rate,
        sendRate: ZC_SEND_RATES[c.speed] || null,
        streams: streams.filter(function (s) { return s.dir; }),
        outputs: outBool.concat(outInt.map(function (f) { return Object.assign(f, { integer: true }); })).filter(function (f) { return f.active; }),
        inputs: inBool.concat(inInt.map(function (f) { return Object.assign(f, { integer: true }); })).filter(function (f) { return f.active; }),
        keys: keys, controls: controls, warnings: warnings,
        // For the planner: unused output slots (Zestek Workstation's output list) and the positions each send stream already uses.
        freeOutputs: outBool.filter(function (f) { return !f.active; }).map(function (f) { return f.index; })
    };
}

/** Buttons 1–10 have an RGB light each (single_led_config[key]); the paddles, joysticks and knobs have none of their own. */
var ZC_LIT_BUTTONS = 10;

function zcHex(rgb) {
    return '#' + (rgb || [0, 0, 0]).slice(0, 3).map(function (v) { return ('0' + Math.max(0, Math.min(255, v | 0)).toString(16)).slice(-2); }).join('');
}

/**
 * A button's light as Zestek Workstation sets it (button page, two tabs): color[0] = "Button light", shown at rest;
 * color[1] = "Indicator light", shown when the button is on: toggled on in lock mode, or in tap mode while its input
 * channel (key config byte 3) reads 1 (or, with no channel, while held). Key byte 1 makes the indicator blink.
 * power_off = that light is switched off. → { rest: { color, on }, active: { color, on, blink }, when }
 */
function zcLight(led, key) {
    if (!led || !Array.isArray(led.color) || led.color.length < 2) return null;
    var c0 = led.color[0], c1 = led.color[1];
    var openCan = key.kind === 'open-can';
    var when = !openCan ? 'set by ' + key.typeName : key.lock ? 'while toggled on' : key.led ? 'while ' + key.led.name + ' is 1' : 'while held';
    return { rest: { color: zcHex(c0.rgb), on: !c0.power_off },
             active: { color: zcHex(c1.rgb), on: !c1.power_off, blink: openCan && !!key.blink }, when: when };
}

/** One-line description of what a key does: "Horn (0x178 B0 bit 7) · momentary". */
function zcKeyText(key) {
    if (!key) return '—';
    if (key.kind === 'hub') return 'Wheel: ' + key.hubFunction;
    if (key.kind === 'open-can') {
        if (!key.output) return 'Not assigned';
        return key.output.name + (key.lock ? ' · toggle' : ' · momentary') + (key.blink ? ', LED blinks' : '');
    }
    return key.typeName + (key.functionIndex !== undefined ? ' function ' + key.functionIndex : '');
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { zcParse: zcParse, zcKeyText: zcKeyText, ZC_SCX_PRO: ZC_SCX_PRO };
}
