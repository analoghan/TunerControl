/**
 * harness/app.js — Harness Builder page: open/import/save harnesses, edit connectors and splices,
 * show consistency checks and the comparison with an M1 tune.
 */

var state = {
    id: null,             // stored harness id (null until first save)
    name: '',
    model: null,
    revision: 0, latest: 0, revisions: [],
    dirty: false,
    checks: [], issuesByRow: {}, issuesByBlock: {},
    tab: 'connectors',
    selConnector: null, selSplice: null,
    tunes: [], tunePkg: null, tuneId: '', resourceNames: {}, show: 'problems', parts: {}, photos: {},
    openIssues: {},       // 'kind|block|index' → true for rows whose problem details are shown
    diagram: '',          // '' = overview, 'system', 'trace:<key>', or a connector/splice id
    systems: [],          // all harness systems
    system: null,         // the system this harness belongs to (or null)
    sysMembers: [],       // other harnesses of that system: [{ id, name, model, revision }]
    tuneScope: 'system',
    canPinsOpen: {},      // CAN device/feed id → true while its pin links are shown
    compare: null,        // Revisions tab: { from: revision, to: revision | 'open', diff, fromLabel, toLabel }
    revCache: {}          // 'harnessId|revision' → stored model, for comparing revisions
};

function $(id) { return document.getElementById(id); }

function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function setStatus(text) { $('status').textContent = text || ''; $('status').hidden = !text; }
function showError(text) { $('error').textContent = text || ''; $('error').hidden = !text; }

var STORAGE_HINTS = {
    server: 'Harnesses are stored on the TunerControl server, with every saved revision. Backup & Restore saves them all with everything else.',
    browser: 'Harnesses are stored in this browser only, with every saved revision. Backup & Restore saves them all with everything else.',
    memory: 'Browser storage is unavailable here — harnesses are kept only until the page is closed. Export .xlsx to keep your work.'
};

// =========================================================================
// Harness list, open, import, save
// =========================================================================

function refreshHarnessList(selectId) {
    return hsList().then(function (list) {
        var sel = $('harness-select');
        sel.innerHTML = list.length ? list.map(function (h) {
            return '<option value="' + esc(h.id) + '">' + esc(h.name) + ' — rev ' + h.revision + ', ' +
                esc(new Date(h.updated).toLocaleString()) + '</option>';
        }).join('') : '<option value="">No saved harnesses</option>';
        if (selectId) sel.value = selectId;
        $('open-btn').disabled = !list.length;
    });
}

function confirmDiscard() {
    return !state.dirty || window.confirm('Discard unsaved changes to "' + state.name + '"?');
}

function openHarness(id, revision) {
    showError('');
    return hsLoad(id, revision).then(function (h) {
        state.id = h.id; state.name = h.name; state.model = harnessUpgrade(h.data);
        state.revision = h.revision; state.latest = h.latest; state.revisions = h.revisions;
        state.selConnector = state.model.connectors[0] ? state.model.connectors[0].id : null;
        state.selSplice = state.model.splices[0] ? state.model.splices[0].id : null;
        setDirty(false);
        showEditor();
        return loadSystemContext();
    }).catch(function (err) { showError('Could not open the harness: ' + err.message); });
}

function newHarness() {
    state.id = null; state.name = 'New harness'; state.revision = 0; state.latest = 0; state.revisions = [];
    state.model = { name: 'New harness', sheets: [{ name: 'Connectors', kind: 'connectors' }, { name: 'Splices', kind: 'splices' }],
                    connectors: [], splices: [] };
    state.selConnector = null; state.selSplice = null;
    state.system = null; state.sysMembers = [];
    setDirty(true);
    showEditor();
    renderSystemSelect();
}

function importXlsx(file) {
    showError('');
    setStatus('Reading ' + file.name + '…');
    var name = file.name.replace(/\.xlsx$/i, ''), parts;
    file.arrayBuffer().then(readXlsx).then(function (wb) {
        var model = harnessFromWorkbook(wb, name);
        parts = [{ name: name, model: model }];
        // Sheets that are their own (sub-)harness: a connector name shared with another sheet = a mating pair.
        harnessSplitCandidates(model).forEach(function (c) {
            if (!window.confirm('The sheet "' + c.sheet + '" has its own ' + c.shared.join(', ') + ' connector, which mates with ' +
                    c.shared.join(', ') + ' on another sheet. Import "' + c.sheet + '" as a separate harness, joined to the main one?')) return;
            var split = harnessSplitSheet(parts[0].model, c.sheet, name + ' - ' + c.sheet);
            parts[0].model = split.main;
            parts.push({ name: split.sub.name, model: split.sub });
        });
        return parts.reduce(function (p, part) {
            return p.then(function () {
                return hsStoreModelImages(part.model, function (done, total) {
                    setStatus('Storing images for ' + part.name + ': ' + done + ' of ' + total + '…');
                }).then(function (n) {
                    part.images = n;
                    setStatus('Saving ' + part.name + '…');
                    return hsSave(null, part.name, part.model, 'Imported from ' + file.name);
                }).then(function (saved) { part.id = saved.id; });
            });
        }, Promise.resolve());
    }).then(function () {
        return joinImportedToSystem(parts);
    }).then(function () {
        var main = parts[0], c = main.model.connectors.length, sp = main.model.splices.length;
        setStatus('Imported ' + file.name + ': ' + c + ' connector' + (c === 1 ? '' : 's') + ', ' + sp + ' splice' + (sp === 1 ? '' : 's') +
            (main.images ? ', ' + main.images + ' image' + (main.images === 1 ? '' : 's') : '') +
            (parts.length > 1 ? ' — plus ' + parts.slice(1).map(function (p) { return '"' + p.name + '"'; }).join(', ') + ' as separate harness' +
                (parts.length > 2 ? 'es' : '') : '') + '.');
        return refreshHarnessList(main.id).then(function () { return openHarness(main.id); });
    }).catch(function (err) {
        setStatus('');
        showError('Could not import ' + file.name + ': ' + err.message);
    }).then(function () { $('xlsx-input').value = ''; });
}

/**
 * After an import: put split-off sub-harnesses in a system with the main harness, and offer to join a
 * system with saved harnesses whose connectors mate with the new ones.
 */
function joinImportedToSystem(parts) {
    var newIds = parts.map(function (p) { return p.id; });
    return Promise.all([hsListSystems(), hsList()]).then(function (r) {
        var systems = r[0], others = r[1].filter(function (h) { return newIds.indexOf(h.id) < 0; });
        return Promise.all(others.map(function (h) {
            return hsLoad(h.id).then(function (x) { return { id: x.id, name: x.name, model: harnessUpgrade(x.data) }; }, function () { return null; });
        })).then(function (loaded) {
            var partners = [];
            loaded.filter(Boolean).forEach(function (o) {
                var joins = harnessMates(parts.map(function (p) { return { id: p.id, name: p.name, model: p.model }; }).concat([o]), {}).mates
                    .filter(function (l) { return l.a.harness === o.id || l.b.harness === o.id; });
                if (joins.length) partners.push({ harness: o, connectors: joins.map(function (l) { return l.a.connector; }) });
            });
            var target = null, ask = null;
            partners.some(function (p) {
                var sys = systems.filter(function (s) { return s.harnesses.indexOf(p.harness.id) >= 0; })[0];
                if (sys) { target = sys; ask = p; return true; }
                return false;
            });
            if (!target && partners.length) ask = partners[0];
            var join = null;
            if (ask) {
                var q = '"' + parts[0].name + '" plugs into "' + ask.harness.name + '" (' + ask.connectors.join(', ') + ' mate). ' +
                    (target ? 'Add it to the system "' + target.name + '"?' : 'Create a system with both?');
                if (window.confirm(q)) join = { system: target, partner: ask.harness };
            }
            if (!join && parts.length < 2) return null;
            var sys = join && join.system ? join.system : null, ids = newIds.slice();
            if (join && !sys) ids.push(join.partner.id);
            if (!sys) {
                var name = window.prompt('Name for the system that joins these harnesses (e.g. the car):', parts[0].name + ' system');
                if (name === null || !name.trim()) return null;
                return hsSaveSystem(null, { name: name.trim(), harnesses: ids });
            }
            ids.forEach(function (id) { if (sys.harnesses.indexOf(id) < 0) sys.harnesses.push(id); });
            return hsSaveSystem(sys.id, sys);
        });
    });
}

function saveHarness() {
    var name = $('name-input').value.trim() || 'Harness';
    var older = state.id && state.revision !== state.latest;
    var note = window.prompt(older ? 'Note for this revision (restores revision ' + state.revision + '):'
                                   : 'Note for this revision (optional):', older ? 'Restored revision ' + state.revision : '');
    if (note === null) return;
    state.model.name = name;
    hsSave(state.id, name, state.model, note).then(function (saved) {
        setStatus('Saved revision ' + saved.revision + '.');
        return refreshHarnessList(saved.id).then(function () { return openHarness(saved.id); });
    }).catch(function (err) { showError('Could not save: ' + err.message); });
}

function exportXlsx() {
    var ids = {};
    state.model.connectors.concat(state.model.splices).forEach(function (b) {
        (b.images || []).forEach(function (im) { if (im.id) ids[im.id] = true; });
    });
    setStatus(Object.keys(ids).length ? 'Collecting images…' : '');
    var data = {};
    Promise.all(Object.keys(ids).map(function (id) {
        return hsImageBytes(id).then(function (b) { data[id] = b; }, function () { /* missing image: left out */ });
    })).then(function () {
        downloadXlsx(writeXlsx(harnessToWorkbook(state.model, data)));
        var missing = Object.keys(ids).length - Object.keys(data).length;
        setStatus(missing ? missing + ' image' + (missing === 1 ? ' was' : 's were') + ' not found and left out of the export.' : '');
    }).catch(function (err) { showError('Could not export: ' + err.message); });
}

function downloadXlsx(bytes) {
    downloadFile(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx');
}

/** Save bytes or text as "<harness name> rev N<suffix>". */
function downloadFile(data, type, suffix) {
    var blob = new Blob([data], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = ($('name-input').value.trim() || 'harness').replace(/[\\/:*?"<>|]+/g, '_') +
        (state.revision ? ' rev ' + state.revision : '') + suffix;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
}

/** Delete the revision being viewed, then show the newest remaining one. */
function deleteRevision() {
    if (!state.id || state.revisions.length < 2) return;
    var r = state.revisions.filter(function (x) { return x.revision === state.revision; })[0] || {};
    var msg = 'Delete revision ' + state.revision + (r.saved ? ' (' + new Date(r.saved).toLocaleString() + (r.note ? ' — ' + r.note : '') + ')' : '') +
        '? ' + (state.revisions.length === 2 ? 'The other revision is kept.' : 'The other ' + (state.revisions.length - 1) + ' revisions are kept.') +
        (state.dirty ? '\n\nYour unsaved changes will be discarded.' : '');
    if (!window.confirm(msg)) return;
    var deleted = state.revision;
    hsDeleteRevision(state.id, deleted).then(function (res) {
        setDirty(false);
        setStatus('Deleted revision ' + deleted + '.');
        return refreshHarnessList(state.id).then(function () { return openHarness(state.id, res.latest); });
    }).catch(function (err) { showError('Could not delete the revision: ' + err.message); });
}

function deleteHarness() {
    if (!state.id) { state.model = null; setDirty(false); hideEditor(); return; }
    if (!window.confirm('Delete "' + state.name + '" and all of its revisions?')) return;
    hsDelete(state.id).then(function () {
        state.id = null; state.model = null; setDirty(false);
        hideEditor();
        setStatus('Harness deleted.');
        return refreshHarnessList();
    }).catch(function (err) { showError('Could not delete: ' + err.message); });
}

function setDirty(d) {
    state.dirty = d;
    $('dirty-flag').hidden = !d;
}

// =========================================================================
// Editor shell
// =========================================================================

function showEditor() {
    $('editor').hidden = false;
    $('empty-state').hidden = true;
    $('name-input').value = state.name;
    var rs = $('revision-select');
    rs.innerHTML = state.revisions.length ? state.revisions.map(function (r) {
        return '<option value="' + r.revision + '">' + r.revision + ' — ' + esc(new Date(r.saved).toLocaleString()) +
            (r.note ? ' — ' + esc(r.note) : '') + '</option>';
    }).join('') : '<option value="">Not saved</option>';
    if (state.revision) rs.value = String(state.revision);
    rs.disabled = !state.revisions.length;
    $('delete-revision-btn').disabled = state.revisions.length < 2;
    $('delete-revision-btn').title = state.revisions.length < 2 ? 'Only one revision — use Delete to remove the harness' : '';
    var older = state.id && state.revision !== state.latest;
    $('revision-hint').hidden = !older;
    $('revision-hint').textContent = older ? 'Viewing revision ' + state.revision + ' of ' + state.latest +
        '. Saving makes it the newest revision; Export saves a copy without changing anything.' : '';
    $('delete-btn').textContent = state.id ? 'Delete' : 'Close';
    state.compare = null;
    runChecks();
    renderAll();
}

function hideEditor() {
    $('editor').hidden = true;
    $('empty-state').hidden = false;
}

function selectTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab').forEach(function (t) {
        var on = t.getAttribute('data-tab') === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['connectors', 'splices', 'cables', 'diagram', 'layout', 'system', 'can', 'checks', 'build', 'parts', 'revisions', 'tune'].forEach(function (p) { $('panel-' + p).hidden = p !== tab; });
    if (tab === 'system') renderSystem();
    if (tab === 'connectors' && state.model) renderConnectorEditor();   // CAN pin tags may have changed
    if (tab === 'can') renderCan();
    if (tab === 'checks') renderChecks();
    if (tab === 'cables') renderCables();
    if (tab === 'build') renderBuild();
    if (tab === 'layout') renderLayout();
    if (tab === 'parts') renderParts();
    if (tab === 'revisions') renderRevisions();
    if (tab === 'diagram') renderDiagram();
    if (tab === 'tune') loadTunes();
}

function renderAll() {
    $('count-connectors').textContent = state.model.connectors.length;
    $('count-splices').textContent = state.model.splices.length;
    renderConnectorList();
    renderSpliceList();
    renderConnectorEditor();
    renderSpliceEditor();
    if (state.tab === 'checks') renderChecks();
    if (state.tab === 'cables') renderCables();
    if (state.tab === 'tune') renderTune();
    if (state.tab === 'diagram') renderDiagram();
    if (state.tab === 'system') renderSystem();
    if (state.tab === 'can') renderCan();
    if (state.tab === 'build') renderBuild();
    if (state.tab === 'layout') renderLayout();
    if (state.tab === 'parts') renderParts();
}

// =========================================================================
// Checks
// =========================================================================

var checkTimer = null;

function runChecks() {
    state.checks = harnessCheck(state.model).concat(cableIssues(), wireIssues(), partIssues(), layoutIssues());
    state.issuesByRow = {}; state.issuesByBlock = {};
    state.checks.forEach(function (i) {
        if (i.ref) {
            var key = i.ref.kind + '|' + i.ref.block + '|' + i.ref.index;
            (state.issuesByRow[key] = state.issuesByRow[key] || []).push(i);
        }
        var block = i.ref ? i.ref.block : i.where;
        var b = state.issuesByBlock[block] = state.issuesByBlock[block] || { error: 0, warning: 0 };
        b[i.severity]++;
    });
    var errors = state.checks.filter(function (i) { return i.severity === 'error'; }).length;
    $('count-cables').textContent = state.cables.cables.length || '';
    $('count-checks').textContent = errors ? errors + ' errors' : state.checks.length ? state.checks.length + ' warnings' : '✓';
}

/** Re-run checks shortly after an edit and refresh markers without rebuilding the inputs being typed in. */
function scheduleChecks() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(function () {
        runChecks();
        renderConnectorList();
        renderSpliceList();
        refreshRowMarkers();
        if (state.tab === 'checks') renderChecks();
        if (state.tab === 'tune') renderTune();
    }, 350);
}

function rowIssues(kind, block, index) {
    return state.issuesByRow[kind + '|' + block + '|' + index] || [];
}

/**
 * Error (!) / warning (?) marker. Hovering shows the problems; with `row` (an editor row index) it is a button
 * that opens the problem details under the row.
 */
function markerHtml(issues, row, open) {
    if (!issues.length) return '';
    var error = issues.some(function (i) { return i.severity === 'error'; });
    var text = issues.map(function (i) { return i.message; }).join('\n');
    var cls = 'marker ' + (error ? 'marker-error' : 'marker-warning'), label = (error ? 'Error: ' : 'Warning: ') + text;
    if (row === undefined) {
        return '<span class="' + cls + '" title="' + esc(text) + '" role="img" aria-label="' + esc(label) + '">' + (error ? '!' : '?') + '</span>';
    }
    return '<button class="' + cls + '" data-show-issues="' + row + '" title="' + esc(text) + '" aria-expanded="' + (open ? 'true' : 'false') +
        '" aria-label="' + esc(label + ' (show details)') + '">' + (error ? '!' : '?') + '</button>';
}

function issueKey(kind, block, index) { return kind + '|' + block + '|' + index; }

/** Problem details for one editor row: each message, with "Use …" (suggested fix) and "Go to …" buttons. */
function issueDetailHtml(kind, blockId, index, colspan) {
    var issues = rowIssues(kind, blockId, index);
    if (!issues.length) return '';
    return '<tr class="issue-row" data-issues-for="' + index + '"><td colspan="' + colspan + '"><ul>' + issues.map(function (i, n) {
        var actions = '';
        if (i.fix) actions += ' <button class="btn btn-small" data-row-fix="' + index + '|' + n + '">Use ' + esc(i.fix) + '</button>';
        if (i.target && i.target !== i.fix) {
            actions += ' <button class="btn btn-small btn-secondary" data-goto-target="' + esc(i.target) + '">Go to ' + esc(i.target) + '</button>';
        }
        return '<li class="issue-' + i.severity + '"><span class="issue-text">' + esc(i.message) + '</span>' + actions + '</li>';
    }).join('') + '</ul></td></tr>';
}

/** After checks re-run: update markers and open detail rows without rebuilding the inputs being typed in. */
function refreshRowMarkers() {
    document.querySelectorAll('[data-marker]').forEach(function (cell) {
        var parts = cell.getAttribute('data-marker').split('|'), index = parseInt(parts[2], 10);
        var key = issueKey(parts[0], parts[1], index), issues = rowIssues(parts[0], parts[1], index);
        if (!issues.length) delete state.openIssues[key];
        cell.innerHTML = markerHtml(issues, index, !!state.openIssues[key]);
        var tr = cell.parentNode, next = tr.nextElementSibling;
        if (next && next.classList.contains('issue-row')) next.remove();
        if (state.openIssues[key]) tr.insertAdjacentHTML('afterend', issueDetailHtml(parts[0], parts[1], index, tr.children.length));
    });
}

function renderChecks() {
    var list = state.checks;
    if (!list.length) {
        $('checks').innerHTML = '<p class="ok-banner">No problems found: every connection matches at both ends.</p>';
        return;
    }
    var errors = list.filter(function (i) { return i.severity === 'error'; }).length;
    var html = '<p class="result-count">' + errors + ' error' + (errors === 1 ? '' : 's') + ', ' + (list.length - errors) +
        ' warning' + (list.length - errors === 1 ? '' : 's') + '</p>' +
        '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th></th><th>Where</th><th>Problem</th>' +
        '<th><span class="sr-only">Actions</span></th></tr></thead><tbody>';
    list.forEach(function (i, n) {
        html += '<tr><td>' + markerHtml([i]) + '</td><td class="param-name"><button class="link-btn" data-goto-issue="' + n + '">' +
            esc(i.where) + '</button></td><td>' + esc(i.message) + '</td><td class="actions">' +
            (i.fix ? '<button class="btn btn-small" data-fix="' + n + '">Use ' + esc(i.fix) + '</button>' : '') + '</td></tr>';
    });
    $('checks').innerHTML = html + '</tbody></table></div>';
}

// =========================================================================
// Cables (harness-cable.js): twisted pairs and other multi-conductor cables
// =========================================================================

/** Cable problems as check issues, on the row of the cable's first wire; the notes (info) stay on the Cables tab. Sets state.cables. */
function cableIssues() {
    state.cables = harnessCables(state.model);
    var out = [];
    state.cables.cables.forEach(function (c) {
        var w = c.wires[0], end = w.from.kind === 'pin' ? w.from : w.to.kind === 'pin' ? w.to : null, ref = null;
        var conn = end ? findConnector(end.block) : null;
        if (conn) {
            var cavity = end.label.slice(end.block.length + 1);
            for (var i = 0; i < conn.pins.length; i++) if (conn.pins[i].cavity === cavity) { ref = { kind: 'pin', block: conn.id, index: i }; break; }
        }
        c.problems.forEach(function (p) {
            if (p.severity === 'info') return;
            out.push({ severity: p.severity, where: end ? end.label : c.name, message: 'Cable ' + c.name + ': ' + p.message, target: null, ref: ref, fix: null });
        });
    });
    return out;
}

/** Wire size, colour, circuit number and load checks (harness-wire.js), tied to the cavity or splice row they come from. */
function recordRefs() {
    var refs = new Map();
    state.model.connectors.forEach(function (c) { c.pins.forEach(function (p, i) { refs.set(p, { kind: 'pin', block: c.id, index: i }); }); });
    state.model.splices.forEach(function (s) { s.wires.forEach(function (w, i) { refs.set(w, { kind: 'wire', block: s.id, index: i }); }); });
    return refs;
}

/** Housing and contact checks (harness-parts.js) against the built-in Deutsch data and the parts library. */
function partIssues() {
    var refs = recordRefs();
    return harnessPartChecks(state.model, state.parts).map(function (i) {
        return { severity: i.severity, where: i.ref ? i.where : i.block, message: i.message, target: null, ref: (i.ref && refs.get(i.ref)) || null, fix: null };
    });
}

function wireIssues() {
    var refs = recordRefs();
    return harnessWireChecks(state.model, harnessCutList(state.model)).map(function (i) {
        return { severity: i.severity, where: i.where, message: i.message, target: null, ref: (i.ref && refs.get(i.ref)) || null, fix: null };
    });
}

/** A connector's pin fields: the editor always has the Cable column (to name a cable on any connector); elsewhere (the PDF) only
 * when one of its wires is in a cable. */
function connectorFields(c, editor) {
    var withCable = editor || !!state.cables && c.pins.some(function (p) { return state.cables.byEndpoint[harnessEndpointName(c.id, p.cavity)]; });
    return harnessPinFields(c, withCable);
}

function cableEndHtml(e) {
    if (e.kind === 'pin' || e.kind === 'splice') return '<button class="link-btn" data-cable-goto="' + esc(e.label) + '">' + esc(e.label) + '</button>';
    return esc(e.label || '—');
}

function renderCables() {
    var el = $('cables'), r = state.cables;
    if (!state.model || !r) { el.innerHTML = ''; return; }
    var named = r.cables.filter(function (c) { return c.explicit; }).length, detected = r.cables.length - named;
    var html = '<div class="build-bar"><span class="hint">' + r.cables.length + ' cable' + (r.cables.length === 1 ? '' : 's') +
        (r.cables.length ? ' — ' + named + ' named in the Cable column, ' + detected + ' detected' : '') + '</span><span class="spacer"></span>' +
        (detected ? '<button class="btn btn-small btn-secondary" id="cables-name" title="Write the detected names into the Cable column of their wires, so ' +
            'they stay as they are">Name the detected cables</button>' : '') + '</div>';
    if (r.untyped.length) {
        html += '<p class="hint">' + r.untyped.map(function (u) { return '<strong>' + esc(u.pn) + '</strong> (' + u.count + ' wire' + (u.count === 1 ? '' : 's') + ')'; })
            .join(', ') + ' look' + (r.untyped.length === 1 ? 's' : '') + ' like a cable but ' + (r.untyped.length === 1 ? 'is' : 'are') +
            ' not a known cable type — add ' + (r.untyped.length === 1 ? 'it' : 'them') + ' to the list below.</p>';
    }
    if (r.cables.length) {
        html += '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th>Cable</th><th>Type</th><th>Part number</th>' +
            '<th>Conductors</th><th>Shield / drain</th><th>Notes</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
            r.cables.map(function (c, n) {
                var name = c.explicit ? '<input type="text" class="text-input cable-name" data-cable="' + n + '" value="' + esc(c.name) +
                    '" aria-label="Name of cable ' + esc(c.name) + '" title="Renames the cable in every cavity that names it; empty leaves it to detection">'
                    : esc(c.name) + ' <span class="hint">detected</span>';
                var wires = function (list) {
                    return list.map(function (w) { return cableEndHtml(w.from) + ' → ' + cableEndHtml(w.to) + ' <span class="hint">' + esc(w.wire) + '</span>'; }).join('<br>');
                };
                return '<tr><td>' + name + '</td><td>' + esc(c.type ? c.type.label : 'Cable') + '</td><td class="param-name">' + esc(c.pn) + '</td><td>' +
                    wires(c.conductors) + '</td><td>' + (c.shields.length ? wires(c.shields) : '<span class="hint">' + (c.type && c.type.shielded ? 'none here' : '—') + '</span>') +
                    '</td><td>' + c.problems.map(function (p) {
                        return (p.severity === 'info' ? '' : markerHtml([p]) + ' ') + '<span' + (p.severity === 'info' ? ' class="hint"' : '') + '>' + esc(p.message) + '</span>';
                    }).join('<br>') + '</td><td class="actions">' + (c.anchor.block ? '<button class="btn btn-small btn-secondary" data-cable-diagram="' +
                        esc(c.anchor.block) + '">Diagram</button>' : '') + '</td></tr>';
            }).join('') + '</tbody></table></div>';
    } else {
        html += '<p class="muted">No cables found: no conductor part number or description says a wire is part of a multi-conductor cable.</p>';
    }
    var types = state.model.cableTypes || [];
    html += '<h3>Cable part numbers</h3><p class="hint">M27500 part numbers need no entry: M27500-22TG2T14 is 22 AWG, 2 conductors, shield T ' +
        '(U = no shield). List other cable part numbers here (e.g. an Ethernet cable as unshielded pairs). A description such as "(3 Wire Shielded)" ' +
        'also works, and every row with the same part number counts as that cable.</p>' +
        '<table class="event-table data-table cable-types"><thead><tr><th>Part number</th><th>Conductors</th><th>Shielded</th><th></th></tr></thead><tbody>' +
        types.map(function (t, i) {
            return '<tr><td><input type="text" class="text-input" data-ctype="' + i + '" data-field="pn" value="' + esc(t.pn) + '" aria-label="Part number"></td>' +
                '<td><input type="number" class="text-input" min="2" max="12" data-ctype="' + i + '" data-field="conductors" value="' + esc(t.conductors) +
                '" aria-label="Conductors" style="width:70px"></td><td><input type="checkbox" data-ctype="' + i + '" data-field="shielded"' +
                (t.shielded ? ' checked' : '') + ' aria-label="Shielded"></td><td class="actions"><button class="btn btn-small btn-danger" data-ctype-remove="' + i +
                '" aria-label="Remove ' + esc(t.pn) + '">&times;</button></td></tr>';
        }).join('') + '</tbody></table><button class="btn btn-small btn-secondary" id="ctype-add">Add a cable part number</button>';
    el.innerHTML = html;
}

function cablesChanged() {
    setDirty(true);
    runChecks();
    renderAll();
}

$('cables').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'cables-name') {
        harnessNameCables(state.model, state.cables.cables);
        cablesChanged();
    } else if (b.id === 'ctype-add') {
        var untyped = state.cables.untyped[0];
        (state.model.cableTypes = state.model.cableTypes || []).push({ pn: untyped ? untyped.pn : '', conductors: 2, shielded: false });
        cablesChanged();
    } else if (b.hasAttribute('data-ctype-remove')) {
        state.model.cableTypes.splice(+b.getAttribute('data-ctype-remove'), 1);
        cablesChanged();
    } else if (b.hasAttribute('data-cable-goto')) {
        gotoEndpoint(b.getAttribute('data-cable-goto'));
    } else if (b.hasAttribute('data-cable-diagram')) {
        state.diagram = b.getAttribute('data-cable-diagram');
        selectTab('diagram');
    }
});
$('cables').addEventListener('change', function (e) {
    var t = e.target;
    if (t.classList.contains('cable-name')) {
        var cable = state.cables.cables[+t.getAttribute('data-cable')];
        if (cable) harnessRenameCable(state.model, cable.name, t.value);
        cablesChanged();
    } else if (t.hasAttribute('data-ctype')) {
        var type = state.model.cableTypes[+t.getAttribute('data-ctype')], f = t.getAttribute('data-field');
        if (!type) return;
        type[f] = f === 'shielded' ? t.checked : f === 'conductors' ? Math.max(2, parseInt(t.value, 10) || 2) : t.value.trim();
        cablesChanged();
    }
});

function applyFix(issue) {
    var rec = rowRecord(issue.ref);
    if (!rec) return;
    if (issue.ref.kind === 'pin') rec.remote = issue.fix; else rec.end = issue.fix;
    showError('');
    setDirty(true);
    runChecks();
    renderAll();
}

function rowRecord(ref) {
    if (!ref) return null;
    var block = ref.kind === 'pin' ? findConnector(ref.block) : findSplice(ref.block);
    return block ? (ref.kind === 'pin' ? block.pins : block.wires)[ref.index] : null;
}

function gotoIssue(issue) {
    if (issue.tab) { selectTab(issue.tab); return; }
    if (issue.ref) { gotoRow(issue.ref.kind === 'pin' ? 'connectors' : 'splices', issue.ref.block, issue.ref.index); return; }
    gotoEndpoint(issue.where);
}

// =========================================================================
// Navigation
// =========================================================================

function findConnector(id) {
    return state.model.connectors.filter(function (c) { return c.id === id; })[0] || null;
}

function findSplice(id) {
    return state.model.splices.filter(function (s) { return s.id === id; })[0] || null;
}

function gotoRow(tab, blockId, index) {
    if (tab === 'connectors') state.selConnector = blockId; else state.selSplice = blockId;
    selectTab(tab);
    if (tab === 'connectors') { renderConnectorList(); renderConnectorEditor(); } else { renderSpliceList(); renderSpliceEditor(); }
    if (index === null || index === undefined) return;
    var row = document.querySelector('#' + (tab === 'connectors' ? 'connector' : 'splice') + '-editor tr[data-row="' + index + '"]');
    if (row) {
        row.scrollIntoView({ block: 'center' });
        row.classList.add('flash');
        setTimeout(function () { row.classList.remove('flash'); }, 1600);
    }
}

/** Jump to whatever a remote reference points at. */
/** Jump to whatever a reference points at. Returns false when it points at nothing in this harness. */
function gotoEndpoint(text) {
    var r = harnessResolve(harnessIndex(state.model), text);
    if (r.kind === 'pin' && r.pin) gotoRow('connectors', r.connector.id, r.connector.pins.indexOf(r.pin));
    else if (r.kind === 'splice') gotoRow('splices', r.splice.id, null);
    else if (findConnector(text)) gotoRow('connectors', text, null);
    else if (findSplice(text)) gotoRow('splices', text, null);
    else return false;
    return true;
}

/** Show (or toggle) the problem details under an editor row. */
function showRowIssues(kind, blockId, index, toggle) {
    var key = issueKey(kind, blockId, index);
    if (toggle && state.openIssues[key]) delete state.openIssues[key]; else state.openIssues[key] = true;
    refreshRowMarkers();
    document.querySelectorAll('[data-marker]').forEach(function (cell) {
        if (cell.getAttribute('data-marker') !== key) return;
        var marker = cell.querySelector('.marker');
        if (marker) marker.focus();
        cell.parentNode.scrollIntoView({ block: 'nearest' });
    });
}

// =========================================================================
// Connector and splice lists
// =========================================================================

function badgeHtml(id) {
    var b = state.issuesByBlock[id];
    if (!b) return '';
    return b.error ? '<span class="badge badge-error">' + b.error + '</span>' : b.warning ? '<span class="badge badge-warning">' + b.warning + '</span>' : '';
}

/** One heading per sheet, however the blocks are ordered (`kind` = 'connectors' | 'splices' of harnessSheetGroups). */
/** Alphabetical by name, numbers in order (X106 before X160, CAN2 before CAN10), ignoring case. */
function byName(a, b) {
    return a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' });
}

function renderBlockList(listId, kind, selected, filter, countOf, attr) {
    var f = filter.trim().toLowerCase(), html = '';
    harnessSheetGroups(state.model).forEach(function (sheet) {
        var items = sheet[kind].filter(function (b) {
            return !f || (b.id + ' ' + (b.title || '') + ' ' + (b.connector || b.type || '') + ' ' + (b.notes || '')).toLowerCase().indexOf(f) >= 0;
        }).sort(byName);
        if (!items.length) return;
        html += '<li class="sheet-name">' + esc(sheet.name) + '</li>';
        items.forEach(function (b) {
            html += '<li><button class="block-btn' + (b.id === selected ? ' selected' : '') + '" ' + attr + '="' + esc(b.id) + '">' +
                '<span class="block-id">' + esc(b.id) + '</span><span class="block-meta">' + countOf(b) + '</span>' + badgeHtml(b.id) + '</button></li>';
        });
    });
    $(listId).innerHTML = html || '<li class="muted">None</li>';
}

function renderConnectorList() {
    renderBlockList('connector-list', 'connectors', state.selConnector, $('connector-filter').value,
        function (c) { return c.pins.length; }, 'data-connector');
}

function renderSpliceList() {
    renderBlockList('splice-list', 'splices', state.selSplice, $('splice-filter').value,
        function (s) { return s.wires.length; }, 'data-splice');
}

// =========================================================================
// Block editors
// =========================================================================

var CONNECTOR_FIELDS = [['id', 'Name (used in connections)'], ['title', 'Title'], ['sheet', 'Sheet'], ['connector', 'Connector'],
    ['boot', 'Boot'], ['mateConn', 'Mate connector'], ['matePin', 'Mate pin'], ['notes', 'Notes'],
    ['seal', 'Wire seal (each wired cavity)'], ['plug', 'Cavity plug (each empty cavity)'], ['lock', 'Secondary lock (wedgelock)']];
var SPLICE_FIELDS = [['id', 'Name (used in connections)'], ['sheet', 'Sheet'], ['type', 'Splice type'], ['boot', 'Boot'], ['notes', 'Notes']];

function fieldsHtml(block, fields) {
    var listId = block.pins ? 'connector-sheets' : 'splice-sheets';   // existing sheet names to pick from
    return '<div class="field-grid">' + fields.map(function (f) {
        return '<label><span>' + esc(f[1]) + '</span><input type="text" class="text-input" data-block-field="' + f[0] + '" value="' +
            esc(block[f[0]]) + '"' + (f[0] === 'sheet' ? ' list="' + listId + '"' : '') + '></label>';
    }).join('') + '</div><datalist id="' + listId + '">' + harnessSheetGroups(state.model).map(function (s) {
        return '<option value="' + esc(s.name) + '">';
    }).join('') + '</datalist>';
}

function rowsHtml(kind, block, records, fields, columns) {
    // The cable names in the harness, offered when typing in the Cable column.
    var names = fields.indexOf('cable') >= 0 && state.cables ? state.cables.cables.map(function (c) { return c.name; }) : [];
    var html = (names.length ? '<datalist id="cable-names">' + names.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>' : '') +
        '<div class="table-scroll"><table class="event-table data-table edit-table"><thead><tr><th class="mark-col"></th>' +
        fields.map(function (f, i) { return '<th>' + esc(columns[i] || f) + '</th>'; }).join('') +
        '<th><span class="sr-only">Actions</span></th></tr></thead><tbody>';
    var remoteField = kind === 'pin' ? 'remote' : 'end', canUses = kind === 'pin' && state.system ? canPinUses(canNetworks(), currentKey()) : {};
    records.forEach(function (rec, i) {
        var open = !!state.openIssues[issueKey(kind, block.id, i)];
        html += '<tr data-row="' + i + '"><td class="mark-col" data-marker="' + kind + '|' + esc(block.id) + '|' + i + '">' +
            markerHtml(rowIssues(kind, block.id, i), i, open) + '</td>';
        fields.forEach(function (f) {
            var detected = f === 'cable' && !harnessText(rec.cable) && state.cables ? state.cables.byRecord.get(rec) : null;
            var input = '<input type="text" class="cell-input cell-' + f + '" data-row="' + i + '" data-field="' + f + '" value="' +
                esc(rec[f]) + '" aria-label="' + esc(f + ' row ' + (i + 1)) + '"' + (f === 'cable' ? ' list="cable-names"' : '') +
                (detected ? ' placeholder="' + esc(detected.name) + '" title="Detected cable: ' + esc(detected.name) + ' — type a name to fix it, or - to leave it out"' : '') + '>';
            if (f === remoteField) {
                input = '<div class="remote-cell">' + input + '<button class="link-btn" data-goto="' + i + '" title="Go to the other end" ' +
                    'aria-label="Go to the other end of row ' + (i + 1) + '">&rarr;</button></div>';
            }
            var uses = f === 'function' ? canUses[block.id + '|' + String(rec.cavity).trim().toLowerCase()] : null;
            if (uses) {
                input = '<div class="remote-cell">' + input + uses.map(function (u) {
                    return '<button class="can-pin-tag" data-can-goto="' + esc(u.item.id) + '" title="' + esc(u.net.name + ' · ' + u.item.name + ' · ' +
                        CAN_PIN_LABELS[u.role] + ' — show in the CAN tab') + '">' + esc(CAN_PIN_LABELS[u.role]) + '</button>';
                }).join('') + '</div>';
            }
            html += '<td>' + input + '</td>';
        });
        html += '<td class="actions"><button class="btn btn-small btn-secondary" data-trace-row="' + i + '" title="Trace this circuit" ' +
            'aria-label="Trace the circuit of row ' + (i + 1) + '">&#x2933;</button> ' +
            '<button class="btn btn-small btn-danger" data-remove-row="' + i + '" aria-label="Remove row ' + (i + 1) +
            '">&times;</button></td></tr>';
        if (open) html += issueDetailHtml(kind, block.id, i, fields.length + 2);
    });
    return html + '</tbody></table></div>';
}

function renderConnectorEditor() {
    var c = findConnector(state.selConnector), el = $('connector-editor');
    if (!c) {
        el.innerHTML = '<p class="muted">' + (state.model.connectors.length ? 'Select a connector.' : 'No connectors yet — add one.') + '</p>';
        return;
    }
    el.innerHTML = editorHeadHtml(c, 'connector') +
        fieldsHtml(c, CONNECTOR_FIELDS) + housingHintHtml(c) +
        '<label class="check-label chassis-toggle" title="A free-text column for what each wire connects to outside this harness">' +
        '<input type="checkbox" id="chassis-toggle"' + (c.chassisFunction ? ' checked' : '') + '> Chassis Function column</label>' +
        imagesHtml(c) + rowsHtml('pin', c, c.pins, connectorFields(c, true), harnessPinColumns(c, connectorFields(c, true))) +
        '<button class="btn btn-secondary btn-small" id="add-row">Add cavity</button>';
    loadThumbnails(el);
}

function editorHeadHtml(block, what) {
    return '<div class="editor-head"><h2>' + esc(block.id) + '</h2>' +
        '<button class="btn btn-small btn-secondary" id="show-diagram">Wiring diagram</button>' +
        (what === 'connector' ? '<button class="btn btn-small btn-secondary" id="print-pinout" title="A printable pinout sheet of this connector (save it as PDF)">Pinout sheet</button>' : '') +
        '<button class="btn btn-small btn-danger" id="remove-block">Delete ' + what + '</button></div>';
}

/** Pictures of a connector/splice: thumbnails (click for full size), captions, add and remove. */
function imagesHtml(block) {
    var images = block.images || [];
    return '<section class="images-section" aria-label="Images"><div class="images-head"><h3>Images</h3>' +
        '<label class="btn btn-secondary btn-small">Add image<input type="file" class="add-image" accept="image/png,image/jpeg,image/gif" hidden multiple></label>' +
        '</div><div class="image-strip">' + (images.length ? images.map(function (im, i) {
            return '<div class="image-card"><button class="thumb" data-view-image="' + i + '" aria-label="View image ' + (i + 1) +
                ' full size"><img data-image-id="' + esc(im.id) + '" alt="' + esc(im.caption || block.id + ' image ' + (i + 1)) + '"></button>' +
                '<input type="text" data-image-caption="' + i + '" value="' + esc(im.caption) + '" placeholder="Caption" aria-label="Caption for image ' + (i + 1) + '">' +
                '<button class="btn btn-small btn-danger remove-image" data-remove-image="' + i + '" aria-label="Remove image ' + (i + 1) + '">&times;</button></div>';
        }).join('') : '<p class="muted">No images. Add a connector face or pinout drawing.</p>') + '</div></section>';
}

function loadThumbnails(root) {
    root.querySelectorAll('img[data-image-id]').forEach(function (img) {
        hsImageUrl(img.getAttribute('data-image-id')).then(function (url) { img.src = url; },
            function () { img.alt = 'Image not found'; });
    });
}

function viewImage(im, fallbackCaption) {
    hsImageUrl(im.id).then(function (url) {
        $('image-viewer-img').src = url;
        $('image-viewer-img').alt = im.caption || fallbackCaption;
        $('image-viewer-caption').textContent = im.caption || fallbackCaption;
        $('image-viewer').showModal();
    }).catch(function (err) { showError('Could not show the image: ' + err.message); });
}

/** Store picked files as images of a block. */
function addImages(block, files) {
    var list = Array.prototype.slice.call(files || []);
    return list.reduce(function (p, file) {
        return p.then(function () {
            if (!/^image\/(png|jpeg|gif)$/.test(file.type)) throw new Error(file.name + ' is not a PNG, JPEG or GIF image.');
            return Promise.all([hsPutImage(file, file.type), imageSize(file)]).then(function (r) {
                (block.images = block.images || []).push({ id: r[0], mime: file.type, w: r[1].w, h: r[1].h, caption: '' });
            });
        });
    }, Promise.resolve()).then(function () {
        setDirty(true);
        renderAll();
    }).catch(function (err) { showError('Could not add the image: ' + err.message); renderAll(); });
}

function imageSize(file) {
    return new Promise(function (resolve) {
        var img = new Image(), url = URL.createObjectURL(file);
        img.onload = function () { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url); };
        img.onerror = function () { resolve({ w: 300, h: 300 }); URL.revokeObjectURL(url); };
        img.src = url;
    });
}

function renderSpliceEditor() {
    var s = findSplice(state.selSplice), el = $('splice-editor');
    if (!s) {
        el.innerHTML = '<p class="muted">' + (state.model.splices.length ? 'Select a splice.' : 'No splices yet — add one.') + '</p>';
        return;
    }
    el.innerHTML = editorHeadHtml(s, 'splice') +
        fieldsHtml(s, SPLICE_FIELDS) + imagesHtml(s) + rowsHtml('wire', s, s.wires, harnessSpliceFields(s, true), harnessSpliceColumns(s, harnessSpliceFields(s, true))) +
        '<button class="btn btn-secondary btn-small" id="add-row">Add wire</button>';
    loadThumbnails(el);
}

/** References to a connector ("ID.cavity") or splice ("ID") across the harness. */
function forEachReference(fn) {
    state.model.connectors.forEach(function (c) { c.pins.forEach(function (p) { fn(p, 'remote'); }); });
    state.model.splices.forEach(function (s) { s.wires.forEach(function (w) { fn(w, 'end'); }); });
}

function renameBlock(block, isConnector, newId, input) {
    var oldId = block.id;
    newId = newId.trim();
    if (newId === oldId) return;
    var clash = state.model.connectors.concat(state.model.splices).some(function (b) {
        return b !== block && b.id.toLowerCase() === newId.toLowerCase();
    });
    if (!newId || clash) {
        showError(newId ? '"' + newId + '" is already used by another connector or splice.' : 'The name cannot be empty.');
        input.value = oldId;
        return;
    }
    var refs = [];
    forEachReference(function (rec, f) {
        var v = String(rec[f] || '').trim();
        if (isConnector ? v.indexOf(oldId + '.') === 0 : v === oldId) refs.push([rec, f, v]);
    });
    if (refs.length && window.confirm('Update ' + refs.length + ' connection' + (refs.length === 1 ? '' : 's') + ' that refer to ' +
            oldId + ' so they use ' + newId + '?')) {
        refs.forEach(function (r) { r[0][r[1]] = isConnector ? newId + r[2].slice(oldId.length) : newId; });
    }
    block.id = newId;
    if (isConnector) { harnessRenameLengths(state.model, oldId, newId); harnessRenameWireData(state.model, oldId, newId); }
    hlRenameBlock(state.model, oldId, newId);
    if (isConnector && state.system && canRenameConnector(canNetworks(), currentKey(), oldId, newId)) canSave();
    if (isConnector) state.selConnector = newId; else state.selSplice = newId;
    showError('');
    setDirty(true);
    runChecks();
    renderAll();
}

function wireEditor(containerId, isConnector) {
    var el = $(containerId);
    function current() { return isConnector ? findConnector(state.selConnector) : findSplice(state.selSplice); }
    el.addEventListener('input', function (e) {
        var t = e.target, block = current();
        if (!block) return;
        if (t.hasAttribute('data-field')) {
            var recs = isConnector ? block.pins : block.wires;
            recs[parseInt(t.getAttribute('data-row'), 10)][t.getAttribute('data-field')] = t.value;
            setDirty(true);
            scheduleChecks();
        } else if (t.hasAttribute('data-image-caption')) {
            block.images[parseInt(t.getAttribute('data-image-caption'), 10)].caption = t.value;
            setDirty(true);
        } else if (t.hasAttribute('data-block-field') && t.getAttribute('data-block-field') !== 'id') {
            block[t.getAttribute('data-block-field')] = t.value;
            setDirty(true);
            if (isConnector && /^(connector|mateConn|seal|plug|lock)$/.test(t.getAttribute('data-block-field'))) {
                if ($('housing-hint')) { $('housing-hint').outerHTML = housingHintHtml(block); loadThumbnails($('housing-hint')); }
                scheduleChecks();
            }
            if (t.getAttribute('data-block-field') === 'sheet' || t.getAttribute('data-block-field') === 'title') {
                isConnector ? renderConnectorList() : renderSpliceList();
            }
        }
    });
    el.addEventListener('change', function (e) {
        var t = e.target, block = current();
        if (block && t.getAttribute('data-block-field') === 'id') renameBlock(block, isConnector, t.value, t);
        if (block && t.id === 'chassis-toggle') {
            block.chassisFunction = t.checked;
            setDirty(true);
            renderConnectorEditor();
        }
        if (block && t.getAttribute('data-block-field') === 'sheet') {
            // Spell the sheet like the existing sheet it matches (case, spaces), so it joins that sheet.
            var others = Object.assign({}, state.model, { connectors: state.model.connectors.filter(function (b) { return b !== block; }),
                splices: state.model.splices.filter(function (b) { return b !== block; }) });
            var name = harnessText(t.value).replace(/\s+/g, ' ');
            var same = harnessSheetGroups(others).filter(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })[0];
            block.sheet = t.value = same ? same.name : name;
            isConnector ? renderConnectorList() : renderSpliceList();
        }
        if (block && t.classList.contains('add-image')) addImages(block, t.files);
    });
    el.addEventListener('click', function (e) {
        var block = current(), t = e.target.closest('button');
        if (!block || !t) return;
        if (t.hasAttribute('data-can-goto')) { canShowItem(t.getAttribute('data-can-goto')); return; }
        if (t.hasAttribute('data-part-view')) { partViewImage(t.getAttribute('data-part-view')); return; }
        var recs = isConnector ? block.pins : block.wires;
        var kind = isConnector ? 'pin' : 'wire';
        if (t.hasAttribute('data-view-image')) {
            viewImage(block.images[parseInt(t.getAttribute('data-view-image'), 10)], block.id);
            return;
        }
        if (t.hasAttribute('data-remove-image')) {
            var ii = parseInt(t.getAttribute('data-remove-image'), 10);
            if (!window.confirm('Remove image ' + (ii + 1) + ' from ' + block.id + '?')) return;
            block.images.splice(ii, 1);
            setDirty(true); renderAll();
            return;
        }
        if (t.id === 'show-diagram') { showDiagram(block.id); return; }
        if (t.id === 'housing-fill') { fillFromHousing([block]); return; }
        if (t.id === 'housing-library') { selectTab('parts'); partsEdit(block.connector, 'housing'); return; }
        if (t.id === 'print-pinout') { printPinouts([block]).catch(function (err) { showError('Could not build the pinout sheet: ' + err.message); }); return; }
        if (t.hasAttribute('data-trace-row')) {
            var tr = recs[parseInt(t.getAttribute('data-trace-row'), 10)];
            showDiagram('trace:' + currentKey() + '|' + (isConnector ? block.id + '.' + tr.cavity : block.id));
            return;
        }
        if (t.hasAttribute('data-goto')) {
            var gi = parseInt(t.getAttribute('data-goto'), 10), rec = recs[gi], where = isConnector ? rec.remote : rec.end;
            if (gotoEndpoint(where)) return;
            // Nothing to jump to: explain why on the row itself.
            if (rowIssues(kind, block.id, gi).length) showRowIssues(kind, block.id, gi, false);
            else showError(String(where || '').trim() ? '"' + where + '" is not a connector pin or splice in this harness.'
                                                      : 'This row has no ' + (isConnector ? 'remote connection' : 'location') + '.');
        } else if (t.hasAttribute('data-show-issues')) {
            showRowIssues(kind, block.id, parseInt(t.getAttribute('data-show-issues'), 10), true);
        } else if (t.hasAttribute('data-row-fix')) {
            var fp = t.getAttribute('data-row-fix').split('|');
            applyFix(rowIssues(kind, block.id, parseInt(fp[0], 10))[parseInt(fp[1], 10)]);
        } else if (t.hasAttribute('data-goto-target')) {
            gotoEndpoint(t.getAttribute('data-goto-target'));
        } else if (t.hasAttribute('data-remove-row')) {
            var ri = parseInt(t.getAttribute('data-remove-row'), 10), r = recs[ri];
            var what = isConnector
                ? 'cavity ' + (r.cavity || '(no location)') + (r.function ? ' (' + r.function + ')' : '') + ' from ' + block.id
                : 'wire ' + (r.end || '(no location)') + (r.function ? ' (' + r.function + ')' : '') + ' from splice ' + block.id;
            if (!window.confirm('Remove ' + what + '?')) return;
            recs.splice(ri, 1);
            state.openIssues = {};
            setDirty(true); runChecks(); renderAll();
        } else if (t.id === 'add-row') {
            var blank = {};
            (isConnector ? HARNESS_PIN_FIELDS.concat('chassis', 'cable') : HARNESS_WIRE_FIELDS.concat('cable')).forEach(function (f) { blank[f] = ''; });
            if (isConnector) {
                var nums = recs.map(function (p) { return parseInt(p.cavity, 10); }).filter(function (n) { return !isNaN(n); });
                if (nums.length === recs.length && nums.length) blank.cavity = String(Math.max.apply(null, nums) + 1);
            }
            recs.push(blank);
            setDirty(true); runChecks(); renderAll();
            var inputs = el.querySelectorAll('tr[data-row="' + (recs.length - 1) + '"] input');
            if (inputs.length) inputs[isConnector && blank.cavity ? 1 : 0].focus();
        } else if (t.id === 'remove-block') {
            if (!window.confirm('Delete ' + block.id + ' and its ' + recs.length + ' row' + (recs.length === 1 ? '' : 's') + '?')) return;
            var list = isConnector ? state.model.connectors : state.model.splices, i = list.indexOf(block);
            list.splice(i, 1);
            var next = list[Math.min(i, list.length - 1)];
            if (isConnector) state.selConnector = next ? next.id : null; else state.selSplice = next ? next.id : null;
            setDirty(true); runChecks(); renderAll();
        }
    });
}

function addBlock(isConnector) {
    var id = window.prompt(isConnector ? 'Connector name, as used in connections (e.g. ECPT, X160, M142.A):'
                                       : 'Splice name, as used in connections (e.g. M142.SPL.5VA):', '');
    if (id === null) return;
    id = id.trim();
    if (!id) return;
    if (state.model.connectors.concat(state.model.splices).some(function (b) { return b.id.toLowerCase() === id.toLowerCase(); })) {
        showError('"' + id + '" is already used by another connector or splice.');
        return;
    }
    var kind = isConnector ? 'connectors' : 'splices';
    var sheetDef = state.model.sheets.filter(function (s) { return s.kind === kind; })[0];
    var near = isConnector ? findConnector(state.selConnector) : findSplice(state.selSplice);
    var sheet = near ? near.sheet : sheetDef ? sheetDef.name : isConnector ? 'Connectors' : 'Splices';
    if (!state.model.sheets.some(function (s) { return s.name === sheet; })) state.model.sheets.push({ name: sheet, kind: kind });
    if (isConnector) {
        state.model.connectors.push({ id: id, title: id, sheet: sheet, connector: '', boot: '', mateConn: '', matePin: '', notes: '',
            columns: HARNESS_PIN_COLUMNS.slice(),
            pins: [] });
        state.selConnector = id;
    } else {
        state.model.splices.push({ id: id, sheet: sheet, type: '', boot: '', notes: '',
            columns: ['Location', 'Conductor Part Number', 'Conductor Description', 'Function'], wires: [] });
        state.selSplice = id;
    }
    showError('');
    setDirty(true); runChecks(); renderAll();
}

// =========================================================================
// Diagram
// =========================================================================

function showDiagram(id) {
    state.diagram = id || '';
    selectTab('diagram');
}

function renderDiagram() {
    var sel = $('diagram-select'), opts = '<option value="">Overview — all connectors and splices</option>';
    function group(label, blocks) {
        if (!blocks.length) return '';
        return '<optgroup label="' + esc(label) + '">' + blocks.slice().sort(byName).map(function (b) {
            return '<option value="' + esc(b.id) + '">' + esc(b.id) + '</option>';
        }).join('') + '</optgroup>';
    }
    var extra = '';
    if (state.system) extra += '<option value="system">System overview — ' + esc(state.system.name) + '</option>';
    if (/^trace:/.test(state.diagram)) {
        var tp = state.diagram.slice(6).split('|');
        extra += '<option value="' + esc(state.diagram) + '">Circuit from ' + esc((memberName(tp[0]) ? memberName(tp[0]) + ' · ' : '') +
            tp.slice(1).join('|')) + '</option>';
    }
    var nets = canNetworks();
    if (nets.length) {
        extra += '<optgroup label="CAN networks">' + nets.map(function (n) {
            return '<option value="can:' + esc(n.id) + '">' + esc(n.name || 'CAN network') + '</option>';
        }).join('') + '</optgroup>';
    }
    sel.innerHTML = opts + extra + group('Connectors', state.model.connectors) + group('Splices', state.model.splices);
    if (state.diagram === 'system' && !state.system) state.diagram = '';
    if (/^can:/.test(state.diagram) && !canFindNet(state.diagram.slice(4))) state.diagram = '';
    if (state.diagram && state.diagram !== 'system' && !/^(trace|can):/.test(state.diagram) &&
        !findConnector(state.diagram) && !findSplice(state.diagram)) state.diagram = '';
    sel.value = state.diagram;
    if (state.diagram === 'system' || /^trace:/.test(state.diagram)) { renderSystemDiagram(); return; }
    if (/^can:/.test(state.diagram)) {
        renderDiagram.seq = (renderDiagram.seq || 0) + 1;
        $('diagram-hint').textContent = 'Each connection is a twisted pair (CAN-H / CAN-L), with +12 V and ground beside it where it carries power. Click a device, feed or hub to edit it.';
        $('diagram').innerHTML = canNetworkDiagram(canFindNet(state.diagram.slice(4)), canNetworks()).svg;
        return;
    }
    var focus = state.diagram ? findConnector(state.diagram) || findSplice(state.diagram) : null;
    $('diagram-hint').textContent = focus
        ? 'Click a pin to edit it, or a connector or splice header to show its diagram.'
        : 'Hover a box to highlight its wires; click it to show its wiring diagram.';
    var images = focus ? (focus.images || []) : [], seq = (renderDiagram.seq = (renderDiagram.seq || 0) + 1);
    Promise.all(images.map(function (im) {
        return hsImageUrl(im.id).then(function (url) { return [im.id, url]; }, function () { return null; });
    })).then(function (pairs) {
        if (seq !== renderDiagram.seq) return;   // a newer diagram was requested while images loaded
        var urls = {};
        pairs.forEach(function (p) { if (p) urls[p[0]] = p[1]; });
        var hardware = state.tunePkg && state.tunePkg.meta ? state.tunePkg.meta['Summary.Hardware'] : '';
        var d = focus ? harnessBlockDiagram(state.model, focus.id, { imageUrls: urls, cables: state.cables ? state.cables.byEndpoint : null })
                      : harnessOverviewDiagram(state.model, { hardware: hardware || undefined });
        $('diagram').innerHTML = d.svg;
    });
}

/** System overview or circuit trace in the Diagram tab. */
function renderSystemDiagram() {
    var members = systemMembers(), d;
    renderDiagram.seq = (renderDiagram.seq || 0) + 1;
    if (state.diagram === 'system') {
        $('diagram-hint').textContent = 'Each box is a harness with its mated connectors. Click a harness to open it.';
        d = harnessSystemDiagram(members, systemMates().mates);
    } else {
        var trace = harnessTrace(harnessSystemGraph(members, systemMates().mates), state.diagram.slice(6));
        if (!trace) { $('diagram').innerHTML = '<p style="padding:12px;color:#444">That endpoint no longer exists.</p>'; return; }
        var harnesses = {};
        trace.nodes.forEach(function (n) { harnesses[n.harness] = true; });
        var hn = Object.keys(harnesses).length;
        $('diagram-hint').textContent = trace.nodes.length + ' endpoints in ' + hn + ' harness' + (hn === 1 ? '' : 'es') +
            '. Click an endpoint to edit it.';
        d = harnessTraceDiagram(trace);
    }
    $('diagram').innerHTML = d.svg;
}

/** Download the diagram as a standalone SVG, with pictures embedded. */
function downloadDiagram() {
    var svg = $('diagram').querySelector('svg');
    if (!svg) return;
    var copy = svg.cloneNode(true);
    copy.classList.remove('dimmed');
    copy.querySelectorAll('.hl').forEach(function (e) { e.classList.remove('hl'); });
    var images = Array.prototype.slice.call(copy.querySelectorAll('image'));
    Promise.all(images.map(function (img) {
        var href = img.getAttribute('href');
        return fetch(href).then(function (r) { return r.blob(); }).then(function (blob) {
            return new Promise(function (resolve) {
                var fr = new FileReader();
                fr.onload = function () { img.setAttribute('href', fr.result); img.setAttribute('xlink:href', fr.result); resolve(); };
                fr.onerror = function () { resolve(); };
                fr.readAsDataURL(blob);
            });
        }, function () { /* leave the link */ });
    })).then(function () {
        var blob = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (($('name-input').value.trim() || 'harness') + ' - ' + (state.diagram || 'overview')).replace(/[\\/:*?"<>|]+/g, '_') + '.svg';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
}

/** Overview: highlight the hovered box and its bundles. */
function highlightNode(id) {
    var svg = $('diagram').querySelector('svg');
    if (!svg || state.diagram) return;
    svg.classList.toggle('dimmed', !!id);
    svg.querySelectorAll('.hl').forEach(function (e) { e.classList.remove('hl'); });
    if (!id) return;
    svg.querySelectorAll('.node').forEach(function (n) { if (n.getAttribute('data-node') === id) n.classList.add('hl'); });
    svg.querySelectorAll('.edge').forEach(function (e) {
        var a = e.getAttribute('data-a'), b = e.getAttribute('data-b');
        if (a !== id && b !== id) return;
        e.classList.add('hl');
        var other = a === id ? b : a;
        svg.querySelectorAll('.node').forEach(function (n) { if (n.getAttribute('data-node') === other) n.classList.add('hl'); });
    });
}

// =========================================================================
// Systems
// =========================================================================

/** Key of the open harness inside system graphs. */
function currentKey() { return state.id || 'unsaved'; }

function memberName(id) {
    if (id === currentKey()) return $('name-input').value.trim() || state.name;
    var m = state.sysMembers.filter(function (x) { return x.id === id; })[0];
    return m ? m.name : '';
}

/** Harnesses of the system, with the open one's live (possibly unsaved) model; just this harness otherwise. */
function systemMembers() {
    var me = { id: currentKey(), name: $('name-input').value.trim() || state.name, model: state.model };
    if (!state.system) return [me];
    return state.system.harnesses.map(function (id) {
        if (id === state.id) return me;
        return state.sysMembers.filter(function (m) { return m.id === id; })[0] || null;
    }).filter(Boolean);
}

function systemMates() {
    return harnessMates(systemMembers(), state.system || {});
}

/** Find this harness's system and load the other members' latest revisions. */
function loadSystemContext() {
    return hsListSystems().then(function (list) {
        state.systems = list;
        state.system = state.id ? list.filter(function (s) { return s.harnesses.indexOf(state.id) >= 0; })[0] || null : null;
        var others = state.system ? state.system.harnesses.filter(function (id) { return id !== state.id; }) : [];
        return Promise.all(others.map(function (id) {
            return hsLoad(id).then(function (h) { return { id: h.id, name: h.name, model: harnessUpgrade(h.data), revision: h.revision }; },
                function () { return null; });
        }));
    }).then(function (members) {
        state.sysMembers = members.filter(Boolean);
        renderSystemSelect();
        if (state.tab === 'connectors' && state.model) renderConnectorEditor();
        if (state.tab === 'system') renderSystem();
        if (state.tab === 'diagram') renderDiagram();
        if (state.tab === 'tune') renderTune();
    }).catch(function (err) { showError('Could not load harness systems: ' + err.message); });
}

function renderSystemSelect() {
    var sel = $('system-select');
    sel.innerHTML = '<option value="">None</option>' + state.systems.map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
    }).join('') + '<option value="__new">New system…</option>';
    sel.value = state.system ? state.system.id : '';
    $('tune-scope').hidden = !state.system;
    var joins = state.system ? systemMates().mates.length : 0;
    $('count-system').textContent = state.system ? state.system.harnesses.length + ' harnesses' + (joins ? ', ' + joins + ' joins' : '') : '';
    $('count-can').textContent = canCountText();
    if (state.tab === 'can') renderCan();
}

function saveSystem(system) {
    return hsSaveSystem(system.id || null, system).then(function (saved) {
        return loadSystemContext().then(function () { return saved; });
    }).catch(function (err) { showError('Could not save the system: ' + err.message); });
}

/** Move the open harness into another system (or none). */
function changeSystem(value) {
    if (!state.id) {
        showError('Save the harness before adding it to a system.');
        renderSystemSelect();
        return;
    }
    var current = state.system, chain = Promise.resolve();
    if (value === '__new') {
        var name = window.prompt('Name for the new system (e.g. the car):', state.name + ' system');
        if (name === null || !name.trim()) { renderSystemSelect(); return; }
        chain = hsSaveSystem(null, { name: name.trim(), harnesses: [] }).then(function (s) { value = s.id; state.systems.push(s); });
    }
    chain.then(function () {
        if (current && current.id === value) return null;
        var steps = [];
        if (current) {
            current.harnesses = current.harnesses.filter(function (h) { return h !== state.id; });
            steps.push(hsSaveSystem(current.id, current));
        }
        var target = state.systems.filter(function (s) { return s.id === value; })[0];
        if (target && target.harnesses.indexOf(state.id) < 0) {
            target.harnesses.push(state.id);
            steps.push(hsSaveSystem(target.id, target));
        }
        return Promise.all(steps);
    }).then(loadSystemContext).catch(function (err) { showError('Could not change the system: ' + err.message); });
}

function endHtml(end) {
    var mem = systemMembers().filter(function (m) { return m.id === end.harness; })[0];
    var conn = mem ? mem.model.connectors.filter(function (k) { return k.id === end.connector; })[0] : null;
    return '<td>' + esc(memberName(end.harness)) + '</td><td class="param-name">' + esc(end.connector) + '</td><td class="hint">' +
        esc(conn ? conn.connector || '' : '') + '</td>';
}

function renderSystem() {
    var el = $('system');
    if (!state.system) {
        el.innerHTML = '<p class="muted">This harness is not part of a system. Choose one in the <strong>System</strong> list above ' +
            '(or <strong>New system…</strong>) to join it to the harnesses it plugs into.</p>' +
            (state.id ? '' : '<p class="muted">Save the harness first.</p>');
        return;
    }
    var members = systemMembers(), m = systemMates(), checks = harnessSystemChecks(members, m.mates);
    var html = '<section class="system-section"><h3>Harnesses in ' + esc(state.system.name) + '</h3>' +
        '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th>Harness</th><th>Connectors</th><th>Splices</th>' +
        '<th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        members.map(function (x) {
            var me = x.id === currentKey();
            return '<tr' + (me ? ' class="current-harness"' : '') + '><td>' + esc(x.name) + (me ? ' (open)' : '') + '</td><td>' +
                x.model.connectors.length + '</td><td>' + x.model.splices.length + '</td><td class="actions">' +
                (me ? '' : '<button class="btn btn-small btn-secondary" data-open-harness="' + esc(x.id) + '">Open</button> ') +
                '<button class="btn btn-small btn-danger" data-remove-member="' + esc(x.id) + '">Remove</button></td></tr>';
        }).join('') + '</tbody></table></div><div class="system-actions"><select id="add-member-select" aria-label="Harness to add"></select>' +
        '<button class="btn btn-small btn-secondary" id="add-member-btn">Add to system</button><span class="spacer"></span>' +
        '<button class="btn btn-small btn-secondary" id="rename-system-btn">Rename system</button>' +
        '<button class="btn btn-small btn-danger" id="delete-system-btn">Delete system</button></div></section>';

    html += '<section class="system-section"><h3>Mated connectors</h3>' + (m.mates.length
        ? '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th>Harness</th><th>Connector</th><th>Part</th><th></th>' +
          '<th>Harness</th><th>Connector</th><th>Part</th><th>Joined</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
          m.mates.map(function (l, i) {
              var tag = l.parts === 'conflict' ? '<span class="tag tag-bad">parts don\'t mate</span>' :
                  l.source === 'manual' ? '<span class="tag tag-manual">manual</span>' : '<span class="tag tag-auto">automatic</span>';
              return '<tr>' + endHtml(l.a) + '<td class="mate-sign">⇄</td>' + endHtml(l.b) + '<td>' + tag + '</td>' +
                  '<td class="actions"><button class="btn btn-small btn-danger" data-unlink="' + i + '">Unlink</button></td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="muted">No connectors are joined yet. Connectors join automatically when they have the same name and mating part numbers, or link them below.</p>');
    if (m.suggestions.length) {
        html += '<p class="hint">Same name, not joined:</p><ul class="plain-list">' + m.suggestions.map(function (l, i) {
            return '<li>' + esc(memberName(l.a.harness) + ' ' + l.a.connector + ' ⇄ ' + memberName(l.b.harness) + ' ' + l.b.connector) +
                ' — ' + (l.source === 'rejected' ? 'unlinked by you' : 'part numbers don\'t mate') +
                ' <button class="btn btn-small btn-secondary" data-relink="' + i + '">Link</button></li>';
        }).join('') + '</ul>';
    }
    var options = [];
    members.forEach(function (x) {
        x.model.connectors.forEach(function (c) {
            options.push('<option value="' + esc(JSON.stringify([x.id, c.id])) + '">' + esc(x.name + ' — ' + c.id) + '</option>');
        });
    });
    html += '<div class="system-actions"><span class="hint">Link manually:</span><select id="link-a" aria-label="First connector">' + options.join('') +
        '</select><span class="mate-sign">⇄</span><select id="link-b" aria-label="Second connector">' + options.join('') +
        '</select><button class="btn btn-small btn-secondary" id="link-btn">Link</button></div></section>';

    html += '<section class="system-section"><h3>Checks across joins</h3>' + (checks.length
        ? '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th></th><th>Where</th><th>Problem</th></tr></thead><tbody>' +
          checks.map(function (c) {
              return '<tr><td>' + markerHtml([c]) + '</td><td class="param-name"><button class="link-btn" data-goto-sys="' +
                  esc(c.harness + '|' + c.where) + '">' + esc(memberName(c.harness) + ' · ' + c.where) + '</button></td><td>' + esc(c.message) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : (m.mates.length ? '<p class="ok-banner">Every joined cavity matches on both sides.</p>' : '')) + '</section>';
    if (m.mates.length) {
        var tp = harnessSystemTestPlan(members, m.mates);
        html += '<section class="system-section"><h3>Test across joins</h3><p class="hint">Continuity of the circuits that run from one harness into another, ' +
            'measured with the system plugged together, between connectors that are not mated to anything. ' + tp.counts.continuity + ' check' +
            (tp.counts.continuity === 1 ? '' : 's') + '.</p>' + (tp.counts.continuity ? '<div class="system-actions">' +
            '<button class="btn btn-small btn-secondary" id="sys-test-print">Print system test sheet</button>' +
            '<button class="btn btn-small btn-secondary" id="sys-test-csv">Download (.csv)</button></div>' : '') + '</section>';
    }
    el.innerHTML = html;

    hsList().then(function (list) {
        var sel = $('add-member-select');
        if (!sel || !state.system) return;
        var avail = list.filter(function (h) { return state.system.harnesses.indexOf(h.id) < 0; });
        sel.innerHTML = avail.length ? avail.map(function (h) { return '<option value="' + esc(h.id) + '">' + esc(h.name) + '</option>'; }).join('')
            : '<option value="">No other saved harnesses</option>';
        $('add-member-btn').disabled = !avail.length;
    });
}

/** Go to an endpoint anywhere in the system ("harnessId|ENDPOINT"), opening that harness if needed. */
function gotoSystemEndpoint(key) {
    var i = key.indexOf('|'), hid = key.slice(0, i), ep = key.slice(i + 1);
    if (ep.charAt(0) === '?') return;
    function go() { if (findSplice(ep)) gotoRow('splices', ep, null); else gotoEndpoint(ep); }
    if (hid === currentKey()) { go(); return; }
    if (!confirmDiscard()) return;
    openHarness(hid).then(go);
}

$('system').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b || !state.system) return;
    var sys = state.system, m = systemMates();
    if (b.id === 'sys-test-print') {
        printSystemTestSheet().catch(function (err) { showError('Could not build the test sheet: ' + err.message); });
        return;
    }
    if (b.id === 'sys-test-csv') {
        var blob = new Blob([harnessTestCsv(systemTestPlan())], { type: 'text/csv' }), a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = sys.name.replace(/[\\/:*?"<>|]+/g, '_') + ' test sheet.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        return;
    }
    if (b.hasAttribute('data-open-harness')) {
        if (confirmDiscard()) openHarness(b.getAttribute('data-open-harness'));
    } else if (b.hasAttribute('data-remove-member')) {
        var rid = b.getAttribute('data-remove-member');
        if (!window.confirm('Remove ' + memberName(rid) + ' from ' + sys.name + '? The harness itself is kept.')) return;
        sys.harnesses = sys.harnesses.filter(function (h) { return h !== rid; });
        saveSystem(sys);
    } else if (b.id === 'add-member-btn') {
        var aid = $('add-member-select').value;
        if (aid) { sys.harnesses.push(aid); saveSystem(sys); }
    } else if (b.id === 'rename-system-btn') {
        var name = window.prompt('System name:', sys.name);
        if (name && name.trim()) { sys.name = name.trim(); saveSystem(sys); }
    } else if (b.id === 'delete-system-btn') {
        if (!window.confirm('Delete the system "' + sys.name + '"? Its harnesses are kept.')) return;
        hsDeleteSystem(sys.id).then(loadSystemContext);
    } else if (b.hasAttribute('data-unlink')) {
        var l = m.mates[parseInt(b.getAttribute('data-unlink'), 10)], key = hsysLinkKey(l);
        sys.manual = (sys.manual || []).filter(function (x) { return hsysLinkKey(x) !== key; });
        if (l.source === 'auto') (sys.rejected = sys.rejected || []).push({ a: l.a, b: l.b });
        saveSystem(sys);
    } else if (b.hasAttribute('data-relink')) {
        var sg = m.suggestions[parseInt(b.getAttribute('data-relink'), 10)], k2 = hsysLinkKey(sg);
        sys.rejected = (sys.rejected || []).filter(function (x) { return hsysLinkKey(x) !== k2; });
        if (sg.parts === 'conflict') (sys.manual = sys.manual || []).push({ a: sg.a, b: sg.b });
        saveSystem(sys);
    } else if (b.id === 'link-btn') {
        var a = JSON.parse($('link-a').value), c = JSON.parse($('link-b').value);
        if (a[0] === c[0]) { showError('Pick connectors in two different harnesses.'); return; }
        var link = { a: { harness: a[0], connector: a[1] }, b: { harness: c[0], connector: c[1] } };
        sys.rejected = (sys.rejected || []).filter(function (x) { return hsysLinkKey(x) !== hsysLinkKey(link); });
        (sys.manual = sys.manual || []).push(link);
        showError('');
        saveSystem(sys);
    } else if (b.hasAttribute('data-goto-sys')) {
        gotoSystemEndpoint(b.getAttribute('data-goto-sys'));
    }
});

$('system-select').addEventListener('change', function () { changeSystem(this.value); });
$('tune-scope').addEventListener('change', function () { state.tuneScope = this.value; renderTune(); });

// =========================================================================
// Tune comparison
// =========================================================================

var STATUS_LABELS = { ok: 'OK', check: 'Check', missing: 'No wire', 'not-in-tune': 'Not matched', 'no-connector': 'Not in harness' };
/** Problems view order: things to fix first, then pins that could not be matched. */
var STATUS_ORDER = { missing: 0, check: 1, 'not-in-tune': 2, 'no-connector': 3, ok: 4 };

function loadTunes() {
    return Promise.all([hsTunes(), hsResourceNames()]).then(function (r) {
        state.tunes = r[0].slice().sort(function (a, b) { return (b.modified || '').localeCompare(a.modified || ''); });
        state.resourceNames = r[1] || {};
        var sel = $('tune-select');
        sel.innerHTML = state.tunes.length ? state.tunes.map(function (t) {
            return '<option value="' + esc(t.id) + '">' + esc(t.tuneName || t.fileName) + '</option>';
        }).join('') : '<option value="">No tunes — import one in the M1 Config Viewer</option>';
        if (state.tuneId && state.tunes.some(function (t) { return t.id === state.tuneId; })) sel.value = state.tuneId;
        else state.tuneId = state.tunes.length ? state.tunes[0].id : '';
        sel.disabled = !state.tunes.length;
        return loadTune(state.tuneId);
    }).catch(function (err) { showError('Could not load tunes: ' + err.message); });
}

function loadTune(id) {
    state.tuneId = id;
    if (!id) { state.tunePkg = null; renderTune(); return Promise.resolve(); }
    if (state.tunePkg && state.tunePkg.id === id) { renderTune(); return Promise.resolve(); }
    $('tune-result').innerHTML = '<p class="muted">Loading tune…</p>';
    return hsTune(id).then(function (pkg) { state.tunePkg = pkg; renderTune(); })
        .catch(function (err) { showError('Could not load the tune: ' + err.message); });
}

function renderTune() { $('tune-result').innerHTML = tuneCompareHtml(state.show); }

/** The tune comparison of state.tunePkg; show = 'problems' or 'all'. */
function tuneCompareHtml(show) {
    var pkg = state.tunePkg;
    if (!pkg) {
        return '<p class="muted">Import a tune (.m1pkg) in the <a href="../m1-config/index.html">M1 Config Viewer</a> to compare it with this harness.</p>';
    }
    var hardware = (pkg.meta && pkg.meta['Summary.Hardware']) || '';
    if (!M1C_PINOUTS[hardware]) {
        return '<p class="muted">No pinout is known for ' + esc(hardware || 'this ECU') + ', so its pins cannot be compared.</p>';
    }
    var useSystem = !!state.system && state.tuneScope === 'system';
    var r = harnessTuneCompare(useSystem ? systemMembers() : state.model, pkg, hardware, state.resourceNames), s = r.summary;
    var html = '<div class="summary-grid tune-summary">' +
        [['ok', 'Match'], ['check', 'Check'], ['missing', 'No wire'], ['not-in-tune', 'Not matched'], ['no-connector', 'Not in harness']]
            .map(function (k) {
                return '<div class="summary-stat status-' + k[0] + '"><span class="stat-value">' + s[k[0]] + '</span><span class="stat-label">' +
                    k[1] + '</span></div>';
            }).join('') + '</div>';
    var rows = r.rows.filter(function (x) { return show === 'all' || x.status !== 'ok'; });
    if (show !== 'all') {
        rows.sort(function (a, b) { return STATUS_ORDER[a.status] - STATUS_ORDER[b.status]; });   // stable: pin order within a status
    }
    html += '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th>Pin</th>' + (useSystem ? '<th>Harness</th>' : '') +
        '<th>Tune uses it for</th>' +
        '<th>Resource</th><th>Harness function</th><th>Harness label</th><th>Status</th></tr></thead><tbody>';
    rows.forEach(function (x) {
        var hasConn = !!findConnector(x.connectorId);
        html += '<tr class="status-row-' + x.status + '"><td class="param-pin">' +
            (hasConn ? '<button class="link-btn" data-goto-pin="' + esc(x.connectorId + '.' + x.cavity) + '">' + esc(x.pin) + '</button>' : esc(x.pin)) +
            '</td>' + (useSystem ? '<td>' + esc(x.harnessName || '—') + '</td>' : '') + '<td class="param-name">' + esc(x.tune.join(', ') || '—') +
            x.labels.map(function (l) { return ' <span class="user-label" title="Your label in the M1 Config Viewer">' + esc(l) + '</span>'; }).join('') + '</td><td>' + esc(x.resource || '—') + '</td><td>' +
            esc(x.harness ? x.harness.function : '—') + '</td><td>' + esc(x.harness ? x.harness.note : '') + '</td>' +
            '<td class="status-cell status-' + x.status + '" title="' + esc(x.note || '') + '">' + esc(STATUS_LABELS[x.status]) +
            (x.note ? '<span class="status-note">' + esc(x.note) + '</span>' : '') + '</td></tr>';
    });
    html += '</tbody></table></div>';
    if (!rows.length) html = html.replace(/<div class="table-scroll">[\s\S]*$/, '<p class="ok-banner">Every pin the tune uses matches the harness.</p>');

    if (r.labelIssues.length) {
        html += '<h3 class="sub-head">Harness labels that don\'t match the ' + esc(hardware) + ' pinout</h3><ul class="plain-list">' +
            r.labelIssues.map(function (l) {
                return '<li><button class="link-btn" data-goto-pin="' + esc(l.where) + '">' + esc(l.where) + '</button> is labelled "' +
                    esc(l.label) + '"</li>';
            }).join('') + '</ul>';
    }
    if (r.unnamed.length) {
        html += '<h3 class="sub-head">Tune assignments without a known pin (' + r.unnamed.length + ')</h3>' +
            '<p class="panel-desc">These I/O resources are not named yet, so their pins can\'t be placed. Name them with the ' +
            '<strong>Name</strong> button in the <a href="../m1-config/index.html">M1 Config Viewer</a> (as M1 Tune shows them, e.g. ' +
            '"UDIG2") and they will be compared here. Many of the "Not matched" pins above are probably these.</p>' +
            '<div class="table-scroll"><table class="event-table data-table"><thead><tr><th>Resource IDs</th><th>Used for</th></tr></thead><tbody>' +
            r.unnamed.map(function (u) {
                return '<tr><td class="param-pin">' + esc(u.ids) + '</td><td class="param-name">' + esc(u.tune.join(', ')) + '</td></tr>';
            }).join('') + '</tbody></table></div>';
    }
    return html;
}

// =========================================================================
// Export PDF: a printable report of the harness (lib/print-report.js)
// =========================================================================

var PDF_OPTIONS_KEY = 'harnessPdfOptions';
var PDF_PARTS = [['overview', 'Overview diagram'], ['system', 'System overview diagram'], ['checks', 'Checks'],
    ['connectors', 'Connector pin tables'], ['connectorDiagrams', 'A wiring diagram for each connector'],
    ['splices', 'Splice tables'], ['spliceDiagrams', 'A wiring diagram for each splice'], ['pictures', 'Pictures'],
    ['can', 'CAN networks (tables and diagrams)'], ['layout', 'Layout (drawing and branches)'], ['cutlist', 'Cut list'], ['bom', 'Bill of materials'], ['testSheet', 'Continuity test sheet'], ['tune', 'Tune comparison (all pins)'],
    ['pinouts', 'Pinout sheets (a page per connector, then the splices)'], ['changes', 'Revision changes (as compared on the Revisions tab)']];

function pdfSavedOptions() {
    try { return JSON.parse(localStorage.getItem(PDF_OPTIONS_KEY) || 'null'); } catch (e) { return null; }
}

/** Why a report part can't be included, or '' when it can. */
function pdfPartUnavailable(id) {
    if (id === 'system' && !state.system) return 'this harness is not in a system';
    if ((id === 'connectors' || id === 'connectorDiagrams') && !state.model.connectors.length) return 'no connectors';
    if ((id === 'splices' || id === 'spliceDiagrams') && !state.model.splices.length) return 'no splices';
    if (id === 'pictures' && !state.model.connectors.concat(state.model.splices).some(function (b) { return (b.images || []).length; })) return 'no pictures';
    if (id === 'tune' && !state.tunePkg) return 'choose a tune on the Tune comparison tab first';
    if (id === 'can' && !canNetworks().length) return state.system ? 'no CAN networks in the system' : 'this harness is not in a system';
    if (id === 'pinouts' && !state.model.connectors.length) return 'no connectors';
    if (id === 'layout' && !hasLayout()) return 'no layout yet';
    if (id === 'changes' && !(state.compare && state.compare.diff)) return 'compare two revisions on the Revisions tab first';
    return '';
}

function openPdfDialog() {
    var saved = pdfSavedOptions() || { parts: ['overview', 'checks', 'connectors', 'splices'] };
    $('pdf-parts').innerHTML = PDF_PARTS.map(function (p) {
        var why = pdfPartUnavailable(p[0]);
        return '<label' + (why ? ' class="disabled"' : '') + '><input type="checkbox" value="' + p[0] + '"' +
            (!why && saved.parts.indexOf(p[0]) >= 0 ? ' checked' : '') + (why ? ' disabled' : '') + '> ' + esc(p[1]) +
            (why ? ' <span class="count">' + esc(why) + '</span>' : '') + '</label>';
    }).join('');
    $('pdf-landscape').checked = !!saved.landscape;
    $('pdf-dialog').returnValue = '';   // Escape keeps the last returnValue
    $('pdf-dialog').showModal();
}

/** One CAN network: devices, hubs and terminators, its checks, then its diagram. */
function pdfCanHtml(net) {
    function hubName(id) { var h = id ? net.hubs.filter(function (x) { return x.id === id; })[0] : null; return h ? esc(h.name) : 'Not connected'; }
    var speed = canBitrate(net.bitrate), checks = canNetworkChecks(net, systemMembers(), canNetworks());
    var html = '<div class="pr-block"><h3>' + esc(net.name) + '</h3><p class="pr-note"><strong>Speed:</strong> ' + esc(speed ? canBitrateText(speed) : 'not set') +
        ' · <strong>Terminations:</strong> ' + esc(canTerminationText(net)) + (net.notes ? ' · ' + esc(net.notes) : '') + '</p>';
    function pins(item, isFeed) {
        return canPinRoles(item, isFeed).map(function (r) {
            var ref = (item.pins || {})[r];
            return ref && ref.cavity ? esc(CAN_PIN_LABELS[r] + ' ' + (memberName(ref.harness) ? memberName(ref.harness) + ' · ' : '') + canPinText(ref)) : '';
        }).filter(Boolean).join('<br>');
    }
    html += prTable(['Device', 'Hub', 'Termination', 'Power', 'Speed', 'Pins', 'Notes'], net.devices.map(function (d) {
        var own = canBitrate(d.bitrate);
        var dp = canPort(canHub(net, d.hub), d.port);
        return [esc(d.name), hubName(d.hub) + (dp ? ' · port ' + esc(dp.label) : ''), d.termination ? '120 Ω on' : 'off', d.power ? 'From CAN' : '',
            esc(own ? canBitrateText(own) : speed ? canBitrateText(speed) + ' (network)' : ''), pins(d, false), esc(d.notes)];
    }));
    if (canFeeds(net).length) {
        html += prTable(['Power feed', 'Power comes from', 'Feeds into', 'Pins', 'Notes'], canFeeds(net).map(function (f) {
            var to = canFeedTarget(net, f);
            return [esc(f.name), esc(f.source), to ? esc(to.hub ? 'Hub ' + to.hub.name : to.device.name) : 'Not connected', pins(f, true), esc(f.notes)];
        }));
    }
    if (net.hubs.length) {
        html += prTable(['Hub', 'Type', 'Ports', 'Connects to hubs', 'Power shared with other networks', 'Notes'], net.hubs.map(function (h) {
            var links = net.hubs.filter(function (o) { return o !== h && canHubLink(net, h.id, o.id); }).map(function (o) {
                var data = canHubLinked(net, h.id, o.id), power = canHubPowerLinked(net, h.id, o.id);
                return esc(o.name) + (data && power ? '' : data ? ' (CAN only)' : ' (power only)');
            });
            var type = '';
            if (canIsIsolator(h)) {
                var side = canIsolatorSide(h), b = canBridge(h, canNetworks());
                type = esc('CANisolator ' + side.label + ' · onboard 120 Ω ' +
                    (h.termination ? 'on' : 'off') + ' · bridge to ' + (b ? (b.net.name || 'CAN') + ' · ' + (b.hub.name || 'hub') : 'not set'));
            }
            var map = canPortMap(net, h, canNetworks()), ports = canHubPorts(h).map(function (p) {
                return '<strong>' + esc(p.label) + '</strong> ' + esc((map[p.id] || []).map(function (c) { return c.name; }).join(', ') || 'free');
            });
            if (ports.length && map[''].length) ports.push('Not on a port: ' + esc(map[''].map(function (c) { return c.name; }).join(', ')));
            return [esc(h.name), type, ports.join('<br>'), links.join(', '), canPowerLinks(net).filter(function (l) { return l.hub === h.id; }).map(canPowerLinkName).map(esc).join(', '), esc(h.notes)];
        }));
    }
    if (net.terminators.length) html += prTable(['Terminator (120 Ω)', 'Plugged into hub'], net.terminators.map(function (t) { return [esc(t.name), hubName(t.hub)]; }));
    if (checks.length) {
        html += '<p class="pr-note">' + checks.map(function (c) {
            return '<span class="status-' + (c.severity === 'error' ? 'error' : 'warning') + '">' + esc(c.where + ' — ' + c.message) + '</span>';
        }).join('<br>') + '</p>';
    }
    return html + '</div>' + pdfFigure(canNetworkDiagram(net, canNetworks()).svg, net.name + ' — twisted-pair wiring');
}

function pdfFigure(svg, caption) {
    return '<figure class="pr-figure">' + svg + (caption ? '<figcaption>' + esc(caption) + '</figcaption>' : '') + '</figure>';
}

/** Object URLs of a block's pictures: { id: url }. */
function pdfImageUrls(block) {
    return Promise.all((block.images || []).map(function (im) {
        return hsImageUrl(im.id).then(function (url) { return [im.id, url]; }, function () { return null; });
    })).then(function (pairs) {
        var urls = {};
        pairs.forEach(function (p) { if (p) urls[p[0]] = p[1]; });
        return urls;
    });
}

/** One connector or splice: its header fields, its rows (with any problems), then its diagram or pictures. */
function pdfBlockHtml(block, isConnector, opts, urls) {
    var fields = (isConnector ? CONNECTOR_FIELDS : SPLICE_FIELDS).filter(function (f) { return f[0] !== 'id' && block[f[0]]; });
    var html = '<div class="pr-block"><h3>' + esc(block.id) + (block.title && block.title !== block.id ? ' — ' + esc(block.title) : '') + '</h3>';
    if (fields.length) {
        html += '<p class="pr-note">' + fields.map(function (f) { return '<strong>' + esc(f[1]) + ':</strong> ' + esc(block[f[0]]); }).join(' · ') + '</p>';
    }
    var kind = isConnector ? 'pin' : 'wire', recs = isConnector ? block.pins : block.wires;
    var keys = isConnector ? connectorFields(block)
        : harnessSpliceFields(block, !!state.cables && block.wires.some(function (w) { return state.cables.byRecord.get(w); }));
    var problems = recs.some(function (r, i) { return rowIssues(kind, block.id, i).length; });
    var headers = (isConnector ? harnessPinColumns(block, keys) : harnessSpliceColumns(block, keys)).map(esc);
    if (problems) headers.push('Problem');
    html += prTable(headers, recs.map(function (r, i) {
        var row = keys.map(function (k) {
            var c = k === 'cable' && !harnessText(r.cable) && state.cables ? state.cables.byRecord.get(r) : null;   // a detected cable's name
            return esc(c ? c.name : r[k]);
        });
        if (problems) {
            row.push(rowIssues(kind, block.id, i).map(function (x) {
                return '<span class="status-' + (x.severity === 'error' ? 'error' : 'warning') + '">' + esc(x.message) + '</span>';
            }).join('<br>'));
        }
        return row;
    })) + '</div>';
    if (opts[isConnector ? 'connectorDiagrams' : 'spliceDiagrams']) {
        html += pdfFigure(harnessBlockDiagram(state.model, block.id, { imageUrls: opts.pictures ? urls : {}, cables: state.cables ? state.cables.byEndpoint : null }).svg, block.id + ' wiring diagram');
    } else if (opts.pictures) {
        html += (block.images || []).map(function (im) {
            return urls[im.id] ? '<figure class="pr-figure"><img src="' + esc(urls[im.id]) + '" alt="">' +
                (im.caption ? '<figcaption>' + esc(im.caption) + '</figcaption>' : '') + '</figure>' : '';
        }).join('');
    }
    return html;
}

function pdfChecksHtml() {
    var list = state.checks;
    if (!list.length) return '<p>No problems found: every connection matches at both ends.</p>';
    var errors = list.filter(function (i) { return i.severity === 'error'; }).length;
    return '<p>' + errors + ' error' + (errors === 1 ? '' : 's') + ', ' + (list.length - errors) + ' warning' + (list.length - errors === 1 ? '' : 's') + '</p>' +
        prTable(['', 'Where', 'Problem'], list.map(function (i) {
            return ['<span class="status-' + (i.severity === 'error' ? 'error">Error' : 'warning">Warning') + '</span>', esc(i.where), esc(i.message)];
        }));
}

function exportPdf() {
    var opts = { parts: [], landscape: $('pdf-landscape').checked };
    $('pdf-parts').querySelectorAll('input:checked:not(:disabled)').forEach(function (cb) { opts.parts.push(cb.value); opts[cb.value] = true; });
    try { localStorage.setItem(PDF_OPTIONS_KEY, JSON.stringify({ parts: opts.parts, landscape: opts.landscape })); } catch (e) { /* this visit only */ }
    var name = $('name-input').value.trim() || state.name || 'Harness';
    var blocks = state.model.connectors.concat(state.model.splices);
    var wantImages = (opts.pictures && (opts.connectors || opts.connectorDiagrams || opts.splices || opts.spliceDiagrams)) || opts.pinouts;
    return Promise.all(blocks.map(function (b) { return wantImages ? pdfImageUrls(b) : Promise.resolve({}); })).then(function (urlList) {
        var urls = {};
        blocks.forEach(function (b, i) { urls[b.id] = urlList[i]; });
        var sections = [];
        if (opts.overview) {
            var hardware = state.tunePkg && state.tunePkg.meta ? state.tunePkg.meta['Summary.Hardware'] : '';
            sections.push({ title: 'Overview', html: pdfFigure(harnessOverviewDiagram(state.model, { hardware: hardware || undefined }).svg) });
        }
        if (opts.system) {
            sections.push({ title: 'System — ' + state.system.name, html: pdfFigure(harnessSystemDiagram(systemMembers(), systemMates().mates).svg),
                            newPage: sections.length > 0 });
        }
        if (opts.checks) sections.push({ title: 'Checks', html: pdfChecksHtml(), newPage: sections.length > 0 });
        [[true, 'connectors', 'connectorDiagrams', 'Connectors', state.model.connectors],
         [false, 'splices', 'spliceDiagrams', 'Splices', state.model.splices]].forEach(function (k) {
            if (!opts[k[1]] && !opts[k[2]]) return;
            var tableOpts = opts[k[1]] ? opts : null;
            k[4].forEach(function (b, i) {
                var html = tableOpts ? pdfBlockHtml(b, k[0], opts, urls[b.id])
                    : pdfFigure(harnessBlockDiagram(state.model, b.id, { imageUrls: opts.pictures ? urls[b.id] : {}, cables: state.cables ? state.cables.byEndpoint : null }).svg, b.id + ' wiring diagram');
                // Each block with a diagram starts a page; tables alone run on.
                sections.push({ title: i === 0 ? k[3] : '', html: html, newPage: sections.length > 0 && (i === 0 || !!opts[k[2]]) });
            });
        });
        if (opts.can) {
            canNetworks().forEach(function (net, i) {
                sections.push({ title: i === 0 ? 'CAN networks' : '', html: pdfCanHtml(net), newPage: sections.length > 0 });
            });
        }
        if (opts.layout && hasLayout()) {
            var lw = buildWires();
            sections.push({ title: 'Layout', html: layoutPdfHtml(state.layoutResult, lw), newPage: sections.length > 0 });
        }
        if (opts.cutlist || opts.bom) {
            var wires = buildWires();
            if (opts.cutlist) sections.push({ title: 'Cut list', html: buildCutListHtml(wires, true), newPage: sections.length > 0 });
            if (opts.cutlist && harnessElectrical(state.model, wires).length) sections.push({ title: 'Wire sizes and fuses', html: buildElectricalHtml(wires, true), newPage: false });
            if (opts.bom) sections.push({ title: 'Bill of materials', html: buildBomHtml(harnessBom(state.model, wires)), newPage: sections.length > 0 });
        }
        if (opts.testSheet) {
            var ts = testSheetSection(buildWires());
            ts.newPage = sections.length > 0;
            sections.push(ts);
        }
        if (opts.pinouts) {
            pinoutSections(state.model.connectors, urls, true).forEach(function (sec) { sec.newPage = sections.length > 0; sections.push(sec); });
        }
        if (opts.changes) {
            sections.push({ title: 'Changes — ' + state.compare.fromLabel + ' → ' + state.compare.toLabel, html: revisionsDiffHtml(true),
                            newPage: sections.length > 0 });
        }
        if (opts.tune) {
            sections.push({ title: 'Tune comparison — ' + (state.tunePkg.tuneName || state.tunePkg.fileName || ''), html: tuneCompareHtml('all'),
                            newPage: sections.length > 0 });
        }
        var errors = state.checks.filter(function (i) { return i.severity === 'error'; }).length;
        var meta = [['Harness', name], ['Revision', state.revision ? state.revision + (state.latest && state.revision !== state.latest ? ' of ' + state.latest : '') : 'not saved'],
            ['System', state.system ? state.system.name : ''], ['Connectors', state.model.connectors.length], ['Splices', state.model.splices.length],
            ['Checks', state.checks.length ? errors + ' errors, ' + (state.checks.length - errors) + ' warnings' : 'no problems']];
        if (state.dirty) meta.push(['Note', 'Includes changes not saved yet']);
        return prPrint({ title: 'Harness — ' + name, meta: meta, sections: sections, landscape: opts.landscape,
                         fileName: name + (state.revision ? ' r' + state.revision : '') });
    });
}

$('pdf-btn').addEventListener('click', function () { if (state.model) openPdfDialog(); });

// =========================================================================
// Cut list & BOM (harness-build.js). Wire lengths are optional, saved in the model as wireLengths / lengthUnit.
// =========================================================================

/** The cut list in "from" order (natural sort, so M142.A.2 comes before M142.A.10). */
function buildWires() {
    var wires = harnessCutList(state.model).sort(function (a, b) {
        return a.from.label.localeCompare(b.from.label, undefined, { numeric: true, sensitivity: 'base' });
    });
    harnessCables(state.model, wires);   // sets wire.cableName
    state.layoutResult = hasLayout() ? harnessApplyLayout(state.model, wires) : null;
    return wires;
}

function buildEndHtml(end, forPdf) {
    if (!end.label) return '<span class="muted">—</span>';
    var text = esc(end.label), note = end.kind === 'outside' ? ' <span class="hint">(outside this harness)</span>' : '';
    if (forPdf || (end.kind !== 'pin' && end.kind !== 'splice')) return text + note;
    return '<button class="link-btn param-name" data-build-goto="' + esc(end.label) + '">' + text + '</button>' + note;
}

/** Whether any wire has a value in this wireData field (the PDF leaves out empty columns). */
function buildHasData(wires, field) {
    return wires.some(function (w) { return harnessText(harnessWireData(state.model, w.key)[field]); });
}

function buildInput(w, field, cls, label, type) {
    var v = harnessWireData(state.model, w.key)[field];
    return '<input type="' + (type || 'text') + '" class="text-input ' + cls + '"' + (type === 'number' ? ' min="0" step="any"' : '') + ' data-key="' + esc(w.key) +
        '" data-wire-field="' + field + '" value="' + (v === undefined ? '' : esc(v)) + '" aria-label="' + esc(label) + '" placeholder="—">';
}

function buildCutListHtml(wires, forPdf) {
    var unit = state.model.lengthUnit || 'mm';
    var withCircuit = !forPdf || buildHasData(wires, 'circuit'), withPower = !forPdf || buildHasData(wires, 'load') || buildHasData(wires, 'protection');
    function data(w, f) { var v = harnessWireData(state.model, w.key)[f]; return v === undefined ? '' : esc(v); }
    return '<div class="table-scroll"><table class="event-table data-table build-table"><thead><tr><th>#</th>' + (withCircuit ? '<th>Circuit</th>' : '') +
        '<th>From</th><th>Terminal</th><th>To</th><th>Terminal / end part</th><th>Wire part number</th><th>Wire</th><th>Gauge</th><th>Cable</th><th>Length (' + esc(unit) + ')</th>' +
        (withPower ? '<th>Load (A)</th><th>Protection (A)</th>' : '') + '<th>Function</th><th>Note</th></tr></thead><tbody>' +
        wires.map(function (w, i) {
            var n = i + 1, spec = hwSpec(w.wirePn, w.wire);
            // Entered lengths are the input's value; a length from the layout shows as its placeholder (typing one overrides it).
            var entered = hbLength(state.model, w.key), fromLayout = w.lengthFrom === 'layout';
            var route = w.route && !w.route.problem && state.layoutResult ? hlRouteText(state.layoutResult, w.route) : '';
            var len = forPdf ? (w.length === null ? '' : esc(w.length)) : '<input type="number" class="text-input build-length' + (fromLayout ? ' from-layout' : '') +
                '" min="0" step="any" data-key="' + esc(w.key) + '" value="' + (entered === null ? '' : esc(entered)) + '" aria-label="Length of wire ' + n + '" placeholder="' +
                (fromLayout ? esc(w.length) : '—') + '"' + (route ? ' title="' + esc((fromLayout ? 'From the layout: ' : 'Entered here; the layout gives ' +
                (w.layoutMm !== null ? layoutUnitText(w.layoutMm) + ' ' + unit : 'no length') + ' along ') + route) + '"' : '') + '>';
            var toTerm = w.to.kind === 'terminal' ? (forPdf ? data(w, 'endPart') : buildInput(w, 'endPart', 'build-endpart', 'End part of wire ' + n))
                : esc(w.to.terminal);
            return '<tr' + (w.problem ? ' class="build-problem"' : '') + '><td>' + n + '</td>' +
                (withCircuit ? '<td>' + (forPdf ? data(w, 'circuit') : buildInput(w, 'circuit', 'build-circuit', 'Circuit of wire ' + n)) + '</td>' : '') +
                '<td>' + buildEndHtml(w.from, forPdf) + '</td><td>' + esc(w.from.terminal) + '</td><td>' + buildEndHtml(w.to, forPdf) + '</td><td>' + toTerm +
                '</td><td class="param-name">' + esc(w.wirePn) + '</td><td>' + esc(w.wire) + '</td><td>' + esc(spec.gaugeLabel) + '</td><td>' + esc(w.cableName || '') +
                '</td><td class="num">' + len + '</td>' +
                (withPower ? '<td class="num">' + (forPdf ? data(w, 'load') : buildInput(w, 'load', 'build-amps', 'Load of wire ' + n + ' in amps', 'number')) +
                    '</td><td class="num">' + (forPdf ? data(w, 'protection') : buildInput(w, 'protection', 'build-amps', 'Protection of wire ' + n + ' in amps', 'number')) + '</td>' : '') +
                '<td>' + esc(w.function) + '</td><td>' +
                (w.problem ? markerHtml([{ severity: 'warning', message: w.problem }]) + ' ' + esc(w.problem) : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
}

/** Wires with a load or protection: wire size, current it carries, voltage drop, and what to change. */
function buildElectricalHtml(wires, forPdf) {
    var rows = harnessElectrical(state.model, wires), set = state.model.electrical || {};
    var volts = set.volts || 13.5, limit = set.dropLimit || 0.5;
    function num(v, d) { return v === null || v === undefined ? '<span class="muted">—</span>' : esc(String(Math.round(v * Math.pow(10, d)) / Math.pow(10, d))); }
    var html = forPdf ? '' : '<div class="build-bar"><label class="hint">Supply <input type="number" class="text-input build-amps" min="0" step="any" data-elec="volts" value="' +
        esc(volts) + '" aria-label="Supply voltage"> V</label><label class="hint">Voltage drop limit <input type="number" class="text-input build-amps" min="0" step="any" data-elec="dropLimit" value="' +
        esc(limit) + '" aria-label="Voltage drop limit in volts"> V</label></div>';
    if (!rows.length) {
        return html + '<p class="muted">Enter a load or protection (fuse or PDM channel limit) on a wire in the cut list to check its size. ' +
            'Add the length too to check the voltage drop.</p>';
    }
    html += '<div class="table-scroll"><table class="event-table data-table build-elec"><thead><tr><th>Circuit</th><th>Wire</th><th>Gauge</th><th class="num">Length (m)</th>' +
        '<th class="num">Load (A)</th><th class="num">Protection (A)</th><th class="num">Carries (A)</th><th class="num">Drop (V)</th><th>Result</th></tr></thead><tbody>' +
        rows.map(function (r) {
            var w = r.wire, d = harnessWireData(state.model, w.key), bad = r.problems.some(function (p) { return p.severity === 'error'; });
            var result = r.problems.length ? r.problems.map(function (p) { return markerHtml([p]) + ' ' + esc(p.message); }).join('<br>')
                : '<span class="build-ok">OK</span>' + (r.suggestFuse && r.protection === null ? ' <span class="hint">— a ' + r.suggestFuse + ' A fuse suits it</span>' : '');
            return '<tr' + (bad ? ' class="build-problem"' : '') + '><td>' + esc(d.circuit || '') + '</td><td>' + buildEndHtml(w.from, forPdf) + ' → ' + buildEndHtml(w.to, forPdf) +
                '</td><td>' + esc(r.spec.gaugeLabel || '?') + '</td><td class="num">' + num(r.length, 2) + '</td><td class="num">' + num(r.load, 1) + '</td><td class="num">' +
                num(r.protection, 1) + '</td><td class="num">' + num(r.ampacity, 1) + '</td><td class="num">' + num(r.dropV, 2) + '</td><td class="build-result">' + result + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    if (!forPdf) {
        var table = hwAmpacityTable(state.model);
        html += '<details class="build-ampacity"><summary class="hint">Current each wire size carries (A)</summary><p class="hint">Typical continuous current for 150 °C wire ' +
            '(M22759/32, /16) in a bundle. Use less for big bundles and hot places (engine bay, near the exhaust). Drop uses copper at 20 °C, one way along the wire.</p>' +
            '<div class="build-bar">' + HW_AWG_LIST.map(function (n) {
                return '<label class="hint">' + n + ' AWG <input type="number" class="text-input build-amps" min="0" step="any" data-elec="awg:' + n + '" value="' + esc(table[n]) +
                    '" aria-label="Current for ' + n + ' AWG"></label>';
            }).join('') + '</div></details>';
    }
    return html;
}

function buildBomHtml(bom) {
    var unit = bom.lengthUnit;
    function table(title, list, withLength) {
        if (!list.length) return '';
        return '<h3>' + esc(title) + '</h3><div class="table-scroll"><table class="event-table data-table build-bom"><thead><tr><th>Part</th><th class="num">Quantity</th>' +
            (withLength ? '<th class="num">Total length</th>' : '') + '<th>Used in</th></tr></thead><tbody>' + list.map(function (x) {
                var used = x.used.slice(0, 12).join(', ') + (x.used.length > 12 ? ' and ' + (x.used.length - 12) + ' more' : '');
                return '<tr><td class="param-name">' + esc(x.part) + '</td><td class="num">' + x.count + '</td>' + (withLength ? '<td class="num">' +
                    (x.length ? esc(+x.length.toFixed(3) + ' ' + unit) + (x.missingLengths ? ' <span class="hint">+ ' + x.missingLengths + ' without a length</span>' : '')
                        : '<span class="hint">—</span>') + '</td>' : '') + '<td class="hint">' + esc(used) + '</td></tr>';
            }).join('') + '</tbody></table></div>';
    }
    var notes = [];
    if (bom.unnamed.connectors) notes.push(bom.unnamed.connectors + ' connector' + (bom.unnamed.connectors === 1 ? ' has' : 's have') + ' no part number');
    if (bom.unnamed.terminals) notes.push(bom.unnamed.terminals + ' wired cavit' + (bom.unnamed.terminals === 1 ? 'y has' : 'ies have') + ' no terminal part number');
    return table('Connectors', bom.connectors) + table('Boots', bom.boots) + table('Splices', bom.splices) + table('Terminals', bom.terminals) +
        table('Wire seals', bom.seals) + table('Cavity plugs', bom.plugs) + table('Secondary locks', bom.locks) + table('Wire ends', bom.ends) + table('Wire', bom.wire, true) +
        table('Sleeving (pieces)', bom.sleeving || [], true) +
        (bom.wastePct ? '<p class="hint">Wire and sleeving totals include ' + esc(bom.wastePct) + ' % for waste (Layout tab).</p>' : '') +
        (notes.length ? '<p class="hint">Not counted: ' + esc(notes.join('; ')) + '.</p>' : '');
}

function buildSummaryText(wires) {
    var withLen = wires.filter(function (w) { return w.length !== null; }).length, problems = wires.filter(function (w) { return w.problem; }).length;
    var numbered = wires.filter(function (w) { return harnessText(harnessWireData(state.model, w.key).circuit); }).length;
    var fromLayout = wires.filter(function (w) { return w.lengthFrom === 'layout'; }).length;
    return wires.length + ' wires · ' + (withLen ? withLen + ' with a length' + (fromLayout ? ' (' + fromLayout + ' from the layout)' : '') : 'no lengths entered (optional)') +
        (numbered ? ' · ' + numbered + ' numbered' : '') + (problems ? ' · ' + problems + ' to check' : '');
}

function renderBuild() {
    var el = $('build');
    if (!state.model) { el.innerHTML = ''; return; }
    var wires = buildWires(), unit = state.model.lengthUnit || 'mm';
    el.innerHTML = '<div class="build-bar"><span id="build-summary" class="hint">' + esc(buildSummaryText(wires)) + '</span><span class="spacer"></span>' +
        '<label class="hint">Length unit <select id="build-unit" aria-label="Length unit">' + HB_LENGTH_UNITS.map(function (u) {
            return '<option' + (u === unit ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select></label>' +
        '<button class="btn btn-small btn-secondary" id="build-number" title="Give every wire without a circuit number the next number, in this order">Number wires</button>' +
        '<button class="btn btn-small btn-secondary" id="build-cut-csv">Download cut list (.csv)</button>' +
        '<button class="btn btn-small btn-secondary" id="build-bom-csv">Download BOM (.csv)</button></div>' +
        '<h3>Cut list</h3>' + (wires.length ? buildCutListHtml(wires, false) : '<p class="muted">No wires yet.</p>') +
        '<h3 class="build-bom-head">Wire sizes and fuses</h3><div id="build-elec">' + buildElectricalHtml(wires, false) + '</div>' +
        '<h3 class="build-bom-head">Bill of materials</h3><div id="build-bom">' + buildBomHtml(harnessBom(state.model, wires)) + '</div>' +
        '<h3 class="build-bom-head">Continuity test sheet</h3><div id="build-test">' + testSectionHtml(wires) + '</div>' +
        '<h3 class="build-bom-head">Wire marker labels</h3><div id="build-labels">' + labelSectionHtml(wires) + '</div>';
}

$('build').addEventListener('input', function (e) {
    var t = e.target;
    if (t.classList.contains('build-length')) harnessSetLength(state.model, t.getAttribute('data-key'), t.value);
    else if (t.hasAttribute('data-wire-field')) harnessSetWireData(state.model, t.getAttribute('data-key'), t.getAttribute('data-wire-field'), t.value);
    else if (t.hasAttribute('data-elec')) harnessSetElectrical(state.model, t.getAttribute('data-elec'), t.value);
    else return;
    setDirty(true);
    var wires = buildWires();
    $('build-summary').textContent = buildSummaryText(wires);
    $('build-bom').innerHTML = buildBomHtml(harnessBom(state.model, wires));
    scheduleChecks();
});
// The sizes table is rebuilt when an entry is finished, not on each key, so the field being typed in keeps its place.
$('build').addEventListener('focusout', function (e) {
    var t = e.target;
    if (!t.classList || !(t.classList.contains('build-length') || t.hasAttribute('data-wire-field') || t.hasAttribute('data-elec'))) return;
    var focus = e.relatedTarget && $('build-elec').contains(e.relatedTarget) ? e.relatedTarget.getAttribute('data-elec') : null;
    $('build-elec').innerHTML = buildElectricalHtml(buildWires(), false);
    if (focus) { var again = $('build-elec').querySelector('[data-elec="' + focus + '"]'); if (again) again.focus(); }
});
$('build').addEventListener('change', function (e) {
    if (e.target.hasAttribute('data-test-opt')) {
        var o = testOptions();
        o[e.target.getAttribute('data-test-opt')] = e.target.checked;
        saveTestOptions(o);
        $('build-test').innerHTML = testSectionHtml(buildWires());
        return;
    }
    if (e.target.id === 'label-format') {
        var t = testOptions();
        t.labelFormat = e.target.value;
        saveTestOptions(t);
        $('build-labels').innerHTML = labelSectionHtml(buildWires());
        return;
    }
    if (e.target.id !== 'build-unit') return;
    harnessSetLengthUnit(state.model, e.target.value);
    setDirty(true);
    renderBuild();
});
$('build').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'build-number') {
        var n = harnessNumberWires(state.model, buildWires());
        if (n) { setDirty(true); renderBuild(); scheduleChecks(); }
        setStatus(n ? 'Numbered ' + n + ' wire' + (n === 1 ? '' : 's') + '.' : 'Every wire already has a circuit number.');
        setTimeout(function () { setStatus(''); }, 4000);
    } else if (b.id === 'build-cut-csv') downloadFile(harnessCutListCsv(state.model, buildWires()), 'text/csv', ' cut list.csv');
    else if (b.id === 'build-bom-csv') downloadFile(harnessBomCsv(state.model, harnessBom(state.model, buildWires())), 'text/csv', ' BOM.csv');
    else if (b.id === 'test-print') printTestSheet().catch(function (err) { showError('Could not build the test sheet: ' + err.message); });
    else if (b.id === 'test-csv') downloadFile(harnessTestCsv(testPlan(buildWires())), 'text/csv', ' test sheet.csv');
    else if (b.id === 'labels-csv') {
        var wl = buildWires();
        downloadFile(harnessLabelsCsv(harnessLabels(state.model, wl, harnessCables(state.model, wl).cables, testOptions().labelFormat)), 'text/csv', ' labels.csv');
    } else if (b.hasAttribute('data-build-goto')) gotoEndpoint(b.getAttribute('data-build-goto'));
});
// =========================================================================
// Layout (harness-layout.js): points, branches and their lengths → wire cut lengths, bundle diameters, sleeving
// =========================================================================

function hasLayout() {
    return !!(state.model && state.model.layout && (state.model.layout.points || []).length);
}

/** mm as text in the harness's unit (whole mm, else 2 decimals unless `digits` says otherwise). */
function layoutUnitText(mm, digits) {
    if (mm === null || mm === undefined) return '';
    var unit = state.model.lengthUnit || 'mm';
    return hlFmt(mm / HB_UNIT_MM[unit], digits === undefined ? (unit === 'mm' ? 0 : 2) : digits);
}

function layoutMmFrom(value) {
    var v = parseFloat(value);
    return isFinite(v) && v > 0 ? v * HB_UNIT_MM[state.model.lengthUnit || 'mm'] : null;
}

/** Layout problems for the Checks tab (the notes stay on the Layout tab). */
function layoutIssues() {
    if (!hasLayout()) return [];
    return harnessLayout(state.model, buildWires()).problems.filter(function (p) { return p.severity !== 'info'; }).map(function (p) {
        return { severity: p.severity, where: 'Layout', message: p.message, target: null, ref: null, fix: null, tab: 'layout' };
    });
}

function layoutPointOptions(selected, blank) {
    var pts = state.model.layout.points;
    return (blank !== undefined ? '<option value="">' + esc(blank) + '</option>' : '') + pts.map(function (p) {
        return '<option value="' + esc(p.id) + '"' + (p.id === selected ? ' selected' : '') + '>' + esc(p.name) + '</option>';
    }).join('');
}

function layoutSleeveCells(si, n) {
    var sl = si.segment.sleeve || {}, type = sl.type || '', known = !!HL_SLEEVES[type], other = type && !known;
    var html = '<select data-seg-sleeve="' + esc(si.segment.id) + '" aria-label="Sleeving of branch ' + n + '"><option value="">None</option>' +
        Object.keys(HL_SLEEVES).map(function (k) { return '<option value="' + esc(k) + '"' + (k === type ? ' selected' : '') + '>' + esc(HL_SLEEVES[k].label) + '</option>'; }).join('') +
        '<option value="__other"' + (other ? ' selected' : '') + '>Other…</option></select>';
    if (other) {
        html += ' <input type="text" class="text-input layout-text" data-seg-sleeve-type="' + esc(si.segment.id) + '" value="' + esc(type) +
            '" aria-label="Sleeving type of branch ' + n + '" placeholder="Type">';
    }
    var size = '';
    if (known) {
        var rec = si.fit && si.fit.recommended;
        size = '<select data-seg-size="' + esc(si.segment.id) + '" aria-label="Sleeving size of branch ' + n + '"><option value="">Auto' + (rec ? ' (' + esc(rec.size) + ')' : '') + '</option>' +
            hlSleeveSizes(type).map(function (x) {
                return '<option' + (x.size === sl.size ? ' selected' : '') + '>' + esc(x.size) + '</option>';
            }).join('') + '</select>';
    } else if (other) {
        size = '<input type="text" class="text-input layout-text" data-seg-size-text="' + esc(si.segment.id) + '" value="' + esc(sl.size || '') +
            '" aria-label="Sleeving size of branch ' + n + '" placeholder="Size">';
    }
    return '<td>' + html + '</td><td>' + size + '</td>';
}

function layoutDiameterText(mm) {
    var unit = state.model.lengthUnit || 'mm';
    return hlFmt(mm, 1) + ' mm' + (unit === 'in' || unit === 'ft' ? ' (' + hlFmt(mm / 25.4, 3) + '")' : '');
}

function layoutBranchesHtml(r) {
    var unit = state.model.lengthUnit || 'mm';
    // A branch with both ends at one point is left out of the result; list it so its end can be changed.
    var loops = state.model.layout.segments.filter(function (x) { return x.a === x.b; }).map(function (x) {
        return { segment: x, wires: [], bundle: { mm: 0, items: 0, estimated: 0 }, fit: null };
    });
    var rows = r.segments.concat(loops).map(function (si, i) {
        var x = si.segment, n = i + 1;
        var result = si.fit && si.fit.problem ? markerHtml([{ severity: si.fit.severity, message: si.fit.problem }]) + ' ' + esc(si.fit.problem)
            : si.fit && si.fit.recommended && !(x.sleeve && x.sleeve.size) ? '<span class="hint">' + esc(si.fit.recommended.size) + ' fits</span>'
            : si.fit && si.fit.chosen ? '<span class="build-ok">Fits</span>' : '';
        var est = si.bundle.estimated ? ' <span class="hint" title="' + si.bundle.estimated + ' of the ' + si.bundle.items + ' diameters are estimates">~</span>' : '';
        return '<tr data-seg-row="' + esc(x.id) + '"' + (state.layoutSel === x.id ? ' class="layout-sel"' : '') + '><td>' + n + '</td>' +
            '<td><select data-seg-a="' + esc(x.id) + '" aria-label="From point of branch ' + n + '">' + layoutPointOptions(x.a) + '</select></td>' +
            '<td><select data-seg-b="' + esc(x.id) + '" aria-label="To point of branch ' + n + '">' + layoutPointOptions(x.b) + '</select></td>' +
            '<td class="num"><input type="number" class="text-input build-length" min="0" step="any" data-seg-len="' + esc(x.id) + '" value="' +
            (x.mm > 0 ? esc(layoutUnitText(x.mm)) : '') + '" aria-label="Length of branch ' + n + '" placeholder="—"></td>' +
            '<td class="num">' + si.wires.length + '</td><td class="num">' + (si.wires.length ? esc(layoutDiameterText(si.bundle.mm)) + est : '<span class="muted">—</span>') + '</td>' +
            layoutSleeveCells(si, n) + '<td class="build-result">' + result + '</td>' +
            '<td class="actions"><button class="btn btn-small btn-danger" data-seg-del="' + esc(x.id) + '" aria-label="Remove branch ' + n + '">×</button></td></tr>';
    }).join('');
    var pts = state.model.layout.points;
    var add = '<tr class="layout-add"><td></td><td><select id="layout-new-a" aria-label="New branch from">' + layoutPointOptions(state.layoutNewA || (pts[0] && pts[0].id)) +
        '</select></td><td><select id="layout-new-b" aria-label="New branch to">' + '<option value="__new">New branch point</option>' + layoutPointOptions('') +
        '</select></td><td class="num"><input type="number" class="text-input build-length" min="0" step="any" id="layout-new-len" aria-label="New branch length" placeholder="' +
        esc(unit) + '"></td><td colspan="6"><button class="btn btn-small" id="layout-add-seg">Add branch</button></td></tr>';
    return '<div class="table-scroll"><table class="event-table data-table layout-table"><thead><tr><th>#</th><th>From</th><th>To</th><th>Length (' + esc(unit) +
        ')</th><th class="num">Wires</th><th class="num">Bundle Ø</th><th>Sleeving</th><th>Size</th><th>Result</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        rows + add + '</tbody></table></div>';
}

function layoutPointsHtml(r) {
    var l = state.model.layout, placed = r.byBlock;
    var free = state.model.connectors.concat(state.model.splices).map(function (b) { return b.id; }).filter(function (id) { return !placed[id]; }).sort(byName);
    var rows = l.points.map(function (p, i) {
        var n = r.segments.filter(function (si) { return si.segment.a === p.id || si.segment.b === p.id; }).length;
        var chips = (p.blocks || []).filter(function (b) { return placed[b] === p.id; }).map(function (b) {
            return '<span class="layout-chip">' + esc(b) + ' <button class="link-btn" data-unplace="' + esc(b) + '" aria-label="Take ' + esc(b) + ' off ' + esc(p.name) + '">×</button></span>';
        }).join(' ');
        var adder = free.length ? '<select data-place-at="' + esc(p.id) + '" aria-label="Add a connector or splice at ' + esc(p.name) + '"><option value="">Add…</option>' +
            free.map(function (id) { return '<option>' + esc(id) + '</option>'; }).join('') + '</select>' : '';
        return '<tr><td><input type="text" class="text-input layout-text" data-point-name="' + esc(p.id) + '" value="' + esc(p.name) + '" aria-label="Name of point ' + (i + 1) +
            '"></td><td>' + (chips || '<span class="hint">branch point</span>') + ' ' + adder + '</td><td class="num">' + n + '</td>' +
            '<td class="actions"><button class="btn btn-small btn-danger" data-point-del="' + esc(p.id) + '" aria-label="Remove point ' + esc(p.name) + '">×</button></td></tr>';
    }).join('');
    return '<div class="table-scroll"><table class="event-table data-table layout-table"><thead><tr><th>Point</th><th>Connectors and splices here</th><th class="num">Branches</th>' +
        '<th><span class="sr-only">Actions</span></th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        (free.length ? '<p class="hint">Not placed yet: ' + esc(free.join(', ')) + '.</p>' : '');
}

function layoutEndsHtml(wires) {
    var ends = state.model.layout.ends || {};
    var list = wires.filter(function (w) { return hlNeedsEnd(w) || ends[w.key] || (state.layoutAllEnds && w.to.kind !== 'pin' && w.to.kind !== 'splice'); });
    var more = wires.filter(function (w) { return w.to.kind !== 'pin' && w.to.kind !== 'splice' && !hlNeedsEnd(w) && !ends[w.key]; }).length;
    if (!list.length && !more) return '';
    return '<h3>Wire ends away from connectors</h3><p class="hint">Eyelets, the battery and devices: pick the point where each one ends to give it a route.' +
        (more || state.layoutAllEnds ? ' <button class="link-btn" id="layout-all-ends">' + (state.layoutAllEnds ? 'Show only those' : 'Also list the ' + more +
            ' wire' + (more === 1 ? '' : 's') + ' that leave this harness or have no other end') + '</button>' : '') + '</p>' + (!list.length ? '' :
        '<div class="table-scroll"><table class="event-table data-table layout-table"><thead><tr><th>Wire</th><th>Ends at</th><th>Point</th></tr></thead><tbody>' +
        list.map(function (w) {
            return '<tr><td>' + esc(w.from.label) + (w.wire ? ' <span class="hint">' + esc(w.wire) + '</span>' : '') + '</td><td>' + esc(w.to.label || 'nothing given') +
                '</td><td><select data-end="' + esc(w.key) + '" aria-label="Point where ' + esc(w.from.label) + ' ends">' + layoutPointOptions(ends[w.key] || '', '—') + '</select></td></tr>';
        }).join('') + '</tbody></table></div>');
}

function layoutSettingsHtml() {
    var s = hlSettings(state.model), unit = state.model.lengthUnit || 'mm';
    function field(key, label, value, suffix, help) {
        return '<label class="hint" title="' + esc(help) + '">' + esc(label) + ' <input type="number" class="text-input build-amps" min="0" step="any" data-layout-set="' + key +
            '" value="' + esc(value) + '" aria-label="' + esc(label) + '"> ' + esc(suffix) + '</label>';
    }
    return '<div class="build-bar">' +
        field('endMm', 'Extra at each end', s.endMm ? layoutUnitText(s.endMm, 3) : 0, unit, 'Added at every end that is a cavity, splice or eyelet: strip length, the run inside a backshell, a little slack') +
        field('servicePct', 'Service loop', s.servicePct, '%', 'Extra on every wire, as a share of its length') +
        field('roundMm', 'Round cut lengths up to', s.roundMm ? layoutUnitText(s.roundMm, 3) : 0, unit, '0 = no rounding') +
        field('marginPct', 'Sleeving room', s.marginPct, '%', 'How much bigger than the bundle the sleeving must be before it shrinks, so it slides on') +
        field('wastePct', 'Waste on BOM totals', s.wastePct, '%', 'Added to the wire and sleeving totals on the BOM') + '</div>';
}

/** Every wire and cable part number in the layout, with its diameter and where that comes from. */
function layoutDiametersHtml(wires) {
    var by = {}, list = [], cables = harnessCables(state.model, wires).cables, inCable = {};
    cables.forEach(function (c) {
        c.wires.forEach(function (w) { inCable[w.key] = true; });
        var pn = c.pn || (c.conductors[0] && c.conductors[0].wirePn) || '';
        if (!pn) return;
        var k = pn.toLowerCase();
        if (!by[k]) { by[k] = { pn: pn, count: 0, od: hlCableOd(state.model, c), what: 'cable' }; list.push(by[k]); }
        by[k].count++;
    });
    wires.forEach(function (w) {
        if (inCable[w.key] || !w.wirePn) return;
        var k = w.wirePn.toLowerCase();
        if (!by[k]) { by[k] = { pn: w.wirePn, count: 0, od: hlWireOd(state.model, w.wirePn, w.wire), what: 'wire' }; list.push(by[k]); }
        by[k].count++;
    });
    list.sort(function (a, b) { return b.count - a.count || a.pn.localeCompare(b.pn); });
    var own = state.model.layout.od || {};
    var est = list.filter(function (x) { return x.od.from !== 'table' && x.od.from !== 'entered'; }).length;
    return '<details class="build-ampacity"' + (state.layoutOdOpen ? ' open' : '') + ' id="layout-od"><summary class="hint">Wire and cable diameters' + (est ? ' (' + est + ' estimated)' : '') + '</summary>' +
        '<p class="hint">M22759/32 and /16 use the spec\'s finished diameters; other wire is estimated from its gauge, and cables from their conductors, shield and jacket. ' +
        'Enter a measured or datasheet diameter to use that instead. Wires without a part number use their description\'s gauge.</p>' +
        '<div class="table-scroll"><table class="event-table data-table layout-table"><thead><tr><th>Part number</th><th></th><th class="num">Used</th><th class="num">Ø (mm)</th><th>From</th><th>Your Ø (mm)</th></tr></thead><tbody>' +
        list.map(function (x) {
            var k = x.pn.toLowerCase();
            return '<tr><td class="param-name">' + esc(x.pn) + '</td><td class="hint">' + x.what + '</td><td class="num">' + x.count + '</td><td class="num">' + hlFmt(x.od.mm, 2) + '</td><td class="hint">' +
                esc(x.od.from === 'entered' ? 'entered' : x.od.note) + '</td><td><input type="number" class="text-input build-amps" min="0" step="any" data-od="' + esc(k) + '" value="' +
                esc(own[k] === undefined ? '' : own[k]) + '" aria-label="Diameter of ' + esc(x.pn) + ' in mm" placeholder="—"></td></tr>';
        }).join('') + '</tbody></table></div></details>';
}

function layoutProblemsHtml(r) {
    if (!r.problems.length) return '<p class="ok-banner">Every wire has a route and every branch a length.</p>';
    return '<ul class="layout-problems">' + r.problems.map(function (p) {
        return '<li>' + (p.severity === 'info' ? '<span class="hint">Note:</span> ' : markerHtml([p]) + ' ') + esc(p.message) + '</li>';
    }).join('') + '</ul>';
}

function layoutSummaryText(r, wires) {
    var withLen = wires.filter(function (w) { return w.layoutMm !== null && w.layoutMm !== undefined; }).length;
    var entered = wires.filter(function (w) { return w.lengthFrom === 'entered'; }).length;
    return r.points.length + ' points · ' + r.segments.length + ' branches · ' + withLen + ' of ' + wires.length + ' wires with a cut length from the layout' +
        (entered ? ' (' + entered + ' entered on the cut list are used instead)' : '');
}

/** The drawing and the branch table for the PDF. */
function layoutPdfHtml(r, wires) {
    var unit = state.model.lengthUnit || 'mm';
    return '<div class="pr-block layout-pdf">' + hlDrawSvg(state.model, r, {}) + '</div>' + prTable(['#', 'From', 'To', 'Length (' + esc(unit) + ')', 'Wires', 'Bundle Ø', 'Sleeving', 'Note'],
        r.segments.map(function (si, i) {
            var x = si.segment;
            return [i + 1, esc(r.byPoint[x.a].name), esc(r.byPoint[x.b].name), x.mm > 0 ? esc(layoutUnitText(x.mm)) : '', si.wires.length,
                si.wires.length ? esc(layoutDiameterText(si.bundle.mm)) : '', esc(hlSleevePart(x, si.fit)), esc(si.fit && si.fit.problem ? si.fit.problem : x.note || '')];
        })) + '<p class="pr-note">' + esc(layoutSummaryText(r, wires)) + '. The drawing is not to scale.</p>';
}

function renderLayout() {
    var el = $('layout');
    if (!state.model) { el.innerHTML = ''; return; }
    var head = '<div class="build-bar"><span class="hint" id="layout-summary"></span><span class="spacer"></span>' +
        '<button class="btn btn-small btn-secondary" id="layout-place-all" title="A point for every connector and splice that has none">Place every connector and splice</button>' +
        '<button class="btn btn-small btn-secondary" id="layout-add-point">Add branch point</button>';
    if (!hasLayout()) {
        el.innerHTML = head + '</div><p class="muted">No layout yet. Start with <strong>Place every connector and splice</strong>: each gets a point. Then add branches ' +
            'between the points (and branch points where bundles split), with the length of each. Every wire then gets its route and cut length, every branch its bundle diameter ' +
            'and the sleeving size that fits.</p>';
        $('count-layout').textContent = '';
        return;
    }
    var wires = buildWires(), r = state.layoutResult;
    el.innerHTML = head + '<button class="btn btn-small btn-secondary" id="layout-reset" title="Lay the drawing out again automatically">Re-arrange drawing</button>' +
        '<button class="btn btn-small btn-secondary" id="layout-svg">Download SVG</button></div>' +
        '<p class="hint">The drawing is not to scale. Drag a point to move it; click a branch to find it in the table.</p>' +
        '<div id="layout-drawing" class="diagram-wrap layout-drawing">' + hlDrawSvg(state.model, r, { selected: state.layoutSel }) + '</div>' +
        '<h3>Problems</h3>' + layoutProblemsHtml(r) +
        '<h3>Branches</h3>' + layoutBranchesHtml(r) +
        '<h3>Points</h3>' + layoutPointsHtml(r) + layoutEndsHtml(wires) +
        '<h3>Cut lengths and sleeving</h3>' + layoutSettingsHtml() + layoutDiametersHtml(wires);
    $('layout-summary').textContent = layoutSummaryText(r, wires);
    var bad = r.problems.filter(function (p) { return p.severity !== 'info'; }).length;
    $('count-layout').textContent = bad ? bad + ' to check' : r.segments.length;
}

function findSegment(id) { return state.model.layout.segments.filter(function (s) { return s.id === id; })[0]; }
function findPoint(id) { return state.model.layout.points.filter(function (p) { return p.id === id; })[0]; }

function layoutChanged() {
    setDirty(true);
    renderLayout();
    scheduleChecks();
}

$('layout').addEventListener('change', function (e) {
    var t = e.target, id;
    if (!state.model) return;
    hlEnsure(state.model);
    if ((id = t.getAttribute('data-seg-len'))) findSegment(id).mm = layoutMmFrom(t.value);
    else if ((id = t.getAttribute('data-seg-a'))) findSegment(id).a = t.value;
    else if ((id = t.getAttribute('data-seg-b'))) findSegment(id).b = t.value;
    else if ((id = t.getAttribute('data-seg-sleeve'))) {
        var sg = findSegment(id);
        sg.sleeve = { type: t.value === '__other' ? 'Sleeving' : t.value, size: '' };
    } else if ((id = t.getAttribute('data-seg-sleeve-type'))) findSegment(id).sleeve.type = harnessText(t.value) || 'Sleeving';
    else if ((id = t.getAttribute('data-seg-size'))) findSegment(id).sleeve.size = t.value;
    else if ((id = t.getAttribute('data-seg-size-text'))) findSegment(id).sleeve.size = harnessText(t.value);
    else if ((id = t.getAttribute('data-point-name'))) findPoint(id).name = harnessText(t.value) || findPoint(id).name;
    else if ((id = t.getAttribute('data-place-at'))) { if (!t.value) return; hlPlaceBlock(state.model, t.value, id); }
    else if ((id = t.getAttribute('data-end'))) { if (t.value) state.model.layout.ends[id] = t.value; else delete state.model.layout.ends[id]; }
    else if ((id = t.getAttribute('data-od'))) {
        var v = parseFloat(t.value);
        if (isFinite(v) && v > 0) state.model.layout.od[id] = v; else delete state.model.layout.od[id];
        state.layoutOdOpen = true;
    } else if ((id = t.getAttribute('data-layout-set'))) {
        var n = parseFloat(t.value);
        if (id === 'endMm' || id === 'roundMm') n = isFinite(n) && n > 0 ? n * HB_UNIT_MM[state.model.lengthUnit || 'mm'] : 0;
        if (isFinite(n) && n >= 0) state.model.layout.settings[id] = n; else delete state.model.layout.settings[id];
    } else if (t.id === 'layout-new-a') { state.layoutNewA = t.value; return; }
    else return;
    layoutChanged();
});

$('layout').addEventListener('click', function (e) {
    var b = e.target.closest('button'), id;
    if (!b || !state.model) return;
    if (b.id === 'layout-place-all') {
        var n = hlPlaceAll(state.model);
        setStatus(n ? 'Added ' + n + ' point' + (n === 1 ? '' : 's') + '. Now add the branches between them.' : 'Every connector and splice already has a point.');
        setTimeout(function () { setStatus(''); }, 4000);
    } else if (b.id === 'layout-add-point') hlAddPoint(state.model);
    else if (b.id === 'layout-all-ends') { state.layoutAllEnds = !state.layoutAllEnds; renderLayout(); return; }
    else if (b.id === 'layout-reset') state.model.layout.points.forEach(function (p) { delete p.x; delete p.y; });
    else if (b.id === 'layout-svg') { downloadFile(hlDrawSvg(state.model, state.layoutResult, {}), 'image/svg+xml', ' layout.svg'); return; }
    else if (b.id === 'layout-add-seg') {
        var a = $('layout-new-a').value, to = $('layout-new-b').value, mm = layoutMmFrom($('layout-new-len').value);
        if (!a) return;
        if (to === '__new') to = hlAddPoint(state.model).id;
        if (to === a) { showError('A branch needs two different points.'); return; }
        showError('');
        state.layoutNewA = to;
        var sg = hlAddSegment(state.model, a, to, mm);
        state.layoutSel = sg.id;
        // A point added by hand has no position; let the drawing place it.
        if (!findPoint(to).hasOwnProperty('x')) state.model.layout.points.forEach(function (p) { delete p.x; delete p.y; });
    } else if ((id = b.getAttribute('data-seg-del'))) hlRemoveSegment(state.model, id);
    else if ((id = b.getAttribute('data-point-del'))) {
        var p = findPoint(id), segs = state.model.layout.segments.filter(function (s) { return s.a === id || s.b === id; }).length;
        if (segs && !window.confirm('Remove ' + p.name + ' and its ' + segs + ' branch' + (segs === 1 ? '' : 'es') + '?')) return;
        hlRemovePoint(state.model, id);
    } else if ((id = b.getAttribute('data-unplace'))) hlPlaceBlock(state.model, id, '');
    else return;
    layoutChanged();
});

$('layout').addEventListener('toggle', function (e) {
    if (e.target.id === 'layout-od') state.layoutOdOpen = e.target.open;
}, true);

/** Dragging points in the drawing; a click on a branch selects its row. */
(function () {
    var drag = null;
    function svgPoint(svg, e) {
        var pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        return pt.matrixTransform(svg.getScreenCTM().inverse());
    }
    $('layout').addEventListener('pointerdown', function (e) {
        var node = e.target.closest && e.target.closest('[data-point]'), svg = node && node.ownerSVGElement;
        if (!node || !svg) return;
        e.preventDefault();
        var start = svgPoint(svg, e);
        drag = { id: node.getAttribute('data-point'), svg: svg, start: start, dx: 0, dy: 0, node: node };
        node.setPointerCapture && node.setPointerCapture(e.pointerId);
    });
    $('layout').addEventListener('pointermove', function (e) {
        if (!drag) return;
        var p = svgPoint(drag.svg, e);
        drag.dx = p.x - drag.start.x; drag.dy = p.y - drag.start.y;
        drag.node.setAttribute('transform', 'translate(' + drag.dx.toFixed(1) + ' ' + drag.dy.toFixed(1) + ')');
    });
    $('layout').addEventListener('pointerup', function () {
        if (!drag) return;
        var d = drag;
        drag = null;
        if (Math.abs(d.dx) < 2 && Math.abs(d.dy) < 2) { d.node.removeAttribute('transform'); return; }
        // Fix every point where it is now, so the automatic layout doesn't move the others.
        var pos = hlPositions(state.model);
        state.model.layout.points.forEach(function (p) {
            var at = pos[p.id] || { x: 0, y: 0 };
            p.x = Math.round(at.x + (p.id === d.id ? d.dx : 0));
            p.y = Math.round(at.y + (p.id === d.id ? d.dy : 0));
        });
        layoutChanged();
    });
    $('layout').addEventListener('click', function (e) {
        var seg = e.target.closest && e.target.closest('[data-segment]');
        if (!seg) return;
        state.layoutSel = seg.getAttribute('data-segment');
        renderLayout();
        var row = document.querySelector('[data-seg-row="' + state.layoutSel + '"]');
        if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
})();

// =========================================================================
// Continuity test sheet and wire marker labels (harness-test.js)
// =========================================================================

var TEST_OPTIONS_KEY = 'harnessTestOptions';
var TEST_ISOLATION = [['cables', 'conductors and shield of each cable'], ['supplyGround', 'supply and ground on sensor connectors'],
    ['neighbours', 'cavities next to each other']];

function testOptions() {
    var o = null;
    try { o = JSON.parse(localStorage.getItem(TEST_OPTIONS_KEY) || 'null'); } catch (e) { o = null; }
    return Object.assign({ cables: true, supplyGround: true, neighbours: true, labelFormat: 'circuit-far' }, o || {});
}

function saveTestOptions(o) {
    try { localStorage.setItem(TEST_OPTIONS_KEY, JSON.stringify(o)); } catch (e) { /* this visit only */ }
}

function testPlan(wires) {
    return harnessTestPlan(state.model, wires, harnessCables(state.model, wires).cables, testOptions());
}

function testPointHtml(p) {
    return esc((p.harnessName ? p.harnessName + ' · ' : '') + p.label);
}

/** The sheet's tables. forPdf: print tables with empty Reading / ✓ cells to write in. */
function testSheetHtml(plan, forPdf, note, system) {
    var blank = forPdf ? '&nbsp;' : '';
    function table(headers, rows, cls) {
        if (forPdf) return prTable(headers, rows, 'test-table ' + cls);
        return '<div class="table-scroll"><table class="event-table data-table test-table ' + cls + '"><thead><tr>' + headers.map(function (h) { return '<th>' + h + '</th>'; }).join('') +
            '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
    }
    var html = (note ? '<p class="pr-note pinout-source">' + esc(note) + '</p>' : '') +
        '<p class="' + (forPdf ? 'pr-note' : 'hint') + '">' + (system ? 'Test with every harness of the system plugged together and nothing else connected; circuits ' +
        'inside one harness are on that harness’s own sheet. ' : 'Test with nothing plugged into the harness. ') + '<strong>Continuity</strong>: meter on Ω, each pair should read close to ' +
        '0 Ω — a few tenths at most, more on long thin wires. <strong>Isolation</strong>: each pair should read open (OL); a reading means two circuits touch.</p>';
    html += '<h4>Continuity (' + plan.continuity.length + ')</h4>' + (plan.continuity.length ? table(['#', 'Probe 1', 'Probe 2', 'Circuit', 'Through', 'Circuit no.', 'Reading', '✓'],
        plan.continuity.map(function (s, i) {
            return ['C' + (i + 1), testPointHtml(s.from), testPointHtml(s.to), esc(s.net.name), esc(s.via.join(', ')), esc(s.circuits.join(' ')), blank, blank];
        }), 'test-continuity') : '<p class="muted">Nothing to measure: no circuit has two ends a probe can reach.</p>');
    if (plan.isolation.length || !forPdf) {
        html += '<h4>Isolation (' + plan.isolation.length + ')</h4>' + (plan.isolation.length ? table(['#', 'Probe 1', 'Probe 2', 'Circuits', 'Why', 'Reading', '✓'],
            plan.isolation.map(function (c, i) {
                return ['I' + (i + 1), testPointHtml(c.a), testPointHtml(c.b), esc(c.netA.name + ' / ' + c.netB.name), esc(c.reasons.join('; ')), blank, blank];
            }), 'test-isolation') : '<p class="muted">No isolation checks chosen.</p>');
    }
    if (plan.alone.length) {
        html += '<p class="' + (forPdf ? 'pr-note' : 'hint') + '">' + plan.alone.length + ' circuit' + (plan.alone.length === 1 ? ' has' : 's have') +
            ' one end in this harness and continue' + (plan.alone.length === 1 ? 's' : '') + ' in another (' +
            esc(plan.alone.slice(0, 8).map(function (a) { return a.point.label; }).join(', ') + (plan.alone.length > 8 ? '…' : '')) +
            '): measure them on the system’s test sheet.</p>';
    }
    return html;
}

function testSectionHtml(wires) {
    var o = testOptions(), plan = testPlan(wires);
    return '<p class="hint">Every circuit measured end to end, from one reference cavity (on the connector with the most wires) to each of its other ends, ' +
        'and the pairs of circuits that must not touch. Print it, write the readings in and tick each row.</p>' +
        '<div class="build-bar"><span class="hint">' + plan.counts.continuity + ' continuity and ' + plan.counts.isolation + ' isolation checks · Isolation:</span>' +
        TEST_ISOLATION.map(function (x) {
            return '<label class="hint"><input type="checkbox" data-test-opt="' + x[0] + '"' + (o[x[0]] ? ' checked' : '') + '> ' + esc(x[1]) + '</label>';
        }).join('') + '<span class="spacer"></span>' +
        '<button class="btn btn-small btn-secondary" id="test-print">Print test sheet</button>' +
        '<button class="btn btn-small btn-secondary" id="test-csv">Download test sheet (.csv)</button></div>' +
        '<details class="test-preview"><summary class="hint">Show the checks</summary>' + testSheetHtml(plan, false) + '</details>';
}

function labelSectionHtml(wires) {
    var o = testOptions(), cables = harnessCables(state.model, wires).cables, labels = harnessLabels(state.model, wires, cables, o.labelFormat);
    var noCircuit = wires.filter(function (w) { return !harnessText(harnessWireData(state.model, w.key).circuit); }).length;
    var sample = labels.filter(function (l) { return l.kind === 'wire' && l.circuit; })[0] || labels[0];
    return '<p class="hint">One marker for each end of each wire at a cavity, eyelet or loose end, and one for each cable where it ends at a connector. ' +
        'The .csv opens in label printer software (Brady Workstation, HellermannTyton TagPrint, Dymo ID): map its <em>Label</em> column to the text.</p>' +
        '<div class="build-bar"><label class="hint">Label text <select id="label-format" aria-label="Label text">' + HT_LABEL_FORMATS.map(function (f) {
            return '<option value="' + f[0] + '"' + (f[0] === o.labelFormat ? ' selected' : '') + '>' + esc(f[1]) + '</option>';
        }).join('') + '</select></label><span class="hint">' + labels.length + ' labels' + (sample ? ' · e.g. <strong>' + esc(sample.text) + '</strong> at ' + esc(sample.at) : '') +
        '</span><span class="spacer"></span><button class="btn btn-small btn-secondary" id="labels-csv">Download labels (.csv)</button></div>' +
        (noCircuit ? '<p class="hint">' + noCircuit + ' of ' + wires.length + ' wires have no circuit number, so their labels show only the far end. ' +
            '<strong>Number wires</strong> above gives them one.</p>' : '');
}

function testSheetSection(wires) {
    return { title: 'Continuity test sheet', html: testSheetHtml(testPlan(wires), true, pinoutSource()) };
}

function printTestSheet() {
    var name = $('name-input').value.trim() || state.name || 'Harness', sec = testSheetSection(buildWires());
    sec.title = '';
    return prPrint({ title: 'Test sheet — ' + name, meta: [['Harness', name], ['Revision', state.revision ? state.revision + (state.dirty ? ' + unsaved changes' : '') : 'not saved'],
                     ['Tested by', '________________'], ['Date', '________________']], sections: [sec], fileName: name + ' test sheet' });
}

/** The system's sheet: circuits that cross a join, between connectors that are not mated. */
function systemTestPlan() {
    return harnessSystemTestPlan(systemMembers(), systemMates().mates);
}

function printSystemTestSheet() {
    var plan = systemTestPlan();
    return prPrint({ title: 'Test sheet — ' + state.system.name, meta: [['System', state.system.name],
                     ['Harnesses', systemMembers().map(function (m) { return m.name; }).join(', ')], ['Tested by', '________________'], ['Date', '________________']],
                     sections: [{ title: '', html: testSheetHtml(plan, true, '', true) }], fileName: state.system.name + ' test sheet' });
}

$('pdf-dialog').addEventListener('close', function () {
    if ($('pdf-dialog').returnValue !== 'print') return;
    exportPdf().catch(function (err) { showError('Could not build the PDF: ' + err.message); });
});

// =========================================================================
// Pinout sheets (harness-pinout.js): one page per connector for the bench and for fault-finding
// =========================================================================

/** "Engine · revision 7" (+ unsaved), printed on every sheet so a sheet on the bench says which harness it belongs to. */
function pinoutSource() {
    var name = $('name-input').value.trim() || state.name || 'Harness';
    return name + (state.revision ? ' · revision ' + state.revision : ' · not saved') + (state.dirty ? ' (with unsaved changes)' : '');
}

/** A wire colour swatch (SVG, so it prints: the report theme clears backgrounds). */
function pinoutSwatch(look) {
    if (!look || !look.label) return '';
    return '<svg class="pinout-swatch" width="26" height="10" viewBox="0 0 26 10" aria-hidden="true"><rect x="0.5" y="0.5" width="25" height="9" rx="2" fill="' +
        esc(look.color) + '" stroke="#333"/>' + (look.stripe ? '<rect x="0.5" y="3.5" width="25" height="3" fill="' + esc(look.stripe) + '"/>' : '') + '</svg> ';
}

function pinoutToHtml(row) {
    if (row.empty) return '';
    if (!row.to.length) return '<span class="status-warning">no other end</span>';
    return row.to.map(function (e) {
        var text = esc(e.label) + (e.kind === 'outside' ? ' <span class="muted">(outside this harness)</span>' :
            e.kind === 'missing' ? ' <span class="status-warning">(not in this harness)</span>' : '');
        if (e.kind === 'splice' && e.others.length) text += '<br><span class="muted">joins ' + esc(e.others.join(', ')) + '</span>';
        return text;
    }).join('<br>');
}

/** One connector's sheet: header fields, pictures, then a row per cavity. */
function pinoutSheetHtml(block, rows, urls) {
    var fields = CONNECTOR_FIELDS.filter(function (f) { return f[0] !== 'id' && f[0] !== 'title' && f[0] !== 'sheet' && harnessText(block[f[0]]); });
    var noteHead = harnessPinColumns(block, HARNESS_PIN_FIELDS)[5];
    var withNote = rows.some(function (r) { return r.note; }), withChassis = rows.some(function (r) { return r.chassis; });
    function cableOf(r) { var c = state.cables && state.cables.byEndpoint[harnessEndpointName(block.id, r.cavity)]; return c ? c.name : ''; }
    var withCable = rows.some(cableOf);
    var wired = rows.filter(function (r) { return !r.empty; }).length;
    var html = '<p class="pr-note pinout-source">' + esc(pinoutSource()) + '</p>' +
        (block.title && block.title !== block.id ? '<p class="pinout-title">' + esc(block.title) + '</p>' : '') +
        (fields.length ? '<p class="pr-note">' + fields.map(function (f) { return '<strong>' + esc(f[1]) + ':</strong> ' + esc(block[f[0]]); }).join(' · ') + '</p>' : '');
    var pics = (block.images || []).filter(function (im) { return urls && urls[im.id]; });
    if (pics.length) {
        html += '<div class="pinout-pics">' + pics.map(function (im) {
            return '<figure><img src="' + esc(urls[im.id]) + '" alt="">' + (im.caption ? '<figcaption>' + esc(im.caption) + '</figcaption>' : '') + '</figure>';
        }).join('') + '</div>';
    }
    var headers = ['Cavity', 'Function'].concat(withNote ? [esc(noteHead)] : [], ['Wire', 'Wire part number', 'Terminal', 'Goes to'], withChassis ? [esc(HARNESS_CHASSIS_COLUMN)] : [],
        withCable ? [esc(HARNESS_CABLE_COLUMN)] : []);
    html += prTable(headers, rows.map(function (r) {
        var cells = ['<strong>' + esc(r.cavity) + '</strong>', r.empty ? '<span class="muted">' + esc(r.function || 'Empty') + '</span>' : esc(r.function)];
        if (withNote) cells.push(esc(r.note));
        cells.push(r.empty ? '<span class="muted">' + esc(r.wire || r.wirePn || 'no wire') + '</span>' : pinoutSwatch(r.look) + esc(r.wire),
                   r.empty ? '' : '<span class="pinout-part">' + esc(r.wirePn) + '</span>', '<span class="pinout-part">' + esc(r.terminal) + '</span>', pinoutToHtml(r));
        if (withChassis) cells.push(esc(r.chassis));
        if (withCable) cells.push(esc(cableOf(r)));
        return cells;
    }), 'pinout-table');
    return html + '<p class="pr-note">' + rows.length + ' cavit' + (rows.length === 1 ? 'y' : 'ies') + ', ' + wired + ' wired.</p>';
}

/** The splices on one sheet: each splice and the ends it joins, a row per end (the splice's cells span its rows). */
function pinoutSplicesHtml(splices) {
    return '<p class="pr-note pinout-source">' + esc(pinoutSource()) + '</p><table class="pr-table pinout-table pinout-splices"><thead><tr><th>Splice</th>' +
        '<th>Type</th><th>Joins</th><th>Wire</th><th>Function</th></tr></thead>' + splices.map(function (s) {
        var ends = s.ends.length ? s.ends : [{ label: '', wire: '', function: '' }];
        return '<tbody>' + ends.map(function (e, i) {
            var head = i ? '' : '<td rowspan="' + ends.length + '"><strong>' + esc(s.id) + '</strong>' + (s.notes ? '<br><span class="muted">' + esc(s.notes) + '</span>' : '') +
                '</td><td rowspan="' + ends.length + '">' + esc(s.type) + (s.boot ? '<br><span class="muted">Boot ' + esc(s.boot) + '</span>' : '') + '</td>';
            return '<tr>' + head + '<td>' + (esc(e.label) || '<span class="status-warning">no ends</span>') + '</td><td>' + esc(e.wire) + '</td><td>' +
                esc(e.function) + '</td></tr>';
        }).join('') + '</tbody>';
    }).join('') + '</table>';
}

/** Report sections: a sheet per connector (each on its own page) and, when withSplices, a splice sheet. urls: { blockId: { imageId: url } }. */
function pinoutSections(connectors, urls, withSplices) {
    var wires = harnessCutList(state.model), pins = harnessPinouts(state.model, wires);
    var out = connectors.map(function (c) {
        return { title: 'Pinout — ' + c.id, html: pinoutSheetHtml(c, pins[c.id] || [], urls[c.id]), newPage: true };
    });
    if (withSplices && state.model.splices.length) out.push({ title: 'Splices', html: pinoutSplicesHtml(harnessSpliceSheet(state.model, wires)), newPage: true });
    return out;
}

/** Print pinout sheets of some connectors on their own (the connector editor's Pinout sheet button). */
function printPinouts(connectors) {
    return Promise.all(connectors.map(pdfImageUrls)).then(function (list) {
        var urls = {};
        connectors.forEach(function (c, i) { urls[c.id] = list[i]; });
        var sections = pinoutSections(connectors, urls, false);
        sections[0].newPage = false;
        if (connectors.length === 1) sections[0].title = '';   // the report title already names it
        var name = $('name-input').value.trim() || state.name || 'Harness';
        return prPrint({ title: connectors.length === 1 ? 'Pinout — ' + connectors[0].id : 'Pinout sheets — ' + name,
                         meta: [['Harness', name], ['Revision', state.revision ? state.revision + (state.dirty ? ' + unsaved changes' : '') : 'not saved']],
                         sections: sections, fileName: name + ' ' + (connectors.length === 1 ? connectors[0].id : '') + ' pinout' });
    });
}

// =========================================================================
// Revisions: compare two saved revisions, or one with what is open now (harness-diff.js)
// =========================================================================

function revisionLabel(rev) {
    if (rev === 'open') return state.revision ? 'what’s open now (revision ' + state.revision + (state.dirty ? ' + unsaved changes' : '') + ')' : 'what’s open now';
    var r = state.revisions.filter(function (x) { return x.revision === rev; })[0];
    return 'revision ' + rev + (r ? ' (' + new Date(r.saved).toLocaleString() + (r.note ? ' — ' + r.note : '') + ')' : '');
}

function revisionModel(rev) {
    if (rev === 'open') return Promise.resolve(state.model);
    var key = state.id + '|' + rev;
    if (state.revCache[key]) return Promise.resolve(state.revCache[key]);
    return hsLoad(state.id, rev).then(function (h) { return (state.revCache[key] = harnessUpgrade(h.data)); });
}

/** The default pair: unsaved changes against their revision, else the viewed revision against the one before it. */
function revisionDefaults() {
    var older = state.revisions.map(function (r) { return r.revision; }).filter(function (n) { return n < state.revision; });
    if (state.dirty || !older.length) return { from: state.revision, to: 'open' };
    return { from: Math.max.apply(null, older), to: 'open' };
}

function renderRevisions() {
    var el = $('revisions');
    if (!state.model) { el.innerHTML = ''; return; }
    if (!state.id || !state.revisions.length) {
        el.innerHTML = '<p class="muted">This harness isn’t saved yet. Every save is a revision; once there is one, you can compare it with later ones or with your unsaved changes.</p>';
        return;
    }
    var cur = state.compare || revisionDefaults();
    var opts = function (list, sel) {
        return list.map(function (v) { return '<option value="' + v + '"' + (String(v) === String(sel) ? ' selected' : '') + '>' + esc(revisionLabel(v)) + '</option>'; }).join('');
    };
    var revs = state.revisions.map(function (r) { return r.revision; });
    el.innerHTML = '<div class="compare-row"><label for="rev-from">Compare</label><select id="rev-from" aria-label="Compare from">' + opts(revs, cur.from) +
        '</select><label for="rev-to">with</label><select id="rev-to" aria-label="Compare with">' + opts(['open'].concat(revs), cur.to) + '</select></div>' +
        '<div id="rev-result"><p class="muted">Comparing…</p></div>';
    compareRevisions(cur.from, cur.to);
}

function compareRevisions(from, to) {
    state.compare = { from: from, to: to, diff: null, fromLabel: revisionLabel(from), toLabel: revisionLabel(to) };
    var want = state.compare;
    Promise.all([revisionModel(from), revisionModel(to)]).then(function (models) {
        if (state.compare !== want) return;
        want.diff = harnessDiff(models[0], models[1]);
        if ($('rev-result')) $('rev-result').innerHTML = revisionsDiffHtml(false);
    }).catch(function (err) {
        if ($('rev-result')) $('rev-result').innerHTML = '<p class="status-error">Could not load the revision: ' + esc(err.message) + '</p>';
    });
}

function revValue(v) { return v === '' ? '<span class="muted">(blank)</span>' : esc(v); }

function revChangesHtml(changes) {
    return changes.map(function (c) {
        return '<strong>' + esc(c.label) + ':</strong> <span class="change-from">' + revValue(c.before) + '</span> → <span class="change-to">' + revValue(c.after) + '</span>';
    }).join('<br>');
}

/** A cavity or splice wire as one line: function · wire → where it goes. */
function revRecordText(rec, isConnector) {
    var parts = [harnessText(rec.function), harnessText(rec.wire)].filter(Boolean).join(' · ');
    var dest = harnessText(isConnector ? rec.remote : '');
    return esc(parts || '(no wire)') + (dest && !HARNESS_NO_REMOTE.test(dest) ? ' → ' + esc(dest) : '');
}

function revBlockHtml(e, isConnector, forPdf) {
    var kind = isConnector ? 'connectors' : 'splices', recs = isConnector ? e.after.pins : e.after.wires;
    var live = !forPdf && state.compare.to === 'open';
    var name = live ? '<button class="link-btn" data-rev-goto="' + kind + '|' + esc(e.id) + '|">' + esc(e.id) + '</button>' : esc(e.id);
    var html = '<div class="change-item"><h3>' + name + (e.renamedFrom ? ' <span class="param-kind">renamed from ' + esc(e.renamedFrom) + '</span>' : '') + '</h3>';
    if (e.fields.length) html += '<p class="change-note">' + revChangesHtml(e.fields) + '</p>';
    var pics = [e.images.added && e.images.added + ' picture' + (e.images.added === 1 ? '' : 's') + ' added',
                e.images.removed && e.images.removed + ' picture' + (e.images.removed === 1 ? '' : 's') + ' removed'].filter(Boolean);
    if (pics.length) html += '<p class="change-note">' + esc(pics.join(', ')) + '</p>';
    if (e.rows.length) {
        var order = { removed: 0, changed: 1, added: 2 };
        var rows = e.rows.slice().sort(function (a, b) {
            return a.key.localeCompare(b.key, undefined, { numeric: true }) || order[a.kind] - order[b.kind];
        });
        html += prTable([isConnector ? 'Cavity' : 'End', 'Change', 'Details'], rows.map(function (r) {
            var key = esc(r.key), idx = r.after ? recs.indexOf(r.after) : -1;
            if (live && idx >= 0) key = '<button class="link-btn" data-rev-goto="' + kind + '|' + esc(e.id) + '|' + idx + '">' + key + '</button>';
            var what = r.kind === 'added' ? '<span class="change-to">Added</span>' : r.kind === 'removed' ? '<span class="change-from">Removed</span>'
                : r.rewired ? '<span class="status-warning">Rewired</span>' : 'Changed';
            var details = r.kind === 'changed' ? revChangesHtml(r.fields) : revRecordText(r.after || r.before, isConnector);
            return [key, what, details];
        }), 'rev-table');
    }
    return html + '</div>';
}

function revAddedRemovedHtml(list, isConnector, added) {
    return list.map(function (b) {
        var n = isConnector ? b.pins.filter(harnessHasWire).length : b.wires.length;
        var detail = [isConnector ? harnessText(b.title) !== b.id ? harnessText(b.title) : '' : harnessText(b.type),
            isConnector ? harnessText(b.connector) : '', n + (isConnector ? ' wired cavit' + (n === 1 ? 'y' : 'ies') : ' wire' + (n === 1 ? '' : 's'))].filter(Boolean);
        return '<div class="change-item ' + (added ? 'change-added' : 'change-removed') + '"><h3>' + esc(b.id) + ' <span class="param-kind">' +
            (added ? 'added' : 'removed') + '</span></h3><p class="change-note">' + esc(detail.join(' · ')) + '</p></div>';
    }).join('');
}

function revisionsDiffHtml(forPdf) {
    var d = state.compare.diff;
    var html = '<p class="change-summary">' + (forPdf ? '' : '<strong>' + esc(state.compare.fromLabel) + '</strong> → <strong>' + esc(state.compare.toLabel) + '</strong>: ') +
        esc(harnessDiffSummary(d)) + '</p>';
    if (d.same) return html;
    var follow = d.counts.followRename;
    if (follow) html += '<p class="hint">' + follow + ' connection' + (follow === 1 ? '' : 's') + ' only changed to follow a rename; they aren’t listed.</p>';
    [[true, 'Connectors', d.connectors], [false, 'Splices', d.splices]].forEach(function (g) {
        var x = g[2];
        if (!x.added.length && !x.removed.length && !x.changed.length) return;
        html += '<h3>' + g[1] + '</h3>' + revAddedRemovedHtml(x.removed, g[0], false) + revAddedRemovedHtml(x.added, g[0], true) +
            x.changed.map(function (e) { return revBlockHtml(e, g[0], forPdf); }).join('');
    });
    if (d.wireData && d.wireData.length) {
        var blank = function (v) { return v === '' ? '<span class="muted">none</span>' : esc(v); };
        html += '<h3>Circuits, loads and protection</h3>' + prTable(['Wire', 'Value', 'Before', 'After'], d.wireData.map(function (x) {
            return [esc(x.key.split('||').filter(function (p) { return p.charAt(0) !== '~'; }).map(function (p) { return p.replace(/#\d+$/, ''); }).join(' — ')),
                esc(x.label), blank(x.before), blank(x.after)];
        }), 'rev-table');
    }
    if (d.layout && d.layout.length) {
        var lu = state.model.lengthUnit || 'mm';
        var lv = function (v) {
            if (v === '' || v === null || v === undefined) return '<span class="muted">none</span>';
            return typeof v === 'number' ? esc(Math.round(v / HB_UNIT_MM[lu] * 1000) / 1000 + ' ' + lu) : esc(v);
        };
        html += '<h3>Layout</h3>' + prTable(['What', 'Before', 'After'], d.layout.map(function (x) {
            // Items ending in a unit, "(mm)" or "(%)", are shown as stored; branch lengths in the harness's unit.
            var raw = /\((mm|%)\)$/.test(x.item);
            return [esc(x.item), raw ? esc(x.before) || '<span class="muted">none</span>' : lv(x.before), raw ? esc(x.after) || '<span class="muted">none</span>' : lv(x.after)];
        }), 'rev-table');
    }
    if (d.lengths.length) {
        var unit = state.model.lengthUnit || 'mm';
        var shown = function (mm) { return mm === null ? '<span class="muted">none</span>' : esc(Math.round(mm / HB_UNIT_MM[unit] * 1000) / 1000 + ' ' + unit); };
        html += '<h3>Wire lengths</h3>' + prTable(['Wire', 'Before', 'After'], d.lengths.map(function (l) {
            return [esc(l.key.split('||').filter(function (p) { return p.charAt(0) !== '~'; }).map(function (p) { return p.replace(/#\d+$/, ''); }).join(' — ')), shown(l.before), shown(l.after)];
        }), 'rev-table');
    }
    return html;
}

$('revisions').addEventListener('change', function (e) {
    if (e.target.id !== 'rev-from' && e.target.id !== 'rev-to') return;
    var from = parseInt($('rev-from').value, 10), to = $('rev-to').value === 'open' ? 'open' : parseInt($('rev-to').value, 10);
    $('rev-result').innerHTML = '<p class="muted">Comparing…</p>';
    compareRevisions(from, to);
});
$('revisions').addEventListener('click', function (e) {
    var b = e.target.closest('[data-rev-goto]');
    if (!b) return;
    var p = b.getAttribute('data-rev-goto').split('|');
    gotoRow(p[0], p[1], p[2] === '' ? null : parseInt(p[2], 10));
});

// =========================================================================
// CAN networks of the system (harness-can.js), saved with the system
// =========================================================================

function canNetworks() {
    if (!state.system) return [];
    if (!state.system.canNetworks) state.system.canNetworks = [];
    return state.system.canNetworks;
}

function canFindNet(id) { return canNetworks().filter(function (n) { return n.id === id; })[0] || null; }

function canList(net, kind) {
    return kind === 'hub' ? net.hubs : kind === 'device' ? net.devices : kind === 'feed' ? canFeeds(net) : net.terminators;
}

var canSaveTimer = null;

/** Save the system soon (typing) or now. */
function canSave(soon) {
    clearTimeout(canSaveTimer);
    var sys = state.system;
    if (!sys) return;
    canSaveTimer = setTimeout(function () {
        hsSaveSystem(sys.id, sys).catch(function (err) { showError('Could not save the CAN networks: ' + err.message); });
    }, soon ? 600 : 0);
}

function canCountText() {
    var n = canNetworks().length;
    return n ? String(n) : '';
}

function canChecksHtml(net) {
    var checks = canNetworkChecks(net, systemMembers(), canNetworks());
    return checks.length ? '<ul class="can-checks">' + checks.map(function (c) {
        return '<li>' + markerHtml([c]) + ' <strong>' + esc(c.where) + '</strong> — ' + esc(c.message) + '</li>';
    }).join('') + '</ul>' : '<p class="ok-banner">Two terminations, one speed, everything connected.</p>';
}

function canInput(net, kind, item, field, attrs) {
    return '<input type="text" class="text-input can-input can-' + field + '" data-net="' + esc(net.id) + '" data-kind="' + kind + '"' +
        (item ? ' data-id="' + esc(item.id) + '"' : '') + ' data-field="' + field + '" value="' + esc((item || net)[field]) + '"' + (attrs || '') + '>';
}

function canHubSelect(net, kind, item) {
    return '<select class="can-input" data-net="' + esc(net.id) + '" data-kind="' + kind + '" data-id="' + esc(item.id) + '" data-field="hub" ' +
        'aria-label="Hub for ' + esc(item.name) + '"><option value="">Not connected</option>' + net.hubs.map(function (h) {
            return '<option value="' + esc(h.id) + '"' + (h.id === item.hub ? ' selected' : '') + '>' + esc(h.name || '(no name)') + '</option>';
        }).join('') + '</select>';
}

/** Where a power feed goes in: a hub or a device. */
function canFeedSelect(net, feed) {
    function opt(value, label) { return '<option value="' + esc(value) + '"' + (feed.to === value ? ' selected' : '') + '>' + esc(label || '(no name)') + '</option>'; }
    return '<select class="can-input" data-net="' + esc(net.id) + '" data-kind="feed" data-id="' + esc(feed.id) + '" data-field="to" ' +
        'aria-label="Where ' + esc(feed.name) + ' feeds in"><option value="">Not connected</option>' +
        (net.hubs.length ? '<optgroup label="Hubs">' + net.hubs.map(function (h) { return opt('hub:' + h.id, h.name); }).join('') + '</optgroup>' : '') +
        (net.devices.length ? '<optgroup label="Devices">' + net.devices.map(function (d) { return opt('device:' + d.id, d.name); }).join('') + '</optgroup>' : '') +
        '</select>';
}

function canCheckbox(net, kind, item, field, label) {
    return '<label class="check-label"><input type="checkbox" class="can-input" data-net="' + esc(net.id) + '" data-kind="' + kind + '" data-id="' +
        esc(item.id) + '" data-field="' + field + '"' + (item[field] ? ' checked' : '') + '> ' + label + '</label>';
}

function canRemoveBtn(net, kind, item) {
    return '<button class="btn btn-small btn-danger" data-can-action="remove" data-net="' + esc(net.id) + '" data-kind="' + kind + '" data-id="' +
        esc(item.id) + '" aria-label="Remove ' + esc(item.name) + '">&times;</button>';
}

/** The Type cell of a hub: plain hub or a CANisolator side, and for an isolator its onboard termination and its other side. */
function canHubTypeHtml(net, h) {
    var iso = canIsIsolator(h), side = iso ? canIsolatorSide(h) : null, v = iso ? 'isolator:' + side.key : '';
    function attrs(field, label) {
        return ' class="can-input" data-net="' + esc(net.id) + '" data-kind="hub" data-id="' + esc(h.id) + '" data-field="' + field + '" aria-label="' + esc(label) + '"';
    }
    var html = '<select' + attrs('type', 'Type of ' + (h.name || 'hub')) + '>' + [['', 'Plain hub'], ['isolator:A', 'CANisolator · 1A side'],
        ['isolator:B', 'CANisolator · 1B–5B side']].map(function (o) {
            return '<option value="' + o[0] + '"' + (o[0] === v ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
        }).join('') + '</select>';
    if (!iso) return html;
    var b = canBridge(h, canNetworks()), cur = b ? b.net.id + '|' + b.hub.id : '';
    // The other side: a hub in this network (the network is then split into two bus segments) or in another one.
    var other = '<option value="">Other side: not set</option>', opposite = side.key === 'A' ? '1B–5B' : '1A';
    [net].concat(canNetworks().filter(function (n) { return n !== net; })).forEach(function (n) {
        other += '<optgroup label="' + esc(n === net ? 'This network (' + (n.name || 'CAN') + ')' : n.name || 'CAN') + '">' +
            '<option value="new|' + esc(n.id) + '">New ' + opposite + ' hub' + (n === net ? ' in this network' : ' in ' + esc(n.name || 'CAN')) + '</option>' +
            n.hubs.filter(function (oh) { return oh !== h; }).map(function (oh) {
                var val = n.id + '|' + oh.id;
                return '<option value="' + esc(val) + '"' + (val === cur ? ' selected' : '') + '>' + esc((oh.name || '(no name)') +
                    (canIsIsolator(oh) ? ' (' + canIsolatorSide(oh).label + ')' : '')) + '</option>';
            }).join('') + '</optgroup>';
    });
    return html + ' <label class="check-label"><input type="checkbox"' + attrs('termination', 'Onboard 120 Ω termination') + (h.termination ? ' checked' : '') +
        '> Onboard 120 Ω on</label><br>' +
        '<select' + attrs('bridge', 'Other side of the CANisolator') + '>' + other + '</select>' +
        (b ? '<div class="hint" title="All six ports share +12 V and ground: power fed into either side reaches both">+12 V / GND shared with the other side</div>' : '');
}

/** A connection into a hub (from canHubConnections) as a key for the page: "device:<id>", "link:<other hub>", "xpower:<net>|<hub>". */
function canConnKey(c) {
    return c.kind === 'link' ? 'link:' + (c.item.a === c.hub ? c.item.b : c.item.a) : c.kind === 'xpower' ? 'xpower:' + c.item.net + '|' + c.item.to : c.kind + ':' + c.item.id;
}

/** The port a connection uses on its hub, as a select (nothing when the hub has no ports labelled). */
function canPortSelect(net, hubId, key) {
    var hub = canHub(net, hubId), ports = canHubPorts(hub);
    if (!ports.length) return '';
    var conns = canHubConnections(net, hubId, canNetworks()), me = conns.filter(function (c) { return canConnKey(c) === key; })[0];
    if (!me) return '';
    var opts = ports.map(function (p) {
        var on = conns.filter(function (c) { return c !== me && c.port === p.id; }).map(function (c) { return c.name; });
        var suffix = on.length ? ' · ' + hdClip(on.join(', '), 24) : '';   // what else is on it, kept short
        return '<option value="' + esc(p.id) + '" data-port-opt="' + esc(p.id) + '" data-suffix="' + esc(suffix) + '"' + (p.id === me.port ? ' selected' : '') + '>' +
            esc((p.label || '(no label)') + suffix) + '</option>';
    }).join('');
    if (me.port && !canPort(hub, me.port)) opts += '<option value="' + esc(me.port) + '" selected>(port removed)</option>';
    return ' <select class="can-port-input" data-net="' + esc(net.id) + '" data-hub="' + esc(hubId) + '" data-conn="' + esc(key) + '" aria-label="Port on ' +
        esc(hub.name || 'hub') + '" title="' + esc(me.port && canPort(hub, me.port) ? 'Port ' + canPort(hub, me.port).label + ' on ' + (hub.name || 'hub') : 'Port on ' + (hub.name || 'hub')) + '"><option value="">No port</option>' + opts + '</select>';
}

/** The Ports cell of a hub: each port's label and what is on it; add and remove ports (a CANisolator's are fixed). */
function canPortsHtml(net, h) {
    var iso = canIsIsolator(h), map = canPortMap(net, h, canNetworks()), ports = canHubPorts(h);
    var html = ports.map(function (p) {
        var on = map[p.id] || [];
        return '<div class="can-port-row"><input type="text" class="text-input can-input can-port-label" data-net="' + esc(net.id) + '" data-kind="hub" data-id="' +
            esc(h.id) + '" data-field="portlabel" data-port="' + esc(p.id) + '" value="' + esc(p.label) + '" aria-label="Port label">' +
            '<span class="' + (on.length > 1 ? 'can-ports-over' : on.length ? '' : 'muted') + '">' + esc(on.length ? on.map(function (c) { return c.name; }).join(', ') : 'free') + '</span>' +
            (iso ? '' : '<button class="link-btn" data-can-action="remove-port" data-net="' + esc(net.id) + '" data-id="' + esc(h.id) + '" data-port="' + esc(p.id) +
                '" aria-label="Remove port ' + esc(p.label) + '">&times;</button>') + '</div>';
    }).join('');
    if (ports.length && map[''].length) html += '<div class="hint">Not on a port: ' + esc(map[''].map(function (c) { return c.name; }).join(', ')) + '</div>';
    if (!ports.length) html += '<span class="muted">No ports labelled</span> ';
    return html + (iso ? '' : '<button class="btn btn-small btn-secondary" data-can-action="add-port" data-net="' + esc(net.id) + '" data-id="' + esc(h.id) + '">Add port</button>');
}

/** "CAN 2 · Rear hub" for a power link to another network. */
function canPowerLinkName(l) {
    var o = canFindNet(l.net), h = o ? canHub(o, l.to) : null;
    return h ? (o.name || 'CAN') + ' · ' + (h.name || '(no name)') : '(removed)';
}

/** The Pins cell: what is linked, and a button to show the pin pickers. */
function canPinsButton(net, kind, item) {
    var linked = canPinRoles(item, kind === 'feed').map(function (r) {
        var ref = (item.pins || {})[r];
        return ref && ref.cavity ? CAN_PIN_SHORT[r] + ' ' + canPinText(ref) : '';
    }).filter(Boolean);
    return '<button class="btn btn-small btn-secondary can-pins-btn" data-can-action="pins" data-net="' + esc(net.id) + '" data-id="' + esc(item.id) + '"' +
        ' aria-expanded="' + (state.canPinsOpen[item.id] ? 'true' : 'false') + '" title="' + esc(linked.length ? linked.join(', ') : 'Link this connection to harness pins') + '">' +
        esc(linked.length ? linked.join(' · ') : 'Link pins') + '</button>';
}

/** Connectors of every harness in the system, by harness, as select options (value = JSON [harnessId, connectorId]). */
function canConnectorOptions(ref) {
    var value = ref ? JSON.stringify([ref.harness, ref.connector]) : '', found = false;
    var html = systemMembers().slice().sort(byName).map(function (m) {
        return '<optgroup label="' + esc(m.name) + '">' + m.model.connectors.slice().sort(byName).map(function (c) {
            var v = JSON.stringify([m.id, c.id]);
            if (v === value) found = true;
            return '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(c.id + (c.title && c.title !== c.id ? ' — ' + c.title : '')) + '</option>';
        }).join('') + '</optgroup>';
    }).join('');
    // A link to a connector that is gone stays visible until it is changed.
    if (ref && !found) html = '<option value="' + esc(value) + '" selected>' + esc(canPinText({ connector: ref.connector }) + ' (not found)') + '</option>' + html;
    return '<option value="">Not linked</option>' + html;
}

/** The pin pickers under a device or feed row: one line per wire. */
function canPinsHtml(net, kind, item, colspan) {
    var members = systemMembers();
    function attrs(role, part) {
        return ' class="can-pin-input" data-net="' + esc(net.id) + '" data-kind="' + kind + '" data-id="' + esc(item.id) + '" data-role="' + role +
            '" data-part="' + part + '"';
    }
    var rows = canPinRoles(item, kind === 'feed').map(function (role) {
        var ref = (item.pins || {})[role], f = ref ? canFindPin(members, ref) : null, pins = f && f.connector ? f.connector.pins : [];
        var cav = ref ? String(ref.cavity || '').trim().toLowerCase() : '';
        var pinSel = '<select' + attrs(role, 'cavity') + (f && f.connector ? '' : ' disabled') + ' aria-label="' + esc(CAN_PIN_LABELS[role] + ' pin') + '">' +
            '<option value="">' + (f && f.connector ? 'Pick a pin' : '—') + '</option>' + pins.map(function (p) {
                var fn = harnessText(p.function);
                return '<option value="' + esc(p.cavity) + '"' + (String(p.cavity).trim().toLowerCase() === cav ? ' selected' : '') + '>' +
                    esc(p.cavity + (fn ? ' — ' + hdClip(fn, 34) : '')) + '</option>';
            }).join('') + (ref && ref.cavity && !(f && f.pin) ? '<option value="' + esc(ref.cavity) + '" selected>' + esc(ref.cavity + ' (not found)') + '</option>' : '') + '</select>';
        var pin = f && f.pin;
        return '<tr><td><span class="can-swatch can-swatch-' + role + '"></span>' + esc(CAN_PIN_LABELS[role]) + '</td>' +
            '<td><select' + attrs(role, 'connector') + ' aria-label="' + esc(CAN_PIN_LABELS[role] + ' connector') + '">' + canConnectorOptions(ref) + '</select></td>' +
            '<td>' + pinSel + '</td><td class="hint">' + esc(pin ? harnessText(pin.function) : '') + '</td><td class="hint">' + esc(pin ? harnessText(pin.wire) : '') + '</td>' +
            '<td class="actions">' + (pin ? '<button class="link-btn" data-can-action="goto-pin" data-net="' + esc(net.id) + '" data-key="' +
                esc(ref.harness + '|' + harnessEndpointName(ref.connector, pin.cavity)) + '" title="Go to this pin" aria-label="Go to ' +
                esc(canPinText(ref)) + '">&rarr;</button>' : '') + '</td></tr>';
    }).join('');
    return '<tr class="can-pins-row"><td colspan="' + colspan + '"><table class="can-pin-table"><thead><tr><th>Wire</th><th>Connector</th><th>Pin</th>' +
        '<th>Function</th><th>Wire</th><th><span class="sr-only">Go</span></th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<p class="hint">Pick the connector and the pins are filled in from their functions ("CAN 1 High", "CAN 1 Low", …) where that is clear.</p></td></tr>';
}

/** Show a device or feed in the CAN tab with its pin links open. */
function canShowItem(id) {
    state.canPinsOpen[id] = true;
    selectTab('can');
    canFocus(id);
}

function canNetworkHtml(net) {
    var html = '<section class="system-section can-network" data-net-section="' + esc(net.id) + '"><div class="can-head">' +
        '<label>Network ' + canInput(net, 'net', null, 'name', ' aria-label="Network name"') + '</label>' +
        '<label>Speed ' + canInput(net, 'net', null, 'bitrate', ' list="can-bitrates" placeholder="kbit/s" aria-label="Network speed (kbit/s)"') + ' kbit/s</label>' +
        '<label class="can-notes">Notes ' + canInput(net, 'net', null, 'notes', ' aria-label="Network notes"') + '</label>' +
        '<button class="btn btn-small btn-secondary" data-can-action="diagram" data-net="' + esc(net.id) + '">Diagram</button>' +
        '<button class="btn btn-small btn-danger" data-can-action="delete-network" data-net="' + esc(net.id) + '">Delete network</button></div>' +
        '<div class="can-checks-wrap" id="can-checks-' + esc(net.id) + '">' + canChecksHtml(net) + '</div>';

    html += '<h4>Devices</h4>' + (net.devices.length ? '<div class="table-scroll"><table class="event-table data-table can-table"><thead><tr>' +
        '<th>Device</th><th>Hub</th><th>Termination</th><th title="Powered through its CAN connection (+12 V and ground in the CAN cable)">Power</th>' +
        '<th>Speed (kbit/s)</th><th>Pins</th><th>Notes</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        net.devices.map(function (d) {
            return '<tr><td>' + canInput(net, 'device', d, 'name', ' aria-label="Device name"') + '</td><td class="can-hub-cell">' + canHubSelect(net, 'device', d) +
                canPortSelect(net, d.hub, 'device:' + d.id) + '</td>' +
                '<td>' + canCheckbox(net, 'device', d, 'termination', '120 Ω on') + '</td>' +
                '<td>' + canCheckbox(net, 'device', d, 'power', 'From CAN') + '</td>' +
                '<td>' + canInput(net, 'device', d, 'bitrate', ' list="can-bitrates" placeholder="' + esc(net.bitrate ? 'network' : 'kbit/s') +
                    '" aria-label="Device speed (kbit/s)"') + '</td><td>' + canPinsButton(net, 'device', d) + '</td>' +
                '<td>' + canInput(net, 'device', d, 'notes', ' aria-label="Device notes"') + '</td><td class="actions">' + canRemoveBtn(net, 'device', d) + '</td></tr>' +
                (state.canPinsOpen[d.id] ? canPinsHtml(net, 'device', d, 8) : '');
        }).join('') + '</tbody></table></div>' : '<p class="muted">No devices yet.</p>') +
        '<button class="btn btn-small btn-secondary" data-can-action="add-device" data-net="' + esc(net.id) + '">Add device</button>';

    html += '<h4>Hubs</h4>' + (net.hubs.length ? '<div class="table-scroll"><table class="event-table data-table can-table"><thead><tr>' +
        '<th>Hub</th><th title="A CANisolator joins two buses: its 1A side in one network, its 1B–5B side in another. Frames cross only through its routes; each side has its own switchable 120 Ω termination.">Type</th>' +
        '<th title="The labels on the hub\'s ports and what is plugged into each. Pick each connection\'s port next to its hub.">Ports</th>' +
        '<th title="CAN: CAN-H/CAN-L between the hubs. Power: +12 V and ground between them.">Connects to hubs</th>' +
        '<th title="Power hubs that split the data buses: power shared with a hub of another network, with no CAN between them">Power shared with other networks</th>' +
        '<th>Notes</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        net.hubs.map(function (h) {
            var others = net.hubs.filter(function (o) { return o !== h; });
            function tick(o, field, on, label) {
                return '<label class="check-label"><input type="checkbox" class="can-input" data-net="' + esc(net.id) + '" data-kind="hub" data-id="' +
                    esc(h.id) + '" data-field="' + field + '" data-other="' + esc(o.id) + '"' + (on ? ' checked' : '') + '> ' + label + '</label>';
            }
            var away = [];
            canNetworks().forEach(function (n) {
                if (n === net) return;
                n.hubs.forEach(function (oh) {
                    if (h.bridge && h.bridge.net === n.id && h.bridge.hub === oh.id) return;   // the CANisolator's other side shares power already
                    away.push('<label class="check-label can-link"><input type="checkbox" class="can-input" data-net="' + esc(net.id) + '" data-kind="hub" data-id="' +
                        esc(h.id) + '" data-field="xpower" data-other-net="' + esc(n.id) + '" data-other="' + esc(oh.id) + '"' +
                        (canPowerLinked(net, h.id, n, oh.id) ? ' checked' : '') + '> ' + esc((n.name || 'CAN') + ' · ' + (oh.name || '(no name)')) + '</label>' +
                        (canPowerLinked(net, h.id, n, oh.id) ? canPortSelect(net, h.id, 'xpower:' + n.id + '|' + oh.id) : ''));
                });
            });
            return '<tr><td>' + canInput(net, 'hub', h, 'name', ' aria-label="Hub name"') + '</td><td>' + canHubTypeHtml(net, h) + '</td>' +
                '<td class="can-ports-cell">' + canPortsHtml(net, h) + '</td><td>' + (others.length ? others.map(function (o) {
                var bridged = (h.bridge && h.bridge.net === net.id && h.bridge.hub === o.id) || (o.bridge && o.bridge.net === net.id && o.bridge.hub === h.id);
                if (bridged && !canHubLink(net, h.id, o.id)) {
                    return '<span class="can-link"><span data-hub-name="' + esc(o.id) + '">' + esc(o.name || '(no name)') + '</span>: ' +
                        '<span class="muted" title="The other side of the CANisolator: frames cross only through its routes; +12 V and ground shared">CANisolator bridge</span></span>';
                }
                return '<span class="can-link"><span data-hub-name="' + esc(o.id) + '">' + esc(o.name || '(no name)') + '</span>: ' +
                    tick(o, 'link', canHubLinked(net, h.id, o.id), 'CAN') + ' ' + tick(o, 'linkpower', canHubPowerLinked(net, h.id, o.id), 'Power') +
                    (canHubLink(net, h.id, o.id) ? canPortSelect(net, h.id, 'link:' + o.id) : '') + '</span>';
            }).join('') : '<span class="muted">No other hubs</span>') + '</td>' +
                '<td>' + (away.length ? away.join('') : '<span class="muted">No hubs in other networks</span>') + '</td>' +
                '<td>' + canInput(net, 'hub', h, 'notes', ' aria-label="Hub notes"') + '</td><td class="actions">' + canRemoveBtn(net, 'hub', h) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="muted">No hubs yet.</p>') +
        '<button class="btn btn-small btn-secondary" data-can-action="add-hub" data-net="' + esc(net.id) + '">Add hub</button>';

    html += '<h4>Terminators</h4>' + (net.terminators.length ? '<div class="table-scroll"><table class="event-table data-table can-table"><thead><tr>' +
        '<th>Terminator (120 Ω)</th><th>Plugged into hub</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        net.terminators.map(function (t) {
            return '<tr><td>' + canInput(net, 'term', t, 'name', ' aria-label="Terminator name"') + '</td><td class="can-hub-cell">' + canHubSelect(net, 'term', t) +
                canPortSelect(net, t.hub, 'term:' + t.id) + '</td>' +
                '<td class="actions">' + canRemoveBtn(net, 'term', t) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="muted">No standalone terminators.</p>') +
        '<button class="btn btn-small btn-secondary" data-can-action="add-term" data-net="' + esc(net.id) + '">Add terminator</button>';

    var feeds = canFeeds(net), names = net.devices.map(function (d) { return d.name; }).filter(Boolean);
    html += '<h4>Power feeds</h4>' + (feeds.length ? '<div class="table-scroll"><table class="event-table data-table can-table"><thead><tr>' +
        '<th>Feed</th><th>Power comes from</th><th>Feeds into</th><th>Pins</th><th>Notes</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
        feeds.map(function (f) {
            return '<tr><td>' + canInput(net, 'feed', f, 'name', ' aria-label="Feed name"') + '</td>' +
                '<td>' + canInput(net, 'feed', f, 'source', ' list="can-sources-' + esc(net.id) + '" placeholder="e.g. PDM30 OUT 5" aria-label="Where the power comes from"') + '</td>' +
                '<td class="can-hub-cell">' + canFeedSelect(net, f) + (/^hub:/.test(f.to || '') ? canPortSelect(net, f.to.slice(4), 'feed:' + f.id) : '') + '</td>' +
                '<td>' + canPinsButton(net, 'feed', f) + '</td>' +
                '<td>' + canInput(net, 'feed', f, 'notes', ' aria-label="Feed notes"') + '</td>' +
                '<td class="actions">' + canRemoveBtn(net, 'feed', f) + '</td></tr>' + (state.canPinsOpen[f.id] ? canPinsHtml(net, 'feed', f, 6) : '');
        }).join('') + '</tbody></table></div>' : '<p class="muted">No power feeds.</p>') +
        '<datalist id="can-sources-' + esc(net.id) + '">' + names.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>' +
        '<button class="btn btn-small btn-secondary" data-can-action="add-feed" data-net="' + esc(net.id) + '">Add power feed</button>';
    return html + '</section>';
}

function renderCan() {
    var el = $('can');
    $('count-can').textContent = canCountText();
    if (!state.system) {
        el.innerHTML = '<p class="muted">CAN networks belong to a harness system. Choose a system in the <strong>System</strong> list above ' +
            '(or <strong>New system…</strong>) to add networks to it.</p>' + (state.id ? '' : '<p class="muted">Save the harness first.</p>');
        return;
    }
    el.innerHTML = '<datalist id="can-bitrates">' + CAN_BITRATES.map(function (b) { return '<option value="' + b + '">'; }).join('') + '</datalist>' +
        canNetworks().map(canNetworkHtml).join('') +
        '<button class="btn btn-secondary" data-can-action="add-network">Add CAN network</button>';
}

/** Show a newly added row's name field. */
function canFocus(id) {
    var input = $('can').querySelector('input[data-id="' + id + '"][data-field="name"]');
    if (input) { input.focus(); input.select(); }
}

$('can').addEventListener('click', function (e) {
    var b = e.target.closest('[data-can-action]');
    if (!b || !state.system) return;
    var action = b.getAttribute('data-can-action'), net = canFindNet(b.getAttribute('data-net')), item, focus = null;
    if (action === 'add-network') {
        var n = canNewNetwork('CAN ' + (canNetworks().length + 1));
        canNetworks().push(n);
        focus = n.id;
        renderCan(); canSave();
        var input = $('can').querySelector('input[data-net="' + n.id + '"][data-kind="net"][data-field="name"]');
        if (input) { input.focus(); input.select(); }
        return;
    }
    if (!net) return;
    if (action === 'delete-network') {
        if (!window.confirm('Delete the CAN network "' + net.name + '" with its ' + net.devices.length + ' devices and ' + net.hubs.length + ' hubs?')) return;
        state.system.canNetworks = canNetworks().filter(function (x) { return x !== net; });
        canForgetPowerLinks(canNetworks(), net.id);
    } else if (action === 'pins') {
        var pid = b.getAttribute('data-id');
        if (state.canPinsOpen[pid]) delete state.canPinsOpen[pid]; else state.canPinsOpen[pid] = true;
        renderCan();
        return;
    } else if (action === 'goto-pin') {
        gotoSystemEndpoint(b.getAttribute('data-key'));
        return;
    } else if (action === 'diagram') {
        state.diagram = 'can:' + net.id;
        selectTab('diagram');
        return;
    } else if (action === 'add-device') {
        item = { id: canId(), name: 'Device ' + (net.devices.length + 1), hub: net.hubs.length === 1 ? net.hubs[0].id : '', termination: false, bitrate: '', notes: '' };
        net.devices.push(item);
    } else if (action === 'add-hub') {
        item = { id: canId(), name: 'Hub ' + (net.hubs.length + 1), notes: '' };
        if (net.hubs.length) canSetHubLink(net, net.hubs[net.hubs.length - 1].id, item.id, true);   // usually chained to the last one
        net.hubs.push(item);
    } else if (action === 'add-feed') {
        item = { id: canId(), name: 'Power feed ' + (canFeeds(net).length + 1), source: '', to: net.hubs.length === 1 ? 'hub:' + net.hubs[0].id : '', notes: '' };
        canFeeds(net).push(item);
    } else if (action === 'add-term') {
        item = { id: canId(), name: 'Terminator ' + (net.terminators.length + 1), hub: net.hubs.length === 1 ? net.hubs[0].id : '' };
        net.terminators.push(item);
    } else if (action === 'add-port' || action === 'remove-port') {
        var ph = canHub(net, b.getAttribute('data-id'));
        if (!ph) return;
        if (action === 'add-port') {
            var np = canAddPort(ph);
            renderCan(); canSave();
            var pin = $('can').querySelector('input[data-port="' + np.id + '"]');
            if (pin) { pin.focus(); pin.select(); }
            return;
        }
        canRemovePort(net, ph, b.getAttribute('data-port'));
    } else if (action === 'remove') {
        var kind = b.getAttribute('data-kind'), id = b.getAttribute('data-id');
        if (kind === 'hub') canRemoveHub(net, id, canNetworks());
        else if (kind === 'device') canRemoveDevice(net, id);
        else if (kind === 'feed') net.feeds = canFeeds(net).filter(function (x) { return x.id !== id; });
        else net.terminators = net.terminators.filter(function (x) { return x.id !== id; });
    }
    if (item) focus = item.id;
    renderCan(); canSave();
    if (focus) canFocus(focus);
});

// Typing: update and save, refresh the checks and hub names in place (re-rendering would lose the focus).
$('can').addEventListener('input', function (e) {
    var t = e.target;
    if (!t.classList.contains('can-input') || t.type === 'checkbox' || t.tagName === 'SELECT') return;
    var net = canFindNet(t.getAttribute('data-net'));
    if (!net) return;
    var kind = t.getAttribute('data-kind'), field = t.getAttribute('data-field');
    var target = kind === 'net' ? net : canList(net, kind).filter(function (x) { return x.id === t.getAttribute('data-id'); })[0];
    if (!target) return;
    if (field === 'portlabel') {
        var port = canPort(target, t.getAttribute('data-port'));
        if (!port) return;
        port.label = t.value;
        $('can').querySelectorAll('option[data-port-opt="' + port.id + '"]').forEach(function (o) { o.textContent = (port.label || '(no label)') + o.getAttribute('data-suffix'); });
        var pchecks = document.getElementById('can-checks-' + net.id);
        if (pchecks) pchecks.innerHTML = canChecksHtml(net);
        canSave(true);
        return;
    }
    target[field] = field === 'bitrate' ? t.value.trim() : t.value;
    if (kind === 'hub' && field === 'name') {
        $('can').querySelectorAll('option[value="' + target.id + '"], option[value="hub:' + target.id + '"], [data-hub-name="' + target.id + '"]').forEach(function (o) {
            o.textContent = target.name || '(no name)';
        });
    }
    if (kind === 'device' && field === 'name') {
        $('can').querySelectorAll('option[value="device:' + target.id + '"]').forEach(function (o) { o.textContent = target.name || '(no name)'; });
    }
    if (kind === 'net' && field === 'bitrate') {
        $('can').querySelectorAll('input[data-net="' + net.id + '"][data-kind="device"][data-field="bitrate"]').forEach(function (i) {
            i.placeholder = net.bitrate ? 'network' : 'kbit/s';
        });
    }
    var checks = document.getElementById('can-checks-' + net.id);
    if (checks) checks.innerHTML = canChecksHtml(net);
    canSave(true);
});

$('can').addEventListener('change', function (e) {
    var t = e.target;
    if (t.classList.contains('can-pin-input')) { canPinChange(t); return; }
    if (t.classList.contains('can-port-input')) {
        var pnet = canFindNet(t.getAttribute('data-net')), conn = pnet ? canHubConnections(pnet, t.getAttribute('data-hub'), canNetworks()).filter(function (c) {
            return canConnKey(c) === t.getAttribute('data-conn');
        })[0] : null;
        if (conn) { canSetConnectionPort(conn, t.value); renderCan(); canSave(); }
        return;
    }
    if (!t.classList.contains('can-input') || (t.type !== 'checkbox' && t.tagName !== 'SELECT')) return;
    var net = canFindNet(t.getAttribute('data-net'));
    if (!net) return;
    var kind = t.getAttribute('data-kind'), field = t.getAttribute('data-field');
    var target = canList(net, kind).filter(function (x) { return x.id === t.getAttribute('data-id'); })[0];
    if (!target) return;
    if (field === 'link') canSetHubLink(net, target.id, t.getAttribute('data-other'), t.checked, canHubLink(net, target.id, t.getAttribute('data-other')) ? 'data' : undefined);
    else if (field === 'linkpower') canSetHubLink(net, target.id, t.getAttribute('data-other'), t.checked, 'power');
    else if (field === 'xpower') canSetPowerLink(net, target.id, canFindNet(t.getAttribute('data-other-net')), t.getAttribute('data-other'), t.checked);
    else if (field === 'termination' || field === 'power') target[field] = t.checked;
    else if (field === 'hub' || field === 'to') { target[field] = t.value; delete target.port; }   // ports belong to the old hub
    else if (field === 'type') canSetHubType(canNetworks(), net, target, t.value ? 'isolator' : '', t.value.split(':')[1]);
    else if (field === 'bridge') {
        var pick = t.value.split('|'), other = pick[0] === 'new' ? canFindNet(pick[1]) : canFindNet(pick[0]), otherHub = null;
        if (pick[0] === 'new' && other) {
            otherHub = { id: canId(), name: (target.name || 'CANisolator') + ' ' + (canIsolatorSide(target).key === 'A' ? '1B–5B' : '1A'), notes: '' };
            other.hubs.push(otherHub);
        } else if (other) otherHub = canHub(other, pick[1]);
        canSetBridge(canNetworks(), net, target, other, otherHub);
    }
    renderCan(); canSave();
});

/** A connector or pin picked for one of a device's or feed's wires. Picking a connector fills the wires it can tell from the functions. */
function canPinChange(t) {
    var net = canFindNet(t.getAttribute('data-net'));
    if (!net) return;
    var kind = t.getAttribute('data-kind'), role = t.getAttribute('data-role');
    var item = canList(net, kind).filter(function (x) { return x.id === t.getAttribute('data-id'); })[0];
    if (!item) return;
    var pins = item.pins = item.pins || {};
    if (t.getAttribute('data-part') === 'cavity') {
        if (pins[role]) pins[role].cavity = t.value;
    } else if (!t.value) {
        delete pins[role];
    } else {
        var hc = JSON.parse(t.value), s = canSuggestPins(net, item, kind === 'feed', systemMembers(), hc[0], hc[1]);
        pins[role] = { harness: hc[0], connector: hc[1], cavity: s[role] || '' };
        canPinRoles(item, kind === 'feed').forEach(function (r) {
            if (r !== role && !pins[r] && s[r]) pins[r] = { harness: hc[0], connector: hc[1], cavity: s[r] };
        });
    }
    renderCan(); canSave();
}

// =========================================================================
// Add from .xlsx — copy blocks from another workbook into the open harness
// =========================================================================

var addState = null;   // { file, incoming }

/** Same contents, ignoring the sheet and pictures. */
function sameBlock(a, b) {
    function key(x) {
        return JSON.stringify([x.title, x.connector, x.mateConn, x.matePin, x.type, x.boot, x.notes,
            (x.pins || x.wires || []).map(function (r) { return (x.pins ? HARNESS_PIN_FIELDS.concat('chassis', 'cable') : HARNESS_WIRE_FIELDS.concat('cable')).map(function (f) { return harnessText(r[f]); }); })]);
    }
    return !!a.pins === !!b.pins && key(a) === key(b);
}

function openAddDialog(file) {
    showError('');
    setStatus('Reading ' + file.name + '…');
    file.arrayBuffer().then(readXlsx).then(function (wb) {
        var incoming = harnessFromWorkbook(wb, file.name);
        addState = { file: file, incoming: incoming };
        setStatus('');
        $('add-title').textContent = 'Add from ' + file.name;
        $('add-list').innerHTML = harnessSheetGroups(incoming).map(function (sheet, si) {
            var blocks = sheet.connectors.slice().sort(byName).concat(sheet.splices.slice().sort(byName));
            if (!blocks.length) return '';
            return '<fieldset class="pdf-options"><legend><label><input type="checkbox" data-add-sheet="' + si + '"> ' + esc(sheet.name) +
                ' <span class="count">' + blocks.length + '</span></label></legend>' + blocks.map(function (b) {
                    var mine = harnessFindBlock(state.model, b.id), n = b.pins ? b.pins.length : b.wires.length;
                    var meta = (b.pins ? 'connector · ' + n + ' cavit' + (n === 1 ? 'y' : 'ies') : 'splice · ' + n + ' wire' + (n === 1 ? '' : 's')) +
                        ((b.images || []).length ? ' · ' + b.images.length + ' picture' + (b.images.length === 1 ? '' : 's') : '');
                    var html = '<div class="add-row" data-add-sheet-of="' + si + '"><label><input type="checkbox" data-add-id="' + esc(b.id) + '"' +
                        (mine ? '' : ' checked') + '> <span class="block-id">' + esc(b.id) + '</span> <span class="count">' + esc(meta) + '</span></label>';
                    if (mine) {
                        var kindClash = !!mine.pins !== !!b.pins;
                        html += '<span class="add-clash">' + (kindClash ? 'Name used by a ' + (mine.pins ? 'connector' : 'splice') + ' here'
                            : sameBlock(mine, b) ? 'Already here, identical' : 'Already here, different') + '</span>' +
                            '<select data-add-action aria-label="What to do with ' + esc(b.id) + '">' +
                            (kindClash ? '' : '<option value="replace">Replace yours</option>') + '<option value="rename">Add as</option></select>' +
                            '<input type="text" class="text-input" data-add-newid aria-label="New name for ' + esc(b.id) + '" value="' +
                            esc(harnessFreeId([state.model, incoming], b.id)) + '"' + (kindClash ? '' : ' hidden') + '>';
                    }
                    return html + '</div>';
                }).join('') + '</fieldset>';
        }).join('') || '<p class="muted">No connectors or splices in this spreadsheet.</p>';
        $('add-error').hidden = true;
        addUpdate();
        $('add-dialog').returnValue = '';
        $('add-dialog').showModal();
    }).catch(function (err) {
        setStatus('');
        showError('Could not read ' + file.name + ': ' + err.message);
    }).then(function () { $('add-input').value = ''; });
}

/** Sheet checkboxes follow their rows; the summary counts what will be added. */
function addUpdate() {
    var list = $('add-list'), picks = addPicks();
    list.querySelectorAll('[data-add-sheet]').forEach(function (box) {
        var rows = list.querySelectorAll('[data-add-sheet-of="' + box.getAttribute('data-add-sheet') + '"] [data-add-id]');
        var on = [].filter.call(rows, function (r) { return r.checked; }).length;
        box.checked = on === rows.length && on > 0;
        box.indeterminate = on > 0 && on < rows.length;
    });
    var n = { add: 0, replace: 0, rename: 0 };
    picks.forEach(function (p) { n[p.action]++; });
    $('add-summary').textContent = picks.length ? 'Adds ' + (n.add + n.rename) + (n.rename ? ' (' + n.rename + ' renamed)' : '') +
        (n.replace ? ', replaces ' + n.replace : '') + '.' : 'Nothing picked.';
    $('add-ok').disabled = !picks.length;
}

function addPicks() {
    var picks = [];
    $('add-list').querySelectorAll('.add-row').forEach(function (row) {
        var box = row.querySelector('[data-add-id]'), sel = row.querySelector('[data-add-action]');
        if (!box.checked) return;
        picks.push({ id: box.getAttribute('data-add-id'), action: sel ? sel.value : 'add',
                     newId: sel ? row.querySelector('[data-add-newid]').value.trim() : '' });
    });
    return picks;
}

/** A problem with the picked names, or ''. */
function addProblem(picks) {
    var taken = {};
    state.model.connectors.concat(state.model.splices).forEach(function (b) { taken[b.id.toLowerCase()] = true; });
    picks.forEach(function (p) { if (p.action === 'replace') delete taken[p.id.toLowerCase()]; });
    for (var i = 0; i < picks.length; i++) {
        var p = picks[i], name = p.action === 'rename' ? p.newId : p.id;
        if (p.action === 'replace') { taken[name.toLowerCase()] = true; continue; }
        if (!name) return 'Give ' + p.id + ' a new name.';
        if (p.action === 'rename' && /\s/.test(name)) return '"' + name + '": names cannot contain spaces.';
        if (taken[name.toLowerCase()]) return '"' + name + '" is already used' + (p.action === 'rename' ? ' — pick another name for ' + p.id : '') + '.';
        taken[name.toLowerCase()] = true;
    }
    return '';
}

function addPicked() {
    var picks = addPicks(), file = addState.file, incoming = addState.incoming, result;
    try { result = harnessMergeBlocks(state.model, incoming, picks); } catch (err) { showError(err.message); return; }
    addState = null;
    setStatus('Storing pictures…');
    hsStoreModelImages(state.model).then(function () {
        var names = result.added.concat(result.renamed.map(function (r) { return r[1]; }), result.replaced);
        var first = names.map(function (id) { return findConnector(id); }).filter(Boolean)[0];
        if (first) state.selConnector = first.id;
        else if (names.length) state.selSplice = names[0];
        setDirty(true);
        runChecks();
        renderAll();
        if (!first && names.length) selectTab('splices'); else if (first) selectTab('connectors');
        var a = result.added.length + result.renamed.length;
        setStatus('From ' + file.name + ': added ' + a + (result.renamed.length ? ' (' + result.renamed.map(function (r) { return r[0] + ' as ' + r[1]; }).join(', ') + ')' : '') +
            (result.replaced.length ? ', replaced ' + result.replaced.join(', ') : '') + '. Not saved yet — press Save to keep them.');
    }).catch(function (err) { setStatus(''); showError('Could not store the pictures: ' + err.message); });
}

$('add-btn').addEventListener('click', function () { if (state.model) $('add-input').click(); });
$('add-input').addEventListener('change', function () { if (this.files[0]) openAddDialog(this.files[0]); });
$('add-list').addEventListener('change', function (e) {
    var t = e.target;
    if (t.hasAttribute('data-add-sheet')) {
        $('add-list').querySelectorAll('[data-add-sheet-of="' + t.getAttribute('data-add-sheet') + '"] [data-add-id]').forEach(function (b) { b.checked = t.checked; });
    }
    if (t.hasAttribute('data-add-action')) t.parentNode.querySelector('[data-add-newid]').hidden = t.value !== 'rename';
    $('add-error').hidden = true;
    addUpdate();
});
$('add-list').addEventListener('input', function () { $('add-error').hidden = true; addUpdate(); });
$('add-ok').addEventListener('click', function (e) {
    var problem = addProblem(addPicks());
    if (!problem) return;
    e.preventDefault();
    $('add-error').textContent = problem;
    $('add-error').hidden = false;
});
$('add-dialog').addEventListener('close', function () {
    if ($('add-dialog').returnValue === 'add' && addState) addPicked();
    addState = null;
});

// =========================================================================
// Events and startup
// =========================================================================

$('xlsx-input').addEventListener('change', function () {
    var f = this.files[0];
    if (f && confirmDiscard()) importXlsx(f); else this.value = '';
});
$('open-btn').addEventListener('click', function () {
    var id = $('harness-select').value;
    if (id && confirmDiscard()) openHarness(id);
});
$('new-btn').addEventListener('click', function () { if (confirmDiscard()) newHarness(); });
$('save-btn').addEventListener('click', saveHarness);
$('export-btn').addEventListener('click', exportXlsx);
$('delete-btn').addEventListener('click', deleteHarness);
$('delete-revision-btn').addEventListener('click', deleteRevision);
$('name-input').addEventListener('input', function () { setDirty(true); });
$('revision-select').addEventListener('change', function () {
    var rev = parseInt(this.value, 10);
    if (!state.id || !rev) return;
    if (!confirmDiscard()) { this.value = String(state.revision); return; }
    openHarness(state.id, rev);
});
document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { selectTab(t.getAttribute('data-tab')); });
});
$('connector-filter').addEventListener('input', renderConnectorList);
$('splice-filter').addEventListener('input', renderSpliceList);
$('connector-list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-connector]');
    if (b) { state.selConnector = b.getAttribute('data-connector'); renderConnectorList(); renderConnectorEditor(); }
});
$('splice-list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-splice]');
    if (b) { state.selSplice = b.getAttribute('data-splice'); renderSpliceList(); renderSpliceEditor(); }
});
$('add-connector-btn').addEventListener('click', function () { addBlock(true); });
$('add-splice-btn').addEventListener('click', function () { addBlock(false); });
wireEditor('connector-editor', true);
wireEditor('splice-editor', false);
$('checks').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-fix')) applyFix(state.checks[parseInt(b.getAttribute('data-fix'), 10)]);
    else if (b.hasAttribute('data-goto-issue')) gotoIssue(state.checks[parseInt(b.getAttribute('data-goto-issue'), 10)]);
});
$('tune-select').addEventListener('change', function () { loadTune(this.value); });
$('diagram-select').addEventListener('change', function () { state.diagram = this.value; renderDiagram(); });
$('diagram-download').addEventListener('click', downloadDiagram);
$('diagram').addEventListener('click', function (e) {
    var canItem = e.target.closest('[data-can-item]');
    if (canItem) {
        selectTab('can');
        canFocus(canItem.getAttribute('data-can-item'));
        return;
    }
    var row = e.target.closest('[data-endpoint]'), node = e.target.closest('[data-node]');
    var traced = e.target.closest('[data-trace]'), harnessBox = e.target.closest('[data-harness]');
    if (traced) { gotoSystemEndpoint(traced.getAttribute('data-trace')); return; }
    if (harnessBox) {
        var hid = harnessBox.getAttribute('data-harness');
        if (hid !== currentKey() && confirmDiscard()) openHarness(hid);
        return;
    }
    if (row) {
        var ep = row.getAttribute('data-endpoint');
        if (findSplice(ep)) gotoRow('splices', ep, null); else gotoEndpoint(ep);
    } else if (node) {
        state.diagram = node.getAttribute('data-node');
        renderDiagram();
        $('diagram').scrollTop = 0;
    }
});
$('diagram').addEventListener('mouseover', function (e) {
    var node = e.target.closest('[data-node]');
    highlightNode(node ? node.getAttribute('data-node') : null);
});
$('diagram').addEventListener('mouseleave', function () { highlightNode(null); });
document.querySelectorAll('[data-show]').forEach(function (b) {
    b.addEventListener('click', function () {
        state.show = b.getAttribute('data-show');
        document.querySelectorAll('[data-show]').forEach(function (x) { x.classList.toggle('active', x === b); });
        renderTune();
    });
});
$('tune-result').addEventListener('click', function (e) {
    var b = e.target.closest('[data-goto-pin]');
    if (b) gotoEndpoint(b.getAttribute('data-goto-pin'));
});
window.addEventListener('beforeunload', function (e) {
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
});

// =========================================================================
// Parts (harness-parts.js): Deutsch part numbers decoded, Deutsch contacts, and the user's parts library (resource names 'part|…')
// =========================================================================

var PART_FIELDS = [['pn', 'Part number'], ['kind', 'Kind'], ['description', 'Description'], ['cavities', 'Cavities'], ['gender', 'Contacts'],
    ['size', 'Contact size'], ['awgThick', 'Thickest wire (AWG)'], ['awgThin', 'Thinnest wire (AWG)'], ['amps', 'Current (A)'],
    ['contacts', 'Contacts that fit'], ['seal', 'Wire seal'], ['plug', 'Cavity plug'], ['lock', 'Secondary lock'], ['mate', 'Mating half'],
    ['url', 'Product page'], ['notes', 'Notes']];

/** The library entry for a part number, or null. */
function partRecord(pn) {
    var key = hpKey(pn);
    return key && state.parts[key] ? state.parts[key] : null;
}

/**
 * Photos are kept in two places: on a library entry ('lib:<key>') and, for parts the built-in Deutsch reference knows, under
 * 'ref:<photo key>' (hpPhotoKey). photoHolder(view) → { rec, save, name } for either; rec is created for a built-in part on demand.
 */
function photoHolder(view, create) {
    var i = view.indexOf(':'), kind = view.slice(0, i), key = view.slice(i + 1);
    if (kind === 'lib') {
        var p = state.parts[key];
        return p ? { rec: p, name: p.pn, save: function () { return hpSavePart(key, p); } } : null;
    }
    var r = state.photos[key] || (create ? (state.photos[key] = { images: [] }) : { images: [] });
    return { rec: r, name: key.toUpperCase(), save: function () {
        if (!r.images || !r.images.length) delete state.photos[key];
        return hpSavePhotos(key, r);
    } };
}

/** Where a part's photos are: its library entry's if it has any, else the built-in part's. { view, images, name } or null. */
function partPhotos(pn) {
    var p = partRecord(pn);
    if (p && p.images && p.images.length) return { view: 'lib:' + hpKey(pn), images: p.images, name: p.pn };
    var pk = hpPhotoKey(pn), r = pk && state.photos[pk];
    return r && r.images && r.images.length ? { view: 'ref:' + pk, images: r.images, name: harnessText(pn) } : null;
}

function photoThumbHtml(view, im, name, cls) {
    return '<button class="part-thumb ' + (cls || '') + '" data-part-view="' + esc(view) + '" title="' + esc(im.caption || name) + '" aria-label="Photo of ' +
        esc(name) + ' full size"><img data-image-id="' + esc(im.id) + '" alt="' + esc(im.caption || name) + '"></button>';
}

/** A small photo of a part (first image), click for full size; '' when it has none. */
function partThumbHtml(pn, cls) {
    var ph = partPhotos(pn);
    return ph ? photoThumbHtml(ph.view, ph.images[0], ph.name, cls) : '';
}

/** A table cell with the photo of `view` and buttons to add or remove one. */
function photoCellHtml(view, name) {
    var h = photoHolder(view), images = h && h.rec.images || [], n = images.length;
    return '<td class="part-photo">' + (n ? photoThumbHtml(view, images[0], name) : '') +
        '<label class="btn btn-small btn-secondary" title="Add a photo of ' + esc(name) + '">' + (n ? '+' : 'Add photo') +
        '<input type="file" class="part-add-image" data-part-image="' + esc(view) + '" accept="image/png,image/jpeg,image/gif,image/webp" hidden multiple></label>' +
        (n ? '<button class="btn btn-small btn-danger" data-part-image-remove="' + esc(view) + '" title="Remove the first photo" aria-label="Remove photo of ' + esc(name) + '">&times;</button>' +
            (n > 1 ? '<span class="hint">' + n + '</span>' : '') : '') + '</td>';
}

function partLinkHtml(pn) {
    var p = partRecord(pn), u = p && harnessText(p.url);
    return /^https?:\/\//i.test(u) ? ' <a class="part-link" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">product page</a>' : '';
}

function partViewImage(view) {
    var h = photoHolder(view);
    if (h && h.rec.images && h.rec.images.length) viewImage(h.rec.images[0], h.name);
}

function partAddImages(view, files) {
    var h = photoHolder(view, true);
    if (!h) return Promise.resolve();
    return Array.prototype.slice.call(files || []).reduce(function (chain, file) {
        return chain.then(function () {
            if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error(file.name + ' is not a PNG, JPEG, GIF or WebP image.');
            return Promise.all([hsPutImage(file, file.type), imageSize(file)]).then(function (r) {
                (h.rec.images = h.rec.images || []).push({ id: r[0], mime: file.type, w: r[1].w, h: r[1].h, caption: '' });
            });
        });
    }, Promise.resolve()).then(function () { return h.save(); }).then(function () { renderParts(); partsChanged(); },
        function (err) { showError('Could not add the photo: ' + err.message); renderParts(); });
}

function partRemoveImage(view) {
    var h = photoHolder(view);
    if (!h || !h.rec.images || !h.rec.images.length || !window.confirm('Remove this photo of ' + h.name + '?')) return;
    h.rec.images.shift();
    if (!h.rec.images.length) delete h.rec.images;
    h.save().catch(function (err) { showError('Could not save the photo change: ' + err.message); });
    renderParts(); partsChanged();
}

/** Under a connector's fields: what its part number says, and a button to fill the BOM parts from it. */
function housingHintHtml(c) {
    var pn = harnessText(c.connector), h = pn ? hpHousing(pn, state.parts) : null;
    if (!pn) return '<p class="hint housing-hint" id="housing-hint"></p>';
    if (!h) {
        return '<p class="hint housing-hint" id="housing-hint">' + esc(pn) + ' isn\u2019t in the parts library. ' +
            '<button class="link-btn" id="housing-library">Add it</button> to check its contacts and fill in its wedgelock and plugs.</p>';
    }
    var fill = hpFill(c, state.parts), names = { lock: 'secondary lock', plug: 'cavity plug', seal: 'wire seal' };
    var bits = [h.lock && 'secondary lock ' + h.lock, h.plug && 'cavity plug ' + h.plug, h.seal && 'wire seal ' + h.seal, h.mate && 'mates with ' + h.mate]
        .filter(Boolean);
    return '<p class="hint housing-hint" id="housing-hint">' + partThumbHtml(pn, 'part-thumb-hint') + '<strong>' +
        esc(h.source === 'library' ? 'From your parts library' : 'From the part number') + ':</strong> ' + esc(h.label) + partLinkHtml(pn) + (bits.length ? '. ' + esc(bits.join(', ')) : '') + '.' +
        (Object.keys(fill).length ? ' <button class="btn btn-small btn-secondary" id="housing-fill">Fill in ' +
            esc(Object.keys(fill).map(function (k) { return names[k]; }).join(' and ')) + '</button>' : '') + '</p>';
}

/** Fill empty wedgelock / plug / seal fields of these connectors from their housings. Returns how many fields were filled. */
function fillFromHousing(blocks) {
    var n = 0;
    blocks.forEach(function (c) {
        var fill = hpFill(c, state.parts);
        Object.keys(fill).forEach(function (k) { c[k] = fill[k]; n++; });
    });
    if (n) { setDirty(true); runChecks(); renderAll(); }
    setStatus(n ? 'Filled in ' + n + ' part number' + (n === 1 ? '' : 's') + '.' : 'Nothing to fill in.');
    setTimeout(function () { setStatus(''); }, 4000);
    return n;
}

function partsInfoHtml(u) {
    if (!u.info) return '<span class="status-warning">not known</span>';
    var src = u.info.source === 'library' ? '<span class="part-src">library</span> ' : '<span class="part-src">Deutsch</span> ';
    return src + esc(u.info.label);
}

function partsLibraryRowHtml(key, p) {
    var photo = photoCellHtml('lib:' + key, p.pn);
    return '<tr data-part="' + esc(key) + '">' + photo + PART_FIELDS.map(function (f) {
        var v = p[f[0]] === undefined ? '' : p[f[0]];
        if (f[0] === 'kind') {
            return '<td><select class="cell-input" data-part-field="kind" aria-label="Kind">' + ['housing', 'contact'].map(function (k) {
                return '<option' + (v === k ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select></td>';
        }
        if (f[0] === 'gender') {
            return '<td><select class="cell-input" data-part-field="gender" aria-label="Contacts">' + [['', '—'], ['pin', 'pin'], ['socket', 'socket']].map(function (k) {
                return '<option value="' + k[0] + '"' + (v === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select></td>';
        }
        return '<td><input type="text" class="cell-input part-' + f[0] + '" data-part-field="' + f[0] + '" value="' + esc(v) + '" aria-label="' + esc(f[1]) + '"></td>';
    }).join('') + '<td><button class="btn btn-small btn-danger" data-part-remove="' + esc(key) + '" aria-label="Remove ' + esc(p.pn) + '">Remove</button></td></tr>';
}

function renderParts() {
    var el = $('parts');
    if (!state.model) { el.innerHTML = ''; return; }
    var used = harnessPartsUsed(state.model, state.parts), unknown = used.filter(function (u) { return !u.info; }).length;
    $('count-parts').textContent = unknown ? unknown + ' unknown' : '';
    var keys = Object.keys(state.parts).sort();
    var html = '<div class="build-bar"><span class="hint">' + used.length + ' parts · ' + (unknown ? unknown + ' not known' : 'all known') + '</span><span class="spacer"></span>' +
        '<button class="btn btn-small btn-secondary" id="parts-fill-all" title="Fill in empty secondary lock, cavity plug and wire seal fields of every connector from its housing">' +
        'Fill in locks and plugs</button></div>' +
        '<h3>In this harness</h3><div class="table-scroll"><table class="event-table data-table parts-table"><thead><tr><th>Part</th><th>Kind</th><th class="num">Uses</th>' +
        '<th>What it is</th><th>Used in</th><th></th></tr></thead><tbody>' + used.map(function (u) {
            var where = u.used.slice(0, 8).join(', ') + (u.used.length > 8 ? ' and ' + (u.used.length - 8) + ' more' : '');
            var act = u.info && u.info.source === 'library' ? '<button class="btn btn-small btn-secondary" data-part-edit="' + esc(u.pn) + '" data-part-kind="' + u.kind + '">Edit</button>'
                : '<button class="btn btn-small btn-secondary" data-part-edit="' + esc(u.pn) + '" data-part-kind="' + u.kind + '">' + (u.info ? 'Override' : 'Add to library') + '</button>';
            return '<tr><td class="param-name">' + partThumbHtml(u.pn) + esc(u.pn) + '</td><td>' + u.kind + '</td><td class="num">' + u.count + '</td><td>' + partsInfoHtml(u) + partLinkHtml(u.pn) +
                '</td><td class="hint">' + esc(where) + '</td><td>' + act + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    html += '<h3>Your parts library</h3><p class="hint">Shared by every harness' + (hsBackend === 'memory' ? ' — <strong>not saved</strong>: this page has no storage' : '') +
        '. Wire range is AWG, thickest first (e.g. 16 and 20 for 16–20 AWG). <em>Contacts that fit</em> is a comma-separated list of part numbers. ' +
        'An entry for a Deutsch part number replaces what its number says.</p>' +
        (keys.length ? '<div class="table-scroll"><table class="event-table data-table edit-table parts-lib"><thead><tr>' +
            '<th>Photo</th>' + PART_FIELDS.map(function (f) { return '<th>' + esc(f[1]) + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' +
            keys.map(function (k) { return partsLibraryRowHtml(k, state.parts[k]); }).join('') + '</tbody></table></div>' : '<p class="muted">No parts yet.</p>') +
        '<div class="build-bar"><input type="text" class="text-input" id="parts-new" placeholder="Part number" aria-label="New part number">' +
        '<select id="parts-new-kind" aria-label="Kind of part"><option>housing</option><option>contact</option></select>' +
        '<button class="btn btn-small btn-secondary" id="parts-add">Add part</button></div>';
    var refOpen = el.querySelector && el.querySelector('details.parts-ref');
    html += '<details class="parts-ref"' + (refOpen && refOpen.open ? ' open' : '') + '><summary class="hint">Deutsch reference (built in)</summary><p class="hint">Housings: &lt;series&gt;&lt;04 receptacle | 06 plug&gt;-&lt;count&gt;&lt;P pins | S sockets&gt;[key][-modifier], ' +
        'e.g. DTM06-4S-E007. Wedgelock and sealing plug by series; mating half = same series, count and key, other gender. ' +
        'Photos are one per housing size and side (keying letters and modifiers share it) and one per contact; they show wherever those parts are used.</p>' +
        '<div class="table-scroll"><table class="event-table data-table parts-ref-table"><thead><tr><th>Series</th>' +
        '<th>Contact size</th><th>Wire</th><th>Current</th><th>Counts</th><th>Wedgelock</th><th>Sealing plug</th></tr></thead><tbody>' +
        Object.keys(HP_SERIES).map(function (k) {
            var s = HP_SERIES[k], lk = k.toLowerCase();
            return '<tr><td class="param-name">' + k + '</td>' +
                '<td>' + s.size + '</td><td>' + s.awgThick + '–' + s.awgThin + ' AWG</td><td>' + s.amps + ' A</td><td>' + s.counts.join(', ') + '</td><td>' +
                esc(s.lock) + 'nP / ' + esc(s.lock) + 'nS</td><td>' + esc(s.plug) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<div class="table-scroll"><table class="event-table data-table parts-ref-table"><thead><tr><th>Housing</th><th>Receptacle (04, pins)</th>' +
        '<th>Plug (06, sockets)</th><th>Wedgelocks</th></tr></thead><tbody>' +
        Object.keys(HP_SERIES).map(function (k) {
            var s = HP_SERIES[k], lk = k.toLowerCase();
            return s.counts.map(function (n) {
                var cnt = n >= 8 && n < 10 ? '0' + n : String(n);
                return '<tr><td class="param-name">' + k + ' ' + n + '-way</td>' + photoCellHtml('ref:' + lk + '04-' + n + 'p', k + '04-' + cnt + 'P') +
                    photoCellHtml('ref:' + lk + '06-' + n + 's', k + '06-' + cnt + 'S') + '<td>' + esc(s.lock + n + 'P / ' + s.lock + n + 'S') + '</td></tr>';
            }).join('');
        }).join('') + '</tbody></table></div>' +
        '<div class="table-scroll"><table class="event-table data-table parts-ref-table"><thead><tr><th>Contact</th><th>Photo</th><th>Kind</th><th>Size</th><th>Wire</th>' +
        '<th>Plating</th><th>Form</th></tr></thead><tbody>' + HP_CONTACTS.map(function (c) {
            return '<tr><td class="param-name">' + esc(c[0]) + '</td>' + photoCellHtml('ref:' + c[0].toLowerCase(), c[0]) + '<td>' + c[1] + '</td><td>' + c[2] + '</td><td>' +
                (c[3] === c[4] ? c[3] : c[3] + '–' + c[4]) + ' AWG' + ((HP_WORKS_OUTSIDE_SPEC[c[0].toLowerCase()] || []).length
                    ? ' <span class="hint">(' + HP_WORKS_OUTSIDE_SPEC[c[0].toLowerCase()].join(', ') + ' AWG works, not rated)</span>' : '') + '</td><td>' + c[5] + '</td><td>' + c[6] + '</td></tr>';
        }).join('') + '</tbody></table></div></details>';
    el.innerHTML = html;
    loadThumbnails(el);
}

/** Add `pn` to the library (if it isn't there) and put the cursor in its row. */
function partsEdit(pn, kind) {
    var key = hpKey(pn);
    if (!key) return;
    if (!state.parts[key]) {
        var seed = { pn: harnessText(pn), kind: kind || 'housing' };
        var d = kind === 'contact' ? hpContact(pn, null) : hpDeutsch(pn);   // start an override from what the number says
        if (d) {
            seed.cavities = d.cavities ? String(d.cavities) : ''; seed.gender = d.gender || ''; seed.size = d.size || '';
            seed.awgThick = d.awgThick === null || d.awgThick === undefined ? '' : String(d.awgThick);
            seed.awgThin = d.awgThin === null || d.awgThin === undefined ? '' : String(d.awgThin);
            if (d.amps) seed.amps = String(d.amps);
            ['lock', 'plug', 'seal', 'mate'].forEach(function (f) { if (d[f]) seed[f] = d[f]; });
        }
        state.parts[key] = seed;
        hpSavePart(key, seed).catch(function (err) { showError('Could not save the part: ' + err.message); });
    }
    renderParts();
    var row = $('parts').querySelector('tr[data-part="' + key.replace(/"/g, '\\"') + '"] input[data-part-field="description"]');
    if (row) row.focus();
}

function partsChanged() {
    runChecks();
    if (state.tab === 'connectors') renderConnectorEditor();
}

/** Pending saves of library rows being typed in, by part key (saved 400 ms after the last key). */
var partsSaveTimers = {};

$('parts').addEventListener('input', function (e) {
    var t = e.target, tr = t.closest && t.closest('tr[data-part]');
    if (!tr || !t.hasAttribute('data-part-field')) return;
    var key = tr.getAttribute('data-part'), p = state.parts[key], f = t.getAttribute('data-part-field');
    if (!p) return;
    p[f] = t.value;
    if (f === 'pn') return;   // renamed on change
    clearTimeout(partsSaveTimers[key]);
    partsSaveTimers[key] = setTimeout(function () {
        hpSavePart(key, p).catch(function (err) { showError('Could not save the part: ' + err.message); });
        partsChanged();
    }, 400);
});
$('parts').addEventListener('change', function (e) {
    var t = e.target, tr = t.closest && t.closest('tr[data-part]');
    if (t.classList && t.classList.contains('part-add-image')) { partAddImages(t.getAttribute('data-part-image'), t.files); return; }
    if (!tr || t.getAttribute('data-part-field') !== 'pn') {
        if (tr && t.tagName === 'SELECT') { var k0 = tr.getAttribute('data-part'); hpSavePart(k0, state.parts[k0]); partsChanged(); renderParts(); }
        return;
    }
    var key = tr.getAttribute('data-part'), p = state.parts[key], nk = hpKey(t.value);
    if (!p || !nk || nk === key) return;
    if (state.parts[nk]) { showError(t.value + ' is already in the parts library.'); t.value = p.pn; return; }
    p.pn = harnessText(t.value);
    delete state.parts[key];
    state.parts[nk] = p;
    Promise.all([hpSavePart(key, null), hpSavePart(nk, p)]).catch(function (err) { showError('Could not save the part: ' + err.message); });
    partsChanged();
    renderParts();
});
$('parts').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-part-view')) { partViewImage(b.getAttribute('data-part-view')); return; }
    if (b.hasAttribute('data-part-image-remove')) { partRemoveImage(b.getAttribute('data-part-image-remove')); return; }
    if (b.id === 'parts-fill-all') fillFromHousing(state.model.connectors);
    else if (b.id === 'parts-add') {
        var pn = $('parts-new').value;
        if (!harnessText(pn)) { showError('Type the part number to add.'); return; }
        partsEdit(pn, $('parts-new-kind').value);
        partsChanged();
    } else if (b.hasAttribute('data-part-edit')) {
        partsEdit(b.getAttribute('data-part-edit'), b.getAttribute('data-part-kind'));
        partsChanged();
    } else if (b.hasAttribute('data-part-remove')) {
        var key = b.getAttribute('data-part-remove');
        if (!window.confirm('Remove ' + (state.parts[key] ? state.parts[key].pn : key) + ' from the parts library? Every harness uses this library.')) return;
        delete state.parts[key];
        hpSavePart(key, null).catch(function (err) { showError('Could not remove the part: ' + err.message); });
        partsChanged();
        renderParts();
    }
});

hsChooseBackend().then(function (backend) {
    $('storage-hint').textContent = STORAGE_HINTS[backend];
    hpLoadPhotos().then(function (photos) {
        state.photos = photos;
        if (state.model) renderAll();
    }).catch(function () { /* no photos yet */ });
    hpLoadLibrary().then(function (lib) {
        state.parts = lib;
        if (state.model) { runChecks(); renderAll(); }
    }).catch(function () { /* no library yet */ });
    return refreshHarnessList();
}).catch(function (err) { showError('Could not open harness storage: ' + err.message); });
