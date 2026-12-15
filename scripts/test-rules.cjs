#!/usr/bin/env node
/**
 * Runs the Firestore rules tests (rules-tests/) against the Firestore
 * emulator. Nothing here talks to the real project: the project id is a
 * `demo-*` one, which the emulator suite never lets reach production.
 *
 *   npm run test:rules                      every rules test
 *   npm run test:rules -- <jest args>       e.g. a file, or -t "name"
 *
 * The emulator needs Java. Its config is written to a temp file, so the
 * repo's firebase.json (the one `firebase deploy` reads) is not involved and
 * needs no `emulators` section. The ports are the first free block of three
 * from RULES_EMULATOR_PORT (default 8791) up, so two runs at once (two
 * worktrees) do not collide.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const first = Number(process.env.RULES_EMULATOR_PORT || 8791);
if (!Number.isInteger(first) || first < 1024 || first > 60000) {
  console.error('RULES_EMULATOR_PORT must be a port number');
  process.exit(2);
}

/** Whether nothing listens on 127.0.0.1:`p`..`p + 2` (asked in a child:
 *  this script is synchronous). */
function blockIsFree(p) {
  const probe =
    "const net=require('net');let left=3;" +
    'for(const p of [' +
    [p, p + 1, p + 2].join(',') +
    ']){const s=net.createServer();' +
    "s.once('error',()=>process.exit(1));" +
    "s.listen(p,'127.0.0.1',()=>s.close(()=>{if(--left===0)process.exit(0)}))}";
  return spawnSync(process.execPath, ['-e', probe]).status === 0;
}

let port = first;
while (!blockIsFree(port)) {
  port += 3;
  if (port > first + 60) {
    console.error('No free port block from ' + first + ' to ' + port);
    process.exit(2);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'essb-rules-'));
const config = path.join(dir, 'firebase.json');
// The emulator wants a rules file to start with. It gets a closed one: each
// test loads the ruleset it is about (rules-tests/harness.ts), under its own
// project id.
fs.writeFileSync(
  path.join(dir, 'closed.rules'),
  "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} {\n      allow read, write: if false;\n    }\n  }\n}\n",
);
fs.writeFileSync(
  config,
  JSON.stringify({
    firestore: {rules: 'closed.rules'},
    emulators: {
      firestore: {host: '127.0.0.1', port},
      hub: {host: '127.0.0.1', port: port + 1},
      logging: {host: '127.0.0.1', port: port + 2},
      ui: {enabled: false},
      singleProjectMode: false,
    },
  }),
);

// Resolved, not `npx`: an agent's worktree has no node_modules of its own and
// finds the repo's by walking up. Through package.json: neither package
// exports its bin.
const bin = (pkg, file) =>
  path.join(path.dirname(require.resolve(pkg + '/package.json')), file);
const firebase = bin('firebase-tools', 'lib/bin/firebase.js');
const jest = bin('jest', 'bin/jest.js');
const q = s => '"' + s + '"';
const jestCmd = [
  q(process.execPath),
  q(jest),
  '-c',
  q(path.join(ROOT, 'jest.rules.config.js')),
  ...process.argv.slice(2).map(q),
].join(' ');

const run = spawnSync(
  process.execPath,
  [
    firebase,
    'emulators:exec',
    '--config',
    config,
    '--project',
    'demo-essb-rules',
    '--only',
    'firestore',
    jestCmd,
  ],
  {cwd: ROOT, stdio: 'inherit'},
);

// On Windows the emulator's JVM can outlive `emulators:exec` (seen when the
// output is piped): it would hold the port for the next run. Only a process
// that listens on OUR port and is the Firestore emulator jar is stopped.
if (process.platform === 'win32') {
  const ps =
    '$c = Get-NetTCPConnection -LocalPort ' +
    port +
    ' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; ' +
    'if ($c) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; ' +
    "if ($p -and $p.CommandLine -match 'cloud-firestore-emulator') " +
    '{ Stop-Process -Id $p.ProcessId -Force } }';
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    ps,
  ]);
}
fs.rmSync(dir, {recursive: true, force: true});
process.exit(run.status === null ? 1 : run.status);
