/**
 * car-config/live-check.js — What the buses carry (the CANisolator's ID sniffer, through live-link.js or a stored capture) against
 * what the settings files expect. Needs can-bits.js, isolator-config.js, car-check.js.
 *
 *   lcCheck({ result, zestek, isolator, m1, dash }, capture) → { rows, others, findings, seconds }
 *     result  = ccAnalyze(): frames with senders / receivers and the bus sides
 *     capture = { buses: [[{ id, ext, hz, len, data, age }], [...]] }   index 0 = bus A, 1 = bus B (the sniffer's table)
 *     rows    = [{ id, ext, bus, expected, seen: { bus, hz, len, data } | null, level, notes: [] }]  one per frame a config names
 *     others  = [{ id, ext, bus, hz, len, verdict }]   frames on the buses no config names, and what the isolator does with them
 *
 * The sniffer lists frames the isolator RECEIVES on each bus, so a frame is expected on its sender's side; frames the isolator builds
 * or forwards are not in it. Frames with no known sender (ABS, body modules) are expected on the side opposite their readers.
 */

var LC_STALE_MS = 3000;     // the sniffer greys out IDs not seen for 3 s

function lcLastByte(bits) {
    var m = -1;
    (bits || []).forEach(function (b) { if (b.byte > m) m = b.byte; });
    return m;
}

function lcCheck(opts, capture) {
    var res = opts.result, z = opts.zestek || null, iso = opts.isolator || null, m1 = opts.m1 || null, dash = opts.dash || null;
    var out = { rows: [], others: [], findings: [] };
    if (!res || !capture || !capture.buses) return out;
    var live = [{}, {}];
    capture.buses.forEach(function (list, b) {
        (list || []).forEach(function (e) { live[b][ccFrameKey(e.id, !!e.ext)] = e; });
    });
    function seenOn(bus, id, ext) {
        var e = live[bus === 'A' ? 0 : 1][ccFrameKey(id, ext)];
        if (!e) return null;
        return { bus: bus, hz: e.hz, len: e.len, data: e.data, gone: e.age !== null && e.age !== undefined && e.age > LC_STALE_MS };
    }
    function add(level, title, text, ids) { out.findings.push({ level: level, title: title, text: text || '', ids: ids || [] }); }

    // Bytes each frame must have: the highest byte any reader or copy step takes from it.
    var need = {};
    function needs(id, ext, bits, who) {
        var k = ccFrameKey(id, ext), last = lcLastByte(bits);
        if (last < 0) return;
        if (!need[k] || need[k].last < last) need[k] = { last: last, who: who };
    }
    if (m1) m1.signals.forEach(function (s) { if (!iso || s.bus === 'CAN Bus 2') needs(s.id, s.ext, s.bits, 'the M1 (' + s.title + ')'); });
    if (dash) dash.signals.forEach(function (s) { if (!s.optional) needs(s.id, false, s.bits, 'the dash (' + s.name + ')'); });
    if (z) z.inputs.forEach(function (f) { needs(f.id, f.ext, f.bits, 'the wheel (' + f.name + ')'); });
    if (iso) iso.routes.forEach(function (r) {
        if (!r.transform || r.action !== 'pass') return;
        r.transform.ops.forEach(function (op, k) {
            if (op.kind === 4 && op.src && !op.src.fromThisFrame) needs(op.src.id, op.src.ext, op.src.bits, 'transform “' + r.transform.name + '” step ' + (k + 1));
        });
    });
    var named = {};

    res.frames.forEach(function (f) {
        if (f.routeOnly) return;
        var snd = f.senders.filter(function (x) { return x.dev !== 'isolator'; });
        if (!snd.length && f.senders.length) return;          // built by the isolator: it sends it, so the sniffer doesn't list it
        var bus = snd.length ? snd[0].side : f.receivers.length ? (iso ? ccOther(f.receivers[0].side) : f.receivers[0].side) : null;
        if (!bus) return;
        named[ccFrameKey(f.id, f.ext)] = true;
        var who = snd.length ? snd.map(function (x) { return x.what; }).join(', ') : f.route && f.route.row && f.route.row.note ? '“' + f.route.row.note + '”' : 'a device with no config here';
        var row = { id: f.id, ext: f.ext, bus: bus, expected: who, seen: seenOn(bus, f.id, f.ext), level: 'ok', notes: [], readers: f.receivers };
        var assumed = snd.length && snd.every(function (x) { return x.assumed; });
        var readBy = f.receivers.length ? f.receivers.map(function (x) { return x.what; }).filter(function (t, i, a) { return a.indexOf(t) === i; }) : [];
        if (!row.seen || row.seen.gone) {
            var other = iso ? seenOn(ccOther(bus), f.id, f.ext) : null;
            if (other && !other.gone) {
                row.level = 'bad';
                row.notes.push('seen on bus ' + other.bus + ', not ' + bus);
                add('bad', ccHex(f.id, f.ext) + ' is on bus ' + other.bus + ', not bus ' + bus,
                    who + ' should send it on bus ' + bus + ' (Car Config’s bus sides), but the isolator receives it on bus ' + other.bus +
                    '. Either the device is wired to the other side, or the sides are set wrong (Car Config → which side).', [f.id]);
                row.seen = other;
            } else if (assumed) {
                row.level = 'info';
                row.notes.push('not on the bus (the M1 sends it only when its package does)');
            } else {
                row.level = readBy.length ? 'bad' : 'warn';
                row.notes.push(row.seen ? 'stopped (not seen for more than 3 s)' : 'not seen');
                if (readBy.length) add('bad', ccHex(f.id, f.ext) + ' is not on bus ' + bus,
                    'Expected from ' + who + '; read by ' + readBy.join(', ') + '. Check that the sender is powered and wired to bus ' + bus +
                    ', and that its CAN speed matches.', [f.id]);
            }
        }
        var s = row.seen;
        if (s && !s.gone) {
            var n = need[ccFrameKey(f.id, f.ext)];
            if (n && s.len < n.last + 1) {
                row.level = 'bad';
                row.notes.push(s.len + ' bytes; ' + n.who + ' reads byte ' + n.last);
                add('bad', ccHex(f.id, f.ext) + ' is ' + s.len + ' byte' + (s.len === 1 ? '' : 's') + ' long on the bus',
                    n.who.charAt(0).toUpperCase() + n.who.slice(1) + ' reads byte ' + n.last + ', which the frame does not have.', [f.id]);
            }
            var zs = z && snd.some(function (x) { return x.dev === 'zestek'; }) ? z.streams.filter(function (st) { return st.dir === 'send' && st.id === f.id && st.ext === !!f.ext; })[0] : null;
            if (zs && zs.size !== s.len) {
                if (row.level === 'ok') row.level = 'warn';
                row.notes.push('the wheel’s file says ' + zs.size + ' bytes');
                add('warn', ccHex(f.id, f.ext) + ': the wheel sends ' + s.len + ' bytes, its file says ' + zs.size,
                    'The wheel may run other settings than the .zscp Car Config checks. Load the wheel’s current settings, or send this file to it.', [f.id]);
            }
            if (zs && z.sendRate && s.hz && Math.abs(s.hz - z.sendRate) > z.sendRate * 0.3) {
                if (row.level === 'ok') row.level = 'warn';
                row.notes.push('the wheel’s file says ' + z.sendRate + ' Hz');
                add('warn', ccHex(f.id, f.ext) + ' arrives at ' + s.hz.toFixed(1) + ' Hz, the wheel’s file says ' + z.sendRate + ' Hz',
                    'Frames may be lost on the way (bus load, errors) or the wheel runs other settings.', [f.id]);
            }
        }
        out.rows.push(row);
    });

    // Everything else on the buses, and what the isolator does with it.
    ['A', 'B'].forEach(function (bus, b) {
        Object.keys(live[b]).forEach(function (k) {
            var e = live[b][k];
            if (named[k]) return;
            var verdict = '';
            if (iso) {
                var d = icDecide(iso, e.id, !!e.ext, bus);
                verdict = d.generated ? 'dropped (the isolator builds its own)' :
                    (d.pass ? 'passes to bus ' + ccOther(bus) : 'dropped') + (d.route ? ' (route ' + d.route.row + (d.route.note ? ' “' + d.route.note + '”' : '') + ')' : ' (default)');
            }
            out.others.push({ id: e.id, ext: !!e.ext, bus: bus, hz: e.hz, len: e.len, data: e.data, verdict: verdict,
                              gone: e.age !== null && e.age !== undefined && e.age > LC_STALE_MS });
        });
    });
    out.others.sort(function (a, b) { return a.bus < b.bus ? -1 : a.bus > b.bus ? 1 : a.id - b.id; });
    if (iso && m1) {
        var m1Side = res.sides.m1, toM1 = out.others.filter(function (o) { return o.bus !== m1Side && /^passes/.test(o.verdict) && !o.gone; });
        if (toM1.length) add('info', toM1.length + ' frame' + (toM1.length === 1 ? '' : 's') + ' no config reads pass to the M1',
            toM1.slice(0, 12).map(function (o) { return ccHex(o.id, o.ext) + ' (' + o.verdict.replace(/^passes to bus . /, '') + ')'; }).join(', ') +
            (toM1.length > 12 ? '…' : '') + '. Drop them if the M1 doesn’t need them.', []);
    }
    var order = { bad: 0, warn: 1, info: 2, ok: 3 };
    out.findings.sort(function (a, b) { return order[a.level] - order[b.level]; });
    return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { lcCheck: lcCheck };
