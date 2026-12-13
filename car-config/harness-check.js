/**
 * car-config/harness-check.js — The Harness Builder's CAN networks (harness/harness-can.js) against Car Config: which side of the
 * CANisolator each device is wired to, the bus speeds, and the isolator's terminators.
 * Needs harness/harness-can.js (canSegments, canHubGroups, canHub, canIsIsolator, canBitrate), car-check.js (ccKbit, ccRateText).
 *
 *   hcCheck(systems, { result, isolator, raw }) → { system, network, sides: [{ side, devices: [name], terminations }], rows, findings }
 *     systems  = hsListSystems() records (with canNetworks); the first network holding both sides of a CANisolator is used
 *     result   = ccAnalyze(); isolator = icParse(); raw = the isolator file's settings (term per connector, swap)
 *     rows     = [{ dev, label, harness: device name or null, harnessSide, carSide, level, note }]
 *
 * Harness hubs are the isolator's connectors: side 'A' = port 1A (connector 0), 'B' = ports 1B–5B (connector 1). With "swap buses"
 * on, connector 0 is bus B in the settings, so the settings' bus = connector XOR swap. Onboard terminators are set per connector.
 */

var HC_DEVICES = [
    { dev: 'm1', label: 'M1', re: /\bM1\d{2}\b|\bM1\b|motec/i },
    { dev: 'zestek', label: 'Zestek wheel', re: /zestek|steering wheel/i },
    { dev: 'dash', label: 'Dash LCD', re: /\blcd\b|gauge board|ultimate gauge/i }
];

function hcFindNetwork(systems) {
    for (var i = 0; i < (systems || []).length; i++) {
        var nets = systems[i].canNetworks || [];
        for (var j = 0; j < nets.length; j++) {
            var n = nets[j], iso = n.hubs.filter(canIsIsolator);
            if (iso.some(function (h) { return h.side === 'A'; }) && iso.some(function (h) { return h.side === 'B'; })) return { system: systems[i], net: n };
        }
    }
    return null;
}

function hcCheck(systems, opts) {
    var out = { system: null, network: null, sides: [], rows: [], findings: [] };
    var found = hcFindNetwork(systems);
    if (!found) return out;
    var net = found.net, res = opts.result, iso = opts.isolator || null, raw = opts.raw || {};
    out.system = found.system.name; out.network = net.name;
    function add(level, title, text) { out.findings.push({ level: level, title: title, text: text || '', ids: [] }); }
    var swap = raw.swap ? 1 : 0;
    function busOf(connectorSide) { var ch = connectorSide === 'A' ? 0 : 1; return (ch ^ swap) ? 'B' : 'A'; }

    // Each isolator side's segment: the hubs wired to it, and the devices and terminators on them.
    var groups = canHubGroups(net), sideOfHub = {};
    net.hubs.filter(canIsIsolator).forEach(function (h) {
        var g = groups.filter(function (x) { return x.indexOf(h.id) >= 0; })[0] || [h.id];
        g.forEach(function (id) { sideOfHub[id] = h.side; });
        var devs = net.devices.filter(function (d) { return g.indexOf(d.hub) >= 0; });
        var n = devs.filter(function (d) { return d.termination; }).length + net.terminators.filter(function (t) { return g.indexOf(t.hub) >= 0; }).length + (h.termination ? 1 : 0);
        out.sides.push({ connector: h.side, bus: busOf(h.side), hub: h, devices: devs.map(function (d) { return d.name; }), terminations: n });
    });

    // Devices: which side Car Config puts them on, which side the harness wires them to.
    if (res) HC_DEVICES.forEach(function (D) {
        var carSide = res.sides[D.dev];
        var hits = net.devices.filter(function (d) { return D.re.test(d.name) && sideOfHub[d.hub]; });
        var row = { dev: D.dev, label: D.label, harness: hits.length ? hits.map(function (d) { return d.name; }).join(', ') : null, harnessSide: null, carSide: carSide, level: 'ok', note: '' };
        if (!hits.length) { row.level = 'none'; row.note = 'not in the harness network (named ' + D.re.source.replace(/\\b/g, '').replace(/\|/g, ' / ') + ')'; out.rows.push(row); return; }
        var busSides = hits.map(function (d) { return busOf(sideOfHub[d.hub]); }).filter(function (s, i, a) { return a.indexOf(s) === i; });
        row.harnessSide = busSides.join(' and ');
        if (busSides.length > 1) { row.level = 'warn'; row.note = 'on both sides in the harness'; }
        else if (busSides[0] !== carSide) {
            row.level = 'bad';
            row.note = 'the harness wires it to bus ' + busSides[0] + '; Car Config has it on bus ' + carSide;
            add('bad', D.label + ': the harness and Car Config disagree on its bus',
                'The harness wires “' + hits[0].name + '” to the isolator’s ' + (sideOfHub[hits[0].hub] === 'A' ? 'port 1A' : 'ports 1B–5B') + ' (bus ' + busSides[0] +
                (swap ? ', with swap buses on' : '') + '); Car Config treats it as on bus ' + carSide +
                (res.sidesInferred ? ' (worked out from the routes)' : ' (set by hand)') + '. One of them is wrong: check the car, then fix the harness or the sides.');
        }
        out.rows.push(row);
    });

    // Speeds: the network's (or each device's) bit rate against the isolator's per bus.
    if (iso) out.sides.forEach(function (s) {
        var isoKbit = ccKbit(iso.bitRates[s.bus === 'A' ? 0 : 1]);
        var devs = net.devices.filter(function (d) { return s.devices.indexOf(d.name) >= 0; });
        var wrong = devs.filter(function (d) {
            var k = canBitrate(d.bitrate || net.bitrate);
            return k && isoKbit && k !== isoKbit;
        });
        if (wrong.length) add('bad', 'Harness speeds differ from the isolator’s bus ' + s.bus,
            'The isolator runs bus ' + s.bus + ' at ' + ccRateText(isoKbit) + '; the harness has ' +
            wrong.map(function (d) { return d.name + ' at ' + ccRateText(canBitrate(d.bitrate || net.bitrate)); }).join(', ') + '.');
    });

    // Onboard terminators: harness hub flag against the settings (per connector), and two terminations per bus.
    out.sides.forEach(function (s) {
        var ch = s.connector === 'A' ? 0 : 1;
        if (Array.isArray(raw.term)) {
            var set = !!raw.term[ch], drawn = !!s.hub.termination;
            if (set !== drawn) add('warn', 'Isolator terminator on ' + (ch ? 'ports 1B–5B' : 'port 1A') + ': the harness says ' + (drawn ? 'on' : 'off') + ', the settings ' + (set ? 'on' : 'off'),
                'The settings switch the onboard 120 Ω ' + (set ? 'on' : 'off') + ' for that connector (bus ' + s.bus + '). Make them agree with where the isolator sits on the bus.');
        }
        if (s.terminations !== 2) add('warn', 'Bus ' + s.bus + ' has ' + s.terminations + ' termination' + (s.terminations === 1 ? '' : 's') + ' in the harness',
            'A CAN bus needs 120 Ω at each of its two ends (60 Ω measured between CAN-H and CAN-L with the power off). ' +
            'Devices on it in the harness: ' + (s.devices.join(', ') || 'none') + '. If a module not drawn terminates it, add it to the harness.');
    });
    return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { hcCheck: hcCheck };
