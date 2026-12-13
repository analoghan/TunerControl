/**
 * car-config/can-bits.js — Bit positions of CAN signals in the numbering each device uses, converted to one form:
 * { byte, bit } with byte 0 = first data byte and bit 0 = least significant bit of that byte (DBC numbering: key = byte × 8 + bit).
 *
 *   cbMsbSeq(start, len)      MSB-first sequential: position 0 = bit 7 of byte 0, 7 = bit 0, 8 = bit 7 of byte 1 …
 *                             (M1 Tune "Big Endian" receive/transmit signals; Zestek "Big" fields)
 *   cbZestekLittle(start, len) Zestek "Little" fields (its getLEBitIndex): from start toward the byte's position 0, then the next
 *                             byte's last position; positions are MSB-first as above
 *   cbIntel(start, len)       DBC Intel (little-endian): start = lowest bit, counting up (CANisolator Intel; M1 "Little Endian")
 *   cbMotorola(start, len)    DBC Motorola (big-endian): start = highest bit, continuing at bit 7 of the next byte (CANisolator Motorola)
 *   cbKey(b) / cbLabel(b) / cbRange(bits)
 */

function cbFromMsbPos(p) { return { byte: Math.floor(p / 8), bit: 7 - (p % 8) }; }

function cbMsbSeq(start, len) {
    var out = [];
    for (var i = 0; i < len; i++) out.push(cbFromMsbPos(start + i));
    return out;
}

function cbZestekLittle(start, len) {
    var out = [], byteS = Math.floor(start / 8), first = (start % 8) + 1;
    for (var i = 0; i < len; i++) {
        var p;
        if (i < first) p = start - i;
        else {
            var rest = i - first;
            p = (byteS + 1 + Math.floor(rest / 8)) * 8 + 7 - (rest % 8);
        }
        out.push(cbFromMsbPos(p));
    }
    return out;
}

function cbIntel(start, len) {
    var out = [];
    for (var i = 0; i < len; i++) out.push({ byte: Math.floor((start + i) / 8), bit: (start + i) % 8 });
    return out;
}

function cbMotorola(start, len) {
    var out = [], p = start;
    for (var i = 0; i < len; i++) {
        out.push({ byte: Math.floor(p / 8), bit: p % 8 });
        p = p % 8 === 0 ? p + 15 : p - 1;
    }
    return out;
}

function cbKey(b) { return b.byte * 8 + b.bit; }

/** "B1 bit 4" for one bit; "B2–B3" for whole bytes; else a list. */
function cbRange(bits) {
    if (!bits.length) return '—';
    if (bits.length === 1) return 'B' + bits[0].byte + ' bit ' + bits[0].bit;
    var bytes = {}, n = {};
    bits.forEach(function (b) { bytes[b.byte] = true; n[b.byte] = (n[b.byte] || 0) + 1; });
    var list = Object.keys(bytes).map(Number).sort(function (a, b) { return a - b; });
    var whole = list.every(function (y) { return n[y] === 8; });
    if (whole) return list.length === 1 ? 'B' + list[0] : 'B' + list[0] + '–B' + list[list.length - 1];
    var lo = bits.reduce(function (m, b) { return Math.min(m, cbKey(b)); }, 999);
    var hi = bits.reduce(function (m, b) { return Math.max(m, cbKey(b)); }, -1);
    return bits.length + ' bits in B' + Math.floor(lo / 8) + (Math.floor(hi / 8) !== Math.floor(lo / 8) ? '–B' + Math.floor(hi / 8) : '');
}

/** CAN ID as 0x hex (3 digits for standard IDs, 8 for extended). */
function cbId(id, ext) {
    var h = Number(id).toString(16).toUpperCase();
    while (h.length < (ext ? 8 : 3)) h = '0' + h;
    return '0x' + h;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { cbMsbSeq: cbMsbSeq, cbZestekLittle: cbZestekLittle, cbIntel: cbIntel, cbMotorola: cbMotorola,
                       cbKey: cbKey, cbRange: cbRange, cbId: cbId };
}
