/**
 * harness/harness-can.js — CAN data networks of a harness system: devices, hubs, terminators, checks and diagrams.
 *
 * A system keeps canNetworks: [network] next to its harnesses (harness-store.js saves them with the system).
 *   network:    { id, name, bitrate (kbit/s, '' = not set), notes, hubs, hubLinks, devices, terminators, feeds, powerLinks }
 *   hubs:       [{ id, name, notes, ports, type, side, termination, bridge }]
 *                ports = [{ id, label }]: the hub's ports with the labels printed on it ([] = not labelled). Every connection into
 *                a hub takes one port, stored by port id (labels can be renamed): device.port, terminator.port, feed.port,
 *                hubLink.ports = { hubId: portId } (one per end), powerLink.port (this network's end).
 *                type 'isolator' = one side of a CANisolator (Gateway7) bridge: side 'A' = port 1A, 'B' = ports 1B–5B (one bus);
 *                termination = its onboard switchable 120 Ω on; bridge = { net, hub }: the other side, a hub in this network or
 *                another (kept on both). Frames cross only through the isolator's routes; all six ports share +12 V and ground.
 *                Both sides in one network split it into bus segments (canSegments), each needing its own two terminations.
 *   hubLinks:   [{ a: hubId, b: hubId, data, power }]    hubs wired to each other (order doesn't matter): data = CAN-H/L
 *                                                        between them, power = +12 V / ground (both true when not stored)
 *   powerLinks: [{ hub, net, to }]                       power shared with hub `to` of another network `net` (power hubs that
 *                                                        split the data buses); kept on both networks
 *   devices:    [{ id, name, hub (hubId or ''), termination (true = its 120 Ω resistor is on), bitrate ('' = the network's),
 *                  power (true = powered through the CAN connection), pins, notes }]
 *   terminators:[{ id, name, hub }]                      standalone 120 Ω terminators plugged into a hub
 *   feeds:      [{ id, name, source, to }]               power into the network: source = where it comes from (free text,
 *                                                        e.g. "PDM30 OUT 5"), to = 'hub:<id>' | 'device:<id>' | '', pins
 *   pins:       { h, l, plus, gnd: { harness, connector, cavity } }   the harness cavities a device's or feed's wires use
 *                                                        (harness = harness id in the system; cavity '' = not picked yet)
 * A device with power: true is powered through its CAN connection (+12 V and ground in the same cable).
 * A CANisolator has two sides, each its own bus with its own two terminations: one hub per side, in one network or two.
 *
 * canNetworkChecks(net, members) → [{ severity, where, message }]; with members ([{ id, name, model }], the system's harnesses)
 *   the linked pins are checked too.
 * canNetworkDiagram(net, nets) → { svg, width, height }: hubs in a row, their devices and terminators above and below, every
 *   connection drawn as a twisted pair (CAN-H / CAN-L), power wires (+12 V / ground) alongside where a connection carries power. Uses the SVG helpers of harness-diagram.js.
 */

var CAN_BITRATES = [125, 250, 500, 1000];
var CAN_H_COLOR = '#f9c80e', CAN_L_COLOR = '#2e7d32';

function canId() {
    return 'c' + Math.random().toString(36).slice(2, 10);
}

function canNewNetwork(name) {
    return { id: canId(), name: name || 'CAN', bitrate: 500, notes: '', hubs: [], hubLinks: [], devices: [], terminators: [], feeds: [] };
}

/** Speed in kbit/s as a number, or null when not set ("500", "500 kbit/s", "1 Mbit/s" → 1000). */
function canBitrate(v) {
    var t = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
    if (!t) return null;
    var n = parseFloat(t);
    if (isNaN(n) || n <= 0) return null;
    return /m/.test(t) ? n * 1000 : n;
}

function canBitrateText(kbit) {
    if (!kbit) return '';
    return kbit >= 1000 && kbit % 1000 === 0 ? kbit / 1000 + ' Mbit/s' : kbit + ' kbit/s';
}

/** A device's speed: its own, or the network's when it has none. */
function canDeviceBitrate(net, d) {
    return canBitrate(d.bitrate) || canBitrate(net.bitrate);
}

// ---------------------------------------------------------------------------
// CANisolator (Gateway7): a bridge between two buses, one hub per side
// ---------------------------------------------------------------------------

var CAN_ISOLATOR_SIDES = {
    A: { label: '1A', ports: ['1A'] },
    B: { label: '1B–5B', ports: ['1B', '2B', '3B', '4B', '5B'] }
};

function canIsIsolator(hub) { return !!hub && hub.type === 'isolator'; }

/** The side of an isolator hub: { key: 'A' | 'B', label, ports }. */
function canIsolatorSide(hub) {
    var k = hub && hub.side === 'A' ? 'A' : 'B';
    return { key: k, label: CAN_ISOLATOR_SIDES[k].label, ports: CAN_ISOLATOR_SIDES[k].ports };
}

/** The other side of an isolator hub: { net, hub }, or null when not set or gone. nets = all the system's networks. */
function canBridge(hub, nets) {
    if (!canIsIsolator(hub) || !hub.bridge || !nets) return null;
    var o = nets.filter(function (n) { return n.id === hub.bridge.net; })[0], oh = o ? canHub(o, hub.bridge.hub) : null;
    return oh ? { net: o, hub: oh } : null;
}

/** Make a hub one side of a CANisolator (side 'A' or 'B'), or a plain hub again (type ''): a plain hub loses its bridge. */
function canSetHubType(nets, net, hub, type, side) {
    if (type !== 'isolator') {
        canSetBridge(nets, net, hub, null);
        delete hub.type; delete hub.side; delete hub.bridge;
        hub.termination = false;
        return;
    }
    hub.type = 'isolator';
    canSetSide(net, hub, side);
    if (hub.termination === undefined) hub.termination = false;
    var b = canBridge(hub, nets);
    if (b) canSetSide(b.net, b.hub, hub.side === 'A' ? 'B' : 'A');   // the two sides stay opposite
}

/**
 * Put an isolator hub on side 'A' or 'B' with that side's ports: ports it already has keep their ids (and their labels when
 * the count doesn't change); connections on ports the side doesn't have lose their port.
 */
function canSetSide(net, hub, side) {
    var key = side === 'A' ? 'A' : 'B', labels = CAN_ISOLATOR_SIDES[key].ports, old = canHubPorts(hub);
    hub.side = key;
    if (old.length === labels.length) return;
    old.slice(labels.length).forEach(function (p) { canRemovePort(net, hub, p.id); });
    hub.ports = labels.map(function (l, i) { return { id: old[i] ? old[i].id : canId(), label: l }; });
}

/**
 * Bridge an isolator hub to a hub of another network (other = null to unbridge): both become isolator sides, the other one on
 * the opposite side; whatever either was bridged to before loses its bridge.
 */
function canSetBridge(nets, net, hub, other, otherHub) {
    function drop(h) {
        var b = canBridge(h, nets);
        if (b && b.hub.bridge && b.hub.bridge.hub === h.id) delete b.hub.bridge;
        delete h.bridge;
    }
    drop(hub);
    if (!other || !otherHub || otherHub === hub) return;
    drop(otherHub);
    if (!canIsIsolator(hub)) canSetHubType(nets, net, hub, 'isolator', 'A');
    otherHub.type = 'isolator';
    canSetSide(other, otherHub, canIsolatorSide(hub).key === 'A' ? 'B' : 'A');
    if (otherHub.termination === undefined) otherHub.termination = false;
    hub.bridge = { net: other.id, hub: otherHub.id };
    otherHub.bridge = { net: net.id, hub: hub.id };
}

// ---------------------------------------------------------------------------
// Ports: every hub can have labelled ports, and each connection into a hub takes one
// ---------------------------------------------------------------------------

function canHubPorts(hub) { return hub && Array.isArray(hub.ports) ? hub.ports : []; }

function canPort(hub, portId) {
    return portId ? canHubPorts(hub).filter(function (p) { return p.id === portId; })[0] || null : null;
}

/** Add a port to a hub, labelled after the last one ("3" after "2", "4B" after "3B") or label. */
function canAddPort(hub, label) {
    var ports = hub.ports = canHubPorts(hub), last = ports.length ? ports[ports.length - 1].label : '';
    var m = String(last).match(/^(.*?)(\d+)(\D*)$/);
    var p = { id: canId(), label: label !== undefined ? label : m ? m[1] + (parseInt(m[2], 10) + 1) + m[3] : String(ports.length + 1) };
    ports.push(p);
    return p;
}

/** Remove a port; what was on it loses its port. */
function canRemovePort(net, hub, portId) {
    hub.ports = canHubPorts(hub).filter(function (p) { return p.id !== portId; });
    canHubConnections(net, hub.id).forEach(function (c) { if (c.port === portId) canSetConnectionPort(c, ''); });
}

/**
 * Connections into a hub, each taking one of its ports: [{ kind: 'device' | 'term' | 'feed' | 'link' | 'xpower', item, hub,
 * port (id or ''), name }]. A CANisolator's bridge takes none. nets (optional) names the other networks' hubs of power links.
 */
function canHubConnections(net, hubId, nets) {
    var out = [];
    function add(kind, item, port, name) { out.push({ kind: kind, item: item, hub: hubId, port: port || '', name: name }); }
    net.devices.forEach(function (d) { if (d.hub === hubId) add('device', d, d.port, d.name || '(no name)'); });
    net.terminators.forEach(function (t) { if (t.hub === hubId) add('term', t, t.port, t.name || 'Terminator'); });
    canFeeds(net).forEach(function (f) { if (f.to === 'hub:' + hubId) add('feed', f, f.port, f.name || 'Power feed'); });
    net.hubLinks.forEach(function (l) {
        var other = l.a === hubId ? l.b : l.b === hubId ? l.a : null, oh = canHub(net, other);
        if (oh && canHub(net, hubId)) add('link', l, (l.ports || {})[hubId], 'link to ' + (oh.name || 'hub') + (l.data === false ? ' (power only)' : l.power === false ? ' (CAN only)' : ''));
    });
    canPowerLinks(net).forEach(function (l) {
        if (l.hub !== hubId) return;
        var o = (nets || []).filter(function (n) { return n.id === l.net; })[0], oh = o ? canHub(o, l.to) : null;
        add('xpower', l, l.port, 'power to ' + (oh ? (o.name || 'CAN') + ' · ' + (oh.name || 'hub') : 'another network'));
    });
    return out;
}

/** Put a connection (from canHubConnections) on a port of its hub ('' = none). */
function canSetConnectionPort(c, portId) {
    if (c.kind === 'link') {
        c.item.ports = c.item.ports || {};
        if (portId) c.item.ports[c.hub] = portId; else delete c.item.ports[c.hub];
    } else if (portId) c.item.port = portId;
    else delete c.item.port;
    c.port = portId || '';
}

/** Ports a hub's connections use (the CANisolator bridge uses none). */
function canHubPortsUsed(net, hubId) {
    return canHubConnections(net, hubId).length;
}

/** What is on each port of a hub: { portId: [connection] }, plus '' for connections not on a port. */
function canPortMap(net, hub, nets) {
    var map = { '': [] };
    canHubPorts(hub).forEach(function (p) { map[p.id] = []; });
    canHubConnections(net, hub.id, nets).forEach(function (c) { (map[c.port] && c.port ? map[c.port] : map['']).push(c); });
    return map;
}

function canHub(net, id) {
    return id ? net.hubs.filter(function (h) { return h.id === id; })[0] || null : null;
}

function canHubLink(net, a, b) {
    return net.hubLinks.filter(function (l) { return (l.a === a && l.b === b) || (l.a === b && l.b === a); })[0] || null;
}

/** CAN data between two hubs. */
function canHubLinked(net, a, b) {
    var l = canHubLink(net, a, b);
    return !!l && l.data !== false;
}

/** Power between two hubs. */
function canHubPowerLinked(net, a, b) {
    var l = canHubLink(net, a, b);
    return !!l && l.power !== false;
}

/** Wire two hubs together, or unwire them: what = 'data', 'power' or (not given) both. A link with neither goes. */
function canSetHubLink(net, a, b, on, what) {
    if (a === b) return;
    var l = canHubLink(net, a, b);
    if (!l) {
        if (!on) return;
        l = { a: a, b: b, data: false, power: false };
        net.hubLinks.push(l);
    }
    if (what !== 'power') l.data = !!on;
    if (what !== 'data') l.power = !!on;
    if (l.data === false && l.power === false) net.hubLinks = net.hubLinks.filter(function (x) { return x !== l; });
}

/** Power links of a network to hubs of other networks (older networks have none stored). */
function canPowerLinks(net) {
    if (!net.powerLinks) net.powerLinks = [];
    return net.powerLinks;
}

function canPowerLinked(net, hubId, other, otherHub) {
    return canPowerLinks(net).some(function (l) { return l.hub === hubId && l.net === other.id && l.to === otherHub; });
}

/** Share power between a hub of one network and a hub of another (stored on both). */
function canSetPowerLink(net, hubId, other, otherHub, on) {
    if (net === other) return;
    function set(n, h, o, oh) {
        var old = canPowerLinks(n).filter(function (l) { return l.hub === h && l.net === o.id && l.to === oh; })[0];
        n.powerLinks = canPowerLinks(n).filter(function (l) { return l !== old; });
        if (on) n.powerLinks.push(old || { hub: h, net: o.id, to: oh });
    }
    set(net, hubId, other, otherHub);
    set(other, otherHub, net, hubId);
}

/** Drop the other networks' power links and isolator bridges to a network (or to one of its hubs) that is being removed. */
function canForgetPowerLinks(nets, netId, hubId) {
    nets.forEach(function (n) {
        n.hubs.forEach(function (h) {
            if (h.bridge && h.bridge.net === netId && (!hubId || h.bridge.hub === hubId)) delete h.bridge;
        });
        if (!n.powerLinks) return;
        n.powerLinks = n.powerLinks.filter(function (l) { return !(l.net === netId && (!hubId || l.to === hubId)); });
    });
}

/** Power feeds (older networks have none stored). */
function canFeeds(net) {
    if (!net.feeds) net.feeds = [];
    return net.feeds;
}

/** What a power feed goes into: { hub } or { device }, or null when it isn't connected. */
function canFeedTarget(net, feed) {
    var m = String(feed.to || '').match(/^(hub|device):(.+)$/);
    if (!m) return null;
    if (m[1] === 'hub') { var h = canHub(net, m[2]); return h ? { hub: h } : null; }
    var d = net.devices.filter(function (x) { return x.id === m[2]; })[0];
    return d ? { device: d } : null;
}

/**
 * Remove a hub and everything that pointed at it (links, and power links from other networks when nets is given; devices,
 * terminators and feeds become unconnected).
 */
function canRemoveHub(net, id, nets) {
    net.hubs = net.hubs.filter(function (h) { return h.id !== id; });
    if (net.powerLinks) net.powerLinks = net.powerLinks.filter(function (l) { return l.hub !== id; });
    if (nets) canForgetPowerLinks(nets, net.id, id);
    net.hubLinks = net.hubLinks.filter(function (l) { return l.a !== id && l.b !== id; });
    net.devices.concat(net.terminators).forEach(function (d) { if (d.hub === id) d.hub = ''; });
    canFeeds(net).forEach(function (f) { if (f.to === 'hub:' + id) f.to = ''; });
}

/** Remove a device; feeds into it become unconnected. */
function canRemoveDevice(net, id) {
    net.devices = net.devices.filter(function (d) { return d.id !== id; });
    canFeeds(net).forEach(function (f) { if (f.to === 'device:' + id) f.to = ''; });
}

/**
 * Which hubs and devices have power. Power entering a hub reaches every hub joined to it by power — hub links that carry
 * power and, given nets (all the system's networks), power links to hubs of other networks — and every powered device on
 * them. Power fed into a device reaches its hub when the device is powered through its CAN connection.
 * Returns { hubs: { hubId: true }, devices: { id: true } } for this network.
 */
function canPowered(net, nets, opts) {
    nets = nets && nets.indexOf(net) >= 0 ? nets : [net];
    opts = opts || {};   // feed: only this feed; cut: { hubId: true } isolator hubs whose bridge is left out
    var byId = {}, seen = {}, queue = [];
    nets.forEach(function (n) { byId[n.id] = n; });
    function reach(n, hubId) {
        var k = n.id + '|' + hubId;
        if (!canHub(n, hubId) || seen[k]) return;
        seen[k] = true;
        queue.push([n, hubId]);
    }
    var fedDevices = {};
    nets.forEach(function (n) {
        canFeeds(n).forEach(function (f) {
            var to = canFeedTarget(n, f);
            if (!to || (opts.feed && opts.feed !== f)) return;
            if (to.hub) reach(n, to.hub.id);
            else {
                fedDevices[n.id + '|' + to.device.id] = true;
                if (to.device.power) reach(n, to.device.hub);
            }
        });
    });
    while (queue.length) {
        var q = queue.shift(), n = q[0], id = q[1];
        n.hubLinks.forEach(function (l) {
            if (l.power === false) return;
            if (l.a === id) reach(n, l.b); else if (l.b === id) reach(n, l.a);
        });
        canPowerLinks(n).forEach(function (l) { if (l.hub === id && byId[l.net]) reach(byId[l.net], l.to); });
        var h = canHub(n, id);   // a CANisolator's ports all share +12 V and ground
        if (canIsIsolator(h) && h.bridge && byId[h.bridge.net] && !(opts.cut && opts.cut[h.id])) reach(byId[h.bridge.net], h.bridge.hub);
    }
    var out = { hubs: {}, devices: {} };
    net.hubs.forEach(function (h) { if (seen[net.id + '|' + h.id]) out.hubs[h.id] = true; });
    net.devices.forEach(function (d) {
        if (fedDevices[net.id + '|' + d.id] || (d.power && out.hubs[d.hub])) out.devices[d.id] = true;
    });
    return out;
}

/**
 * Power feeds that reach each side of a CANisolator without crossing it: { here: [feed], there: [feed] }, or null when it isn't
 * bridged. Feeds on both sides means two supplies tied together through the isolator (all its ports share +12 V and ground).
 */
function canBridgeFeeds(net, hub, nets) {
    var b = canBridge(hub, nets);
    if (!b) return null;
    var cut = {}, all = [];
    cut[hub.id] = cut[b.hub.id] = true;
    nets.forEach(function (n) { canFeeds(n).forEach(function (f) { all.push(f); }); });
    function reaching(n, h) {
        return all.filter(function (f) { return canPowered(n, nets, { feed: f, cut: cut }).hubs[h.id]; });
    }
    return { here: reaching(net, hub), there: reaching(b.net, b.hub) };
}

/**
 * Terminations on the bus: devices with theirs on, CANisolator sides with their onboard 120 Ω on, and terminators plugged into a
 * hub (or with no hubs to plug into).
 */
function canTerminations(net) {
    return net.devices.filter(function (d) { return d.termination; }).length +
        net.hubs.filter(function (h) { return canIsIsolator(h) && h.termination; }).length +
        net.terminators.filter(function (t) { return canHub(net, t.hub) || !net.hubs.length; }).length;
}

/** Isolator hubs of a network bridged to a hub of the same network. */
function canInnerBridges(net) {
    return net.hubs.filter(function (h) { return canIsIsolator(h) && h.bridge && h.bridge.net === net.id && canHub(net, h.bridge.hub) && h.bridge.hub !== h.id; });
}

/**
 * Bus segments of a network split by a CANisolator with both sides in it: [{ hubs: [hubId], sides: [isolator hub], label,
 * terminations }] for each group of wired hubs that holds an isolator side; null when the network isn't split.
 */
function canSegments(net) {
    if (!canInnerBridges(net).length) return null;
    return canHubGroups(net).map(function (g) {
        var sides = g.map(function (id) { return canHub(net, id); }).filter(function (h) { return canIsIsolator(h) && h.bridge && h.bridge.net === net.id; });
        function on(x) { return g.indexOf(x.hub) >= 0; }
        var n = net.devices.filter(function (d) { return d.termination && on(d); }).length + net.terminators.filter(on).length +
            sides.filter(function (h) { return h.termination; }).length;
        return { hubs: g, sides: sides, terminations: n,
                 label: sides.map(function (h) {
                     var name = h.name || 'CANisolator', side = canIsolatorSide(h).label;
                     return name.indexOf(side) >= 0 ? name : name + ' ' + side + ' side';
                 }).join(' / ') };
    }).filter(function (seg) { return seg.sides.length; });
}

/** "2 terminations (60 Ω)", or per segment for a network split by a CANisolator. */
function canTerminationText(net) {
    function one(n) { return n + ' termination' + (n === 1 ? '' : 's') + (n ? ' (' + Math.round(120 / n) + ' Ω)' : ''); }
    var segs = canSegments(net);
    return segs ? segs.map(function (seg) { return canIsolatorSide(seg.sides[0]).label + ': ' + one(seg.terminations); }).join(' · ') : one(canTerminations(net));
}

/** Hubs grouped by what they're wired to: [[hubId, …], …], the first hub's group first. */
function canHubGroups(net) {
    var seen = {}, groups = [];
    net.hubs.forEach(function (start) {
        if (seen[start.id]) return;
        var group = [], queue = [start.id];
        seen[start.id] = true;
        while (queue.length) {
            var id = queue.shift();
            group.push(id);
            net.hubLinks.forEach(function (l) {
                if (l.data === false) return;   // power only: not the same bus
                var other = l.a === id ? l.b : l.b === id ? l.a : null;
                if (other && !seen[other] && canHub(net, other)) { seen[other] = true; queue.push(other); }
            });
        }
        groups.push(group);
    });
    return groups;
}

function canNetworkChecks(net, members, nets) {
    var out = [];
    function add(severity, where, message) { out.push({ severity: severity, where: where, message: message }); }
    var speed = canBitrate(net.bitrate), segs = canSegments(net);
    if (!speed) add('warning', net.name, 'No speed set for the network.');
    function terminations(n, where, bus) {
        if (n === 2) return;
        add(n < 2 ? 'error' : 'warning', where, n === 0
            ? 'No termination' + bus + '. A CAN bus needs a 120 Ω termination at each end — two in total.'
            : n === 1 ? 'Only one termination' + bus + '. A CAN bus needs a 120 Ω termination at each end — two in total (60 Ω across CAN-H/CAN-L).'
            : n + ' terminations' + bus + ': the bus measures ' + Math.round(120 / n) + ' Ω instead of 60 Ω. Keep exactly two, at the ends of the bus.');
    }
    if (segs) segs.forEach(function (seg) { terminations(seg.terminations, net.name + ' · ' + seg.label, ' on this side of the CANisolator'); });
    else terminations(canTerminations(net), net.name, '');
    // A CANisolator side is a node on its bus too.
    if (net.devices.length + net.hubs.filter(canIsIsolator).length < 2) add('warning', net.name, 'A network needs at least two devices to talk to each other.');
    var names = {};
    net.hubs.concat(net.devices, net.terminators).forEach(function (x) {
        var k = String(x.name || '').trim().toLowerCase();
        if (!k) { add('warning', net.name, 'A ' + (net.hubs.indexOf(x) >= 0 ? 'hub' : net.devices.indexOf(x) >= 0 ? 'device' : 'terminator') + ' has no name.'); return; }
        if (names[k]) add('warning', x.name, '"' + x.name + '" is used more than once in this network.');
        names[k] = true;
    });
    net.devices.forEach(function (d) {
        var own = canBitrate(d.bitrate);
        if (own && speed && own !== speed) {
            add('error', d.name, 'Runs at ' + canBitrateText(own) + ' but the network is ' + canBitrateText(speed) + ' — every device on a bus must use the same speed.');
        }
        if (net.hubs.length && !canHub(net, d.hub)) add('warning', d.name, 'Not connected to a hub.');
    });
    net.terminators.forEach(function (t) {
        if (net.hubs.length && !canHub(net, t.hub)) add('warning', t.name, 'Terminator not plugged into a hub, so it does not count.');
    });
    if (!net.hubs.length && net.devices.length) add('warning', net.name, 'No hubs: add one and connect the devices to it to show the wiring.');
    var powered = canPowered(net, nets), byId = {};
    (nets || []).forEach(function (n) { byId[n.id] = n; });
    canFeeds(net).forEach(function (f) {
        if (!canFeedTarget(net, f)) add('warning', f.name || net.name, 'Power feed not connected to a hub or device.');
        if (!String(f.source || '').trim()) add('warning', f.name || net.name, 'Power feed has no source — say where the power comes from.');
    });
    net.devices.forEach(function (d) {
        if (d.power && !powered.devices[d.id]) {
            add('warning', d.name, canFeeds(net).length || canPowerLinks(net).length ? 'Powered through its CAN connection, but no power feed reaches its hub.'
                : 'Powered through its CAN connection, but the network has no power feed.');
        }
    });
    if (nets) {
        canPowerLinks(net).forEach(function (l) {
            var h = canHub(net, l.hub), o = byId[l.net];
            if (!h || !o || !canHub(o, l.to)) add('warning', h ? h.name : net.name, 'Power link to a hub in another network that no longer exists.');
        });
    }
    net.hubs.forEach(function (h) {
        if (!canIsIsolator(h)) return;
        var side = canIsolatorSide(h), name = h.name || net.name;
        var dataLinks = net.hubLinks.filter(function (l) { return l.data !== false && (l.a === h.id || l.b === h.id) && canHub(net, l.a) && canHub(net, l.b); }).length;
        if (h.termination && dataLinks >= 2) {
            add('warning', name, 'Onboard 120 Ω is on, but the bus carries on to ' + dataLinks + ' other hubs from here, so this side is not at an end of the bus.');
        }
        if (!h.bridge) {
            add('warning', name, 'CANisolator side ' + side.label + ': pick the hub in the network on the other side of the bridge (' +
                (side.key === 'A' ? '1B–5B' : '1A') + ').');
            return;
        }
        if (!nets) return;
        var b = canBridge(h, nets);
        if (!b) { add('warning', name, 'Bridged to a hub that no longer exists.'); return; }
        if (b.net === net && canHubGroups(net).some(function (g) { return g.indexOf(h.id) >= 0 && g.indexOf(b.hub.id) >= 0; })) {
            add('error', name, 'Both sides of the CANisolator are wired to the same bus: frames it forwards would loop. The sides must only meet through the isolator.');
        }
        var fed = canBridgeFeeds(net, h, nets);
        if (fed && fed.here.length && fed.there.length) {
            var src = function (list) { return list.map(function (f) { return f.source || f.name || 'a feed'; }).join(', '); };
            add('warning', name, 'Power from ' + src(fed.here) + ' (this side) and ' + src(fed.there) + ' (' + (b.net.name || 'the other side') +
                ') is tied together through the CANisolator: all six ports share +12 V and ground. Feed it from one side only, unless the two are the same supply.');
        }
        if (!canIsIsolator(b.hub) || !b.hub.bridge || b.hub.bridge.hub !== h.id) add('warning', name, (b.hub.name || 'The other side') + ' in ' + b.net.name + ' is not bridged back to this hub.');
        else if (canIsolatorSide(b.hub).key === side.key) add('error', name, 'Both sides are set to ' + side.label + '. One side is port 1A, the other ports 1B–5B.');
    });
    net.hubs.forEach(function (h) { canPortChecks(net, h, nets).forEach(function (c) { out.push(c); }); });
    var groups = canHubGroups(net), joined = {}, queue = [0];
    joined[0] = true;
    while (queue.length) {   // groups reached from the first through CANisolators with both sides in this network
        var gi = queue.shift();
        canInnerBridges(net).forEach(function (h) {
            if (groups[gi].indexOf(h.id) < 0) return;
            groups.forEach(function (g, j) { if (!joined[j] && g.indexOf(h.bridge.hub) >= 0) { joined[j] = true; queue.push(j); } });
        });
    }
    groups.slice(1).forEach(function (g, i) {
        if (joined[i + 1]) return;
        var powerOnly = net.hubLinks.some(function (l) { return l.data === false && (g.indexOf(l.a) >= 0) !== (g.indexOf(l.b) >= 0); });
        add('error', g.map(function (id) { return canHub(net, id).name; }).join(', '),
            'Not wired to ' + canHub(net, groups[0][0]).name + ' for CAN — the hubs of one network must all be connected.' +
            (powerOnly ? ' A power-only link doesn\'t carry CAN; if these hubs are a separate bus, put them in a network of their own and link their power.' : ''));
    });
    return members ? out.concat(canPinChecks(net, members)) : out;
}

/** A hub's ports: more connections than ports, connections not on a port or on one that is gone, two on one port. */
function canPortChecks(net, h, nets) {
    var out = [], ports = canHubPorts(h), name = h.name || net.name, iso = canIsIsolator(h);
    function add(severity, message) { out.push({ severity: severity, where: name, message: message }); }
    if (!ports.length) return out;
    var conns = canHubConnections(net, h.id, nets), side = iso ? canIsolatorSide(h) : null;
    if (conns.length > ports.length) {
        add(iso ? 'error' : 'warning', conns.length + ' connections, but ' + (iso ? 'side ' + side.label + ' has ' : 'only ') + ports.length + ' port' +
            (ports.length === 1 ? '' : 's') + (iso ? '' : ' labelled') + (iso && side.key === 'A' ? '. Put a hub on 1A, or move the busier bus to ports 1B–5B (Bus settings → Connectors → Swapped).'
                : iso ? '. Add a hub on one of them.' : '.'));
    }
    var taken = {}, none = [], gone = [];
    conns.forEach(function (c) {
        if (!c.port) { none.push(c.name); return; }
        var p = canPort(h, c.port);
        if (!p) { gone.push(c.name); return; }
        if (taken[p.id]) add('error', 'Port ' + (p.label || '(no label)') + ' is used by both ' + taken[p.id] + ' and ' + c.name + '.');
        else taken[p.id] = c.name;
    });
    if (none.length) add('warning', 'Not on a port: ' + none.join(', ') + '.');
    if (gone.length) add('warning', 'On a port that no longer exists: ' + gone.join(', ') + '.');
    var labels = {};
    ports.forEach(function (p) {
        var k = String(p.label || '').trim().toLowerCase();
        if (!k) add('warning', 'A port has no label.');
        else if (labels[k]) add('warning', 'Port label "' + p.label + '" is used twice.');
        labels[k] = true;
    });
    return out;
}

// ---------------------------------------------------------------------------
// Pins: the harness cavities a device's or feed's wires use
// ---------------------------------------------------------------------------

var CAN_PIN_LABELS = { h: 'CAN-H', l: 'CAN-L', plus: '+12 V', gnd: 'GND' };

/** The wires of a device (CAN-H/L, plus +12 V and ground when it is powered through the connection) or a feed (power only). */
function canPinRoles(item, isFeed) {
    return isFeed ? ['plus', 'gnd'] : item.power ? ['h', 'l', 'plus', 'gnd'] : ['h', 'l'];
}

/**
 * What a pin's function says about CAN: { role: 'h' | 'l' | 'plus' | 'gnd', buses: ['1', …] } or null.
 * "CAN 1 High", "M142 CAN2 Low", "CAN Bus 3 High", "CAN 1/2 Power", "CAN Power Ground", "CANH".
 */
function canFunctionRole(text) {
    var t = harnessText(text), m = t.match(/\bCAN(?:(?=[HL]\b)|(?![a-z]))[\s_-]*(?:bus[\s_-]*)?(\d+(?:\s*\/\s*\d+)*)?/i);
    if (!m) return null;
    var rest = t.slice(m.index + m[0].length);
    var role = /\b(ground|gnd|earth)\b/i.test(rest) ? 'gnd' : /\b(power|pwr|supply|battery|bat)\b|\+\s*12|\b12\s*v\b/i.test(rest) ? 'plus'
        : /\b(high|hi)\b|^[\s_-]*h\b/i.test(rest) ? 'h' : /\b(low|lo)\b|^[\s_-]*l\b/i.test(rest) ? 'l' : null;
    return role ? { role: role, buses: m[1] ? m[1].split(/\s*\/\s*/) : [] } : null;
}

/** The bus number in a network's name ("CAN 2", "CAN Bus 3"), or ''. */
function canNetBus(net) {
    var m = String(net.name || '').match(/\bCAN[\s_-]*(?:bus[\s_-]*)?(\d+)\b/i);
    return m ? m[1] : '';
}

/** "M142.C.14" for a linked pin (the same form as a Remote Connection). */
function canPinText(ref) {
    return ref && ref.connector ? ref.connector + (ref.cavity ? '.' + ref.cavity : '') : '';
}

/**
 * Look up a linked pin in the system's harnesses: { member, connector, pin } — connector null when the harness has no such
 * connector, pin null when the connector has no such cavity — or null when the harness is not in the system.
 */
function canFindPin(members, ref) {
    var m = ref ? members.filter(function (x) { return x.id === ref.harness; })[0] : null;
    if (!m) return null;
    var c = m.model.connectors.filter(function (k) { return k.id === ref.connector; })[0] || null, cav = String(ref.cavity || '').trim().toLowerCase();
    var pin = c && cav ? c.pins.filter(function (p) { return String(p.cavity).trim().toLowerCase() === cav; })[0] || null : null;
    return { member: m, connector: c, pin: pin };
}

/**
 * Pins of a connector for an item's wires, picked by their functions: { role: cavity }. When the connector has several buses,
 * uses the network name's bus number ("CAN 2") or the bus of the item's pins already linked; leaves a wire out when unsure.
 */
function canSuggestPins(net, item, isFeed, members, harnessId, connectorId) {
    var found = canFindPin(members, { harness: harnessId, connector: connectorId, cavity: '' }), out = {};
    if (!found || !found.connector) return out;
    var bus = canNetBus(net), pins = item.pins || {};
    Object.keys(pins).forEach(function (r) {
        var p = canFindPin(members, pins[r]), f = p && p.pin ? canFunctionRole(p.pin.function) : null;
        if (!bus && f && f.buses.length === 1) bus = f.buses[0];
    });
    canPinRoles(item, isFeed).forEach(function (role) {
        var c = found.connector.pins.filter(function (p) { var f = canFunctionRole(p.function); return f && f.role === role; });
        if (c.length > 1 && bus) {
            var onBus = c.filter(function (p) { return canFunctionRole(p.function).buses.indexOf(bus) >= 0; });
            var only = onBus.filter(function (p) { return canFunctionRole(p.function).buses.length === 1; });
            c = only.length ? only : onBus.length ? onBus : c;
        }
        if (c.length === 1) out[role] = c[0].cavity;
    });
    return out;
}

/** Point links at a renamed connector. Returns true when any changed. */
function canRenameConnector(nets, harnessId, oldId, newId) {
    var changed = false;
    nets.forEach(function (net) {
        net.devices.concat(canFeeds(net)).forEach(function (it) {
            Object.keys(it.pins || {}).forEach(function (r) {
                var ref = it.pins[r];
                if (ref && ref.harness === harnessId && ref.connector === oldId) { ref.connector = newId; changed = true; }
            });
        });
    });
    return changed;
}

/** Linked pins of the networks in one harness: { 'CONNECTOR|cavity (lower case)': [{ net, item, role, isFeed }] }. */
function canPinUses(nets, harnessId) {
    var out = {};
    nets.forEach(function (net) {
        [[net.devices, false], [canFeeds(net), true]].forEach(function (list) {
            list[0].forEach(function (it) {
                canPinRoles(it, list[1]).forEach(function (role) {
                    var ref = (it.pins || {})[role];
                    if (!ref || ref.harness !== harnessId || !ref.cavity) return;
                    var k = ref.connector + '|' + String(ref.cavity).trim().toLowerCase();
                    (out[k] = out[k] || []).push({ net: net, item: it, role: role, isFeed: list[1] });
                });
            });
        });
    });
    return out;
}

function canPinChecks(net, members) {
    var out = [], used = {}, netBus = canNetBus(net);
    function add(severity, where, message) { out.push({ severity: severity, where: where, message: message }); }
    [[net.devices, false], [canFeeds(net), true]].forEach(function (list) {
        list[0].forEach(function (it) {
            var buses = {}, name = it.name || net.name;
            canPinRoles(it, list[1]).forEach(function (role) {
                var ref = (it.pins || {})[role], label = CAN_PIN_LABELS[role];
                if (!ref || !ref.connector) return;
                var f = canFindPin(members, ref), text = canPinText(ref);
                if (!f) { add('warning', name, label + ' is linked to ' + text + ' in a harness that is not in this system.'); return; }
                if (!f.connector) { add('warning', name, label + ' is linked to ' + text + ', but ' + f.member.name + ' has no connector ' + ref.connector + '.'); return; }
                if (!ref.cavity) { add('warning', name, label + ': pick the pin on ' + ref.connector + '.'); return; }
                if (!f.pin) { add('warning', name, label + ' is linked to ' + text + ', but ' + ref.connector + ' in ' + f.member.name + ' has no cavity ' + ref.cavity + '.'); return; }
                var k = ref.harness + '|' + ref.connector + '|' + String(ref.cavity).trim().toLowerCase();
                if (used[k]) add('error', name, text + ' is used for both ' + used[k] + ' and ' + name + ' ' + label + '.');
                else used[k] = name + ' ' + label;
                var fr = canFunctionRole(f.pin.function);
                if (fr && fr.role !== role) add('warning', name, label + ' is linked to ' + text + ', whose function is "' + harnessText(f.pin.function) + '".');
                if (fr && fr.buses.length === 1) {
                    buses[fr.buses[0]] = true;
                    if (netBus && fr.buses[0] !== netBus && (role === 'h' || role === 'l')) {
                        add('warning', name, label + ' is linked to ' + text + ' ("' + harnessText(f.pin.function) + '"), but this network is CAN ' + netBus + '.');
                    }
                }
            });
            var b = Object.keys(buses);
            if (b.length > 1) add('warning', name, 'Its pins are on different CAN buses (' + b.map(function (x) { return 'CAN ' + x; }).join(', ') + ').');
        });
    });
    return out;
}

// ---------------------------------------------------------------------------
// Diagram
// ---------------------------------------------------------------------------

/** Points along a straight line or a cubic curve, about every 2 px: [[x, y], …]. */
function canSample(p0, p1, c0, c1) {
    var len = Math.max(Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1])) * (c0 ? 1.4 : 1), steps = Math.max(2, Math.ceil(len / 2)), pts = [];
    for (var i = 0; i <= steps; i++) {
        var t = i / steps, u = 1 - t;
        pts.push(c0 ? [u * u * u * p0[0] + 3 * u * u * t * c0[0] + 3 * u * t * t * c1[0] + t * t * t * p1[0],
                       u * u * u * p0[1] + 3 * u * u * t * c0[1] + 3 * u * t * t * c1[1] + t * t * t * p1[1]]
                    : [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
    }
    return pts;
}

/** A twisted pair along the sampled path: CAN-H and CAN-L crossing every half twist, each with a dark edge. */
function canTwistedPair(pts, title) {
    var amp = 3.2, period = 18, dist = 0, h = [], l = [];
    for (var i = 0; i < pts.length; i++) {
        if (i) dist += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        var dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
        var off = amp * Math.sin(2 * Math.PI * dist / period);
        h.push((pts[i][0] + nx * off).toFixed(1) + ',' + (pts[i][1] + ny * off).toFixed(1));
        l.push((pts[i][0] - nx * off).toFixed(1) + ',' + (pts[i][1] - ny * off).toFixed(1));
    }
    function line(p, color) {
        return '<polyline points="' + p.join(' ') + '" stroke="#333" stroke-width="3.6" fill="none"/>' +
            '<polyline points="' + p.join(' ') + '" stroke="' + color + '" stroke-width="2" fill="none"/>';
    }
    return '<g class="can-pair"><title>' + hdEsc(title) + '</title>' + line(l, CAN_L_COLOR) + line(h, CAN_H_COLOR) + '</g>';
}

var CAN_ITEM_W = 180, CAN_ITEM_H = 56, CAN_TERM_H = 44, CAN_GAP = 22, CAN_HUB_H = 40, CAN_POWER_OFFSET = 14;
var CAN_PLUS_COLOR = '#d32f2f', CAN_GND_COLOR = '#1b1b1b';

/** Two power wires (+12 V red, ground black) side by side along the sampled path, each with a dark edge. */
function canPowerPair(pts, title) {
    function side(d) {
        return pts.map(function (p, i) {
            var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
            var dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
            return (p[0] - dy / len * d).toFixed(1) + ',' + (p[1] + dx / len * d).toFixed(1);
        }).join(' ');
    }
    function line(p, color) {
        return '<polyline points="' + p + '" stroke="#333" stroke-width="3.6" fill="none"/><polyline points="' + p + '" stroke="' + color + '" stroke-width="2" fill="none"/>';
    }
    return '<g class="can-power"><title>' + hdEsc(title) + '</title>' + line(side(-2.6), CAN_PLUS_COLOR) + line(side(2.6), CAN_GND_COLOR) + '</g>';
}

var CAN_ITEM_HEIGHT = { device: CAN_ITEM_H, term: CAN_TERM_H, feed: CAN_TERM_H, xpower: CAN_TERM_H, bridge: CAN_TERM_H };
var CAN_BRIDGE_COLOR = '#6a3d9a';

/** The CANisolator bridge between the sides: a dashed line (frames cross only by its routes). */
function canBridgeLine(pts, title) {
    var p = pts.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join(' ');
    return '<g class="can-bridge-line"><title>' + hdEsc(title) + '</title><polyline points="' + p + '" stroke="' + CAN_BRIDGE_COLOR +
        '" stroke-width="2.5" stroke-dasharray="6 4" fill="none"/></g>';
}
var CAN_PIN_SHORT = { h: 'H', l: 'L', plus: '+', gnd: '\u2212' };

/** Linked pins of some of an item's wires: [{ role, text }]. */
function canLinkedPins(item, roles) {
    return roles.map(function (r) {
        var ref = (item.pins || {})[r];
        return ref && ref.cavity ? { role: r, text: canPinText(ref), ref: ref } : null;
    }).filter(Boolean);
}

/** A pin for a label: a long connector name is shortened, never the cavity ("MoTeC PDM30…26.0"). */
function canPinShort(ref, max) {
    var cav = String(ref.cavity), room = max - cav.length - 1;
    return ref.connector.length <= room ? canPinText(ref) : hdClip(ref.connector, Math.max(4, room)) + cav;
}

/** The linked pins as labels beside a wire, one line each ("H M142.C.14"), centred on y. */
function canPinLabels(item, roles, x, y, anchor) {
    var lines = canLinkedPins(item, roles);
    return lines.map(function (l, i) {
        return '<text class="can-pin" x="' + x + '" y="' + (y + (i - (lines.length - 1) / 2) * 11 + 3).toFixed(1) + '" text-anchor="' + anchor + '">' +
            hdEsc(CAN_PIN_SHORT[l.role] + ' ' + canPinShort(l.ref, 17)) + '</text>';
    }).join('');
}

/** A wire's tooltip with its linked pins. */
function canPinTitle(title, item, roles) {
    var lines = canLinkedPins(item, roles);
    return title + (lines.length ? ' — ' + lines.map(function (l) { return CAN_PIN_LABELS[l.role] + ' ' + l.text; }).join(', ') : '');
}

/**
 * A device, terminator, power feed or power link box (xpower: power shared with a hub of another network, item = { id: that
 * hub's id, name, source: "CAN 2 · Rear hub" }; bridge: the other side of a CANisolator, the same shape); (x, y) is its top-left corner.
 */
function canItemBox(net, item, type, x, y) {
    var h = CAN_ITEM_HEIGHT[type], out = '<g class="can-item can-' + type + '" data-can-item="' + hdEsc(item.id) + '"><title>' +
        hdEsc(type === 'xpower' ? 'Power shared with ' + item.source + ' (no CAN data)'
            : type === 'bridge' ? 'CANisolator bridge to ' + item.source + ': frames cross only through its routes; +12 V and ground shared'
            : item.name + (type === 'feed' && item.source ? ' — from ' + item.source : '') + (item.notes ? ' — ' + item.notes : '')) + '</title>' +
        '<rect class="box" x="' + x + '" y="' + y + '" width="' + CAN_ITEM_W + '" height="' + h + '" rx="4"/>' +
        '<rect class="' + (type === 'feed' || type === 'xpower' ? 'can-feed-head' : type === 'bridge' ? 'can-bridge-head' : 'head') + '" x="' + x + '" y="' + y + '" width="' + CAN_ITEM_W + '" height="20" rx="4"/>' +
        '<text class="title" x="' + (x + 8) + '" y="' + (y + 14) + '">' + hdEsc(hdClip(item.name || '(no name)', 23)) + '</text>';
    if (type === 'term') {
        // Resistor zig-zag and its value.
        var zx = x + 10, zy = y + 32, zz = 'M' + zx + ',' + zy;
        for (var i = 0; i < 6; i++) zz += ' L' + (zx + 4 + i * 6) + ',' + (zy + (i % 2 ? 5 : -5));
        zz += ' L' + (zx + 40) + ',' + zy;
        out += '<path d="' + zz + '" stroke="#333" stroke-width="1.5" fill="none"/>' +
            '<text x="' + (x + 58) + '" y="' + (y + 36) + '">120 Ω terminator</text>';
    } else if (type === 'feed') {
        out += '<text x="' + (x + 8) + '" y="' + (y + 36) + '">' + hdEsc(hdClip('Power from ' + (item.source || '?'), 28)) + '</text>';
    } else if (type === 'bridge') {
        out += '<text x="' + (x + 8) + '" y="' + (y + 36) + '">' + hdEsc(hdClip(item.source, 28)) + '</text>';
    } else if (type === 'xpower') {
        out += '<text x="' + (x + 8) + '" y="' + (y + 36) + '">' + hdEsc(hdClip('Shared with ' + item.source, 28)) + '</text>';
    } else {
        var own = canBitrate(item.bitrate), net0 = canBitrate(net.bitrate), speed = own || net0, bad = own && net0 && own !== net0;
        out += '<text class="' + (bad ? 'can-bad' : 'dim') + '" x="' + (x + 8) + '" y="' + (y + 36) + '">' + hdEsc(speed ? canBitrateText(speed) : 'speed not set') + '</text>' +
            (item.power ? '<rect class="can-pwr" x="' + (x + CAN_ITEM_W - 112) + '" y="' + (y + 25) + '" width="36" height="16" rx="8"/>' +
                '<text class="can-term-text can-pwr-text" x="' + (x + CAN_ITEM_W - 94) + '" y="' + (y + 37) + '" text-anchor="middle">PWR</text>' : '') +
            '<rect class="' + (item.termination ? 'can-term-on' : 'can-term-off') + '" x="' + (x + CAN_ITEM_W - 72) + '" y="' + (y + 25) + '" width="64" height="16" rx="8"/>' +
            '<text class="can-term-text" x="' + (x + CAN_ITEM_W - 40) + '" y="' + (y + 37) + '" text-anchor="middle">' + (item.termination ? '120 Ω on' : 'Term off') + '</text>' +
            (item.notes ? '<text class="sub" x="' + (x + 8) + '" y="' + (y + 50) + '">' + hdEsc(hdClip(item.notes, 30)) + '</text>' : '');
    }
    return out + '</g>';
}

/** A port's label beside a wire where it enters its hub. */
function canPortLabel(port, x, y, anchor) {
    return '<text class="can-port" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="' + anchor + '"><title>Port ' + hdEsc(port.label || '') + '</title>' +
        hdEsc(port.label || '?') + '</text>';
}

/**
 * Hubs left to right: each wired group together, and a CANisolator side with the other side in this network last in its group,
 * with the group of the other side next, starting with it, so the bridge runs straight across.
 */
function canDiagramOrder(net) {
    var groups = canHubGroups(net), done = {}, order = [], inner = canInnerBridges(net);
    function groupOf(id) { for (var i = 0; i < groups.length; i++) if (groups[i].indexOf(id) >= 0) return i; return -1; }
    function place(gi, first) {
        done[gi] = true;
        var g = groups[gi].slice();
        if (first) g = [first].concat(g.filter(function (id) { return id !== first; }));
        var tail = g.filter(function (id) { var h = canHub(net, id); return inner.indexOf(h) >= 0 && !done[groupOf(h.bridge.hub)] && id !== first; });
        order = order.concat(g.filter(function (id) { return tail.indexOf(id) < 0; }), tail);
        tail.forEach(function (id) { var k = groupOf(canHub(net, id).bridge.hub); if (!done[k]) place(k, canHub(net, id).bridge.hub); });
    }
    groups.forEach(function (g, i) { if (!done[i]) place(i); });
    return order;
}

/** nets: all the system's networks, for power shared with them (optional). */
function canNetworkDiagram(net, nets) {
    var body = '', wires = '', order = canDiagramOrder(net), feeds = canFeeds(net);
    var attached = {}, loose = [], toDevice = {}, boxes = {}, FEED_STEP = CAN_TERM_H + 36, powered = canPowered(net, nets);
    order.forEach(function (id) { attached[id] = []; });
    net.devices.forEach(function (d) { (attached[d.hub] || loose).push({ item: d, type: 'device' }); });
    net.terminators.forEach(function (t) { (attached[t.hub] || loose).push({ item: t, type: 'term' }); });
    feeds.forEach(function (f) {
        var to = canFeedTarget(net, f);
        if (to && to.hub) attached[to.hub.id].push({ item: f, type: 'feed' });
        else if (to && to.device) (toDevice[to.device.id] = toDevice[to.device.id] || []).push(f);
        else loose.push({ item: f, type: 'feed' });
    });
    // Power shared with hubs of other networks: a box beside the hub with two power wires and no CAN.
    canPowerLinks(net).forEach(function (l) {
        var o = (nets || []).filter(function (n) { return n.id === l.net; })[0], oh = o ? canHub(o, l.to) : null;
        if (attached[l.hub]) {
            attached[l.hub].push({ item: { id: l.to, name: 'Power link', port: l.port, source: oh ? (o.name || 'CAN') + ' · ' + (oh.name || 'hub') : 'another network' },
                type: 'xpower' });
        }
    });
    // The other side of a CANisolator: a bridge box beside its hub.
    net.hubs.forEach(function (h) {
        if (!canIsIsolator(h) || !attached[h.id] || canInnerBridges(net).indexOf(h) >= 0) return;   // inside this network: drawn as a link
        var b = canBridge(h, nets);
        if (b || h.bridge) {
            attached[h.id].push({ item: { id: b ? b.hub.id : 'gone', name: 'Bridge to ' + (b ? canIsolatorSide(b.hub).label + ' side' : '?'),
                source: b ? (b.net.name || 'CAN') + ' · ' + (b.hub.name || 'hub') : 'a hub that no longer exists' }, type: 'bridge' });
        }
    });

    // Each hub gets a column wide enough for the items above and below it. Feeds into a device sit next to it (above a device
    // in the top row, below one in the bottom row), so room is kept above the top row for theirs.
    var x = 20, cols = {}, stackTop = 0;
    order.forEach(function (id) {
        var items = attached[id], up = items.slice(0, Math.ceil(items.length / 2)), down = items.slice(up.length);
        var n = Math.max(1, up.length, down.length), w = n * CAN_ITEM_W + (n - 1) * CAN_GAP;
        cols[id] = { x: x, w: w, up: up, down: down };
        up.forEach(function (it) { if (toDevice[it.item.id]) stackTop = Math.max(stackTop, toDevice[it.item.id].length); });
        x += w + 70;
    });
    var top = 70 + stackTop * FEED_STEP, hubY = top + CAN_ITEM_H + 60, bottomY = hubY + CAN_HUB_H + 60, maxBottom = hubY + CAN_HUB_H;
    /** Feeds into a device: stacked on its free side, each with two power wires straight into it. */
    function deviceFeeds(dev) {
        var b = boxes[dev.id];
        (toDevice[dev.id] || []).forEach(function (f, k) {
            // Wires run to the device, or for a second feed to the box between it and the device.
            var px = b.x + CAN_ITEM_W / 2 + CAN_POWER_OFFSET * 2, fy, y0, y1;
            if (b.above) { fy = b.y - (k + 1) * FEED_STEP; y0 = fy + CAN_TERM_H; y1 = b.y - k * FEED_STEP; }
            else { fy = b.y + b.h + 36 + k * FEED_STEP; y0 = fy; y1 = k ? fy - 36 : b.y + b.h; }
            body += canItemBox(net, f, 'feed', b.x, fy) + canPinLabels(f, ['plus', 'gnd'], px + 9, (y0 + y1) / 2, 'start');
            wires += canPowerPair(canSample([px, y0], [px, y1]), canPinTitle(f.name + ' → ' + dev.name + ' (power)', f, ['plus', 'gnd']));
            if (!b.above) maxBottom = Math.max(maxBottom, fy + CAN_TERM_H);
        });
    }
    order.forEach(function (id) {
        var c = cols[id], hub = canHub(net, id), mine = net.hubLinks.filter(function (l) { return l.a === id || l.b === id; });
        var links = mine.filter(function (l) { return l.data !== false; }).length, powerOnly = mine.length - links;
        var shared = c.up.concat(c.down).filter(function (it) { return it.type === 'xpower'; }).length;
        var bridged = c.up.concat(c.down).filter(function (it) { return it.type === 'bridge'; }).length, iso = canIsIsolator(hub);
        function place(list, y, above) {
            var span = list.length * CAN_ITEM_W + (list.length - 1) * CAN_GAP, x0 = c.x + (c.w - span) / 2;
            list.forEach(function (it, i) {
                var ix = x0 + i * (CAN_ITEM_W + CAN_GAP), h = CAN_ITEM_HEIGHT[it.type], cx = ix + CAN_ITEM_W / 2;
                var iy = above ? y + CAN_ITEM_H - h : y, y0 = above ? iy + h : hubY + CAN_HUB_H, y1 = above ? hubY : iy;
                body += canItemBox(net, it.item, it.type, ix, iy);
                boxes[it.item.id] = { x: ix, y: iy, h: h, above: above };
                var port = it.type !== 'bridge' ? canPort(hub, it.item.port) : null;
                // Left of a CAN pair (power runs on its right); right of power-only wires.
                var onLeft = it.type === 'device' || it.type === 'term';
                if (port) body += canPortLabel(port, onLeft ? cx - 7 : cx + 7, above ? hubY - 5 : hubY + CAN_HUB_H + 12, onLeft ? 'end' : 'start');
                var title = it.item.name + ' ⇄ ' + hub.name, mid = (y0 + y1) / 2;
                if (it.type === 'bridge') {
                    wires += canBridgeLine(canSample([cx - 8, y0], [cx - 8, y1]), 'CANisolator bridge to ' + it.item.source + ' (routes only)') +
                        canPowerPair(canSample([cx + 8, y0], [cx + 8, y1]), 'Power shared with ' + it.item.source);
                } else if (it.type === 'xpower') {
                    wires += canPowerPair(canSample([cx, y0], [cx, y1]), 'Power shared with ' + it.item.source);
                } else if (it.type === 'feed') {
                    wires += canPowerPair(canSample([cx, y0], [cx, y1]), canPinTitle(title + ' (power)', it.item, ['plus', 'gnd']));
                    body += canPinLabels(it.item, ['plus', 'gnd'], cx + 9, mid, 'start');
                } else if (it.type === 'device') {
                    wires += canTwistedPair(canSample([cx, y0], [cx, y1]), canPinTitle(title, it.item, ['h', 'l']));
                    body += canPinLabels(it.item, ['h', 'l'], cx - 9, mid, 'end');
                    if (it.item.power) {
                        wires += canPowerPair(canSample([cx + CAN_POWER_OFFSET, y0], [cx + CAN_POWER_OFFSET, y1]), canPinTitle(title + ' (power)', it.item, ['plus', 'gnd']));
                        body += canPinLabels(it.item, ['plus', 'gnd'], cx + CAN_POWER_OFFSET + 9, mid, 'start');
                    }
                } else {
                    wires += canTwistedPair(canSample([cx, y0], [cx, y1]), title);
                }
                if (!above) maxBottom = Math.max(maxBottom, iy + h);
            });
        }
        place(c.up, top, true);
        place(c.down, bottomY, false);
        c.up.concat(c.down).forEach(function (it) { if (it.type === 'device') deviceFeeds(it.item); });
        var side = iso ? canIsolatorSide(hub) : null, nPorts = canHubPorts(hub).length, used = nPorts ? canHubPortsUsed(net, id) : 0;
        body += '<g class="can-hub' + (iso ? ' can-hub-iso' : '') + '" data-can-item="' + hdEsc(id) + '"><title>' + hdEsc(hub.name +
                (iso ? ' — CANisolator side ' + side.label + ' (ports ' + side.ports.join(', ') + '), onboard 120 Ω ' + (hub.termination ? 'on' : 'off') : '') +
                (hub.notes ? ' — ' + hub.notes : '')) + '</title>' +
            '<rect class="can-hub-box" x="' + c.x + '" y="' + hubY + '" width="' + c.w + '" height="' + CAN_HUB_H + '" rx="6"/>' +
            '<text class="title" x="' + (c.x + 10) + '" y="' + (hubY + 17) + '">' + hdEsc(iso ? hdClip(hub.name || '(no name)', Math.floor((c.w - 96) / 7)) : hub.name || '(no name)') + '</text>' +
            (iso ? '<rect class="' + (hub.termination ? 'can-term-on' : 'can-term-off') + '" x="' + (c.x + c.w - 72) + '" y="' + (hubY + 6) + '" width="64" height="16" rx="8"/>' +
                '<text class="can-term-text" x="' + (c.x + c.w - 40) + '" y="' + (hubY + 18) + '" text-anchor="middle">' + (hub.termination ? '120 Ω on' : 'Term off') + '</text>' : '') +
            '<text class="sub" x="' + (c.x + 10) + '" y="' + (hubY + 31) + '">' + hdEsc(hdClip([iso ? 'CANisolator ' + side.label : nPorts ? 'Hub' : 'Hub · ' + (c.up.length + c.down.length - shared - bridged) + ' connected', nPorts ? 'ports ' + used + '/' + nPorts : '',
                links ? links + ' hub link' + (links === 1 ? '' : 's') : '', powerOnly + shared ? powerOnly + shared + ' power link' + (powerOnly + shared === 1 ? '' : 's') : '',
                powered.hubs[id] ? 'powered' : ''].filter(Boolean).join(' · '), Math.floor((c.w - 20) / 5.2))) + '</text></g>';
    });
    // Hub links: neighbours in the row straight across; others as a curve under everything. A link carrying CAN is a twisted pair,
    // with the power wires beside it when power reaches it; a power-only link is the power wires alone.
    var under = 0, linkY = hubY + CAN_HUB_H / 2;
    net.hubLinks.forEach(function (l) {
        var a = cols[l.a], b = cols[l.b], aId = l.a, bId = l.b;
        if (!a || !b) return;
        if (a.x > b.x) { var t = a; a = b; b = t; aId = l.b; bId = l.a; }
        var title = canHub(net, l.a).name + ' ⇄ ' + canHub(net, l.b).name, data = l.data !== false;
        var power = l.power !== false && (!data || powered.hubs[l.a]), off = data ? 12 : 0;
        var pa = canPort(canHub(net, aId), (l.ports || {})[aId]), pb = canPort(canHub(net, bId), (l.ports || {})[bId]);
        if (Math.abs(order.indexOf(l.a) - order.indexOf(l.b)) === 1) {
            if (pa) body += canPortLabel(pa, a.x + a.w + 4, linkY - 9, 'start');
            if (pb) body += canPortLabel(pb, b.x - 4, linkY - 9, 'end');
            if (data) wires += canTwistedPair(canSample([a.x + a.w, linkY], [b.x, linkY]), title);
            if (power) wires += canPowerPair(canSample([a.x + a.w, linkY + off], [b.x, linkY + off]), title + (data ? ' (power)' : ' (power only, no CAN)'));
        } else {
            var dip = maxBottom + 40 + 24 * under++, p0 = [a.x + a.w / 2, hubY + CAN_HUB_H], p1 = [b.x + b.w / 2, hubY + CAN_HUB_H];
            if (pa) body += canPortLabel(pa, p0[0] - 8, p0[1] + 12, 'end');
            if (pb) body += canPortLabel(pb, p1[0] + 8, p1[1] + 12, 'start');
            if (data) wires += canTwistedPair(canSample(p0, p1, [p0[0], dip], [p1[0], dip]), title);
            if (power) {
                var q0 = [p0[0] + off, p0[1]], q1 = [p1[0] - off, p1[1]];
                wires += canPowerPair(canSample(q0, q1, [q0[0], dip - off], [q1[0], dip - off]), title + (data ? ' (power)' : ' (power only, no CAN)'));
            }
        }
    });
    // A CANisolator with both sides here: the bridge between them, dashed (frames only through its routes), with the shared power.
    var drawn = {};
    canInnerBridges(net).forEach(function (h) {
        var other = h.bridge.hub, a = cols[h.id], b = cols[other], pair = [h.id, other].sort().join('|');
        if (!a || !b || drawn[pair]) return;   // once per pair
        drawn[pair] = true;
        if (a.x > b.x) { var t = a; a = b; b = t; }
        var title = 'CANisolator bridge ' + (h.name || '') + ' ⇄ ' + (canHub(net, other).name || '') + ': frames cross only through its routes; +12 V and ground shared';
        if (Math.abs(order.indexOf(h.id) - order.indexOf(other)) === 1) {
            wires += canBridgeLine(canSample([a.x + a.w, linkY - 6], [b.x, linkY - 6]), title) + canPowerPair(canSample([a.x + a.w, linkY + 8], [b.x, linkY + 8]), title);
        } else {
            var dip = maxBottom + 40 + 24 * under++, p0 = [a.x + a.w / 2 - 20, hubY + CAN_HUB_H], p1 = [b.x + b.w / 2 - 20, hubY + CAN_HUB_H];
            wires += canBridgeLine(canSample(p0, p1, [p0[0], dip], [p1[0], dip]), title) +
                canPowerPair(canSample([p0[0] + 12, p0[1]], [p1[0] - 12, p1[1]], [p0[0] + 12, dip - 12], [p1[0] - 12, dip - 12]), title);
        }
    });
    var height = Math.max(maxBottom + 30 + 24 * under, hubY + CAN_HUB_H + 30);
    // Anything not on a hub, in a row underneath (feeds into those devices go below them).
    if (loose.length) {
        var ly = height + 24;
        body += '<text class="sub" x="20" y="' + (ly - 8) + '">' + (net.hubs.length ? 'Not connected to a hub' : 'No hubs yet') + '</text>';
        maxBottom = ly + CAN_ITEM_H;
        loose.forEach(function (it, i) {
            var ix = 20 + i * (CAN_ITEM_W + CAN_GAP);
            body += canItemBox(net, it.item, it.type, ix, ly);
            boxes[it.item.id] = { x: ix, y: ly, h: CAN_ITEM_HEIGHT[it.type], above: false };
            if (it.type === 'device') deviceFeeds(it.item);
        });
        height = maxBottom + 20;
        x = Math.max(x, 20 + loose.length * (CAN_ITEM_W + CAN_GAP) + 50);
    }
    var width = Math.max(x - 50, 640) + 20, speed = canBitrate(net.bitrate);
    var head = '<text class="title" x="20" y="24" style="font-size:15px">' + hdEsc(net.name || 'CAN network') + '</text>' +
        '<text class="sub" x="20" y="42">' + hdEsc([speed ? canBitrateText(speed) : 'speed not set', canTerminationText(net), net.devices.length + ' device' + (net.devices.length === 1 ? '' : 's'),
            feeds.length ? feeds.length + ' power feed' + (feeds.length === 1 ? '' : 's') : ''].filter(Boolean).join(' · ')) + '</text>';
    function key(dx, color, label) {
        return '<line x1="' + dx + '" y1="6" x2="' + (dx + 22) + '" y2="6" stroke="' + color + '" stroke-width="3"/><text x="' + (dx + 27) + '" y="10">' + label + '</text>';
    }
    head += '<g transform="translate(' + (width - 300) + ',16)">' + key(0, CAN_H_COLOR, 'CAN-H') + key(72, CAN_L_COLOR, 'CAN-L') +
        key(144, CAN_PLUS_COLOR, '+12 V') + key(216, CAN_GND_COLOR, 'GND') + '<text class="sub" x="0" y="28">CAN wires twisted; power alongside</text></g>';
    var style = '<style>.can-hub-box{fill:#e3ecf7;stroke:#3a5f8a;stroke-width:1.5}.can-term-on{fill:#e8f5e9;stroke:#2e7d32}' +
        '.can-term-off{fill:#f2f2f2;stroke:#aaa}.can-term-text{font-size:10px}.can-bad{fill:#c62828;font-weight:bold}' +
        '.can-pin{font-size:9px;fill:#333}.can-port{font-size:10px;font-weight:bold;fill:#3a5f8a}.can-pwr{fill:#ffebee;stroke:#d32f2f}.can-pwr-text{fill:#b71c1c;font-weight:bold}.can-feed-head{fill:#ffe3e3;stroke:#555;stroke-width:1}' +
        '.can-hub-iso .can-hub-box{fill:#efe7f7;stroke:' + CAN_BRIDGE_COLOR + '}.can-bridge-head{fill:#e6dcf2;stroke:#555;stroke-width:1}' +
        '.can-item,.can-hub{cursor:pointer}.can-item:hover .head,.can-item:hover .can-feed-head,.can-item:hover .can-bridge-head,.can-hub:hover rect{stroke:#E31837;stroke-width:2}</style>';
    return { svg: hdSvg(width, height, style + head + wires + body), width: width, height: height };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { canNewNetwork: canNewNetwork, canBitrate: canBitrate, canBitrateText: canBitrateText, canTerminations: canTerminations,
        canHubGroups: canHubGroups, canNetworkChecks: canNetworkChecks, canNetworkDiagram: canNetworkDiagram, canSetHubLink: canSetHubLink,
        canRemoveHub: canRemoveHub, canRemoveDevice: canRemoveDevice, canFeeds: canFeeds, canFeedTarget: canFeedTarget,
        canPowered: canPowered, canPowerPair: canPowerPair, canHubLink: canHubLink, canHubPowerLinked: canHubPowerLinked,
        canPowerLinks: canPowerLinks, canPowerLinked: canPowerLinked, canSetPowerLink: canSetPowerLink, canForgetPowerLinks: canForgetPowerLinks, canPinRoles: canPinRoles, canFunctionRole: canFunctionRole, canNetBus: canNetBus,
        canIsIsolator: canIsIsolator, canIsolatorSide: canIsolatorSide, canBridge: canBridge, canSetHubType: canSetHubType, canSetBridge: canSetBridge,
        canHubPortsUsed: canHubPortsUsed, canSegments: canSegments, canDiagramOrder: canDiagramOrder, canInnerBridges: canInnerBridges, canTerminationText: canTerminationText, canPortChecks: canPortChecks, canHubPorts: canHubPorts, canPort: canPort, canAddPort: canAddPort, canRemovePort: canRemovePort,
        canHubConnections: canHubConnections, canSetConnectionPort: canSetConnectionPort, canPortMap: canPortMap, canSetSide: canSetSide, canBridgeFeeds: canBridgeFeeds, CAN_ISOLATOR_SIDES: CAN_ISOLATOR_SIDES,
        canPinText: canPinText, canFindPin: canFindPin, canSuggestPins: canSuggestPins, canRenameConnector: canRenameConnector, canPinUses: canPinUses, canDeviceBitrate: canDeviceBitrate, canTwistedPair: canTwistedPair, canSample: canSample };
}
