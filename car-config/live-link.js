/**
 * car-config/live-link.js — Car Config's end of the live link to the CANisolator config tool (canisolator/tc-bridge.js), open in
 * another tab or window of the same browser. Both pages talk over BroadcastChannel 'tunercontrol-canisolator'.
 *
 * From the config tool:
 *   { t: 'status', connected, firmware, secure, sniffOn, monOn, monForUs, recording, settings (board settings, null with unsent
 *     edits or when not connected), dirty, signals }                                  every second while a Car Config page listens
 *   { t: 'status', closed: true }                                                      the tool's page is closing
 *   { t: 'sniff', buses: [[{ id, ext, hz, len, data (hex), age (ms since last seen) }], [...]], lost, at }   each sniffer poll
 *   { t: 'frames', frames: [[t (s), where (1 A RX, 2 B RX, 4 A TX, 8 B TX), id, ext, data (hex)]], lost }   frame monitor batches
 *   { t: 'done', id, error }                                                           reply to a request
 * To the config tool:
 *   { t: 'hello' }   (every 2 s; the tool stops what it started for us 8 s after the last one)   { t: 'bye' }
 *   { t: 'sniff', id, on }   { t: 'monitor', id, on, filters: [{ where, ext (0, 1, 2 = both), first, last }] }
 *
 *   llOpen(onMessage) → link { send(msg) → Promise (resolved on 'done'), status (last status or null), alive(), close() }
 */

var LL_CHANNEL = 'tunercontrol-canisolator';

function llOpen(onMessage) {
    if (typeof BroadcastChannel !== 'function') return null;
    var chan = new BroadcastChannel(LL_CHANNEL), seq = 0, waiting = {};
    var link = {
        status: null, statusAt: 0,
        alive: function () { return !!link.status && !link.status.closed && Date.now() - link.statusAt < 4000; },
        send: function (msg) {
            var id = ++seq;
            return new Promise(function (resolve, reject) {
                waiting[id] = { resolve: resolve, reject: reject, timer: setTimeout(function () {
                    delete waiting[id];
                    reject(new Error('The CANisolator config tool did not answer. Is it open in this browser?'));
                }, 8000) };
                chan.postMessage(Object.assign({}, msg, { id: id }));
            });
        },
        close: function () { clearInterval(timer); try { chan.postMessage({ t: 'bye' }); } catch (e) { /* closed */ } chan.close(); }
    };
    chan.onmessage = function (ev) {
        var m = ev.data || {};
        if (m.t === 'done') {
            var w = waiting[m.id];
            if (!w) return;
            clearTimeout(w.timer); delete waiting[m.id];
            if (m.error) w.reject(new Error(m.error)); else w.resolve();
            return;
        }
        if (m.t === 'status') { link.status = m; link.statusAt = Date.now(); }
        onMessage(m);
    };
    var timer = setInterval(function () { chan.postMessage({ t: 'hello' }); }, 2000);
    chan.postMessage({ t: 'hello' });
    return link;
}

/** Bytes of a hex string ("0A1B…" or "0A 1B …") or an array. */
function llBytes(data) {
    if (Array.isArray(data)) return data;
    return (String(data || '').replace(/[^0-9a-f]/gi, '').match(/../g) || []).map(function (x) { return parseInt(x, 16); });
}

if (typeof module !== 'undefined' && module.exports) module.exports = { llOpen: llOpen, llBytes: llBytes };
