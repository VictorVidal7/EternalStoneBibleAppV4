/**
 * S230, lane F3 — R9-126 piece (3) with two clients of the SAME uid: a write
 * that waits in the SDK's queue while the network is off, and what happens to
 * it when the network returns and the cloud already holds a newer copy from
 * the other device.
 *
 * MEASURED with the web SDK (`firebase` 12.17, compat API, memory cache)
 * against the Firestore emulator. The app ships the native Android SDK
 * (React Native Firebase): the write pipeline is the same design, but the
 * ORDER in which a listener callback and a promise settle is scheduled by each
 * SDK in its own way. What is pinned here with `expect` is what came out the
 * same in every repetition; the order is reported, not asserted
 * (`F3_TRACE=1` prints every trace, `F3_REPS` sets the repetitions).
 *
 * No step waits a fixed time (Duet D4-6, fixed in D7): each one waits for
 * what it needs to have happened (a snapshot, a settled write, A's view
 * matching the cloud). The shape of the take-back is pinned only as far as
 * it came out the same in 30 repetitions (see `lastChange`).
 */
import {
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {isDeepStrictEqual} from 'util';
import {LIVE_RULES, NEW_RULES, rulesEnv, seed, stored} from './harness';

type Db = ReturnType<RulesTestContext['firestore']>;
type Data = Record<string, unknown>;

const REPS = Number(process.env.F3_REPS || 3);
const DENIED = 'permission-denied';

/** The candidate of the brief, on create + update; delete apart. */
const LWW_RULES = `
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function owner(uid) {
      return request.auth != null && request.auth.uid == uid;
    }
    function lwwOk() {
      return resource == null
          || !('updatedAt' in resource.data) || !(resource.data.updatedAt is number)
          || !('updatedAt' in request.resource.data) || !(request.resource.data.updatedAt is number)
          || request.resource.data.updatedAt >= resource.data.updatedAt;
    }
    match /users/{uid}/{collection}/{docId} {
      allow read, delete: if owner(uid);
      allow create, update: if owner(uid) && lwwOk();
    }
  }
}
`;

/**
 * The safety net of every wait in `play`: far over any real run (a run takes
 * well under a second). No wait ENDS by it on a good run: each one ends when
 * its condition holds. Reaching it fails the test with the trace.
 */
const SAFETY_MS = 20000;

/**
 * One turn of the timers. Not a delay: the SDK hands a snapshot to a listener
 * on a setTimeout(0) of its own, and a timer set after it runs after it.
 */
const nextTimerTurn = (): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, 0));

type OneWrite = {doc: string; data: Data};
type Write = {label: string} & (OneWrite | {batch: OneWrite[]});

interface Scene {
  /** The floor of A's listener: where('updatedAt', '>=', floor). */
  floor: number;
  /** What the cloud holds before anything: doc id → data. */
  base: Record<string, Data>;
  /** What A writes with the network off, in order. */
  writes: Write[];
  /** What B does while A is off: a merge write, or a real delete(). */
  other: Array<OneWrite | {doc: string; remove: true}>;
}

interface Run {
  /** Everything A saw, in order. */
  events: string[];
  /** The part after enableNetwork(). */
  online: string[];
  /** label → 'ok' or the error code. */
  settled: Record<string, string>;
  cloud: Record<string, Data | undefined>;
  /** A's last snapshot: doc id → data. */
  view: Record<string, Data>;
  /** Whether A's last snapshot was clean (server, no pending writes). */
  clean: boolean;
}

let uidCounter = 0;

/** One run of the scene, with two fresh clients of a fresh uid. */
async function play(env: RulesTestEnvironment, scene: Scene): Promise<Run> {
  const uid = 'ana' + ++uidCounter;
  const col = 'users/' + uid + '/notes';
  const pathOf = (id: string): string => col + '/' + id;
  const ids = Array.from(
    new Set([
      ...Object.keys(scene.base),
      ...scene.other.map(o => o.doc),
      ...scene.writes
        .flatMap(w => ('batch' in w ? w.batch : [w]))
        .map(o => o.doc),
    ]),
  );

  const seeds: Record<string, Data> = {};
  for (const [id, data] of Object.entries(scene.base)) {
    seeds[pathOf(id)] = data;
  }
  await seed(env, seeds);

  const a: Db = env.authenticatedContext(uid).firestore();
  const b: Db = env.authenticatedContext(uid).firestore();
  // Two contexts are two apps, each with its own Firestore instance.
  expect(a).not.toBe(b);
  expect(a.app.name).not.toBe(b.app.name);

  const events: string[] = [];
  const settled: Record<string, string> = {};
  let view: Record<string, Data> = {};
  let clean = false;
  let serverSnaps = 0;

  // Duet D4-6: every wait below ends when what it waits for has happened
  // (a snapshot, a settled write), never after a fixed delay. Each thing A
  // observes re-checks the waits that are open.
  const waiters: Array<() => void> = [];
  const observed = (): void => {
    for (const check of [...waiters]) check();
  };
  const until = (what: () => boolean, label: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        // Duet D9-8: if `done` ever ran twice, `indexOf` would give -1 and
        // `splice(-1, 1)` would drop the LAST waiter (another wait).
        const at = waiters.indexOf(check);
        if (at >= 0) waiters.splice(at, 1);
      };
      const check = (): void => {
        if (what()) {
          done();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(
          new Error(
            'not reached: ' + label + '\n  events:\n  ' + events.join('\n  '),
          ),
        );
      }, SAFETY_MS);
      waiters.push(check);
      check();
    });

  const unsubscribe = a
    .collection(col)
    .where('updatedAt', '>=', scene.floor)
    .onSnapshot(
      {includeMetadataChanges: true},
      snap => {
        const flag = (x: boolean): string => (x ? 'T' : 'F');
        const changes = snap
          .docChanges({includeMetadataChanges: true})
          .map(
            c =>
              c.type +
              ' ' +
              c.doc.id +
              '=' +
              String(c.doc.get('deleted') ? 'tomb:' : '') +
              String(c.doc.get('note')) +
              '@' +
              String(c.doc.get('updatedAt')) +
              (c.doc.get('extra') ? '+' + String(c.doc.get('extra')) : '') +
              (c.doc.metadata.hasPendingWrites ? '*' : ''),
          );
        events.push(
          'snap(cache=' +
            flag(snap.metadata.fromCache) +
            ',pend=' +
            flag(snap.metadata.hasPendingWrites) +
            ')[' +
            changes.join('; ') +
            ']',
        );
        view = {};
        snap.forEach(d => {
          view[d.id] = d.data();
        });
        clean = !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
        if (!snap.metadata.fromCache) {
          serverSnaps++;
        }
        observed();
      },
      err => {
        events.push('listener-error(' + err.code + ')');
        observed();
      },
    );

  try {
    await until(() => serverSnaps > 0, 'the first server snapshot of A');
    await a.disableNetwork();
    events.push('-- A: network off');

    for (const w of scene.writes) {
      let p: Promise<void>;
      if ('batch' in w) {
        const batch = a.batch();
        for (const o of w.batch) {
          batch.set(a.doc(pathOf(o.doc)), o.data, {merge: true});
        }
        p = batch.commit();
      } else {
        p = a.doc(pathOf(w.doc)).set(w.data, {merge: true});
      }
      // Never awaited here: it stays pending until the network is back.
      p.then(
        () => {
          settled[w.label] = 'ok';
          events.push(w.label + ' RESOLVED');
          observed();
        },
        (e: {code?: string}) => {
          settled[w.label] = String(e.code);
          events.push(w.label + ' REJECTED(' + e.code + ')');
          observed();
        },
      );
      // A has applied the write LOCALLY, and its listener has fired for it
      // (when the write touches its query), before the next step: a cache
      // read is queued behind the write in A's own queue, and the snapshot
      // the write raised is on a timer set before ours. Order, not time.
      const first = 'batch' in w ? w.batch[0].doc : w.doc;
      await a.doc(pathOf(first)).get({source: 'cache'});
      await nextTimerTurn();
    }

    // B is another device: it reads the cloud, and A's pending write is not
    // there (nor in a cache it would share with A).
    for (const id of ids) {
      const got = await b.doc(pathOf(id)).get({source: 'server'});
      expect(got.data()).toEqual(scene.base[id]);
    }
    for (const o of scene.other) {
      if ('remove' in o) {
        await b.doc(pathOf(o.doc)).delete();
        expect(await stored(env, pathOf(o.doc))).toBeUndefined();
      } else {
        await b.doc(pathOf(o.doc)).set(o.data, {merge: true});
        expect(await stored(env, pathOf(o.doc))).toMatchObject(o.data);
      }
    }
    expect(Object.keys(settled)).toEqual([]);
    events.push('-- B wrote; A: network on');
    const mark = events.length;

    await a.enableNetwork();
    const all = scene.writes.length;
    await until(
      () => Object.keys(settled).length === all,
      'every write of A settled',
    );

    // Every write has its answer, so the cloud is final. A is done when its
    // last snapshot is clean (from the server, nothing pending) and shows
    // exactly what its query holds in the cloud: the docs at or over the
    // floor. Up to D4 this was two fixed delays (400 and 200 ms) around a
    // wait for "clean" alone, which a clean snapshot from BEFORE the
    // take-back could satisfy; under load the take-back came later.
    const cloud: Record<string, Data | undefined> = {};
    for (const id of ids) {
      cloud[id] = await stored(env, pathOf(id));
    }
    const inQuery: Record<string, Data> = {};
    for (const id of ids) {
      const data = cloud[id];
      if (data && (data.updatedAt as number) >= scene.floor) {
        inQuery[id] = data;
      }
    }
    await until(
      () => clean && isDeepStrictEqual(view, inQuery),
      'a clean snapshot of A that matches the cloud ' + JSON.stringify(inQuery),
    );
    return {
      events,
      online: events.slice(mark),
      settled,
      cloud,
      view,
      clean,
    };
  } finally {
    unsubscribe();
  }
}

const traces: string[] = [];

/** `REPS` runs of a scene; the traces are kept for the report. */
async function repeat(
  name: string,
  env: RulesTestEnvironment,
  scene: Scene,
): Promise<Run[]> {
  const runs: Run[] = [];
  for (let i = 0; i < REPS; i++) {
    runs.push(await play(env, scene));
  }
  const orders = new Map<string, number>();
  for (const run of runs) {
    const key = run.online.join('\n      > ');
    orders.set(key, (orders.get(key) ?? 0) + 1);
  }
  traces.push(
    '\n=== ' +
      name +
      ' (' +
      REPS +
      ' runs) ===\n  first run, whole:\n      ' +
      runs[0].events.join('\n      ') +
      '\n  cloud: ' +
      JSON.stringify(runs[0].cloud) +
      '\n  A view: ' +
      JSON.stringify(runs[0].view) +
      '\n  after "network on", by frequency:' +
      Array.from(orders.entries())
        .map(([key, count]) => '\n    x' + count + ':\n      > ' + key)
        .join(''),
  );
  return runs;
}

const BASE = {note: 'base', updatedAt: 1000};
const W = {note: 'W', updatedAt: 2000};
const N = {note: 'N', updatedAt: 3000, extra: 'b'};
const X = {note: 'X', updatedAt: 2000};

const at = (run: Run, what: string): number =>
  run.online.findIndex(e => e.startsWith(what));
/**
 * The last change to doc `id` that A's listener showed after "network on"
 * (e.g. 'modified d1=N@3000+b'), and where in `online` its snapshot is.
 * Not the last snapshot: after the take-back the SDK may still send a
 * snapshot that only changes metadata (`[]`), or show the take-back first
 * from its cache and then from the server (Duet D4-6, measured in D7).
 */
function lastChange(run: Run, id: string): {change: string; index: number} {
  for (let i = run.online.length - 1; i >= 0; i--) {
    const e = run.online[i];
    if (!e.startsWith('snap(')) continue;
    const list = e.slice(e.indexOf('[') + 1, -1);
    const change = list
      .split('; ')
      .filter(c => c.split(' ')[1]?.startsWith(id + '='))
      .pop();
    if (change !== undefined) return {change, index: i};
  }
  return {change: '', index: -1};
}
/** Whether A's listener ever showed N's own note and clock. */
const sawN = (run: Run): boolean => run.events.some(e => e.includes('=N@3000'));

describe('F3 — a write that waited without network, and a newer copy in the cloud', () => {
  let live: RulesTestEnvironment;
  let lww: RulesTestEnvironment;

  beforeAll(async () => {
    live = await rulesEnv('f3-pending-live', {file: LIVE_RULES});
    lww = await rulesEnv('f3-pending-lww', {text: LWW_RULES});
  });
  afterAll(async () => {
    await live.cleanup();
    await lww.cleanup();
    if (process.env.F3_TRACE) {
      process.stdout.write(traces.join('\n') + '\n');
    }
  });

  describe('the LIVE rules (the hole of today)', () => {
    it('W overwrites N in the cloud, and A never sees N', async () => {
      const runs = await repeat('live', live, {
        floor: 0,
        base: {d1: BASE},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: 'ok'});
        // A merge: W's fields over N's. The field only N had survives.
        expect(run.cloud.d1).toEqual({note: 'W', updatedAt: 2000, extra: 'b'});
        expect(run.view.d1).toEqual(run.cloud.d1);
        // N reaches A's listener UNDER the pending W: its note and its
        // updatedAt are masked, so there is nothing to run a local LWW on.
        expect(sawN(run)).toBe(false);
      }
    }, 120000);

    it('the doc did not exist and B created it newer: W lands on top the same way', async () => {
      const runs = await repeat('live-create', live, {
        floor: 0,
        base: {},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: 'ok'});
        expect(run.cloud.d1).toEqual({note: 'W', updatedAt: 2000, extra: 'b'});
        expect(sawN(run)).toBe(false);
      }
    }, 120000);
  });

  describe('the LWW rule', () => {
    it('W is denied: the promise rejects, the cloud keeps N, and A ends on N', async () => {
      const runs = await repeat('lww', lww, {
        floor: 0,
        base: {d1: BASE},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED});
        expect(run.cloud.d1).toEqual(N);
        expect(run.view.d1).toEqual(N);
        expect(run.clean).toBe(true);
        // The take-back is a 'modified' with N, the last change of d1 that
        // A sees, and the rejection comes before it.
        expect(lastChange(run, 'd1').change).toBe('modified d1=N@3000+b');
        expect(at(run, 'W REJECTED')).toBeLessThan(lastChange(run, 'd1').index);
      }
    }, 120000);

    it('W is a tombstone: the same', async () => {
      const runs = await repeat('lww-tombstone', lww, {
        floor: 0,
        base: {d1: BASE},
        writes: [
          {
            label: 'W',
            doc: 'd1',
            data: {note: 'base', deleted: true, updatedAt: 2000},
          },
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED});
        expect(run.cloud.d1).toEqual(N);
        expect(run.view.d1).toEqual(N);
        expect(run.clean).toBe(true);
        expect(lastChange(run, 'd1').change).toBe('modified d1=N@3000+b');
      }
    }, 120000);

    it('the doc did not exist and B created it newer: W is an update by then, and is denied', async () => {
      const runs = await repeat('lww-create', lww, {
        floor: 0,
        base: {},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED});
        expect(run.cloud.d1).toEqual(N);
        expect(run.view.d1).toEqual(N);
        expect(run.clean).toBe(true);
        // The doc A had added locally turns into N. Up to D4 this said
        // "'modified', not 'removed' + 'added'"; in D7, 2 of 30 runs took
        // it back from the cache first (a 'removed' of W, the doc was not
        // there before) and then showed N as 'added'. Either way A ends on
        // N, after the rejection.
        expect(['modified d1=N@3000+b', 'added d1=N@3000+b']).toContain(
          lastChange(run, 'd1').change,
        );
        expect(at(run, 'W REJECTED')).toBeLessThan(lastChange(run, 'd1').index);
      }
    }, 120000);

    it('B DELETED the doc for real: W is a create by then, and passes (the doc is back)', async () => {
      const runs = await repeat('lww-deleted', lww, {
        floor: 0,
        base: {d1: {note: 'base', updatedAt: 5000}},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', remove: true}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: 'ok'});
        expect(run.cloud.d1).toEqual(W);
      }
    }, 120000);

    it('everything under the floor of A: A gets the rejection and NO snapshot of the doc; it never sees N', async () => {
      // With LWW a doc that is in A's query cannot go under its floor by a
      // write (that write would be the older one): the case left is a doc
      // that was under the floor all along.
      const p = 'users/ana-floor/notes/d1';
      await seed(lww, {[p]: {note: 'in view', updatedAt: 6000}});
      await expect(
        lww
          .authenticatedContext('ana-floor')
          .firestore()
          .doc(p)
          .set({note: 'under the floor', updatedAt: 4000}, {merge: true}),
      ).rejects.toMatchObject({code: DENIED});

      const runs = await repeat('lww-floor', lww, {
        floor: 5000,
        base: {d1: BASE},
        writes: [{label: 'W', doc: 'd1', data: W}],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED});
        expect(run.cloud.d1).toEqual(N);
        expect(run.view).toEqual({});
        expect(run.events.some(e => e.includes('d1='))).toBe(false);
      }
    }, 120000);

    it('the doc is in the query of A and W is under its floor (a restored backup)', async () => {
      const inView = {note: 'base', updatedAt: 6000};
      const restored = {note: 'W', updatedAt: 3000};
      const alone = await repeat('lww-floor-in-view', lww, {
        floor: 5000,
        base: {d1: inView},
        writes: [{label: 'W', doc: 'd1', data: restored}],
        other: [],
      });
      const newer = {note: 'N7', updatedAt: 7000, extra: 'b'};
      const withN = await repeat('lww-floor-in-view-N', lww, {
        floor: 5000,
        base: {d1: inView},
        writes: [{label: 'W', doc: 'd1', data: restored}],
        other: [{doc: 'd1', data: newer}],
      });
      for (const run of [...alone, ...withN]) {
        expect(run.settled).toEqual({W: DENIED});
        // The 'removed' comes when W is written LOCALLY (it takes the doc
        // out of A's own query), with the network still off...
        expect(
          run.events.indexOf('snap(cache=T,pend=F)[removed d1=base@6000]'),
        ).toBeGreaterThan(-1);
        expect(run.online.some(e => e.includes('removed'))).toBe(false);
        // ...and the take-back comes after the rejection, with A clean.
        expect(at(run, 'W REJECTED')).toBeLessThan(lastChange(run, 'd1').index);
        expect(run.clean).toBe(true);
      }
      for (const run of alone) {
        expect(run.cloud.d1).toEqual(inView);
        expect(run.view.d1).toEqual(inView);
        expect(lastChange(run, 'd1').change).toBe('added d1=base@6000');
      }
      // With N7 the take-back is an 'added' of N7; in D7, 2 of 30 runs
      // first put back the cached base ('added', from the cache) and then
      // showed N7 as 'modified'. Either way A ends on N7.
      for (const run of withN) {
        expect(run.cloud.d1).toEqual(newer);
        expect(run.view.d1).toEqual(newer);
        expect(['added d1=N7@7000+b', 'modified d1=N7@7000+b']).toContain(
          lastChange(run, 'd1').change,
        );
      }
    }, 120000);

    it('LIVE rules, the same restored backup: W goes up and the doc leaves the query of A', async () => {
      const runs = await repeat('live-floor-in-view', live, {
        floor: 5000,
        base: {d1: {note: 'base', updatedAt: 6000}},
        writes: [{label: 'W', doc: 'd1', data: {note: 'W', updatedAt: 3000}}],
        other: [],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: 'ok'});
        expect(run.cloud.d1).toEqual({note: 'W', updatedAt: 3000});
        expect(run.view).toEqual({});
      }
    }, 120000);

    it('two pending on the SAME doc, W old and W2 newer than N: W is denied and W2 still goes up', async () => {
      const runs = await repeat('lww-two-same', lww, {
        floor: 0,
        base: {d1: BASE},
        writes: [
          {label: 'W', doc: 'd1', data: W},
          {label: 'W2', doc: 'd1', data: {note: 'W2', updatedAt: 4000}},
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED, W2: 'ok'});
        // W2 merged over N (never over W).
        expect(run.cloud.d1).toEqual({
          note: 'W2',
          updatedAt: 4000,
          extra: 'b',
        });
        expect(run.view.d1).toEqual(run.cloud.d1);
        // One at a time, in the order they were queued.
        expect(at(run, 'W REJECTED')).toBeLessThan(at(run, 'W2 RESOLVED'));
        // A never falls back to N in between: W2 is still on top.
        expect(sawN(run)).toBe(false);
      }
    }, 120000);

    it('two pending on the same doc, both older than N: each one is denied on its own', async () => {
      const runs = await repeat('lww-two-same-old', lww, {
        floor: 0,
        base: {d1: BASE},
        writes: [
          {label: 'W', doc: 'd1', data: W},
          {label: 'W2', doc: 'd1', data: {note: 'W2', updatedAt: 2500}},
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED, W2: DENIED});
        expect(run.cloud.d1).toEqual(N);
        expect(run.view.d1).toEqual(N);
        expect(at(run, 'W REJECTED')).toBeLessThan(at(run, 'W2 REJECTED'));
      }
    }, 120000);

    it('two pending on two docs, the denied one first: the other still goes up', async () => {
      const runs = await repeat('lww-two-docs', lww, {
        floor: 0,
        base: {d1: BASE, d2: BASE},
        writes: [
          {label: 'W', doc: 'd1', data: W},
          {label: 'X', doc: 'd2', data: X},
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED, X: 'ok'});
        expect(run.cloud).toEqual({d1: N, d2: X});
        expect(run.view).toEqual(run.cloud);
        expect(at(run, 'W REJECTED')).toBeLessThan(at(run, 'X RESOLVED'));
      }
    }, 120000);

    it('two pending on two docs, the denied one second: the same', async () => {
      const runs = await repeat('lww-two-docs-inverse', lww, {
        floor: 0,
        base: {d1: BASE, d2: BASE},
        writes: [
          {label: 'X', doc: 'd2', data: X},
          {label: 'W', doc: 'd1', data: W},
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({X: 'ok', W: DENIED});
        expect(run.cloud).toEqual({d1: N, d2: X});
        expect(run.view).toEqual(run.cloud);
        expect(at(run, 'X RESOLVED')).toBeLessThan(at(run, 'W REJECTED'));
      }
    }, 120000);

    it('three pending, denied + valid + denied: the valid one in the middle goes up', async () => {
      const runs = await repeat('lww-three', lww, {
        floor: 0,
        base: {d1: BASE, d2: BASE, d3: BASE},
        writes: [
          {label: 'W', doc: 'd1', data: W},
          {label: 'X', doc: 'd2', data: X},
          {label: 'Y', doc: 'd3', data: {note: 'Y', updatedAt: 2000}},
        ],
        other: [
          {doc: 'd1', data: N},
          {doc: 'd3', data: N},
        ],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({W: DENIED, X: 'ok', Y: DENIED});
        expect(run.cloud).toEqual({d1: N, d2: X, d3: N});
        expect(run.view).toEqual(run.cloud);
      }
    }, 120000);

    it('ONE writeBatch with a denied write and a valid one: both fall, and the valid one is taken back too', async () => {
      const runs = await repeat('lww-batch', lww, {
        floor: 0,
        base: {d1: BASE, d2: BASE},
        writes: [
          {
            label: 'BATCH',
            batch: [
              {doc: 'd2', data: X},
              {doc: 'd1', data: W},
            ],
          },
        ],
        other: [{doc: 'd1', data: N}],
      });
      for (const run of runs) {
        expect(run.settled).toEqual({BATCH: DENIED});
        expect(run.cloud).toEqual({d1: N, d2: BASE});
        expect(run.view).toEqual(run.cloud);
      }
    }, 120000);
  });
});

/**
 * S230, lane R — piece (3) again, against the FILE `firestore.rules.draft`
 * (its `lwwOk` is the strict variant: the request must carry a clock). The
 * scenes above use a text of their own (wave 1) and stay as they were.
 */
describe('F3 — the same scenes against firestore.rules.draft', () => {
  let draft: RulesTestEnvironment;

  beforeAll(async () => {
    draft = await rulesEnv('f3-pending-draft', {file: NEW_RULES});
  });
  afterAll(async () => {
    await draft.cleanup();
  });

  it('W is denied: the promise rejects, the cloud keeps N, and A ends on N', async () => {
    const runs = await repeat('draft', draft, {
      floor: 0,
      base: {d1: BASE},
      writes: [{label: 'W', doc: 'd1', data: W}],
      other: [{doc: 'd1', data: N}],
    });
    for (const run of runs) {
      expect(run.settled).toEqual({W: DENIED});
      expect(run.cloud.d1).toEqual(N);
      expect(run.view.d1).toEqual(N);
      expect(run.clean).toBe(true);
    }
  }, 120000);

  it('two pending on the same doc, W old and W2 newer than N: W is denied and W2 still goes up', async () => {
    const runs = await repeat('draft-two-same', draft, {
      floor: 0,
      base: {d1: BASE},
      writes: [
        {label: 'W', doc: 'd1', data: W},
        {label: 'W2', doc: 'd1', data: {note: 'W2', updatedAt: 4000}},
      ],
      other: [{doc: 'd1', data: N}],
    });
    for (const run of runs) {
      expect(run.settled).toEqual({W: DENIED, W2: 'ok'});
      expect(run.cloud.d1).toEqual({note: 'W2', updatedAt: 4000, extra: 'b'});
      expect(run.view.d1).toEqual(run.cloud.d1);
    }
  }, 120000);
});
