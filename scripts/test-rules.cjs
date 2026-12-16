#!/usr/bin/env node
/**
 * Runs the Firestore rules tests (rules-tests/) against the Firestore
 * emulator. Nothing here talks to the real project: the emulator is a local
 * process on 127.0.0.1 and every project id is a `demo-*` one.
 *
 *   npm run test:rules                         every rules test
 *   npm run test:rules -- <jest args>          e.g. a file, or -t "name"
 *   npm run test:rules -- --mutant <file> ...  "the draft" is <file> instead
 *                                              of firestore.rules.draft
 *
 * A green run means: the tests asked for RAN against the draft named in the
 * output, and passed. So the run fails when:
 *
 *   - no test ran (a file or a `-t` that matches nothing, `--onlyChanged`
 *     with nothing changed...): exit 2, not jest's 0 (D3-8);
 *   - RULES_DRAFT_MUTANT comes from the environment: a variable left over
 *     from a mutation run would make "the draft" another file. A mutant is
 *     asked for with `--mutant <file>` on the command line, and only then
 *     (D3-13);
 *   - it is stopped by SIGINT, SIGTERM or SIGHUP, or the process that
 *     started it dies (`npm run` killed with SIGTERM): jest and the emulator
 *     are stopped and the exit is 128 + the signal's number (D3-7);
 *   - firebase-tools no longer has the internal module the jar is found
 *     through: a message says what to do (D3-12).
 *
 * Exit codes: 0 = tests ran and passed; 1 = tests ran and something failed
 * (jest's own code); 2 = nothing was tested (the launcher could not set up,
 * or the selection matched no test): a mutation runner must not count it as
 * a killed mutant; 129/130/143 = stopped by SIGHUP/SIGINT/SIGTERM.
 *
 * Every message of this launcher goes to stderr, so that stdout is jest's
 * alone (`--json` without `--outputFile` prints the results there).
 *
 * The emulator needs Java 21 or newer (firebase-tools 15 refuses anything
 * older, and the jar of 15.27.0 is built for Java 21). Its jar is the one
 * firebase-tools downloads (`npx firebase setup:emulators:firestore`, done
 * here if it is missing). It is started from here and not through
 * `firebase emulators:exec`: that one starts the JVM detached, which on
 * Windows opens a console window per run and can leave the JVM alive (seen
 * with the output in a pipe). Started here, the window is hidden and the
 * process is ours to stop.
 *
 * The port is the first free one from RULES_EMULATOR_PORT (default 8791)
 * up, so two runs at once (two worktrees) do not collide.
 *
 * Killed with SIGKILL (or a Task Manager "End task"), this launcher can stop
 * nothing: the emulator stays alive on its port, and jest goes on to the end
 * of its run. The next run takes the next free port. To clean up by hand:
 *   Linux/macOS:  pkill -f cloud-firestore-emulator
 *   PowerShell:   Get-CimInstance Win32_Process -Filter "Name='java.exe'" |
 *                   Where-Object CommandLine -match 'cloud-firestore-emulator' |
 *                   ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
 *
 * This same file is also jest's testResultsProcessor for the run (see the
 * end of the file): it writes the counts of the run where the launcher reads
 * them. It returns the results untouched, so `--json` output is jest's own.
 */
const {spawn, spawnSync} = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOST = '127.0.0.1';
const DRAFT = 'firestore.rules.draft';

/** The firebase-tools release the jar lookup below was written against. */
const KNOWN_FIREBASE_TOOLS = '15.27.0';
const JAR_MODULE = 'firebase-tools/lib/emulator/downloadableEmulators';

const SIGNAL_EXIT = {SIGHUP: 129, SIGINT: 130, SIGTERM: 143};

/** Jest arguments that ask for no test run at all: no "nothing ran" check. */
const NO_RUN_ARGS = new Set([
  '--listTests',
  '--showConfig',
  '--help',
  '-h',
  '--version',
  '-v',
]);

/** A failure of the launcher itself: its message is the whole story. */
class Stop extends Error {}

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

/**
 * Splits the launcher's own `--mutant <file>` from the arguments for jest,
 * which go on exactly as given.
 */
function parseArgs(argv) {
  const jestArgs = [];
  let mutant = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let value;
    if (arg === '--mutant') {
      value = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--mutant=')) {
      value = arg.slice('--mutant='.length);
    } else {
      if (/^--testResultsProcessor(=|$)/.test(arg)) {
        throw new Stop(
          'The launcher sets --testResultsProcessor itself (it counts the ' +
            'tests that ran); it cannot take another one.',
        );
      }
      jestArgs.push(arg);
      continue;
    }
    if (!value || value.startsWith('-')) {
      throw new Stop(
        '--mutant needs a file: --mutant <path from the repo root>',
      );
    }
    if (mutant !== null) {
      throw new Stop('--mutant given twice: one mutant per run.');
    }
    mutant = value;
  }
  return {mutant, jestArgs};
}

/**
 * The file the tests take as the draft, as a path from the repo root (the
 * form rules-tests/harness.ts joins to the root).
 */
function draftFile(mutant) {
  const inherited = process.env.RULES_DRAFT_MUTANT;
  if (inherited) {
    throw new Stop(
      'RULES_DRAFT_MUTANT is set in the environment (' +
        inherited +
        '). A variable left over from a mutation run would make "the draft" ' +
        'another file, so it is refused. Unset it; to run a mutant on ' +
        'purpose, pass it on the command line: ' +
        'npm run test:rules -- --mutant <file> [jest args]',
    );
  }
  if (mutant === null) return null;
  const absolute = path.resolve(ROOT, mutant);
  let isFile = false;
  try {
    isFile = fs.statSync(absolute).isFile();
  } catch {
    // reported below
  }
  if (!isFile) {
    throw new Stop('--mutant: no such file: ' + absolute);
  }
  const fromRoot = path.relative(ROOT, absolute);
  if (path.isAbsolute(fromRoot)) {
    // Windows, another drive: no relative path joins back to it.
    throw new Stop(
      '--mutant: ' + absolute + ' must be on the same drive as the repo.',
    );
  }
  return fromRoot.split(path.sep).join('/');
}

/** The emulator's jar, downloaded if missing. */
function emulatorJar() {
  let installed;
  try {
    installed = require(bin('firebase-tools', 'package.json')).version;
  } catch (err) {
    throw new Stop(
      'firebase-tools is not installed (' +
        String(err.message).split('\n')[0] +
        '). Run `npm ci`.',
    );
  }
  // Not a public API of firebase-tools: the path and the shape of this
  // module can change in any release. When they do, say so and stop; never
  // guess another place for the jar.
  let jar;
  try {
    const {getDownloadDetails} = require(JAR_MODULE);
    if (typeof getDownloadDetails !== 'function') {
      throw new Error('it has no getDownloadDetails()');
    }
    const details = getDownloadDetails('firestore');
    jar = details && details.downloadPath;
    if (typeof jar !== 'string' || !jar.endsWith('.jar')) {
      throw new Error(
        "getDownloadDetails('firestore') gave no .jar downloadPath",
      );
    }
  } catch (err) {
    throw new Stop(
      'Cannot find the Firestore emulator jar. It is looked up through ' +
        JAR_MODULE +
        ', an internal module of firebase-tools, and firebase-tools ' +
        installed +
        ' does not have it as this launcher expects (' +
        String(err.message).split('\n')[0] +
        ').\nThis launcher was written against firebase-tools ' +
        KNOWN_FIREBASE_TOOLS +
        '. Either install exactly that version (package.json, then ' +
        '`npm install`), or update emulatorJar() in scripts/test-rules.cjs ' +
        'to where this firebase-tools keeps the jar.',
    );
  }
  if (!fs.existsSync(jar)) {
    console.error('Downloading the Firestore emulator (once)...');
    const got = spawnSync(
      process.execPath,
      [
        bin('firebase-tools', 'lib/bin/firebase.js'),
        'setup:emulators:firestore',
      ],
      // stdout to our stderr: stdout stays jest's alone.
      {cwd: ROOT, stdio: ['ignore', 2, 2], windowsHide: true},
    );
    if (got.status !== 0) {
      throw new Stop(
        '`firebase setup:emulators:firestore` failed (' +
          (got.error ? got.error.message : 'exit ' + got.status) +
          '): no emulator to test against.',
      );
    }
  }
  if (!fs.existsSync(jar)) {
    throw new Stop(
      'No Firestore emulator jar at ' +
        jar +
        ' after the download: firebase-tools ' +
        installed +
        ' put it elsewhere. Update emulatorJar() in scripts/test-rules.cjs.',
    );
  }
  return jar;
}

/**
 * Stops `child` and everything it started. On Windows `java` is often a
 * launcher that starts the real JVM as its child: `kill()` stopped the
 * launcher and left the emulator running, one per run (29 of them found
 * alive, lane R). The whole tree goes.
 */
function stopTree(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (child.pid === undefined) return; // never started
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } else {
    child.kill(signal);
  }
}

/** Resolves with how `child` ended. */
function ended(child) {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({code: child.exitCode, signal: child.signalCode});
      return;
    }
    child.once('exit', (code, signal) => resolve({code, signal}));
    child.once('error', err => resolve({code: null, signal: null, err}));
  });
}

/** The counts the results processor wrote, or null if it wrote none. */
function readCounts(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function main(argv) {
  const first = Number(process.env.RULES_EMULATOR_PORT || 8791);
  if (!Number.isInteger(first) || first < 1024 || first > 60000) {
    throw new Stop('RULES_EMULATOR_PORT must be a port number');
  }
  const {mutant, jestArgs} = parseArgs(argv);
  const draft = draftFile(mutant) || DRAFT;
  const noRun = jestArgs.some(arg => NO_RUN_ARGS.has(arg));
  const against = mutant
    ? '*** MUTANT RUN: "the draft" is ' + draft + ', NOT ' + DRAFT + ' ***'
    : 'Draft rules: ' + DRAFT;
  console.error(against);

  const jar = emulatorJar();
  let port = first;
  while (!(await isFree(port))) {
    port += 1;
    if (port > first + 40) {
      throw new Stop('No free port from ' + first + ' to ' + port);
    }
  }

  // No rules file: each test loads the ruleset it is about under its own
  // project id (rules-tests/harness.ts), and nothing else talks to this
  // emulator. Its stderr is kept (the last few KB) to say why it did not
  // start, if it does not (a Java older than 21 says so there).
  const emulator = spawn(
    'java',
    ['-Duser.language=en', '-jar', jar, '--host', HOST, '--port', String(port)],
    {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true},
  );
  let javaSaid = '';
  emulator.stderr.on('data', chunk => {
    javaSaid = (javaSaid + chunk).slice(-4000);
  });
  let exited = false;
  let javaError = null;
  emulator.once('exit', () => {
    exited = true;
  });
  emulator.once('error', err => {
    exited = true;
    javaError = err;
  });
  const stopEmulator = () => {
    if (!exited) stopTree(emulator, 'SIGTERM');
  };

  // A signal stops jest (when it runs) and the emulator, and the run ends
  // red. Before D3-7 jest ran under spawnSync, which held every signal until
  // jest had finished, and the run then exited 0.
  let jest = null;
  // The exit code, once a signal or an orphaning has stopped the run.
  let stopped = null;
  const stopAll = (why, code) => {
    if (stopped !== null) return;
    stopped = code;
    // Children first, words after: if whoever reads our stderr is gone, a
    // write can throw, and the processes must be stopped by then.
    if (jest) {
      stopTree(jest, 'SIGTERM');
      // A jest that ignores SIGTERM still has to go.
      setTimeout(() => stopTree(jest, 'SIGKILL'), 10000).unref();
    }
    stopEmulator();
    console.error('\n' + why + ': stopped jest and the Firestore emulator.');
  };
  const onSignal = signal => stopAll(signal, SIGNAL_EXIT[signal]);
  for (const signal of Object.keys(SIGNAL_EXIT)) process.on(signal, onSignal);
  // Through `npm run`, a SIGTERM sent to npm (a script that runs the tests
  // with a timeout, say) reaches the `sh` that npm started, not this
  // process: sh dies, and this run went on alone, jest and the emulator too
  // (measured: both alive after npm had exited). Under npm, our parent dies
  // before us only that way, and then nobody reads the result: stop as for
  // SIGHUP. Run as `node scripts/test-rules.cjs` the parent is a shell that
  // may leave on purpose (setsid, disown), so there this does not watch.
  // Windows does not re-parent an orphan: there it never fires.
  const parent = process.ppid;
  const orphaned = setInterval(() => {
    if (process.env.npm_lifecycle_event && process.ppid !== parent) {
      stopAll('The process that started this run is gone', SIGNAL_EXIT.SIGHUP);
    }
  }, 500).unref();
  // Last resort for any other way out short of SIGKILL (an exception that
  // escapes, a crash on a closed stderr): the children do not outlive us.
  process.on('exit', () => {
    if (jest) stopTree(jest, 'SIGKILL');
    stopEmulator();
  });

  const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-run-'));
  try {
    const deadline = Date.now() + 60000;
    while (!(await listens(port))) {
      if (stopped !== null) return stopped;
      if (exited || Date.now() > deadline) {
        throw new Stop(
          'The Firestore emulator did not start on port ' +
            port +
            (javaError && javaError.code === 'ENOENT'
              ? ': `java` is not on the PATH (the emulator needs Java 21 or newer).'
              : javaError
                ? ': ' + javaError.message
                : '.') +
            (javaSaid.trim() ? '\nIts last words:\n' + javaSaid.trim() : ''),
        );
      }
      await sleep(200);
    }
    // Somebody listens on the port: is it OUR emulator? Two runs started at
    // once can pick the same free port; the JVM that loses the bind exits,
    // and its run went on against the other one's emulator, where each
    // loaded its rules over the other's (revA, H2: both ended green).
    await sleep(1000);
    if (stopped !== null) return stopped;
    if (exited) {
      throw new Stop(
        'Another process took port ' + port + ' first: run the tests again.',
      );
    }

    const resultsFile = path.join(resultsDir, 'counts.json');
    const env = {
      ...process.env,
      FIRESTORE_EMULATOR_HOST: HOST + ':' + port,
      // Part of every project id of the run (rules-tests/harness.ts).
      RULES_RUN_ID: String(process.pid),
      // Where this file, as jest's results processor, writes the counts.
      RULES_RESULTS_FILE: resultsFile,
    };
    if (mutant) env.RULES_DRAFT_MUTANT = draft;
    jest = spawn(
      process.execPath,
      [
        bin('jest', 'bin/jest.js'),
        '-c',
        path.join(ROOT, 'jest.rules.config.js'),
        '--testResultsProcessor',
        __filename,
        ...jestArgs,
      ],
      {cwd: ROOT, stdio: 'inherit', windowsHide: true, env},
    );
    const run = await ended(jest);
    if (stopped !== null) return stopped;
    if (run.err) throw run.err;
    if (run.signal) {
      console.error('jest was killed by ' + run.signal + '.');
      return 1;
    }
    if (noRun) return run.code;

    const counts = readCounts(resultsFile);
    const ran = counts ? counts.passed + counts.failed : 0;
    if (ran === 0) {
      const why = !counts
        ? ''
        : counts.brokenFiles > 0
          ? ' (' + counts.brokenFiles + ' test file(s) failed to run)'
          : counts.total > 0
            ? ' (' + counts.total + ' found, all skipped)'
            : '';
      console.error(
        '\nNo test ran' +
          why +
          ': a run that tests nothing is not a pass. Check the file ' +
          'and -t arguments.',
      );
      return 2;
    }
    console.error(
      '\n' +
        against +
        ' (' +
        counts.passed +
        ' passed, ' +
        counts.failed +
        ' failed, ' +
        counts.skipped +
        ' skipped)',
    );
    return run.code;
  } finally {
    clearInterval(orphaned);
    stopEmulator();
    fs.rmSync(resultsDir, {recursive: true, force: true});
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => {
      console.error(err instanceof Stop ? err.message : err);
      process.exit(err instanceof Stop ? 2 : 1);
    },
  );
} else {
  // Loaded by jest as its testResultsProcessor (`--testResultsProcessor`
  // above): writes how many tests ran and hands the results back untouched.
  // If it cannot write, the launcher finds no counts and the run fails.
  module.exports = results => {
    const file = process.env.RULES_RESULTS_FILE;
    if (file) {
      try {
        fs.writeFileSync(
          file,
          JSON.stringify({
            passed: results.numPassedTests,
            failed: results.numFailedTests,
            skipped: results.numPendingTests + results.numTodoTests,
            total: results.numTotalTests,
            brokenFiles: results.numRuntimeErrorTestSuites,
          }),
        );
      } catch {
        // No counts: the launcher fails the run.
      }
    }
    return results;
  };
}
