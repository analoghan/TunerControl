/**
 * car-config/dbc-export.js — A DBC file of the wheel's frames and the M1's CAN receive messages, named from the configs, for the
 * CANisolator config tool's DBC tab (ID sniffer, frame monitor and graph decode them by name) or any CAN tool.
 * Needs can-bits.js.
 *
 *   dbExport({ zestek, m1, names }) → DBC text
 *     zestek = zcParse(); m1 = ccM1() (optional); names = cnFirmwareNames() (optional: FIRMWAREn → wheel output names)
 *   Messages: every Zestek send stream (its outputs), every Zestek receive stream (its inputs: LED channels), and every M1 custom
 *   receive message that is not a wheel frame (its signals, named after the wheel output or the FIRMWARE channel, with the M1's scaling).
 *   Zestek integer fields are exported raw (their scaling is in the signal comment).
 *   Bit order: Zestek "Little" and M1 "Little Endian" fields are Intel (@1, start = lowest bit); the rest Motorola (@0, start = highest).
 */

function dbName(text, used) {
    var n = String(text || 'Signal').replace(/\+/g, 'Plus').replace(/-/g, 'Minus').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'Signal';
    if (/^\d/.test(n)) n = 'S_' + n;
    var base = n, k = 2;
    while (used[n]) n = base + '_' + (k++);
    used[n] = true;
    return n;
}

function dbNum(x) { return String(Math.round(x * 1e9) / 1e9); }

/** One SG_ line. intel: bits[0] is the lowest bit (Intel); otherwise bits[0] is the highest (Motorola). */
function dbSignal(name, bits, intel, factor, offset, unit, receivers) {
    var len = bits.length, start = cbKey(bits[0]);
    var max = (Math.pow(2, len) - 1) * factor + offset;
    return ' SG_ ' + name + ' : ' + start + '|' + len + '@' + (intel || len === 1 ? '1' : '0') + '+ (' + dbNum(factor) + ',' + dbNum(offset) + ') [' +
        dbNum(Math.min(offset, max)) + '|' + dbNum(Math.max(offset, max)) + '] "' + (unit || '') + '" ' + (receivers || 'Vector__XXX');
}

function dbExport(opts) {
    var z = opts.zestek, m1 = opts.m1 || null, names = opts.names || {};
    var lines = ['VERSION "TunerControl Car Config"', '', 'NS_ :', '', 'BS_:', '', 'BU_: Zestek M1', ''];
    var comments = [], msgNames = {}, done = {};
    function frameId(id, ext) { return ext ? (id | 0x80000000) >>> 0 : id; }
    function message(id, ext, nameText, size, sender, sigLines, comment) {
        var key = (ext ? 'x' : 's') + id;
        if (done[key] || !sigLines.length) return;
        done[key] = true;
        lines.push('BO_ ' + frameId(id, ext) + ' ' + dbName(nameText, msgNames) + ': ' + size + ' ' + sender);
        lines.push.apply(lines, sigLines.map(function (s) { return s.line; }));
        lines.push('');
        if (comment) comments.push('CM_ BO_ ' + frameId(id, ext) + ' "' + comment.replace(/"/g, "'") + '";');
        sigLines.forEach(function (s) { if (s.comment) comments.push('CM_ SG_ ' + frameId(id, ext) + ' ' + s.name + ' "' + s.comment.replace(/"/g, "'") + '";'); });
    }
    if (z) z.streams.forEach(function (s) {
        var fields = (s.dir === 'send' ? z.outputs : z.inputs).filter(function (f) { return f.id === s.id && f.ext === s.ext && f.bits.length; });
        var used = {};
        var sigs = fields.map(function (f) {
            var n = dbName(f.name || (s.dir === 'send' ? 'Output_' : 'Input_') + (f.index + 1), used);
            // Raw values: how Zestek stores an integer field's offset (216 for −40?) isn't verified, so its scaling goes in the comment.
            var sc = f.scale || {};
            return { name: n, line: dbSignal(n, f.bits, f.intel, 1, 0, '', s.dir === 'send' ? 'M1' : 'Zestek'),
                     comment: 'Zestek ' + (s.dir === 'send' ? 'output ' : 'input ') + (f.index + 1) + (f.name ? ' ' + f.name : '') +
                         (f.integer ? ' (raw; Zestek scaling × ' + sc.multiplier + ' ÷ ' + sc.division + ' + ' + sc.offset + ')' : '') };
        });
        message(s.id, s.ext, 'Zestek_' + (s.dir === 'send' ? 'Out_' : 'In_') + cbId(s.id, s.ext), s.size, s.dir === 'send' ? 'Zestek' : 'M1', sigs,
            'Zestek wheel ' + (s.dir === 'send' ? 'sends' : 'reads') + ' this (stream ' + (s.index + 1) + ')');
    });
    if (m1 && m1.messages) {
        m1.messages.forEach(function (m) {
            if (!m.id) return;
            var used = {}, sigs = [];
            m.signals.forEach(function (sg) {
                if (!sg.used) return;
                var intel = /little/i.test(m.format || '');
                var bits = intel ? cbIntel(sg.start, sg.length) : cbMsbSeq(sg.start, sg.length);
                var fw = /(\d+)/.exec(sg.resource || ''), title = fw ? 'FIRMWARE' + fw[1] : null;
                var wheel = title && names[title] ? names[title].map(function (w) { return w.output; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).join('_') : '';
                var full = (m1.signals || []).filter(function (x) { return x.title === title && x.id === m.id; })[0];
                var sc = full && full.scale ? full.scale : { multiplier: 1, divisor: 1, adder: 0 };
                // Not a wheel bit: name it after what the tune reads it into (FIRMWARE4_Brake_Pressure_Front).
                var reader = full && full.readers.length ? full.readers[0].group.split('.').slice(-2).join(' ') : '';
                var n = dbName(wheel || (title ? title + (reader ? '_' + reader : '') : 'Signal_' + sg.n), used);
                sigs.push({ name: n, line: dbSignal(n, bits, intel, (Number(sc.multiplier) || 1) / (Number(sc.divisor) || 1), Number(sc.adder) || 0, '', 'M1'),
                            comment: 'M1 CAN Receive Custom Message ' + m.n + ' Signal ' + sg.n + (sg.resource ? ' → ' + sg.resource : '') });
            });
            message(m.id, m.ext, 'M1_Rx_' + m.n + '_' + cbId(m.id, m.ext), 8, 'Vector__XXX', sigs, 'Read by the M1: CAN Receive Custom Message ' + m.n + ' (' + (m.bus || '') + ')');
        });
    }
    return lines.concat(comments).join('\n') + '\n';
}

if (typeof module !== 'undefined' && module.exports) module.exports = { dbExport: dbExport };
