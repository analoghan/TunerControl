/**
 * car-config/dash-map.js — What the dash LCD (Ultimate Gauge Board, Aston Martin edition: ~/Documents/Arduino/
 * Ultimate_Gauge_Board_AST_Animated_V2, receive_can_task()) reads from CAN. Its CAN map is compiled into the firmware, so it is
 * kept here by hand: update it when the dash's README "CAN Messages" table changes. Byte numbers are 0-based (B0 = first data byte),
 * bit 0 = least significant; 16-bit values are big-endian (Motorola) as in the M1 General DBC.
 *
 *   DASH_MAP = { name, source, bitRate, signals: [{ id, name, bits: [{ byte, bit }] , note }] }
 */

function dmBytes(first, last) {
    var out = [];
    for (var y = first; y <= (last === undefined ? first : last); y++) for (var b = 7; b >= 0; b--) out.push({ byte: y, bit: b });
    return out;
}

function dmBit(byte, bit) { return [{ byte: byte, bit: bit }]; }

var DASH_MAP = {
    name: 'Dash LCD (Ultimate Gauge Board)',
    source: 'Ultimate_Gauge_Board_AST_Animated_V2 README, Dec 2026',
    bitRate: '500 kbit/s',
    signals: [
        { id: 0x17C, name: 'Keypad: next screen', bits: dmBit(1, 4), note: 'rising edge' },
        { id: 0x17C, name: 'Keypad: previous screen', bits: dmBit(1, 5), note: 'rising edge' },
        { id: 0x17C, name: 'Keypad: peak recall (hold 3 s clears)', bits: dmBit(1, 6) },
        { id: 0x640, name: 'Inlet Manifold Pressure (boost)', bits: dmBytes(2, 3) },
        { id: 0x640, name: 'Inlet Air Temperature', bits: dmBytes(4, 5) },
        { id: 0x641, name: 'Fuel Pressure Sensor', bits: dmBytes(4, 5) },
        { id: 0x641, name: 'Fuel Injector Primary Duty Cycle', bits: dmBytes(6) },
        { id: 0x642, name: 'Ignition Timing', bits: dmBytes(4, 5) },
        { id: 0x644, name: 'Engine Oil Pressure', bits: dmBytes(6, 7) },
        { id: 0x649, name: 'Coolant Temperature', bits: dmBytes(0) },
        { id: 0x649, name: 'Engine Oil Temperature', bits: dmBytes(1) },
        { id: 0x649, name: 'Fuel Temperature', bits: dmBytes(2) },
        { id: 0x649, name: 'ECU Battery Voltage', bits: dmBytes(5) },
        { id: 0x64A, name: 'Ambient Pressure', bits: dmBytes(6, 7) },
        { id: 0x64B, name: 'Ignition Cyl 1–8 Trim Knock', bits: dmBytes(0, 7) },
        { id: 0x64C, name: 'Warning flags', bits: dmBytes(5).concat(dmBit(6, 7)) },
        { id: 0x64E, name: 'Traction control active (icon)', bits: dmBit(3, 4) },
        { id: 0x64E, name: 'Launch control active (icon)', bits: dmBit(3, 5) },
        { id: 0x64F, name: 'Gearbox Temperature', bits: dmBytes(4) },
        { id: 0x650, name: '2-step active (icon)', bits: dmBit(7, 6) },
        { id: 0x651, name: 'Exhaust Lambda Bank 1 / Bank 2', bits: dmBytes(2, 3) },
        { id: 0x659, name: 'Vehicle Speed (odometer, trips)', bits: dmBytes(4, 5) },
        { id: 0x661, name: 'Cruise Enable / State On / Speed Display', bits: dmBytes(0, 2) },
        { id: 0x670, name: 'Fuel Composition (ethanol)', bits: dmBytes(5) },
        { id: 0x6A8, name: 'Exhaust bypass (icon, non-zero = on)', bits: dmBytes(5) }
    ]
};

if (typeof module !== 'undefined' && module.exports) module.exports = { DASH_MAP: DASH_MAP };
