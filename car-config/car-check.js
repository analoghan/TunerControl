/**
 * car-config/car-check.js — Joins the configurations of the devices in the car (Zestek wheel, CANisolator, M1 tune, dash LCD) into
 * one signal map and checks them against each other. Needs can-bits.js; the M1 part needs m1-config/links.js.
 *
 *   ccM1(items, index, names)  → M1 model { transmitStandard, busRates, signals: [{ firmware, title, signal, bus, id, ext, bits, readers }],
 *                                messages: [{ n, bus, id, ext, format, signals: [{ n, start, length, resource, used }] }], freeFirmware: [n] }
 *                                from a parsed tune's items and its m1lBuildIndex index (names: resource name lookup, optional)
 *   ccAnalyze({ zestek, isolator, m1, dash, pdm, bcm, sides }) → { sides, sidesInferred, wheel: [rows], frames: [rows], findings: [...], speeds }
 *     zestek = zcParse(), isolator = icParse(), dash = DASH_MAP, pdm = pdParse() (APEX PDM16, pdm-config.js), bcm = BCM_MAP (Aston CAN BCM,
 *     bcm-map.js); any may be null. sides = { m1, zestek, dash, pdm, bcm } bus 'A' or 'B' of the isolator (optional; inferred from the
 *     routes when missing). The PDM's CAN1 is the bus checked here; frames on its CAN2 are not on the isolator's buses.
 *   Findings: { level: 'bad' | 'warn' | 'info' | 'ok', title, text, ids: [CAN ids] }
 *
 * Bits are compared in DBC numbering (can-bits.js). The M1 numbers "Big Endian" receive bits MSB-first from bit 7 of byte 0 (its
 * 0x2B2 signals: start 0, 8 bits = byte 0), the same as the Zestek's positions; this is what makes FIRMWARE10 = Zestek output 1.
 */

// Frames the M1 sends with "CAN.Transmit.Standard" on a bus (M1 General 0x640–0x65A, 0x670), and the package's own frames seen
// on the car's bus. The tune file does not list the standard data set, so these are fixed here.
var CC_M1_STANDARD = [0x640, 0x641, 0x642, 0x643, 0x644, 0x645, 0x646, 0x647, 0x648, 0x649, 0x64A, 0x64B, 0x64C, 0x64D, 0x64E,
    0x64F, 0x650, 0x651, 0x652, 0x653, 0x654, 0x655, 0x656, 0x657, 0x658, 0x659, 0x65A, 0x670];
var CC_M1_PACKAGE = { 0x661: 'M1 Cruise 0x661 (package data)', 0x6A8: 'package data (not in the tune’s CAN settings)' };

function ccHex(id, ext) { return cbId(id, ext); }

/** A CAN bit rate in kbit/s from 500000, "500kbps", "1Mbps", "500 kbit/s", "1 Mbit/s"; null when unknown. */
function ccKbit(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return v >= 1000 ? v / 1000 : v;
    var m = /([\d.]+)\s*([km])?\s*(bit|bps|b)/i.exec(String(v));
    if (!m) return null;
    var n = parseFloat(m[1]);
    return /m/i.test(m[2] || '') ? n * 1000 : /k/i.test(m[2] || '') ? n : n / 1000;
}
function ccRateText(k) { return k === null ? 'unknown' : k >= 1000 ? (k / 1000) + ' Mbit/s' : k + ' kbit/s'; }
function ccFrameKey(id, ext) { return (ext ? 'x' : 's') + id; }
function ccOverlap(a, b) {
    var k = {};
    a.forEach(function (x) { k[cbKey(x)] = true; });
    return b.filter(function (x) { return k[cbKey(x)]; });
}
function ccOther(side) { return side === 'A' ? 'B' : 'A'; }

/** The M1's CAN receive signals (FIRMWARE channels) and what in the tune reads each. */
function ccM1(items, index, names) {
    function val(name) {
        for (var i = 0; i < items.length; i++) if (items[i].name === name) return items[i].label !== undefined && items[i].label !== null ? items[i].label : items[i].value;
        return null;
    }
    var signals = [];
    m1lFirmwareTable(index).forEach(function (row) {
        row.sources.forEach(function (s) {
            if (!s.can) return;
            var c = s.can, len = Number(c.length) || 0;
            var bits = /little/i.test(c.format || '') ? cbIntel(Number(c.startBit), len) : cbMsbSeq(Number(c.startBit), len);
            var readers = [];
            row.targets.forEach(function (t) {
                var owner = m1lOwnerGroup(t.ref.from), used = t.usedBy, via = null;
                // A sub-input (Driver.Counter Switch 2.Input 2) is used through its switch.
                var parent = owner.slice(0, owner.lastIndexOf('.'));
                if (!used.length && parent.indexOf('.') > 0 && index.groups[parent]) {
                    var e = m1lEntity(index, 'g:' + parent);
                    if (e && e.usedBy.length) { used = e.usedBy; via = parent; }
                }
                var by = used.map(function (u) { return m1lOwnerGroup(u.from); }).filter(function (g, i, a) { return a.indexOf(g) === i; });
                readers.push({ group: owner, item: t.ref.from, usedBy: by, via: via });
            });
            signals.push({ firmware: row.n, title: row.title, key: row.key, signal: c.signal, message: c.message, bus: c.bus,
                           id: Number(c.id), ext: c.frame === 'Extended', bits: bits, length: len, format: c.format,
                           scale: { multiplier: c.multiplier, divisor: c.divisor, adder: c.adder }, readers: readers,
                           name: names ? names(row.key) : null });
        });
    });
    // Every custom receive message with all its signal slots (used = length > 0), and the FIRMWARE channels nothing uses.
    var messages = [];
    for (var mi = 1; val('CAN.Receive.Custom.Message ' + mi + '.CAN Bus') !== null; mi++) {
        var mp = 'CAN.Receive.Custom.Message ' + mi + '.', slots = [];
        for (var si = 1; val(mp + 'Signal ' + si + '.Length') !== null; si++) {
            var len = Number(val(mp + 'Signal ' + si + '.Length')) || 0;
            slots.push({ n: si, start: Number(val(mp + 'Signal ' + si + '.Start Bit')) || 0, length: len, resource: val(mp + 'Signal ' + si + '.Resource'), used: len > 0 });
        }
        messages.push({ n: mi, bus: val(mp + 'CAN Bus'), id: Number(val(mp + 'CAN ID')) || 0, ext: val(mp + 'Frame') === 'Extended',
                        format: val(mp + 'Format'), signals: slots });
    }
    var freeFirmware = m1lFirmwareTable(index).filter(function (r) { return !r.sources.length && !r.targets.length; }).map(function (r) { return r.n; });
    var busRates = {};
    [1, 2, 3].forEach(function (n) { var v = val('CAN.Bus ' + n + '.Mode.Value'); if (v !== null) busRates['CAN Bus ' + n] = v; });
    return { transmitStandard: val('CAN.Transmit.Standard.CAN Bus'), busRates: busRates, signals: signals, messages: messages, freeFirmware: freeFirmware };
}

/** Which side of the isolator each device is on, from the routes of the frames it sends or reads. */
function ccInferSides(z, iso, m1, dash, pdm) {
    var votes = { m1: { A: 0, B: 0 }, zestek: { A: 0, B: 0 }, dash: { A: 0, B: 0 }, pdm: { A: 0, B: 0 } };
    function vote(dev, id, ext, sending) {
        iso.routes.forEach(function (r) {
            if (r.ext !== !!ext || id < r.first || id > r.last || r.action !== 'pass' || r.dir === 3) return;
            var from = r.dir === 1 ? 'A' : 'B';
            votes[dev][sending ? from : ccOther(from)]++;
        });
    }
    if (m1 && m1.transmitStandard && m1.transmitStandard !== 'Not in Use') CC_M1_STANDARD.forEach(function (id) { vote('m1', id, false, true); });
    if (z) z.streams.forEach(function (s) { vote('zestek', s.id, s.ext, s.dir === 'send'); });
    if (dash) {
        var seen = {};
        dash.signals.forEach(function (s) { if (!seen[s.id]) { seen[s.id] = true; vote('dash', s.id, false, false); } });
    }
    if (pdm) {
        pdm.receives.forEach(function (f) { if (f.bus === 0) vote('pdm', f.id, f.ext, false); });
        pdm.sends.forEach(function (f) { if (f.bus === 0) vote('pdm', f.id, f.ext, true); });
    }
    var out = {};
    Object.keys(votes).forEach(function (d) { out[d] = votes[d].A || votes[d].B ? (votes[d].A >= votes[d].B ? 'A' : 'B') : null; });
    if (!out.m1) out.m1 = out.zestek ? ccOther(out.zestek) : 'A';
    if (!out.zestek) out.zestek = ccOther(out.m1);
    if (!out.dash) out.dash = out.zestek;
    if (!out.pdm) out.pdm = out.zestek;
    // The BCM sends only its own frames, which no route names: it sits with the PDM it feeds.
    out.bcm = out.pdm;
    return out;
}

function ccAnalyze(opts) {
    var z = opts.zestek || null, iso = opts.isolator || null, m1 = opts.m1 || null, dash = opts.dash || null;
    var pdm = opts.pdm || null, bcm = opts.bcm || null;
    var findings = [], sides, inferred = false;
    if (iso) {
        var guess = ccInferSides(z, iso, m1, dash, pdm);
        sides = Object.assign({}, guess, opts.sides || {});
        inferred = !opts.sides;
    } else sides = { m1: 'A', zestek: 'A', dash: 'A', pdm: 'A', bcm: 'A' };
    function add(level, title, text, ids, fix) { findings.push({ level: level, title: title, text: text || '', ids: ids || [], fix: fix || null }); }
    var DEV = { m1: 'M1', zestek: 'Zestek wheel', dash: 'Dash LCD', pdm: 'PDM', bcm: 'BCM', isolator: 'CANisolator' };

    // ---- Who sends each frame, and on which side -------------------------------------------------------------------------
    var frames = {};
    function frame(id, ext) {
        var k = ccFrameKey(id, ext);
        return frames[k] || (frames[k] = { id: id, ext: !!ext, senders: [], receivers: [], length: null });
    }
    if (z) z.streams.forEach(function (s) {
        var f = frame(s.id, s.ext);
        if (s.dir === 'send') { f.senders.push({ dev: 'zestek', side: sides.zestek, what: 'Zestek stream ' + (s.index + 1) + ' (' + s.size + ' bytes)' }); f.length = s.size; }
        else f.receivers.push({ dev: 'zestek', side: sides.zestek, what: 'Zestek input stream ' + (s.index + 1) });
    });
    var m1Sends = m1 && m1.transmitStandard && m1.transmitStandard !== 'Not in Use';
    if (m1Sends) CC_M1_STANDARD.forEach(function (id) { frame(id, false).senders.push({ dev: 'm1', side: sides.m1, what: 'M1 standard data set' }); });
    if (m1) Object.keys(CC_M1_PACKAGE).forEach(function (id) {
        frame(+id, false).senders.push({ dev: 'm1', side: sides.m1, what: 'M1 ' + CC_M1_PACKAGE[id], assumed: true });
    });
    if (iso) iso.gens.forEach(function (g) {
        if (g.on) { var f = frame(g.id, g.ext); f.senders.push({ dev: 'isolator', side: g.bus, what: 'CANisolator generated frame “' + g.name + '”' }); f.length = g.len; }
    });
    if (bcm) bcm.frames.forEach(function (bf) {
        var f = frame(bf.id, bf.ext);
        f.senders.push({ dev: 'bcm', side: sides.bcm, what: 'BCM ' + bf.name + (bf.periodMs ? ' (every ' + bf.periodMs + ' ms)' : '') });
        f.length = bf.length;
    });
    if (pdm) pdm.sends.forEach(function (pf) {
        if (pf.bus !== 0) return;
        var f = frame(pf.id, pf.ext);
        f.senders.push({ dev: 'pdm', side: sides.pdm, what: 'PDM transmit “' + pf.name + '”' + (pf.rateHz ? ' (' + pf.rateHz + ' Hz)' : '') });
    });
    function sendersOf(id, ext) { var f = frames[ccFrameKey(id, ext)]; return f ? f.senders : []; }

    /** How a frame sent on `from` reaches `to`: { ok, how, route, transform } */
    function path(id, ext, from, to) {
        if (!iso || from === to) return { ok: true, how: iso ? 'same bus (' + from + ')' : 'same bus' };
        var d = icDecide(iso, id, ext, from);
        if (d.generated) return { ok: false, how: 'dropped: the isolator builds its own ' + ccHex(id, ext) + ' on that bus' };
        var how = (d.route ? 'route ' + d.route.row + (d.route.note ? ' “' + d.route.note + '”' : '') : 'no route (default ' + (d.pass ? 'pass' : 'drop') + ')');
        return { ok: d.pass, how: (d.pass ? '' : 'blocked: ') + how + ' ' + from + ' → ' + to, route: d.route, transform: d.pass && d.route ? d.route.transform : null };
    }

    // ---- What reads each bit ------------------------------------------------------------------------------------------------
    var readers = [];   // { dev, side, id, ext, bits, name, detail, ref }
    if (m1) m1.signals.forEach(function (s) {
        var onIsolatorBus = !iso || s.bus === 'CAN Bus 2';
        readers.push({ dev: 'm1', side: onIsolatorBus ? sides.m1 : null, id: s.id, ext: s.ext, bits: s.bits, name: s.title, ref: s,
                       detail: s.readers.length ? s.readers.map(function (r) { return r.group + (r.usedBy.length ? ' → ' + (r.via ? '(via ' + r.via + ') ' : '') + r.usedBy.join(', ') : ''); }).join('; ')
                                                : 'not used by anything in the tune' });
        frame(s.id, s.ext).receivers.push({ dev: 'm1', side: sides.m1, what: s.title + ' (' + s.signal.replace('CAN.Receive.Custom.', '') + ')' });
    });
    if (dash) dash.signals.forEach(function (s) {
        readers.push({ dev: 'dash', side: sides.dash, id: s.id, ext: false, bits: s.bits, name: s.name, detail: s.note || '' });
        frame(s.id, false).receivers.push({ dev: 'dash', side: sides.dash, what: s.name });
    });
    if (z) z.inputs.forEach(function (f) {
        readers.push({ dev: 'zestek', side: sides.zestek, id: f.id, ext: f.ext, bits: f.bits, name: f.name, detail: 'wheel input ' + (f.index + 1) });
    });
    if (pdm) pdm.receives.forEach(function (pf) {
        if (pf.bus !== 0) return;
        pf.signals.forEach(function (sg) {
            readers.push({ dev: 'pdm', side: sides.pdm, id: pf.id, ext: pf.ext, bits: sg.bits, name: sg.name,
                           detail: sg.users.length ? 'used by ' + sg.users.join(', ') : 'not used in the PDM project', used: sg.users.length > 0, ref: sg });
        });
        var used = pf.signals.filter(function (sg) { return sg.users.length; });
        frame(pf.id, pf.ext).receivers.push({ dev: 'pdm', side: sides.pdm, what: (used.length ? used.map(function (sg) { return sg.name; }).join(', ') : 'nothing used') +
            ' (' + used.length + ' of ' + pf.signals.length + ' signal' + (pf.signals.length === 1 ? '' : 's') + ' used)' });
    });

    /** Transform copy steps on the way from `from` to `to` that copy bits of frame (id, ext) into another frame. */
    function copiesOf(id, ext, bits) {
        var out = [];
        if (!iso) return out;
        iso.routes.forEach(function (r) {
            if (!r.transform || r.action !== 'pass') return;
            r.transform.ops.forEach(function (op) {
                if (op.kind !== 4 || !op.src || op.src.fromThisFrame || op.src.id !== id || op.src.ext !== !!ext) return;
                var hit = ccOverlap(op.src.bits, bits);
                if (!hit.length) return;
                // Bit i of the source lands on bit i of the destination field.
                var map = hit.map(function (b) {
                    var i = op.src.bits.findIndex(function (x) { return cbKey(x) === cbKey(b); });
                    return op.dst.bits[i];
                }).filter(Boolean);
                out.push({ route: r, op: op, srcBus: op.src.bus, dstFirst: r.first, dstExt: r.ext, dstBits: map,
                           toSide: r.dir === 1 ? 'B' : r.dir === 2 ? 'A' : null });
            });
        });
        return out;
    }

    /** Readers of bits of a frame sent by a device on `side`, directly or through isolator copies. */
    function consumersOf(id, ext, bits, side, selfDev) {
        var out = [];
        readers.forEach(function (rd) {
            if (rd.dev === selfDev || rd.id !== id || rd.ext !== !!ext || rd.side === null) return;
            var hit = ccOverlap(rd.bits, bits);
            if (!hit.length) return;
            out.push({ reader: rd, path: path(id, ext, side, rd.side), bits: hit });
        });
        copiesOf(id, ext, bits).forEach(function (cp) {
            if (cp.srcBus !== side) {
                out.push({ reader: null, viaCopy: cp, path: { ok: false, how: 'transform “' + cp.route.transform.name + '” step ' + (cp.route.transform.ops.indexOf(cp.op) + 1) +
                    ' reads ' + ccHex(id, ext) + ' from bus ' + cp.srcBus + ', but it is sent on bus ' + side } });
                return;
            }
            var reached = 0;
            readers.forEach(function (rd) {
                if (rd.id !== cp.dstFirst || rd.ext !== cp.dstExt || rd.side !== cp.toSide) return;
                var hit = ccOverlap(rd.bits, cp.dstBits);
                if (!hit.length) return;
                reached++;
                out.push({ reader: rd, path: { ok: true, how: 'copied by transform “' + cp.route.transform.name + '” into ' + ccHex(cp.dstFirst, cp.dstExt) +
                           ' ' + cbRange(cp.dstBits) + ' (route ' + cp.route.row + ')' }, bits: hit, viaCopy: cp });
            });
            if (!reached) out.push({ reader: null, viaCopy: cp, path: { ok: false, how: 'copied by transform “' + cp.route.transform.name + '” into ' +
                ccHex(cp.dstFirst, cp.dstExt) + ' ' + cbRange(cp.dstBits) + ', which nothing reads' } });
        });
        return out;
    }

    // ---- Wheel: every control and what it reaches --------------------------------------------------------------------------
    var wheel = [];
    if (z) {
        var bound = {};
        z.controls.forEach(function (ctl) {
            ctl.functions.forEach(function (fn) {
                var key = fn.key, row = { control: ctl, slot: fn.slot, key: key, output: null, consumers: [], level: 'ok', note: '' };
                if (key.kind === 'open-can' && key.output) {
                    var o = key.output;
                    bound[o.index] = (bound[o.index] || []).concat([ctl.label + (fn.slot ? ' ' + fn.slot.toLowerCase() : '')]);
                    row.output = o;
                    row.consumers = consumersOf(o.id, o.ext, o.bits, sides.zestek, 'zestek');
                    var real = row.consumers.filter(function (c) { return c.reader && c.path.ok; });
                    if (!real.length) {
                        row.level = 'warn';
                        if (row.consumers.length) row.note = row.consumers.map(function (c) { return c.path.how; }).join('; ');
                        else {
                            var same = readers.filter(function (rd) { return rd.id === o.id && rd.ext === o.ext && rd.dev !== 'zestek'; });
                            row.note = 'no device with a config here reads ' + ccHex(o.id, o.ext) + ' ' + cbRange(o.bits) +
                                (same.length ? ' (' + DEV[same[0].dev] + ' reads ' + same.map(function (x) { return cbRange(x.bits); }).filter(function (t, i, a) { return a.indexOf(t) === i; }).join(', ') + ')' : '');
                        }
                    } else if (real.every(function (c) { return c.reader.dev === 'm1' && !c.reader.ref.readers.length; })) {
                        row.level = 'info';
                        row.note = 'reaches the M1, but nothing in the tune uses ' + real.map(function (c) { return c.reader.name; }).join(', ');
                    } else if (real.every(function (c) { return c.reader.dev === 'm1' && c.reader.ref.readers.every(function (r) { return !r.usedBy.length; }); })) {
                        row.level = 'info';
                        row.note = 'reaches ' + real.map(function (c) { return c.reader.ref.readers.map(function (r) { return r.group; }).join(', '); }).join(', ') +
                            ', but no function in the tune uses ' + (real.length === 1 && real[0].reader.ref.readers.length === 1 ? 'it' : 'them');
                    }
                } else if (key.kind === 'open-can') { row.level = 'none'; row.note = 'not assigned'; }
                else if (key.kind === 'hub') { row.level = 'none'; row.note = 'controls the wheel itself'; }
                else { row.level = 'none'; row.note = key.typeName + ' mode'; }
                wheel.push(row);
            });
        });

        z.outputs.forEach(function (o) {
            if (o.integer || bound[o.index]) return;
            add('info', 'Zestek output “' + o.name + '” is on no button', 'It is defined on ' + ccHex(o.id, o.ext) + ' ' + cbRange(o.bits) + ' but no key sends it.', [o.id]);
        });
        Object.keys(bound).forEach(function (i) {
            if (bound[i].length > 1) {
                add('info', '“' + z.outputs.filter(function (o) { return o.index === +i && !o.integer; })[0].name + '” is on ' + bound[i].length + ' controls',
                    bound[i].join(', ') + '. Either one switches the same bit.');
            }
        });
        var oem = z.keys.filter(function (k) { return k.kind === 'other' && k.deviceType === 0 && k.functionIndex >= 1 && k.functionIndex <= 30; });
        if (oem.length) {
            add('info', oem.length + ' wheel key' + (oem.length === 1 ? ' is' : 's are') + ' in OEM Adapter mode',
                'Keys ' + oem.map(function (k) { return k.key + 1; }).join(', ') + ' (' + oem.map(function (k) { return ccControlName(z, k.key); }).join(', ') +
                ') are set to OEM Adapter, not Open CAN. Zestek’s protocol notes say a press in that mode broadcasts 0x121 (and its adapter frames) ' +
                'on the wheel’s bus. Set them to Open CAN “None” if they should do nothing.');
        }
        z.warnings.forEach(function (w) { add('warn', 'Zestek file', w); });

        // Frames the wheel reads (button LEDs, knob lights) must reach it.
        z.streams.filter(function (s) { return s.dir === 'receive'; }).forEach(function (s) {
            var snd = sendersOf(s.id, s.ext);
            if (!snd.length) { add('warn', 'Zestek reads ' + ccHex(s.id, s.ext) + ', which no known device sends', 'Input stream ' + (s.index + 1) + '.', [s.id]); return; }
            var p = path(s.id, s.ext, snd[0].side, sides.zestek);
            if (!p.ok) add('bad', 'Zestek input ' + ccHex(s.id, s.ext) + ' does not reach the wheel', snd[0].what + ' on bus ' + snd[0].side + '; ' + p.how + '.', [s.id]);
        });
    }

    // ---- M1 receive signals: who sends their bits ------------------------------------------------------------------------
    if (m1) {
        m1.signals.forEach(function (s) {
            if (iso && s.bus !== 'CAN Bus 2') return;
            var snd = sendersOf(s.id, s.ext).filter(function (x) { return x.dev !== 'm1'; });
            var routeNote = '';
            if (iso) {
                // Which route brings it to the M1 from the other side.
                var p = path(s.id, s.ext, ccOther(sides.m1), sides.m1);
                routeNote = p.how;
                if (!snd.length && !p.ok) {
                    add('bad', s.title + ' reads ' + ccHex(s.id, s.ext) + ', but the isolator blocks it', s.signal + ' · ' + p.how + '.', [s.id]);
                    return;
                }
                if (p.ok && p.transform) {
                    var written = [];
                    p.transform.ops.forEach(function (op) { if (op.dst) written = written.concat(op.dst.bits); });
                    var fromCopy = ccOverlap(s.bits, written);
                    if (fromCopy.length) return;   // reported with the transform
                }
            }
            var z0 = snd.filter(function (x) { return x.dev === 'zestek'; })[0];
            if (z0 && z) {
                var sent = [];
                z.outputs.forEach(function (o) { if (o.id === s.id && o.ext === s.ext) sent = sent.concat(o.bits); });
                var hit = ccOverlap(s.bits, sent);
                if (!hit.length) add('warn', s.title + ' reads bits the wheel does not send', ccHex(s.id) + ' ' + cbRange(s.bits) + ' (' + s.signal + ').', [s.id]);
            }
        });
    }

    // ---- Isolator transforms: copy steps -----------------------------------------------------------------------------------
    if (iso) {
        iso.routes.forEach(function (r) {
            if (!r.transform || r.action !== 'pass') return;
            r.transform.ops.forEach(function (op, k) {
                if (op.kind !== 4 || !op.src || op.src.fromThisFrame) return;
                var name = 'Transform “' + r.transform.name + '” step ' + (k + 1);
                var srcLen = null, snd = sendersOf(op.src.id, op.src.ext);
                snd.forEach(function (x) { var f = frames[ccFrameKey(op.src.id, op.src.ext)]; if (f && f.length) srcLen = f.length; });
                var effect = icMissingEffect(op), sender = snd.map(function (x) { return x.what.replace(/ \(\d+ bytes?\)$/, ''); }).join(', ');
                var onBus = snd.filter(function (x) { return x.side === op.src.bus; });
                if (snd.length && !onBus.length) {
                    // The isolator caches a copy source only from frames received on the bus the step names.
                    add('bad', name + ' reads ' + ccHex(op.src.id, op.src.ext) + ' from the wrong bus',
                        'It takes ' + ccHex(op.src.id, op.src.ext) + ' from bus ' + op.src.bus + ', but ' + sender + ' sends it on bus ' + snd[0].side +
                        '. The isolator never receives it on bus ' + op.src.bus + ', so the step always ' + effect + '. Set the step’s source to “a Bus ' +
                        snd[0].side + ' frame”.', [op.src.id, r.first], { kind: 'src-bus', transformIndex: r.transform.index, step: k, bus: snd[0].side,
                                                         text: 'Set step ' + (k + 1) + ' of “' + r.transform.name + '” to read bus ' + snd[0].side });
                }
                var beyond = srcLen === null ? [] : op.src.bits.filter(function (b) { return b.byte >= srcLen; });
                if (beyond.length) {
                    add('bad', name + ' copies bytes ' + ccHex(op.src.id, op.src.ext) + ' does not have',
                        'It copies ' + ccHex(op.src.id, op.src.ext) + ' ' + cbRange(op.src.bits) + ' into ' + ccHex(r.first, r.ext) + ' ' + cbRange(op.dst.bits) +
                        ', but the frame ' + sender + ' sends is only ' + srcLen + ' byte' + (srcLen === 1 ? '' : 's') +
                        ' long, so the step always ' + effect + '.', [op.src.id, r.first]);
                }
                var toSide = r.dir === 1 ? 'B' : r.dir === 2 ? 'A' : null;
                var read = readers.filter(function (rd) { return rd.id === r.first && rd.ext === r.ext && rd.side === toSide && ccOverlap(rd.bits, op.dst.bits).length; });
                if (!read.length) {
                    var others = readers.filter(function (rd) { return rd.id === r.first && rd.ext === r.ext && rd.side === toSide; });
                    add('warn', name + ': nothing reads the bits it writes',
                        ccHex(r.first, r.ext) + ' ' + cbRange(op.dst.bits) + ' on bus ' + toSide + ' is not read by ' +
                        (others.length ? 'the ' + DEV[others[0].dev] + ' (it reads ' + others.map(function (o) { return o.name + ' ' + cbRange(o.bits); }).join(', ') + ')' : 'any device with a config here') + '.',
                        [r.first]);
                }
            });
        });
        // The whitelist should face the M1: unrouted frames from the other side should be dropped.
        var toM1 = sides.m1 === 'A' ? 'BA' : 'AB', fromOther = ccOther(sides.m1);
        if (m1 && iso.defaults[toM1] === 'pass') {
            add('warn', 'Unrouted frames from bus ' + fromOther + ' all pass to the M1',
                'The M1 is on bus ' + sides.m1 + ', but the isolator\'s default for ' + fromOther + ' → ' + sides.m1 + ' is pass (and ' +
                sides.m1 + ' → ' + fromOther + ' is ' + iso.defaults[toM1 === 'BA' ? 'AB' : 'BA'] + '). Every chassis frame without a route reaches the M1\'s CAN bus, ' +
                'which is what the isolator is meant to stop (receive overruns on the M1). Either set ' + fromOther + ' → ' + sides.m1 +
                ' to Drop under Bus settings (after adding routes for everything the M1 reads), or swap the buses so the M1 is on bus B.');
        }
        if (iso.legacyButtons) add('info', 'Isolator settings still use the old Buttons map', 'Transforms → Convert to a transform in the CANisolator config tool replaces it.');
        iso.warnings.forEach(function (w) { add('warn', 'CANisolator settings', w); });
    }

    // ---- Dash: every frame it reads must reach it --------------------------------------------------------------------------
    if (dash) {
        var done = {};
        dash.signals.forEach(function (s) {
            if (done[s.id]) return;
            done[s.id] = true;
            var snd = sendersOf(s.id, false);
            if (!snd.length) { add('warn', 'The dash reads ' + ccHex(s.id) + ', which no known device sends', dash.signals.filter(function (x) { return x.id === s.id; }).map(function (x) { return x.name; }).join(', ') + '.', [s.id]); return; }
            var p = path(s.id, false, snd[0].side, sides.dash);
            var all = dash.signals.filter(function (x) { return x.id === s.id; }), optional = all.every(function (x) { return x.optional; });
            if (!p.ok) {
                if (optional) add('info', 'Dash: ' + ccHex(s.id) + ' does not reach it (it needs it ' + all[0].optional + ')', snd[0].what + ' on bus ' + snd[0].side + '; ' + p.how + '.', [s.id]);
                else add('bad', 'Dash: ' + ccHex(s.id) + ' does not reach it', snd[0].what + ' on bus ' + snd[0].side + '; ' + p.how + '.', [s.id]);
            }
        });
        if (z) {
            dash.signals.filter(function (s) { return s.id === 0x17C; }).forEach(function (s) {
                var hit = z.outputs.filter(function (o) { return o.id === 0x17C && ccOverlap(o.bits, s.bits).length; });
                if (!hit.length) add('warn', 'Dash “' + s.name + '” has no wheel button', '0x17C ' + cbRange(s.bits) + ' is not sent by the wheel.', [0x17C]);
            });
        }
    }

    // ---- PDM: what it reads must reach it, with the sender's bits and scaling ------------------------------------------------
    if (pdm) {
        pdm.receives.forEach(function (pf) {
            if (pf.bus !== 0) return;
            var label = 'PDM ' + ccHex(pf.id, pf.ext);
            var snd = sendersOf(pf.id, pf.ext).filter(function (x) { return x.dev !== 'pdm'; });
            if (!snd.length) {
                add('warn', 'The PDM reads ' + ccHex(pf.id, pf.ext) + ', which no known device sends', pf.signals.map(function (sg) { return sg.name; }).join(', ') + '.', [pf.id]);
                return;
            }
            var p = path(pf.id, pf.ext, snd[0].side, sides.pdm);
            var usedSigs = pf.signals.filter(function (sg) { return sg.users.length; });
            if (!p.ok) add(usedSigs.length ? 'bad' : 'warn', label + ' does not reach the PDM', snd[0].what + ' on bus ' + snd[0].side + '; ' + p.how + '.', [pf.id]);
            var bf = bcm && snd.some(function (x) { return x.dev === 'bcm'; }) ? bcm.frames.filter(function (x) { return x.id === pf.id && x.ext === pf.ext; })[0] : null;
            if (!bf) return;
            pf.signals.forEach(function (sg) {
                var key = sg.bits.map(cbKey).sort().join(',');
                var same = bf.signals.filter(function (b) { return b.bits.map(cbKey).sort().join(',') === key; })[0];
                var named = bf.signals.filter(function (b) { return b.name === sg.name; })[0];
                if (same && named && named !== same) {
                    add(sg.users.length ? 'bad' : 'warn', label + ' ' + sg.name + ' reads the BCM’s ' + same.name,
                        'The PDM’s “' + sg.name + '” is at ' + cbRange(sg.bits) + ' (start ' + sg.start + '), which is where the BCM sends ' + same.name +
                        '; the BCM sends ' + named.name + ' at ' + cbRange(named.bits) + ' (start ' + named.start + ').', [pf.id]);
                    return;
                }
                if (same) {
                    var off = Math.abs(same.factor - sg.factor) > 1e-6 * Math.max(1, Math.abs(same.factor)) || Math.abs(same.offset - sg.offset) > 1e-6;
                    if (same.length > 8 && same.intel !== pf.intel) {
                        add('bad', label + ' ' + sg.name + ': byte order differs from the BCM', 'The BCM sends ' + same.name + ' ' + (same.intel ? 'Intel (little endian)' : 'Motorola (big endian)') +
                            '; the PDM frame is set to ' + (pf.intel ? 'little' : 'big') + ' endian, so it reads the bytes swapped.', [pf.id]);
                    } else if (off) {
                        add('warn', label + ' ' + sg.name + ': scaling differs from the BCM', 'The BCM sends ' + same.name + ' × ' + same.factor + (same.offset ? ' + ' + same.offset : '') +
                            (same.unit ? ' ' + same.unit : '') + '; the PDM reads it × ' + sg.factor + (sg.offset ? ' + ' + sg.offset : '') + '.', [pf.id]);
                    }
                    return;
                }
                var over = bf.signals.filter(function (b) { return ccOverlap(b.bits, sg.bits).length; });
                add(sg.users.length ? 'bad' : 'warn', label + ' ' + sg.name + ' does not match the BCM’s signals',
                    'The PDM reads ' + cbRange(sg.bits) + ' (start ' + sg.start + ', ' + sg.length + ' bit' + (sg.length === 1 ? '' : 's') + ', ' + (pf.intel ? 'little' : 'big') + ' endian)' +
                    (over.length ? ', which covers part of ' + over.map(function (b) { return b.name + ' (' + cbRange(b.bits) + ')'; }).join(', ') : ', where the BCM sends nothing') + '.', [pf.id]);
            });
        });
        pdIssues(pdm).forEach(function (i) { add(i.level, i.title, i.text, []); });
    }

    // ---- BCM: who reads its frames ------------------------------------------------------------------------------------------
    if (bcm) {
        bcm.frames.forEach(function (bf) {
            var hex = ccHex(bf.id, bf.ext);
            var users = {}, any = false;
            readers.forEach(function (rd) {
                if (rd.id !== bf.id || rd.ext !== bf.ext || rd.side === null || !path(bf.id, bf.ext, sides.bcm, rd.side).ok) return;
                any = true;
                if (rd.dev === 'pdm' && !rd.used) return;
                bf.signals.forEach(function (b) { if (ccOverlap(b.bits, rd.bits).length) (users[b.name] = users[b.name] || []).push(DEV[rd.dev] || rd.dev); });
            });
            var unused = bf.signals.filter(function (b) { return !users[b.name]; }).map(function (b) { return b.name; });
            var dimNote = bf.id === 0x6F1 && z && !users.Dim_Request && !z.inputs.some(function (f) { return f.id === bf.id && f.ext === bf.ext; })
                ? ' The wheel file has no input on it either. If the wheel’s headlight dimming reads it, export the wheel’s settings again from Zestek Workstation ' +
                  'and import the file here, so Car Config can check it.' : '';
            if (!any) add('warn', 'Nothing reads BCM ' + hex + ' ' + bf.name, 'No device with a config here reads it' + (z ? '.' : ' (no wheel file loaded).') + dimNote, [bf.id]);
            else if (unused.length === bf.signals.length) add('info', 'BCM ' + hex + ' ' + bf.name + ': nothing here uses its signals',
                'The PDM receives it but no block reads its signals.' + dimNote, [bf.id]);
            else if (dimNote) add('info', 'The wheel file doesn’t show it reading ' + hex + ' Dim_Request', dimNote.trim(), [bf.id]);
        });
    }

    // ---- Two devices sending one ID on one bus ------------------------------------------------------------------------------
    Object.keys(frames).forEach(function (k) {
        var f = frames[k], bySide = {};
        f.senders.forEach(function (x) { (bySide[x.side] = bySide[x.side] || []).push(x); });
        Object.keys(bySide).forEach(function (side) {
            var devs = bySide[side].map(function (x) { return x.dev; }).filter(function (d, i, a) { return a.indexOf(d) === i; });
            if (devs.length > 1) add('bad', ccHex(f.id, f.ext) + ' is sent by ' + devs.length + ' devices on ' + (iso ? 'bus ' + side : 'the bus'),
                bySide[side].map(function (x) { return x.what; }).join(', ') + '. Readers get both devices’ frames mixed together; give one of them another ID.', [f.id]);
        });
    });

    // ---- Bus speeds: every device on a bus must use its bit rate ----------------------------------------------------------
    var speeds = [];
    if (iso) ['A', 'B'].forEach(function (b, i) { speeds.push({ dev: 'isolator', side: b, kbit: ccKbit(iso.bitRates[i]), what: 'CANisolator bus ' + b }); });
    if (m1 && m1.busRates) speeds.push({ dev: 'm1', side: iso ? sides.m1 : 'A', kbit: ccKbit(m1.busRates['CAN Bus 2']), what: 'M1 CAN Bus 2' });
    if (z) speeds.push({ dev: 'zestek', side: iso ? sides.zestek : 'A', kbit: ccKbit(z.bitRate), what: 'Zestek wheel' });
    if (dash) speeds.push({ dev: 'dash', side: iso ? sides.dash : 'A', kbit: ccKbit(dash.bitRate), what: 'Dash LCD' });
    if (pdm) speeds.push({ dev: 'pdm', side: iso ? sides.pdm : 'A', kbit: ccKbit(pdm.bitRates[0]), what: 'PDM CAN1' });
    if (bcm) speeds.push({ dev: 'bcm', side: iso ? sides.bcm : 'A', kbit: ccKbit(bcm.bitRate), what: 'BCM' });
    ['A', 'B'].forEach(function (b) {
        var on = speeds.filter(function (x) { return x.side === b && x.kbit !== null; });
        var ref = on.filter(function (x) { return x.dev === 'isolator'; })[0] || on[0];
        if (!ref) return;
        var off = on.filter(function (x) { return x.kbit !== ref.kbit; });
        if (off.length) {
            add('bad', 'CAN speeds differ on ' + (iso ? 'bus ' + b : 'the bus'),
                on.map(function (x) { return x.what + ' ' + ccRateText(x.kbit); }).join(', ') + '. A device at the wrong speed cannot read the bus, ' +
                'and its error frames can upset everything else on it. Set them all to ' + ccRateText(ref.kbit) +
                (ref.dev === 'isolator' ? ' (the isolator’s setting for that bus)' : '') + '.', []);
        }
    });

    // ---- Frame table --------------------------------------------------------------------------------------------------------
    var frameRows = Object.keys(frames).map(function (k) { return frames[k]; }).filter(function (f) { return f.senders.length && f.receivers.length || f.senders.some(function (x) { return x.dev !== 'm1'; }) || f.receivers.length; })
        .map(function (f) {
            var snd = f.senders[0] || null;
            var route = null;
            if (iso) {
                // No known sender: it comes from the other side of the first reader (ABS, body modules…).
                var from = snd ? snd.side : f.receivers.length ? ccOther(f.receivers[0].side) : null;
                // Every device on the sender's bus: the isolator never sees it on the way.
                var sameBus = from && f.receivers.length && f.receivers.every(function (x) { return x.side === from; });
                var d = from && !sameBus ? icDecide(iso, f.id, f.ext, from) : null;
                route = sameBus ? { sameBus: from } : d ? { pass: d.pass, row: d.route, from: from } : null;
            }
            return { id: f.id, ext: f.ext, senders: f.senders, receivers: f.receivers, route: route };
        }).sort(function (a, b) { return a.id - b.id; });
    if (iso) {
        iso.routes.forEach(function (r) {
            var hit = frameRows.some(function (f) { return f.id >= r.first && f.id <= r.last && f.ext === r.ext; });
            if (!hit && r.action === 'pass') frameRows.push({ id: r.first, ext: r.ext, senders: [], receivers: [], route: { pass: true, row: r, from: r.dir === 1 ? 'A' : r.dir === 2 ? 'B' : null }, routeOnly: true });
        });
        frameRows.sort(function (a, b) { return a.id - b.id; });
    }

    var order = { bad: 0, warn: 1, info: 2, ok: 3 };
    findings.sort(function (a, b) { return order[a.level] - order[b.level]; });
    return { sides: sides, sidesInferred: inferred, wheel: wheel, frames: frameRows, findings: findings, speeds: speeds };
}

function ccControlName(z, key) {
    for (var i = 0; i < z.controls.length; i++) {
        var c = z.controls[i];
        for (var j = 0; j < c.functions.length; j++) {
            if (c.functions[j].key.key === key) return c.label + (c.functions[j].slot ? ' ' + c.functions[j].slot.toLowerCase() : '');
        }
    }
    return 'key ' + (key + 1);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ccAnalyze: ccAnalyze, ccM1: ccM1, ccInferSides: ccInferSides, ccControlName: ccControlName, ccKbit: ccKbit };
}
