/**
 * car-config/config-diff.js — What changed between two versions of a Zestek wheel, CANisolator settings or APEX PDM project file.
 * Needs can-bits.js, zestek-config.js, isolator-config.js, pdm-config.js.
 *
 * Each file is flattened into named settings ("Output 3", "Route 0x178 B → A", "Transform “x” step 2"…) with a one-line value,
 * so moving a route down the table or renumbering does not show as everything changing; then the two lists are compared.
 *
 *   cdFlatZestek(model) / cdFlatIsolator(model) / cdFlatPdm(model) → [{ section, key, value }]
 *   cdCompare(kind, modelA, modelB)             → [{ section, key, before, after, change: 'added' | 'removed' | 'changed' }]
 */

function cdBits(list) { return cbRange(list); }

function cdFlatZestek(z) {
    var out = [];
    function add(section, key, value) { out.push({ section: section, key: key, value: value }); }
    add('Bus', 'Bit rate', z.bitRate);
    add('Bus', 'Send rate', z.sendRate ? z.sendRate + ' Hz' : '—');
    z.streams.forEach(function (s) { add('Streams', 'Stream ' + (s.index + 1), cbId(s.id, s.ext) + ' · ' + s.dir + ' · ' + s.size + ' bytes'); });
    z.outputs.forEach(function (o) {
        add('Outputs', (o.integer ? 'Integer output ' : 'Output ') + (o.index + 1), (o.name || '(no name)') + ' · ' + cbId(o.id, o.ext) + ' ' + cdBits(o.bits));
    });
    z.inputs.forEach(function (o) {
        add('Inputs', (o.integer ? 'Integer input ' : 'Input ') + (o.index + 1), (o.name || '(no name)') + ' · ' + cbId(o.id, o.ext) + ' ' + cdBits(o.bits));
    });
    z.controls.forEach(function (c) {
        c.functions.forEach(function (f) {
            var k = f.key, text = zcKeyText(k);
            if (k.kind === 'open-can' && k.output && k.led && !k.lock && k.key < 10) text += ' · LED from ' + k.led.name;
            add('Buttons', c.label + (f.slot ? ' ' + f.slot.toLowerCase() : ''), text);
        });
        if (c.light) {
            var l = c.light;
            add('Lights', c.label + ' light', (l.rest.on ? l.rest.color : 'off') + ' at rest · ' + (l.active.on ? l.active.color : 'off') + ' ' + l.when + (l.active.blink ? ', blinks' : ''));
        }
    });
    return out;
}

function cdOpText(op) {
    var t = op.kindName;
    if (op.src) t += op.src.fromThisFrame ? ' from this frame ' + cdBits(op.src.bits) : ' from ' + cbId(op.src.id, op.src.ext) + ' (bus ' + op.src.bus + ') ' + cdBits(op.src.bits);
    if (op.dst) t += ' → ' + cdBits(op.dst.bits);
    if (op.kind === 1 || op.kind === 2 || op.kind === 3) t += ' = ' + op.value;
    if (op.staleMs) t += ' · stale ' + op.staleMs + ' ms';
    if (op.flags) t += ' · options ' + [[1, 'keep if missing'], [2, 'zero if missing'], [4, 'catch taps'], [8, 'mask']]
        .filter(function (f) { return op.flags & f[0]; }).map(function (f) { return f[1]; }).join(', ');
    return t;
}

function cdFlatIsolator(m) {
    var out = [];
    function add(section, key, value) { out.push({ section: section, key: key, value: value }); }
    add('Buses', 'Bus A speed', m.bitRates[0] ? m.bitRates[0] / 1000 + ' kbit/s' : '—');
    add('Buses', 'Bus B speed', m.bitRates[1] ? m.bitRates[1] / 1000 + ' kbit/s' : '—');
    add('Buses', 'Connectors swapped', m.swapped ? 'yes' : 'no');
    add('Buses', 'Termination', m.termination.length ? m.termination.map(function (t, i) { return 'connector ' + (i + 1) + ' ' + (t ? 'on' : 'off'); }).join(', ') : '—');
    add('Buses', 'Unrouted A → B', m.defaults.AB);
    add('Buses', 'Unrouted B → A', m.defaults.BA);
    var seen = {};
    m.routes.forEach(function (r) {
        var key = 'Route ' + cbId(r.first, r.ext) + (r.last !== r.first ? '–' + cbId(r.last, r.ext) : '') + ' ' + r.dirName;
        if (seen[key]) key += ' (' + (++seen[key]) + ')'; else seen[key] = 1;
        add('Routes', key, r.action + (r.transform ? ' + “' + r.transform.name + '”' : r.legacyMerge ? ' + old button merge' : '') +
            (r.minMs ? ' · ≥ ' + r.minMs + ' ms' : '') + (r.onChange ? ' · on change' : '') + (r.hbMs ? ' · heartbeat ' + r.hbMs + ' ms' : '') +
            ' · row ' + r.row + (r.note ? ' · “' + r.note + '”' : ''));
    });
    m.transforms.forEach(function (t) {
        if (!t.ops.length) add('Transforms', 'Transform “' + t.name + '”', 'no steps');
        t.ops.forEach(function (op, k) { add('Transforms', 'Transform “' + t.name + '” step ' + (k + 1), cdOpText(op)); });
    });
    m.gens.forEach(function (g) {
        add('Generated frames', 'Frame “' + g.name + '”', cbId(g.id, g.ext) + ' · bus ' + g.bus + ' · every ' + g.period + ' ms · ' + g.len + ' bytes · ' + (g.on ? 'on' : 'off') +
            ' · ' + g.sources.length + ' source' + (g.sources.length === 1 ? '' : 's'));
    });
    return out;
}

/** PDM blocks are keyed by page and name (their object IDs change when a block is re-created). */
function cdFlatPdm(m) {
    var out = [], seen = {};
    function add(section, key, value) {
        var k = section + '|' + key;
        if (seen[k]) key += ' (' + (++seen[k]) + ')'; else seen[k] = 1;
        out.push({ section: section, key: key, value: value });
    }
    function src(x) { return x ? x.text : '—'; }
    add('Bus', 'CAN1', (m.bitRates[0] / 1000) + ' kbit/s' + (m.termination[0] ? ' · terminated' : ''));
    add('Bus', 'CAN2', (m.bitRates[1] / 1000) + ' kbit/s' + (m.termination[1] ? ' · terminated' : ''));
    m.receives.forEach(function (f) {
        f.signals.forEach(function (sg) {
            add('CAN receive', pdBusName(f.bus) + ' ' + cbId(f.id, f.ext) + ' ' + sg.name, 'start ' + sg.start + ', ' + sg.length + ' bit' + (sg.length === 1 ? '' : 's') + ' ' +
                (f.intel ? 'little' : 'big') + ' endian · × ' + sg.factor + (sg.offset ? ' + ' + sg.offset : '') + ' · timeout ' + sg.timeoutMs + ' ms → ' + sg.fallback);
        });
    });
    m.sends.forEach(function (f) {
        add('CAN transmit', pdBusName(f.bus) + ' ' + cbId(f.id, f.ext), (f.rateHz ? f.rateHz + ' Hz' : 'on change') + ' · ' + f.signals.length + ' signals');
        f.signals.forEach(function (sg) { add('CAN transmit', pdBusName(f.bus) + ' ' + cbId(f.id, f.ext) + ' ' + sg.name, 'start ' + sg.start + ', ' + sg.length + ' bits ← ' + src(sg.source)); });
    });
    m.inputs.forEach(function (i) { add('Inputs', i.page + ' · ' + i.name, 'pin ' + (i.pin || '—') + ' · pull-up ' + i.pullup); });
    m.outputs.forEach(function (o) { add('Outputs', o.page + ' · ' + o.name, 'pin ' + (o.pin || '—') + ' · ' + o.fuse + ' A · ← ' + src(o.trigger)); });
    m.wipers.forEach(function (w) {
        PD_WIPER_SOURCES.forEach(function (x) { if (w.sources[x[0]]) add('Wipers', w.page + ' · ' + w.name + ' · ' + x[2], src(w.sources[x[0]])); });
        Object.keys(w.settings).forEach(function (k) { add('Wipers', w.page + ' · ' + w.name + ' · ' + k, String(w.settings[k])); });
    });
    m.logic.forEach(function (l) { add('Logic', l.page + ' · ' + l.name, l.expression || '—'); });
    return out;
}

function cdCompare(kind, a, b) {
    var flat = kind === 'zestek' ? cdFlatZestek : kind === 'pdm' ? cdFlatPdm : cdFlatIsolator;
    var fa = flat(a), fb = flat(b), ia = {}, ib = {}, out = [];
    // The row number moves when routes are inserted; compare routes without it.
    function bare(v) { return v.replace(/ · row \d+/, ''); }
    function id(x) { return x.section + '|' + x.key; }
    fa.forEach(function (x) { ia[id(x)] = x; });
    fb.forEach(function (x) { ib[id(x)] = x; });
    fb.forEach(function (x) {
        var o = ia[id(x)];
        if (!o) out.push({ section: x.section, key: x.key, before: null, after: x.value, change: 'added' });
        else if (bare(o.value) !== bare(x.value)) out.push({ section: x.section, key: x.key, before: o.value, after: x.value, change: 'changed' });
    });
    fa.forEach(function (x) { if (!ib[id(x)]) out.push({ section: x.section, key: x.key, before: x.value, after: null, change: 'removed' }); });
    var order = {};
    fa.concat(fb).forEach(function (x, i) { if (!(x.section in order)) order[x.section] = i; });
    return out.sort(function (p, q) { return order[p.section] - order[q.section]; });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { cdCompare: cdCompare, cdFlatZestek: cdFlatZestek, cdFlatIsolator: cdFlatIsolator, cdFlatPdm: cdFlatPdm };
}
