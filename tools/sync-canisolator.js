#!/usr/bin/env node
/**
 * tools/sync-canisolator.js — Copy the CANisolator config tool into TunerControl (canisolator/index.html).
 *
 *   node tools/sync-canisolator.js [path to the CANIsolator repo]     (default ~/Documents/CANIsolator)
 *
 * The page is copied unchanged except for a comment naming its source commit and, before </body>, the TunerControl scripts:
 * storage (m1-config/tune-db.js, tune-api.js, harness/harness-store.js, car-config/device-store.js) and canisolator/tc-bridge.js,
 * which adds "Save to TunerControl" / "From TunerControl…" and the links back. Edit the tool in the CANIsolator repo, then re-run this.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var repo = path.resolve(process.argv[2] || path.join(require('os').homedir(), 'Documents', 'CANIsolator'));
var src = path.join(repo, 'ConfigTool', 'index.html');
var dst = path.join(__dirname, '..', 'canisolator', 'index.html');

if (!fs.existsSync(src)) { console.error('Not found: ' + src); process.exit(1); }
var html = fs.readFileSync(src, 'utf8');
if (html.indexOf('</body>') < 0) { console.error(src + ' has no </body>'); process.exit(1); }

var commit = '';
try {
    commit = cp.execFileSync('git', ['-C', repo, 'log', '-1', '--format=%h %cs %s', '--', 'ConfigTool/index.html']).toString().trim();
    var dirty = cp.execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', 'ConfigTool/index.html']).toString().trim();
    if (dirty) commit += ' (with uncommitted changes)';
} catch (e) { commit = 'unknown commit'; }

var scripts = ['../m1-config/tune-db.js', '../m1-config/tune-api.js', '../harness/harness-store.js', '../car-config/device-store.js', 'tc-bridge.js']
    .map(function (s) { return '<script src="' + s + '"></script>'; }).join('\n');

var out = html.replace(/^<!DOCTYPE html>/i, '<!DOCTYPE html>\n<!-- Copied from CANIsolator/ConfigTool/index.html (' + commit +
        ') by tools/sync-canisolator.js. Edit it there and re-run the script; TunerControl only adds the scripts at the end. -->')
    .replace('</body>', '<!-- TunerControl -->\n' + scripts + '\n</body>');
fs.writeFileSync(dst, out);
console.log('Wrote ' + path.relative(process.cwd(), dst) + ' from ' + commit);
