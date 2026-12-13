/**
 * car-config/car-names.js — Wheel names for the M1's FIRMWARE channels, for pages other than Car Config (the M1 Config Viewer's
 * Firmware I/O tab). Uses the wheel and CANisolator files chosen on the Car Config page (its 'selection' setting), or the newest
 * stored ones. Needs harness-store.js, device-store.js, can-bits.js, zestek-config.js, isolator-config.js, dash-map.js, car-check.js.
 *
 *   cnLoad()                          → Promise<{ zestek, isolator, dash } parsed models (any may be null)>, cached
 *   cnFirmwareNames(car, m1)          → { 'FIRMWARE10': [{ control, slot, output, caption, how }] } wheel controls each channel reads
 *                                       (m1 = ccM1(items, index) of the tune)
 */

var cnCache = null;

function cnLoad() {
    if (cnCache) return cnCache;
    cnCache = hsChooseBackend().then(function () {
        return Promise.all([dsLoadSettings(), dsList()]);
    }).then(function (r) {
        var settings = r[0] || {}, list = r[1] || [], sel = settings.selection || {};
        function pick(kind) {
            var want = sel[kind], has = list.filter(function (d) { return d.kind === kind; });
            var hit = has.filter(function (d) { return d.id === want; })[0] || has[0];
            if (!hit) return Promise.resolve(null);
            return dsLoad(hit.id).then(function (rec) {
                try { return { name: rec.name, model: kind === 'zestek' ? zcParse(rec.data) : icParse(rec.data) }; } catch (e) { return null; }
            }).catch(function () { return null; });
        }
        return Promise.all([pick('zestek'), pick('isolator')]).then(function (m) {
            return { zestek: m[0], isolator: m[1], dash: sel.dash === false ? null : DASH_MAP, sides: settings.sides || null,
                     captions: settings['wheel-captions'] || {} };
        });
    }).catch(function () { return { zestek: null, isolator: null, dash: null }; });
    return cnCache;
}

function cnFirmwareNames(car, m1) {
    var out = {};
    if (!car || !car.zestek) return out;
    var res = ccAnalyze({ zestek: car.zestek.model, isolator: car.isolator ? car.isolator.model : null, m1: m1,
                          dash: car.dash, sides: car.sides || undefined });
    res.wheel.forEach(function (row) {
        if (!row.output) return;
        row.consumers.forEach(function (c) {
            if (!c.reader || c.reader.dev !== 'm1' || !c.path.ok) return;
            var list = out[c.reader.name] || (out[c.reader.name] = []);
            if (list.some(function (x) { return x.control === row.control.label && x.slot === row.slot; })) return;
            list.push({ control: row.control.label, slot: row.slot, output: row.output.name, caption: (car.captions || {})[row.control.id] || '',
                        how: c.path.how });
        });
    });
    return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { cnFirmwareNames: cnFirmwareNames };
