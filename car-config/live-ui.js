/**
 * car-config/live-ui.js — Car Config's live sections and the actions that write settings: the bus check and button test through the
 * CANisolator config tool (live-link.js, live-check.js, button-test.js, stalk-test.js), the harness check (harness-check.js), and "write into a
 * copy of the settings" for planner options and finding fixes (isolator-edit.js). Loaded after app.js; uses its globals
 * (state, $, esc, SEV, analyze, refreshDevices, loadDevice, saveSelection, showError, fmtDate).
 */

var live = {
    link: null,
    sniff: null,           // last sniffer table { buses, at }
    checking: false,       // the bus check asked the tool for the sniffer
    test: null,            // button test state (button-test.js)
    testing: false,
    stalk: null,           // stalk test state (stalk-test.js)
    stalking: false,
    harness: null,         // hcCheck result
    systems: null
};

// ---- Writing settings into a copy -------------------------------------------------------------------------------------------

/** Store a changed copy of the chosen isolator file, select it and check it. */
function storeIsolatorCopy(file, what) {
    var base = state.isolator.rec;
    var name = (base.name.replace(/ \(Car Config[^)]*\)$/, '') + ' (Car Config: ' + what + ')').slice(0, 120);
    return dsSave({ kind: 'isolator', name: name, fileName: null, saved: file.saved,
                    note: 'Made by Car Config from “' + base.name + '”: review it in the config tool before sending', data: file })
        .then(function (r) {
            return refreshDevices().then(function () {
                $('isolator-select').value = r.record.id;
                return loadDevice('isolator', r.record.id);
            }).then(saveSelection).then(analyze).then(function () {
                $('isolator-hint').textContent = (r.duplicate ? 'Already stored as “' + r.record.name + '”. ' : 'Stored “' + r.record.name + '” and chose it. ') +
                    'In the CANisolator config tool: From TunerControl… → this file, check it, then Send to board.';
                $('isolator-hint').classList.add('cc-made');
                window.scrollTo(0, 0);
            });
        });
}

function applyPlanOption(i) {
    var opt = state.planOptions && state.planOptions[i];
    if (!opt || !state.isolator) return;
    var file;
    try { file = ieApplyPlan(state.isolator.rec.data, opt); } catch (e) { showError(e.message); return; }
    showError('');
    storeIsolatorCopy(file, opt.rows.length + ' wheel button' + (opt.rows.length === 1 ? '' : 's')).catch(function (e) { showError(e.message); });
}

function applyFix(i) {
    var f = state.result.findings[i];
    if (!f || !f.fix || !state.isolator) return;
    var file;
    try { file = ieApplyFix(state.isolator.rec.data, f.fix); } catch (e) { showError(e.message); return; }
    showError('');
    storeIsolatorCopy(file, f.fix.text.replace(/^Set /, '')).catch(function (e) { showError(e.message); });
}

$('plan').addEventListener('click', function (e) {
    var b = e.target.closest('[data-apply-plan]');
    if (b) applyPlanOption(+b.getAttribute('data-apply-plan'));
});
$('findings').addEventListener('click', function (e) {
    var b = e.target.closest('[data-fix]');
    if (b) applyFix(+b.getAttribute('data-fix'));
});

// ---- Live link -------------------------------------------------------------------------------------------------------------

function liveStatusText() {
    var s = live.link && live.link.alive() ? live.link.status : null;
    if (!live.link) return { cls: 'bad', text: 'This browser has no BroadcastChannel, so the live link can’t work here.' };
    if (!s) return { cls: 'muted', text: 'The config tool is not open in this browser.' };
    if (!s.connected) return { cls: 'warn', text: 'The config tool is open but not connected to the board' + (s.secure ? '' : ' (and it can’t be: this page isn’t on https or localhost, so the browser hides USB)') + '.' };
    return { cls: 'ok', text: 'Connected to the board' + (s.firmware ? ' (firmware ' + s.firmware + ')' : '') + '.' };
}

/** The board's settings against the chosen file. */
function boardDiff() {
    var s = live.link && live.link.alive() ? live.link.status : null;
    if (!s || !s.settings || !state.isolator) return null;
    try {
        var board = icParse({ format: 'CanIsolatorC6-settings', settings: s.settings });
        return cdCompare('isolator', state.isolator.model, board);
    } catch (e) { return null; }
}

function renderLiveStatus() {
    var sec = $('live-section');
    sec.hidden = !state.isolator;
    if (sec.hidden) return;
    var st = liveStatusText();
    $('live-status').className = 'cc-live-status ' + st.cls;
    $('live-status').textContent = st.text;
    var on = live.link && live.link.alive() && live.link.status.connected;
    $('live-sniff').disabled = !on && !live.checking;
    $('live-sniff').textContent = live.checking ? 'Stop checking' : 'Check the buses';
    $('bt-start').disabled = (!on && !live.testing) || live.stalking;
    var stPossible = !!(state.bcm && state.result && stPlan(state.result, BCM_MAP, null));
    $('st-block').hidden = !stPossible;
    $('st-start').disabled = (!on && !live.stalking) || live.testing;
    $('st-start').textContent = live.stalking ? 'Stop the test' : 'Start the stalk test';
    $('st-reset').hidden = !live.stalk;
    $('bt-start').textContent = live.testing ? 'Stop the test' : 'Start the button test';
    $('bt-reset').hidden = !live.test;
    var d = boardDiff(), s = live.link && live.link.alive() ? live.link.status : null;
    var html = '';
    if (s && s.connected && s.dirty) html = '<span class="warn">The config tool has unsent edits, so Car Config can’t tell what the board runs.</span>';
    else if (d && !d.length) html = '<span class="ok">The board runs the settings chosen above.</span>';
    else if (d) html = '<span class="warn">The board runs different settings from “' + esc(state.isolator.rec.name) + '” (' + d.length + ' change' + (d.length === 1 ? '' : 's') + ': ' +
        esc(d.slice(0, 3).map(function (x) { return x.key; }).join('; ')) + (d.length > 3 ? '…' : '') + ').</span> <button class="btn btn-small btn-secondary" id="live-use-board">Store and check the board’s settings</button>';
    $('live-board').innerHTML = html;
}

function useBoardSettings() {
    var s = live.link.status;
    var data = { format: 'CanIsolatorC6-settings', version: 1, saved: new Date().toISOString(), firmware: s.firmware || null, settings: s.settings, signals: s.signals || [] };
    dsSave({ kind: 'isolator', name: 'CANisolator ' + (s.firmware || '') + ' board ' + data.saved.slice(0, 10), fileName: null, saved: data.saved,
             note: 'Read from the board through the config tool', data: data }).then(function (r) {
        return refreshDevices().then(function () { $('isolator-select').value = r.record.id; return loadDevice('isolator', r.record.id); });
    }).then(saveSelection).then(analyze).catch(function (e) { showError(e.message); });
}
$('live-board').addEventListener('click', function (e) { if (e.target.id === 'live-use-board') useBoardSettings(); });

function onLive(m) {
    if (m.t === 'status') {
        if (m.closed) { live.checking = false; live.testing = false; live.stalking = false; }
        renderLiveStatus();
    } else if (m.t === 'sniff') {
        live.sniff = m;
        if (live.checking) renderBusCheck();
    } else if (m.t === 'frames' && live.testing && live.test) {
        btFeed(live.test, m.frames, m.lost);
        renderButtonTest();
    } else if (m.t === 'frames' && live.stalking && live.stalk) {
        stFeed(live.stalk, m.frames, m.lost);
        renderStalkTest();
    }
}

$('live-open').addEventListener('click', function () {
    // Its own window: browsers slow down timers in background tabs, and the board stops the sniffer after 5 s without polls.
    var w = window.open('../canisolator/index.html', 'tunercontrol-canisolator', 'popup,width=1280,height=860');
    if (!w) window.location.href = '../canisolator/index.html';
});

// ---- Bus check -------------------------------------------------------------------------------------------------------------

$('live-sniff').addEventListener('click', function () {
    showError('');
    if (live.checking) {
        live.checking = false;
        live.link.send({ t: 'sniff', on: false }).catch(function () {});
        renderLiveStatus();
        return;
    }
    live.checking = true;
    $('live-result').innerHTML = '<p class="muted">Waiting for the sniffer…</p>';
    live.link.send({ t: 'sniff', on: true }).then(renderLiveStatus, function (e) { live.checking = false; renderLiveStatus(); showError(e.message); });
    renderLiveStatus();
});

function liveFrameRow(r) {
    var s = r.seen;
    return '<tr class="' + (r.level === 'ok' ? '' : 'cc-' + r.level) + '"><td class="mono">' + esc(cbId(r.id, r.ext)) + '</td><td>' + r.bus + '</td><td>' + esc(r.expected) + '</td>' +
        '<td class="num">' + (s ? (s.hz || 0).toFixed(1) : '—') + '</td><td class="num">' + (s ? s.len : '—') + '</td><td class="mono">' + (s ? esc(String(s.data).replace(/(..)(?!$)/g, '$1 ')) : '') + '</td>' +
        '<td>' + esc(r.notes.join('; ')) + (r.decoded ? (r.notes.length ? '<br>' : '') + '<span class="muted">' + esc(r.decoded) + '</span>' : '') + '</td></tr>';
}

function renderBusCheck() {
    if (!live.sniff || !state.result) return;
    var res = lcCheck({ result: state.result, zestek: state.zestek && state.zestek.model, isolator: state.isolator && state.isolator.model,
                        m1: state.tune && state.tune.m1, dash: state.dash ? DASH_MAP : null,
                        pdm: state.pdm && state.pdm.model, bcm: state.bcm ? BCM_MAP : null }, live.sniff);
    var n = live.sniff.buses[0].length + live.sniff.buses[1].length;
    var html = '<p class="hint">' + n + ' IDs on the buses (bus A ' + live.sniff.buses[0].length + ', bus B ' + live.sniff.buses[1].length + ') · updated ' +
        new Date(live.sniff.at).toLocaleTimeString() + '</p>';
    html += res.findings.map(function (x) {
        var s = SEV[x.level];
        return '<div class="lh-finding ' + s[0] + '"><div class="lh-title"><span class="lh-sev">' + s[1] + '</span>' + esc(x.title) + '</div>' +
            (x.text ? '<div class="lh-detail">' + esc(x.text) + '</div>' : '') + '</div>';
    }).join('');
    html += '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>ID</th><th>Bus</th><th>Expected from</th><th class="num">Hz</th>' +
        '<th class="num">Len</th><th>Data</th><th></th></tr></thead><tbody>' + res.rows.map(liveFrameRow).join('') + '</tbody></table></div>';
    if (res.others.length) {
        html += '<details class="cc-others"><summary>' + res.others.length + ' other frame' + (res.others.length === 1 ? '' : 's') + ' on the buses (no config names them)</summary>' +
            '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>ID</th><th>Bus</th><th class="num">Hz</th><th class="num">Len</th><th>Isolator</th></tr></thead><tbody>' +
            res.others.map(function (o) {
                return '<tr' + (o.gone ? ' class="muted"' : '') + '><td class="mono">' + esc(cbId(o.id, o.ext)) + '</td><td>' + o.bus + '</td><td class="num">' + (o.hz || 0).toFixed(1) +
                    '</td><td class="num">' + o.len + '</td><td>' + esc(o.verdict) + '</td></tr>';
            }).join('') + '</tbody></table></div></details>';
    }
    $('live-result').innerHTML = html;
}

// ---- Button test -----------------------------------------------------------------------------------------------------------

$('bt-start').addEventListener('click', function () {
    showError('');
    if (live.testing) {
        live.testing = false;
        live.link.send({ t: 'monitor', on: false }).catch(function () {});
        renderLiveStatus(); renderButtonTest();
        return;
    }
    var plan = btPlan(state.result);
    if (!plan.controls.length) { showError('No wheel controls send anything to test. Choose the Zestek file first.'); return; }
    if (plan.filters.length > 8) { showError('The test needs ' + plan.filters.length + ' monitor filters; the board has 8.'); return; }
    live.test = btNew(plan);
    live.testing = true;
    live.link.send({ t: 'monitor', on: true, filters: plan.filters }).then(renderLiveStatus, function (e) {
        live.testing = false; renderLiveStatus(); showError(e.message);
    });
    renderLiveStatus(); renderButtonTest();
});
$('bt-reset').addEventListener('click', function () {
    if (!live.test) return;
    live.test = btNew(live.test.plan);
    renderButtonTest();
});

var BT_LEVEL = { ok: 'ok', bad: 'bad', warn: 'warn', none: 'muted', untested: '' };

function renderButtonTest() {
    if (!live.test) { $('bt-result').innerHTML = ''; return; }
    var rep = btReport(live.test);
    var done = rep.rows.filter(function (r) { return r.level !== 'untested'; }).length;
    var html = '<p class="hint">' + (live.testing ? 'Press each button a few times. ' : 'Stopped. ') + done + ' of ' + rep.rows.length + ' controls pressed · ' +
        rep.frames + ' frames in ' + rep.seconds.toFixed(0) + ' s' + (rep.lost ? ' · <span class="warn">' + rep.lost + ' frames lost by the monitor</span>' : '') + '</p>';
    html += '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Control</th><th>Zestek output</th><th>On the wheel’s frame</th>' +
        '<th>What the M1 gets</th><th>M1 signal</th><th>Result</th></tr></thead><tbody>' +
        rep.rows.map(function (r) {
            return '<tr class="' + (r.level === 'bad' ? 'cc-bad' : r.level === 'warn' ? 'cc-warn' : r.level === 'ok' ? 'cc-ok' : '') + '"><td>' + esc(r.label) + '</td><td>' + esc(r.output || '') + '</td>' +
                '<td><span class="mono">' + esc(r.wheel.label) + '</span>' + (r.wheel.presses ? ' · ' + r.wheel.presses + '×' : '') + (r.wheel.held ? ' <b>on</b>' : '') + '</td>' +
                '<td>' + (r.m1.length ? r.m1.map(function (x) {
                    return '<span class="mono">' + esc(x.label) + '</span> <span class="muted">' + esc(x.where) + '</span>' + (x.presses ? ' · ' + x.presses + '×' : '') + (x.held ? ' <b>on</b>' : '');
                }).join('<br>') : '<span class="muted">—</span>') + '</td><td>' + esc(r.firmware.join(', ')) + '</td>' +
                '<td class="' + (BT_LEVEL[r.level] || '') + '">' + esc(r.note) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    if (rep.other.length) {
        html += '<p class="hint">Other bits that changed on the wheel’s frames: ' + rep.other.map(function (o) {
            return esc(cbId(o.id, o.ext)) + ' B' + o.byte + ' bit ' + o.bit + ' (' + o.changes + '×)';
        }).join(', ') + '. No control in the Zestek file sends them: the wheel may run other settings.</p>';
    }
    $('bt-result').innerHTML = html;
}

// ---- Stalk test (the BCM's frames) ----------------------------------------------------------------------------------------

$('st-start').addEventListener('click', function () {
    showError('');
    if (live.stalking) {
        live.stalking = false;
        live.link.send({ t: 'monitor', on: false }).catch(function () {});
        renderLiveStatus(); renderStalkTest();
        return;
    }
    var plan = stPlan(state.result, state.bcm ? BCM_MAP : null, state.pdm && state.pdm.model);
    if (!plan) { showError('Tick the Aston CAN BCM above first.'); return; }
    live.stalk = stNew(plan);
    live.stalking = true;
    live.link.send({ t: 'monitor', on: true, filters: plan.filters }).then(renderLiveStatus, function (e) {
        live.stalking = false; renderLiveStatus(); showError(e.message);
    });
    renderLiveStatus(); renderStalkTest();
});
$('st-reset').addEventListener('click', function () {
    if (!live.stalk) return;
    live.stalk = stNew(live.stalk.plan);
    renderStalkTest();
});

function renderStalkTest() {
    if (!live.stalk) { $('st-result').innerHTML = ''; return; }
    var rep = stReport(live.stalk);
    var html = '<p class="hint">' + (live.stalking ? 'Work the stalk and the light switch. ' : 'Stopped. ') + rep.done + ' of ' + rep.items.length + ' done · ' +
        rep.frames + ' BCM frames on bus ' + esc(live.stalk.plan.side) + ' in ' + rep.seconds.toFixed(0) + ' s' +
        (rep.lost ? ' · <span class="warn">' + rep.lost + ' frames lost by the monitor</span>' : '') + '</p>';
    html += rep.health.map(function (h) {
        var s = SEV[h.level];
        return '<div class="lh-finding ' + s[0] + '"><div class="lh-title"><span class="lh-sev">' + s[1] + '</span>' + esc(h.text) + '</div></div>';
    }).join('');
    html += '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Try</th><th>Seen</th><th>In the PDM</th></tr></thead><tbody>' +
        rep.items.map(function (r) {
            return '<tr class="' + (r.done ? 'cc-ok' : '') + '"><td>' + esc(r.label) + '</td><td class="' + (r.done ? 'ok' : 'muted') + '">' + (r.done ? '✓ ' : '') + esc(r.note) + '</td>' +
                '<td>' + (r.drives ? esc(r.drives) : '<span class="muted">—</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    $('st-result').innerHTML = html;
}

// ---- Harness ---------------------------------------------------------------------------------------------------------------

function renderHarness() {
    if (!live.systems || !state.result) { $('harness-section').hidden = true; return; }
    var raw = state.isolator ? state.isolator.rec.data.settings : null;
    var h = hcCheck(live.systems, { result: state.result, isolator: state.isolator && state.isolator.model, raw: raw });
    live.harness = h;
    $('harness-section').hidden = !h.network || !state.isolator;
    if ($('harness-section').hidden) return;
    var html = '<p class="hint">System “' + esc(h.system) + '”, network “' + esc(h.network) + '” · ' + h.sides.map(function (s) {
        return 'bus ' + s.bus + ': ' + (s.devices.join(', ') || 'no devices') + ' · ' + s.terminations + ' termination' + (s.terminations === 1 ? '' : 's');
    }).join(' — ') + '</p>';
    html += h.findings.map(function (x) {
        var s = SEV[x.level];
        return '<div class="lh-finding ' + s[0] + '"><div class="lh-title"><span class="lh-sev">' + s[1] + '</span>' + esc(x.title) + '</div>' +
            (x.text ? '<div class="lh-detail">' + esc(x.text) + '</div>' : '') + '</div>';
    }).join('');
    html += '<div class="table-scroll"><table class="event-table data-table cc-table"><thead><tr><th>Device</th><th>In the harness</th><th>Harness bus</th><th>Car Config bus</th><th></th></tr></thead><tbody>' +
        h.rows.map(function (r) {
            return '<tr class="' + (r.level === 'bad' ? 'cc-bad' : r.level === 'warn' ? 'cc-warn' : '') + '"><td>' + esc(r.label) + '</td><td>' + esc(r.harness || '—') + '</td><td>' +
                esc(r.harnessSide || '—') + '</td><td>' + esc(r.carSide || '—') + '</td><td class="muted">' + esc(r.note) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    if (!h.findings.length) html = '<div class="lh-finding ok"><div class="lh-title"><span class="lh-sev">OK</span>The harness agrees with Car Config.</div></div>' + html;
    $('harness-result').innerHTML = html;
}

// ---- Wiring into app.js ------------------------------------------------------------------------------------------------------

/** Called by analyze() after the other sections. */
function renderLive() {
    renderLiveStatus();
    if (live.checking) renderBusCheck();
    if (live.test) {
        // New settings or sides: the test's frames may have changed.
        live.test = live.testing ? live.test : null;
        renderButtonTest();
    }
    if (live.stalk) { live.stalk = live.stalking ? live.stalk : null; renderStalkTest(); }
    if (live.systems === null && !live.loadingSystems) {
        live.loadingSystems = true;     // after app.js chose the storage backend
        hsListSystems().then(function (list) { live.systems = list; }, function () { live.systems = []; }).then(renderHarness);
    } else renderHarness();
}

live.link = typeof llOpen === 'function' ? llOpen(onLive) : null;
setInterval(renderLiveStatus, 2000);
window.addEventListener('pagehide', function () { if (live.link) live.link.close(); });
