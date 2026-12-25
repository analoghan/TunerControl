/**
 * harness/harness-layout.js — Harness layout: where connectors and splices sit, the branches (bundles) between them and their lengths.
 * From that: each wire's route and cut length, each branch's bundle diameter, and the sleeving that fits it.
 * Needs harness-model.js, harness-build.js (hbWireKey, HB_UNIT_MM), harness-wire.js (hwSpec, hwArea) and harness-cable.js (harnessCableType).
 *
 * model.layout (optional; plain JSON saved with the harness, not in the .xlsx):
 *   { points:   [{ id, name, blocks: [connector or splice id], x, y }]   x/y only once the drawing has been moved by hand
 *     segments: [{ id, a, b, mm, sleeve: { type, size }, note }]          a/b = point ids; mm = branch length (null = not entered)
 *     ends:     { wireKey: pointId }   where a wire that ends at no connector or splice (eyelet, battery, outside) ends
 *     od:       { partNumberLower: mm } outer diameters entered by hand (wires and cables), over the table and estimates
 *     settings: { endMm, servicePct, roundMm, marginPct, wastePct } }
 * Lengths are millimetres; the page shows them in model.lengthUnit.
 *
 * Cut length of a wire = (sum of the branches on its route + endMm at each end that is a cavity, splice or terminal) × (1 + servicePct),
 * rounded up to roundMm. A route is the shortest way along the branches between the points of its two ends.
 *
 * harnessLayout(model, wires) → { points, segments: [seg], routes: { key: route }, byPoint, problems: [{ severity, message, segment, point, key }],
 *   sleeving: [{ part, type, size, count (pieces), mm }] }
 *   seg = { segment, wires: [wire], bundle: { mm, items, estimated, largest } , fit: { recommended, chosen, problem } }
 *   route = { from: pointId, to: pointId, segments: [id], mm (branches), cutMm, missing: [segment ids without a length] } or { problem }
 * harnessApplyLayout(model, wires, result) sets w.layoutMm / w.route on each wire and w.length / w.lengthFrom to what is used
 *   (a length entered on the cut list wins).
 * hlWireOd(model, pn, desc) / hlCableOd(model, cable) → { mm, from: 'entered' | 'table' | 'estimate' | 'unknown', note }
 * hlDrawSvg(model, result, opts) → SVG text of the layout (not to scale: branch lines grow with the square root of their length).
 */

var HL_DEFAULTS = { endMm: 0, servicePct: 0, roundMm: 0, marginPct: 15, wastePct: 0 };

/**
 * Finished outer diameter, inches, nominal. AS22759/32 (ETFE light weight) and /16 (ETFE medium weight), from the NASA NEPP
 * wire listings (nepp.nasa.gov/npsl/wire/22759/22759_32.htm, _16.htm). Other wire is estimated from its gauge.
 */
var HL_OD_IN = {
    '32': { 26: 0.032, 24: 0.037, 22: 0.043, 20: 0.050, 18: 0.060, 16: 0.068, 14: 0.085, 12: 0.103 },
    '16': { 24: 0.045, 22: 0.052, 20: 0.060, 18: 0.071, 16: 0.079, 14: 0.093, 12: 0.114, 10: 0.139, 8: 0.199, 6: 0.250, 4: 0.312 }
};
/** M27500 conductor wire codes we know the size of (TG = AS22759/32 ETFE, tin-coated). */
var HL_M27500_WIRE = { TG: '32', TE: '32', SB: '16', SC: '16' };
/** Diameter of the smallest circle around n equal circles of diameter 1 (best known packings). */
var HL_PACK = [0, 1, 2, 2.155, 2.414, 2.701, 3, 3, 3.304, 3.613, 3.813, 3.923, 4.029, 4.236, 4.328, 4.521, 4.615, 4.792, 4.863, 4.863, 5.122];
/** Share of a bundle's cross-section that is wire, for bundles bigger than the packing table. */
var HL_FILL = 0.75;

/**
 * Sleeving we can check. Heat shrink: supplied (expanded) inside diameter and fully recovered inside diameter, nominal from the
 * shrink ratio — DR-25 is 2:1. It fits a bundle that passes through the supplied size (with the margin) and is not smaller than
 * the recovered size (it would stay loose).
 */
var HL_INCH_SIZES = [['3/64"', 0.046875], ['1/16"', 0.0625], ['3/32"', 0.09375], ['1/8"', 0.125], ['3/16"', 0.1875], ['1/4"', 0.25], ['3/8"', 0.375],
    ['1/2"', 0.5], ['3/4"', 0.75], ['1"', 1], ['1-1/2"', 1.5], ['2"', 2]];
var HL_SLEEVES = {
    'DR-25': { label: 'DR-25 heat shrink (2:1)', ratio: 2 },
    'Shrink 3:1': { label: 'Heat shrink 3:1', ratio: 3 }
};

function hlSleeveSizes(type) {
    var t = HL_SLEEVES[type];
    if (!t) return [];
    return HL_INCH_SIZES.map(function (s) { return { size: s[0], supplied: s[1] * 25.4, recovered: s[1] * 25.4 / t.ratio }; });
}

function hlNum(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
}

/** The model's layout, created when missing. */
function hlEnsure(model) {
    var l = model.layout = model.layout || {};
    l.points = l.points || [];
    l.segments = l.segments || [];
    l.ends = l.ends || {};
    l.od = l.od || {};
    l.settings = l.settings || {};
    return l;
}

function hlSettings(model) {
    var s = (model.layout && model.layout.settings) || {}, out = {};
    Object.keys(HL_DEFAULTS).forEach(function (k) { var n = hlNum(s[k]); out[k] = n !== null && n >= 0 ? n : HL_DEFAULTS[k]; });
    return out;
}

function hlNewId(list, prefix) {
    var used = {};
    list.forEach(function (x) { used[x.id] = true; });
    for (var n = list.length + 1; ; n++) if (!used[prefix + n]) return prefix + n;
}

/** Add a point; name defaults to "Branch N". Returns it. */
function hlAddPoint(model, name, blocks) {
    var l = hlEnsure(model), id = hlNewId(l.points, 'p');
    var n = l.points.filter(function (p) { return !p.blocks || !p.blocks.length; }).length + 1;
    var p = { id: id, name: harnessText(name) || (blocks && blocks.length ? blocks[0] : 'Branch ' + n), blocks: (blocks || []).slice() };
    blocks && blocks.forEach(function (b) { hlPlaceBlock(model, b, id); });
    p.blocks = (blocks || []).slice();
    l.points.push(p);
    return p;
}

/** Add a branch between two points (length in mm, or null). Returns it. */
function hlAddSegment(model, a, b, mm) {
    var l = hlEnsure(model), s = { id: hlNewId(l.segments, 's'), a: a, b: b, mm: mm > 0 ? mm : null, sleeve: { type: '', size: '' }, note: '' };
    l.segments.push(s);
    return s;
}

/** Remove a point and the branches that touch it. */
function hlRemovePoint(model, id) {
    var l = hlEnsure(model);
    l.points = l.points.filter(function (p) { return p.id !== id; });
    l.segments = l.segments.filter(function (s) { return s.a !== id && s.b !== id; });
    Object.keys(l.ends).forEach(function (k) { if (l.ends[k] === id) delete l.ends[k]; });
}

function hlRemoveSegment(model, id) {
    var l = hlEnsure(model);
    l.segments = l.segments.filter(function (s) { return s.id !== id; });
}

/** Put a connector or splice at a point (taking it off any other); pointId '' takes it off the layout. */
function hlPlaceBlock(model, blockId, pointId) {
    var l = hlEnsure(model);
    l.points.forEach(function (p) { p.blocks = (p.blocks || []).filter(function (b) { return b !== blockId; }); });
    var p = l.points.filter(function (x) { return x.id === pointId; })[0];
    if (p) p.blocks.push(blockId);
}

/** A point for every connector and splice not placed yet. Returns how many were added. */
function hlPlaceAll(model) {
    var l = hlEnsure(model), placed = {};
    l.points.forEach(function (p) { (p.blocks || []).forEach(function (b) { placed[b] = true; }); });
    var n = 0;
    model.connectors.concat(model.splices).forEach(function (b) {
        if (!placed[b.id]) { hlAddPoint(model, b.id, [b.id]); n++; }
    });
    return n;
}

/** Point the layout at a connector's or splice's new name (blocks and wire-end keys). */
function hlRenameBlock(model, oldId, newId) {
    var l = model.layout;
    if (!l) return;
    (l.points || []).forEach(function (p) {
        p.blocks = (p.blocks || []).map(function (b) { return b === oldId ? newId : b; });
        if (p.name === oldId) p.name = newId;
    });
    var ends = l.ends || {};
    Object.keys(ends).forEach(function (k) {
        var parts = k.split('||').map(function (x) {
            var t = x.charAt(0) === '~' ? '~' : '', y = x.slice(t.length);   // "~ECU.3": the end of a wire that has no other end here
            return t + (y.indexOf(oldId + '.') === 0 || y.indexOf(oldId + '#') === 0 ? newId + y.slice(oldId.length) : y === oldId ? newId : y);
        });
        var nk = hbWireKey(parts[0], parts[1]);
        if (nk !== k) { ends[nk] = ends[k]; delete ends[k]; }
    });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Diameters
// ---------------------------------------------------------------------------------------------------------------------------

/** Typical thin-wall automotive / aerospace wire: conductor (stranded ≈ 1.15 × solid) plus about 0.25 mm of insulation. */
function hlEstimateOd(awg, mm2) {
    var area = awg !== null && awg !== undefined ? hwArea(awg) : mm2;
    if (!area) return null;
    return Math.sqrt(area * 4 / Math.PI) * 1.15 + 0.5;
}

function hlEntered(model, pn) {
    var k = harnessText(pn).toLowerCase(), v = k ? hlNum(((model.layout || {}).od || {})[k]) : null;
    return v !== null && v > 0 ? v : null;
}

function hlWireOd(model, pn, desc) {
    var own = hlEntered(model, pn);
    if (own !== null) return { mm: own, from: 'entered', note: '' };
    var t = harnessText(pn).replace(/\s+/g, '').toUpperCase(), m = t.match(/^M22759[\/\-]?(\d+)-(\d{1,2})-/);
    if (m && HL_OD_IN[m[1]] && HL_OD_IN[m[1]][+m[2]]) return { mm: HL_OD_IN[m[1]][+m[2]] * 25.4, from: 'table', note: 'M22759/' + m[1] + ' table' };
    var spec = hwSpec(pn, desc), est = hlEstimateOd(spec.awg, spec.mm2);
    if (est !== null) return { mm: est, from: 'estimate', note: 'estimated from ' + spec.gaugeLabel };
    return { mm: 1.5, from: 'unknown', note: 'size unknown — 1.5 mm assumed' };
}

/**
 * A cable's jacket: entered by hand, or estimated — its conductors packed together, plus a braid shield (≈ 0.5 mm on the
 * diameter) and a thin jacket (≈ 0.3 mm). M27500 part numbers give the conductor wire and gauge, the count, shield and jacket.
 */
function hlCableOd(model, cable) {
    var pn = cable.pn || (cable.conductors[0] && cable.conductors[0].wirePn) || '';
    var own = hlEntered(model, pn);
    if (own !== null) return { mm: own, from: 'entered', note: '' };
    var t = harnessText(pn).replace(/\s+/g, '').replace(/\(.*\)$/, '').toUpperCase();
    var m = t.match(/^M27500[\/\-]?(\d{2})([A-Z]{2})(\d)([A-Z])(\d{2})/);
    var n = cable.type ? cable.type.conductors : cable.conductors.length || 2, shielded = cable.type ? cable.type.shielded : !!cable.shields.length;
    var d = null, from = 'estimate', jacket = true;
    if (m) {
        var spec = HL_M27500_WIRE[m[2]], awg = +m[1];
        n = +m[3]; shielded = m[4] !== 'U'; jacket = m[5] !== '00';
        d = spec && HL_OD_IN[spec][awg] ? HL_OD_IN[spec][awg] * 25.4 : hlEstimateOd(awg, null);
    } else {
        var c = cable.conductors[0];
        d = c ? hlWireOd(model, '', c.wire).mm : 1.2;
    }
    var od = (HL_PACK[n] || Math.sqrt(n / HL_FILL)) * d + (shielded ? 0.5 : 0) + (jacket ? 0.3 : 0);
    return { mm: od, from: from, note: 'estimated: ' + n + ' conductors' + (shielded ? ', shield' : '') + (jacket ? ', jacket' : '') };
}

/** Bundle diameter from the items' diameters: best circle packing up to 20 items, else the fill share. */
function hlBundleMm(ods) {
    var n = ods.length;
    if (!n) return 0;
    var sumSq = ods.reduce(function (s, d) { return s + d * d; }, 0), largest = Math.max.apply(null, ods);
    if (n === 1) return largest;
    if (n === 2) return ods[0] + ods[1];
    var d = n < HL_PACK.length ? HL_PACK[n] * Math.sqrt(sumSq / n) : Math.sqrt(sumSq / HL_FILL);
    return Math.max(d, largest);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------------------

/** Shortest path between two points along the branches. Branches with no length count as 0 (and are reported). */
function hlPath(segments, from, to) {
    if (from === to) return [];
    var dist = {}, prev = {}, done = {}, adj = {};
    segments.forEach(function (s) {
        (adj[s.a] = adj[s.a] || []).push([s.b, s]);
        (adj[s.b] = adj[s.b] || []).push([s.a, s]);
    });
    dist[from] = 0;
    for (;;) {
        var u = null;
        Object.keys(dist).forEach(function (k) { if (!done[k] && (u === null || dist[k] < dist[u])) u = k; });
        if (u === null) return null;
        if (u === to) break;
        done[u] = true;
        (adj[u] || []).forEach(function (e) {
            var d = dist[u] + (e[1].mm > 0 ? e[1].mm : 0) + 1e-6;   // the tiny step prefers fewer branches when lengths are missing
            if (dist[e[0]] === undefined || d < dist[e[0]]) { dist[e[0]] = d; prev[e[0]] = [u, e[1]]; }
        });
    }
    var path = [], at = to;
    while (at !== from) { path.unshift(prev[at][1]); at = prev[at][0]; }
    return path;
}

/** A wire whose far end is in this harness but at no connector or splice: an eyelet, the battery or a device. */
function hlNeedsEnd(w) {
    return w.to.kind === 'terminal' && w.to.terminal !== 'Unterminated';
}

function hlRoundUp(mm, step) {
    return step > 0 ? Math.ceil(mm / step - 1e-9) * step : mm;
}

function harnessLayout(model, wires) {
    var l = model.layout || {}, s = hlSettings(model), points = l.points || [], segs = (l.segments || []).filter(function (x) {
        return x.a !== x.b;
    });
    var byId = {}, byBlock = {}, problems = [], blocks = {};
    model.connectors.concat(model.splices).forEach(function (b) { blocks[b.id] = b; });
    points.forEach(function (p) {
        byId[p.id] = p;
        (p.blocks || []).forEach(function (b) { if (blocks[b]) byBlock[b] = p.id; });
    });
    segs = segs.filter(function (x) { return byId[x.a] && byId[x.b]; });
    var result = { points: points, segments: [], routes: {}, byPoint: byId, byBlock: byBlock, problems: problems, sleeving: [] };
    if (!points.length) return result;
    (l.segments || []).forEach(function (x) {
        if (x.a === x.b && byId[x.a]) problems.push({ severity: 'warning', message: 'A branch starts and ends at ' + byId[x.a].name + ', so it is left out — pick its other end.', segment: x.id });
    });
    var segInfo = {};
    segs.forEach(function (x) { segInfo[x.id] = { segment: x, wires: [], bundle: null, fit: null }; result.segments.push(segInfo[x.id]); });

    function endPoint(end, w, isFrom) {
        if (end.kind === 'pin' || end.kind === 'splice') return byBlock[end.block] || null;
        if (isFrom) return null;
        var p = (l.ends || {})[w.key];
        return p && byId[p] ? p : null;
    }
    function counts(end) { return end.kind === 'pin' || end.kind === 'splice' || end.kind === 'terminal'; }

    var unplaced = {}, unrouted = [], noEndPoint = [];
    wires.forEach(function (w) {
        var a = endPoint(w.from, w, true), b = endPoint(w.to, w, false);
        if (!a && (w.from.kind === 'pin' || w.from.kind === 'splice')) unplaced[w.from.block] = true;
        if (!b && (w.to.kind === 'pin' || w.to.kind === 'splice')) unplaced[w.to.block] = true;
        if (!a || !b) {
            // Eyelets, the battery and devices end in this harness and need a point; wires that leave it (outside) or have no other end
            // are only routed when given one.
            if (a && !b && hlNeedsEnd(w)) noEndPoint.push(w);
            result.routes[w.key] = { problem: 'not placed' };
            return;
        }
        var path = hlPath(segs, a, b);
        if (!path) { unrouted.push(w); result.routes[w.key] = { problem: 'no branch joins ' + byId[a].name + ' and ' + byId[b].name }; return; }
        var mm = 0, missing = [];
        path.forEach(function (x) { if (x.mm > 0) mm += x.mm; else missing.push(x.id); segInfo[x.id].wires.push(w); });
        var cut = null;
        if (!missing.length) {
            cut = (mm + s.endMm * ((counts(w.from) ? 1 : 0) + (counts(w.to) ? 1 : 0))) * (1 + s.servicePct / 100);
            cut = hlRoundUp(cut, s.roundMm);
        }
        result.routes[w.key] = { from: a, to: b, segments: path.map(function (x) { return x.id; }), mm: mm, cutMm: cut, missing: missing };
    });

    // Bundles: a cable counts once (its jacket), whatever share of its conductors runs here.
    var cableOf = {};
    if (typeof harnessCables === 'function') {
        harnessCables(model, wires).cables.forEach(function (c) { c.wires.forEach(function (w) { cableOf[w.key] = c; }); });
    }
    result.segments.forEach(function (si) {
        var ods = [], seen = {}, estimated = 0, items = 0;
        si.wires.forEach(function (w) {
            var c = cableOf[w.key], od;
            if (c) {
                if (seen[c.name]) return;
                seen[c.name] = true;
                od = hlCableOd(model, c);
            } else od = hlWireOd(model, w.wirePn, w.wire);
            ods.push(od.mm); items++;
            if (od.from !== 'table' && od.from !== 'entered') estimated++;
        });
        si.bundle = { mm: hlBundleMm(ods), items: items, estimated: estimated };
        si.fit = hlSleeveFit(si.segment.sleeve, si.bundle.mm, s.marginPct);
    });

    // Problems
    var names = Object.keys(unplaced).sort();
    if (names.length) {
        problems.push({ severity: 'warning', message: names.length + ' connector' + (names.length === 1 ? ' or splice is' : 's or splices are') +
            ' not placed in the layout, so their wires have no route: ' + names.join(', ') + '.', blocks: names });
    }
    if (noEndPoint.length) {
        problems.push({ severity: 'warning', message: noEndPoint.length + ' wire' + (noEndPoint.length === 1 ? ' ends' : 's end') +
            ' at no connector or splice (eyelet, battery…) and ' + (noEndPoint.length === 1 ? 'has' : 'have') + ' no point for that end: ' +
            noEndPoint.slice(0, 8).map(function (w) { return w.from.label + ' → ' + (w.to.label || 'nothing'); }).join(', ') + (noEndPoint.length > 8 ? '…' : '') + '.',
            keys: noEndPoint.map(function (w) { return w.key; }) });
    }
    if (unrouted.length) {
        problems.push({ severity: 'error', message: unrouted.length + ' wire' + (unrouted.length === 1 ? '' : 's') + ' can\'t be routed — no branches join their ends: ' +
            unrouted.slice(0, 8).map(function (w) { return w.from.label + ' → ' + w.to.label; }).join(', ') + (unrouted.length > 8 ? '…' : '') + '.',
            keys: unrouted.map(function (w) { return w.key; }) });
    }
    result.segments.forEach(function (si) {
        var x = si.segment, label = byId[x.a].name + ' – ' + byId[x.b].name;
        if (!(x.mm > 0) && si.wires.length) {
            problems.push({ severity: 'warning', message: 'Branch ' + label + ' has no length, so the ' + si.wires.length + ' wire' +
                (si.wires.length === 1 ? '' : 's') + ' through it have no cut length.', segment: x.id });
        }
        if (!si.wires.length) problems.push({ severity: 'info', message: 'No wire runs along branch ' + label + '.', segment: x.id });
        if (si.fit && si.fit.problem) problems.push({ severity: si.fit.severity, message: 'Branch ' + label + ': ' + si.fit.problem, segment: x.id });
    });
    // Pieces that are not joined, and loops.
    var comp = {}, ncomp = 0;
    points.forEach(function (p) {
        if (comp[p.id] !== undefined) return;
        var stack = [p.id];
        comp[p.id] = ncomp;
        while (stack.length) {
            var u = stack.pop();
            segs.forEach(function (x) {
                var v = x.a === u ? x.b : x.b === u ? x.a : null;
                if (v !== null && comp[v] === undefined) { comp[v] = ncomp; stack.push(v); }
            });
        }
        ncomp++;
    });
    var used = points.filter(function (p) { return (p.blocks || []).some(function (b) { return blocks[b]; }) || segs.some(function (x) { return x.a === p.id || x.b === p.id; }); });
    var pieces = {};
    used.forEach(function (p) { pieces[comp[p.id]] = true; });
    if (Object.keys(pieces).length > 1) {
        problems.push({ severity: 'info', message: 'The layout is in ' + Object.keys(pieces).length + ' pieces that no branch joins.' });
    }
    if (segs.length > points.length - ncomp) {
        problems.push({ severity: 'info', message: 'The branches form a loop; each wire takes the shortest way round it.' });
    }
    result.sleeving = hlSleevingBom(segs, segInfo, s.wastePct);
    return result;
}

/** { recommended, chosen, problem, severity } for a branch's sleeving. */
function hlSleeveFit(sleeve, bundleMm, marginPct) {
    var type = sleeve && sleeve.type, sizes = hlSleeveSizes(type), need = bundleMm * (1 + marginPct / 100);
    var out = { recommended: null, chosen: null, problem: '', severity: '' };
    if (!sizes.length || !(bundleMm > 0)) return out;
    for (var i = 0; i < sizes.length; i++) if (sizes[i].supplied >= need) { out.recommended = sizes[i]; break; }
    var chosen = sizes.filter(function (x) { return x.size === sleeve.size; })[0] || null;
    out.chosen = chosen;
    if (!out.recommended) {
        out.problem = 'the bundle (' + hlFmt(bundleMm, 1) + ' mm) is bigger than the largest ' + type + ' size.';
        out.severity = 'warning';
    } else if (chosen && chosen.supplied < bundleMm) {
        out.problem = type + ' ' + chosen.size + ' (' + hlFmt(chosen.supplied, 1) + ' mm before shrinking) is smaller than the ' + hlFmt(bundleMm, 1) +
            ' mm bundle — use ' + out.recommended.size + '.';
        out.severity = 'error';
    } else if (chosen && chosen.supplied < need) {
        out.problem = type + ' ' + chosen.size + ' leaves less than ' + marginPct + ' % room over the ' + hlFmt(bundleMm, 1) + ' mm bundle — ' +
            out.recommended.size + ' slides on more easily.';
        out.severity = 'warning';
    } else if (chosen && chosen.recovered > bundleMm) {
        out.problem = type + ' ' + chosen.size + ' shrinks only to ' + hlFmt(chosen.recovered, 1) + ' mm, so it stays loose on the ' + hlFmt(bundleMm, 1) +
            ' mm bundle — use ' + out.recommended.size + '.';
        out.severity = 'warning';
    }
    return out;
}

function hlFmt(v, d) {
    return String(Math.round(v * Math.pow(10, d)) / Math.pow(10, d));
}

/** What a branch's sleeve is called on the BOM, or '' for none. "Auto" sizes take the recommended size. */
function hlSleevePart(seg, fit) {
    var sl = seg.sleeve || {}, type = harnessText(sl.type);
    if (!type) return '';
    if (HL_SLEEVES[type]) {
        var size = fit && fit.chosen ? fit.chosen.size : fit && fit.recommended ? fit.recommended.size : '';
        return type + (size ? ' ' + size : ' (size?)');
    }
    return type + (harnessText(sl.size) ? ' ' + harnessText(sl.size) : '');
}

/**
 * Sleeving on the BOM: total length per part and pieces — branches with the same sleeve meeting at a point where only those two
 * branches meet are one piece (a sleeve can't cover a fork).
 */
function hlSleevingBom(segs, segInfo, wastePct) {
    var degree = {}, part = {}, parent = {};
    segs.forEach(function (x) {
        degree[x.a] = (degree[x.a] || 0) + 1; degree[x.b] = (degree[x.b] || 0) + 1;
        part[x.id] = hlSleevePart(x, segInfo[x.id].fit);
        parent[x.id] = x.id;
    });
    function find(id) { while (parent[id] !== id) id = parent[id] = parent[parent[id]]; return id; }
    segs.forEach(function (x) {
        if (!part[x.id]) return;
        segs.forEach(function (y) {
            if (y === x || part[y.id] !== part[x.id]) return;
            var shared = x.a === y.a || x.a === y.b ? x.a : x.b === y.a || x.b === y.b ? x.b : null;
            if (shared !== null && degree[shared] === 2) parent[find(x.id)] = find(y.id);
        });
    });
    var by = {}, list = [];
    segs.forEach(function (x) {
        var p = part[x.id];
        if (!p) return;
        if (!by[p]) { by[p] = { part: p, mm: 0, roots: {}, missing: 0 }; list.push(by[p]); }
        if (x.mm > 0) by[p].mm += x.mm; else by[p].missing++;
        by[p].roots[find(x.id)] = true;
    });
    return list.map(function (x) {
        return { part: x.part, count: Object.keys(x.roots).length, mm: x.mm * (1 + wastePct / 100), missingLengths: x.missing };
    }).sort(function (a, b) { return a.part.localeCompare(b.part); });
}

/** Set each wire's layout length and the length used (entered wins). */
function harnessApplyLayout(model, wires, result) {
    result = result || harnessLayout(model, wires);
    wires.forEach(function (w) {
        var r = result.routes[w.key];
        w.route = r || null;
        w.layoutMm = r && r.cutMm !== null && r.cutMm !== undefined ? r.cutMm : null;
        var entered = parseFloat((model.wireLengths || {})[w.key]);
        if (isFinite(entered) && entered > 0) { w.lengthMm = entered; w.lengthFrom = 'entered'; }
        else if (w.layoutMm !== null) { w.lengthMm = w.layoutMm; w.lengthFrom = 'layout'; }
        else { w.lengthMm = null; w.lengthFrom = null; }
        w.length = w.lengthMm === null ? null : Math.round(w.lengthMm / HB_UNIT_MM[model.lengthUnit || 'mm'] * 1000) / 1000;
    });
    return result;
}

/** Route as text: "ECU – B1 – Engine (3 branches)". */
function hlRouteText(result, route) {
    if (!route || route.problem) return route ? route.problem : '';
    var names = [result.byPoint[route.from].name], at = route.from;
    route.segments.forEach(function (id) {
        var x = result.segments.filter(function (s) { return s.segment.id === id; })[0].segment;
        at = x.a === at ? x.b : x.a;
        names.push(result.byPoint[at].name);
    });
    return names.join(' – ');
}

// ---------------------------------------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------------------------------------

function hlDrawLen(mm) {
    return mm > 0 ? Math.max(60, Math.min(420, 9.5 * Math.sqrt(mm))) : 90;
}

/**
 * Positions for every point: stored x/y when the drawing was moved by hand; otherwise each joined piece is laid out with its
 * longest run across the page and branches off it at an angle, alternating sides.
 */
function hlPositions(model) {
    var l = model.layout || {}, points = l.points || [], segs = (l.segments || []).filter(function (x) { return x.a !== x.b; });
    var pos = {}, adj = {}, ids = {};
    points.forEach(function (p) { ids[p.id] = true; adj[p.id] = []; });
    segs.forEach(function (x) { if (ids[x.a] && ids[x.b]) { adj[x.a].push([x.b, x]); adj[x.b].push([x.a, x]); } });
    if (points.length && points.every(function (p) { return typeof p.x === 'number' && typeof p.y === 'number'; })) {
        points.forEach(function (p) { pos[p.id] = { x: p.x, y: p.y }; });
        return pos;
    }
    var placed = {}, top = 40;
    function farthest(start, block) {
        var dist = {}, prev = {}, stack = [start], best = start;
        dist[start] = 0;
        while (stack.length) {
            var u = stack.pop();
            adj[u].forEach(function (e) {
                if (dist[e[0]] !== undefined || placed[e[0]] || e[0] === block) return;
                dist[e[0]] = dist[u] + hlDrawLen(e[1].mm); prev[e[0]] = u; stack.push(e[0]);
                if (dist[e[0]] > dist[best]) best = e[0];
            });
        }
        var path = [best];
        while (path[0] !== start) path.unshift(prev[path[0]]);
        return path;
    }
    function seg(u, v) { return adj[u].filter(function (e) { return e[0] === v; })[0][1]; }
    function chain(start, angle, block, depth) {
        var path = farthest(start, block);
        var x = pos[start].x, y = pos[start].y;
        placed[start] = true;
        for (var i = 1; i < path.length; i++) {
            var len = hlDrawLen(seg(path[i - 1], path[i]).mm);
            x += Math.cos(angle) * len; y += Math.sin(angle) * len;
            pos[path[i]] = { x: x, y: y }; placed[path[i]] = true;
        }
        var side = 1;
        path.forEach(function (u) {
            var k = 0;
            adj[u].forEach(function (e) {
                if (placed[e[0]]) return;
                var turn = (depth === 0 ? Math.PI / 2 : Math.PI / 3) + (k >> 1) * 0.35;
                var a = angle + side * turn, len = hlDrawLen(e[1].mm);
                pos[e[0]] = { x: pos[u].x + Math.cos(a) * len, y: pos[u].y + Math.sin(a) * len };
                placed[e[0]] = true;
                chain(e[0], a, u, depth + 1);
                side = -side; k++;
            });
        });
    }
    points.forEach(function (p) {
        if (placed[p.id]) return;
        // Start from one end of this piece's longest run.
        var first = farthest(p.id, null), endA = first[first.length - 1], run = farthest(endA, null), endB = run[run.length - 1];
        var order = points.map(function (x) { return x.id; });
        var startId = order.indexOf(endB) < order.indexOf(endA) ? endB : endA;   // the end listed first starts on the left
        pos[startId] = { x: 0, y: 0 };
        var before = Object.keys(pos);
        chain(startId, 0, null, 0);
        var mine = Object.keys(pos).filter(function (k) { return before.indexOf(k) < 0 || k === startId; });
        var minX = Infinity, minY = Infinity, maxY = -Infinity;
        mine.forEach(function (k) { minX = Math.min(minX, pos[k].x); minY = Math.min(minY, pos[k].y); maxY = Math.max(maxY, pos[k].y); });
        mine.forEach(function (k) { pos[k] = { x: pos[k].x - minX + 60, y: pos[k].y - minY + top }; });
        top += maxY - minY + 110;
    });
    return pos;
}

function hlEsc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** opts: { unit, selected: segment id, singleLine } */
function hlDrawSvg(model, result, opts) {
    opts = opts || {};
    var pos = hlPositions(model), unit = opts.unit || model.lengthUnit || 'mm', toUnit = HB_UNIT_MM[unit] || 1;
    var parts = [], labels = [], minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function grow(x, y, w, h) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + (w || 0)); maxY = Math.max(maxY, y + (h || 0)); }
    result.segments.forEach(function (si) {
        var x = si.segment, a = pos[x.a], b = pos[x.b];
        if (!a || !b) return;
        var w = Math.max(2, Math.min(14, 1.5 + si.bundle.mm * 0.9)), bad = si.fit && si.fit.severity === 'error' || !(x.mm > 0) && si.wires.length;
        parts.push('<line class="hl-seg' + (opts.selected === x.id ? ' hl-sel' : '') + (bad ? ' hl-bad' : '') + '" data-segment="' + hlEsc(x.id) + '" x1="' + a.x.toFixed(1) +
            '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) + '" stroke-width="' + w.toFixed(1) + '"><title>' +
            hlEsc(si.wires.length + ' wires') + '</title></line>');
        var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, len = x.mm > 0 ? hlFmt(x.mm / toUnit, unit === 'mm' ? 0 : 2) + ' ' + unit : 'length?';
        var sleeve = hlSleevePart(x, si.fit);
        var text = len + (si.wires.length ? ' · ' + si.wires.length + (si.wires.length === 1 ? ' wire' : ' wires') + ' · Ø' + hlFmt(si.bundle.mm, 1) : '');
        labels.push('<text class="hl-seg-label" x="' + mx.toFixed(1) + '" y="' + (my - w / 2 - 4).toFixed(1) + '" text-anchor="middle">' + hlEsc(text) + '</text>' +
            (sleeve ? '<text class="hl-seg-sleeve" x="' + mx.toFixed(1) + '" y="' + (my + w / 2 + 11).toFixed(1) + '" text-anchor="middle">' + hlEsc(sleeve) + '</text>' : ''));
        grow(mx - 70, my - 20, 140, 36);
    });
    result.points.forEach(function (p) {
        var at = pos[p.id];
        if (!at) return;
        var blocks = p.blocks || [];
        if (!blocks.length) {
            parts.push('<circle class="hl-point" data-point="' + hlEsc(p.id) + '" cx="' + at.x.toFixed(1) + '" cy="' + at.y.toFixed(1) + '" r="5"><title>' + hlEsc(p.name) + '</title></circle>');
            labels.push('<text class="hl-point-label" x="' + (at.x + 8).toFixed(1) + '" y="' + (at.y - 8).toFixed(1) + '">' + hlEsc(p.name) + '</text>');
            grow(at.x - 6, at.y - 20, 90, 26);
            return;
        }
        var lines = [p.name].concat(blocks.filter(function (b) { return b !== p.name; }));
        var w = Math.max.apply(null, lines.map(function (t) { return t.length; })) * 6.6 + 14, h = lines.length * 14 + 8;
        parts.push('<g class="hl-node" data-point="' + hlEsc(p.id) + '"><rect x="' + (at.x - w / 2).toFixed(1) + '" y="' + (at.y - h / 2).toFixed(1) + '" width="' + w.toFixed(1) +
            '" height="' + h + '" rx="4"/>' + lines.map(function (t, i) {
                return '<text x="' + at.x.toFixed(1) + '" y="' + (at.y - h / 2 + 15 + i * 14).toFixed(1) + '" text-anchor="middle"' + (i ? ' class="hl-block"' : ' class="hl-name"') + '>' + hlEsc(t) + '</text>';
            }).join('') + '</g>');
        grow(at.x - w / 2, at.y - h / 2, w, h);
    });
    if (minX === Infinity) { minX = 0; minY = 0; maxX = 300; maxY = 100; }
    var pad = 12, W = maxX - minX + 2 * pad, H = maxY - minY + 2 * pad;
    return '<svg xmlns="http://www.w3.org/2000/svg" class="hl-svg" viewBox="' + (minX - pad).toFixed(0) + ' ' + (minY - pad).toFixed(0) + ' ' + W.toFixed(0) + ' ' + H.toFixed(0) +
        '" width="' + W.toFixed(0) + '" height="' + H.toFixed(0) + '" font-family="sans-serif" font-size="11">' +
        '<style>.hl-seg{stroke:#5b8def;stroke-linecap:round;cursor:pointer}.hl-seg.hl-bad{stroke:#e0a030}.hl-seg.hl-sel{stroke:#ff6b6b}' +
        '.hl-node rect{fill:#1f2630;stroke:#8aa0b8}.hl-node text{fill:#e8edf3}.hl-node .hl-block{fill:#a9b6c4;font-size:10px}.hl-node,.hl-point{cursor:move}' +
        '.hl-point{fill:#8aa0b8}.hl-point-label{fill:#a9b6c4;font-size:10px}.hl-seg-label{fill:#d6dde5}.hl-seg-sleeve{fill:#9fc79a;font-size:10px}' +
        '@media print{.hl-node rect{fill:#fff;stroke:#333}.hl-node text,.hl-seg-label{fill:#000}.hl-node .hl-block,.hl-point-label{fill:#333}.hl-seg-sleeve{fill:#2a6a2a}}</style>' +
        parts.join('') + labels.join('') + '</svg>';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { harnessLayout: harnessLayout, harnessApplyLayout: harnessApplyLayout, hlEnsure: hlEnsure, hlSettings: hlSettings, hlAddPoint: hlAddPoint,
        hlAddSegment: hlAddSegment, hlRemovePoint: hlRemovePoint, hlRemoveSegment: hlRemoveSegment, hlPlaceBlock: hlPlaceBlock, hlPlaceAll: hlPlaceAll,
        hlRenameBlock: hlRenameBlock, hlNeedsEnd: hlNeedsEnd, hlWireOd: hlWireOd, hlCableOd: hlCableOd, hlBundleMm: hlBundleMm, hlSleeveFit: hlSleeveFit, hlSleeveSizes: hlSleeveSizes,
        hlSleevePart: hlSleevePart, hlPath: hlPath, hlRouteText: hlRouteText, hlPositions: hlPositions, hlDrawSvg: hlDrawSvg, HL_SLEEVES: HL_SLEEVES };
}
