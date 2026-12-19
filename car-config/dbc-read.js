/**
 * car-config/dbc-read.js — Reads a DBC file (messages, signals, comments, value tables). Needs can-bits.js for the bit positions.
 *
 *   dbcParse(text) → { nodes: [name], messages: [{ id, ext, name, length, sender, comment, periodMs,
 *                      signals: [{ name, start, length, intel, signed, factor, offset, min, max, unit, receivers, comment, values, bits }] }] }
 *     bits = [{ byte, bit }] in DBC numbering (can-bits.js): Intel (@1) from the start bit up, Motorola (@0) from the start bit down.
 *     values = { raw: label } from VAL_ lines; periodMs from a GenMsgCycleTime attribute, else from the message comment
 *     ("Sent every 20 ms").
 *   Extended IDs are written with bit 31 set in DBC files; ext = true and id = the 29-bit ID.
 */

function dbcUnquote(s) { return s.replace(/\\"/g, '"'); }

function dbcParse(text) {
    var out = { nodes: [], messages: [] }, byId = {}, cur = null;
    var src = String(text || '').replace(/\r\n?/g, '\n');
    function msg(raw) { return byId[raw]; }
    function sig(raw, name) {
        var m = msg(raw);
        if (!m) return null;
        for (var i = 0; i < m.signals.length; i++) if (m.signals[i].name === name) return m.signals[i];
        return null;
    }
    src.split('\n').forEach(function (line) {
        var t = line.trim(), m;
        if ((m = /^BU_\s*:(.*)$/.exec(t))) { out.nodes = m[1].trim().split(/\s+/).filter(Boolean); return; }
        if ((m = /^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+(\w+)/.exec(t))) {
            var raw = +m[1], ext = raw >= 0x80000000;
            cur = { id: ext ? raw - 0x80000000 : raw, ext: ext, name: m[2], length: +m[3], sender: m[4] === 'Vector__XXX' ? '' : m[4],
                    comment: '', periodMs: null, signals: [], raw: raw };
            byId[raw] = cur;
            out.messages.push(cur);
            return;
        }
        if ((m = /^SG_\s+(\w+)\s*(?:M|m\d+)?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([^,]+),\s*([^)]+)\)\s*\[\s*([^|]*)\|([^\]]*)\]\s*"([^"]*)"\s*(.*)$/.exec(t))) {
            if (!cur) return;
            var start = +m[2], len = +m[3], intel = m[4] === '1';
            cur.signals.push({ name: m[1], start: start, length: len, intel: intel, signed: m[5] === '-', factor: +m[6], offset: +m[7],
                               min: +m[8], max: +m[9], unit: m[10], receivers: m[11].split(/[\s,]+/).filter(function (x) { return x && x !== 'Vector__XXX'; }),
                               comment: '', values: null, bits: intel ? cbIntel(start, len) : cbMotorola(start, len) });
            return;
        }
        if (!/^(BO_|SG_)/.test(t)) cur = null;
    });
    // Comments, value tables and attributes can span lines: scan the whole text.
    var re = /CM_\s+(BO_|SG_)\s+(\d+)\s+(?:(\w+)\s*)?"((?:[^"\\]|\\.)*)"\s*;/g, m;
    while ((m = re.exec(src))) {
        var target = m[1] === 'BO_' ? msg(+m[2]) : sig(+m[2], m[3]);
        if (target) target.comment = dbcUnquote(m[4]);
    }
    re = /VAL_\s+(\d+)\s+(\w+)\s+((?:-?\d+\s+"(?:[^"\\]|\\.)*"\s*)+);/g;
    while ((m = re.exec(src))) {
        var s = sig(+m[1], m[2]);
        if (!s) continue;
        s.values = {};
        var vr = /(-?\d+)\s+"((?:[^"\\]|\\.)*)"/g, v;
        while ((v = vr.exec(m[3]))) s.values[v[1]] = dbcUnquote(v[2]);
    }
    re = /BA_\s+"GenMsgCycleTime"\s+BO_\s+(\d+)\s+(\d+)\s*;/g;
    while ((m = re.exec(src))) { var mm = msg(+m[1]); if (mm) mm.periodMs = +m[2]; }
    out.messages.forEach(function (x) {
        if (x.periodMs === null) {
            var p = /every\s+(\d+(?:\.\d+)?)\s*ms/i.exec(x.comment);
            if (p) x.periodMs = +p[1];
        }
        delete x.raw;
    });
    return out;
}

/** A signal's raw value from frame bytes (array of numbers), and its scaled value. */
function dbcRaw(sigDef, data) {
    var v = 0;
    // bits are listed LSB first for Intel, MSB first for Motorola.
    var order = sigDef.intel ? sigDef.bits.slice().reverse() : sigDef.bits;
    for (var i = 0; i < order.length; i++) {
        var b = order[i], byte = data[b.byte];
        if (byte === undefined) return null;
        v = v * 2 + ((byte >> b.bit) & 1);
    }
    if (sigDef.signed && sigDef.length > 1 && v >= Math.pow(2, sigDef.length - 1)) v -= Math.pow(2, sigDef.length);
    return v;
}
function dbcValue(sigDef, data) {
    var r = dbcRaw(sigDef, data);
    return r === null ? null : r * sigDef.factor + sigDef.offset;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { dbcParse: dbcParse, dbcRaw: dbcRaw, dbcValue: dbcValue };
