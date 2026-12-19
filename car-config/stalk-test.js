/**
 * car-config/stalk-test.js — Work the wiper stalk and light switch and see the BCM report each position, through the CANisolator config
 * tool's frame monitor (live-link.js). Also measures the link the PDM relies on: gaps between 0x6F0 frames and skipped alive counts.
 * Needs can-bits.js, dbc-read.js, live-link.js (llBytes), pdm-config.js (optional: which wiper input each signal drives).
 *
 *   stPlan(result, bcm, pdm) → { where, frames: [bcm frame], filters, drives: { signal: 'AstonWipers slow' } } | null
 *     where = the monitor's receive code for the BCM's bus (1 A, 2 B); null when the BCM's frames are not in the map
 *   stNew(plan) → test;  stFeed(test, frames, lost) adds monitor frames [[t (s), where, id, ext, data]];  stReport(test) → { items, health, … }
 *   items  = [{ key, label, done, note, drives }]   one per stalk position / switch state to try
 *   health = [{ level, text }]                      frame gaps, alive counter, faults seen
 */

var ST_FAILSAFE_MS = 100;    // the BCM wiring guide's PDM failsafe: no frame for 100 ms

var ST_ITEMS = [
    ['mode0', 'Off', 'Wiper_Mode'], ['mode1', 'Intermittent', 'Stalk_Int'], ['mode2', 'Slow', 'Stalk_Slow'], ['mode3', 'Fast', 'Stalk_Fast'],
    ['flick', 'Flick (single wipe)', 'Stalk_Flick'], ['wash', 'Wash', 'Stalk_Wash'], ['park', 'Park switch changes while wiping', 'Motor_Parked'],
    ['steps', 'Intermittent knob: every detent', 'Int_Step'], ['lights', 'Lights on and off (Dim_Request)', 'Dim_Request']
];

function stPlan(result, bcm, pdm) {
    if (!result || !bcm) return null;
    var side = result.sides && result.sides.bcm || 'A';
    var where = side === 'B' ? 2 : 1;
    var frames = bcm.frames.filter(function (f) { return f.id === 0x6F0 || f.id === 0x6F1; });
    if (!frames.length) return null;
    var drives = {};
    if (pdm) pdm.wipers.forEach(function (w) {
        PD_WIPER_SOURCES.forEach(function (s) {
            var src = w.sources[s[0]];
            if (src && src.can && src.can.id === 0x6F0) drives[src.can.signal] = (drives[src.can.signal] ? drives[src.can.signal] + ', ' : '') + w.name + ' ' + s[2].toLowerCase();
        });
    });
    var ids = frames.map(function (f) { return f.id; });
    return { where: where, side: side, frames: frames, drives: drives,
             filters: [{ where: where, ext: 0, first: Math.min.apply(null, ids), last: Math.max.apply(null, ids) }] };
}

function stNew(plan) {
    return { plan: plan, frames: 0, lost: 0, t0: null, last: 0, modes: {}, steps: {}, flicks: 0, washes: 0, parks: 0, parksWiping: 0,
             dimOn: false, dimOff: false, prev: {}, lastT: {}, maxGap: {}, gaps: {}, aliveSkips: 0, aliveFrames: 0, faults: {}, stalkFault: 0 };
}

function stFeed(test, frames, lost) {
    test.lost += lost || 0;
    (frames || []).forEach(function (f) {
        var t = f[0], where = f[1], id = f[2], ext = !!f[3];
        if (where !== test.plan.where || ext) return;
        var def = test.plan.frames.filter(function (x) { return x.id === id; })[0];
        if (!def) return;
        var bytes = llBytes(f[4]), v = {};
        def.signals.forEach(function (sg) { v[sg.name] = dbcValue(sg, bytes); });
        if (test.t0 === null) test.t0 = t;
        test.last = t;
        test.frames++;
        if (test.lastT[id] !== undefined) {
            var gap = (t - test.lastT[id]) * 1000;
            if (!test.maxGap[id] || gap > test.maxGap[id]) test.maxGap[id] = gap;
            if (gap > ST_FAILSAFE_MS) test.gaps[id] = (test.gaps[id] || 0) + 1;
        }
        test.lastT[id] = t;
        var p = test.prev[id];
        if (id === 0x6F0) {
            test.modes[v.Wiper_Mode] = true;
            if (v.Wiper_Mode === 1) test.steps[v.Int_Step] = true;
            if (p && !p.Stalk_Flick && v.Stalk_Flick) test.flicks++;
            if (p && !p.Stalk_Wash && v.Stalk_Wash) test.washes++;
            if (p && p.Motor_Parked !== v.Motor_Parked) { test.parks++; if (v.Wiper_Mode || v.Stalk_Flick || v.Stalk_Wash) test.parksWiping++; }
            if (p && p.Alive_Counter !== null && v.Alive_Counter !== null) {
                test.aliveFrames++;
                if (v.Alive_Counter !== (p.Alive_Counter + 1) % 16) test.aliveSkips++;
            }
            if (v.Fault_Code) test.faults[v.Fault_Code] = (test.faults[v.Fault_Code] || 0) + 1;
            if (v.Stalk_Fault) test.stalkFault++;
        } else if (id === 0x6F1) {
            if (v.Dim_Request) test.dimOn = true; else test.dimOff = true;
        }
        test.prev[id] = v;
    });
}

function stReport(test) {
    var plan = test.plan, items = [];
    var f0 = plan.frames.filter(function (f) { return f.id === 0x6F0; })[0];
    var seen0 = test.prev[0x6F0] !== undefined, seen1 = test.prev[0x6F1] !== undefined;
    ST_ITEMS.forEach(function (it) {
        var key = it[0], done = false, note = '';
        if (/^mode/.test(key)) { done = !!test.modes[+key.slice(4)]; note = done ? 'seen' : ''; }
        else if (key === 'flick') { done = test.flicks > 0; note = done ? test.flicks + '×' : ''; }
        else if (key === 'wash') { done = test.washes > 0; note = done ? test.washes + '×' : ''; }
        else if (key === 'park') { done = test.parksWiping > 0; note = test.parks ? test.parks + ' change' + (test.parks === 1 ? '' : 's') + (test.parksWiping ? '' : ' (none while wiping)') : ''; }
        else if (key === 'steps') {
            var s = Object.keys(test.steps).map(Number).sort(function (a, b) { return a - b; });
            done = s.length > 1;
            note = s.length ? 'steps ' + s.join(', ') : '';
        } else if (key === 'lights') { done = test.dimOn && test.dimOff; note = test.dimOn || test.dimOff ? (test.dimOn ? 'on' : '') + (test.dimOn && test.dimOff ? ' and ' : '') + (test.dimOff ? 'off' : '') : ''; }
        if (!note && !(key === 'lights' ? seen1 : seen0)) note = 'no ' + (key === 'lights' ? '0x6F1' : '0x6F0') + ' frames yet';
        items.push({ key: key, label: it[1], done: done, note: note, drives: plan.drives[it[2]] || '' });
    });
    var health = [];
    [0x6F0, 0x6F1].forEach(function (id) {
        if (test.maxGap[id] === undefined) return;
        var def = plan.frames.filter(function (f) { return f.id === id; })[0], period = def && def.periodMs;
        var limit = id === 0x6F0 ? ST_FAILSAFE_MS : (period || 100) * 3;
        var level = test.maxGap[id] > limit ? 'warn' : 'ok';
        health.push({ level: level, text: cbId(id) + ': longest gap ' + test.maxGap[id].toFixed(0) + ' ms' + (period ? ' (sent every ' + period + ' ms)' : '') +
            (test.gaps[id] && id === 0x6F0 ? ', ' + test.gaps[id] + ' gap' + (test.gaps[id] === 1 ? '' : 's') + ' over the ' + ST_FAILSAFE_MS + ' ms failsafe' : '') });
    });
    if (test.aliveFrames) health.push({ level: test.aliveSkips ? 'warn' : 'ok', text: 'Alive counter: ' + (test.aliveSkips ? test.aliveSkips + ' skip' + (test.aliveSkips === 1 ? '' : 's') + ' in ' + test.aliveFrames + ' frames (frames lost on the bus or by the monitor)' : 'steps by one in all ' + test.aliveFrames + ' frames') });
    var fc = Object.keys(test.faults);
    if (fc.length || test.stalkFault) {
        var sg = f0 ? f0.signals.filter(function (x) { return x.name === 'Fault_Code'; })[0] : null;
        health.push({ level: 'warn', text: 'Faults reported: ' + (fc.map(function (c) { return c + (sg && sg.values && sg.values[c] ? ' ' + sg.values[c] : '') + ' (' + test.faults[c] + ' frames)'; }).join(', ') || 'Stalk_Fault set (' + test.stalkFault + ' frames)') });
    }
    return { items: items, health: health, frames: test.frames, lost: test.lost, seconds: test.t0 === null ? 0 : test.last - test.t0,
             done: items.filter(function (x) { return x.done; }).length };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { stPlan: stPlan, stNew: stNew, stFeed: stFeed, stReport: stReport };
