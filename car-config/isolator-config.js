/**
 * car-config/isolator-config.js — Reads a CANisolator settings file (format 'CanIsolatorC6-settings', from the config tool's
 * More… → Export settings, or canisolator/ → Save to TunerControl). Needs can-bits.js.
 *
 * Settings (firmware 2.x, from ConfigTool/index.html):
 *   routes[]  { first, last (0 = single ID), ext, dir: 1 A→B | 2 B→A | 3 both, action: 0 pass | 1 drop, xf, minMs, onChange, hbMs, note }
 *             first match wins; unrouted frames follow def[0] (A→B) / def[1] (B→A): 1 = pass, 0 = drop
 *   xf        0 none, 1 the old built-in "Merge wheel buttons", 2… = xforms[xf − 2]
 *   xforms[]  { name, ops: [{ kind: 1 set ID | 2 set length | 3 set field | 4 copy | 5 condition | 6 counter | 7 checksum,
 *             srcBus (0 A, 1 B), srcId, srcExt, srcStart, srcLen, srcOrder, dstStart, dstLen, dstOrder (0 Motorola, 1 Intel),
 *             value, staleMs, flags }] }
 *   gens[]    frames the isolator builds: { name, id, ext, bus (0 A, 1 B = the bus it is sent on), period, len, on, sig: [sources] }
 *
 *   icParse(file)                  → model { firmware, saved, defaults, routes, transforms, gens, warnings }
 *   icDecide(model, id, ext, from) → { pass, route (row or null), transform } for a frame received on bus 'A' or 'B'
 *   icMissingEffect(op)            → what a step does when its source frame is missing (text)
 */

var IC_SRC_THIS = 2;
var IC_KEEP_IF_MISSING = 0x01, IC_ZERO_IF_MISSING = 0x02, IC_CATCH_TAPS = 0x04;

/**
 * What the isolator does when a step's cached source frame is missing or older than staleMs (GenEngine.h):
 * the whole frame is dropped, unless "keep if missing" (the step is skipped) or, for a copy, "zero if missing" (0 is written).
 */
function icMissingEffect(op) {
    if (op.flags & IC_KEEP_IF_MISSING) return 'skips the step (the field keeps the frame’s own value)';
    if (op.kind === 4 && (op.flags & IC_ZERO_IF_MISSING)) return 'writes 0 (“released”)';
    return 'drops the whole frame';
}

var IC_KINDS = { 1: 'Set ID', 2: 'Set length', 3: 'Set field', 4: 'Copy', 5: 'Condition', 6: 'Counter', 7: 'Checksum' };

function icBits(start, len, order) { return order === 1 ? cbIntel(start, len) : cbMotorola(start, len); }

function icParse(file) {
    if (!file || file.format !== 'CanIsolatorC6-settings' || !file.settings) throw new Error('Not a CANisolator settings file');
    var s = file.settings, warnings = [];
    var transforms = (s.xforms || []).map(function (x, i) {
        return {
            index: i, xf: i + 2, name: x.name || 'Transform ' + (i + 1),
            ops: (x.ops || []).map(function (o) {
                var op = { kind: o.kind, kindName: IC_KINDS[o.kind] || 'Step ' + o.kind, value: o.value, staleMs: o.staleMs, flags: o.flags };
                if (o.kind === 4 || o.kind === 5) {
                    // srcBus 0 / 1 = the latest frame srcId received on bus A / B (cached); 2 = this frame as received.
                    var self = o.srcBus === IC_SRC_THIS;
                    op.src = { bus: self ? null : o.srcBus ? 'B' : 'A', id: self ? null : o.srcId, ext: !self && !!o.srcExt,
                               bits: icBits(o.srcStart, o.srcLen, o.srcOrder), fromThisFrame: self };
                }
                if (o.kind === 3 || o.kind === 4 || o.kind === 6 || o.kind === 7) op.dst = { bits: icBits(o.dstStart, o.dstLen, o.dstOrder) };
                if (o.kind === 5) op.cond = { bits: icBits(o.srcStart, o.srcLen, o.srcOrder) };
                return op;
            })
        };
    });
    var routes = (s.routes || []).map(function (r, i) {
        var xf = r.xf || 0;
        var t = xf >= 2 ? transforms[xf - 2] || null : null;
        if (xf >= 2 && !t) warnings.push('Route ' + (i + 1) + ' uses transform ' + (xf - 1) + ', which does not exist.');
        return { row: i + 1, first: r.first, last: r.last && r.last > r.first ? r.last : r.first, ext: !!r.ext,
                 dir: r.dir, dirName: r.dir === 1 ? 'A → B' : r.dir === 2 ? 'B → A' : 'Both', action: r.action === 1 ? 'drop' : 'pass',
                 xf: xf, transform: t, legacyMerge: xf === 1, minMs: r.minMs || 0, onChange: !!r.onChange, hbMs: r.hbMs || 0,
                 note: r.note || '' };
    });
    var gens = (s.gens || []).map(function (g, i) {
        return { index: i, name: g.name || 'Frame ' + (i + 1), id: g.id, ext: !!g.ext, bus: g.bus ? 'B' : 'A', period: g.period,
                 len: g.len, on: !!g.on,
                 sources: (g.sig || []).filter(function (x) { return x.kind === 1; }).map(function (x) {
                     return { bus: x.srcBus ? 'B' : 'A', id: x.srcId, ext: !!x.srcExt, bits: icBits(x.srcStart, x.srcLen, x.srcOrder),
                              dst: icBits(x.dstStart, x.dstLen, x.dstOrder) };
                 }) };
    });
    return {
        firmware: file.firmware || null, saved: file.saved || null,
        bitRates: (s.baud || []).slice(), swapped: !!s.swap,
        defaults: { AB: s.def && s.def[0] ? 'pass' : 'drop', BA: s.def && s.def[1] ? 'pass' : 'drop' },
        termination: (s.term || []).map(function (t) { return !!t; }),
        routes: routes, transforms: transforms, gens: gens,
        legacyButtons: Array.isArray(s.btn) && s.btn.length > 0, warnings: warnings
    };
}

/** What the isolator does with a frame received on bus `from` ('A' or 'B'). */
function icDecide(model, id, ext, from) {
    // A frame the isolator builds itself is dropped when it arrives on the other bus.
    var own = model.gens.some(function (g) { return g.on && g.id === id && g.ext === !!ext && g.bus !== from; });
    if (own) return { pass: false, route: null, generated: true };
    var want = from === 'A' ? 1 : 2;
    for (var i = 0; i < model.routes.length; i++) {
        var r = model.routes[i];
        if (r.ext !== !!ext || id < r.first || id > r.last || (r.dir !== want && r.dir !== 3)) continue;
        return { pass: r.action === 'pass', route: r, transform: r.transform };
    }
    return { pass: (from === 'A' ? model.defaults.AB : model.defaults.BA) === 'pass', route: null };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { icParse: icParse, icDecide: icDecide, icMissingEffect: icMissingEffect };
}
