#!/usr/bin/env node
/**
 * tools/sync-dash-map.js — Rebuild car-config/dash-map.js (what the dash LCD reads from CAN) from the dash project.
 *
 *   node tools/sync-dash-map.js [path to Ultimate_Gauge_Board_AST_Animated_V2] [output file]
 *     (defaults ~/Documents/Arduino/Ultimate_Gauge_Board_AST_Animated_V2 and car-config/dash-map.js)
 *
 * Reads the README's "CAN keypad (0x17C, byte N)" and "CAN Messages" tables, and the bit rate from CANBus_Driver.h (CANBUS_SPEED).
 * Signal specs in the table: "B2-3" bytes 2–3, "B6" byte 6, "B3 bit 4", "B5 bits 0–7", "B1 bits 3-0 + B2". Keep that style in the
 * README when adding a signal, then re-run this. Prints what changed against the current file.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var dir = path.resolve(process.argv[2] || path.join(require('os').homedir(), 'Documents', 'Arduino', 'Ultimate_Gauge_Board_AST_Animated_V2'));
var readme = path.join(dir, 'README.md');
var driver = path.join(dir, 'CANBus_Driver.h');
var dst = path.resolve(process.argv[3] || path.join(__dirname, '..', 'car-config', 'dash-map.js'));
if (!fs.existsSync(readme)) { console.error('Not found: ' + readme); process.exit(1); }

/** Bits of a spec such as "B2-3, signed" or "B5 bits 0–7, B6 bit 7" or "B1 bits 3-0 + B2" → [{ byte, bit }] (MSB first per byte). */
function specBits(spec) {
    var out = [], re = /B(\d)(?:\s*[-–]\s*(\d))?(?:\s+bits?\s+(\d)(?:\s*[-–]\s*(\d))?)?/g, m;
    while ((m = re.exec(spec))) {
        var b0 = +m[1], b1 = m[2] !== undefined ? +m[2] : b0;
        for (var y = b0; y <= b1; y++) {
            var hi = 7, lo = 0;
            if (m[3] !== undefined) { var a = +m[3], c = m[4] !== undefined ? +m[4] : a; hi = Math.max(a, c); lo = Math.min(a, c); }
            for (var bit = hi; bit >= lo; bit--) out.push({ byte: y, bit: bit });
        }
    }
    return out;
}

/** Splits "A (x, y), B (z)" at top-level commas. */
function splitTop(text) {
    var parts = [], depth = 0, cur = '';
    for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
}

function rows(md, heading) {
    var i = md.search(new RegExp('^#+\\s*' + heading, 'm'));
    if (i < 0) return { head: null, rows: [] };
    var lines = md.slice(i).split('\n'), head = lines[0], out = [], started = false;
    for (var k = 1; k < lines.length; k++) {
        var l = lines[k];
        if (/^#/.test(l)) break;
        if (/^\|/.test(l)) {
            started = true;
            if (/^\|\s*-/.test(l)) continue;
            out.push(l.split('|').slice(1, -1).map(function (c) { return c.trim(); }));
        } else if (started && l.trim()) break;
    }
    return { head: head, rows: out.slice(1) };
}

var md = fs.readFileSync(readme, 'utf8');
var signals = [];

// Keypad: "### CAN keypad (0x17C, byte 1)" with | Bit | Function |
var kp = rows(md, 'CAN keypad');
var kpm = kp.head && /0x([0-9A-F]+)\s*,\s*byte\s*(\d)/i.exec(kp.head);
if (kpm) {
    kp.rows.forEach(function (r) {
        var text = r[1], name = text.replace(/\s*\(.*$/, '').replace(/\..*$/, ''), note = (/\(([^)]*)\)/.exec(text) || [])[1] || '';
        signals.push({ id: parseInt(kpm[1], 16), name: 'Keypad: ' + name.charAt(0).toLowerCase() + name.slice(1), bits: [{ byte: +kpm[2], bit: +r[0] }], note: note });
    });
}
// CAN Messages: | ID | Signals used | Scaling |
rows(md, 'CAN Messages').rows.forEach(function (r) {
    var id = parseInt(r[0], 16);
    if (!(id >= 0) || (kpm && id === parseInt(kpm[1], 16))) return;
    // "…, only for engines with more than 8 cylinders": the dash uses these signals only on some cars.
    var only = /\bonly (?:for|when|with)\b[^|]*$/i.exec(r[1]);
    splitTop(only ? r[1].slice(0, only.index).replace(/[\s,]+$/, '') : r[1]).forEach(function (part) {
        var m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(part);
        if (!m) return;
        var bits = specBits(m[2]);
        if (!bits.length) return;
        var extra = m[2].replace(/B\d(?:\s*[-–]\s*\d)?(?:\s+bits?\s+\d(?:\s*[-–]\s*\d)?)?/g, '').replace(/^[\s,+]+|[\s,+]+$/g, '');
        signals.push({ id: id, name: m[1].replace(/_/g, ' ').replace(/^./, function (c) { return c.toUpperCase(); }), bits: bits, note: extra,
                       optional: only ? only[0].trim() : null });
    });
});
if (!signals.length) { console.error('No signals found in ' + readme + ' (tables "CAN keypad" and "CAN Messages")'); process.exit(1); }

var rate = null;
if (fs.existsSync(driver)) {
    var rm = /#define\s+CANBUS_SPEED\s+(\d+)/.exec(fs.readFileSync(driver, 'utf8'));
    if (rm) rate = +rm[1];
}
var commit = '';
try { commit = cp.execFileSync('git', ['-C', dir, 'log', '-1', '--format=%h %cs', '--', 'README.md'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { commit = 'not a git checkout'; }

function bitsCode(bits) {
    // Whole bytes as dmBytes(first, last), the rest as dmBit(byte, bit).
    var parts = [], i = 0;
    while (i < bits.length) {
        var b = bits[i];
        if (b.bit === 7 && i + 7 < bits.length && bits[i + 7].byte === b.byte && bits[i + 7].bit === 0) {
            var first = b.byte, last = b.byte;
            i += 8;
            while (i + 7 < bits.length && bits[i].byte === last + 1 && bits[i].bit === 7 && bits[i + 7].bit === 0) { last++; i += 8; }
            parts.push(first === last ? 'dmBytes(' + first + ')' : 'dmBytes(' + first + ', ' + last + ')');
        } else { parts.push('dmBit(' + b.byte + ', ' + b.bit + ')'); i++; }
    }
    return parts.length === 1 ? parts[0] : parts[0] + parts.slice(1).map(function (p) { return '.concat(' + p + ')'; }).join('');
}

function hex(id) { return '0x' + id.toString(16).toUpperCase(); }
var body = signals.map(function (s) {
    return '        { id: ' + hex(s.id) + ', name: ' + JSON.stringify(s.name) + ', bits: ' + bitsCode(s.bits) + (s.note ? ', note: ' + JSON.stringify(s.note) : '') + (s.optional ? ', optional: ' + JSON.stringify(s.optional) : '') + ' }';
}).join(',\n');

var out = "/**\n" +
" * car-config/dash-map.js — What the dash LCD (Ultimate Gauge Board, Aston Martin edition) reads from CAN.\n" +
" * GENERATED by tools/sync-dash-map.js from the dash project's README (" + commit + ") and CANBus_Driver.h: don't edit by hand;\n" +
" * change the README's \"CAN keypad\" / \"CAN Messages\" tables and re-run the script.\n" +
" * Byte numbers are 0-based (B0 = first data byte), bit 0 = least significant.\n" +
" *\n" +
" *   DASH_MAP = { name, source, bitRate, signals: [{ id, name, bits: [{ byte, bit }], note, optional }] }\n" +
" *   optional = the README's condition (\"only for engines with more than 8 cylinders\"): the dash works without it.\n" +
" */\n\n" +
"function dmBytes(first, last) {\n" +
"    var out = [];\n" +
"    for (var y = first; y <= (last === undefined ? first : last); y++) for (var b = 7; b >= 0; b--) out.push({ byte: y, bit: b });\n" +
"    return out;\n" +
"}\n\n" +
"function dmBit(byte, bit) { return [{ byte: byte, bit: bit }]; }\n\n" +
"var DASH_MAP = {\n" +
"    name: 'Dash LCD (Ultimate Gauge Board)',\n" +
"    source: " + JSON.stringify('Ultimate_Gauge_Board_AST_Animated_V2 README, ' + commit) + ",\n" +
"    bitRate: " + (rate ? JSON.stringify(rate >= 1000000 ? rate / 1000000 + ' Mbit/s' : rate / 1000 + ' kbit/s') : 'null') + ",\n" +
"    signals: [\n" + body + "\n    ]\n};\n\n" +
"if (typeof module !== 'undefined' && module.exports) module.exports = { DASH_MAP: DASH_MAP };\n";

// What changed (ids and bits), against the current file.
var before = null;
try { before = require(dst).DASH_MAP; } catch (e) { before = null; }
fs.writeFileSync(dst, out);
delete require.cache[require.resolve(dst)];
var after = require(dst).DASH_MAP;
function keys(map) {
    var k = {};
    (map ? map.signals : []).forEach(function (s) { k[hex(s.id) + ' ' + s.bits.map(function (b) { return b.byte + '.' + b.bit; }).join(',')] = s.name; });
    return k;
}
var kb = keys(before), ka = keys(after);
var added = Object.keys(ka).filter(function (k) { return !kb[k]; }), removed = Object.keys(kb).filter(function (k) { return !ka[k]; });
console.log('Wrote ' + path.relative(process.cwd(), dst) + ': ' + after.signals.length + ' signals, ' + (after.bitRate || 'bit rate unknown') + ' (' + commit + ')');
added.forEach(function (k) { console.log('  + ' + ka[k] + '  ' + k.split(' ')[0]); });
removed.forEach(function (k) { console.log('  - ' + kb[k] + '  ' + k.split(' ')[0]); });
if (!added.length && !removed.length) console.log('  Same signals and bits as before.');
