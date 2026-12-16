/**
 * harness/harness-model.js — Wiring harness model: workbook import/export, endpoint resolution
 * and consistency checks.
 *
 * Model (plain JSON, stored as-is):
 *   { name, sheets: [{ name, kind: 'connectors' | 'splices' }],
 *     connectors: [{ id, title, sheet, connector, boot, mateConn, matePin, notes, columns, chassisFunction (show that column),
 *                    seal, plug, lock (optional part numbers for the BOM: wire seal per wired cavity, cavity plug per empty one,
 *                    secondary lock / wedgelock per connector),
 *                    pins: [{ cavity, terminal, wirePn, wire, function, note, remote, chassis, cable }] }],
 *     splices:    [{ id, sheet, type, boot, notes, columns,
 *                    wires: [{ end, wirePn, wire, function }] }] }
 * Connectors and splices may have images: [{ id, mime, w, h, caption }] (w/h in pixels). Image bytes are
 * stored separately (harness-store.js) and referenced by id = SHA-256 of the bytes. Straight after
 * harnessFromWorkbook() an image has { data, mime, w, h } instead of an id until it is stored.
 *
 * Workbook layout (one block per connector or splice, blank rows between blocks):
 *   <title>
 *   CONNECTOR | <part>          (or SPLICE | <type>)
 *   BOOT | …, MATE CONN | …, MATE PIN | …, NOTES | …  (and WIRE SEAL | …, CAVITY PLUG | …, WEDGELOCK | … when given)
 *   Location | Pin | Conductor Part Number | Conductor Description | ECU Function | <note column> |
 *     Remote Connection [| Chassis Function]           (splices: Location | Part Number | Description | Function)
 *   The first seven pin columns are read by position (headings may differ); Chassis Function by its heading, anywhere
 *   after them. Other columns (e.g. an old Status column) are not read.
 *   one row per cavity (splices: one row per wire end)
 *
 * Remote connections are "CONNECTOR.CAVITY" (e.g. M142.C.14, CHAS.A.f) or a splice name.
 */

var HARNESS_PIN_FIELDS = ['cavity', 'terminal', 'wirePn', 'wire', 'function', 'note', 'remote'];
var HARNESS_PIN_COLUMNS = ['Location', 'Pin', 'Conductor Part Number', 'Conductor Description', 'ECU Function',
    'Notes', 'Remote Connection'];
/** Free text: what the wire connects to outside this harness. An optional column, switched on per connector. */
var HARNESS_CHASSIS_COLUMN = 'Chassis Function';
/**
 * The multi-conductor cable a wire belongs to (harness-cable.js): a name, "-" for none, or blank to leave it to detection. An
 * optional column of connectors and splices, always shown in the editor and written when a row of the block names a cable.
 */
var HARNESS_CABLE_COLUMN = 'Cable';
var HARNESS_WIRE_FIELDS = ['end', 'wirePn', 'wire', 'function'];
var HARNESS_WIRE_COLUMNS = ['Location', 'Conductor Part Number', 'Conductor Description', 'Function'];
var HARNESS_HEADER_FIELDS = { CONNECTOR: 'connector', SPLICE: 'type', BOOT: 'boot', 'MATE CONN': 'mateConn',
    'MATE PIN': 'matePin', NOTES: 'notes', 'WIRE SEAL': 'seal', 'CAVITY PLUG': 'plug', WEDGELOCK: 'lock' };
/** Connector header rows written only when they have a value (older workbooks don't have them). */
var HARNESS_OPTIONAL_HEADERS = [['WIRE SEAL', 'seal'], ['CAVITY PLUG', 'plug'], ['WEDGELOCK', 'lock']];

/** Remote values that mean "no connection". */
var HARNESS_NO_REMOTE = /^(|n\/a|na|none|empty|-|unused|not used|open)$/i;
/**
 * Valid ends that need no other end in this harness. A note may follow in brackets, or the keyword may be the bracket at the end:
 *   Unterminated — connected at this end only, on purpose (e.g. a shield drain grounded at one end)
 *   Eyelet       — a ring terminal on a stud or bolt: "Eyelet (chassis ground)", "Chassis Ground (Eyelet)"
 *   Battery      — the battery post; "+" / "-" (or pos/neg) gives the side: "Battery +", "Battery (-)"
 *   Device       — wired straight into a device with no connector of its own here: "Device (fuel pump)", "Horn (Device)"
 */
var HARNESS_TERMINALS = { unterminated: 'Unterminated', eyelet: 'Eyelet', battery: 'Battery', device: 'Device' };
var HARNESS_TERMINAL = /^(unterminated|eyelet|battery|device)\s*(\+|-|pos(?:itive)?|neg(?:ative)?)?\s*(?:\((.*)\))?$/i;
var HARNESS_TERMINAL_AFTER = /^(.+?)\s*\((unterminated|eyelet|battery|device)\s*(\+|-|pos(?:itive)?|neg(?:ative)?)?\)$/i;

/** { terminal, polarity, note, label } for a HARNESS_TERMINAL value, else null. */
function harnessTerminal(t) {
    var m = t.match(HARNESS_TERMINAL), kw, pol, note;
    if (m) { kw = m[1]; pol = m[2]; note = harnessText(m[3]); }
    else if ((m = t.match(HARNESS_TERMINAL_AFTER))) { kw = m[2]; pol = m[3]; note = harnessText(m[1]); }
    else return null;
    var terminal = HARNESS_TERMINALS[kw.toLowerCase()];
    if (!pol && terminal === 'Battery' && /^(\+|-|pos(itive)?|neg(ative)?)$/i.test(note)) { pol = note; note = ''; }
    var polarity = !pol ? '' : /^(\+|pos)/i.test(pol) ? '+' : '\u2212';
    return { terminal: terminal, polarity: polarity, note: note, label: terminal + (polarity ? ' ' + polarity : '') };
}

/** Wire values that mean "no wire in this cavity". */
var HARNESS_NO_WIRE = /^(|n\/a|na|none|empty|-|unused|not used|sealing pin|seal|plug)$/i;

/** Cell text, trimmed. Zero-width characters (pasted from web pages or Word) are dropped and non-breaking spaces become spaces. */
function harnessText(v) {
    return v === null || v === undefined ? '' : String(v).replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').replace(/\u00A0/g, ' ').trim();
}

/**
 * A connector's pin fields in the editor: the seven fixed ones, plus Chassis Function when it is switched on and Cable when a
 * cavity names a cable or withCable (the connector has cable wires).
 */
function harnessPinFields(connector, withCable) {
    var fields = connector && connector.chassisFunction ? HARNESS_PIN_FIELDS.concat('chassis') : HARNESS_PIN_FIELDS;
    return withCable || hmHasCable(connector) ? fields.concat('cable') : fields;
}

/** Whether a connector's cavities or a splice's rows name a cable. */
function hmHasCable(block) {
    return !!block && (block.pins || block.wires || []).some(function (p) { return harnessText(p.cable); });
}

/** A splice's wire fields: the four fixed ones, plus Cable when withCable or one of its rows names a cable. */
function harnessSpliceFields(splice, withCable) {
    return withCable || hmHasCable(splice) ? HARNESS_WIRE_FIELDS.concat('cable') : HARNESS_WIRE_FIELDS;
}

/** Headings for a splice's wire fields: its own spreadsheet headings, and Cable. */
function harnessSpliceColumns(splice, fields) {
    return fields.map(function (f, k) {
        return f === 'cable' ? HARNESS_CABLE_COLUMN : (splice && splice.columns && splice.columns[k]) || HARNESS_WIRE_COLUMNS[k] || f;
    });
}

/** Pin fields written on export: Chassis Function also when it is switched off but a cavity has some (off only hides it); Cable when a cavity names one. */
function harnessPinExportFields(connector) {
    var fields = connector.chassisFunction || connector.pins.some(function (p) { return harnessText(p.chassis); })
        ? HARNESS_PIN_FIELDS.concat('chassis') : HARNESS_PIN_FIELDS;
    return hmHasCable(connector) ? fields.concat('cable') : fields;
}

/** Bring a stored model up to date: a harness-wide Chassis Function switch (before 2026-10) becomes one per connector. */
function harnessUpgrade(model) {
    if (model && model.chassisFunction !== undefined) {
        if (model.chassisFunction) model.connectors.forEach(function (c) { c.chassisFunction = true; });
        delete model.chassisFunction;
    }
    // Cavities imported before number cells were read as Excel shows them: "26.0" → "26" (connections say M142.A.26).
    if (model) {
        model.connectors.forEach(function (c) {
            c.pins.forEach(function (p) { if (/^\d+\.0+$/.test(p.cavity)) p.cavity = p.cavity.replace(/\.0+$/, ''); });
        });
    }
    return model;
}

/**
 * Headings for a connector's pin fields: its own spreadsheet headings, except ECU Function, Remote Connection and Chassis Function
 * (the remote column is read by position, so a sheet's own heading there — e.g. "PDM Data (if relevant)" — is not what it holds).
 */
function harnessPinColumns(block, fields) {
    return fields.map(function (f, k) {
        if (f === 'function') return 'ECU Function';
        if (f === 'remote') return 'Remote Connection';
        if (f === 'chassis') return HARNESS_CHASSIS_COLUMN;
        if (f === 'cable') return HARNESS_CABLE_COLUMN;
        return (block && block.columns && block.columns[k]) || HARNESS_PIN_COLUMNS[k] || f;
    });
}

/**
 * Connector id used in remote references: "MoTeC M142 A - 34 Way" → "M142.A", "MoTeC E888 B - 26 Way" →
 * "E888.B"; otherwise the title.
 */
function harnessConnectorId(title) {
    var m = title.match(/^motec\s+([a-z]?\d{3,4})\s+([a-d])\b/i);
    return m ? m[1].toUpperCase() + '.' + m[2].toUpperCase() : title;
}

// ---------------------------------------------------------------------------
// Workbook import / export
// ---------------------------------------------------------------------------

/** Build a model from readXlsx() output. Sheets without connector/splice blocks are ignored. */
function harnessFromWorkbook(workbook, name) {
    var model = { name: name || 'Harness', sheets: [], connectors: [], splices: [] };
    workbook.sheets.forEach(function (sheet) {
        var rows = sheet.rows.map(function (r) { return (r || []).map(harnessText); });
        var kind = null, block = null, inTable = false, starts = [], chassisCol = -1, cableCol = -1;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i], first = r[0] || '';
            if (!r.some(function (v) { return v !== ''; })) { inTable = false; continue; }
            var next = rows[i + 1] ? rows[i + 1][0] || '' : '';
            if (next === 'CONNECTOR' || next === 'SPLICE') {
                var title = first;
                if (next === 'CONNECTOR') {
                    block = { id: harnessConnectorId(title), title: title, sheet: sheet.name, connector: '', boot: '',
                              mateConn: '', matePin: '', notes: '', columns: HARNESS_PIN_COLUMNS.slice(), chassisFunction: false,
                              pins: [], images: [] };
                    model.connectors.push(block);
                } else {
                    block = { id: title, sheet: sheet.name, type: '', boot: '', notes: '',
                              columns: HARNESS_WIRE_COLUMNS.slice(), wires: [], images: [] };
                    model.splices.push(block);
                }
                starts.push({ row: i, block: block });
                if (!kind) kind = next === 'CONNECTOR' ? 'connectors' : 'splices';
                inTable = false;
                continue;
            }
            if (!block) continue;
            if (!inTable && HARNESS_HEADER_FIELDS[first]) { block[HARNESS_HEADER_FIELDS[first]] = r[1] || ''; continue; }
            if (first === 'Location') {
                inTable = true;
                block.columns = r.slice(0, block.pins ? HARNESS_PIN_FIELDS.length : 4).map(function (h, k) {
                    return h || (block.pins ? HARNESS_PIN_COLUMNS : HARNESS_WIRE_COLUMNS)[k];
                });
                chassisCol = -1;
                cableCol = -1;
                if (block.pins) block.columns[4] = 'ECU Function';   // "Engine Function", "Function" … in older sheets
                for (var h = block.pins ? HARNESS_PIN_FIELDS.length : HARNESS_WIRE_FIELDS.length; h < r.length; h++) {
                    var head = r[h].toLowerCase();
                    if (block.pins && head === HARNESS_CHASSIS_COLUMN.toLowerCase() && chassisCol < 0) { chassisCol = h; block.chassisFunction = true; }
                    if (head === HARNESS_CABLE_COLUMN.toLowerCase() && cableCol < 0) cableCol = h;
                }
                continue;
            }
            if (!inTable) continue;
            var fields = block.pins ? HARNESS_PIN_FIELDS : HARNESS_WIRE_FIELDS, rec = {};
            fields.forEach(function (f, k) { rec[f] = r[k] || ''; });
            if (block.pins) rec.chassis = chassisCol >= 0 ? r[chassisCol] || '' : '';
            rec.cable = cableCol >= 0 ? r[cableCol] || '' : '';
            (block.pins || block.wires).push(rec);
        }
        if (kind) model.sheets.push({ name: sheet.name, kind: kind });
        // Pictures belong to the block whose title row is the last one at or above the picture's top.
        (sheet.images || []).slice().sort(function (a, b) { return a.row - b.row || a.col - b.col; }).forEach(function (im) {
            if (!starts.length) return;
            var owner = starts[0].block;
            starts.forEach(function (st) { if (st.row <= im.row) owner = st.block; });
            owner.images.push({ data: im.data, mime: im.mime, w: Math.round(im.cx / 9525), h: Math.round(im.cy / 9525), caption: '' });
        });
    });
    if (!model.connectors.length && !model.splices.length) {
        throw new Error('No connector or splice blocks found. Each block needs a title row followed by a ' +
            '"CONNECTOR" or "SPLICE" row and a "Location" header row.');
    }
    return model;
}

/**
 * The harness's sheets in order, each with its connectors and splices: [{ name, connectors, splices }]. Sheet names match
 * ignoring case and extra spaces ("Subharness", "subharness ", "Sub  harness" are not the same, but the first two are);
 * the first spelling seen is used. Blocks with no sheet go on "Connectors" / "Splices".
 */
function harnessSheetGroups(model) {
    var groups = [], byKey = {};
    function group(name) {
        var n = harnessText(name).replace(/\s+/g, ' '), key = n.toLowerCase();
        return byKey[key] || (byKey[key] = groups[groups.push({ name: n, connectors: [], splices: [] }) - 1]);
    }
    model.sheets.forEach(function (s) { group(s.name); });
    model.connectors.forEach(function (c) { group(harnessText(c.sheet) || 'Connectors').connectors.push(c); });
    model.splices.forEach(function (s) { group(harnessText(s.sheet) || 'Splices').splices.push(s); });
    return groups;
}

/** Largest size of a picture in an exported workbook (px); bigger ones are scaled down, keeping their shape. */
var HARNESS_XLSX_IMAGE_MAX = { w: 320, h: 240 };

/**
 * Sheets for writeXlsx() in the same block layout harnessFromWorkbook() reads (one per sheet that has blocks), styled: a dark title row per block, shaded
 * header lines, headings and alternating light/dark rows in the pin and wire tables. `imageData` maps image id → bytes
 * (Uint8Array); images without bytes there are left out. Pictures go next to their block (column I, or after a Cable column), at most
 * HARNESS_XLSX_IMAGE_MAX in size, and the next block starts below them.
 */
function harnessToWorkbook(model, imageData) {
    // Sheets with no connectors or splices are left out (a workbook still needs one sheet).
    var groups = harnessSheetGroups(model).filter(function (g) { return g.connectors.length || g.splices.length; });
    if (!groups.length) groups = [{ name: harnessText(model.name) || 'Connectors', connectors: [], splices: [] }];
    return groups.map(function (sheet) {
        var rows = [], bold = [], images = [], styles = {};
        function fill(style, n) { var a = []; for (var i = 0; i < n; i++) a.push(style); return a; }
        function block(title, header, columns, records, fields, blockImages) {
            if (rows.length) rows.push([]);
            var span = columns.length, row = rows.length, picBottom = row;
            (blockImages || []).forEach(function (im) {
                var data = im.data || (imageData && im.id ? imageData[im.id] : null);
                if (!data) return;
                var w = im.w || 300, h = im.h || 300, k = Math.min(1, HARNESS_XLSX_IMAGE_MAX.w / w, HARNESS_XLSX_IMAGE_MAX.h / h);
                w = Math.round(w * k); h = Math.round(h * k);
                images.push({ row: picBottom, col: Math.max(8, span), cx: w * 9525, cy: h * 9525, mime: im.mime, data: data });
                picBottom += Math.ceil(h / 20) + 1;   // ~20 px per default row
            });
            styles[rows.length] = fill('title', span);
            rows.push([title]);
            header.forEach(function (h) {
                styles[rows.length] = ['metaKey'].concat(fill('meta', span - 1));
                rows.push([h[0], h[1] || '']);
            });
            bold.push(rows.length);
            styles[rows.length] = fill('header', span);
            rows.push(columns.slice());
            records.forEach(function (rec, i) {
                styles[rows.length] = fill(i % 2 ? 'band1' : 'band0', span);
                rows.push(fields.map(function (f) { return rec[f] || ''; }));
            });
            while (rows.length < picBottom) rows.push([]);   // keep the next block clear of the pictures
        }
        sheet.connectors.forEach(function (c) {
            block(c.title || c.id, [['CONNECTOR', c.connector], ['BOOT', c.boot], ['MATE CONN', c.mateConn],
                ['MATE PIN', c.matePin], ['NOTES', c.notes]].concat(HARNESS_OPTIONAL_HEADERS.filter(function (h) { return harnessText(c[h[1]]); })
                .map(function (h) { return [h[0], c[h[1]]]; })), harnessPinColumns(c, harnessPinExportFields(c)), c.pins, harnessPinExportFields(c), c.images);
        });
        sheet.splices.forEach(function (s) {
            block(s.id, [['SPLICE', s.type], ['BOOT', s.boot], ['NOTES', s.notes]],
                harnessSpliceColumns(s, harnessSpliceFields(s)), s.wires, harnessSpliceFields(s), s.images);
        });
        return { name: sheet.name, rows: rows, bold: bold, rowStyles: styles, images: images, widths: [16, 18, 22, 34, 40, 26, 22, 22, 18] };
    });
}

// ---------------------------------------------------------------------------
// Endpoint resolution
// ---------------------------------------------------------------------------

/** Lookup tables for resolving remote references; rebuild after edits. */
function harnessIndex(model) {
    var connectors = {}, splices = {}, lower = {};
    model.connectors.forEach(function (c) {
        var pins = {};
        c.pins.forEach(function (p) { if (p.cavity !== '') pins[p.cavity] = p; });
        connectors[c.id] = { connector: c, pins: pins };
        lower[c.id.toLowerCase()] = { kind: 'connector', id: c.id };
    });
    model.splices.forEach(function (s) {
        splices[s.id] = s;
        lower[s.id.toLowerCase()] = { kind: 'splice', id: s.id };
    });
    // Longest ids first so "SPARE.A" wins over "SPARE" when both exist.
    var ids = Object.keys(connectors).sort(function (a, b) { return b.length - a.length; });
    return { connectors: connectors, splices: splices, lower: lower, ids: ids };
}

/**
 * Resolve a remote reference.
 * Returns { kind: 'none' } (+ terminal, polarity, note, label for a HARNESS_TERMINAL end) | { kind: 'pin', connector, cavity, pin|null } | { kind: 'splice', splice }
 *       | { kind: 'external', text } (no dot: CHASSIS, SHIELD …) | { kind: 'unknown', text },
 * plus caseOnly (matched ignoring case) and extra (trailing text such as " (X107.H)" that was ignored).
 */
function harnessResolve(index, text) {
    var t = harnessText(text);
    if (HARNESS_NO_REMOTE.test(t)) return { kind: 'none' };
    var term = harnessTerminal(t);
    if (term) { term.kind = 'none'; return term; }
    var extra = '', m = t.match(/^(\S+)\s+\(.*\)$/);
    if (m) { extra = t.slice(m[1].length).trim(); t = m[1]; }
    function attempt(s, ci) {
        var key = ci ? s.toLowerCase() : s;
        if (ci ? index.lower[key] && index.lower[key].kind === 'splice' : index.splices[key]) {
            return { kind: 'splice', splice: index.splices[ci ? index.lower[key].id : key] };
        }
        for (var i = 0; i < index.ids.length; i++) {
            var id = index.ids[i], cmp = ci ? id.toLowerCase() : id;
            if (key.indexOf(cmp + '.') === 0 && key.length > cmp.length + 1) {
                var cavity = s.slice(id.length + 1), entry = index.connectors[id], pin = entry.pins[cavity] || null;
                if (!pin && ci) {
                    for (var c in entry.pins) if (c.toLowerCase() === cavity.toLowerCase()) { pin = entry.pins[c]; cavity = c; break; }
                }
                return { kind: 'pin', connector: entry.connector, cavity: cavity, pin: pin };
            }
        }
        return null;
    }
    var r = attempt(t, false);
    if (!r) { r = attempt(t, true); if (r) r.caseOnly = true; }
    if (!r) r = t.indexOf('.') < 0 ? { kind: 'external', text: t } : { kind: 'unknown', text: t };
    if (extra) r.extra = extra;
    return r;
}

function harnessEndpointName(connectorId, cavity) {
    return connectorId + '.' + cavity;
}

function harnessHasWire(rec) {
    return !HARNESS_NO_WIRE.test(harnessText(rec.wirePn)) || !HARNESS_NO_WIRE.test(harnessText(rec.wire));
}

/** Edit distance, for "did you mean" suggestions. */
function harnessDistance(a, b) {
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
        cur = [i];
        for (j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return prev[b.length];
}

/** Closest existing endpoint name to an unresolved reference, or null. */
function harnessSuggest(model, text) {
    var best = null, bestD = Infinity, t = text.toLowerCase();
    function squash(s) { return s.toLowerCase().replace(/[^a-z0-9]/g, ''); }
    function consider(name) {
        // Same characters apart from dots/case ("M142.D15" → "M142.D.15") beats any other near miss.
        var d = squash(name) === squash(text) ? -1 : harnessDistance(t, name.toLowerCase());
        if (d < bestD) { bestD = d; best = name; }
    }
    model.splices.forEach(function (s) { consider(s.id); });
    model.connectors.forEach(function (c) {
        c.pins.forEach(function (p) { if (p.cavity !== '') consider(harnessEndpointName(c.id, p.cavity)); });
    });
    return best && (bestD <= 1 || (bestD === 2 && t.length >= 10)) ? best : null;
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/**
 * Consistency checks. Returns [{ severity: 'error' | 'warning', where, message, target, ref, fix }]:
 *   where  — endpoint or block the issue belongs to ("M142.C.1", "M142.SPL.0VA1")
 *   target — related endpoint/block to jump to, or null
 *   ref    — the row it came from: { kind: 'pin' | 'wire', block, index } (null for block-level issues)
 *   fix    — suggested replacement for that row's remote/end (unknown references only), or null
 */
function harnessCheck(model) {
    var index = harnessIndex(model), issues = [], reported = {}, ref = null;
    function add(severity, where, message, target, fix) {
        issues.push({ severity: severity, where: where, message: message, target: target || null, ref: ref, fix: fix || null });
    }
    function pairOnce(tag, a, b) {
        var key = tag + ':' + [a, b].sort().join('|');
        if (reported[key]) return false;
        reported[key] = true;
        return true;
    }

    var seen = {};
    ref = null;
    model.connectors.concat(model.splices).forEach(function (b) {
        if (!b.id) add('error', '(unnamed)', 'A ' + (b.pins ? 'connector' : 'splice') + ' has no name.');
        else if (seen[b.id.toLowerCase()]) add('error', b.id, 'Name "' + b.id + '" is used by more than one connector or splice.');
        seen[(b.id || '').toLowerCase()] = true;
    });

    function sameWire(a, b, here, there) {
        var pa = harnessText(a.wirePn), pb = harnessText(b.wirePn);
        if (pa && pb && !HARNESS_NO_WIRE.test(pa) && !HARNESS_NO_WIRE.test(pb) && pa !== pb && pairOnce('wire', here, there)) {
            add('warning', here, 'Wire part number differs from the other end ' + there + ': "' + pa + '" vs "' + pb + '".', there);
        }
    }

    function describe(r, raw, here, wire, backOk) {
        if (r.caseOnly) add('warning', here, '"' + raw + '" only matches ignoring upper/lower case.', null);
        if (r.extra) add('warning', here, 'Extra text "' + r.extra + '" after the connection was ignored.', null);
        if (r.kind === 'unknown') {
            var s = harnessSuggest(model, r.text);
            add('error', here, 'Goes to "' + r.text + '", which is not a connector pin or splice in this harness' +
                (s ? ' — did you mean ' + s + '?' : '.'), s, s);
            return;
        }
        if (r.kind === 'external') {
            add('warning', here, 'Goes to "' + r.text + '", which is not defined in this harness.', null);
            return;
        }
        if (r.kind === 'pin') {
            var there = harnessEndpointName(r.connector.id, r.cavity);
            if (!r.pin) { add('error', here, 'Goes to ' + there + ', but ' + r.connector.id + ' has no cavity "' + r.cavity + '".', null); return; }
            var back = harnessResolve(index, r.pin.remote);
            if (!backOk(back) && pairOnce('link', here, there)) {
                add('error', here, 'Goes to ' + there + ', but ' + there + ' goes to ' +
                    (back.terminal === 'Unterminated' ? 'nothing (Unterminated)' : back.terminal ? back.label : back.kind === 'none' ? 'nothing' : '"' + harnessText(r.pin.remote) + '"') + '.', there);
            }
            if (harnessHasWire(wire) && !harnessHasWire(r.pin) && pairOnce('empty', here, there)) {
                add('warning', here, 'Has a wire, but ' + there + ' has no wire listed.', there);
            }
            sameWire(wire, r.pin, here, there);
        }
        if (r.kind === 'splice') {
            // `here` is a connector endpoint, or a splice name when two splices are chained together.
            var listed = null;
            r.splice.wires.forEach(function (w) {
                var e = harnessResolve(index, w.end);
                if ((e.kind === 'pin' && harnessEndpointName(e.connector.id, e.cavity) === here) ||
                    (e.kind === 'splice' && e.splice.id === here)) listed = w;
            });
            if (!listed && pairOnce('link', here, r.splice.id)) {
                add('error', here, 'Goes to splice ' + r.splice.id + ', but the splice does not list ' + here + '.', r.splice.id);
            } else if (listed) sameWire(wire, listed, here, r.splice.id);
        }
    }

    model.connectors.forEach(function (c) {
        var cavities = {};
        c.pins.forEach(function (p, i) {
            ref = { kind: 'pin', block: c.id, index: i };
            var here = harnessEndpointName(c.id, p.cavity);
            if (p.cavity === '') { add('error', c.id, 'A row has no cavity/location.'); return; }
            if (cavities[p.cavity]) add('error', here, 'Cavity "' + p.cavity + '" appears more than once in ' + c.id + '.');
            cavities[p.cavity] = true;
            var r = harnessResolve(index, p.remote);
            if (r.terminal) {
                if (!harnessHasWire(p)) add('warning', here, 'Marked ' + r.terminal + ' but no wire listed.');
                return;
            }
            if (r.kind === 'none') {
                if (harnessHasWire(p)) {
                    add('warning', here, 'Has a wire (' + (p.wire || p.wirePn) + ') but no remote connection. If it is connected at this end ' +
                        'only on purpose, write Unterminated (or Eyelet, Battery, Device for a ring terminal, the battery, a device).');
                }
                return;
            }
            if (!harnessHasWire(p)) add('warning', here, 'Has a remote connection but no wire listed.');
            describe(r, harnessText(p.remote), here, p, function (back) {
                return back.kind === 'pin' && back.connector.id === c.id && back.cavity === p.cavity;
            });
        });
    });

    model.splices.forEach(function (s) {
        ref = null;
        if (s.wires.length < 2) add('warning', s.id, 'Splice joins fewer than two wires.');
        s.wires.forEach(function (w, i) {
            ref = { kind: 'wire', block: s.id, index: i };
            var r = harnessResolve(index, w.end), raw = harnessText(w.end);
            if (r.terminal) return;   // a wire that leaves the splice to an eyelet, the battery, or nothing on purpose
            if (r.kind === 'none') { add('error', s.id, 'A wire in the splice has no location.'); return; }
            if (r.kind === 'splice' && r.splice.id === s.id) { add('error', s.id, 'Splice lists itself as a wire end.'); return; }
            describe(r, raw, s.id, w, function (back) { return back.kind === 'splice' && back.splice.id === s.id; });
        });
    });
    ref = null;
    return issues;
}

// ---------------------------------------------------------------------------
// Sub-harness sheets
// ---------------------------------------------------------------------------

/**
 * Sheets that look like separate harnesses: a sheet holding a connector whose name is also used on
 * another sheet (the two halves of a mating pair, e.g. a sub-harness's TRANS plug and the main harness's
 * TRANS socket). Returns [{ sheet, shared: [ids] }] for the sheet with fewer blocks of each such pair.
 */
function harnessSplitCandidates(model) {
    var bySheet = {}, sheetsOf = {};
    model.connectors.concat(model.splices).forEach(function (b) {
        bySheet[b.sheet] = (bySheet[b.sheet] || 0) + 1;
        (sheetsOf[b.id] = sheetsOf[b.id] || []).push(b.sheet);
    });
    var out = {};
    Object.keys(sheetsOf).forEach(function (id) {
        var sheets = sheetsOf[id].filter(function (s, i, a) { return a.indexOf(s) === i; });
        if (sheets.length < 2) return;
        sheets.sort(function (a, b) { return bySheet[b] - bySheet[a]; });
        sheets.slice(1).forEach(function (s) { (out[s] = out[s] || []).push(id); });
    });
    return Object.keys(out).map(function (s) { return { sheet: s, shared: out[s] }; });
}

/** Move the blocks on `sheet` into a model of their own. Returns { main, sub }. */
function harnessSplitSheet(model, sheet, subName) {
    function on(b) { return b.sheet === sheet; }
    function off(b) { return b.sheet !== sheet; }
    return {
        main: Object.assign({}, model, { sheets: model.sheets.filter(function (s) { return s.name !== sheet; }),
            connectors: model.connectors.filter(off), splices: model.splices.filter(off) }),
        sub: { name: subName || sheet, sheets: model.sheets.filter(function (s) { return s.name === sheet; }),
            connectors: model.connectors.filter(on), splices: model.splices.filter(on) }
    };
}

// ---------------------------------------------------------------------------
// Adding blocks from another workbook
// ---------------------------------------------------------------------------

/** A name not used by any connector or splice in the models: id_2, id_3, … */
function harnessFreeId(models, id) {
    var used = {};
    models.forEach(function (m) {
        m.connectors.concat(m.splices).forEach(function (b) { used[b.id.toLowerCase()] = true; });
    });
    if (!used[id.toLowerCase()]) return id;
    for (var n = 2; ; n++) if (!used[(id + '_' + n).toLowerCase()]) return id + '_' + n;
}

/** The block in `model` with this id, ignoring case (names are unique that way). */
function harnessFindBlock(model, id) {
    var lower = id.toLowerCase();
    return model.connectors.concat(model.splices).filter(function (b) { return b.id.toLowerCase() === lower; })[0] || null;
}

/**
 * Copy blocks from `incoming` (a model read from another workbook) into `model`, in place.
 * picks: [{ id, action: 'add' | 'replace' | 'rename', newId }] — ids of incoming blocks; blocks not listed are left out.
 *   add     — the name is free in `model`
 *   replace — swap the block in `model` that has this name for the incoming one, in the same place
 *   rename  — add it as newId; connections among the incoming blocks that pointed at it are renamed too
 * Connections from the incoming blocks to names not brought in are kept as written, so they reach blocks already in `model`.
 * Each block keeps its sheet, spelled like a matching sheet in `model`. Returns { added, replaced, renamed: [[from, to]] }.
 */
function harnessMergeBlocks(model, incoming, picks) {
    var byId = {}, out = { added: [], replaced: [], renamed: [] };
    incoming.connectors.concat(incoming.splices).forEach(function (b) { byId[b.id] = b; });
    var index = harnessIndex(incoming), renames = {};
    picks.forEach(function (p) { if (p.action === 'rename' && byId[p.id]) renames[p.id] = harnessText(p.newId); });
    function copy(b) {
        var c = JSON.parse(JSON.stringify(b, function (k, v) { return k === 'data' ? undefined : v; }));
        // Image bytes: keep the same Uint8Array (JSON would turn it into an object).
        if (b.images) c.images = b.images.map(function (im, i) { return Object.assign(c.images[i], im.data ? { data: im.data } : {}); });
        return c;
    }
    function rename(rec, field) {
        var t = harnessText(rec[field]);
        if (!t) return;
        var r = harnessResolve(index, t);
        if (r.kind === 'pin' && renames[r.connector.id]) rec[field] = renames[r.connector.id] + '.' + r.cavity + (r.extra ? ' ' + r.extra : '');
        else if (r.kind === 'splice' && renames[r.splice.id]) rec[field] = renames[r.splice.id] + (r.extra ? ' ' + r.extra : '');
    }
    var sheets = harnessSheetGroups(model);
    function sheetName(name, fallback) {
        var n = harnessText(name).replace(/\s+/g, ' ') || fallback;
        var same = sheets.filter(function (s) { return s.name.toLowerCase() === n.toLowerCase(); })[0];
        return same ? same.name : n;
    }
    picks.forEach(function (p) {
        var src = byId[p.id];
        if (!src || ['add', 'replace', 'rename'].indexOf(p.action) < 0) return;
        var isConnector = !!src.pins, list = isConnector ? model.connectors : model.splices, b = copy(src);
        (isConnector ? b.pins : b.wires).forEach(function (rec) { rename(rec, isConnector ? 'remote' : 'end'); });
        b.sheet = sheetName(src.sheet, isConnector ? 'Connectors' : 'Splices');
        if (!model.sheets.some(function (s) { return s.name.toLowerCase() === b.sheet.toLowerCase(); })) {
            model.sheets.push({ name: b.sheet, kind: isConnector ? 'connectors' : 'splices' });
        }
        var old = harnessFindBlock(model, p.action === 'rename' ? renames[p.id] : src.id);
        if (p.action === 'replace' && old && !!old.pins === isConnector) {
            list[list.indexOf(old)] = b;
            out.replaced.push(b.id);
            return;
        }
        if (old) throw new Error('"' + (p.action === 'rename' ? renames[p.id] : src.id) + '" is already used in this harness.');
        if (p.action === 'rename') {
            if (!renames[p.id]) throw new Error('A new name is needed for ' + src.id + '.');
            b.id = renames[p.id];
            if (isConnector && b.title === src.id) b.title = b.id;
            out.renamed.push([src.id, b.id]);
        } else out.added.push(b.id);
        list.push(b);
    });
    return out;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        harnessFromWorkbook: harnessFromWorkbook, harnessToWorkbook: harnessToWorkbook, harnessIndex: harnessIndex,
        harnessResolve: harnessResolve, harnessCheck: harnessCheck, harnessConnectorId: harnessConnectorId,
        harnessHasWire: harnessHasWire, harnessEndpointName: harnessEndpointName, harnessText: harnessText,
        harnessSplitCandidates: harnessSplitCandidates, harnessSheetGroups: harnessSheetGroups, harnessSplitSheet: harnessSplitSheet,
        harnessMergeBlocks: harnessMergeBlocks, harnessFreeId: harnessFreeId, harnessFindBlock: harnessFindBlock,
        harnessPinFields: harnessPinFields, harnessSpliceFields: harnessSpliceFields, harnessSpliceColumns: harnessSpliceColumns, harnessPinExportFields: harnessPinExportFields, harnessPinColumns: harnessPinColumns,
        harnessUpgrade: harnessUpgrade, HARNESS_CABLE_COLUMN: HARNESS_CABLE_COLUMN,
        HARNESS_PIN_FIELDS: HARNESS_PIN_FIELDS, HARNESS_WIRE_FIELDS: HARNESS_WIRE_FIELDS
    };
}
