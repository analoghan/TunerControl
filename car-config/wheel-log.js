/**
 * car-config/wheel-log.js — Checks the wheel against a log: for each wheel control that reaches the M1, finds the logged channel of
 * the M1 function it drives (Driver Switch 5, Driver Cruise On Switch, Launch Switch…) and counts the times it switched on.
 * Needs log-viewer/log-file.js (lvChannel) and lib/ld-parser.js.
 *
 *   wlCheck(result, log) → { rows: [{ control, slot, output, channel, candidates, presses, onSeconds, firstAt, status }], missing: [names] }
 *     result = ccAnalyze(); log = lvOpenLog(); status 'seen' (switched on at least once), 'never' (logged, never on), 'not logged'
 *   M1 channel names are the group names with spaces (Driver.Switch 5 → "Driver Switch 5"); a channel that starts with one of
 *   those names (e.g. "Driver Switch 5 State") counts too.
 *
 * Counts episodes, not samples: one press = the value leaving its resting value (the first sample's) and coming back.
 */

function wlNorm(name) { return String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }

/** Candidate channel names for a wheel row: the M1 groups its FIRMWARE channel feeds, and the switch functions that use them. */
function wlCandidates(row) {
    var out = [];
    // A counter switch's second input (Driver.Counter Switch 2.Input 2) is logged as the switch.
    function push(g) { var n = g.replace(/\.Input \d+$/, '').replace(/\./g, ' '); if (out.indexOf(n) < 0) out.push(n); }
    row.consumers.forEach(function (c) {
        if (!c.reader || c.reader.dev !== 'm1' || !c.path.ok) return;
        (c.reader.ref.readers || []).forEach(function (r) {
            push(r.group);
            r.usedBy.forEach(function (u) { if (/switch/i.test(u)) push(u); });
        });
    });
    return out;
}

function wlFindChannel(log, candidates) {
    var names = log.channels.map(function (c) { return wlNorm(c.name); });
    for (var k = 0; k < candidates.length; k++) {
        var want = wlNorm(candidates[k]);
        for (var i = 0; i < names.length; i++) if (names[i] === want) return i;
        for (i = 0; i < names.length; i++) if (names[i].indexOf(want + ' ') === 0) return i;
    }
    return -1;
}

/** Episodes away from the resting value: { count, onSeconds, firstAt } at the channel's own rate. */
function wlEpisodes(values, freq) {
    var rest = values.length ? values[0] : 0, on = false, count = 0, onSamples = 0, firstAt = null;
    for (var i = 0; i < values.length; i++) {
        var v = values[i], active = isFinite(v) && Math.abs(v - rest) > 1e-6;
        if (active) { onSamples++; if (!on) { count++; if (firstAt === null) firstAt = i / freq; } }
        on = active;
    }
    return { count: count, onSeconds: onSamples / freq, firstAt: firstAt, rest: rest };
}

function wlCheck(result, log) {
    var rows = [], missing = [];
    result.wheel.forEach(function (row) {
        if (!row.output) return;
        var cands = wlCandidates(row);
        if (!cands.length) return;
        var i = wlFindChannel(log, cands), r = { control: row.control.label, slot: row.slot, output: row.output.name, candidates: cands, channel: null,
                                                  presses: 0, onSeconds: 0, firstAt: null, status: 'not logged' };
        if (i >= 0) {
            var ch = log.channels[i], ep = wlEpisodes(lvChannel(log, i), ch.freq || log.baseFreq);
            r.channel = ch.name; r.presses = ep.count; r.onSeconds = ep.onSeconds; r.firstAt = ep.firstAt; r.rest = ep.rest;
            r.status = ep.count ? 'seen' : 'never';
        } else if (missing.indexOf(cands[0]) < 0) missing.push(cands[0]);
        rows.push(r);
    });
    return { rows: rows, missing: missing };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { wlCheck: wlCheck, wlEpisodes: wlEpisodes, wlCandidates: wlCandidates };
