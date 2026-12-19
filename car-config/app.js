/**
 * car-config/app.js — Car Config page: the Zestek wheel, CANisolator and dash settings next to an M1 tune (car-check.js), with a
 * labelled picture of the wheel. Device files are stored by device-store.js; the wheel picture with the harness pictures (hsPutImage).
 */

function $(id) { return document.getElementById(id); }
function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}
function fmtDate(iso) { return iso ? new Date(iso).toLocaleString() : '—'; }

var state = {
    names: {},              // resource names and labels (M1 Config Viewer)
    tune: null,             // { id (stored) | null, name, items, index, m1 }
    zestek: null,           // { rec, model }
    isolator: null,         // { rec, model }
    pdm: null,              // { rec, model } APEX PDM16 project (pdm-config.js)
    dash: true,
    bcm: true,              // the Aston CAN BCM's frames (bcm-map.js)
    devices: [],            // stored device config summaries
    settings: {},           // car| settings: selection, sides, wheel-image, wheel-positions, wheel-captions
    result: null,
    selected: null,         // control id
    editing: false,
    lightView: 'rest'   // wheel picture shows the button lights at rest or on
};

function showError(msg) { $('error').textContent = msg || ''; $('error').hidden = !msg; }

var SLOT_GLYPH = { 'Press': 'push', 'Up': '↑', 'Down': '↓', 'Left': '←', 'Right': '→', 'Rotate left': '↺', 'Rotate right': '↻' };
var DEV_NAME = { m1: 'M1', dash: 'Dash', zestek: 'Wheel', isolator: 'CANisolator', pdm: 'PDM', bcm: 'BCM' };
var DEVICE_KINDS = ['zestek', 'isolator', 'pdm'];
var KIND_NAME = { zestek: 'Zestek wheel', isolator: 'CANisolator', pdm: 'APEX PDM16' };
function parseDevice(kind, data) { return kind === 'zestek' ? zcParse(data) : kind === 'pdm' ? pdParse(data) : icParse(data); }

/** "3 CAN frames in, 0 out · 12 outputs · wiper module AstonWipers" */
function pdmHint(m) {
    return m.receives.length + ' CAN frame' + (m.receives.length === 1 ? '' : 's') + ' received, ' + m.sends.length + ' sent · ' +
        m.outputs.filter(function (o) { return o.pin; }).length + ' outputs · CAN1 ' + rateText(ccKbit(m.bitRates[0])) +
        (m.wipers.length ? ' · wiper module' + (m.wipers.length === 1 ? ' ' : 's ') + m.wipers.map(function (w) { return '“' + w.name + '”'; }).join(', ') : '');
}

// =========================================================================
// Loading sources
// =========================================================================

function setTune(pkg, id) {
    if (!pkg) { state.tune = null; $('tune-hint').textContent = 'No tune: the M1 side is not checked.'; return; }
    var hw = pkg.meta ? pkg.meta['Summary.Hardware'] || '' : '';
    var index = m1lBuildIndex(pkg.items, function (ids) {
        var n = m1cResourceName(ids, hw, state.names);
        return n ? n.name : null;
    });
    state.tune = { id: id || null, name: pkg.tuneName || pkg.fileName || 'Tune', items: pkg.items, index: index,
                   m1: ccM1(pkg.items, index, null) };
    var n = state.tune.m1.signals.length;
    $('tune-hint').textContent = (pkg.tuneName || pkg.fileName || '') + ' · ' + n + ' CAN receive signal' + (n === 1 ? '' : 's') +
        ' · standard data set on ' + (state.tune.m1.transmitStandard || '—') + (id ? '' : ' · from a file (links to the viewer need a stored tune)');
}

function loadTune(id) {
    if (!id) { setTune(null); return Promise.resolve(); }
    $('tune-hint').textContent = 'Loading…';
    return tsLoad(id).then(function (pkg) { setTune(pkg, id); });
}

function loadDevice(kind, id) {
    if (!id) { state[kind] = null; $(kind + '-hint').textContent = ''; return Promise.resolve(); }
    return dsLoad(id).then(function (rec) {
        var model = parseDevice(kind, rec.data);
        state[kind] = { rec: rec, model: model };
        $(kind + '-hint').textContent = kind === 'pdm' ? pdmHint(model) + (rec.saved ? ' · saved ' + fmtDate(rec.saved) : '') : kind === 'zestek'
            ? model.wheel + ' · ' + model.bitRate + ', sends at ' + (model.sendRate || '?') + ' Hz · ' + model.outputs.length + ' outputs, ' + model.inputs.length + ' inputs'
            : 'Firmware ' + (model.firmware || '?') + ' · ' + model.routes.length + ' routes, ' + model.transforms.length + ' transforms, ' +
              model.gens.filter(function (g) { return g.on; }).length + ' generated frames' + (rec.saved ? ' · exported ' + fmtDate(rec.saved) : '');
    });
}

function fillDeviceSelects() {
    DEVICE_KINDS.forEach(function (kind) {
        var sel = $(kind + '-select'), cur = state[kind] ? state[kind].rec.id : sel.value;
        sel.innerHTML = '<option value="">— none —</option>' + state.devices.filter(function (d) { return d.kind === kind; }).map(function (d) {
            return '<option value="' + esc(d.id) + '">' + esc(d.name) + (d.saved ? ' — ' + esc(new Date(d.saved).toLocaleDateString()) : '') + '</option>';
        }).join('');
        sel.value = cur || '';
    });
}

function refreshDevices() {
    return dsList().then(function (list) { state.devices = list; fillDeviceSelects(); renderFiles(); });
}

function saveSelection() {
    return dsSetSetting('selection', { zestek: $('zestek-select').value || null, isolator: $('isolator-select').value || null, pdm: $('pdm-select').value || null,
                                       dash: state.dash, bcm: state.bcm });
}

/** Import a device file: validate it, store it (once), and select it. */
function importDevice(kind, file) {
    showError('');
    return file.text().then(function (text) {
        var data;
        try { data = JSON.parse(text); } catch (e) { throw new Error(file.name + ' is not JSON'); }
        var model = parseDevice(kind, data);
        var dated = /(\d{4}-\d{2}-\d{2})/.exec(file.name);
        var saved = kind === 'isolator' ? data.saved || null : (dated ? new Date(dated[1] + 'T12:00:00').toISOString() : new Date(file.lastModified).toISOString());
        var name = kind === 'zestek' || kind === 'pdm' ? file.name.replace(/\.(zscp|pdmproj|json)$/i, '') : 'CANisolator ' + (data.firmware || '') + (data.saved ? ' ' + data.saved.slice(0, 10) : '');
        return dsSave({ kind: kind, name: name.trim(), fileName: file.name, saved: saved, data: data }).then(function (r) {
            if (model.warnings.length) console.warn(model.warnings);
            return refreshDevices().then(function () {
                $(kind + '-select').value = r.record.id;
                $(kind + '-hint').textContent = r.duplicate ? 'Already stored as “' + r.record.name + '”.' : '';
                return loadDevice(kind, r.record.id);
            });
        });
    }).then(saveSelection).then(analyze).catch(function (err) { showError('Could not import ' + file.name + ': ' + err.message); });
}

// =========================================================================
// Analysis
// =========================================================================

function analyze() {
    var sides = state.settings.sides || null;
    state.result = ccAnalyze({
        zestek: state.zestek && state.zestek.model, isolator: state.isolator && state.isolator.model,
        m1: state.tune && state.tune.m1, dash: state.dash ? DASH_MAP : null, sides: sides,
        pdm: state.pdm && state.pdm.model, bcm: state.bcm ? BCM_MAP : null
    });
    renderSides();
    renderFindings();
    renderPdm();
    renderWheel();
    renderPlan();
    renderWheelLog();
    renderFrames();
    if (typeof renderLive === 'function') renderLive();
}

// =========================================================================
// Check the wheel against a log (wheel-log.js)
// =========================================================================

function renderWheelLog() {
    var ok = state.zestek && state.tune;
    $('log-section').hidden = !ok;
    if (!ok || !state.wheelLog) { $('wheel-log-result').innerHTML = ''; return; }
    var r = wlCheck(state.result, state.wheelLog.log), seen = r.rows.filter(function (x) { return x.status === 'seen'; }).length;
    $('wheel-log-hint').textContent = state.wheelLog.name + ' · ' + Math.round(state.wheelLog.log.duration) + ' s · ' + seen + ' of ' + r.rows.length + ' controls seen';
    var LABEL = { seen: ['ok', 'Seen'], never: ['warn', 'Never on'], 'not logged': ['', 'Not logged'] };
    $('wheel-log-result').innerHTML = '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Control</th><th>Wheel sends</th>' +
        '<th>Logged channel</th><th>Result</th></tr></thead><tbody>' + r.rows.map(function (x) {
            var l = LABEL[x.status];
            return '<tr><td>' + esc((captions()[controlIdByLabel(x.control)] || x.control) + (x.slot ? ' ' + x.slot.toLowerCase() : '')) + '</td><td>' + esc(x.output) + '</td><td>' +
                (x.channel ? esc(x.channel) : '<span class="muted">' + esc(x.candidates.join(' or ')) + '</span>') + '</td><td><span class="cc-dot ' + l[0] + '"></span>' + l[1] +
                (x.status === 'seen' ? ': ' + x.presses + ' time' + (x.presses === 1 ? '' : 's') + ', first at ' + x.firstAt.toFixed(1) + ' s, on ' + x.onSeconds.toFixed(1) + ' s in all' : '') +
                (x.status === 'never' ? ' (stayed at ' + x.rest + ')' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        (r.missing.length ? '<p class="hint">Add to the M1 logging setup to check the rest: ' + esc(r.missing.join(', ')) +
            '. One switch can serve several buttons (a rotary or counter switch), so a press shows on each of them.</p>' : '');
}

function controlIdByLabel(label) {
    var z = state.zestek && state.zestek.model;
    var c = z && z.controls.filter(function (x) { return x.label === label; })[0];
    return c ? c.id : '';
}

$('wheel-log').addEventListener('change', function () {
    var file = this.files[0];
    if (!file) return;
    $('wheel-log-hint').textContent = 'Reading ' + file.name + '…';
    (/\.csv$/i.test(file.name) ? file.text() : file.arrayBuffer()).then(function (data) {
        state.wheelLog = { name: file.name, log: lvOpenLog(data, file.name) };
        renderWheelLog();
    }).catch(function (err) { $('wheel-log-hint').textContent = 'Could not read ' + file.name + ': ' + err.message; });
});

// =========================================================================
// Add wheel buttons (car-plan.js)
// =========================================================================

function renderPlan() {
    var z = state.zestek && state.zestek.model, m1 = state.tune && state.tune.m1;
    $('plan-section').hidden = !z || !m1;
    if (!z || !m1) return;
    var want = Math.max(1, Math.min(16, +$('plan-count').value || 1));
    var plan = cpPlan({ zestek: z, isolator: state.isolator && state.isolator.model, m1: m1, sides: state.result.sides }, want);
    var sp = plan.spare;
    $('plan-spare').textContent = 'Spare: ' + sp.messages.map(function (m) { return 'Message ' + m.n + ' (' + cbId(m.id, m.ext) + ') ' + m.free.length + ' signal' + (m.free.length === 1 ? '' : 's'); }).join(', ') +
        ' · FIRMWARE ' + (sp.firmware.length ? sp.firmware.join(', ') : 'none') + ' · ' + sp.outputs + ' Zestek outputs';
    var usable = plan.options.filter(function (o) { return o.capacity; }), full = plan.options.filter(function (o) { return !o.capacity; });
    var html = usable.length ? '' : '<p class="muted">No way in with the current settings: every receive message that can carry wheel bits is full.</p>';
    state.planOptions = usable;
    html += usable.map(function (o, i) {
        var short = o.capacity < want;
        return '<div class="cc-plan"><h3>' + (i === 0 ? 'Best: ' : 'Or: ') + esc(o.title) + '</h3>' +
            '<p class="' + (short ? 'warn' : 'muted') + '">Room for ' + o.capacity + ' button' + (o.capacity === 1 ? '' : 's') + (short ? ' — fewer than the ' + want + ' you asked for' : '') + '.</p>' +
            '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Zestek output</th><th>Position</th><th>Wheel sends</th>' +
            (o.kind === 'copy' ? '<th>Isolator writes</th>' : '') + '<th>M1 signal</th><th>Start bit</th><th>Resource</th></tr></thead><tbody>' +
            o.rows.map(function (r) {
                return '<tr><td>Output ' + r.output + '</td><td class="mono">' + r.position + '</td><td class="mono">' + esc(r.wheel) + '</td>' +
                    (o.kind === 'copy' ? '<td class="mono">' + esc(r.frame) + '</td>' : '') + '<td>' + esc(r.signal) + '</td><td class="mono">' + r.start +
                    '</td><td>Firmware ' + r.firmware + '</td></tr>';
            }).join('') + '</tbody></table></div>' +
            '<ol class="cc-steps">' + o.zestek.map(function (t) { return '<li><b>Zestek Workstation:</b> ' + esc(t) + '</li>'; }).join('') +
            o.isolator.map(function (t) { return '<li><b>CANisolator:</b> ' + esc(t) + '</li>'; }).join('') +
            o.m1.map(function (t) { return '<li><b>M1 Tune:</b> ' + esc(t) + ' Then use each Firmware channel as the switch’s input resource.</li>'; }).join('') + '</ol>' +
            (o.cautions.length ? '<ul class="cc-cautions">' + o.cautions.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' : '') +
            (o.edit && state.isolator ? '<p><button class="btn btn-small btn-secondary" data-apply-plan="' + i + '">Write the CANisolator changes into a copy of the settings</button> ' +
                '<span class="hint">Stored next to the original and chosen above, so the checks show what’s left; the Zestek and M1 Tune steps stay yours.</span></p>' : '') + '</div>';
    }).join('');
    if (full.length) html += '<p class="hint">No room: ' + full.map(function (o) { return esc(o.title.replace(/:.*| reads.*/, '')) + ' (' + esc(o.full) + ')'; }).join('; ') + '.</p>';
    $('plan').innerHTML = html;
}

$('dbc-export').addEventListener('click', function () {
    var z = state.zestek && state.zestek.model;
    if (!z) { showError('Choose a Zestek file first.'); return; }
    var m1 = state.tune && state.tune.m1;
    var names = m1 ? cnFirmwareNames({ zestek: state.zestek, isolator: state.isolator, dash: state.dash ? DASH_MAP : null, sides: state.settings.sides,
                                       captions: captions() }, m1) : {};
    var text = dbExport({ zestek: z, m1: m1, names: names });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'car-config-' + new Date().toISOString().slice(0, 10) + '.dbc';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
});

$('plan-count').addEventListener('input', function () { if (state.result) renderPlan(); });

function renderSides() {
    var iso = state.isolator && state.isolator.model;
    $('sides-row').hidden = !iso;
    if (!iso) return;
    var s = state.result.sides;
    Array.prototype.forEach.call(document.querySelectorAll('[data-side]'), function (sel) { sel.value = s[sel.getAttribute('data-side')]; });
    $('sides-hint').textContent = state.result.sidesInferred ? '(worked out from the routes)' : '(set by you)';
    $('sides-reset').hidden = state.result.sidesInferred;
    $('speeds').innerHTML = ['A', 'B'].map(function (b) {
        var on = state.result.speeds.filter(function (x) { return x.side === b && x.dev !== 'isolator'; });
        var bus = state.result.speeds.filter(function (x) { return x.side === b && x.dev === 'isolator'; })[0];
        return 'Bus ' + b + ' ' + esc(bus ? rateText(bus.kbit) : '?') + (on.length ? ' (' + on.map(function (x) {
            var bad = bus && x.kbit !== null && bus.kbit !== null && x.kbit !== bus.kbit;
            return '<span class="' + (bad ? 'bad' : '') + '">' + esc(x.what.replace(/ CAN Bus 2$/, '') + (bad ? ' ' + rateText(x.kbit) : '')) + '</span>';
        }).join(', ') + ')' : '');
    }).join(' · ');
}

function rateText(k) { return k === null ? 'unknown' : k >= 1000 ? (k / 1000) + ' Mbit/s' : k + ' kbit/s'; }

var SEV = { bad: ['fail', 'Problem'], warn: ['warn', 'Check'], info: ['info', 'Note'], ok: ['ok', 'OK'] };

function renderFindings() {
    var f = state.result.findings;
    $('findings-section').hidden = !(state.zestek || state.isolator || state.tune);
    if (!f.length) {
        $('findings').innerHTML = '<div class="lh-finding ok"><div class="lh-title"><span class="lh-sev">OK</span>No problems found between the chosen configurations.</div></div>';
        return;
    }
    $('findings').innerHTML = f.map(function (x, i) {
        var s = SEV[x.level];
        return '<div class="lh-finding ' + s[0] + '"><div class="lh-title"><span class="lh-sev">' + s[1] + '</span>' + esc(x.title) + '</div>' +
            (x.text ? '<div class="lh-detail">' + esc(x.text) + '</div>' : '') +
            (x.fix && state.isolator ? '<div class="lh-detail"><button class="btn btn-small btn-secondary" data-fix="' + i + '">' + esc(x.fix.text) + ' in a copy of the settings</button></div>' : '') + '</div>';
    }).join('');
}

// =========================================================================
// What a wheel function reaches
// =========================================================================

function userLabel(group) { return state.names['label|g:' + group] || ''; }

function shortGroup(g) {
    var base = g.replace(/\.Activate\.Switch$/, '').replace(/\.Switch$/, '');
    var lbl = userLabel(g) || userLabel(base);
    return lbl || base.replace(/^Driver\./, '');
}

/** Short text for what an M1 reader does: "Cruise On Switch", "Auxiliary.Output 8", or the switch when nothing uses it. */
function m1Short(reader) {
    var rs = reader.ref.readers;
    if (!rs.length) return reader.name + ' (unused)';
    return rs.map(function (r) {
        return r.usedBy.length ? r.usedBy.map(shortGroup).join(', ') : shortGroup(r.group) + ' (unused)';
    }).join('; ');
}

function followUrl(key) {
    return state.tune && state.tune.id ? '../m1-config/index.html?tune=' + encodeURIComponent(state.tune.id) + '&follow=' + encodeURIComponent(key) : null;
}

/** HTML list of what one wheel row reaches. */
function reachesHtml(row, long) {
    if (!row.consumers.length) return '<span class="' + (row.level === 'warn' ? 'warn' : 'muted') + '">' + esc(row.note || '—') + '</span>';
    return row.consumers.map(function (c) {
        if (!c.reader) return '<span class="warn">' + esc(c.path.how) + '</span>';
        var rd = c.reader, head;
        if (rd.dev === 'm1') {
            var url = followUrl(rd.ref.key);
            head = 'M1 ' + (url ? '<a class="cc-follow" href="' + esc(url) + '" title="Open in the M1 Config Viewer">' + esc(rd.name) + '</a>' : esc(rd.name)) +
                ' → ' + esc(long ? rd.detail : m1Short(rd));
        } else head = esc(DEV_NAME[rd.dev] || rd.dev) + ': ' + esc(rd.name);
        return '<div>' + head + (long ? '<div class="cc-path">' + esc(c.path.how) + '</div>' : '') +
            (c.path.ok ? '' : ' <span class="bad">(' + esc(c.path.how) + ')</span>') + '</div>';
    }).join('') + (row.level === 'info' && row.note ? '<div class="cc-path">' + esc(row.note) + '</div>' : '');
}

function fnText(row) {
    var k = row.key;
    if (k.kind === 'open-can') return row.output ? row.output.name : 'Not assigned';
    if (k.kind === 'hub') return k.hubFunction + ' (wheel)';
    return k.typeName + ' mode';
}

function canText(row) {
    if (!row.output) return '';
    return cbId(row.output.id, row.output.ext) + ' ' + cbRange(row.output.bits);
}

function rowLevel(row) { return row.level === 'none' ? '' : row.level; }

// =========================================================================
// Wheel picture with labels
// =========================================================================

function positions() { return state.settings['wheel-positions'] || {}; }
function captions() { return state.settings['wheel-captions'] || {}; }

function controlPos(ctl) {
    var p = positions()[ctl.id];
    return p ? { x: p.x, y: p.y } : { x: ctl.x, y: ctl.y };
}

function controlRows(id) { return state.result.wheel.filter(function (r) { return r.control.id === id; }); }

function controlLevel(rows) {
    var lv = rows.map(rowLevel);
    if (lv.indexOf('warn') >= 0) return 'warn';
    if (lv.indexOf('info') >= 0) return 'info';
    if (lv.indexOf('ok') >= 0) return 'ok';
    return 'none';
}

function labelHtml(ctl) {
    var rows = controlRows(ctl.id), cap = captions()[ctl.id];
    var lines = rows.map(function (r) {
        var assigned = r.output || r.key.kind === 'hub';
        var m1 = r.consumers.filter(function (c) { return c.reader && c.path.ok; }).map(function (c) {
            return c.reader.dev === 'm1' ? m1Short(c.reader) : (DEV_NAME[c.reader.dev] + ': ' + c.reader.name);
        });
        var text = (r.slot ? (SLOT_GLYPH[r.slot] || r.slot) + ' ' : '') + fnText(r);
        return '<div class="cc-fn' + (assigned ? '' : ' none') + '" title="' + esc(text + (m1.length ? ' → ' + m1.join('; ') : '') + (r.note ? ' — ' + r.note : '')) + '">' +
            '<span class="cc-dot ' + rowLevel(r) + '"></span>' + esc(text) + (m1.length ? ' <span class="cc-m1">→ ' + esc(m1.join('; ')) + '</span>' : '') + '</div>';
    }).filter(function (h, i) { return rows[i].output || rows[i].key.kind === 'hub' || rows.length === 1; });
    return '<div class="cc-name">' + esc(cap || ctl.label) + '</div>' + lines.join('') + (ctl.light ? '<div class="cc-fn cc-light-line">' + lightHtml(ctl.light) + '</div>' : '');
}

function swatch(l) {
    return '<span class="cc-swatch' + (l.on ? '' : ' off') + '" style="' + (l.on ? 'background:' + l.color : '') + '" title="' + (l.on ? l.color : 'light off') + '"></span>';
}

/** "Light ● at rest, ● while toggled on (blinks)" */
function lightHtml(light) {
    return 'Light ' + swatch(light.rest) + (light.rest.on ? '' : ' off') + ' at rest, ' + swatch(light.active) +
        (light.active.on ? '' : ' off') + ' ' + esc(light.when) + (light.active.on && light.active.blink ? ' (blinks)' : '');
}

function lightText(light) {
    return 'Light: ' + (light.rest.on ? light.rest.color : 'off') + ' at rest, ' + (light.active.on ? light.active.color : 'off') + ' ' + light.when +
        (light.active.on && light.active.blink ? ', blinking' : '');
}

var PLACEHOLDER = '<svg class="cc-placeholder" viewBox="0 0 1920 1080" role="img" aria-label="Wheel outline (choose a picture of your wheel)">' +
    '<rect width="1920" height="1080" fill="#101010"/>' +
    '<path d="M470 170 Q560 120 700 140 L820 200 L1100 200 L1220 140 Q1360 120 1450 170 L1430 520 Q1440 700 1420 940 Q1180 980 960 980 ' +
    'Q740 980 500 940 Q480 700 490 520 Z" fill="#1c1c1c" stroke="#333" stroke-width="4"/>' +
    '<path d="M250 300 L420 330 L420 760 L250 790 Z M1670 300 L1500 330 L1500 760 L1670 790 Z" fill="#1a1a1a" stroke="#333" stroke-width="4"/>' +
    '<circle cx="960" cy="560" r="190" fill="#151515" stroke="#333" stroke-width="4"/>' +
    '<text x="960" y="575" fill="#555" font-size="40" text-anchor="middle" font-family="sans-serif">Choose a wheel picture</text></svg>';

function renderWheel() {
    var z = state.zestek && state.zestek.model;
    $('wheel-section').hidden = !z;
    if (!z) return;
    $('wheel-title').textContent = 'Steering wheel — ' + z.wheel + (z.layoutKnown ? '' : ' (button positions unknown)');
    var ctls = z.controls.slice(), left = [], right = [];
    ctls.forEach(function (c) { (controlPos(c).x < 0.5 ? left : right).push(c); });
    function byY(a, b) { return controlPos(a).y - controlPos(b).y; }
    left.sort(byY); right.sort(byY);
    function col(list, cls) {
        return '<div class="cc-col ' + cls + '">' + list.map(function (c) {
            return '<div class="cc-label' + (state.selected === c.id ? ' hot' : '') + '" data-ctl="' + esc(c.id) + '">' + labelHtml(c) + '</div>';
        }).join('') + '</div>';
    }
    var stage = '<div class="cc-stage" id="stage">' + (state.imageUrl ? '<img id="wheel-img" src="' + esc(state.imageUrl) + '" alt="Steering wheel">' : PLACEHOLDER) +
        ctls.filter(function (c) { return c.light; }).map(function (c) {
            var p = controlPos(c), l = c.light[state.lightView === 'on' ? 'active' : 'rest'];
            return '<span class="cc-light' + (l.on ? '' : ' off') + (state.lightView === 'on' && l.on && l.blink ? ' blink' : '') + '" style="left:' + (p.x * 100) + '%;top:' + (p.y * 100) + '%' +
                (l.on ? ';--led:' + l.color : '') + '" title="' + esc(c.label + ' — ' + lightText(c.light)) + '"></span>';
        }).join('') +
        ctls.map(function (c) {
            var p = controlPos(c);
            return '<button class="cc-marker ' + controlLevel(controlRows(c.id)) + (state.selected === c.id ? ' hot' : '') + '" data-ctl="' + esc(c.id) +
                '" style="left:' + (p.x * 100) + '%;top:' + (p.y * 100) + '%" title="' + esc(c.label + ' — ' + c.where) + '" aria-label="' + esc(c.label) + '"></button>';
        }).join('') + '</div>';
    var wheel = $('wheel');
    wheel.classList.toggle('editing', state.editing);
    wheel.innerHTML = col(left, 'left') + stage + col(right, 'right') + '<svg class="cc-lines" id="lines"></svg>';
    var img = $('wheel-img');
    if (img && !img.complete) img.addEventListener('load', drawLines);
    requestAnimationFrame(drawLines);
    renderWheelTable();
    renderDetail();
}

function drawLines() {
    var wheel = $('wheel'), svg = $('lines'), stage = $('stage');
    if (!wheel || !svg || !stage) return;
    var wr = wheel.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    svg.setAttribute('viewBox', '0 0 ' + wr.width + ' ' + wr.height);
    svg.setAttribute('width', wr.width); svg.setAttribute('height', wr.height);
    var paths = [];
    Array.prototype.forEach.call(wheel.querySelectorAll('.cc-label'), function (el) {
        var id = el.getAttribute('data-ctl'), ctl = findControl(id);
        if (!ctl) return;
        var lr = el.getBoundingClientRect(), p = controlPos(ctl), isLeft = el.parentNode.classList.contains('left');
        var x1 = (isLeft ? lr.right : lr.left) - wr.left, y1 = lr.top + lr.height / 2 - wr.top;
        var x2 = sr.left - wr.left + p.x * sr.width, y2 = sr.top - wr.top + p.y * sr.height;
        var mid = isLeft ? x1 + 18 : x1 - 18;
        paths.push('<path d="M' + x1 + ' ' + y1 + ' L' + mid + ' ' + y1 + ' L' + x2 + ' ' + y2 + '"' + (id === state.selected ? ' class="hot"' : '') + '/>');
    });
    svg.innerHTML = paths.join('');
}

function findControl(id) {
    var z = state.zestek && state.zestek.model;
    if (!z) return null;
    for (var i = 0; i < z.controls.length; i++) if (z.controls[i].id === id) return z.controls[i];
    return null;
}

function renderDetail() {
    var ctl = state.selected && findControl(state.selected), box = $('control-detail');
    box.hidden = !ctl;
    if (!ctl) return;
    var rows = controlRows(ctl.id), cap = captions()[ctl.id] || '';
    box.innerHTML = '<h3>' + esc(cap || ctl.label) + ' <span class="cc-caption">' + esc(ctl.label + ' · ' + ctl.where) + '</span></h3>' +
        '<table class="event-table data-table cc-table"><thead><tr><th>' + (rows.length > 1 ? 'Action' : '') + '</th><th>Wheel sends</th><th>Mode</th><th>CAN</th><th>Reaches</th></tr></thead><tbody>' +
        rows.map(function (r) {
            return '<tr><td>' + esc(r.slot || '') + '</td><td><span class="cc-dot ' + rowLevel(r) + '"></span>' + esc(fnText(r)) + '</td><td>' + esc(modeText(r)) + '</td>' +
                '<td class="mono">' + esc(canText(r)) + '</td><td>' + reachesHtml(r, true) + '</td></tr>';
        }).join('') + '</tbody></table>' +
        (ctl.light ? '<p>' + lightHtml(ctl.light) + '</p>' : '') +
        '<p class="cc-caption"><label>Your caption: <input type="text" id="caption-input" value="' + esc(cap) + '" placeholder="' + esc(ctl.label) +
        '" maxlength="40"></label> <button class="btn btn-small btn-secondary" id="caption-save">Save</button></p>';
}

function modeText(r) {
    if (r.key.kind !== 'open-can' || !r.output) return '';
    // The input channel only applies to the ten buttons in tap mode (Zestek Workstation shows it nowhere else).
    var led = r.key.led && !r.key.lock && r.key.key < 10 ? '; LED shows ' + r.key.led.name : '';
    return (r.key.lock ? 'Toggle' : 'Momentary') + (r.key.blink ? ', LED blinks' : '') + led;
}

function renderWheelTable() {
    var rows = state.result.wheel;
    $('wheel-table').innerHTML = '<thead><tr><th>Control</th><th>Action</th><th>Wheel sends</th><th>Mode</th><th>CAN</th><th>Reaches</th></tr></thead><tbody>' +
        rows.map(function (r) {
            return '<tr data-ctl="' + esc(r.control.id) + '"><td>' + esc(captions()[r.control.id] || r.control.label) + '</td><td>' + esc(r.slot || '') + '</td>' +
                '<td><span class="cc-dot ' + rowLevel(r) + '"></span>' + esc(fnText(r)) + '</td><td>' + esc(modeText(r)) + '</td>' +
                '<td class="mono">' + esc(canText(r)) + '</td><td>' + (r.output ? reachesHtml(r, false) : '<span class="muted">' + esc(r.note) + '</span>') + '</td></tr>';
        }).join('') + '</tbody>';
}

function selectControl(id) {
    state.selected = state.selected === id ? null : id;
    Array.prototype.forEach.call(document.querySelectorAll('#wheel [data-ctl]'), function (el) {
        el.classList.toggle('hot', el.getAttribute('data-ctl') === state.selected);
    });
    drawLines();
    renderDetail();
    if (state.selected) $('control-detail').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Drag markers while "Move labels" is on.
var drag = null;
$('wheel').addEventListener('pointerdown', function (e) {
    var m = e.target.closest('.cc-marker');
    if (!m || !state.editing) return;
    e.preventDefault();
    drag = { id: m.getAttribute('data-ctl'), el: m, moved: false };
    m.setPointerCapture(e.pointerId);
});
$('wheel').addEventListener('pointermove', function (e) {
    if (!drag) return;
    var sr = $('stage').getBoundingClientRect();
    var x = Math.min(1, Math.max(0, (e.clientX - sr.left) / sr.width)), y = Math.min(1, Math.max(0, (e.clientY - sr.top) / sr.height));
    var pos = Object.assign({}, positions());
    pos[drag.id] = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
    state.settings['wheel-positions'] = pos;
    drag.el.style.left = (x * 100) + '%'; drag.el.style.top = (y * 100) + '%';
    drag.moved = true;
    drawLines();
});
$('wheel').addEventListener('pointerup', function () {
    if (!drag) return;
    var moved = drag.moved;
    drag = null;
    if (moved) {
        dsSetSetting('wheel-positions', positions()).catch(function (err) { showError('Could not save the positions: ' + err.message); });
        renderWheel();
    }
});
$('wheel').addEventListener('click', function (e) {
    var el = e.target.closest('[data-ctl]');
    if (!el || state.editing) return;
    selectControl(el.getAttribute('data-ctl'));
});
$('wheel-table').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-ctl]');
    if (tr && !e.target.closest('a')) { selectControl(tr.getAttribute('data-ctl')); $('wheel').scrollIntoView({ behavior: 'smooth' }); }
});
$('control-detail').addEventListener('click', function (e) {
    if (e.target.id !== 'caption-save') return;
    var caps = Object.assign({}, captions()), v = $('caption-input').value.trim();
    if (v) caps[state.selected] = v; else delete caps[state.selected];
    state.settings['wheel-captions'] = caps;
    dsSetSetting('wheel-captions', caps).then(renderWheel).catch(function (err) { showError('Could not save the caption: ' + err.message); });
});
Array.prototype.forEach.call(document.querySelectorAll('#wheel-lights button'), function (b) {
    b.addEventListener('click', function () {
        state.lightView = b.getAttribute('data-view');
        Array.prototype.forEach.call(document.querySelectorAll('#wheel-lights button'), function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        renderWheel();
    });
});

$('wheel-edit').addEventListener('click', function () {
    state.editing = !state.editing;
    this.setAttribute('aria-pressed', String(state.editing));
    this.textContent = state.editing ? 'Done moving' : 'Move labels';
    $('wheel-reset').hidden = !state.editing;
    $('wheel-hint').textContent = state.editing ? 'Drag each dot onto its button. Positions are saved for this picture.' :
        'Click a control for its whole path. Use a straight-on photo of the wheel\'s front.';
    renderWheel();
});
$('wheel-reset').addEventListener('click', function () {
    if (!window.confirm('Put every dot back at its default position?')) return;
    state.settings['wheel-positions'] = {};
    dsSetSetting('wheel-positions', null).then(renderWheel);
});
$('wheel-image').addEventListener('change', function () {
    var file = this.files[0];
    this.value = '';
    if (!file) return;
    hsPutImage(file, file.type || 'image/jpeg').then(function (id) {
        state.settings['wheel-image'] = id;
        return dsSetSetting('wheel-image', id).then(function () { return hsImageUrl(id); });
    }).then(function (url) { state.imageUrl = url; renderWheel(); })
        .catch(function (err) { showError('Could not store the picture: ' + err.message); });
});
window.addEventListener('resize', drawLines);

// =========================================================================
// Frames and stored files
// =========================================================================

/** The PDM project: what feeds its wiper modules, and every output with its fuse and trigger. */
function renderPdm() {
    var m = state.pdm && state.pdm.model;
    $('pdm-section').hidden = !m;
    if (!m) return;
    function src(x) {
        if (!x) return '<span class="muted">—</span>';
        var from = '';
        if (x.can && state.result) {
            var f = state.result.frames.filter(function (r) { return r.id === x.can.id && r.ext === x.can.ext; })[0];
            if (f && f.senders.length) from = ' <span class="muted">(' + esc(f.senders.map(function (p) { return DEV_NAME[p.dev] || p.dev; }).filter(function (t, i, a) { return a.indexOf(t) === i; }).join(', ')) + ')</span>';
        }
        return esc(x.text) + from;
    }
    var html = m.wipers.map(function (w) {
        var rows = PD_WIPER_SOURCES.filter(function (s) { return w.sources[s[0]] || s[0] === 'park'; }).map(function (s) {
            var x = w.sources[s[0]];
            return '<tr><td>' + esc(s[2]) + '</td><td' + (!x && s[0] === 'park' && (w.settings.RunTillPark || w.settings.Braking) ? ' class="bad"' : '') + '>' +
                (x ? src(x) : s[0] === 'park' ? 'not connected' : '') + '</td></tr>';
        });
        var st = w.settings;
        return '<h3>Wiper module “' + esc(w.name) + '” <span class="muted">(' + esc(w.page) + ' page)</span></h3>' +
            '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Input</th><th>Comes from</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>' +
            '<p class="hint">Run till park ' + (st.RunTillPark ? 'on' : 'off') + ' · braking ' + (st.Braking ? 'on' + (st.BrakingStartDelay !== undefined ? ' (start delay ' + st.BrakingStartDelay + ')' : '') : 'off') +
            (st.IntermittentDelayTime !== undefined ? ' · intermittent delay ' + st.IntermittentDelayTime + ' s' : '') +
            (st.WashWipeTimeWashers !== undefined ? ' · wash ' + st.WashWipeTimeWashers + ' s, wipe ' + st.WashWipeTimeWipers + ' s' : '') +
            (st.VSSForHigh ? ' · fast above ' + st.VSSForHigh + ' speed units' : '') +
            ' · drives ' + (w.outputs.length ? w.outputs.map(function (x) { return esc(x.output.name) + ' (' + esc(x.output.pin || 'no pin') + ', ' + esc(x.role) + ')'; }).join(', ') : 'nothing') + '</p>';
    }).join('');
    var pins = {};
    m.outputs.forEach(function (o) { if (o.pin) pins[o.pin] = (pins[o.pin] || 0) + 1; });
    var outs = m.outputs.slice().sort(function (a, b) { return String(a.pin).localeCompare(String(b.pin), undefined, { numeric: true }); });
    html += '<h3>Outputs</h3><div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Pin</th><th>Name</th><th>Page</th><th>Fuse</th><th>Switched by</th></tr></thead><tbody>' +
        outs.map(function (o) {
            return '<tr><td class="mono' + (o.pin && pins[o.pin] > 1 ? ' bad' : '') + '">' + esc(o.pin || '—') + '</td><td>' + esc(o.name) + '</td><td>' + esc(o.page) + '</td><td>' +
                esc(o.fuse) + ' A</td><td>' + (o.trigger ? src(o.trigger) : '<span class="muted">' + (o.triggerMode ? 'mode ' + esc(o.triggerMode) : 'nothing') + '</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    var ins = m.inputs.filter(function (i) { return i.pin; }).sort(function (a, b) { return a.pin.localeCompare(b.pin, undefined, { numeric: true }); });
    if (ins.length) html += '<h3>Inputs</h3><div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Pin</th><th>Name</th><th>Page</th><th>Read by</th></tr></thead><tbody>' +
        ins.map(function (i) { return '<tr><td class="mono">' + esc(i.pin) + '</td><td>' + esc(i.name) + '</td><td>' + esc(i.page) + '</td><td>' + (i.users.length ? esc(i.users.join(', ')) : '<span class="muted">nothing</span>') + '</td></tr>'; }).join('') +
        '</tbody></table></div>';
    $('pdm-body').innerHTML = html;
}

function routeText(rt) {
    if (!rt) return '<span class="muted">—</span>';
    if (rt.sameBus) return '<span class="muted">not through it (all on bus ' + rt.sameBus + ')</span>';
    if (!rt.from) return '<span class="muted">no sender here</span>';
    var r = rt.row;
    var head = r ? 'Route ' + r.row + (r.note ? ' “' + esc(r.note) + '”' : '') + ' · ' + esc(r.dirName) : 'No route · default';
    var tail = rt.pass ? 'pass' + (r && r.transform ? ' + “' + esc(r.transform.name) + '”' : '') + (r && r.minMs ? ', ≥ ' + r.minMs + ' ms' : '') : 'drop';
    return head + ' → <span class="' + (rt.pass ? '' : 'bad') + '">' + tail + '</span>';
}

function partyHtml(list) {
    if (!list.length) return '<span class="muted">—</span>';
    var seen = {}, m1 = list.filter(function (p) { return p.dev === 'm1' && /^FIRMWARE\d+/.test(p.what); });
    if (m1.length > 3) {
        // Many single-bit M1 signals from one frame: one line.
        var nums = m1.map(function (p) { return +/^FIRMWARE(\d+)/.exec(p.what)[1]; }).sort(function (a, b) { return a - b; });
        var runs = [], st = nums[0], prev = nums[0];
        nums.slice(1).concat([null]).forEach(function (n) {
            if (n === prev + 1) { prev = n; return; }
            runs.push(st === prev ? 'FIRMWARE' + st : 'FIRMWARE' + st + '–' + prev);
            st = prev = n;
        });
        list = list.filter(function (p) { return m1.indexOf(p) < 0; }).concat([{ dev: 'm1', side: m1[0].side, what: runs.join(', ') + ' (' + m1.length + ' signals)' }]);
    }
    return list.filter(function (p) { var k = p.dev + p.what; if (seen[k]) return false; seen[k] = true; return true; }).map(function (p) {
        return '<div>' + esc(DEV_NAME[p.dev] || p.dev) + (state.isolator ? ' <span class="muted">(bus ' + esc(p.side) + ')</span>' : '') +
            ': ' + esc(p.what) + (p.assumed ? ' <span class="muted">*</span>' : '') + '</div>';
    }).join('');
}

function renderFrames() {
    var rows = state.result.frames;
    $('frames-section').hidden = !rows.length;
    $('frames-table').innerHTML = '<thead><tr><th>ID</th><th>Sent by</th>' + (state.isolator ? '<th>CANisolator</th>' : '') + '<th>Read by</th></tr></thead><tbody>' +
        rows.map(function (f) {
            var senders = f.senders.length ? partyHtml(f.senders) : (f.route && f.route.row && f.route.row.note ? '<span class="muted">' + esc(f.route.row.note) + ' (no config here)</span>' : '<span class="muted">—</span>');
            return '<tr><td class="mono">' + esc(cbId(f.id, f.ext)) + '</td><td>' + senders + '</td>' + (state.isolator ? '<td>' + routeText(f.route) + '</td>' : '') +
                '<td>' + partyHtml(f.receivers) + '</td></tr>';
        }).join('') + '</tbody>' +
        (rows.some(function (f) { return f.senders.some(function (p) { return p.assumed; }); })
            ? '<caption class="cc-path" style="caption-side:bottom;text-align:left">* Sent by the M1 firmware package itself; the tune file has no setting for it.</caption>' : '');
}

function renderFiles() {
    $('files-section').hidden = !state.devices.length;
    $('files-table').innerHTML = '<thead><tr><th>Name</th><th>Device</th><th>File</th><th>Saved</th><th>Imported</th><th></th></tr></thead><tbody>' +
        state.devices.map(function (d) {
            return '<tr><td>' + esc(d.name) + '</td><td>' + esc(KIND_NAME[d.kind] || d.kind) + '</td><td>' + esc(d.fileName || '') + '</td>' +
                '<td>' + esc(fmtDate(d.saved)) + '</td><td>' + esc(fmtDate(d.imported)) + '</td><td class="actions">' +
                (state.devices.filter(function (x) { return x.kind === d.kind; }).length > 1
                    ? '<button class="btn btn-small btn-secondary" data-compare="' + esc(d.id) + '" title="What changed between this file and another of the same device">Compare…</button> ' : '') +
                '<button class="btn btn-small btn-secondary" data-rename="' + esc(d.id) + '">Rename</button> ' +
                '<button class="btn btn-small btn-danger" data-delete="' + esc(d.id) + '">Delete</button></td></tr>';
        }).join('') + '</tbody>';
}

$('files-table').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    var id = b.getAttribute('data-rename') || b.getAttribute('data-delete') || b.getAttribute('data-compare'), d = state.devices.filter(function (x) { return x.id === id; })[0];
    if (!d) return;
    if (b.hasAttribute('data-compare')) { openCompare(d); return; }
    if (b.hasAttribute('data-rename')) {
        var name = window.prompt('Name for this configuration:', d.name);
        if (!name || !name.trim()) return;
        dsUpdate(id, { name: name.trim() }).then(refreshDevices).catch(function (err) { showError(err.message); });
    } else {
        if (!window.confirm('Delete “' + d.name + '”? The file itself is not touched.')) return;
        dsDelete(id).then(function () {
            if (state[d.kind] && state[d.kind].rec.id === id) state[d.kind] = null;
            return refreshDevices();
        }).then(saveSelection).then(analyze).catch(function (err) { showError(err.message); });
    }
});

// =========================================================================
// Compare two stored files of one device (config-diff.js)
// =========================================================================

/** Opens the comparison with `d` as the newer file and the next older file of the same device as the older one. */
function openCompare(d) {
    var same = state.devices.filter(function (x) { return x.kind === d.kind; });   // newest first
    var older = same[same.indexOf(d) + 1] || same.filter(function (x) { return x !== d; })[0];
    var opts = same.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name + (x.saved ? ' — ' + fmtDate(x.saved) : '')) + '</option>'; }).join('');
    $('compare-a').innerHTML = opts; $('compare-b').innerHTML = opts;
    $('compare-a').value = older.id; $('compare-b').value = d.id;
    $('compare-box').hidden = false;
    runCompare();
    $('compare-box').scrollIntoView({ block: 'nearest' });
}

function runCompare() {
    var a = $('compare-a').value, b = $('compare-b').value;
    var kind = (state.devices.filter(function (x) { return x.id === b; })[0] || {}).kind;
    $('compare-result').innerHTML = '<p class="muted">Comparing…</p>';
    Promise.all([dsLoad(a), dsLoad(b)]).then(function (r) {
        var rows = cdCompare(kind, parseDevice(kind, r[0].data), parseDevice(kind, r[1].data));
        $('compare-result').innerHTML = a === b ? '<p class="muted">Choose two different files.</p>' : !rows.length ? '<p class="muted">No differences in the settings Car Config reads.</p>' :
            '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Setting</th><th>Before</th><th>After</th></tr></thead><tbody>' +
            rows.map(function (x) {
                return '<tr class="cc-diff-' + x.change + '"><td>' + esc(x.key) + '</td><td>' + (x.before === null ? '<span class="muted">(none)</span>' : esc(x.before)) + '</td><td>' +
                    (x.after === null ? '<span class="muted">(removed)</span>' : esc(x.after)) + '</td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">' + rows.length + ' difference' + (rows.length === 1 ? '' : 's') + '.</p>';
    }).catch(function (err) { $('compare-result').innerHTML = '<p class="bad">' + esc(err.message) + '</p>'; });
}

$('compare-a').addEventListener('change', runCompare);
$('compare-b').addEventListener('change', runCompare);
$('compare-close').addEventListener('click', function () { $('compare-box').hidden = true; });

// =========================================================================
// Controls and startup
// =========================================================================

$('tune-select').addEventListener('change', function () {
    $('tune-file').value = '';
    loadTune(this.value).then(analyze).catch(function (err) { showError('Could not load the tune: ' + err.message); });
});
$('tune-file').addEventListener('change', function () {
    var file = this.files[0];
    if (!file) return;
    $('tune-select').value = '';
    file.arrayBuffer().then(function (buf) { setTune(parseM1Pkg(buf), null); analyze(); })
        .catch(function (err) { showError('Could not read ' + file.name + ': ' + err.message); });
});
DEVICE_KINDS.forEach(function (kind) {
    $(kind + '-select').addEventListener('change', function () {
        loadDevice(kind, this.value).then(saveSelection).then(analyze).catch(function (err) { showError(err.message); });
    });
    $(kind + '-file').addEventListener('change', function () {
        var file = this.files[0];
        this.value = '';
        if (file) importDevice(kind, file);
    });
});
$('dash-on').addEventListener('change', function () { state.dash = this.checked; saveSelection(); analyze(); });
$('bcm-on').addEventListener('change', function () { state.bcm = this.checked; saveSelection(); analyze(); });
document.querySelector('#sides-row').addEventListener('change', function (e) {
    var sel = e.target.closest('[data-side]');
    if (!sel) return;
    var s = Object.assign({}, state.result.sides);
    s[sel.getAttribute('data-side')] = sel.value;
    state.settings.sides = s;
    dsSetSetting('sides', s).then(analyze);
});
$('sides-reset').addEventListener('click', function () { state.settings.sides = null; dsSetSetting('sides', null).then(analyze); });
$('dash-hint').textContent = DASH_MAP.signals.length + ' signals, from the ' + DASH_MAP.source + '.';
$('bcm-hint').textContent = BCM_MAP.frames.map(function (f) { return cbId(f.id, f.ext) + ' ' + f.name; }).join(', ') + ', from the ' + BCM_MAP.source + '.';

var STORAGE_HINTS = {
    server: 'Device files are stored on the TunerControl server.',
    browser: 'Device files are stored in this browser only.',
    memory: 'Browser storage is unavailable here: imported files are kept only until the page is closed.'
};

hsChooseBackend().then(function (backend) {
    $('storage-hint').textContent = STORAGE_HINTS[backend];
    return Promise.all([tsInit(), dsLoadSettings(), hsResourceNames().catch(function () { return {}; })]);
}).then(function (r) {
    state.settings = r[1];
    state.names = r[2] || {};
    return Promise.all([tsList().catch(function () { return []; }), refreshDevices()]);
}).then(function (r) {
    var tunes = r[0];
    $('tune-select').innerHTML = '<option value="">— no tune —</option>' + tunes.map(function (t) {
        return '<option value="' + esc(t.id) + '">' + esc(tsLabel(t)) + '</option>';
    }).join('');
    var sel = state.settings.selection || {};
    function pick(kind) {
        var list = state.devices.filter(function (d) { return d.kind === kind; });
        var want = sel[kind] && list.some(function (d) { return d.id === sel[kind]; }) ? sel[kind] : list.length ? list[0].id : '';
        $(kind + '-select').value = want;
        return loadDevice(kind, want);
    }
    if (sel.dash === false) { state.dash = false; $('dash-on').checked = false; }
    if (sel.bcm === false) { state.bcm = false; $('bcm-on').checked = false; }
    var imageId = state.settings['wheel-image'];
    var image = imageId ? hsImageUrl(imageId).then(function (u) { state.imageUrl = u; }).catch(function () { /* picture not stored here */ }) : null;
    if (tunes.length) $('tune-select').value = tunes[0].id;
    return Promise.all([tunes.length ? loadTune(tunes[0].id) : setTune(null), pick('zestek'), pick('isolator'), pick('pdm'), image]);
}).then(analyze).catch(function (err) { showError(err.message || String(err)); });
