/**
 * car-config/live-check.js — What the buses carry (the CANisolator's ID sniffer, through live-link.js or a stored capture) against
 * what the settings files expect. Needs can-bits.js, isolator-config.js, car-check.js.
 *
 *   lcCheck({ result, zestek, isolator, m1, dash, pdm, bcm }, capture) → { rows, others, findings, seconds }
 *     result  = ccAnalyze(): frames with senders / receivers and the bus sides
 *     capture = { buses: [[{ id, ext, hz, len, data, age }], [...]] }   index 0 = bus A, 1 = bus B (the sniffer's table)
 *     rows    = [{ id, ext, bus, expected, seen: { bus, hz, len, data } | null, level, notes: [], decoded }]  one per frame a config names;
 *               decoded = the BCM's frames read out ("Slow · parked · fault OK"), needs dbc-read.js
 *     others  = [{ id, ext, bus, hz, len, verdict }]   frames on the buses no config names, and what the isolator does with them
 *
 * The sniffer lists frames the isolator RECEIVES on each bus, so a frame is expected on its sender's side; frames the isolator builds
 * or forwards are not in it. Frames with no known sender (ABS, body modules) are expected on the side opposite their readers.
 */

var LC_STALE_MS = 3000;     // the sniffer greys out IDs not seen for 3 s

/** "0102AB" (sniffer data) → [1, 2, 171] */
function lcBytes(hex) {
    var out = [], t = String(hex || '').replace(/[^0-9a-f]/gi, '');
    for (var i = 0; i + 1 < t.length; i += 2) out.push(parseInt(t.substr(i, 2), 16));
    return out;
}

/** The BCM's frames in words, and anything in them that needs a look. → { text, problems: [text] } */
function lcBcmDecode(bf, data) {
    var v = {}, problems = [];
    bf.signals.forEach(function (sg) { v[sg.name] = dbcValue(sg, data); });
    function label(name) {
        var sg = bf.signals.filter(function (x) { return x.name === name; })[0];
        var r = v[name];
        return sg && sg.values && sg.values[String(r)] !== undefined ? sg.values[String(r)] : r;
    }
    var parts = [];
    if ('Wiper_Mode' in v) {
        parts.push('mode ' + label('Wiper_Mode') + (v.Wiper_Mode === 1 && v.Int_Delay !== null ? ' (step ' + v.Int_Step + ', ' + v.Int_Delay.toFixed(1) + ' s)' : ''));
        ['Stalk_Flick', 'Stalk_Wash'].forEach(function (n) { if (v[n]) parts.push(n.replace('Stalk_', '').toLowerCase() + ' held'); });
        parts.push(v.Motor_Parked ? 'parked' : 'not parked');
        if (v.Supply_Voltage !== null) parts.push(v.Supply_Voltage.toFixed(1) + ' V');
        if (v.Fault_Code) problems.push('fault ' + v.Fault_Code + ' ' + label('Fault_Code'));
        if (v.Stalk_Fault && !v.Fault_Code) problems.push('Stalk_Fault set');
        if (v.Firmware_Version !== null) parts.push('firmware ' + v.Firmware_Version);
    } else if ('Dim_Request' in v) {
        parts.push(v.Headlamp_Dip_On ? 'dipped beam on' : v.Sidelights_Only ? 'sidelights only' : v.Lights_Switch_On ? 'lights switch on' : 'lights off');
        parts.push('dim request ' + (v.Dim_Request ? 'on' : 'off'));
        if (v.Dipstat_V !== null) parts.push('DIPSTAT ≈ ' + v.Dipstat_V.toFixed(1) + ' V');
    } else {
        bf.signals.slice(0, 6).forEach(function (sg) { parts.push(sg.name + ' ' + v[sg.name]); });
    }
    return { text: parts.concat(problems).join(' · '), problems: problems };
}

function lcLastByte(bits) {
    var m = -1;
    (bits || []).forEach(function (b) { if (b.byte > m) m = b.byte; });
    return m;
}

function lcCheck(opts, capture) {
    var res = opts.result, z = opts.zestek || null, iso = opts.isolator || null, m1 = opts.m1 || null, dash = opts.dash || null;
    var pdm = opts.pdm || null, bcm = opts.bcm || null;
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
    if (pdm) pdm.receives.forEach(function (f) {
        if (f.bus === 0) f.signals.forEach(function (sg) { if (sg.users.length) needs(f.id, f.ext, sg.bits, 'the PDM (' + sg.name + ')'); });
    });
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
            var bf = bcm && snd.some(function (x) { return x.dev === 'bcm'; }) ? bcm.frames.filter(function (x) { return x.id === f.id && x.ext === !!f.ext; })[0] : null;
            if (bf && typeof dbcValue === 'function') {
                var dec = lcBcmDecode(bf, lcBytes(s.data));
                row.decoded = dec.text;
                if (dec.problems.length) {
                    if (row.level === 'ok') row.level = 'warn';
                    add('warn', 'BCM ' + ccHex(f.id, f.ext) + ' reports ' + dec.problems.join(', '),
                        'Read from the frame the sniffer saw last. The BCM’s USB console (`status`) shows which input it is.', [f.id]);
                }
                // Sent every periodMs and on every change, so it never arrives much slower than that.
                if (bf.periodMs && s.hz && s.hz < 1000 / bf.periodMs * 0.7) {
                    if (row.level === 'ok') row.level = 'warn';
                    row.notes.push('the BCM sends every ' + bf.periodMs + ' ms (' + (1000 / bf.periodMs) + ' Hz)');
                    add('warn', ccHex(f.id, f.ext) + ' arrives at ' + s.hz.toFixed(1) + ' Hz, the BCM sends ' + (1000 / bf.periodMs) + ' Hz',
                        'Frames are being lost (bus errors, no ACK) or the BCM runs other firmware.', [f.id]);
                }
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

if (typeof module !== 'undefined' && module.exports) module.exports = { lcCheck: lcCheck, lcBcmDecode: lcBcmDecode, lcBytes: lcBytes };
