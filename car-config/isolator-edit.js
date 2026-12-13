/**
 * car-config/isolator-edit.js — Writes Car Config's suggestions into a copy of a CANisolator settings file (the config tool's export
 * format), to be reviewed in the config tool (From TunerControl…) and sent to the board from there. Never changes the original.
 *
 *   ieApplyPlan(file, option)  → new file: a planner copy option (car-plan.js, option.edit): routes / transform / steps
 *   ieApplyFix(file, fix)      → new file: a finding's fix (car-check.js, finding.fix), e.g. { kind: 'src-bus', transformIndex, step, bus }
 *   ieLimits                    the board's limits (config tool defaults: 8 transforms, 6 steps each)
 * Both throw an Error with a message for the user when the change doesn't fit.
 */

var ieLimits = { transforms: 8, steps: 6, nameLen: 23 };

function ieClone(file) {
    if (!file || file.format !== 'CanIsolatorC6-settings' || !file.settings) throw new Error('Not a CANisolator settings file');
    var f = JSON.parse(JSON.stringify(file));
    f.saved = new Date().toISOString();
    f.settings.routes = f.settings.routes || [];
    f.settings.xforms = f.settings.xforms || [];
    return f;
}

function ieStep(kind, fields) {
    return Object.assign({ kind: kind, srcBus: 0, srcId: 0, srcExt: 0, srcStart: 0, srcLen: 0, srcOrder: 0, srcSigned: 0,
                           dstStart: 0, dstLen: 0, dstOrder: 0, dstSigned: 0, value: 0, factor: 1, offset: 0, staleMs: 0, cmp: 0, step: 0, flags: 0 }, fields);
}

function ieApplyPlan(file, option) {
    var e = option && option.edit;
    if (!e) throw new Error('This option needs no CANisolator changes.');
    var f = ieClone(file), s = f.settings;
    var ri = e.routeRow ? e.routeRow - 1 : -1, route = ri >= 0 ? s.routes[ri] : null;
    if (route && route.xf === 1) throw new Error('Route ' + e.routeRow + ' uses the old Buttons merge: convert it to a transform in the config tool first.');
    var xi = e.transformIndex;
    if (xi === null || xi === undefined) {
        if (s.xforms.length >= ieLimits.transforms) throw new Error('All ' + ieLimits.transforms + ' transforms are in use. Delete one in the config tool first.');
        s.xforms.push({ name: 'Wheel buttons', ops: [] });
        xi = s.xforms.length - 1;
    }
    var x = s.xforms[xi];
    x.ops = x.ops.filter(function (op, k) { return e.remove.indexOf(k + 1) < 0; });
    if (e.setLen) {
        var len = x.ops.filter(function (op) { return op.kind === 2; })[0];
        if (len) len.value = Math.max(len.value, e.setLen);
        else x.ops.unshift(ieStep(2, { value: e.setLen }));
    }
    x.ops.push(ieStep(4, { srcBus: e.srcBus === 'B' ? 1 : 0, srcId: e.srcId, srcExt: e.srcExt ? 1 : 0, srcStart: e.srcByte * 8, srcLen: 8, srcOrder: 1,
                           dstStart: e.dstByte * 8, dstLen: 8, dstOrder: 1, staleMs: e.staleMs, flags: e.flags }));
    if (x.ops.length > ieLimits.steps) throw new Error('Transform “' + x.name + '” would have ' + x.ops.length + ' steps; the board allows ' + ieLimits.steps + '.');
    var dir = e.fromSide === 'A' ? 1 : 2;
    if (route && e.routePasses) route.xf = xi + 2;
    else {
        // A new pass route; before the route that drops the frame (first match wins), or at the end.
        var row = { first: e.id, last: 0, ext: e.ext ? 1 : 0, dir: dir, action: 0, xf: xi + 2, minMs: 0, onChange: 0, hbMs: 0, note: 'Wheel buttons' };
        if (ri >= 0) s.routes.splice(ri, 0, row); else s.routes.push(row);
    }
    return f;
}

function ieApplyFix(file, fix) {
    var f = ieClone(file), s = f.settings;
    if (!fix) throw new Error('Nothing to fix.');
    if (fix.kind === 'src-bus') {
        var x = s.xforms[fix.transformIndex], op = x && x.ops[fix.step];
        if (!op || op.kind !== 4) throw new Error('That step is no longer in the settings.');
        op.srcBus = fix.bus === 'B' ? 1 : 0;
        return f;
    }
    throw new Error('Car Config cannot make that change.');
}

if (typeof module !== 'undefined' && module.exports) module.exports = { ieApplyPlan: ieApplyPlan, ieApplyFix: ieApplyFix, ieLimits: ieLimits };
