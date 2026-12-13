/**
 * car-config/button-test.js — Press each wheel button and see it arrive: on the wheel's frame, and in the frame the M1 reads after
 * the CANisolator (routes and transform copies), using the config tool's frame monitor through live-link.js.
 * Needs can-bits.js, car-check.js, live-link.js (llBytes).
 *
 *   btPlan(result)  → { watches, filters, controls }
 *     watches  = [{ key, where (1 A RX, 2 B RX, 4 A TX, 8 B TX), id, ext, bits, side: 'wheel' | 'm1', label }]
 *     filters  = the frame monitor filters for them (one per where/ID)
 *     controls = [{ row (ccAnalyze wheel row), label, wheel: watch, m1: [watch], firmware: ['FIRMWARE10'…] }]
 *   btNew(plan) → test state;  btFeed(test, frames) adds monitor frames [[t, where, id, ext, data]];  btReport(test) → rows
 *
 * The isolator receives the wheel's frame on the wheel's bus (RX) and sends what reaches the M1 on the M1's bus (TX); with both on one
 * bus the M1 reads the wheel's frame itself. A press = the bits going from 0 to anything else.
 */

function btWhere(side, tx) { return side === 'A' ? (tx ? 4 : 1) : (tx ? 8 : 2); }
var BT_WHERE = { 1: 'bus A (received)', 2: 'bus B (received)', 4: 'bus A (sent by the isolator)', 8: 'bus B (sent by the isolator)' };

function btPlan(result) {
    var watches = [], controls = [], filters = [], byKey = {};
    if (!result || !result.wheel) return { watches: watches, filters: filters, controls: controls };
    var sides = result.sides, split = sides.zestek !== sides.m1;
    function watch(side, tx, id, ext, bits, kind, label) {
        var key = btWhere(side, tx) + ':' + ccFrameKey(id, ext) + ':' + bits.map(cbKey).join(',');
        if (byKey[key]) return byKey[key];
        var w = { key: key, where: btWhere(side, tx), id: id, ext: !!ext, bits: bits, side: kind, label: label };
        byKey[key] = w;
        watches.push(w);
        if (!filters.some(function (f) { return f.where === w.where && f.first === id && f.ext === (ext ? 1 : 0); })) {
            filters.push({ where: w.where, ext: ext ? 1 : 0, first: id, last: id });
        }
        return w;
    }
    result.wheel.forEach(function (row) {
        if (!row.output) return;
        var o = row.output;
        var c = { row: row, label: row.control.label + (row.slot ? ' ' + row.slot.toLowerCase() : ''), output: o.name,
                  wheel: watch(sides.zestek, false, o.id, o.ext, o.bits, 'wheel', ccHex(o.id, o.ext) + ' ' + cbRange(o.bits)), m1: [], firmware: [] };
        row.consumers.forEach(function (cn) {
            if (!cn.reader || cn.reader.dev !== 'm1' || !cn.path.ok) return;
            var r = cn.reader, bits = cn.bits || r.bits;
            if (cn.viaCopy) c.m1.push(watch(sides.m1, true, cn.viaCopy.dstFirst, cn.viaCopy.dstExt, bits, 'm1', ccHex(cn.viaCopy.dstFirst, cn.viaCopy.dstExt) + ' ' + cbRange(bits)));
            else if (split) c.m1.push(watch(sides.m1, true, r.id, r.ext, bits, 'm1', ccHex(r.id, r.ext) + ' ' + cbRange(bits)));
            else c.m1.push(c.wheel);
            if (r.name && c.firmware.indexOf(r.name) < 0) c.firmware.push(r.name);
        });
        controls.push(c);
    });
    return { watches: watches, filters: filters, controls: controls };
}

function btNew(plan) {
    var t = { plan: plan, frames: 0, lost: 0, t0: null, last: 0, state: {}, other: {}, prev: {} };
    plan.watches.forEach(function (w) { t.state[w.key] = { value: null, presses: 0, at: [], held: false }; });
    return t;
}

function btValue(bytes, bits) {
    var v = 0;
    for (var i = 0; i < bits.length; i++) v = v * 2 + ((bytes[bits[i].byte] >> bits[i].bit) & 1);
    return v;
}

/** Bits of the wheel's frames that change but belong to no output on a control (found while pressing buttons). */
function btNoteOther(test, f, bytes) {
    var k = f[1] + ':' + ccFrameKey(f[2], !!f[3]), prev = test.prev[k];
    test.prev[k] = bytes;
    if (!prev) return;
    for (var y = 0; y < Math.max(prev.length, bytes.length); y++) {
        var x = (prev[y] || 0) ^ (bytes[y] || 0);
        for (var b = 0; b < 8; b++) {
            if (!(x >> b & 1)) continue;
            var key = k + ':' + (y * 8 + b);
            test.other[key] = (test.other[key] || 0) + 1;
        }
    }
}

function btFeed(test, frames, lost) {
    test.lost += lost || 0;
    (frames || []).forEach(function (f) {
        var t = f[0], where = f[1], id = f[2], ext = !!f[3], bytes = llBytes(f[4]);
        if (test.t0 === null) test.t0 = t;
        test.last = t;
        test.frames++;
        var wheelFrame = false;
        test.plan.watches.forEach(function (w) {
            if (w.where !== where || w.id !== id || w.ext !== ext) return;
            if (w.side === 'wheel') wheelFrame = true;
            var s = test.state[w.key], v = btValue(bytes, w.bits);
            if (s.value !== null && s.value === 0 && v !== 0) { s.presses++; s.at.push(t); }
            s.held = v !== 0;
            s.value = v;
        });
        if (wheelFrame) btNoteOther(test, f, bytes);
    });
}

/**
 * One row per control: { label, output, firmware, wheel: { presses, held }, m1: [{ label, presses, held }], level, note }
 * level: 'untested' (not pressed), 'ok', 'bad' (pressed on the wheel, never arrived), 'warn' (arrived fewer times), 'none' (no M1 path).
 */
function btReport(test) {
    var rows = test.plan.controls.map(function (c) {
        var w = test.state[c.wheel.key];
        var m = c.m1.map(function (x) { var s = test.state[x.key]; return { label: x.label, where: BT_WHERE[x.where], presses: s.presses, held: s.held, seen: s.value !== null }; });
        var row = { label: c.label, output: c.output, firmware: c.firmware, wheel: { presses: w.presses, held: w.held, seen: w.value !== null, label: c.wheel.label },
                    m1: m, level: 'untested', note: '' };
        if (w.value === null) { row.level = 'untested'; row.note = 'no ' + c.wheel.label.split(' ')[0] + ' frames yet'; }
        else if (!w.presses) row.note = w.held ? 'held down' : 'not pressed yet';
        else if (!m.length) { row.level = 'none'; row.note = 'pressed; nothing in the M1 reads it'; }
        else if (m.some(function (x) { return !x.seen; })) {
            row.level = 'bad';
            row.note = 'pressed, but the isolator sent no ' + m.filter(function (x) { return !x.seen; }).map(function (x) { return x.label.split(' ')[0]; }).join(', ') + ' to the M1';
        } else if (m.some(function (x) { return !x.presses; })) {
            row.level = 'bad';
            row.note = 'pressed ' + w.presses + '×, but ' + m.filter(function (x) { return !x.presses; }).map(function (x) { return x.label; }).join(', ') + ' never changed on the M1’s bus';
        } else if (m.some(function (x) { return x.presses < w.presses; })) {
            row.level = 'warn';
            row.note = 'pressed ' + w.presses + '×, arrived ' + Math.min.apply(null, m.map(function (x) { return x.presses; })) + '× (short taps lost on the way?)';
        } else { row.level = 'ok'; row.note = 'pressed ' + w.presses + '×, arrived every time'; }
        return row;
    });
    var mapped = {};
    test.plan.watches.forEach(function (w) {
        if (w.side !== 'wheel') return;
        w.bits.forEach(function (b) { mapped[w.where + ':' + ccFrameKey(w.id, w.ext) + ':' + cbKey(b)] = true; });
    });
    var other = Object.keys(test.other).filter(function (k) { return !mapped[k]; }).map(function (k) {
        var p = k.split(':'), key = +p[2], idk = p[1];
        return { id: parseInt(idk.slice(1), 10), ext: idk[0] === 'x', byte: Math.floor(key / 8), bit: key % 8, changes: test.other[k] };
    });
    return { rows: rows, other: other, frames: test.frames, lost: test.lost, seconds: test.t0 === null ? 0 : test.last - test.t0 };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { btPlan: btPlan, btNew: btNew, btFeed: btFeed, btReport: btReport };
