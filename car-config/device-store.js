/**
 * car-config/device-store.js — Storage for other devices' configuration files (Zestek wheel .zscp, CANisolator settings JSON, APEX PDM16 .pdmproj).
 * Needs m1-config/tune-api.js, m1-config/tune-db.js (tuneDbFileId) and harness/harness-store.js (backend, IndexedDB, images).
 *
 * Server (server/server.js /api/device-configs) or the "devices" store of the harness IndexedDB; records
 *   { id, kind: 'zestek' | 'isolator' | 'pdm', name, fileName, saved, imported, note, data }
 * id = SHA-256 of JSON.stringify(data) on both backends, so the same file is stored once.
 * Page settings (wheel picture, button positions) are kept as resource names with the 'car|' prefix, so backups carry them.
 *
 *   dsList()                 → Promise<[summary without data]>, newest file first
 *   dsLoad(id)               → Promise<record with data>
 *   dsSave(cfg)              → Promise<{ record, duplicate }>   cfg = { kind, name, fileName, saved, note, data }
 *   dsUpdate(id, fields)     → Promise<record>   fields = { name, note }
 *   dsDelete(id)
 *   dsSetting(key) / dsSetSetting(key, value)   JSON values under 'car|' + key
 */

var DS_KINDS = ['zestek', 'isolator', 'pdm'];
var DS_SETTING_PREFIX = 'car|';
var dsSettingsCache = null;

function dsSummary(r) {
    return { id: r.id, kind: r.kind, name: r.name, fileName: r.fileName, saved: r.saved, imported: r.imported, note: r.note || '' };
}

function dsSortNewest(list) {
    return list.slice().sort(function (a, b) { return String(b.saved || b.imported).localeCompare(String(a.saved || a.imported)); });
}

function dsList() {
    if (hsBackend === 'server') return tuneApi('GET', 'device-configs');
    var rows = hsBackend === 'memory' ? Promise.resolve(Object.keys(hsMemory.devices).map(function (k) { return hsMemory.devices[k]; }))
        : hsTx(['devices'], 'readonly', function (tx) { return hsReq(tx.objectStore('devices').getAll()); });
    return rows.then(function (list) { return dsSortNewest(list.map(dsSummary)); });
}

function dsLoad(id) {
    if (hsBackend === 'server') return tuneApi('GET', 'device-configs/' + encodeURIComponent(id));
    var get = hsBackend === 'memory' ? Promise.resolve(hsMemory.devices[id])
        : hsTx(['devices'], 'readonly', function (tx) { return hsReq(tx.objectStore('devices').get(id)); });
    return get.then(function (r) {
        if (!r) throw new Error('Device config not found');
        return r;
    });
}

function dsSave(cfg) {
    if (DS_KINDS.indexOf(cfg.kind) < 0) return Promise.reject(new Error('Unknown device kind ' + cfg.kind));
    if (hsBackend === 'server') return tuneApi('POST', 'device-configs', { body: cfg });
    var bytes = new TextEncoder().encode(JSON.stringify(cfg.data));
    return tuneDbFileId(bytes.buffer).then(function (id) {
        var rec = { id: id, kind: cfg.kind, name: String(cfg.name || cfg.kind), fileName: cfg.fileName || null, saved: cfg.saved || null,
                    imported: new Date().toISOString(), note: String(cfg.note || ''), data: JSON.parse(JSON.stringify(cfg.data)) };
        if (hsBackend === 'memory') {
            if (hsMemory.devices[id]) return { record: hsMemory.devices[id], duplicate: true };
            hsMemory.devices[id] = rec;
            return { record: rec, duplicate: false };
        }
        return hsTx(['devices'], 'readwrite', function (tx) {
            var store = tx.objectStore('devices');
            return hsReq(store.get(id)).then(function (have) {
                if (have) return { record: have, duplicate: true };
                store.put(rec);
                return { record: rec, duplicate: false };
            });
        });
    });
}

function dsUpdate(id, fields) {
    if (hsBackend === 'server') return tuneApi('PUT', 'device-configs/' + encodeURIComponent(id), { body: fields });
    return dsLoad(id).then(function (rec) {
        if (typeof fields.name === 'string' && fields.name.trim()) rec.name = fields.name.trim();
        if (typeof fields.note === 'string') rec.note = fields.note;
        if (hsBackend === 'memory') { hsMemory.devices[id] = rec; return rec; }
        return hsTx(['devices'], 'readwrite', function (tx) { tx.objectStore('devices').put(rec); return rec; });
    });
}

function dsDelete(id) {
    if (hsBackend === 'server') return tuneApi('DELETE', 'device-configs/' + encodeURIComponent(id));
    if (hsBackend === 'memory') { delete hsMemory.devices[id]; return Promise.resolve(); }
    return hsTx(['devices'], 'readwrite', function (tx) { tx.objectStore('devices').delete(id); });
}

// ---- Page settings (resource names with the 'car|' prefix; JSON values) ----

function dsLoadSettings() {
    if (dsSettingsCache) return Promise.resolve(dsSettingsCache);
    return hsResourceNames().catch(function () { return {}; }).then(function (names) {
        dsSettingsCache = {};
        Object.keys(names || {}).forEach(function (k) {
            if (k.indexOf(DS_SETTING_PREFIX) !== 0) return;
            try { dsSettingsCache[k.slice(DS_SETTING_PREFIX.length)] = JSON.parse(names[k]); } catch (e) { /* not ours */ }
        });
        return dsSettingsCache;
    });
}

function dsSetting(key) {
    return dsLoadSettings().then(function (s) { return s[key] === undefined ? null : s[key]; });
}

/** Store a setting (null removes it). */
function dsSetSetting(key, value) {
    return dsLoadSettings().then(function (s) {
        if (value === null || value === undefined) delete s[key]; else s[key] = value;
        var text = value === null || value === undefined ? '' : JSON.stringify(value);
        if (hsBackend === 'server') return apiSaveResourceName(DS_SETTING_PREFIX + key, text);
        if (hsBackend === 'browser') return saveResourceName(DS_SETTING_PREFIX + key, text);
    });
}
