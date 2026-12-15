#!/usr/bin/env node
/**
 * Runs the Firestore rules tests (rules-tests/) against the Firestore
 * emulator. Nothing here talks to the real project: the emulator is a local
 * process on 127.0.0.1 and every project id is a `demo-*` one.
 *
 *   npm run test:rules                      every rules test
 *   npm run test:rules -- <jest args>       e.g. a file, or -t "name"
 *
 * The emulator needs Java. Its jar is the one firebase-tools downloads
 * (`npx firebase setup:emulators:firestore`, done here if it is missing).
 * It is started from here and not through `firebase emulators:exec`: that
 * one starts the JVM detached, which on Windows opens a console window per
 * run and can leave the JVM alive (seen with the output in a pipe). Started
 * here, the window is hidden and the process is ours to stop.
 *
 * The port is the first free one from RULES_EMULATOR_PORT (default 8791)
 * up, so two runs at once (two worktrees) do not collide.
 */
const {spawn, spawnSync} = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOST = '127.0.0.1';
const first = Number(process.env.RULES_EMULATOR_PORT || 8791);
if (!Number.isInteger(first) || first < 1024 || first > 60000) {
  console.error('RULES_EMULATOR_PORT must be a port number');
  process.exit(2);
}

// Through package.json: neither package exports its bin. Resolved, not
// `npx`: an agent's worktree has no node_modules of its own and finds the
// repo's by walking up.
const bin = (pkg, file) =>
  path.join(path.dirname(require.resolve(pkg + '/package.json')), file);

/** Resolves true when nothing listens on `port`. */
function isFree(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, HOST, () => s.close(() => resolve(true)));
  });
}

/** Resolves true once something accepts connections on `port`. */
function listens(port) {
  return new Promise(resolve => {
    const s = net.connect(port, HOST);
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function emulatorJar() {
  const {
    getDownloadDetails,
  } = require('firebase-tools/lib/emulator/downloadableEmulators');
  const jar = getDownloadDetails('firestore').downloadPath;
  if (!fs.existsSync(jar)) {
    console.log('Downloading the Firestore emulator (once)...');
    spawnSync(
      process.execPath,
      [
        bin('firebase-tools', 'lib/bin/firebase.js'),
        'setup:emulators:firestore',
      ],
      {cwd: ROOT, stdio: 'inherit', windowsHide: true},
    );
  }
  if (!fs.existsSync(jar)) {
    console.error('No Firestore emulator jar at ' + jar);
    process.exit(2);
  }
  return jar;
}

async function main() {
  const jar = emulatorJar();
  let port = first;
  while (!(await isFree(port))) {
    port += 1;
    if (port > first + 40) {
      console.error('No free port from ' + first + ' to ' + port);
      return 2;
    }
  }

  // No rules file: each test loads the ruleset it is about under its own
  // project id (rules-tests/harness.ts), and nothing else talks to this
  // emulator.
  const emulator = spawn(
    'java',
    ['-Duser.language=en', '-jar', jar, '--host', HOST, '--port', String(port)],
    {stdio: 'ignore', windowsHide: true},
  );
  let exited = false;
  emulator.once('exit', () => {
    exited = true;
  });
  emulator.once('error', err => {
    exited = true;
    console.error('Could not start java: ' + err.message);
  });
  // On Windows `java` is often a launcher that starts the real JVM as its
  // child: `kill()` stopped the launcher and left the emulator running, one
  // per run (29 of them found alive, lane R). The whole tree goes.
  const stop = () => {
    if (exited) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(emulator.pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      emulator.kill();
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      stop();
      process.exit(130);
    });
  }

  try {
    const deadline = Date.now() + 60000;
    while (!(await listens(port))) {
      if (exited || Date.now() > deadline) {
        console.error('The Firestore emulator did not start on port ' + port);
        return 2;
      }
      await sleep(200);
    }
    // Somebody listens on the port: is it OUR emulator? Two runs started at
    // once can pick the same free port; the JVM that loses the bind exits,
    // and its run went on against the other one's emulator, where each
    // loaded its rules over the other's (revA, H2: both ended green).
    await sleep(1000);
    if (exited) {
      console.error(
        'Another process took port ' + port + ' first: run the tests again.',
      );
      return 2;
    }
    const run = spawnSync(
      process.execPath,
      [
        bin('jest', 'bin/jest.js'),
        '-c',
        path.join(ROOT, 'jest.rules.config.js'),
        ...process.argv.slice(2),
      ],
      {
        cwd: ROOT,
        stdio: 'inherit',
        windowsHide: true,
        env: {
          ...process.env,
          FIRESTORE_EMULATOR_HOST: HOST + ':' + port,
          // Part of every project id of the run (rules-tests/harness.ts).
          RULES_RUN_ID: String(process.pid),
        },
      },
    );
    return run.status === null ? 1 : run.status;
  } finally {
    stop();
  }
}

main().then(
  code => process.exit(code),
  err => {
    console.error(err);
    process.exit(1);
  },
);
