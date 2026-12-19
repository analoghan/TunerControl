/**
 * test-car-config-ui.js — The Car Config page end to end without a browser: loads car-config/index.html's scripts in order into a vm
 * with a stand-in DOM, in-memory storage (no server, no IndexedDB) and a stand-in CANisolator config tool on the BroadcastChannel,
 * then imports files and drives the page through its own handlers: checks, the planner's "write into a copy", a finding's fix, the
 * live bus check, the button test, the harness check, compare and DBC export.
 * Run: node tests/test-car-config-ui.js
 */

'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var assert = require('assert');
var ROOT = path.join(__dirname, '..');

// ---- Stand-in DOM -------------------------------------------------------------------------------------------------------------

var els = {}, errors = [];
function makeEl(id, tag) {
    var handlers = {}, attrs = {};
    var el = {
        id: id || '', tagName: (tag || 'div').toUpperCase(), innerHTML: '', textContent: '', value: '', hidden: false, checked: true, disabled: false,
        files: [], style: {}, dataset: {}, className: '', href: '', download: '',
        classList: { _s: {}, add: function (c) { this._s[c] = 1; }, remove: function (c) { delete this._s[c]; }, toggle: function (c, on) { if (on === undefined ? !this._s[c] : on) this._s[c] = 1; else delete this._s[c]; }, contains: function (c) { return !!this._s[c]; } },
        addEventListener: function (t, f) { (handlers[t] = handlers[t] || []).push(f); },
        removeEventListener: function () {},
        fire: function (t, ev) {
            return Promise.all((handlers[t] || []).map(function (f) {
                try { return f.call(el, Object.assign({ target: el, preventDefault: function () {}, stopPropagation: function () {} }, ev || {})); }
                catch (e) { errors.push(t + ' #' + id + ': ' + e.stack.split('\n').slice(0, 3).join(' | ')); }
            }));
        },
        querySelector: function () { return makeEl(); }, querySelectorAll: function () { return []; }, closest: function () { return null; },
        getBoundingClientRect: function () { return { left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450 }; },
        setAttribute: function (k, v) { attrs[k] = String(v); }, getAttribute: function (k) { return k in attrs ? attrs[k] : null; },
        hasAttribute: function (k) { return k in attrs; }, removeAttribute: function (k) { delete attrs[k]; },
        appendChild: function (c) { return c; }, insertBefore: function (c) { return c; }, remove: function () {}, click: function () { if (el.onclickTest) el.onclickTest(el); },
        focus: function () {}, scrollIntoView: function () {}, showModal: function () {}, close: function () {},
        complete: true, firstChild: null, nextSibling: null, options: []
    };
    el.parentNode = { insertBefore: function () {}, appendChild: function () {}, classList: el.classList };
    if (id) els[id] = el;
    return el;
}
function byId(id) { return els[id] || makeEl(id); }

/** A click on something inside a delegated container: a target whose closest(selector) finds the button with that attribute. */
function clickInside(containerId, attr, value) {
    var btn = makeEl(null, 'button');
    btn.setAttribute(attr, value);
    var target = { closest: function (sel) { return sel.indexOf(attr) >= 0 ? btn : null; }, id: '' };
    return byId(containerId).fire('click', { target: target });
}

// ---- Stand-in config tool on the BroadcastChannel ---------------------------------------------------------------------------

var tool = { got: [], channels: [] };
function FakeChannel(name) { this.name = name; this.onmessage = null; tool.channels.push(this); }
FakeChannel.prototype.postMessage = function (m) {
    var msg = JSON.parse(JSON.stringify(m));
    tool.got.push(msg);
    if (msg.t === 'sniff' || msg.t === 'monitor') setTimeout(function () { toolSays({ t: 'done', id: msg.id, error: null }); }, 0);
};
FakeChannel.prototype.close = function () {};
function toolSays(m) { tool.channels.forEach(function (c) { if (c.onmessage) c.onmessage({ data: JSON.parse(JSON.stringify(m)) }); }); }

// ---- The page ---------------------------------------------------------------------------------------------------------------

var downloads = [];
var store = {};
var ctx = {
    console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: function () { return 0; }, clearInterval: function () {},
    Promise: Promise, JSON: JSON, Math: Math, Date: Date, URLSearchParams: URLSearchParams, TextDecoder: TextDecoder, TextEncoder: TextEncoder,
    Uint8Array: Uint8Array, Uint16Array: Uint16Array, Uint32Array: Uint32Array, Int8Array: Int8Array, Int16Array: Int16Array, Int32Array: Int32Array,
    Float32Array: Float32Array, Float64Array: Float64Array, ArrayBuffer: ArrayBuffer, DataView: DataView, Map: Map, Set: Set, Blob: Blob,
    AbortController: AbortController, crypto: globalThis.crypto, structuredClone: structuredClone, BroadcastChannel: FakeChannel,
    fetch: function () { return Promise.reject(new Error('no network in this test')); },
    localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    requestAnimationFrame: function (f) { return setTimeout(f, 0); }, prompt: function () { return null; }, confirm: function () { return true; }, alert: function () {},
    indexedDB: undefined, isSecureContext: true,
    addEventListener: function () {}, removeEventListener: function () {}, scrollTo: function () {}, open: function () { return {}; },
    location: { protocol: 'file:', search: '', href: 'file:///car-config/index.html' }
};
ctx.window = ctx; ctx.self = ctx;
ctx.URL = function (u, b) { return new URL(u, b); };
ctx.URL.createObjectURL = function () { return 'blob:test'; };
ctx.URL.revokeObjectURL = function () {};
ctx.document = {
    getElementById: byId, querySelector: function (s) { return s.charAt(0) === '#' ? byId(s.slice(1).split(' ')[0]) : makeEl(); },
    querySelectorAll: function () { return []; }, addEventListener: function () {}, body: makeEl('body'), documentElement: makeEl('html'),
    createElement: function (tag) {
        var e = makeEl(null, tag);
        if (tag === 'a') e.onclickTest = function (a) { downloads.push(a.download); };
        return e;
    }
};
vm.createContext(ctx);
process.on('unhandledRejection', function (e) { errors.push('unhandled: ' + (e && e.stack || e)); });

var html = fs.readFileSync(path.join(ROOT, 'car-config/index.html'), 'utf8');
var srcs = [], re = /<script src="([^"]+)"><\/script>/g, m;
while ((m = re.exec(html))) srcs.push(m[1]);
srcs.forEach(function (s) {
    var f = path.resolve(ROOT, 'car-config', s);
    vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: path.relative(ROOT, f) });
});
var F = require('./fixtures-car-config.js')(ctx);

// ---- Tests ------------------------------------------------------------------------------------------------------------------

function wait(ms) { return new Promise(function (r) { setTimeout(r, ms || 0); }); }
function until(fn, what) {
    var t0 = Date.now();
    return new Promise(function (resolve, reject) {
        (function poll() {
            var v; try { v = fn(); } catch (e) { v = null; }
            if (v) resolve(v); else if (Date.now() - t0 > 3000) reject(new Error('timed out waiting for ' + what)); else setTimeout(poll, 5);
        })();
    });
}
function file(name, obj) { var text = JSON.stringify(obj); return { name: name, lastModified: Date.parse('2026-12-13T12:00:00Z'), text: function () { return Promise.resolve(text); } }; }
function st() { return vm.runInContext('state', ctx); }
function strip(h) { return String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); }

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

var isoFile = F.isolator();
isoFile.settings.xforms[0].ops[1].srcBus = 0;          // the copy step reads the wrong bus: a fix to offer
isoFile.settings.term = [1, 0];

test('startup on in-memory storage, then importing a wheel and an isolator file', function () {
    return until(function () { return els['storage-hint'] && /only until the page is closed/.test(els['storage-hint'].textContent); }, 'storage hint').then(function () {
        byId('zestek-file').files = [file('AstonZestek-2026-12-13.zscp', F.zscp())];
        return byId('zestek-file').fire('change');
    }).then(function () { return until(function () { return st().zestek; }, 'wheel'); }).then(function () {
        byId('isolator-file').files = [file('isolator-settings-2026-12-13.json', isoFile)];
        return byId('isolator-file').fire('change');
    }).then(function () { return until(function () { return st().isolator; }, 'isolator'); }).then(function () {
        // The tune: an M1 model as ccM1 gives it (a .m1pkg is too big for a fixture).
        vm.runInContext('state.tune = { id: null, name: "Test tune", m1: null };', ctx);
        st().tune.m1 = F.m1WithMessages();
        vm.runInContext('state.settings.sides = { m1: "A", zestek: "B", dash: "B" }; analyze();', ctx);
        assert.ok(/reads 0x178 from the wrong bus/.test(strip(els.findings.innerHTML)), strip(els.findings.innerHTML));
        assert.ok(/data-fix="\d+"/.test(els.findings.innerHTML), 'a fix button');
        assert.ok(/Bus A 500 kbit\/s/.test(els.speeds.innerHTML));
    });
});

test('a finding’s fix: stored as a copy of the settings, chosen, and the problem is gone', function () {
    var i = st().result.findings.findIndex(function (f) { return f.fix; });
    var before = st().devices.length;
    return clickInside('findings', 'data-fix', String(i)).then(function () {
        return until(function () { return st().devices.length === before + 1 && /Stored “/.test(els['isolator-hint'].textContent); }, 'stored copy');
    }).then(function () {
        assert.ok(/Car Config: step 2 of “ABS \+ wheel” to read bus B/.test(st().isolator.rec.name), st().isolator.rec.name);
        assert.ok(!/wrong bus/.test(strip(els.findings.innerHTML)));
        assert.strictEqual(st().isolator.rec.data.settings.xforms[0].ops[1].srcBus, 1);
    });
});

test('planner: write the CANisolator changes into a copy', function () {
    byId('plan-count').value = '2';
    return byId('plan-count').fire('input').then(function () {
        assert.ok(/Best: Message 3 \(0x178\)/.test(els.plan.innerHTML), strip(els.plan.innerHTML).slice(0, 200));
        var idx = vm.runInContext('state.planOptions.findIndex(function (o) { return o.kind === "copy"; })', ctx);
        assert.ok(idx > 0 && new RegExp('data-apply-plan="' + idx + '"').test(els.plan.innerHTML));
        return clickInside('plan', 'data-apply-plan', String(idx));
    }).then(function () { return until(function () { return /2 wheel buttons/.test(st().isolator.rec.name); }, 'plan copy'); }).then(function () {
        var ops = st().isolator.rec.data.settings.xforms[0].ops;
        assert.deepStrictEqual(ops.map(function (o) { return [o.kind, o.srcStart, o.dstStart]; }), [[2, 0, 0], [4, 16, 8]]);
    });
});

test('live: status from the config tool, the board’s settings against the chosen file', function () {
    assert.ok(/not open/.test(els['live-status'].textContent));
    toolSays({ t: 'status', connected: true, firmware: '2.11.4', secure: true, sniffOn: false, monOn: false, settings: isoFile.settings, dirty: false, signals: [] });
    assert.ok(/Connected to the board \(firmware 2.11.4\)/.test(els['live-status'].textContent));
    assert.ok(/The board runs different settings/.test(strip(els['live-board'].innerHTML)), strip(els['live-board'].innerHTML));
    assert.strictEqual(els['live-sniff'].disabled, false);
});

test('live: the bus check asks for the sniffer and checks what it lists', function () {
    tool.got = [];
    return byId('live-sniff').fire('click').then(function () { return wait(5); }).then(function () {
        assert.deepStrictEqual(tool.got.filter(function (x) { return x.t === 'sniff'; }).map(function (x) { return x.on; }), [true]);
        toolSays({ t: 'sniff', at: Date.now(), lost: [0, 0], buses: [
            [{ id: 0x640, ext: 0, hz: 20, len: 8, data: '0000000000000000', age: 10 }],
            [{ id: 0x178, ext: 0, hz: 20, len: 2, data: '8000', age: 10 }, { id: 0x2B2, ext: 0, hz: 50, len: 8, data: '0000000000000000', age: 10 }]] });
        var text = strip(els['live-result'].innerHTML);
        assert.ok(/3 IDs on the buses/.test(text), text);
        assert.ok(/0x17C is not on bus B/.test(text), 'the keypad frame is missing');
        return byId('live-sniff').fire('click');
    }).then(function () {
        assert.deepStrictEqual(tool.got.filter(function (x) { return x.t === 'sniff'; }).map(function (x) { return x.on; }), [true, false]);
    });
});

test('live: the button test sets the monitor filters and follows each press to the M1', function () {
    tool.got = [];
    return byId('bt-start').fire('click').then(function () { return wait(5); }).then(function () {
        var mon = tool.got.filter(function (x) { return x.t === 'monitor'; })[0];
        assert.ok(mon && mon.on && mon.filters.some(function (f) { return f.where === 2 && f.first === 0x178; }) && mon.filters.some(function (f) { return f.where === 4 && f.first === 0x178; }), JSON.stringify(mon));
        toolSays({ t: 'frames', lost: 0, frames: [[0, 2, 0x178, 0, '0000'], [0, 4, 0x178, 0, '0000'], [0.1, 2, 0x178, 0, '8000'], [0.101, 4, 0x178, 0, '8000'],
                                                  [0.2, 2, 0x178, 0, '0000'], [0.201, 4, 0x178, 0, '0000']] });
        var text = strip(els['bt-result'].innerHTML);
        assert.ok(/Button 1 Horn .* pressed 1×, arrived every time/.test(text), text);
        assert.ok(/1 of \d+ controls pressed/.test(text));
        return byId('bt-start').fire('click');
    }).then(function () {
        assert.ok(tool.got.some(function (x) { return x.t === 'monitor' && !x.on; }), 'stops the monitor');
    });
});

test('harness: the CAN network from a stored harness system', function () {
    var net = { id: 'n1', name: 'CAN 2A', bitrate: 500, notes: '', hubLinks: [{ a: 'hB', b: 'h3', data: true }], terminators: [], feeds: [], powerLinks: [],
        hubs: [{ id: 'hA', name: 'CANIsolator 1A', type: 'isolator', side: 'A', termination: true, bridge: { net: 'n1', hub: 'hB' }, ports: [] },
               { id: 'hB', name: 'CANIsolator 1B–5B', type: 'isolator', side: 'B', termination: true, bridge: { net: 'n1', hub: 'hA' }, ports: [] },
               { id: 'h3', name: '3 Port Hub', ports: [] }],
        devices: [{ id: 'd1', name: 'M142', hub: 'hA', termination: true, bitrate: 500 }, { id: 'd2', name: 'Zestek Wheel', hub: 'h3', termination: false, bitrate: 500 },
                  { id: 'd3', name: 'Dashboard (LCD)', hub: 'h3', termination: false, bitrate: 500 }] };
    return vm.runInContext('hsSaveSystem', ctx)(null, { name: 'Aston', canNetworks: [net] }).then(function () {
        vm.runInContext('live.systems = null; live.loadingSystems = false; analyze();', ctx);
        return until(function () { return !els['harness-section'].hidden && els['harness-result'].innerHTML; }, 'harness section');
    }).then(function () {
        var text = strip(els['harness-result'].innerHTML);
        assert.ok(/network “CAN 2A”/.test(text), text);
        assert.ok(/terminator on ports 1B–5B: the harness says on, the settings off/.test(text), text);
        assert.ok(/Bus B has 1 termination/.test(text));
        assert.ok(!/disagree on its bus/.test(text), 'every device on the side Car Config expects');
    });
});

test('PDM project and BCM: imported, its wiper module and outputs shown, checks, stalk test', function () {
    byId('pdm-file').files = [file('Aston2026-12-18_v2.pdmproj', F.pdmProject({ extra: true }))];
    return byId('pdm-file').fire('change').then(function () { return until(function () { return st().pdm; }, 'pdm'); }).then(function () {
        assert.strictEqual(st().pdm.rec.name, 'Aston2026-12-18_v2');
        assert.ok(/2 CAN frames received, 1 sent/.test(els['pdm-hint'].textContent), els['pdm-hint'].textContent);
        assert.ok(/0x6F0 WiperStalkStatus/.test(els['bcm-hint'].textContent));
        vm.runInContext('state.settings.sides = null; analyze();', ctx);
        var f = strip(els.findings.innerHTML);
        assert.ok(/Wiper module “AstonWipers” has no park input/.test(f), f);
        assert.ok(/PDM output A5 is used by 2 output blocks/.test(f));
        assert.strictEqual(els['pdm-section'].hidden, false);
        var pdm = strip(els['pdm-body'].innerHTML);
        assert.ok(/Slow V_Stalk_Slow ← CAN1 0x6F0 Stalk_Slow \(BCM\)/.test(pdm), pdm);
        assert.ok(/Park position not connected/.test(pdm));
        assert.ok(/A5 SlowWiperPwr Wipers 7 A AstonWipers slow motor A5 Wipers Slow Main 7 A/.test(pdm), pdm);
        var ft = strip(els['frames-table'].innerHTML); assert.ok(/BCM \(bus B\) : BCM WiperStalkStatus/.test(ft), ft.slice(ft.indexOf('0x6F0'), ft.indexOf('0x6F0') + 200));
        assert.strictEqual(vm.runInContext('state.result.sides.pdm', ctx), 'B');
        // The stalk test watches the BCM's frames on its bus.
        assert.strictEqual(els['st-block'].hidden, false);
        tool.got = [];
        return byId('st-start').fire('click');
    }).then(function () { return wait(5); }).then(function () {
        var mon = tool.got.filter(function (x) { return x.t === 'monitor'; })[0];
        assert.ok(mon && mon.on && mon.filters.length === 1 && mon.filters[0].where === 2 && mon.filters[0].first === 0x6F0, JSON.stringify(mon));
        assert.strictEqual(els['bt-start'].disabled, true, 'no button test while the stalk test runs');
        toolSays({ t: 'frames', lost: 0, frames: [[0, 2, 0x6F0, 0, '01001E00007C0001'], [0.02, 2, 0x6F0, 0, '04021E00007C0101']] });
        var text = strip(els['st-result'].innerHTML);
        assert.ok(/2 of 9 done/.test(text), text);
        assert.ok(/Slow ✓ seen AstonWipers slow/.test(text), text);
        return byId('st-start').fire('click');
    }).then(function () {
        assert.ok(tool.got.some(function (x) { return x.t === 'monitor' && !x.on; }), 'stops the monitor');
        var d = st().devices.filter(function (x) { return x.kind === 'pdm'; });
        assert.ok(/APEX PDM16/.test(strip(els['files-table'].innerHTML)) && d.length === 1);
    });
});

test('compare two isolator versions and export a DBC', function () {
    var iso = st().devices.filter(function (d) { return d.kind === 'isolator'; });
    assert.strictEqual(iso.length, 3);
    vm.runInContext('openCompare', ctx)(iso[0]);
    return until(function () { return /cc-diff/.test(els['compare-result'].innerHTML); }, 'compare').then(function () {
        assert.ok(/Transform “ABS \+ wheel” step 2/.test(strip(els['compare-result'].innerHTML)));
        return byId('dbc-export').fire('click');
    }).then(function () {
        assert.ok(/^car-config-\d{4}-\d\d-\d\d\.dbc$/.test(downloads[0]), JSON.stringify(downloads));
    });
});

var failed = 0;
tests.reduce(function (p, t) {
    return p.then(function () { return t.fn(); }).then(function () { console.log('  ✓ ' + t.name); }, function (e) {
        failed++; console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    '));
    });
}, Promise.resolve()).then(function () {
    if (errors.length) { failed++; console.log('  ✗ page errors:\n    ' + errors.join('\n    ')); }
    console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
