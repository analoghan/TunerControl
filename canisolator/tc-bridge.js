/**
 * canisolator/tc-bridge.js — Connects the CANisolator config tool (canisolator/index.html, a copy of
 * CANIsolator/ConfigTool/index.html made by tools/sync-canisolator.js) to TunerControl's storage:
 *   - "← TunerControl" and "Car Config" links in the header
 *   - More… → "Save to TunerControl": stores the settings being edited, in the config tool's export format, as a device config
 *     (car-config/device-store.js), so Car Config can check them against the wheel, the tune and the dash
 *   - "From TunerControl…" in the header: loads a stored settings file for review, like Import (works offline too)
 * Uses the config tool's own globals (state, sigStore, importFile, toast, closeMenu, h) — loaded after its script.
 */
(function () {
    'use strict';
    var ready = hsChooseBackend();

    function el(tag, attrs, text) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
        if (text) e.textContent = text;
        return e;
    }

    var header = document.querySelector('header');
    var back = el('a', { href: '../motec/index.html', title: 'Back to TunerControl', style: 'font-size:13px;margin-right:6px' }, '← TunerControl');
    header.insertBefore(back, header.firstChild);
    var car = el('a', { href: '../car-config/index.html', title: 'Check these settings against the wheel, the M1 tune and the dash', style: 'font-size:13px' }, 'Car Config');
    var loadBtn = el('button', { title: 'Load CANisolator settings stored in TunerControl for review (like Import)' }, 'From TunerControl…');
    var connect = document.getElementById('btnConnect');
    connect.parentNode.insertBefore(car, connect);
    connect.parentNode.insertBefore(loadBtn, connect);

    if (!window.isSecureContext) {
        var warn = el('div', { style: 'background:var(--warn-bg);color:var(--warn);border-bottom:1px solid var(--warn-line);padding:8px 20px;font-size:13px' },
            'This page is not opened over https or localhost, so the browser hides USB (Web Serial) and Bluetooth: you can review and ' +
            'store settings, but not connect to a board. To set up the isolator, open TunerControl on the computer plugged into it ' +
            '(http://localhost:<port>/canisolator/) or serve TunerControl over https.');
        header.parentNode.insertBefore(warn, header.nextSibling);
    }

    // More… → Save to TunerControl
    var menu = document.querySelector('#moreMenu .menu');
    var exportBtn = document.getElementById('btnExport');
    var saveBtn = el('button', { id: 'btnTcSave' }, 'Save to TunerControl');
    menu.insertBefore(saveBtn, exportBtn.nextSibling);

    saveBtn.addEventListener('click', function () {
        closeMenu();
        if (!state.edit) { toast('Nothing to save yet: connect to a board or import settings first.', true); return; }
        var data = { format: 'CanIsolatorC6-settings', version: 1, saved: new Date().toISOString(),
                     firmware: state.hello ? state.hello.ver : null, settings: state.edit, signals: sigStore };
        var name = window.prompt('Name for these settings in TunerControl:', 'CANisolator ' + (data.firmware || '') + ' ' + data.saved.slice(0, 10));
        if (name === null) return;
        ready.then(function () {
            return dsSave({ kind: 'isolator', name: name.trim() || 'CANisolator', fileName: null, saved: data.saved,
                            note: state.editDirty ? 'Includes edits not sent to the board' : '', data: data });
        }).then(function (r) {
            toast(r.duplicate ? 'TunerControl already has these settings (“' + r.record.name + '”).' : 'Saved to TunerControl. Car Config can check them now.');
        }).catch(function (e) { toast('Could not save to TunerControl: ' + e.message, true); });
    });

    // Header → From TunerControl…
    var dlg = el('dialog', { id: 'tcLoadDlg', style: 'border:1px solid var(--line);border-radius:12px;padding:18px 20px;min-width:420px' });
    document.body.appendChild(dlg);
    loadBtn.addEventListener('click', function () {
        ready.then(dsList).then(function (list) {
            list = list.filter(function (d) { return d.kind === 'isolator'; });
            dlg.innerHTML = '';
            dlg.appendChild(el('h3', { style: 'margin:0 0 10px' }, 'CANisolator settings in TunerControl'));
            if (!list.length) dlg.appendChild(el('p', {}, 'None stored yet. Use More… → Save to TunerControl, or import a file on the Car Config page.'));
            list.forEach(function (d) {
                var b = el('button', { style: 'display:block;width:100%;text-align:left;margin-bottom:6px' },
                    d.name + (d.saved ? ' — ' + new Date(d.saved).toLocaleString() : '') + (d.note ? ' (' + d.note + ')' : ''));
                b.addEventListener('click', function () {
                    dlg.close();
                    dsLoad(d.id).then(function (rec) {
                        if (state.editDirty && !window.confirm('Replace your unsent edits with “' + d.name + '”?')) return;
                        return importFile(new File([JSON.stringify(rec.data)], (d.fileName || d.name) + '.json', { type: 'application/json' }));
                    }).catch(function (e) { toast('Could not load: ' + e.message, true); });
                });
                dlg.appendChild(b);
            });
            var close = el('button', { style: 'margin-top:8px' }, 'Cancel');
            close.addEventListener('click', function () { dlg.close(); });
            dlg.appendChild(close);
            dlg.showModal();
        }).catch(function (e) { toast('TunerControl storage is not available: ' + e.message, true); });
    });
})();
