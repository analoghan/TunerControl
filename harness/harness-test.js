/**
 * harness/harness-test.js — Continuity test sheet and wire marker labels for a harness model (harness-model.js).
 * Needs harness-model.js, harness-build.js (harnessCutList, hbWireKey), harness-wire.js (hwSpec) and, for the system sheet,
 * harness-system.js (harnessSystemGraph).
 *
 * harnessNets(model, wires) → [net]: the circuits of the harness — wires joined through splices.
 *   net = { id, name, points: [point], splices: [id], outside: [label], wires: [wire], kind: 'supply' | 'ground' | '' }
 *   point = { label, kind: 'pin' | 'terminal', block, cavity } — the places a meter probe can reach on the finished harness: cavities, and
 *   the eyelets, battery terminals and loose ends of wires that have no connector. Splices are inside the harness and are not points.
 *   kind: a ground (any wire's function says ground / GND / 0 V) or a supply (5 V, 12 V, power, ignition, reference…) — from the
 *   Function column, so the isolation checks can pair supplies with grounds.
 * harnessTestPlan(model, wires, cables, opts) → { nets, continuity: [step], isolation: [check], alone: [{ net, point, outside }], counts }
 *   step  = { net, from: point, to: point, via: [splice], circuits: [text] } — every point of a circuit is measured against one reference
 *     point (on the connector with the most wires, usually the ECU), so a broken branch shows on its own row.
 *   check = { a: point, b: point, netA, netB, reasons: [text] } — pairs that must read open:
 *     the conductors and shield of each cable, a supply and a ground on the same sensor-sized connector (≤ HT_SMALL_CONNECTOR wired
 *     cavities: the branch where they run side by side; on an ECU or bulkhead connector that would be every supply × every ground), and
 *     wired cavities next to each other by number on any connector (where a stray strand or a crimp wing would touch). Every pair of
 *     nets is listed once, with all its reasons.
 *   alone: circuits with one point in this harness that continue in another harness (measure them on the system sheet).
 *   cables: harnessCables(model, wires).cables (left out = no cable checks).
 *   opts: { cables, supplyGround, neighbours } — which isolation checks to list (all true by default).
 * harnessSystemTestPlan(members, mates) → { continuity, harnesses } — the same continuity steps for circuits that cross from one harness
 *   into another through mated connectors, between cavities of connectors that are not mated to anything (probes can reach them with
 *   the system plugged together). Only steps whose path goes through a mated pair are listed; the rest are on each harness's sheet.
 *   point.harness / point.harnessName say which harness each end is in.
 * harnessTestCsv(plan) → CSV text of the sheet, with blank Reading / OK columns.
 *
 * harnessLabels(model, wires, cables, format) → [label]: one marker for each end of each wire that ends at a cavity or a terminal (splice
 *   ends are inside the harness), and one for each cable where it ends at a connector.
 *   label = { kind: 'wire' | 'cable', text, circuit, at, other, gauge, color, wirePn, function, cable, key }
 *   format: 'circuit' (101), 'circuit-far' (101 ECU.A12, default), 'circuit-function' (101 Coolant Temp Signal), 'far' (ECU.A12).
 *   A wire without a circuit number gets the far end only, whatever the format.
 * harnessLabelsCsv(labels) → CSV for a label printer's import (Brady Workstation, HellermannTyton TagPrint, Dymo ID…).
 */

var HT_GROUND = /\b(ground|gnd|earth|0 ?v)\b|battery ?-|batt ?-|\bneg(ative)?\b/i;
var HT_SUPPLY = /\b\d+(\.\d+)? ?v\b|\bpower\b|\bsupply\b|\bignition\b|\bign\b|\bpositive\b|\bvbatt?\b|\bvref\b|\breference\b|\bref\b|batt(ery)? ?\+|\+ ?12|\bfeed\b/i;

var HT_NOT_SUPPLY = /\bsignal\b|\bcontrol\b|\bcoil \d|\bdata\b|\brequest\b|\bswitch(ed)? input\b/i;
/** Connectors with at most this many wired cavities are sensors and small devices: supply and ground there are paired for isolation. */
var HT_SMALL_CONNECTOR = 12;

/** 'ground', 'supply' or '' for one wire's function text. */
function htKind(text) {
    var t = harnessText(text);
    if (!t) return '';
    if (HT_GROUND.test(t)) return 'ground';
    // "Ignition Coil 1 Signal", "HPFP Control": outputs and signals, unless they name a voltage.
    if (HT_NOT_SUPPLY.test(t) && !/\b\d+(\.\d+)? ?v\b/i.test(t)) return '';
    return HT_SUPPLY.test(t) ? 'supply' : '';
}

function htNatural(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

function harnessNets(model, wires) {
    wires = wires || harnessCutList(model);
    var parent = {}, info = {}, adj = {};
    function find(k) { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; }
    function node(k, data) {
        if (parent[k] === undefined) { parent[k] = k; info[k] = data; adj[k] = []; }
        return k;
    }
    /** The node for one end of a wire: a cavity, a splice, or a terminal / outside end that belongs to this wire alone. */
    function endNode(end, w, other) {
        if (end.kind === 'pin') {
            var dot = end.label.lastIndexOf('.');
            return node(end.label, { point: { label: end.label, kind: 'pin', block: end.block, cavity: dot > 0 ? end.label.slice(dot + 1) : '' } });
        }
        if (end.kind === 'splice') return node('S:' + end.label, { splice: end.label });
        if (end.kind === 'terminal') {
            return node('T:' + w.key, { point: { label: end.label + ' (wire from ' + other.label + ')', kind: 'terminal', block: '', cavity: '', terminal: end.terminal } });
        }
        if (end.kind === 'outside') return node('O:' + w.key, { outside: end.label });
        return null;   // missing / none: nothing to measure (the Checks tab reports it)
    }
    wires.forEach(function (w) {
        var a = endNode(w.from, w, w.to), b = endNode(w.to, w, w.from);
        if (!a || !b) return;
        adj[a].push({ to: b, wire: w });
        adj[b].push({ to: a, wire: w });
        var ra = find(a), rb = find(b);
        if (ra !== rb) parent[ra] = rb;
    });
    var byRoot = {}, nets = [];
    Object.keys(parent).forEach(function (k) {
        var r = find(k);
        if (!byRoot[r]) { byRoot[r] = { keys: [] }; nets.push(byRoot[r]); }
        byRoot[r].keys.push(k);
    });
    return nets.map(function (g, i) {
        var net = { id: i + 1, name: '', points: [], splices: [], outside: [], wires: [], kind: '', nodes: {}, adj: adj, info: info }, seen = {};
        g.keys.forEach(function (k) {
            var d = info[k];
            net.nodes[k] = true;
            if (d.point) net.points.push(Object.assign({ node: k }, d.point));
            if (d.splice) net.splices.push(d.splice);
            if (d.outside) net.outside.push(d.outside);
            adj[k].forEach(function (e) {
                if (!seen[e.wire.key]) { seen[e.wire.key] = true; net.wires.push(e.wire); }
            });
        });
        net.points.sort(function (a, b) { return htNatural(a.label, b.label); });
        var names = {}, best = '', kinds = {};
        net.wires.forEach(function (w) {
            var f = harnessText(w.function);
            if (f) { names[f] = (names[f] || 0) + 1; if (!best || names[f] > names[best]) best = f; }
            kinds[htKind(f)] = true;
        });
        net.name = best || (net.wires[0] ? net.wires[0].wire : '') || net.points.map(function (p) { return p.label; }).join(' – ');
        net.kind = kinds.ground ? 'ground' : kinds.supply ? 'supply' : '';
        return net;
    });
}

/** Wires and splices on the way from one node of a net to another (breadth first through the net). */
function htPath(net, from, to) {
    var prev = {}, queue = [from];
    prev[from] = null;
    for (var i = 0; i < queue.length && prev[to] === undefined; i++) {
        net.adj[queue[i]].forEach(function (e) {
            if (prev[e.to] === undefined) { prev[e.to] = { node: queue[i], wire: e.wire }; queue.push(e.to); }
        });
    }
    var wires = [], via = [];
    for (var k = to; prev[k]; k = prev[k].node) {
        wires.unshift(prev[k].wire);
        if (prev[k].node !== from && net.info[prev[k].node].splice) via.unshift(net.info[prev[k].node].splice);
    }
    return { wires: wires, via: via };
}

function htCircuit(model, w) {
    return harnessText(((model.wireData || {})[w.key] || {}).circuit);
}

function harnessTestPlan(model, wires, cables, opts) {
    wires = wires || harnessCutList(model);
    opts = Object.assign({ cables: true, supplyGround: true, neighbours: true }, opts || {});
    var nets = harnessNets(model, wires), continuity = [], isolation = [], alone = [];
    // Reference point of a circuit: on the connector with the most wired cavities (the ECU, a bulkhead), so the probe stays put.
    var blockSize = {};
    nets.forEach(function (n) { n.points.forEach(function (p) { if (p.block) blockSize[p.block] = (blockSize[p.block] || 0) + 1; }); });
    function reference(net) {
        return net.points.slice().sort(function (a, b) {
            return (blockSize[b.block] || 0) - (blockSize[a.block] || 0) || (a.kind === 'pin' ? -1 : 0) - (b.kind === 'pin' ? -1 : 0) ||
                htNatural(a.label, b.label);
        })[0];
    }
    nets.forEach(function (net) {
        if (net.points.length === 1 && net.outside.length) { alone.push({ net: net, point: net.points[0], outside: net.outside }); return; }
        if (net.points.length < 2) return;
        var ref = reference(net);
        net.reference = ref;
        net.points.forEach(function (p) {
            if (p === ref) return;
            var path = htPath(net, ref.node, p.node);
            continuity.push({ net: net, from: ref, to: p, via: path.via,
                              circuits: path.wires.map(function (w) { return htCircuit(model, w); }).filter(Boolean) });
        });
    });
    continuity.sort(function (a, b) { return htNatural(a.from.label, b.from.label) || htNatural(a.to.label, b.to.label); });

    // Isolation: each pair of nets once, with every reason it is on the list.
    var netOf = {}, pairs = {};
    nets.forEach(function (n) { n.points.forEach(function (p) { if (p.kind === 'pin') netOf[p.label] = { net: n, point: p }; }); });
    var netOfWireEnd = function (w) { return netOf[w.from.label] || netOf[w.to.label] || null; };
    function pair(x, y, reason) {
        if (!x || !y || x.net === y.net) return;
        if (x.net.id > y.net.id) { var t = x; x = y; y = t; }
        var k = x.net.id + '|' + y.net.id;
        if (!pairs[k]) { pairs[k] = { a: x.point, b: y.point, netA: x.net, netB: y.net, reasons: [] }; isolation.push(pairs[k]); }
        if (pairs[k].reasons.indexOf(reason) < 0) pairs[k].reasons.push(reason);
    }
    (opts.cables ? cables || [] : []).forEach(function (c) {
        var members = c.conductors.concat(c.shields).map(netOfWireEnd);
        for (var i = 0; i < members.length; i++) for (var j = i + 1; j < members.length; j++) pair(members[i], members[j], 'cable ' + c.name);
    });
    model.connectors.forEach(function (c) {
        var here = c.pins.map(function (p) { return netOf[harnessEndpointName(c.id, p.cavity)]; }).filter(Boolean);
        if (opts.supplyGround && here.length <= HT_SMALL_CONNECTOR) here.forEach(function (x) {
            if (x.net.kind !== 'supply') return;
            here.forEach(function (y) { if (y.net.kind === 'ground') pair(x, y, 'supply and ground on ' + c.id); });
        });
        // Neighbours by number: same letter prefix (case counts: a and A are different cavities), numbers one apart (A1–A2, 3–4).
        var parsed = here.map(function (x) {
            var m = String(x.point.cavity).match(/^([A-Za-z]*)(\d+)$/);
            return m ? { x: x, prefix: m[1], n: +m[2] } : null;
        }).filter(Boolean);
        if (opts.neighbours) parsed.forEach(function (p) {
            parsed.forEach(function (q) {
                if (p.prefix === q.prefix && q.n === p.n + 1) pair(p.x, q.x, 'next cavity on ' + c.id);
            });
        });
    });
    isolation.sort(function (a, b) { return htNatural(a.a.label, b.a.label) || htNatural(a.b.label, b.b.label); });
    return { nets: nets, continuity: continuity, isolation: isolation, alone: alone,
             counts: { nets: nets.length, continuity: continuity.length, isolation: isolation.length, alone: alone.length } };
}

/** Continuity steps for circuits that cross between harnesses, measured from connectors that are not mated. */
function harnessSystemTestPlan(members, mates) {
    var graph = harnessSystemGraph(members, mates), mated = {}, done = {}, continuity = [];
    mates.forEach(function (l) { mated[l.a.harness + '|' + l.a.connector] = true; mated[l.b.harness + '|' + l.b.connector] = true; });
    var blockSize = {};
    Object.keys(graph.nodes).forEach(function (k) {
        var n = graph.nodes[k];
        if (n.kind === 'pin' && !n.missing) blockSize[n.harness + '|' + n.block] = (blockSize[n.harness + '|' + n.block] || 0) + 1;
    });
    Object.keys(graph.nodes).sort(htNatural).forEach(function (start) {
        if (done[start]) return;
        var order = [start], prev = {}, harnesses = {};
        prev[start] = null;
        for (var i = 0; i < order.length; i++) {
            (graph.adj[order[i]] || []).forEach(function (e) {
                if (prev[e.to] === undefined) { prev[e.to] = order[i]; order.push(e.to); }
            });
        }
        order.forEach(function (k) { done[k] = true; harnesses[graph.nodes[k].harness] = true; });
        if (Object.keys(harnesses).length < 2) return;   // inside one harness: on that harness's own sheet
        var points = order.map(function (k) { return graph.nodes[k]; }).filter(function (n) {
            return n.kind === 'pin' && !n.missing && !mated[n.harness + '|' + n.block];
        }).map(function (n) {
            return { label: n.endpoint, kind: 'pin', block: n.block, cavity: n.cavity, harness: n.harness, harnessName: n.harnessName, node: n.key,
                     function: harnessText(n.function) };
        });
        if (points.length < 2) return;
        points.sort(function (a, b) {
            return (blockSize[b.harness + '|' + b.block] || 0) - (blockSize[a.harness + '|' + a.block] || 0) || htNatural(a.harnessName + a.label, b.harnessName + b.label);
        });
        var ref = points[0], names = {}, best = '';
        points.forEach(function (p) { if (p.function) { names[p.function] = (names[p.function] || 0) + 1; if (!best || names[p.function] > names[best]) best = p.function; } });
        var net = { name: best || ref.label, reference: ref };
        points.slice(1).forEach(function (p) {
            // Path back from p to the reference: the harnesses and joins it runs through.
            var parentOf = {}, queue = [ref.node];
            parentOf[ref.node] = null;
            for (var j = 0; j < queue.length && parentOf[p.node] === undefined; j++) {
                (graph.adj[queue[j]] || []).forEach(function (e) {
                    if (parentOf[e.to] === undefined) { parentOf[e.to] = { node: queue[j], kind: e.kind }; queue.push(e.to); }
                });
            }
            var via = [], crosses = false;
            for (var k = p.node; parentOf[k]; k = parentOf[k].node) {
                var n = graph.nodes[parentOf[k].node];
                if (parentOf[k].kind === 'mate') crosses = true;
                if (parentOf[k].kind === 'mate' && via.indexOf(n.block) < 0) via.unshift(n.block);
                else if (n.kind === 'splice' && parentOf[k].node !== ref.node) via.unshift(n.harnessName + ' ' + n.block);
            }
            // Both ends in one harness without leaving it: that step is on the harness's own sheet.
            if (crosses) continuity.push({ net: net, from: ref, to: p, via: via, circuits: [] });
        });
    });
    continuity.sort(function (a, b) {
        return htNatural(a.from.harnessName + a.from.label, b.from.harnessName + b.from.label) || htNatural(a.to.harnessName + a.to.label, b.to.harnessName + b.to.label);
    });
    return { continuity: continuity, isolation: [], alone: [], counts: { continuity: continuity.length, isolation: 0, alone: 0 } };
}

function htPointText(p) {
    return (p.harnessName ? p.harnessName + ' ' : '') + p.label;
}

function harnessTestCsv(plan) {
    var rows = [];
    plan.continuity.forEach(function (s, i) {
        rows.push(['C' + (i + 1), 'Continuity', htPointText(s.from), htPointText(s.to), s.net.name, s.via.join(' '), s.circuits.join(' '), '≈ 0 Ω', '', '']);
    });
    plan.isolation.forEach(function (c, i) {
        rows.push(['I' + (i + 1), 'Isolation', htPointText(c.a), htPointText(c.b), c.netA.name + ' / ' + c.netB.name, c.reasons.join('; '), '', 'open (OL)', '', '']);
    });
    return hbCsv(['#', 'Test', 'Probe 1', 'Probe 2', 'Circuit', 'Via / why', 'Circuit numbers', 'Expect', 'Reading', 'OK'], rows);
}

var HT_LABEL_FORMATS = [['circuit-far', 'Circuit + far end'], ['circuit', 'Circuit number'], ['circuit-function', 'Circuit + function'], ['far', 'Far end']];

function harnessLabels(model, wires, cables, format) {
    wires = wires || harnessCutList(model);
    format = format || 'circuit-far';
    var labels = [];
    function farText(end) {
        return end.kind === 'terminal' ? end.terminal : end.label;
    }
    wires.forEach(function (w) {
        var circuit = htCircuit(model, w), spec = typeof hwSpec === 'function' ? hwSpec(w.wirePn, w.wire) : { gaugeLabel: '', colors: [] };
        [[w.from, w.to], [w.to, w.from]].forEach(function (pr) {
            var at = pr[0], other = pr[1];
            if (at.kind !== 'pin' && at.kind !== 'terminal') return;
            var far = farText(other), text;
            if (!circuit || format === 'far') text = far;
            else if (format === 'circuit') text = circuit;
            else if (format === 'circuit-function') text = circuit + (harnessText(w.function) ? ' ' + harnessText(w.function) : '');
            else text = circuit + (far ? ' ' + far : '');
            labels.push({ kind: 'wire', text: text, circuit: circuit, at: at.kind === 'terminal' ? at.terminal + ' (wire from ' + other.label + ')' : at.label,
                          other: far, gauge: spec.gaugeLabel, color: spec.colors.join('/'), wirePn: w.wirePn, function: harnessText(w.function),
                          cable: w.cableName || '', key: w.key });
        });
    });
    (cables || []).forEach(function (c) {
        var blocks = [];
        c.conductors.concat(c.shields).forEach(function (w) {
            [w.from, w.to].forEach(function (e) { if (e.kind === 'pin' && blocks.indexOf(e.block) < 0) blocks.push(e.block); });
        });
        blocks.forEach(function (b) {
            var others = blocks.filter(function (x) { return x !== b; });
            labels.push({ kind: 'cable', text: c.name + (others.length && format !== 'circuit' ? ' ' + others.join(' ') : ''), circuit: '', at: b,
                          other: others.join(' '), gauge: '', color: '', wirePn: c.pn || '', function: '', cable: c.name, key: '' });
        });
    });
    labels.sort(function (a, b) { return htNatural(a.at, b.at) || (a.kind === b.kind ? 0 : a.kind === 'cable' ? -1 : 1); });
    return labels;
}

function harnessLabelsCsv(labels) {
    return hbCsv(['Label', 'Kind', 'Circuit', 'At', 'Other end', 'Gauge', 'Colour', 'Wire part number', 'Function', 'Cable'],
        labels.map(function (l) { return [l.text, l.kind, l.circuit, l.at, l.other, l.gauge, l.color, l.wirePn, l.function, l.cable]; }));
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { harnessNets: harnessNets, harnessTestPlan: harnessTestPlan, harnessSystemTestPlan: harnessSystemTestPlan,
        harnessTestCsv: harnessTestCsv, harnessLabels: harnessLabels, harnessLabelsCsv: harnessLabelsCsv, htKind: htKind };
}
