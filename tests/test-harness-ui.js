/**
 * test-harness-ui.js — The Harness Builder's Layout tab end to end without a browser: loads harness/index.html's scripts in order into a
 * vm with a stand-in DOM and in-memory storage, saves and opens a harness, then drives the Layout tab through its own handlers — placing
 * connectors, adding branches and branch points, sleeving, wire-end points, settings and diameters — and checks the cut list, BOM,
 * Checks tab, PDF section, a rename and that the layout survives a save.
 * Run: node tests/test-harness-ui.js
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

// ---- The page ---------------------------------------------------------------------------------------------------------------

var downloads = [];
var store = {};
var ctx = {
    console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: function () { return 0; }, clearInterval: function () {},
    Promise: Promise, JSON: JSON, Math: Math, Date: Date, URLSearchParams: URLSearchParams, TextDecoder: TextDecoder, TextEncoder: TextEncoder,
    Uint8Array: Uint8Array, Uint16Array: Uint16Array, Uint32Array: Uint32Array, Int8Array: Int8Array, Int16Array: Int16Array, Int32Array: Int32Array,
    Float32Array: Float32Array, Float64Array: Float64Array, ArrayBuffer: ArrayBuffer, DataView: DataView, Map: Map, Set: Set, Blob: Blob,
    AbortController: AbortController, crypto: globalThis.crypto, structuredClone: structuredClone, 
    fetch: function () { return Promise.reject(new Error('no network in this test')); },
    localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    requestAnimationFrame: function (f) { return setTimeout(f, 0); }, prompt: function () { return null; }, confirm: function () { return true; }, alert: function () {},
    indexedDB: undefined, isSecureContext: true,
    addEventListener: function () {}, removeEventListener: function () {}, scrollTo: function () {}, open: function () { return {}; },
    location: { protocol: 'file:', search: '', href: 'file:///harness/index.html' }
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

var html = fs.readFileSync(path.join(ROOT, 'harness/index.html'), 'utf8');
var srcs = [], re = /<script src="([^"]+)"><\/script>/g, m;
while ((m = re.exec(html))) srcs.push(m[1]);
srcs.forEach(function (s) {
    var f = path.resolve(ROOT, 'harness', s);
    vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: path.relative(ROOT, f) });
});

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
function st() { return vm.runInContext('state', ctx); }
function run(code) { return vm.runInContext(code, ctx); }
function strip(h) { return String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); }
/** A change inside a delegated container: a target with these attributes and value. */
function changeInside(containerId, attrs, value) {
    var target = makeEl(null, 'select');
    Object.keys(attrs).forEach(function (k) { target.setAttribute(k, attrs[k]); });
    target.value = value === undefined ? '' : String(value);
    return byId(containerId).fire('change', { target: target });
}
function clickId(containerId, id) {
    var btn = makeEl(null, 'button');
    btn.id = id;
    return byId(containerId).fire('click', { target: { closest: function (sel) { return sel === 'button' ? btn : null; } } });
}

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function pin(cavity, wirePn, wire, remote) {
    return { cavity: cavity, terminal: 'SSC-N', wirePn: wirePn, wire: wire, function: '', note: '', remote: remote, chassis: '', cable: '' };
}
var MODEL = { name: 'Layout test', sheets: [{ name: 'Connectors', kind: 'connectors' }, { name: 'Splices', kind: 'splices' }], connectors: [
    { id: 'ECU', title: 'ECU', sheet: 'Connectors', connector: 'DTM06-4S', boot: '', mateConn: '', matePin: '', notes: '', pins: [
        pin('1', 'M22759/32-22-9', '22 AWG White', 'SENS.1'), pin('2', 'M22759/32-22-0', '22 AWG Black', 'SPL'),
        pin('3', 'M22759/32-18-0', '18 AWG Black', 'Eyelet (engine block)')] },
    { id: 'SENS', title: 'SENS', sheet: 'Connectors', connector: 'DTM06-2S', boot: '', mateConn: '', matePin: '', notes: '', pins: [
        pin('1', 'M22759/32-22-9', '22 AWG White', 'ECU.1'), pin('2', 'M22759/32-22-0', '22 AWG Black', 'SPL')] }],
    splices: [{ id: 'SPL', sheet: 'Splices', type: 'Solder sleeve', boot: '', wires: [
        { end: 'ECU.2', wirePn: 'M22759/32-22-0', wire: '22 AWG Black', function: '' },
        { end: 'SENS.2', wirePn: 'M22759/32-22-0', wire: '22 AWG Black', function: '' }] }] };

function points() { return st().model.layout.points; }
function pointId(name) { return points().filter(function (p) { return p.name === name; })[0].id; }
function wireBy(from) { return run('buildWires()').filter(function (w) { return w.from.label === from; })[0]; }
function addBranch(from, to, len) {
    byId('layout-new-a').value = from; byId('layout-new-b').value = to; byId('layout-new-len').value = String(len);
    return clickId('layout', 'layout-add-seg');
}

test('a saved harness opens; the Layout tab starts empty', function () {
    return until(function () { return els['storage-hint'] && els['storage-hint'].textContent; }, 'startup').then(function () {
        ctx.__model = JSON.parse(JSON.stringify(MODEL));
        return run('hsSave(null, "Layout test", __model).then(function (s) { return openHarness(s.id); })');
    }).then(function () {
        run('selectTab("layout")');
        assert.ok(/No layout yet/.test(byId('layout').innerHTML));
        assert.strictEqual(byId('panel-layout').hidden, false);
    });
});

test('placing every connector and splice, then branches with lengths', function () {
    return clickId('layout', 'layout-place-all').then(function () {
        assert.strictEqual(points().map(function (p) { return p.name; }).join(','), 'ECU,SENS,SPL');
        // ECU —800— SPL (the splice is a branch point) —400— SENS, and a new branch point for the eyelet 150 from the splice.
        return addBranch(pointId('ECU'), pointId('SPL'), 800);
    }).then(function () { return addBranch(pointId('SPL'), pointId('SENS'), 400); })
      .then(function () { return addBranch(pointId('SPL'), '__new', 150); })
      .then(function () {
        assert.strictEqual(st().model.layout.segments.length, 3);
        assert.strictEqual(points()[3].name, 'Branch 1', 'a new branch point');
        assert.strictEqual(st().dirty, true);
        var page = strip(byId('layout').innerHTML);
        assert.ok(/4 points · 3 branches · 3 of 4 wires with a cut length from the layout/.test(byId('layout-summary').textContent), byId('layout-summary').textContent);
        assert.ok(/at no connector or splice/.test(page), 'the eyelet wire needs a point');
        assert.ok(/<svg[^>]*class="hl-svg"/.test(byId('layout').innerHTML), 'the drawing');
        assert.strictEqual(wireBy('ECU.1').length, 1200);
        assert.strictEqual(wireBy('ECU.1').lengthFrom, 'layout');
    });
});

test('the eyelet end, settings, sleeving and a diameter', function () {
    var eyelet = wireBy('ECU.3');
    return changeInside('layout', { 'data-end': eyelet.key }, pointId('Branch 1')).then(function () {
        assert.strictEqual(wireBy('ECU.3').length, 950);
        return changeInside('layout', { 'data-layout-set': 'endMm' }, 25);
    }).then(function () { return changeInside('layout', { 'data-layout-set': 'roundMm' }, 10); })
      .then(function () {
        assert.strictEqual(wireBy('ECU.1').length, 1250, '1200 + 2 × 25');
        assert.strictEqual(wireBy('ECU.3').length, 1000, '950 + 50');
        var trunk = st().model.layout.segments[0].id;
        return changeInside('layout', { 'data-seg-sleeve': trunk }, 'DR-25');
    }).then(function () {
        var trunk = st().model.layout.segments[0].id;
        var page = byId('layout').innerHTML;
        assert.ok(page.indexOf('data-seg-size="' + trunk + '"') >= 0, 'a size list for DR-25');
        assert.ok(/Auto \(1\/8&quot;\)|Auto \(1\/8"\)/.test(page), 'three wires on the trunk: 1/8" DR-25 fits');
        return changeInside('layout', { 'data-seg-size': trunk }, '3/8"');
    }).then(function () {
        assert.ok(/stays loose/.test(strip(byId('layout').innerHTML)));
        return changeInside('layout', { 'data-od': 'm22759/32-18-0' }, 2.5);
    }).then(function () {
        assert.strictEqual(st().model.layout.od['m22759/32-18-0'], 2.5);
        assert.ok(/Wire and cable diameters/.test(byId('layout').innerHTML));
    });
});

test('cut list, BOM and Checks use the layout', function () {
    run('selectTab("build")');
    var build = byId('build').innerHTML;
    assert.ok(/class="text-input build-length from-layout"[^>]*value=""[^>]*placeholder="1250"/.test(build), 'layout length as the placeholder');
    assert.ok(/From the layout: ECU – SPL – SENS/.test(build));
    assert.ok(/Sleeving \(pieces\)/.test(build) && /DR-25 3\/8(&quot;|")/.test(build));
    assert.ok(/4 with a length \(4 from the layout\)/.test(build), 'the summary counts layout lengths');
    // A length typed on the cut list wins.
    var t = makeEl(null, 'input');
    t.classList.add('build-length'); t.setAttribute('data-key', wireBy('ECU.1').key); t.value = '1500';
    return byId('build').fire('input', { target: t }).then(function () {
        assert.strictEqual(wireBy('ECU.1').lengthFrom, 'entered');
        assert.strictEqual(wireBy('ECU.1').length, 1500);
        run('runChecks()');
        var layoutChecks = st().checks.filter(function (i) { return i.where === 'Layout'; });
        assert.ok(layoutChecks.some(function (i) { return /stays loose/.test(i.message) && i.tab === 'layout'; }), JSON.stringify(layoutChecks));
        run('gotoIssue(state.checks.filter(function (i) { return i.where === "Layout"; })[0])');
        assert.strictEqual(st().tab, 'layout');
    });
});

test('the PDF section, a rename and save keep the layout', function () {
    var htmlPdf = run('layoutPdfHtml(state.layoutResult, buildWires())');
    assert.ok(/<svg/.test(htmlPdf) && /pr-table/.test(htmlPdf) && /DR-25 3\/8(&quot;|")/.test(htmlPdf));
    assert.strictEqual(run('pdfPartUnavailable("layout")'), '');
    run('state.selConnector = "ECU"; renameBlock(findConnector("ECU"), true, "M142.A", { value: "" })');
    assert.strictEqual(points()[0].blocks.join(','), 'M142.A');
    assert.strictEqual(wireBy('M142.A.3').layoutMm, 1000, 'the eyelet end point followed the rename');
    ctx.prompt = function () { return 'layout'; };
    run('saveHarness()');
    return until(function () { return !st().dirty; }, 'save').then(function () {
        return run('openHarness(state.id)');
    }).then(function () {
        assert.strictEqual(st().model.layout.segments.length, 3);
        assert.strictEqual(wireBy('SENS.1') ? wireBy('SENS.1').length : wireBy('M142.A.1').length, 1500, 'the typed length still wins after reopening');
        run('selectTab("layout")');
        return clickId('layout', 'layout-svg');
    }).then(function () {
        assert.ok(downloads.some(function (d) { return / layout\.svg$/.test(d); }), JSON.stringify(downloads));
    });
});

test('removing a point takes its branches with it', function () {
    var bp = pointId('Branch 1');
    var btn = makeEl(null, 'button');
    btn.setAttribute('data-point-del', bp);
    return byId('layout').fire('click', { target: { closest: function (sel) { return sel === 'button' ? btn : null; } } }).then(function () {
        assert.strictEqual(points().length, 3);
        assert.strictEqual(st().model.layout.segments.length, 2);
        assert.strictEqual(Object.keys(st().model.layout.ends).length, 0);
    });
});

(function next(i, failed) {
    if (i >= tests.length) {
        if (errors.length) { failed++; console.log('  ✗ page errors:\n    ' + errors.join('\n    ')); }
        console.log('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed');
        process.exit(failed ? 1 : 0);
    }
    var t = tests[i];
    Promise.resolve().then(t.fn).then(function () { console.log('  ✓ ' + t.name); return failed; }, function (e) {
        console.log('  ✗ ' + t.name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    '));
        return failed + 1;
    }).then(function (f) { next(i + 1, f); });
})(0, 0);
