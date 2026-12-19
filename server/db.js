/**
 * server/db.js — SQLite storage for imported M1 packages (Node's built-in node:sqlite).
 *
 * Tables
 *   packages       one row per imported .m1pkg (id = SHA-256 of the file, same as the browser;
 *                  pk = compact integer key used by the other tables)
 *   selections     calibration library selections per package
 *   item_names     item name ↔ integer id, so the large tables don't repeat long names
 *   items          one row per parameter/table/IO resource per package (full parsed item as JSON)
 *   cells          one row per individual value (scalar, axis site or table cell) for SQL queries
 *   resource_names user names for I/O resources, key = 'HARDWARE|signature', and Config Viewer labels,
 *                  key = 'label|<entity key>' (e.g. 'label|g:Auxiliary.Output 3')
 *   harnesses      wiring harness designs (harness/ page); id is a random UUID; revision = highest revision
 *                  number ever saved (numbers are not reused after a revision is deleted)
 *   harness_revisions every saved version of a harness (full model as JSON), newest = harnesses.revision
 *   harness_images connector/splice pictures, id = SHA-256 of the bytes (shared by all revisions)
 *   harness_systems harnesses joined by mating connectors: { harnesses: [ids], manual: [links], rejected: [links],
 *                   canNetworks: [CAN networks, see harness/harness-can.js] }
 *   runs           saved analysis runs (tuning history): tool ('ve' | 'transient' | 'knock' | 'fuel-pressure' | 'log-health' | 'ignition' | 'cl-period' | 'pulls'), the log, the tune
 *                  that was in the ECU, and the run's settings, summary and detail (JSON); id is a random UUID
 *   device_configs configuration files of other devices in the car (car-config/ page): kind 'zestek' (Zestek .zscp),
 *                  'isolator' (CANisolator settings JSON) or 'pdm' (APEX PDM16 .pdmproj); id = SHA-256 of JSON.stringify(data), so the same file is stored once
 * View
 *   cell_values    cells joined with tune and item names — the easiest table for ad-hoc SQL
 */

'use strict';

var fs = require('fs');
var path = require('path');
var DatabaseSync = require('node:sqlite').DatabaseSync;
var parser = require('../lib/m1pkg-parser.js');

var SCHEMA_VERSION = 6;
var SCHEMA = [
    'CREATE TABLE IF NOT EXISTS packages (' +
    '  pk INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, file_name TEXT, file_size INTEGER, imported_at TEXT NOT NULL,' +
    '  parser_version INTEGER, tune_name TEXT, modified TEXT, serial INTEGER, hardware TEXT,' +
    '  firmware_name TEXT, firmware_version TEXT, firmware_id TEXT,' +
    '  summary_json TEXT NOT NULL, file BLOB)',
    'CREATE TABLE IF NOT EXISTS selections (' +
    '  package_pk INTEGER NOT NULL REFERENCES packages(pk) ON DELETE CASCADE,' +
    '  slot TEXT NOT NULL, name TEXT, version TEXT, raw TEXT, PRIMARY KEY (package_pk, slot))',
    'CREATE TABLE IF NOT EXISTS item_names (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)',
    'CREATE TABLE IF NOT EXISTS items (' +
    '  package_pk INTEGER NOT NULL REFERENCES packages(pk) ON DELETE CASCADE,' +
    '  name_id INTEGER NOT NULL REFERENCES item_names(id),' +
    '  kind TEXT, type TEXT, unit TEXT, display_unit TEXT, data_json TEXT NOT NULL,' +
    '  PRIMARY KEY (package_pk, name_id))',
    'CREATE TABLE IF NOT EXISTS cells (' +
    '  package_pk INTEGER NOT NULL REFERENCES packages(pk) ON DELETE CASCADE,' +
    '  name_id INTEGER NOT NULL, cell_key TEXT NOT NULL, value REAL, text_value TEXT,' +
    '  PRIMARY KEY (package_pk, name_id, cell_key)) WITHOUT ROWID',
    'CREATE INDEX IF NOT EXISTS cells_by_item ON cells (name_id, cell_key)',
    'CREATE INDEX IF NOT EXISTS packages_by_modified ON packages (modified)',
    'CREATE TABLE IF NOT EXISTS resource_names (key TEXT PRIMARY KEY, name TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS harnesses (' +
    '  id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, revision INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS harness_revisions (' +
    '  harness_id TEXT NOT NULL REFERENCES harnesses(id) ON DELETE CASCADE, revision INTEGER NOT NULL,' +
    '  saved TEXT NOT NULL, note TEXT, data_json TEXT NOT NULL, PRIMARY KEY (harness_id, revision))',
    'CREATE TABLE IF NOT EXISTS harness_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, created TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS harness_systems (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated TEXT NOT NULL, data_json TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS runs (' +
    '  id TEXT PRIMARY KEY, tool TEXT NOT NULL, created TEXT NOT NULL, log_name TEXT, log_time TEXT, serial INTEGER,' +
    '  tune_id TEXT, tune_name TEXT, note TEXT, summary_json TEXT NOT NULL, data_json TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS runs_by_tool ON runs (tool, log_time)',
    'CREATE TABLE IF NOT EXISTS device_configs (' +
    '  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, file_name TEXT, saved TEXT, imported TEXT NOT NULL,' +
    '  note TEXT, data_json TEXT NOT NULL)',
    'CREATE VIEW IF NOT EXISTS cell_values AS' +
    '  SELECT p.id AS package_id, p.tune_name, p.modified, n.name AS item_name, c.cell_key, c.value, c.text_value' +
    '  FROM cells c JOIN packages p ON p.pk = c.package_pk JOIN item_names n ON n.id = c.name_id'
];

function TuneStore(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    var version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) throw new Error('Database ' + file + ' was created by a newer TunerControl version');
    for (var i = 0; i < SCHEMA.length; i++) this.db.exec(SCHEMA[i]);
    this.db.exec('PRAGMA user_version = ' + SCHEMA_VERSION);
    this.nameIds = new Map();
}

/** Integer id for an item name, created on first use. */
TuneStore.prototype.nameId = function (name) {
    var id = this.nameIds.get(name);
    if (id !== undefined) return id;
    this.db.prepare('INSERT INTO item_names (name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(name);
    id = this.db.prepare('SELECT id FROM item_names WHERE name = ?').get(name).id;
    this.nameIds.set(name, id);
    return id;
};

TuneStore.prototype.transaction = function (fn) {
    this.db.exec('BEGIN');
    try {
        var result = fn();
        this.db.exec('COMMIT');
        return result;
    } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
    }
};

/** Summary record in the same shape the browser storage uses. */
function summaryOf(id, parsed, fileName, fileSize, importedAt) {
    return {
        id: id, fileName: fileName, fileSize: fileSize, importedAt: importedAt,
        parserVersion: parsed.parserVersion, tuneName: parsed.tuneName, modified: parsed.modified,
        serial: parsed.serial, firmware: parsed.firmware, meta: parsed.meta,
        commentLog: parsed.commentLog, selections: parsed.selections, itemCount: parsed.items.length
    };
}

/** Write (or replace) everything derived from a parsed package. Call inside a transaction. */
TuneStore.prototype.writeParsed = function (summary, parsed, file) {
    var self = this, db = this.db, id = summary.id, fw = summary.firmware || {};
    db.prepare('DELETE FROM packages WHERE id = ?').run(id);
    var pk = db.prepare(
        'INSERT INTO packages (id, file_name, file_size, imported_at, parser_version, tune_name, modified, serial,' +
        ' hardware, firmware_name, firmware_version, firmware_id, summary_json, file)' +
        ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, summary.fileName || null, summary.fileSize || null, summary.importedAt, summary.parserVersion || 0,
        summary.tuneName || null, summary.modified || null, summary.serial === undefined ? null : summary.serial,
        (summary.meta && summary.meta['Summary.Hardware']) || null, fw.name || null, fw.version || null,
        fw.id || null, JSON.stringify(summary), file || null).lastInsertRowid;

    var sel = db.prepare('INSERT INTO selections (package_pk, slot, name, version, raw) VALUES (?, ?, ?, ?, ?)');
    (summary.selections || []).forEach(function (s) { sel.run(pk, s.slot, s.name, s.version, s.raw); });

    var item = db.prepare('INSERT INTO items (package_pk, name_id, kind, type, unit, display_unit, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    var cell = db.prepare('INSERT INTO cells (package_pk, name_id, cell_key, value, text_value) VALUES (?, ?, ?, ?, ?)');
    parsed.items.forEach(function (it) {
        var nameId = self.nameId(it.name);
        item.run(pk, nameId, it.kind, it.type, it.unit, it.displayUnit || null, JSON.stringify(it));
        parser.m1pkgCells(it).forEach(function (c) {
            var num = typeof c.value === 'number' && isFinite(c.value) ? c.value : null;
            var text = Array.isArray(c.value) ? c.value.join(',') : (c.label !== undefined && c.label !== null ? c.label : null);
            cell.run(pk, nameId, c.key, num, text);
        });
    });
};

/** Import a package file. Returns { record, duplicate }. */
TuneStore.prototype.importFile = function (id, fileName, bytes) {
    var existing = this.getSummary(id);
    if (existing) return { record: existing, duplicate: true };
    var parsed = parser.parseM1Pkg(bytes);
    var summary = summaryOf(id, parsed, fileName, bytes.length, new Date().toISOString());
    var self = this;
    this.transaction(function () { self.writeParsed(summary, parsed, bytes); });
    return { record: summary, duplicate: false };
};

/**
 * Restore a backup: a full backup (format 'tunercontrol-backup', exportBackup) or an older M1-only one
 * ('tunercontrol-m1-backup': packages, resource names, runs). Adds what is missing and keeps what is already stored
 * (same id); resource names are set. Returns counts { packages, resourceNames, runs, harnesses, revisions, systems, images, devices }.
 */
TuneStore.prototype.importBackup = function (backup) {
    var full = backup && backup.format === 'tunercontrol-backup';
    if (!backup || (!full && backup.format !== 'tunercontrol-m1-backup') || !Array.isArray(backup.packages)) {
        throw new Error('Not a TunerControl backup file');
    }
    var self = this, n = { packages: 0, resourceNames: 0, runs: 0, harnesses: 0, revisions: 0, systems: 0, images: 0, devices: 0 };
    var files = {};
    (backup.packageFiles || []).forEach(function (f) { if (f && f.id && f.data) files[f.id] = f; });
    this.transaction(function () {
        backup.packages.forEach(function (p) {
            if (!p.id || !Array.isArray(p.items) || self.getSummary(p.id)) return;
            var file = files[p.id] ? new Uint8Array(Buffer.from(files[p.id].data, 'base64')) : null;
            var summary = summaryOf(p.id, p, p.fileName, p.fileSize || (file ? file.length : null), p.importedAt || new Date().toISOString());
            self.writeParsed(summary, p, file);
            n.packages++;
        });
        var names = backup.resourceNames || {}, have = self.listResourceNames();
        Object.keys(names).forEach(function (k) {
            if (names[k] && have[k] !== names[k]) { self.setResourceName(k, names[k]); n.resourceNames++; }
        });
        (Array.isArray(backup.runs) ? backup.runs : []).forEach(function (run) {
            if (run && run.id && !self.getRun(run.id) && RUN_TOOLS.indexOf(run.tool) >= 0 && run.summary) { self.saveRun(run); n.runs++; }
        });
        (backup.harnessImages || []).forEach(function (im) {
            if (!im || !/^[0-9a-f]{64}$/.test(im.id) || !im.data || self.getHarnessImage(im.id)) return;
            self.putHarnessImage(im.id, im.mime || 'application/octet-stream', new Uint8Array(Buffer.from(im.data, 'base64')));
            n.images++;
        });
        (backup.harnesses || []).forEach(function (h) {
            if (!h || !h.id || !Array.isArray(h.revisions) || !h.revisions.length) return;
            if (self.db.prepare('SELECT 1 FROM harnesses WHERE id = ?').get(h.id)) return;
            var revs = h.revisions.filter(function (r) { return r && r.revision > 0 && r.data; });
            if (!revs.length) return;
            var top = Math.max.apply(null, revs.map(function (r) { return r.revision; }));
            self.db.prepare('INSERT INTO harnesses (id, name, created, updated, revision) VALUES (?, ?, ?, ?, ?)')
                .run(h.id, h.name || 'Harness', h.created || revs[0].saved, h.updated || revs[revs.length - 1].saved, Math.max(top, h.revision || 0));
            var ins = self.db.prepare('INSERT INTO harness_revisions (harness_id, revision, saved, note, data_json) VALUES (?, ?, ?, ?, ?)');
            revs.forEach(function (r) { ins.run(h.id, r.revision, r.saved || new Date().toISOString(), r.note || '', JSON.stringify(r.data)); n.revisions++; });
            n.harnesses++;
        });
        (backup.harnessSystems || []).forEach(function (sys) {
            if (!sys || !sys.id || self.db.prepare('SELECT 1 FROM harness_systems WHERE id = ?').get(sys.id)) return;
            self.db.prepare('INSERT INTO harness_systems (id, name, updated, data_json) VALUES (?, ?, ?, ?)').run(sys.id, sys.name || 'System',
                sys.updated || new Date().toISOString(), JSON.stringify({ harnesses: sys.harnesses || [], manual: sys.manual || [],
                    rejected: sys.rejected || [], canNetworks: sys.canNetworks || [] }));
            n.systems++;
        });
        (backup.deviceConfigs || []).forEach(function (d) {
            if (!d || !d.id || DEVICE_KINDS.indexOf(d.kind) < 0 || !d.data || self.getDeviceConfig(d.id)) return;
            self.db.prepare('INSERT INTO device_configs (id, kind, name, file_name, saved, imported, note, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                .run(d.id, d.kind, d.name || d.kind, d.fileName || null, d.saved || null, d.imported || new Date().toISOString(), d.note || '',
                     JSON.stringify(d.data));
            n.devices++;
        });
    });
    return n;
};

/** Re-parse stored files that were imported with an older parser. Returns count updated. */
TuneStore.prototype.reparseStale = function () {
    var self = this, rows = this.db.prepare(
        'SELECT id, imported_at, file_name, file FROM packages WHERE parser_version < ? AND file IS NOT NULL'
    ).all(parser.M1PKG_PARSER_VERSION);
    rows.forEach(function (r) {
        var bytes = new Uint8Array(r.file);
        var parsed = parser.parseM1Pkg(bytes);
        var summary = summaryOf(r.id, parsed, r.file_name, bytes.length, r.imported_at);
        self.transaction(function () { self.writeParsed(summary, parsed, bytes); });
    });
    return rows.length;
};

TuneStore.prototype.getSummary = function (id) {
    var row = this.db.prepare('SELECT summary_json FROM packages WHERE id = ?').get(id);
    return row ? JSON.parse(row.summary_json) : null;
};

/** Summaries, oldest first by the time the tune was saved in M1 Tune. */
TuneStore.prototype.listSummaries = function () {
    return this.db.prepare('SELECT summary_json FROM packages ORDER BY COALESCE(modified, imported_at)').all()
        .map(function (r) { return JSON.parse(r.summary_json); });
};

/** Summary plus items, shaped like parseM1Pkg output. */
TuneStore.prototype.getPackage = function (id) {
    var summary = this.getSummary(id);
    if (!summary) return null;
    summary.items = this.db.prepare(
        'SELECT i.data_json FROM items i JOIN packages p ON p.pk = i.package_pk WHERE p.id = ? ORDER BY i.rowid'
    ).all(id)
        .map(function (r) { return JSON.parse(r.data_json); });
    return summary;
};

TuneStore.prototype.getFile = function (id) {
    var row = this.db.prepare('SELECT file_name, file FROM packages WHERE id = ?').get(id);
    return row && row.file ? { name: row.file_name, data: row.file } : null;
};

TuneStore.prototype.deletePackage = function (id) {
    return this.db.prepare('DELETE FROM packages WHERE id = ?').run(id).changes > 0;
};

/**
 * Value history of one item across all packages (oldest first).
 * cellKey filters to one cell ('' for scalars, 'V[x,y]' or 'X[i]' for tables).
 */
TuneStore.prototype.history = function (itemName, cellKey) {
    var sql = 'SELECT package_id, tune_name, modified, cell_key, value, text_value FROM cell_values WHERE item_name = ?';
    var args = [itemName];
    if (cellKey !== undefined && cellKey !== null) { sql += ' AND cell_key = ?'; args.push(cellKey); }
    sql += ' ORDER BY modified, cell_key';
    var stmt = this.db.prepare(sql);
    return stmt.all.apply(stmt, args);
};

TuneStore.prototype.listResourceNames = function () {
    var map = {};
    this.db.prepare('SELECT key, name FROM resource_names').all().forEach(function (r) { map[r.key] = r.name; });
    return map;
};

TuneStore.prototype.setResourceName = function (key, name) {
    if (name) this.db.prepare('INSERT INTO resource_names (key, name) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET name = excluded.name').run(key, name);
    else this.db.prepare('DELETE FROM resource_names WHERE key = ?').run(key);
};

/** Same format as the browser's Export backup. */
// ---------------------------------------------------------------------------
// Wiring harnesses
// ---------------------------------------------------------------------------

/** Harness summaries, newest first; revision = latest stored revision. */
TuneStore.prototype.listHarnesses = function () {
    return this.db.prepare('SELECT h.id, h.name, h.created, h.updated,' +
        ' (SELECT MAX(revision) FROM harness_revisions r WHERE r.harness_id = h.id) AS revision' +
        ' FROM harnesses h ORDER BY h.updated DESC').all()
        .map(function (r) { return Object.assign({}, r); });
};

/** Latest (or a given) revision: { id, name, created, updated, revision, saved, note, data, revisions, latest }. */
TuneStore.prototype.getHarness = function (id, revision) {
    var h = this.db.prepare('SELECT id, name, created, updated FROM harnesses WHERE id = ?').get(id);
    if (!h) return null;
    var revisions = this.db.prepare('SELECT revision, saved, note FROM harness_revisions WHERE harness_id = ? ORDER BY revision DESC')
        .all(id).map(function (r) { return Object.assign({}, r); });
    if (!revisions.length) return null;
    var latest = revisions[0].revision;
    var rev = this.db.prepare('SELECT revision, saved, note, data_json FROM harness_revisions WHERE harness_id = ? AND revision = ?')
        .get(id, revision || latest);
    if (!rev) return null;
    return Object.assign({}, h, { revision: rev.revision, saved: rev.saved, note: rev.note,
        data: JSON.parse(rev.data_json), revisions: revisions, latest: latest });
};

/**
 * Delete one revision. Returns { latest } (the newest remaining revision), null when the harness or revision
 * doesn't exist, or throws when it is the only revision left (delete the harness instead).
 */
TuneStore.prototype.deleteHarnessRevision = function (id, revision) {
    var self = this;
    return this.transaction(function () {
        var count = self.db.prepare('SELECT COUNT(*) AS n FROM harness_revisions WHERE harness_id = ?').get(id).n;
        var exists = self.db.prepare('SELECT 1 FROM harness_revisions WHERE harness_id = ? AND revision = ?').get(id, revision);
        if (!exists) return null;
        if (count <= 1) throw new Error('This is the only revision; delete the harness instead');
        self.db.prepare('DELETE FROM harness_revisions WHERE harness_id = ? AND revision = ?').run(id, revision);
        return { latest: self.db.prepare('SELECT MAX(revision) AS r FROM harness_revisions WHERE harness_id = ?').get(id).r };
    });
};

/** Save a new revision (creating the harness when id is null). Returns { id, revision }. */
TuneStore.prototype.saveHarness = function (id, name, data, note) {
    var self = this, now = new Date().toISOString();
    return this.transaction(function () {
        var h = id ? self.db.prepare('SELECT revision FROM harnesses WHERE id = ?').get(id) : null;
        if (id && !h) return null;
        var rev = h ? h.revision + 1 : 1;
        if (!h) {
            id = require('crypto').randomUUID();
            self.db.prepare('INSERT INTO harnesses (id, name, created, updated, revision) VALUES (?, ?, ?, ?, ?)')
                .run(id, name, now, now, rev);
        } else {
            self.db.prepare('UPDATE harnesses SET name = ?, updated = ?, revision = ? WHERE id = ?').run(name, now, rev, id);
        }
        self.db.prepare('INSERT INTO harness_revisions (harness_id, revision, saved, note, data_json) VALUES (?, ?, ?, ?, ?)')
            .run(id, rev, now, note || '', JSON.stringify(data));
        return { id: id, revision: rev, saved: now };
    });
};

function systemRecord(r) {
    return Object.assign({ id: r.id, name: r.name, updated: r.updated }, JSON.parse(r.data_json));
}

/** Harness systems: [{ id, name, updated, harnesses, manual, rejected, canNetworks }]. */
TuneStore.prototype.listHarnessSystems = function () {
    return this.db.prepare('SELECT id, name, updated, data_json FROM harness_systems ORDER BY name').all().map(systemRecord);
};

/** Create (id null) or replace a system. Returns the stored record, or null when id doesn't exist. */
TuneStore.prototype.saveHarnessSystem = function (id, system) {
    var now = new Date().toISOString();
    var data = JSON.stringify({ harnesses: system.harnesses || [], manual: system.manual || [], rejected: system.rejected || [],
                                canNetworks: system.canNetworks || [] });
    if (id) {
        if (!this.db.prepare('UPDATE harness_systems SET name = ?, updated = ?, data_json = ? WHERE id = ?').run(system.name, now, data, id).changes) return null;
    } else {
        id = require('crypto').randomUUID();
        this.db.prepare('INSERT INTO harness_systems (id, name, updated, data_json) VALUES (?, ?, ?, ?)').run(id, system.name, now, data);
    }
    return systemRecord(this.db.prepare('SELECT id, name, updated, data_json FROM harness_systems WHERE id = ?').get(id));
};

TuneStore.prototype.deleteHarnessSystem = function (id) {
    return this.db.prepare('DELETE FROM harness_systems WHERE id = ?').run(id).changes > 0;
};

/** Store an image (id = SHA-256 hex of the bytes); storing the same bytes again is a no-op. */
TuneStore.prototype.putHarnessImage = function (id, mime, bytes) {
    this.db.prepare('INSERT INTO harness_images (id, mime, data, created) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
        .run(id, mime, bytes, new Date().toISOString());
};

TuneStore.prototype.getHarnessImage = function (id) {
    var r = this.db.prepare('SELECT mime, data FROM harness_images WHERE id = ?').get(id);
    return r ? { mime: r.mime, data: r.data } : null;
};

/** Delete a harness with its revisions, and take it out of any system. */
TuneStore.prototype.deleteHarness = function (id) {
    var self = this;
    return this.transaction(function () {
        self.listHarnessSystems().forEach(function (s) {
            if (s.harnesses.indexOf(id) < 0) return;
            s.harnesses = s.harnesses.filter(function (h) { return h !== id; });
            self.saveHarnessSystem(s.id, s);
        });
        return self.db.prepare('DELETE FROM harnesses WHERE id = ?').run(id).changes > 0;
    });
};

/**
 * Full backup of everything stored (the same format as the browser's lib/backup.js export):
 *   { format: 'tunercontrol-backup', version: 2, exportedAt, source: 'server',
 *     packages: [parsed package with summary fields], packageFiles: [{ id, name, data (base64 .m1pkg) }],
 *     resourceNames: { key: name }, runs: [full run], harnesses: [{ id, name, created, updated, revision,
 *     revisions: [{ revision, saved, note, data }] }], harnessSystems: [system], harnessImages: [{ id, mime, data (base64) }] }
 */
TuneStore.prototype.exportBackup = function () {
    var self = this, summaries = this.listSummaries();
    return {
        format: 'tunercontrol-backup', version: 2, exportedAt: new Date().toISOString(), source: 'server',
        packages: summaries.map(function (s) { return self.getPackage(s.id); }),
        packageFiles: summaries.map(function (s) {
            var f = self.getFile(s.id);
            return f ? { id: s.id, name: f.name, data: Buffer.from(f.data).toString('base64') } : null;
        }).filter(Boolean),
        resourceNames: this.listResourceNames(),
        runs: this.listRuns(null, true),
        harnesses: this.db.prepare('SELECT id, name, created, updated, revision FROM harnesses ORDER BY created').all().map(function (h) {
            return Object.assign({}, h, { revisions: self.db.prepare(
                'SELECT revision, saved, note, data_json FROM harness_revisions WHERE harness_id = ? ORDER BY revision').all(h.id).map(function (r) {
                    return { revision: r.revision, saved: r.saved, note: r.note || '', data: JSON.parse(r.data_json) };
                }) });
        }),
        harnessSystems: this.listHarnessSystems(),
        harnessImages: this.db.prepare('SELECT id, mime, data FROM harness_images ORDER BY id').all().map(function (r) {
            return { id: r.id, mime: r.mime, data: Buffer.from(r.data).toString('base64') };
        }),
        deviceConfigs: this.listDeviceConfigs().map(function (d) { return self.getDeviceConfig(d.id); })
    };
};

// --- Device configs (car-config/ page) ---------------------------------------------------------------------

var DEVICE_KINDS = ['zestek', 'isolator', 'pdm'];

function deviceRecord(r, full) {
    var rec = { id: r.id, kind: r.kind, name: r.name, fileName: r.file_name, saved: r.saved, imported: r.imported, note: r.note || '' };
    if (full) rec.data = JSON.parse(r.data_json);
    return rec;
}

/** Device config summaries (no data), newest file first. */
TuneStore.prototype.listDeviceConfigs = function () {
    return this.db.prepare('SELECT id, kind, name, file_name, saved, imported, note FROM device_configs ORDER BY COALESCE(saved, imported) DESC')
        .all().map(function (r) { return deviceRecord(r, false); });
};

TuneStore.prototype.getDeviceConfig = function (id) {
    var r = this.db.prepare('SELECT * FROM device_configs WHERE id = ?').get(id);
    return r ? deviceRecord(r, true) : null;
};

/**
 * Store a device config { kind, name, fileName, saved, note, data }. The id is the SHA-256 of JSON.stringify(data), so the same
 * file is stored once: returns { record, duplicate }.
 */
TuneStore.prototype.saveDeviceConfig = function (cfg) {
    if (!cfg || DEVICE_KINDS.indexOf(cfg.kind) < 0) throw new Error('kind must be one of ' + DEVICE_KINDS.join(', '));
    if (!cfg.data || typeof cfg.data !== 'object') throw new Error('data is required');
    var id = require('crypto').createHash('sha256').update(JSON.stringify(cfg.data)).digest('hex');
    var have = this.getDeviceConfig(id);
    if (have) return { record: have, duplicate: true };
    this.db.prepare('INSERT INTO device_configs (id, kind, name, file_name, saved, imported, note, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, cfg.kind, String(cfg.name || cfg.kind), cfg.fileName || null, cfg.saved || null, new Date().toISOString(),
             String(cfg.note || ''), JSON.stringify(cfg.data));
    return { record: this.getDeviceConfig(id), duplicate: false };
};

/** Rename or set the note of a device config. Returns the record, or null when it doesn't exist. */
TuneStore.prototype.updateDeviceConfig = function (id, fields) {
    var have = this.getDeviceConfig(id);
    if (!have) return null;
    this.db.prepare('UPDATE device_configs SET name = ?, note = ? WHERE id = ?').run(
        typeof fields.name === 'string' && fields.name.trim() ? fields.name.trim() : have.name,
        typeof fields.note === 'string' ? fields.note : have.note, id);
    return this.getDeviceConfig(id);
};

TuneStore.prototype.deleteDeviceConfig = function (id) {
    return this.db.prepare('DELETE FROM device_configs WHERE id = ?').run(id).changes > 0;
};

// --- Tuning history: saved analysis runs ---------------------------------------------------------------

var RUN_TOOLS = ['ve', 'transient', 'knock', 'fuel-pressure', 'log-health', 'ignition', 'cl-period', 'pulls'];

function runRecord(r, full) {
    var rec = { id: r.id, tool: r.tool, created: r.created, logName: r.log_name, logTime: r.log_time, serial: r.serial,
                tuneId: r.tune_id, tuneName: r.tune_name, note: r.note || '', summary: JSON.parse(r.summary_json) };
    if (full) {
        var d = JSON.parse(r.data_json);
        rec.settings = d.settings || null;
        rec.data = d.data || null;
    }
    return rec;
}

/** Saved runs, oldest log first (tool null = all tools). full adds settings and detail data. */
TuneStore.prototype.listRuns = function (tool, full) {
    var sql = 'SELECT * FROM runs' + (tool ? ' WHERE tool = ?' : '') + ' ORDER BY COALESCE(log_time, created), created';
    var rows = tool ? this.db.prepare(sql).all(tool) : this.db.prepare(sql).all();
    return rows.map(function (r) { return runRecord(r, full); });
};

TuneStore.prototype.getRun = function (id) {
    var r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    return r ? runRecord(r, true) : null;
};

/** Store a run { tool, logName, logTime, serial, tuneId, tuneName, note, settings, summary, data } (id kept if given). */
TuneStore.prototype.saveRun = function (run) {
    if (!run || RUN_TOOLS.indexOf(run.tool) < 0) throw new Error('tool must be one of ' + RUN_TOOLS.join(', '));
    if (!run.summary || typeof run.summary !== 'object') throw new Error('summary is required');
    var id = run.id && /^[0-9a-zA-Z-]{8,64}$/.test(run.id) ? run.id : require('crypto').randomUUID();
    this.db.prepare('INSERT INTO runs (id, tool, created, log_name, log_time, serial, tune_id, tune_name, note, summary_json, data_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').run(
        id, run.tool, run.created || new Date().toISOString(), run.logName || null, run.logTime || null,
        typeof run.serial === 'number' ? run.serial : null, run.tuneId || null, run.tuneName || null, run.note || '',
        JSON.stringify(run.summary), JSON.stringify({ settings: run.settings || null, data: run.data || null }));
    return this.getRun(id);
};

TuneStore.prototype.setRunNote = function (id, note) {
    return this.db.prepare('UPDATE runs SET note = ? WHERE id = ?').run(String(note || ''), id).changes > 0;
};

TuneStore.prototype.deleteRun = function (id) {
    return this.db.prepare('DELETE FROM runs WHERE id = ?').run(id).changes > 0;
};

module.exports = { TuneStore: TuneStore };
