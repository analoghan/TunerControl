/**
 * harness/harness-wire.js — Wire size, colour, circuit numbers, load and protection for a harness model (harness-model.js).
 * Needs harness-model.js and harness-build.js (harnessCutList, hbWireKey).
 *
 * Gauge and colour come from what the harness already says, so nothing needs typing twice:
 *   - M22759 part numbers decode themselves: M22759/32-22-9 = 22 AWG, colour code 9 (white). Colour digits follow MIL-STD-681
 *     (0 black … 9 white), base colour first, then stripes; letters after the digits ("9PK") are read as colour abbreviations.
 *   - M27500 cable part numbers give the gauge (M27500-22TG2T14 = 22 AWG); conductor colours aren't in the number.
 *   - The description: "22 AWG White/Blue", "0.5 mm² Red", "18 ga Black".
 * hwSpec(pn, description) → { awg, mm2, area (mm²), gaugeLabel, colors: ['white','blue'], from: 'part' | 'description' | '',
 *                             part: { awg, mm2, colors } | null, desc: { … } | null }
 *
 * Per-wire data (optional) lives in model.wireData = { key: { circuit, load, protection, endPart } }, keyed like model.wireLengths
 * (cut-list keys, harness-build.js):
 *   circuit    — circuit / wire number printed on the marker sleeve ("101", "C12")
 *   load       — continuous current the wire carries, A
 *   protection — fuse or PDM channel limit protecting the wire, A
 *   endPart    — terminal part for a wire that ends at an eyelet, the battery…: "Ring M6 22-18 AWG" (counted on the BOM)
 * model.electrical = { volts (supply, default 13.5), dropLimit (V, default 0.5), ampacity: { awg: A } (overrides) }.
 *
 * harnessWireChecks(model, wires) → [{ severity, where, message, ref: record | null, key }]
 *   part number vs description (gauge, colour), duplicate circuit numbers, and for wires with a load or protection: wire too thin
 *   for the load, protection above what the wire carries, protection too close to the load, voltage drop over the limit.
 * harnessElectrical(model, wires) → [row] for every wire with a load or protection:
 *   { wire, spec, length (m) | null, load, protection, ampacity, dropV, dropPct, suggestAwg, suggestFuse, problems: [{ severity, message }] }
 */

/** MIL-STD-681 colour code digits. */
var HW_DIGIT_COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray', 'white'];
var HW_LETTER_COLORS = { BK: 'black', BN: 'brown', BR: 'brown', RD: 'red', OR: 'orange', OG: 'orange', YL: 'yellow', YE: 'yellow',
    GN: 'green', GR: 'green', BU: 'blue', BL: 'blue', VT: 'violet', VI: 'violet', PU: 'violet', GY: 'gray', WH: 'white', WT: 'white',
    PK: 'pink', TN: 'tan' };
var HW_COLOR_WORDS = { white: 'white', black: 'black', red: 'red', green: 'green', blue: 'blue', gray: 'gray', grey: 'gray',
    yellow: 'yellow', orange: 'orange', brown: 'brown', violet: 'violet', purple: 'violet', pink: 'pink', tan: 'tan' };

/**
 * Continuous current (A) by AWG: typical values for 150 °C wire (M22759/32, /16) in a bundle — a starting point, not a rating.
 * Larger bundles, hot places (engine bay, near the exhaust) and higher altitude need less; change them under "Wire sizes and fuses".
 */
var HW_AMPACITY = { 26: 3, 24: 4, 22: 5, 20: 7.5, 18: 10, 16: 13, 14: 17, 12: 23, 10: 33, 8: 46, 6: 60, 4: 80 };
var HW_AWG_LIST = [26, 24, 22, 20, 18, 16, 14, 12, 10, 8, 6, 4];
/** Blade fuse / common fuse sizes, A. */
var HW_FUSES = [1, 2, 3, 4, 5, 7.5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 125, 150];
var HW_COPPER = 0.01724;   // Ω·mm²/m at 20 °C

/** Cross-section of an AWG size, mm². */
function hwArea(awg) {
    var d = 0.127 * Math.pow(92, (36 - awg) / 39);
    return Math.PI * d * d / 4;
}

/** The AWG size whose area is closest to `mm2`. */
function hwAwgFor(mm2) {
    var best = null, bestD = Infinity;
    for (var n = 0; n <= 30; n++) {
        var d = Math.abs(Math.log(hwArea(n) / mm2));
        if (d < bestD) { bestD = d; best = n; }
    }
    return best;
}

function hwColorWord(w) {
    return HW_COLOR_WORDS[String(w).toLowerCase()] || null;
}

/** { awg, mm2, colors } from a part number, or null when it isn't one we can read. */
function hwFromPart(pn) {
    var t = harnessText(pn).replace(/\s+/g, '').toUpperCase(), m;
    if ((m = t.match(/^M22759[\/\-]?(\d+)-(\d{1,2})-(\d{1,3})([A-Z]{2})?$/))) {
        var colors = m[3].split('').map(function (d) { return HW_DIGIT_COLORS[+d]; });
        if (m[4] && HW_LETTER_COLORS[m[4]]) colors.push(HW_LETTER_COLORS[m[4]]);
        return { awg: +m[2], mm2: null, colors: colors };
    }
    if ((m = t.match(/^M27500[\/\-]?(\d{2})[A-Z]{2}\d[A-Z]/))) return { awg: +m[1], mm2: null, colors: [] };
    return null;
}

/** { awg, mm2, colors } from a description, or null when it names neither a size nor a colour. */
function hwFromDescription(desc) {
    var d = harnessText(desc), lower = d.toLowerCase();
    if (!d || /^(shield|drain|braid)/.test(lower)) return null;
    var awg = null, mm2 = null, m = lower.match(/(\d+(?:\.\d+)?)\s*(awg|aw|ga|gauge|mm2|mm²|sq)(?![a-z])/);
    if (m) { if (/^(mm|sq)/.test(m[2])) mm2 = parseFloat(m[1]); else awg = parseFloat(m[1]); }
    var words = lower.replace(/\(.*?\)/g, ' ').replace(/(\d+(?:\.\d+)?)\s*(awg|aw|ga|gauge|mm2|mm²|sq)(?![a-z])/, ' ');
    var colors = words.split(/[\/\-\s,]+/).map(hwColorWord).filter(Boolean);
    if (awg === null && mm2 === null && !colors.length) return null;
    return { awg: awg, mm2: mm2, colors: colors };
}

function hwSpec(pn, desc) {
    var part = hwFromPart(pn), text = hwFromDescription(desc);
    var size = part && (part.awg !== null || part.mm2 !== null) ? part : text && (text.awg !== null || text.mm2 !== null) ? text : null;
    var colors = part && part.colors.length ? part.colors : text ? text.colors : [];
    var out = { awg: null, mm2: null, area: null, gaugeLabel: '', colors: colors, from: size === part && part ? 'part' : size ? 'description' : '',
                part: part, desc: text };
    if (size) {
        out.awg = size.awg; out.mm2 = size.mm2;
        out.area = size.awg !== null ? hwArea(size.awg) : size.mm2;
        out.gaugeLabel = size.awg !== null ? size.awg + ' AWG' : size.mm2 + ' mm²';
    }
    return out;
}

/** Ampacity table in use: the defaults with the harness's overrides. */
function hwAmpacityTable(model) {
    var t = {}, over = (model.electrical && model.electrical.ampacity) || {};
    HW_AWG_LIST.forEach(function (n) { var v = parseFloat(over[n]); t[n] = isFinite(v) && v > 0 ? v : HW_AMPACITY[n]; });
    return t;
}

/** Continuous current for a wire size (mm²), interpolated in the table by area; null when unknown. */
function hwAmpacity(model, spec) {
    if (!spec || !spec.area) return null;
    var table = hwAmpacityTable(model), pts = HW_AWG_LIST.map(function (n) { return [hwArea(n), table[n]]; });
    if (spec.awg !== null && table[spec.awg]) return table[spec.awg];
    var a = spec.area;
    if (a <= pts[0][0]) return pts[0][1] * a / pts[0][0];
    for (var i = 1; i < pts.length; i++) {
        if (a <= pts[i][0]) {
            var k = (Math.log(a) - Math.log(pts[i - 1][0])) / (Math.log(pts[i][0]) - Math.log(pts[i - 1][0]));
            return Math.round((pts[i - 1][1] + k * (pts[i][1] - pts[i - 1][1])) * 10) / 10;
        }
    }
    return pts[pts.length - 1][1];
}

function hwNumber(v) {
    var n = parseFloat(v);
    return isFinite(n) && n > 0 ? n : null;
}

/** Settings with defaults. */
function hwSettings(model) {
    var e = model.electrical || {};
    return { volts: hwNumber(e.volts) || 13.5, dropLimit: hwNumber(e.dropLimit) || 0.5 };
}

/** A wire's stored data ({} when none). */
function harnessWireData(model, key) {
    return (model.wireData && model.wireData[key]) || {};
}

/** Set one field of a wire's data; blank clears it, and an empty entry is dropped. */
function harnessSetWireData(model, key, field, value) {
    var all = model.wireData = model.wireData || {}, d = all[key] = all[key] || {}, v = harnessText(value);
    if (field === 'load' || field === 'protection') { var n = hwNumber(v); if (n === null) delete d[field]; else d[field] = n; }
    else if (v) d[field] = v; else delete d[field];
    if (!Object.keys(d).length) delete all[key];
}

/** Set a harness-wide electrical setting (volts, dropLimit) or an ampacity override (field 'awg:22'). */
function harnessSetElectrical(model, field, value) {
    var e = model.electrical = model.electrical || {}, n = hwNumber(value);
    if (field.indexOf('awg:') === 0) {
        var awg = field.slice(4), amp = e.ampacity = e.ampacity || {};
        if (n === null || n === HW_AMPACITY[awg]) delete amp[awg]; else amp[awg] = n;
        if (!Object.keys(amp).length) delete e.ampacity;
    } else if (n === null) delete e[field]; else e[field] = n;
    if (!Object.keys(e).length) delete model.electrical;
}

/**
 * Give every wire without a circuit number the next free number, in cut-list order (wires as listed). Numbers continue from the
 * highest number already used; `start` is used when none is. Returns how many were numbered.
 */
function harnessNumberWires(model, wires, start) {
    var top = 0, count = 0;
    wires.forEach(function (w) {
        var m = harnessText(harnessWireData(model, w.key).circuit).match(/^\D*(\d+)$/);
        if (m) top = Math.max(top, +m[1]);
    });
    var next = top ? top + 1 : (parseInt(start, 10) || 1);
    wires.forEach(function (w) {
        if (harnessText(harnessWireData(model, w.key).circuit)) return;
        harnessSetWireData(model, w.key, 'circuit', String(next++));
        count++;
    });
    return count;
}

/** Smallest standard fuse ≥ 125 % of the load that the wire can carry, or null. */
function hwSuggestFuse(load, ampacity) {
    for (var i = 0; i < HW_FUSES.length; i++) {
        if (HW_FUSES[i] >= load * 1.25 - 1e-9) return ampacity === null || HW_FUSES[i] <= ampacity ? HW_FUSES[i] : null;
    }
    return null;
}

/** Thinnest AWG that carries `amps` and, over `metres`, drops no more than `dropLimit` volts at `load`. */
function hwSuggestAwg(model, amps, load, metres, dropLimit) {
    var table = hwAmpacityTable(model);
    for (var i = 0; i < HW_AWG_LIST.length; i++) {
        var n = HW_AWG_LIST[i];
        if (table[n] < amps) continue;
        if (metres && load && load * metres * HW_COPPER / hwArea(n) > dropLimit) continue;
        return n;
    }
    return null;
}

function hwFmt(v, digits) {
    return String(Math.round(v * Math.pow(10, digits)) / Math.pow(10, digits));
}

function harnessElectrical(model, wires) {
    var s = hwSettings(model), out = [];
    wires.forEach(function (w) {
        var d = harnessWireData(model, w.key), load = hwNumber(d.load), prot = hwNumber(d.protection);
        if (load === null && prot === null) return;
        var spec = hwSpec(w.wirePn, w.wire), amp = hwAmpacity(model, spec), mm = parseFloat((model.wireLengths || {})[w.key]);
        var metres = isFinite(mm) && mm > 0 ? mm / 1000 : null;
        var row = { wire: w, spec: spec, length: metres, load: load, protection: prot, ampacity: amp, dropV: null, dropPct: null,
                    suggestAwg: null, suggestFuse: null, problems: [] };
        function problem(sev, msg) { row.problems.push({ severity: sev, message: msg }); }
        if (load !== null && spec.area && metres !== null) {
            row.dropV = load * metres * HW_COPPER / spec.area;
            row.dropPct = row.dropV / s.volts * 100;
        }
        var need = Math.max(load || 0, prot || 0);
        if (!spec.area) {
            problem('warning', 'The wire size is unknown, so its load and protection can\'t be checked — give the gauge in the description (e.g. "18 AWG Red").');
        } else {
            if (load !== null && load > amp) {
                row.suggestAwg = hwSuggestAwg(model, need, load, metres, s.dropLimit);
                problem('error', spec.gaugeLabel + ' carries about ' + hwFmt(amp, 1) + ' A; the load is ' + hwFmt(load, 1) + ' A' +
                    (row.suggestAwg !== null ? ' — use ' + row.suggestAwg + ' AWG or larger.' : '.'));
            } else if (prot !== null && prot > amp) {
                row.suggestAwg = hwSuggestAwg(model, prot, load, metres, s.dropLimit);
                problem('error', 'Protected at ' + hwFmt(prot, 1) + ' A, but ' + spec.gaugeLabel + ' carries about ' + hwFmt(amp, 1) +
                    ' A: a fault can overheat the wire before the fuse opens. ' +
                    (load !== null && hwSuggestFuse(load, amp) ? 'Use a ' + hwSuggestFuse(load, amp) + ' A fuse or ' : 'Use ') +
                    (row.suggestAwg !== null ? row.suggestAwg + ' AWG wire.' : 'heavier wire.'));
            }
            if (row.dropV !== null && row.dropV > s.dropLimit) {
                var better = hwSuggestAwg(model, need, load, metres, s.dropLimit);
                problem('warning', 'Drops ' + hwFmt(row.dropV, 2) + ' V (' + hwFmt(row.dropPct, 1) + ' % of ' + hwFmt(s.volts, 1) + ' V) over ' +
                    hwFmt(metres, 2) + ' m at ' + hwFmt(load, 1) + ' A, above the ' + hwFmt(s.dropLimit, 2) + ' V limit' +
                    (better !== null ? ' — ' + better + ' AWG keeps it under.' : '.'));
                if (row.suggestAwg === null) row.suggestAwg = better;
            }
        }
        if (load !== null && prot === null) {
            row.suggestFuse = hwSuggestFuse(load, amp);
        } else if (load !== null && prot !== null && prot < load * 1.25 - 1e-9) {
            row.suggestFuse = hwSuggestFuse(load, amp);
            problem('warning', 'Protection ' + hwFmt(prot, 1) + ' A is less than 125 % of the ' + hwFmt(load, 1) + ' A load, so it may open in normal use' +
                (row.suggestFuse ? ' — ' + row.suggestFuse + ' A suits the load and the wire.' : '.'));
        }
        out.push(row);
    });
    return out;
}

/** Same colours in the same order (base colour first, then stripes). */
function hwSameColors(a, b) {
    return a.length === b.length && a.every(function (c, i) { return c === b[i]; });
}

function harnessWireChecks(model, wires) {
    var issues = [];
    function add(severity, where, message, ref, key) { issues.push({ severity: severity, where: where, message: message, ref: ref || null, key: key || null }); }
    function rowChecks(rec, where) {
        var part = hwFromPart(rec.wirePn), text = hwFromDescription(rec.wire);
        if (!part || !text) return;
        if (part.awg !== null && text.awg !== null && part.awg !== text.awg) {
            add('warning', where, 'Part number ' + harnessText(rec.wirePn) + ' is ' + part.awg + ' AWG, but the description says ' + text.awg + ' AWG.', rec);
        } else if (part.awg !== null && text.mm2 !== null && hwAwgFor(text.mm2) !== part.awg && Math.abs(hwArea(part.awg) / text.mm2 - 1) > 0.35) {
            add('warning', where, 'Part number ' + harnessText(rec.wirePn) + ' is ' + part.awg + ' AWG, but the description says ' + text.mm2 + ' mm².', rec);
        }
        if (part.colors.length && text.colors.length && !hwSameColors(part.colors, text.colors)) {
            add('warning', where, 'Part number ' + harnessText(rec.wirePn) + ' is ' + part.colors.join('/') + ', but the description says ' +
                text.colors.join('/') + '.', rec);
        }
    }
    model.connectors.forEach(function (c) {
        c.pins.forEach(function (p) { if (harnessHasWire(p)) rowChecks(p, harnessEndpointName(c.id, p.cavity)); });
    });
    model.splices.forEach(function (s) {
        s.wires.forEach(function (w) { if (harnessHasWire(w)) rowChecks(w, s.id); });
    });

    var byCircuit = {};
    wires.forEach(function (w) {
        var c = harnessText(harnessWireData(model, w.key).circuit);
        if (c) (byCircuit[c.toLowerCase()] = byCircuit[c.toLowerCase()] || []).push(w);
    });
    Object.keys(byCircuit).forEach(function (k) {
        var list = byCircuit[k];
        if (list.length < 2) return;
        list.forEach(function (w, i) {
            var others = list.filter(function (x) { return x !== w; }).map(function (x) { return x.from.label + ' → ' + (x.to.label || '—'); });
            add('error', w.from.label, 'Circuit number ' + harnessText(harnessWireData(model, w.key).circuit) + ' is also used by ' + others.join(', ') + '.',
                w.rows[0], w.key);
        });
    });

    harnessElectrical(model, wires).forEach(function (r) {
        r.problems.forEach(function (p) { add(p.severity, r.wire.from.label, p.message, r.wire.rows[0], r.wire.key); });
    });
    return issues;
}

/** Point wire data at a connector's new name (keys use "CONNECTOR.CAVITY"), like harnessRenameLengths. */
function harnessRenameWireData(model, oldId, newId) {
    var data = model.wireData;
    if (!data) return;
    Object.keys(data).forEach(function (k) {
        var parts = k.split('||').map(function (p) { return p.indexOf(oldId + '.') === 0 ? newId + p.slice(oldId.length) : p === oldId ? newId : p; });
        var nk = hbWireKey(parts[0], parts[1]);
        if (nk !== k) { data[nk] = data[k]; delete data[k]; }
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { hwSpec: hwSpec, hwFromPart: hwFromPart, hwFromDescription: hwFromDescription, hwArea: hwArea, hwAmpacity: hwAmpacity,
        hwSuggestFuse: hwSuggestFuse, harnessWireData: harnessWireData, harnessSetWireData: harnessSetWireData,
        harnessSetElectrical: harnessSetElectrical, harnessNumberWires: harnessNumberWires, harnessElectrical: harnessElectrical,
        harnessWireChecks: harnessWireChecks, harnessRenameWireData: harnessRenameWireData, HW_AMPACITY: HW_AMPACITY, HW_AWG_LIST: HW_AWG_LIST };
}
