/**
 * car-config/pdm-config.js — Reads an APEX PDM16 project (Motorsport Electronics Visual Designer, .pdmproj = JSON) and checks it
 * on its own. Needs can-bits.js.
 *
 * The project is a list of objects ({ ObjectID, ClassType, Name, OwnerTab = page }) wired together by
 * { SourceObjectID, OutputLinkID } references. ClassTypes seen in the Aston's projects:
 *   1 power output (OutputPin, FuseCurrent, Trigger)        3 input (SourcePin, Pullup, TripLevel)
 *   4 / 13 logic expression (Expression, VariableMappings)    6 wiper module (…TriggerSource per mode, RunTillPark, Braking)
 *   7 system (CAN1Baud / CAN2Baud, Pages)                     8 value (ValueSource, Multiplier, ConstantOffset)
 *   9 CAN receive frame (CANID, CANBus 0 = CAN1, LittleEndian, Variables [{ StartBit, BitLength, Multiplier, Offset, TimeOutMs,
 *     FallbackValue }] — each variable is an object other objects read)
 *   10 CAN transmit frame (MessageID, SendFrequencyHz, Variables [{ StartBit, BitLength, LittleEndian, TriggerSource }])
 *   31 data logger
 * Bit numbering: LittleEndian receive signals are DBC Intel (start = lowest bit); big-endian ones count MSB-first from bit 7 of byte 0,
 * like the M1 (checked on the M1 frames the PDM reads: 0x640 engine speed start 0 = B0–B1, 0x659 vehicle speed start 32 = B4–B5,
 * the same bytes the dash reads).
 *
 *   pdParse(json) → { bitRates: [CAN1, CAN2], termination: [bool, bool], pages, receives, sends, inputs, outputs, wipers, logic, warnings }
 *     receives = [{ objectId, name, bus (0 CAN1 | 1 CAN2), id, ext, intel, page, signals: [{ objectId, name, start, length, factor, offset,
 *                  timeoutMs, fallback, bits, users: [names of the objects that read it] }] }]
 *     sends    = [{ objectId, name, bus, id, ext, rateHz, signals: [{ name, start, length, intel, factor, offset, bits, source }] }]
 *     inputs   = [{ objectId, name, page, pin (null = none), pullup, users }]
 *     outputs  = [{ objectId, name, page, pin, fuse, trigger: source | null }]
 *     wipers   = [{ objectId, name, page, sources: { slow, fast, int, intScalar, park, single, washWipe, speed, selectable, rain }, settings,
 *                  outputs: [output] }]
 *     source   = { objectId, link, name, text, can: { id, ext, bus, signal } | null, pin | null }   text = "V_Stalk_Slow ← CAN1 0x6F0 Stalk_Slow"
 *   pdIssues(model) → [{ level, title, text }]   checks inside the project (pins used twice, wiper modules without park…)
 *   pdBusName(bus) → 'CAN1' | 'CAN2'
 */

var PD_WIPER_SOURCES = [
    ['slow', 'SlowModeTriggerSource', 'Slow'], ['fast', 'FastModeTriggerSource', 'Fast'], ['int', 'IntermittentModeTriggerSource', 'Intermittent'],
    ['intScalar', 'IntermittentScalarTriggerSource', 'Intermittent delay'], ['park', 'ParkPositionSensorTriggerSource', 'Park position'],
    ['single', 'SingleSwipeTriggerSource', 'Single wipe'], ['washWipe', 'WashWipeTriggerSource', 'Wash-wipe'],
    ['speed', 'VehicleSpeedSensorSource', 'Vehicle speed'], ['selectable', 'SelectableModeTriggerSource', 'Selectable mode'],
    ['rain', 'RainSensorSource', 'Rain sensor']
];
var PD_WIPER_SETTINGS = ['RunTillPark', 'Braking', 'BrakingStartDelay', 'IntermittentDelayTime', 'WashWipeTimeWipers', 'WashWipeTimeWashers',
    'PostWashWipedelayS', 'PostWashWipeCount', 'VSSForHigh', 'FastModeControlType', 'FastModeDriveDuty', 'SlowModeDriveDuty'];
// Wiper module output links, as wired in the Aston's project (slow → SlowWiperPwr, fast → FastWiperPwr, 4 → WasherMotor).
var PD_WIPER_LINKS = { 1: 'slow motor', 2: 'fast motor', 4: 'washer' };

function pdBusName(bus) { return bus === 1 ? 'CAN2' : 'CAN1'; }
function pdPin(p) { return p === null || p === undefined || p === '' || p === '0' || p === 0 ? null : String(p); }

function pdParse(json) {
    var data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data || !Array.isArray(data.Objects)) throw new Error('Not an APEX PDM project (no Objects list)');
    var sys = data.Objects.filter(function (o) { return o.ClassType === 7; })[0];
    if (!sys || sys.CAN1Baud === undefined) throw new Error('Not an APEX PDM project (no system settings)');
    var warnings = [], pages = {}, objs = {}, users = {};
    (sys.Pages || []).forEach(function (p) { pages[p.ID] = p.Name; });
    function pageOf(o) { return pages[o.OwnerTab] !== undefined ? pages[o.OwnerTab] : 'page ' + o.OwnerTab; }
    data.Objects.forEach(function (o) {
        objs[o.ObjectID] = { obj: o, owner: null };
        (o.Variables || []).forEach(function (v) { if (v.ObjectID) objs[v.ObjectID] = { obj: v, owner: o }; });
    });
    // Who reads each object: every { SourceObjectID } reference anywhere in an object (not inside the expression's parsed copy).
    function walk(x, reader, seen) {
        if (!x || typeof x !== 'object') return;
        if (Array.isArray(x)) { x.forEach(function (y) { walk(y, reader, seen); }); return; }
        if (typeof x.SourceObjectID === 'number' && x.SourceObjectID > 0 && !seen[x.SourceObjectID]) {
            seen[x.SourceObjectID] = true;
            (users[x.SourceObjectID] = users[x.SourceObjectID] || []).push(reader);
        }
        Object.keys(x).forEach(function (k) { if (k !== 'Variables' && k !== 'ParsedExpressionJson') walk(x[k], reader, seen); });
    }
    data.Objects.forEach(function (o) {
        walk(o, o, {});
        if (o.ClassType === 10) (o.Variables || []).forEach(function (v) { walk(v, o, {}); });
    });
    function userNames(id) { return (users[id] || []).map(function (u) { return u.Name; }); }

    function describe(id, link, depth) {
        var out = { objectId: id, link: link || 0, name: '', text: '', can: null, pin: null };
        var e = objs[id];
        if (!id || !e) { out.text = id ? 'missing object ' + id : ''; return id ? out : null; }
        var o = e.obj;
        out.name = o.Name;
        depth = depth || 0;
        if (e.owner && e.owner.ClassType === 9) {
            var f = e.owner;
            out.can = { id: f.CANID, ext: !!f.IsExtended, bus: f.CANBus === 1 ? 1 : 0, signal: o.Name };
            out.text = pdBusName(out.can.bus) + ' ' + cbId(f.CANID, f.IsExtended) + ' ' + o.Name;
            return out;
        }
        var inner = null;
        if (depth < 6) {
            if (o.ClassType === 8 && o.ValueSource) inner = describe(o.ValueSource.SourceObjectID, o.ValueSource.OutputLinkID, depth + 1);
            else if ((o.ClassType === 4 || o.ClassType === 13) && o.VariableMappings) {
                var keys = Object.keys(o.VariableMappings);
                if (keys.length === 1) inner = describe(o.VariableMappings[keys[0]].SourceObjectID, o.VariableMappings[keys[0]].OutputLinkID, depth + 1);
                else out.text = o.Name + ' = ' + o.Expression;
            }
        }
        if (o.ClassType === 3) { out.pin = pdPin(o.SourcePin); out.text = o.Name + ' (input ' + (out.pin || 'with no pin') + ')'; return out; }
        if (inner) { out.can = inner.can; out.pin = inner.pin; out.text = o.Name + ' ← ' + inner.text; return out; }
        if (!out.text) out.text = o.Name + (o.ClassType === 6 && link ? ' ' + (PD_WIPER_LINKS[link] || 'output ' + link) : '');
        return out;
    }
    function ref(x) { return x && x.SourceObjectID ? describe(x.SourceObjectID, x.OutputLinkID) : null; }

    var receives = [], sends = [], inputs = [], outputs = [], wipers = [], logic = [];
    data.Objects.forEach(function (o) {
        switch (o.ClassType) {
            case 9:
                receives.push({ objectId: o.ObjectID, name: o.Name, bus: o.CANBus === 1 ? 1 : 0, id: o.CANID, ext: !!o.IsExtended, intel: !!o.LittleEndian,
                    page: pageOf(o), multiplexed: !!o.PartofMPMessage,
                    signals: (o.Variables || []).map(function (v) {
                        var len = Number(v.BitLength) || 0, start = Number(v.StartBit) || 0;
                        return { objectId: v.ObjectID, name: v.Name, start: start, length: len, factor: Number(v.Multiplier), offset: Number(v.Offset) || 0,
                                 timeoutMs: v.TimeOutMs === undefined || v.TimeOutMs === null || v.TimeOutMs === '' ? null : Number(v.TimeOutMs),
                                 fallback: v.FallbackValue, unit: v.DisplayUnit && v.DisplayUnit !== '-' ? v.DisplayUnit : '',
                                 bits: o.LittleEndian ? cbIntel(start, len) : cbMsbSeq(start, len), users: userNames(v.ObjectID) };
                    }) });
                break;
            case 10:
                sends.push({ objectId: o.ObjectID, name: o.Name, bus: o.CANBus === 1 ? 1 : 0, id: o.MessageID, ext: o.IDFormat === 1, rateHz: o.SendFrequencyHz,
                    mode: o.SendMode, page: pageOf(o),
                    signals: (o.Variables || []).filter(function (v) { return v.Enabled !== false; }).map(function (v) {
                        var len = Number(v.BitLength) || 0, start = Number(v.StartBit) || 0;
                        return { name: v.Name, start: start, length: len, intel: !!v.LittleEndian, signed: !!v.IsSigned, factor: Number(v.Multiplier), offset: Number(v.Offset) || 0,
                                 bits: v.LittleEndian ? cbIntel(start, len) : cbMsbSeq(start, len), source: ref(v.TriggerSource) };
                    }) });
                break;
            case 3:
                inputs.push({ objectId: o.ObjectID, name: o.Name, page: pageOf(o), pin: pdPin(o.SourcePin), pullup: o.Pullup, users: userNames(o.ObjectID) });
                break;
            case 1:
                outputs.push({ objectId: o.ObjectID, name: o.Name, page: pageOf(o), pin: pdPin(o.OutputPin), fuse: Number(o.FuseCurrent),
                               trigger: ref(o.Trigger), triggerMode: o.TriggerMode, softStart: !!o.SoftStart, retries: o.RetryAttempts });
                break;
            case 6:
                var w = { objectId: o.ObjectID, name: o.Name, page: pageOf(o), sources: {}, settings: {}, outputs: [] };
                PD_WIPER_SOURCES.forEach(function (s) { w.sources[s[0]] = ref(o[s[1]]); });
                PD_WIPER_SETTINGS.forEach(function (k) { if (o[k] !== undefined) w.settings[k] = o[k]; });
                wipers.push(w);
                break;
            case 4: case 13:
                logic.push({ objectId: o.ObjectID, name: o.Name, page: pageOf(o), expression: o.Expression, users: userNames(o.ObjectID) });
                break;
        }
    });
    wipers.forEach(function (w) {
        w.outputs = outputs.filter(function (x) { return x.trigger && x.trigger.objectId === w.objectId; })
            .map(function (x) { return { output: x, link: x.trigger.link, role: PD_WIPER_LINKS[x.trigger.link] || 'output ' + x.trigger.link }; });
    });
    if (!receives.length && !sends.length) warnings.push('The project has no CAN frames.');
    return { bitRates: [sys.CAN1Baud, sys.CAN2Baud], termination: [!!sys.CAN1ResistorEnabled, !!sys.CAN2ResistorEnabled], pages: pages,
             receives: receives, sends: sends, inputs: inputs, outputs: outputs, wipers: wipers, logic: logic, warnings: warnings };
}

/** A list of names with their pages: "SlowWiperPwr (Wipers), Wipers Slow (Main)". */
function pdNames(list) { return list.map(function (x) { return '“' + x.name + '” (' + x.page + ' page)'; }).join(', '); }

function pdIssues(m) {
    var out = [];
    function add(level, title, text) { out.push({ level: level, title: title, text: text }); }

    // An output pin driven by more than one output block.
    var byPin = {};
    m.outputs.forEach(function (o) { if (o.pin) (byPin[o.pin] = byPin[o.pin] || []).push(o); });
    Object.keys(byPin).sort().forEach(function (pin) {
        var list = byPin[pin];
        if (list.length < 2) return;
        add('bad', 'PDM output ' + pin + ' is used by ' + list.length + ' output blocks',
            pdNames(list) + ' all drive pin ' + pin + ' (fuse ' + list.map(function (o) { return o.fuse + ' A'; }).join(' / ') + ', triggered by ' +
            list.map(function (o) { return o.trigger ? o.trigger.name : 'nothing'; }).join(' / ') + '). Only one block should own a pin: delete the ones left over, ' +
            'or the pin can follow whichever block the PDM evaluates last.');
    });
    var inPin = {};
    m.inputs.forEach(function (o) { if (o.pin) (inPin[o.pin] = inPin[o.pin] || []).push(o); });
    Object.keys(inPin).sort().forEach(function (pin) {
        if (inPin[pin].length > 1) add('warn', 'PDM input ' + pin + ' is read by ' + inPin[pin].length + ' input blocks',
            pdNames(inPin[pin]) + '. Their pull-up and trip settings must agree; usually one block per pin is enough.');
    });

    // Wiper modules.
    if (m.wipers.length > 1) {
        add('warn', 'The PDM project has ' + m.wipers.length + ' wiper modules', pdNames(m.wipers) + '. ' +
            m.wipers.map(function (w) {
                var feeds = PD_WIPER_SOURCES.filter(function (s) { return w.sources[s[0]]; }).map(function (s) { return s[2].toLowerCase() + ' ← ' + w.sources[s[0]].text; });
                return '“' + w.name + '”: ' + (feeds.length ? feeds.join('; ') : 'no inputs') + (w.outputs.length ? ', drives ' + w.outputs.map(function (x) { return x.output.name + ' (' + (x.output.pin || 'no pin') + ')'; }).join(', ') : ', drives nothing');
            }).join('. ') + '. Keep the one the stalk drives and delete the others with their outputs.');
    }
    m.wipers.forEach(function (w) {
        var s = w.sources, used = PD_WIPER_SOURCES.some(function (x) { return x[0] !== 'park' && s[x[0]]; });
        if (!used) return;
        var parkCan = [];
        m.receives.forEach(function (f) { f.signals.forEach(function (v) { if (/park/i.test(v.name)) parkCan.push(pdBusName(f.bus) + ' ' + cbId(f.id, f.ext) + ' ' + v.name); }); });
        if (!s.park && (w.settings.RunTillPark || w.settings.Braking)) {
            add('bad', 'Wiper module “' + w.name + '” has no park input',
                'Run till park and braking are on, but its Park Position Sensor source is empty, so the module cannot tell where the arms are: ' +
                'they won’t stop at the bottom of the screen' + (parkCan.length ? '. The project already receives ' + parkCan.join(', ') + ': connect it to the park input' +
                ' (through a value block, like the stalk inputs)' : '') + '.');
        }
        if (m.wipers.length === 1) ['slow', 'fast', 'int', 'single', 'washWipe', 'park'].forEach(function (k) {
            var src = s[k];
            if (src && !src.can && !src.pin && /input/.test(src.text)) add('warn', 'Wiper module “' + w.name + '”: ' + k + ' input has no pin', src.text + '.');
        });
        // CAN-fed inputs hold their last value until the timeout runs out.
        var slowTimeouts = [];
        PD_WIPER_SOURCES.forEach(function (x) {
            var src = s[x[0]];
            if (!src || !src.can || x[0] === 'speed' || x[0] === 'intScalar') return;
            var sig = pdSignal(m, src.can);
            if (sig && sig.timeoutMs !== null && sig.timeoutMs > 500) slowTimeouts.push(x[2].toLowerCase() + ' (' + src.can.signal + ' ' + sig.timeoutMs + ' ms, then ' + sig.fallback + ')');
        });
        if (slowTimeouts.length) {
            add('warn', 'Wiper module “' + w.name + '”: CAN inputs time out slowly',
                'If the frames stop, the PDM holds each input’s last value until its timeout and then uses the fallback: ' + slowTimeouts.join(', ') +
                '. The sender repeats these every 20 ms, so a timeout of 100–200 ms (the BCM wiring guide’s failsafe is 100 ms) still rides out ' +
                'a lost frame or two, and the wipers or washer react to a dead link in a fraction of a second instead of 5 s. Choose the fallbacks for what ' +
                'should happen then (0 = stop and park).');
        }
    });

    // Outputs with no trigger (and not always on).
    m.outputs.forEach(function (o) {
        if (o.pin && !o.trigger && o.triggerMode === 0) add('info', 'PDM output ' + o.pin + ' “' + o.name + '” has no trigger', 'It is on the ' + o.page + ' page; it never switches on.');
        if (!o.pin && o.trigger) add('warn', 'PDM output “' + o.name + '” has no pin', 'Triggered by ' + o.trigger.text + ', but it drives no pin.');
    });
    m.warnings.forEach(function (w) { add('warn', 'PDM project', w); });
    return out;
}

/** The receive signal a source refers to. */
function pdSignal(m, can) {
    for (var i = 0; i < m.receives.length; i++) {
        var f = m.receives[i];
        if (f.id !== can.id || f.ext !== can.ext || f.bus !== can.bus) continue;
        for (var j = 0; j < f.signals.length; j++) if (f.signals[j].name === can.signal) return f.signals[j];
    }
    return null;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { pdParse: pdParse, pdIssues: pdIssues, pdSignal: pdSignal, pdBusName: pdBusName, PD_WIPER_SOURCES: PD_WIPER_SOURCES };
}
