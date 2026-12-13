/**
 * car-config/car-plan.js — Spare capacity for more wheel buttons into the M1, and the exact settings for each way to add them.
 * Needs can-bits.js, isolator-config.js (icDecide), car-check.js (ccOther, ccHex, ccAnalyze findings).
 *
 *   cpPlan({ zestek, isolator, m1, sides }, want) → { spare, options }
 *     zestek = zcParse(), isolator = icParse() or null, m1 = ccM1() (with messages and freeFirmware), sides = ccAnalyze().sides
 *     spare   = { messages: [{ n, id, format, free }], firmware: [n], outputs: n free Zestek output slots, streams: [{ id, size, free }] }
 *     options = [{ kind: 'direct' | 'copy', title, capacity, rows: [...], zestek: [steps], isolator: [steps], m1: [steps], cautions: [],
 *                  edit (copy only: the isolator changes as data, for isolator-edit.js) }]
 *
 * Each button needs its own 1-bit M1 receive signal and FIRMWARE channel (a switch input reads one resource), a Zestek output and a
 * free bit in a frame the wheel sends. Two ways in:
 *   direct  a free signal slot in an M1 message that already reads one of the wheel's frames: new outputs at free positions there
 *   copy    a free signal slot in an M1 message for another frame that crosses the CANisolator (e.g. the ABS's 0x2B2): the isolator
 *           copies a whole spare byte of the wheel's frame into a byte of that frame nothing reads
 * Positions are Zestek's (MSB-first from byte 0: 0 = B0 bit 7); "Big Endian" M1 start bits count the same way.
 */

var CP_FLAGS_BUTTONS = 0x02 | 0x04;   // zero if missing ("released") + catch taps

function cpUsedPositions(z, streamId, ext) {
    var used = {};
    z.outputs.forEach(function (o) {
        if (o.id !== streamId || o.ext !== !!ext) return;
        o.bits.forEach(function (b) { used[b.byte * 8 + (7 - b.bit)] = true; });
    });
    return used;
}

/** The M1 start bit for byte/bit (DBC numbering) in a message's format. */
function cpStart(format, byte, bit) { return /little/i.test(format || '') ? byte * 8 + bit : byte * 8 + (7 - bit); }

function cpBitText(byte, bit) { return 'B' + byte + ' bit ' + bit; }

function cpPlan(opts, want) {
    var z = opts.zestek, iso = opts.isolator || null, m1 = opts.m1, sides = opts.sides || { m1: 'A', zestek: 'A' };
    want = Math.max(1, Math.min(64, want | 0 || 1));
    var out = { spare: null, options: [] };
    if (!z || !m1 || !m1.messages) return out;

    var onBus = function (m) { return !iso || m.bus === 'CAN Bus 2'; };
    var sendStreams = z.streams.filter(function (s) { return s.dir === 'send'; });
    var firmware = (m1.freeFirmware || []).slice();
    var outputs = (z.freeOutputs || []).slice();
    out.spare = {
        messages: m1.messages.map(function (m) {
            return { n: m.n, id: m.id, ext: m.ext, format: m.format, bus: m.bus, free: m.signals.filter(function (s) { return !s.used; }).map(function (s) { return s.n; }) };
        }),
        firmware: firmware, outputs: outputs.length,
        streams: sendStreams.map(function (s) {
            var used = cpUsedPositions(z, s.id, s.ext), n = 0;
            for (var p = 0; p < s.size * 8; p++) if (!used[p]) n++;
            return { id: s.id, ext: s.ext, size: s.size, freeInside: n, canGrow: Math.max(0, 8 - s.size) * 8 };
        })
    };
    var wheelIds = {};
    sendStreams.forEach(function (s) { wheelIds[(s.ext ? 'x' : 's') + s.id] = s; });

    // ---- direct: an M1 message that reads a wheel frame and has free signal slots ---------------------------------------------
    m1.messages.forEach(function (m) {
        var s = wheelIds[(m.ext ? 'x' : 's') + m.id];
        if (!s || !onBus(m)) return;
        var slots = m.signals.filter(function (x) { return !x.used; });
        var used = cpUsedPositions(z, s.id, s.ext), free = [];
        for (var p = 0; p < 64; p++) if (!used[p]) free.push(p);
        var cap = Math.min(slots.length, free.length, firmware.length, outputs.length);
        var opt = { kind: 'direct', title: 'Message ' + m.n + ' (' + ccHex(m.id, m.ext) + ') reads the wheel’s frame directly', capacity: cap,
                    rows: [], zestek: [], isolator: [], m1: [], cautions: [] };
        if (!cap) {
            opt.full = slots.length ? 'no free ' + (free.length ? 'FIRMWARE channel or Zestek output' : 'position in the frame') : 'all ' + m.signals.length + ' signals are in use';
            out.options.push(opt);
            return;
        }
        var n = Math.min(want, cap), maxPos = -1;
        for (var i = 0; i < n; i++) {
            var pos = free[i], b = cbMsbSeq(pos, 1)[0];
            maxPos = Math.max(maxPos, pos);
            opt.rows.push({ output: outputs[i] + 1, position: pos, wheel: ccHex(s.id, s.ext) + ' ' + cpBitText(b.byte, b.bit), frame: ccHex(m.id, m.ext) + ' ' + cpBitText(b.byte, b.bit),
                            signal: 'Message ' + m.n + ' · Signal ' + slots[i].n, start: cpStart(m.format, b.byte, b.bit), firmware: firmware[i] });
        }
        var size = Math.ceil((maxPos + 1) / 8);
        if (size > s.size) opt.zestek.push('Stream ' + (s.index + 1) + ' (' + ccHex(s.id, s.ext) + '): raise the size from ' + s.size + ' to ' + size + ' bytes.');
        opt.zestek.push('Add outputs ' + opt.rows.map(function (r) { return r.output; }).join(', ') + ' on stream ' + (s.index + 1) + ' at positions ' +
            opt.rows.map(function (r) { return r.position; }).join(', ') + ' (width 1), then bind each to a button.');
        opt.m1.push('CAN Receive Custom Message ' + m.n + ': the signals below, length 1, multiplier 1, divisor 1, adder 0, Unsigned Integer.');
        if (size > s.size && m1.messages.some(function (x) { return x.id === m.id; })) {
            opt.cautions.push('The frame gets longer: every device that reads ' + ccHex(s.id, s.ext) + ' must accept ' + size + ' bytes (the M1 does).');
        }
        out.options.push(opt);
    });

    // ---- copy: through the isolator, into a spare byte of a frame an M1 message reads ---------------------------------------
    if (iso && sides.zestek !== sides.m1) {
        // The wheel frame to copy from: one the M1 already reads, else the first send stream.
        var src = sendStreams.filter(function (s) { return m1.messages.some(function (m) { return m.id === s.id; }); })[0] || sendStreams[0];
        m1.messages.forEach(function (m) {
            if (wheelIds[(m.ext ? 'x' : 's') + m.id] || !onBus(m) || !src) return;
            var slots = m.signals.filter(function (x) { return !x.used; });
            var opt = { kind: 'copy', title: 'Message ' + m.n + ' (' + ccHex(m.id, m.ext) + '): the CANisolator copies a wheel byte into it', capacity: 0,
                        rows: [], zestek: [], isolator: [], m1: [], cautions: [] };
            if (!slots.length) { opt.full = 'all ' + m.signals.length + ' signals are in use'; out.options.push(opt); return; }

            // Bytes of the destination frame: read by an M1 message, written by a step from another source = taken.
            var d = icDecide(iso, m.id, m.ext, ccOther(sides.m1));
            var route = d.route, xf = route && route.transform, taken = {}, reuse = {}, remove = [];
            m1.messages.forEach(function (x) {
                if (x.id !== m.id || x.ext !== m.ext) return;
                x.signals.forEach(function (sg) {
                    if (!sg.used) return;
                    var bits = /little/i.test(x.format || '') ? cbIntel(sg.start, sg.length) : cbMsbSeq(sg.start, sg.length);
                    bits.forEach(function (b) { taken[b.byte] = 'read by the M1'; });
                });
            });
            if (xf) xf.ops.forEach(function (op, k) {
                if (!op.dst) return;
                var fromWheel = op.kind === 4 && op.src && !op.src.fromThisFrame && op.src.id === src.id && op.src.ext === !!src.ext;
                op.dst.bits.forEach(function (b) { if (fromWheel) reuse[b.byte] = k + 1; else if (!taken[b.byte]) taken[b.byte] = 'written by step ' + (k + 1); });
                if (fromWheel) remove.push(k + 1);
            });
            var dstByte = -1;
            for (var y = 0; y < 8; y++) if (!taken[y]) { dstByte = y; break; }
            // A whole free byte of the wheel's frame (growing it when needed).
            var used = cpUsedPositions(z, src.id, src.ext), srcByte = -1;
            for (var sb = 0; sb < 8 && srcByte < 0; sb++) {
                var clear = true;
                for (var q = 0; q < 8; q++) if (used[sb * 8 + q]) clear = false;
                if (clear) srcByte = sb;
            }
            var cap = dstByte < 0 || srcByte < 0 ? 0 : Math.min(slots.length, 8, firmware.length, outputs.length);
            opt.capacity = cap;
            if (!cap) {
                opt.full = dstByte < 0 ? 'no byte of ' + ccHex(m.id, m.ext) + ' is free' : srcByte < 0 ? 'no whole byte of ' + ccHex(src.id, src.ext) + ' is free' : 'no free FIRMWARE channel or Zestek output';
                out.options.push(opt);
                return;
            }
            var n = Math.min(want, cap);
            for (var i = 0; i < n; i++) {
                var bit = 7 - i;
                opt.rows.push({ output: outputs[i] + 1, position: srcByte * 8 + i, wheel: ccHex(src.id, src.ext) + ' ' + cpBitText(srcByte, bit),
                                frame: ccHex(m.id, m.ext) + ' ' + cpBitText(dstByte, bit), signal: 'Message ' + m.n + ' · Signal ' + slots[i].n,
                                start: cpStart(m.format, dstByte, bit), firmware: firmware[i] });
            }
            if (srcByte + 1 > src.size) opt.zestek.push('Stream ' + (src.index + 1) + ' (' + ccHex(src.id, src.ext) + '): raise the size from ' + src.size + ' to ' + (srcByte + 1) + ' bytes.');
            opt.zestek.push('Add outputs ' + opt.rows.map(function (r) { return r.output; }).join(', ') + ' on stream ' + (src.index + 1) + ' at positions ' +
                opt.rows.map(function (r) { return r.position; }).join(', ') + ' (width 1), then bind each to a button.');

            var stepText = 'Copy: source “a Bus ' + sides.zestek + ' frame” ' + ccHex(src.id, src.ext) + ', Intel, start ' + (srcByte * 8) + ', length 8 → ' +
                'destination Intel, start ' + (dstByte * 8) + ', length 8; stale 250 ms; options “zero if missing” and “catch taps”.';
            if (!route || !d.pass) {
                opt.isolator.push((route ? 'Route ' + route.row + ' drops ' : 'No route passes ') + ccHex(m.id, m.ext) + ' ' + ccOther(sides.m1) + ' → ' + sides.m1 +
                    ': add a Pass route for it, ' + ccOther(sides.m1) + ' → ' + sides.m1 + ', with a new transform.');
            } else if (!xf) {
                opt.isolator.push('Route ' + route.row + (route.note ? ' “' + route.note + '”' : '') + ': give it a new transform.');
            }
            var steps = [];
            var lenOk = xf && xf.ops.some(function (op) { return op.kind === 2 && op.value >= dstByte + 1; });
            if (!lenOk) steps.push('Set length: ' + Math.max(8, dstByte + 1) + ' (the sender may send fewer bytes).');
            steps.push(stepText);
            if (remove.length) opt.isolator.push('Transform “' + xf.name + '”: delete step' + (remove.length > 1 ? 's ' : ' ') + remove.join(', ') + ' (copies from ' + ccHex(src.id, src.ext) + ' replaced by this one).');
            opt.isolator.push((xf ? 'Transform “' + xf.name + '”: add ' : 'In the new transform: ') + steps.join(' Then ') );
            // The same changes for isolator-edit.js (ieApplyPlan), which writes them into a copy of the settings file.
            opt.edit = { id: m.id, ext: !!m.ext, fromSide: ccOther(sides.m1), routeRow: route ? route.row : null, routePasses: !!(route && d.pass),
                         transformIndex: xf ? xf.index : null, remove: remove.slice(), setLen: lenOk ? null : Math.max(8, dstByte + 1),
                         srcBus: sides.zestek, srcId: src.id, srcExt: !!src.ext, srcByte: srcByte, dstByte: dstByte, staleMs: 250, flags: CP_FLAGS_BUTTONS };
            opt.m1.push('CAN Receive Custom Message ' + m.n + ': the signals below, length 1, multiplier 1, divisor 1, adder 0, Unsigned Integer.');
            var sender = route && route.note ? 'the sender of ' + ccHex(m.id, m.ext) + ' (“' + route.note + '”)' : 'its sender';
            opt.cautions.push('Check that ' + sender + ' does not use ' + ccHex(m.id, m.ext) + ' B' + dstByte + ': watch it in the CANisolator’s ID sniffer before relying on it.');
            opt.cautions.push('These buttons reach the M1 only while ' + sender + ' is sending.');
            out.options.push(opt);
        });
    }
    out.options.sort(function (a, b) { return b.capacity - a.capacity || (a.kind === 'direct' ? -1 : 1); });
    return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { cpPlan: cpPlan };
