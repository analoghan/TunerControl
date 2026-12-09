/**
 * test-harness-can.js — Tests for harness/harness-can.js: CAN network checks and diagrams.
 */

function hcNet() {
  // ECU and dash on hub A, PDM on hub B (wired to A); ECU terminated, a terminator on hub B.
  var n = canNewNetwork('CAN 1');
  n.bitrate = 1000;
  n.hubs = [{ id: 'A', name: 'Hub A', notes: '' }, { id: 'B', name: 'Hub B', notes: '' }];
  n.hubLinks = [{ a: 'A', b: 'B' }];
  n.devices = [{ id: 'd1', name: 'M142', hub: 'A', termination: true, bitrate: '', notes: '' },
               { id: 'd2', name: 'Dash', hub: 'A', termination: false, bitrate: '1000', notes: '' },
               { id: 'd3', name: 'PDM30', hub: 'B', termination: false, bitrate: '', notes: '' }];
  n.terminators = [{ id: 't1', name: 'End B', hub: 'B' }];
  return n;
}

function hcFind(checks, text) {
  return checks.filter(function (c) { return c.message.indexOf(text) >= 0; });
}

describe('CAN networks — checks', function () {
  it('accepts a bus with two terminations, one speed and every hub connected', function () {
    assert.deepEqual(canNetworkChecks(hcNet()), []);
    assert.equal(canTerminations(hcNet()), 2);
  });

  it('counts terminations: none, one, three', function () {
    var n = hcNet();
    n.devices[0].termination = false; n.terminators = [];
    assert.equal(hcFind(canNetworkChecks(n), 'No termination')[0].severity, 'error');
    n.devices[0].termination = true;
    assert.equal(hcFind(canNetworkChecks(n), 'Only one termination').length, 1);
    n = hcNet(); n.devices[2].termination = true;
    var three = hcFind(canNetworkChecks(n), '3 terminations')[0];
    assert.equal(three.severity, 'warning');
    assert.ok(three.message.indexOf('40 Ω') >= 0, 'bus resistance with three');
  });

  it('a terminator not plugged into a hub does not count', function () {
    var n = hcNet();
    n.terminators[0].hub = '';
    assert.equal(canTerminations(n), 1);
    assert.equal(hcFind(canNetworkChecks(n), 'not plugged into a hub').length, 1);
  });

  it('flags a device at a different speed, and reads speeds written with units', function () {
    var n = hcNet();
    n.devices[1].bitrate = '500 kbit/s';
    var c = hcFind(canNetworkChecks(n), 'Runs at 500 kbit/s')[0];
    assert.equal(c.where, 'Dash');
    assert.ok(c.message.indexOf('1 Mbit/s') >= 0);
    assert.equal(canBitrate('1 Mbit/s'), 1000);
    assert.equal(canBitrate(''), null);
    assert.equal(canDeviceBitrate(n, n.devices[0]), 1000, 'blank = the network speed');
  });

  it('finds hubs that are not wired to the others and devices with no hub', function () {
    var n = hcNet();
    canSetHubLink(n, 'B', 'A', false);
    assert.equal(n.hubLinks.length, 0);
    assert.equal(hcFind(canNetworkChecks(n), 'Not wired to Hub A')[0].where, 'Hub B');
    n.devices[2].hub = '';
    assert.equal(hcFind(canNetworkChecks(n), 'Not connected to a hub')[0].where, 'PDM30');
  });

  it('removing a hub disconnects what was plugged into it', function () {
    var n = hcNet();
    canRemoveHub(n, 'B');
    assert.deepEqual(n.hubLinks, []);
    assert.equal(n.devices[2].hub, '');
    assert.equal(n.terminators[0].hub, '');
  });
});

describe('CAN networks — diagram', function () {
  it('draws hubs, devices and terminators joined by twisted pairs', function () {
    var d = canNetworkDiagram(hcNet());
    assert.ok(d.svg.indexOf('<svg') === 0);
    assert.equal((d.svg.match(/class="can-pair"/g) || []).length, 5, '3 devices + 1 terminator + 1 hub link');
    assert.equal((d.svg.match(/class="can-hub"/g) || []).length, 2);
    assert.ok(d.svg.indexOf('120 Ω on') >= 0 && d.svg.indexOf('Term off') >= 0);
    assert.ok(d.svg.indexOf('120 Ω terminator') >= 0);
    assert.ok(d.svg.indexOf('1 Mbit/s') >= 0);
    assert.ok(d.svg.indexOf('data-can-item="d1"') >= 0, 'clickable devices');
  });

  it('shows items not on a hub separately and links between non-neighbouring hubs as a curve', function () {
    var n = hcNet();
    n.hubs.push({ id: 'C', name: 'Hub C', notes: '' });
    canSetHubLink(n, 'B', 'C', true);
    canSetHubLink(n, 'A', 'C', true);   // A and C are not next to each other in the row
    n.devices.push({ id: 'd4', name: 'Loose', hub: '', termination: false, bitrate: '', notes: '' });
    var d = canNetworkDiagram(n);
    assert.ok(d.svg.indexOf('Not connected to a hub') >= 0);
    assert.equal((d.svg.match(/class="can-pair"/g) || []).length, 7, '3 + 1 terminator + 3 hub links');
  });

  it('twists the two wires around the path', function () {
    var pair = canTwistedPair(canSample([0, 0], [100, 0]), 'x');
    var pts = pair.match(/points="([^"]+)"/g);
    assert.equal(pts.length, 4, 'two wires, each with an edge');
    var ys = pts[3].replace(/points="|"/g, '').split(' ').map(function (p) { return parseFloat(p.split(',')[1]); });
    assert.ok(Math.max.apply(null, ys) > 2 && Math.min.apply(null, ys) < -2, 'CAN-H swings to both sides');
  });
});

describe('CAN networks — power', function () {
  function powered() {
    var n = hcNet();
    n.devices[1].power = true;   // Dash on hub A, powered through its CAN connection
    n.feeds = [{ id: 'f1', name: 'Switched 12V', source: 'PDM30 OUT 5', to: 'hub:B', notes: '' }];
    return n;
  }

  it('power fed into one hub reaches devices on hubs wired to it', function () {
    var n = powered();
    assert.deepEqual(canNetworkChecks(n), []);
    assert.ok(canPowered(n).devices.d2);
  });

  it('warns about a powered device with no feed reaching it, and about loose or sourceless feeds', function () {
    var n = powered();
    canSetHubLink(n, 'A', 'B', false);   // hub A no longer gets B's power
    assert.equal(hcFind(canNetworkChecks(n), 'no power feed reaches its hub')[0].where, 'Dash');
    n = powered();
    n.feeds = [];
    assert.equal(hcFind(canNetworkChecks(n), 'the network has no power feed').length, 1);
    n = powered();
    n.feeds[0].to = ''; n.feeds[0].source = '';
    var c = canNetworkChecks(n);
    assert.equal(hcFind(c, 'not connected to a hub or device').length, 1);
    assert.equal(hcFind(c, 'has no source').length, 1);
  });

  it('a feed into a device powers that device; removing the device or its hub disconnects feeds', function () {
    var n = hcNet();
    n.feeds = [{ id: 'f1', name: 'Dash feed', source: 'Battery', to: 'device:d2' }];
    assert.ok(canPowered(n).devices.d2);
    assert.equal(canFeedTarget(n, n.feeds[0]).device.name, 'Dash');
    canRemoveDevice(n, 'd2');
    assert.equal(n.feeds[0].to, '');
    n = powered();
    canRemoveHub(n, 'B');
    assert.equal(n.feeds[0].to, '');
  });

  it('older networks without feeds still work', function () {
    var n = hcNet();
    delete n.feeds;
    assert.deepEqual(canNetworkChecks(n), []);
    assert.ok(canNetworkDiagram(n).svg.indexOf('<svg') === 0);
  });

  it('draws two power wires beside a powered connection and into the network from each feed', function () {
    var d = canNetworkDiagram(powered());
    assert.equal((d.svg.match(/class="can-power"/g) || []).length, 3, 'Dash link, the feed into hub B, and the powered hub link A ⇄ B');
    assert.equal((d.svg.match(/class="can-pair"/g) || []).length, 5, 'CAN pairs unchanged; a feed has no CAN wires');
    assert.ok(d.svg.indexOf('Power from PDM30 OUT 5') >= 0);
    assert.ok(d.svg.indexOf('>PWR<') >= 0, 'badge on the powered device');
    var n = hcNet();
    n.feeds = [{ id: 'f1', name: 'Dash feed', source: 'Battery', to: 'device:d2' }];
    d = canNetworkDiagram(n);
    assert.ok(d.svg.indexOf('Dash feed') >= 0, 'the feed is drawn next to Dash');
    assert.equal((d.svg.match(/class="can-power"/g) || []).length, 1);
    var pair = canPowerPair(canSample([0, 0], [100, 0]), 'x');
    assert.equal((pair.match(/<polyline/g) || []).length, 4, '+12 V and ground, each with an edge');
  });
});

function hcPin(cavity, fn) {
  return { cavity: cavity, terminal: '', wirePn: '', wire: 'TXL 22 YEL', function: fn, note: '', remote: '' };
}

function hcMembers() {
  // An engine harness with the M142's three buses and a chassis harness with the dash connector.
  return [{ id: 'eng', name: 'Engine', model: { connectors: [{ id: 'M142.C', title: '', pins: [
      hcPin('14', 'M142 CAN1 High'), hcPin('15', 'M142 CAN1 Low'), hcPin('16', 'M142 CAN2 High'), hcPin('17', 'M142 CAN2 Low'),
      hcPin('18', 'CAN Bus 3 High'), hcPin('19', 'CAN Bus 3 Low')] }], splices: [] } },
    { id: 'chas', name: 'Chassis', model: { connectors: [{ id: 'DASH', title: '', pins: [
      hcPin('1', 'CAN 1 High'), hcPin('2', 'CAN 1 Low'), hcPin('3', 'CAN 1 Power'), hcPin('4', 'CAN 1 Ground'), hcPin('5', 'Canister Vent Ground')] }],
      splices: [] } }];
}

function hcLinked() {
  var n = hcNet();
  n.devices[0].pins = { h: { harness: 'eng', connector: 'M142.C', cavity: '14' }, l: { harness: 'eng', connector: 'M142.C', cavity: '15' } };
  n.devices[1].power = true;
  n.devices[1].pins = { h: { harness: 'chas', connector: 'DASH', cavity: '1' }, l: { harness: 'chas', connector: 'DASH', cavity: '2' },
    plus: { harness: 'chas', connector: 'DASH', cavity: '3' }, gnd: { harness: 'chas', connector: 'DASH', cavity: '4' } };
  n.feeds = [{ id: 'f1', name: 'Switched 12V', source: 'PDM30 OUT 5', to: 'hub:B', notes: '' }];
  return n;
}

describe('CAN networks — harness pins', function () {
  it('reads CAN wires from pin functions', function () {
    assert.deepEqual(canFunctionRole('CAN 1 High'), { role: 'h', buses: ['1'] });
    assert.deepEqual(canFunctionRole('M142 CAN2 Low'), { role: 'l', buses: ['2'] });
    assert.deepEqual(canFunctionRole('CAN Bus 3 High'), { role: 'h', buses: ['3'] });
    assert.deepEqual(canFunctionRole('CAN 1/2 Power'), { role: 'plus', buses: ['1', '2'] });
    assert.deepEqual(canFunctionRole('CAN Power Ground'), { role: 'gnd', buses: [] });
    assert.equal(canFunctionRole('CANH').role, 'h');
    assert.equal(canFunctionRole('Canister Vent Ground'), null, 'not CAN');
    assert.equal(canFunctionRole('E888 CAN Connection'), null, 'no wire named');
    assert.equal(canNetBus({ name: 'CAN 2' }), '2');
    assert.equal(canNetBus({ name: 'Main bus' }), '');
  });

  it('suggests pins from a connector, using the bus number when it has several', function () {
    var m = hcMembers(), n = hcNet(), d = n.devices[0];
    assert.deepEqual(canSuggestPins(n, d, false, m, 'eng', 'M142.C'), { h: '14', l: '15' }, 'network CAN 1');
    n.name = 'Main bus';
    assert.deepEqual(canSuggestPins(n, d, false, m, 'eng', 'M142.C'), {}, 'three buses and no number: unsure');
    d.pins = { h: { harness: 'eng', connector: 'M142.C', cavity: '18' } };
    assert.deepEqual(canSuggestPins(n, d, false, m, 'eng', 'M142.C'), { h: '18', l: '19' }, 'the bus of the pin already linked');
    var dash = n.devices[1];
    dash.power = true;
    assert.deepEqual(canSuggestPins(n, dash, false, m, 'chas', 'DASH'), { h: '1', l: '2', plus: '3', gnd: '4' });
    assert.deepEqual(canSuggestPins(n, { id: 'f' }, true, m, 'chas', 'DASH'), { plus: '3', gnd: '4' }, 'a feed has power wires only');
  });

  it('accepts pins that exist and match their functions', function () {
    assert.deepEqual(canNetworkChecks(hcLinked(), hcMembers()), []);
    assert.deepEqual(canNetworkChecks(hcLinked()), [], 'no pin checks without the harnesses');
  });

  it('flags pins that are gone, swapped, used twice or on another bus', function () {
    var m = hcMembers(), n = hcLinked(), ecu = n.devices[0], dash = n.devices[1];
    ecu.pins.h.cavity = '99';
    assert.equal(hcFind(canNetworkChecks(n, m), 'has no cavity 99').length, 1);
    ecu.pins.h = { harness: 'gone', connector: 'X', cavity: '1' };
    assert.equal(hcFind(canNetworkChecks(n, m), 'not in this system').length, 1);
    ecu.pins.h = { harness: 'eng', connector: 'M142.X', cavity: '1' };
    assert.equal(hcFind(canNetworkChecks(n, m), 'has no connector M142.X').length, 1);
    ecu.pins.h = { harness: 'eng', connector: 'M142.C', cavity: '' };
    assert.equal(hcFind(canNetworkChecks(n, m), 'pick the pin').length, 1);
    ecu.pins.h = { harness: 'eng', connector: 'M142.C', cavity: '15' };
    var c = canNetworkChecks(n, m);
    assert.equal(hcFind(c, 'whose function is "M142 CAN1 Low"').length, 1, 'CAN-H on a CAN-L pin');
    assert.equal(hcFind(c, 'is used for both M142 CAN-H and M142 CAN-L')[0].severity, 'error');
    ecu.pins = { h: { harness: 'eng', connector: 'M142.C', cavity: '16' }, l: { harness: 'eng', connector: 'M142.C', cavity: '15' } };
    c = canNetworkChecks(n, m);
    assert.equal(hcFind(c, 'but this network is CAN 1').length, 1);
    assert.equal(hcFind(c, 'different CAN buses (CAN 1, CAN 2)').length, 1);
    dash.power = false;
    dash.pins.plus.cavity = '99';
    assert.equal(hcFind(canNetworkChecks(n, m), 'cavity 99').length, 0, 'power pins of an unpowered device are not checked');
  });

  it('follows a renamed connector and lists the pins each harness has linked', function () {
    var n = hcLinked(), nets = [n];
    assert.ok(canRenameConnector(nets, 'eng', 'M142.C', 'ECU.C'));
    assert.equal(n.devices[0].pins.h.connector, 'ECU.C');
    assert.equal(canRenameConnector(nets, 'chas', 'M142.C', 'X'), false, 'only links into that harness');
    var uses = canPinUses(nets, 'chas');
    assert.deepEqual(Object.keys(uses).sort(), ['DASH|1', 'DASH|2', 'DASH|3', 'DASH|4']);
    assert.equal(uses['DASH|3'][0].role, 'plus');
    assert.equal(uses['DASH|3'][0].item.name, 'Dash');
  });

  it('labels the wires with their pins in the diagram', function () {
    var svg = canNetworkDiagram(hcLinked()).svg;
    assert.ok(svg.indexOf('>H M142.C.14<') >= 0 && svg.indexOf('>L M142.C.15<') >= 0, 'CAN pins');
    assert.ok(svg.indexOf('>+ DASH.3<') >= 0 && svg.indexOf('>− DASH.4<') >= 0, 'power pins');
    assert.ok(svg.indexOf('M142 ⇄ Hub A — CAN-H M142.C.14, CAN-L M142.C.15') >= 0, 'tooltip');
    assert.equal(canPinText({ connector: 'M142.C', cavity: '14' }), 'M142.C.14');
  });
});

describe('CAN networks — power links', function () {
  function twoBuses() {
    // CAN 1: the hcNet bus, fed on hub B. CAN 2: hub X (a second bus in the same power hub as B) with a keypad powered over CAN.
    var a = hcNet();
    a.feeds = [{ id: 'f1', name: 'Switched 12V', source: 'PDM30 OUT 5', to: 'hub:B', notes: '' }];
    var b = canNewNetwork('CAN 2');
    b.hubs = [{ id: 'X', name: 'Hub X', notes: '' }];
    b.devices = [{ id: 'k', name: 'Keypad', hub: 'X', termination: true, bitrate: '', power: true, notes: '' },
                 { id: 'e', name: 'E888', hub: 'X', termination: true, bitrate: '', notes: '' }];
    return [a, b];
  }

  it('a link can carry CAN, power or both', function () {
    var n = hcNet();
    assert.ok(canHubLinked(n, 'A', 'B') && canHubPowerLinked(n, 'A', 'B'), 'an older link carries both');
    canSetHubLink(n, 'A', 'B', false, 'data');
    assert.ok(!canHubLinked(n, 'A', 'B') && canHubPowerLinked(n, 'A', 'B'), 'power only');
    canSetHubLink(n, 'A', 'B', false, 'power');
    assert.equal(n.hubLinks.length, 0, 'a link with neither goes');
    canSetHubLink(n, 'A', 'B', true, 'power');
    assert.deepEqual(n.hubLinks, [{ a: 'A', b: 'B', data: false, power: true }]);
  });

  it('power crosses a power-only link, CAN does not — and the reverse', function () {
    var n = hcNet();
    n.devices[1].power = true;   // Dash on hub A
    n.feeds = [{ id: 'f1', name: 'Feed', source: 'PDM', to: 'hub:B', notes: '' }];
    canSetHubLink(n, 'A', 'B', false, 'data');
    assert.ok(canPowered(n).devices.d2, 'power reaches A');
    var split = hcFind(canNetworkChecks(n), 'for CAN')[0];
    assert.equal(split.severity, 'error');
    assert.ok(split.message.indexOf('power-only link') >= 0, 'explains the split');
    n = hcNet(); n.devices[1].power = true; n.feeds = [{ id: 'f1', name: 'Feed', source: 'PDM', to: 'hub:B', notes: '' }];
    canSetHubLink(n, 'A', 'B', false, 'power');
    assert.ok(!canPowered(n).devices.d2, 'a CAN-only link carries no power');
    assert.equal(hcFind(canNetworkChecks(n), 'no power feed reaches its hub').length, 1);
  });

  it('shares power with a hub of another network', function () {
    var nets = twoBuses(), a = nets[0], b = nets[1];
    assert.equal(hcFind(canNetworkChecks(b, null, nets), 'the network has no power feed').length, 1);
    canSetPowerLink(b, 'X', a, 'B', true);
    assert.deepEqual(a.powerLinks, [{ hub: 'B', net: b.id, to: 'X' }], 'stored on both networks');
    assert.ok(canPowerLinked(a, 'B', b, 'X'));
    assert.ok(canPowered(b, nets).devices.k, 'the keypad gets CAN 1\'s feed');
    assert.ok(canPowered(b, nets).hubs.X);
    assert.deepEqual(canNetworkChecks(b, null, nets), []);
    assert.ok(!canPowered(b).devices.k, 'without the other networks it cannot tell');
    assert.deepEqual(canHubGroups(a), [['A', 'B']], 'no CAN between the networks');
  });

  it('removing a hub or network drops its power links', function () {
    var nets = twoBuses(), a = nets[0], b = nets[1];
    canSetPowerLink(b, 'X', a, 'B', true);
    canRemoveHub(a, 'B', nets);
    assert.deepEqual(a.powerLinks, []);
    assert.deepEqual(b.powerLinks, []);
    nets = twoBuses(); a = nets[0]; b = nets[1];
    canSetPowerLink(b, 'X', a, 'B', true);
    canForgetPowerLinks([b], a.id);
    assert.deepEqual(b.powerLinks, []);
    b.powerLinks = [{ hub: 'X', net: 'gone', to: 'Q' }];
    assert.equal(hcFind(canNetworkChecks(b, null, [b]), 'no longer exists').length, 1);
  });

  it('draws power-only links and power shared with another network', function () {
    var n = hcNet();
    canSetHubLink(n, 'A', 'B', false, 'data');
    var svg = canNetworkDiagram(n).svg;
    assert.equal((svg.match(/class="can-pair"/g) || []).length, 4, 'three devices and the terminator; no CAN between the hubs');
    assert.ok(svg.indexOf('Hub A ⇄ Hub B (power only, no CAN)') >= 0);
    var nets = twoBuses();
    canSetPowerLink(nets[1], 'X', nets[0], 'B', true);
    svg = canNetworkDiagram(nets[1], nets).svg;
    assert.ok(svg.indexOf('Shared with CAN 1 · Hub B') >= 0, 'a box for the other network\'s hub');
    assert.ok(svg.indexOf('data-can-item="B"') >= 0, 'clicking it goes to that hub');
    assert.ok(svg.indexOf('1 power link') >= 0 && svg.indexOf('powered') >= 0);
    assert.equal((svg.match(/class="can-power"/g) || []).length, 2, 'the shared power and the keypad');
  });
});

describe('CAN networks — CANisolator bridge', function () {
  function isoNets() {
    // Chassis bus: ABS and the isolator's 1A side (ABS terminated, isolator end terminated onboard).
    // ECU bus: M142, dash, PDM on the 1B–5B side (M142 terminated, onboard termination on).
    var a = canNewNetwork('Chassis CAN'), b = canNewNetwork('ECU CAN');
    a.hubs = [{ id: 'IA', name: 'Isolator', notes: '' }];
    a.devices = [{ id: 'abs', name: 'ABS', hub: 'IA', termination: true, bitrate: '', notes: '' }];
    b.hubs = [{ id: 'IB', name: 'Isolator B', notes: '' }];
    b.devices = [{ id: 'm', name: 'M142', hub: 'IB', termination: true, bitrate: '', notes: '' },
                 { id: 'd', name: 'Dash', hub: 'IB', termination: false, bitrate: '', power: true, notes: '' },
                 { id: 'p', name: 'PDM30', hub: 'IB', termination: false, bitrate: '', notes: '' }];
    var nets = [a, b];
    canSetHubType(nets, a, a.hubs[0], 'isolator', 'A');
    canSetBridge(nets, a, a.hubs[0], b, b.hubs[0]);
    a.hubs[0].termination = true; b.hubs[0].termination = true;
    b.feeds = [{ id: 'f', name: 'Feed', source: 'PDM30 OUT 3', to: 'hub:IB', notes: '' }];
    a.devices[0].port = a.hubs[0].ports[0].id;
    ['m', 'd', 'p'].forEach(function (id, i) { b.devices[i].port = b.hubs[0].ports[i].id; });
    b.feeds[0].port = b.hubs[0].ports[3].id;
    return nets;
  }

  it('bridges two networks, the other hub on the opposite side', function () {
    var nets = isoNets(), a = nets[0], b = nets[1];
    assert.equal(b.hubs[0].type, 'isolator');
    assert.equal(canIsolatorSide(b.hubs[0]).label, '1B–5B');
    assert.deepEqual(a.hubs[0].bridge, { net: b.id, hub: 'IB' });
    assert.deepEqual(b.hubs[0].bridge, { net: a.id, hub: 'IA' });
    canSetHubType(nets, a, a.hubs[0], 'isolator', 'B');
    assert.equal(b.hubs[0].side, 'A', 'changing one side flips the other');
  });

  it('counts each side\'s onboard termination on its own bus', function () {
    var nets = isoNets();
    assert.equal(canTerminations(nets[0]), 2);
    assert.equal(canTerminations(nets[1]), 2);
    assert.deepEqual(canNetworkChecks(nets[0], null, nets), []);
    assert.deepEqual(canNetworkChecks(nets[1], null, nets), []);
    nets[1].hubs[0].termination = false;
    assert.equal(hcFind(canNetworkChecks(nets[1], null, nets), 'Only one termination').length, 1);
    assert.equal(canTerminations(nets[0]), 2, 'the other side is unaffected');
  });

  it('shares power across the bridge', function () {
    var nets = isoNets();
    nets[0].devices[0].power = true;
    assert.ok(canPowered(nets[1], nets).devices.d, 'the dash gets the feed');
    assert.ok(canPowered(nets[0], nets).devices.abs, 'the ABS on the 1A side gets the feed into the 1B–5B side');
  });

  it('checks the ports of each side', function () {
    var nets = isoNets(), a = nets[0];
    // The 1A side has one port, used by the ABS; the 1B–5B side has three devices and the feed.
    assert.equal(canHubPortsUsed(a, 'IA'), 1);
    assert.equal(canHubPortsUsed(nets[1], 'IB'), 4);
    assert.equal(hcFind(canNetworkChecks(a, null, nets), 'has 1 port').length, 0);
    var over;
    a.devices.push({ id: 'w', name: 'Wheel', hub: 'IA', termination: false, bitrate: '', notes: '' });
    over = hcFind(canNetworkChecks(a, null, nets), 'side 1A has 1 port')[0];
    assert.equal(over.severity, 'error');
    assert.ok(over.message.indexOf('Swapped') >= 0, 'suggests the five-port side');
  });

  it('warns about a missing or broken bridge, and both sides on one bus', function () {
    var nets = isoNets(), a = nets[0], b = nets[1];
    canSetBridge(nets, a, a.hubs[0], null);
    assert.ok(!a.hubs[0].bridge && !b.hubs[0].bridge, 'unbridged on both');
    assert.equal(hcFind(canNetworkChecks(a, null, nets), 'other side of the bridge').length, 1);
    nets = isoNets(); a = nets[0]; b = nets[1];
    b.hubs[0].side = 'A';
    assert.equal(hcFind(canNetworkChecks(a, null, nets), 'Both sides are set to 1A')[0].severity, 'error');
    nets = isoNets(); a = nets[0];
    a.hubs[0].bridge = { net: a.id, hub: 'IA' };
    assert.equal(hcFind(canNetworkChecks(a, null, nets), 'would loop')[0].severity, 'error');
    nets = isoNets(); a = nets[0]; b = nets[1];
    canRemoveHub(b, 'IB', nets);
    assert.ok(!a.hubs[0].bridge, 'removing the other side drops the bridge');
  });

  it('warns when the onboard termination is mid-bus', function () {
    var nets = isoNets(), b = nets[1];
    b.hubs.push({ id: 'H1', name: 'Front', notes: '' }, { id: 'H2', name: 'Rear', notes: '' });
    canSetHubLink(b, 'IB', 'H1', true); canSetHubLink(b, 'IB', 'H2', true);
    assert.equal(hcFind(canNetworkChecks(b, null, nets), 'not at an end of the bus').length, 1);
  });

  it('a plain hub again loses its bridge and termination', function () {
    var nets = isoNets(), a = nets[0], b = nets[1];
    canSetHubType(nets, a, a.hubs[0], '');
    assert.ok(!canIsIsolator(a.hubs[0]) && !b.hubs[0].bridge);
    assert.equal(canTerminations(a), 1);
  });

  it('flags two supplies tied together through the bridge', function () {
    var nets = isoNets(), a = nets[0], b = nets[1];
    assert.equal(hcFind(canNetworkChecks(a, null, nets), 'tied together').length, 0, 'one feed is fine');
    a.feeds = [{ id: 'g', name: 'Chassis feed', source: 'PDM30 OUT 7', to: 'device:abs', notes: '' }];
    a.devices[0].power = true;   // ABS on the 1A side, powered through its CAN connection
    var w = hcFind(canNetworkChecks(a, null, nets), 'tied together')[0];
    assert.equal(w.severity, 'warning');
    assert.ok(w.message.indexOf('PDM30 OUT 7') >= 0 && w.message.indexOf('PDM30 OUT 3') >= 0, w.message);
    var fed = canBridgeFeeds(a, a.hubs[0], nets);
    assert.equal(fed.here.length, 1); assert.equal(fed.there.length, 1);
  });

  it('draws the isolator side with its termination and the bridge', function () {
    var nets = isoNets(), svg = canNetworkDiagram(nets[1], nets).svg;
    assert.ok(svg.indexOf('can-hub-iso') >= 0);
    assert.ok(svg.indexOf('CANisolator 1B–5B · ports 4/5') >= 0);
    assert.ok(/class="can-port"[^>]*><title>Port 4B<\/title>4B</.test(svg), 'the feed\'s port is labelled');
    assert.ok(svg.indexOf('Bridge to 1A side') >= 0 && svg.indexOf('>Chassis CAN · Isolator<') >= 0);
    assert.ok(svg.indexOf('data-can-item="IA"') >= 0, 'clicking the bridge goes to the other side');
    assert.ok(svg.indexOf('can-bridge-line') >= 0);
    assert.ok(svg.indexOf('2 terminations (60 Ω)') >= 0);
  });
});

describe('CAN networks — hub ports', function () {
  it('a CANisolator side gets its ports, and keeps their ids when it changes side', function () {
    var a = canNewNetwork('A'), h = { id: 'H', name: 'Iso', notes: '' };
    a.hubs = [h];
    canSetHubType([a], a, h, 'isolator', 'B');
    assert.deepEqual(h.ports.map(function (p) { return p.label; }), ['1B', '2B', '3B', '4B', '5B']);
    var first = h.ports[0].id, third = h.ports[2].id;
    a.devices = [{ id: 'd1', name: 'One', hub: 'H', port: first }, { id: 'd3', name: 'Three', hub: 'H', port: third }];
    canSetHubType([a], a, h, 'isolator', 'A');
    assert.deepEqual(h.ports, [{ id: first, label: '1A' }]);
    assert.equal(a.devices[0].port, first, 'still on the port that is left');
    assert.ok(!a.devices[1].port, 'its port went with the side');
    h.ports[0].label = 'CHASSIS';
    canSetHubType([a], a, h, 'isolator', 'A');
    assert.equal(h.ports[0].label, 'CHASSIS', 'custom labels stay while the count is the same');
  });

  it('plain hubs: add, label and remove ports', function () {
    var n = hcNet(), hub = n.hubs[0];
    assert.equal(canAddPort(hub).label, '1');
    assert.equal(canAddPort(hub).label, '2');
    hub.ports[1].label = 'P2';
    assert.equal(canAddPort(hub).label, 'P3', 'numbers on from the last label');
    n.devices[0].port = hub.ports[0].id;
    canRemovePort(n, hub, hub.ports[0].id);
    assert.ok(!n.devices[0].port, 'what was on it loses its port');
    assert.equal(hub.ports.length, 2);
  });

  it('every connection takes a port: devices, terminators, feeds, both ends of hub links, power links', function () {
    var nets = (function () {
      var a = hcNet(), b = canNewNetwork('CAN 2');
      a.feeds = [{ id: 'f', name: 'Feed', source: 'PDM', to: 'hub:B', notes: '' }];
      b.hubs = [{ id: 'X', name: 'Hub X', notes: '' }];
      canSetPowerLink(b, 'X', a, 'B', true);
      return [a, b];
    })(), n = nets[0];
    var conns = canHubConnections(n, 'B', nets);
    assert.deepEqual(conns.map(function (c) { return c.kind; }).sort(), ['device', 'feed', 'link', 'term', 'xpower']);
    assert.ok(conns.filter(function (c) { return c.kind === 'xpower'; })[0].name.indexOf('CAN 2 · Hub X') >= 0);
    ['1', '2', '3', '4', '5'].forEach(function (l) { canAddPort(n.hubs[1], l); });
    conns.forEach(function (c, i) { canSetConnectionPort(c, n.hubs[1].ports[i].id); });
    assert.equal(n.hubLinks[0].ports.B, n.hubs[1].ports[conns.map(function (c) { return c.kind; }).indexOf('link')].id, 'a link keeps one port per end');
    canSetPowerLink(b2(nets), 'X', n, 'B', true);
    assert.ok(n.powerLinks[0].port, 're-ticking a power link keeps its port');
    assert.deepEqual(canPortChecks(n, n.hubs[1], nets), []);
    function b2(ns) { return ns[1]; }
  });

  it('checks ports: two on one, none, gone, too few, labels', function () {
    var n = hcNet(), hub = n.hubs[0];   // Hub A: M142, Dash and the link to Hub B
    canAddPort(hub, 'P1'); canAddPort(hub, 'P2');
    assert.equal(canPortChecks(n, hub).length, 0 + 2, 'three connections on two ports, and none on a port');
    assert.ok(hcFind(canPortChecks(n, hub), '3 connections, but only 2 ports labelled')[0]);
    assert.ok(hcFind(canPortChecks(n, hub), 'Not on a port: M142, Dash, link to Hub B')[0]);
    n.devices[0].port = n.devices[1].port = hub.ports[0].id;
    assert.equal(hcFind(canPortChecks(n, hub), 'Port P1 is used by both M142 and Dash')[0].severity, 'error');
    n.devices[1].port = 'gone';
    assert.ok(hcFind(canPortChecks(n, hub), 'no longer exists: Dash')[0]);
    hub.ports[1].label = 'p1';
    assert.ok(hcFind(canPortChecks(n, hub), 'used twice')[0]);
    assert.deepEqual(canPortChecks(n, n.hubs[1]), [], 'a hub without ports is not checked');
    assert.ok(hcFind(canNetworkChecks(n), 'Port P1')[0] === undefined && hcFind(canNetworkChecks(n), 'used twice')[0], 'part of the network checks');
  });

  it('draws port labels where wires enter hubs', function () {
    var n = hcNet(), a = n.hubs[0], b = n.hubs[1];
    canAddPort(a, 'A1'); canAddPort(a, 'A2'); canAddPort(a, 'A3'); canAddPort(b, 'B1');
    n.devices[0].port = a.ports[0].id;
    n.hubLinks[0].ports = { A: a.ports[2].id, B: b.ports[0].id };
    var svg = canNetworkDiagram(n).svg;
    ['A1', 'A3', 'B1'].forEach(function (l) { assert.ok(svg.indexOf('<title>Port ' + l + '</title>') >= 0, l); });
    assert.ok(svg.indexOf('ports 3/3') >= 0, 'hub A: M142, Dash, the link');
  });
});

describe('CAN networks — CANisolator with both sides in one network', function () {
  function can2() {
    // Like the car's CAN 2: chassis devices behind the 1A side via a 3-port hub, the M142 on the 1B–5B side.
    var n = canNewNetwork('CAN 2'), nets = [n];
    n.hubs = [{ id: 'I', name: 'CANIsolator', notes: '' }, { id: 'H3', name: '3 Port Hub', notes: '' }];
    canSetHubLink(n, 'I', 'H3', true);
    canSetHubType(nets, n, n.hubs[0], 'isolator', 'A');
    var b = { id: 'IB', name: 'CANIsolator 1B–5B', notes: '' };
    n.hubs.push(b);
    canSetBridge(nets, n, n.hubs[0], n, b);
    n.hubs[0].termination = true; b.termination = true;
    n.devices = [{ id: 'abs', name: 'MK60E5', hub: 'H3', termination: true, bitrate: '', notes: '' },
                 { id: 'dash', name: 'Dashboard (Chassis)', hub: 'H3', termination: false, bitrate: '', notes: '' },
                 { id: 'm', name: 'M142', hub: 'IB', termination: true, bitrate: '', notes: '' }];
    n.devices[2].port = b.ports[0].id;
    n.hubLinks[0].ports = { I: n.hubs[0].ports[0].id };
    return nets;
  }

  it('bridges two hubs of the same network', function () {
    var nets = can2(), n = nets[0];
    assert.deepEqual(n.hubs[0].bridge, { net: n.id, hub: 'IB' });
    assert.equal(canIsolatorSide(n.hubs[2]).label, '1B–5B');
    assert.equal(canInnerBridges(n).length, 2);
  });

  it('splits the network into two bus segments, each with its own terminations', function () {
    var nets = can2(), n = nets[0], segs = canSegments(n);
    assert.equal(segs.length, 2);
    assert.deepEqual(segs.map(function (s) { return s.terminations; }), [2, 2]);
    assert.equal(canTerminationText(n), '1A: 2 terminations (60 Ω) · 1B–5B: 2 terminations (60 Ω)');
    var checks = canNetworkChecks(n, null, nets);
    assert.equal(hcFind(checks, 'termination').length, 0, JSON.stringify(checks));
    assert.equal(hcFind(checks, 'Not wired').length, 0, 'the sides meet through the isolator');
    assert.equal(hcFind(checks, 'loop').length, 0);
    n.devices[2].termination = false;
    var one = hcFind(canNetworkChecks(n, null, nets), 'Only one termination on this side of the CANisolator')[0];
    assert.ok(one && one.where === 'CAN 2 · CANIsolator 1B–5B', JSON.stringify(one));
    assert.equal(hcFind(canNetworkChecks(n, null, nets), 'termination')[0].where, 'CAN 2 · CANIsolator 1B–5B', 'only that side');
  });

  it('a hub not reached by wires or the bridge is still an error; wiring the sides together loops', function () {
    var nets = can2(), n = nets[0];
    n.hubs.push({ id: 'L', name: 'Lonely', notes: '' });
    assert.equal(hcFind(canNetworkChecks(n, null, nets), 'Not wired')[0].where, 'Lonely');
    nets = can2(); n = nets[0];
    canSetHubLink(n, 'H3', 'IB', true);
    assert.equal(hcFind(canNetworkChecks(n, null, nets), 'would loop')[0].severity, 'error');
  });

  it('power crosses the bridge inside the network too', function () {
    var nets = can2(), n = nets[0];
    n.devices[0].power = true;
    n.feeds = [{ id: 'f', name: 'Feed', source: 'PDM30 OUT 2', to: 'hub:IB', notes: '' }];
    assert.ok(canPowered(n, nets).devices.abs);
  });

  it('draws the bridge between the two hubs, not as a box', function () {
    var nets = can2(), svg = canNetworkDiagram(nets[0], nets).svg;
    assert.equal(svg.indexOf('Bridge to '), -1, 'no bridge box');
    assert.equal((svg.match(/class="can-bridge-line"/g) || []).length, 1, 'one dashed bridge');
    assert.deepEqual(canDiagramOrder(nets[0]), ['H3', 'I', 'IB'], 'the two sides side by side');
    assert.ok(svg.indexOf('1A: 2 terminations (60 Ω) · 1B–5B: 2 terminations (60 Ω)') >= 0);
  });
});
