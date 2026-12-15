/**
 * S230, lane F3 — what a server-side LWW rule (R9-126 piece (4)) answers, case
 * by case, in the Firestore emulator.
 *
 * MEASURED with the web SDK (`firebase` 12.17, compat API of
 * `@firebase/rules-unit-testing`) and, where the web SDK cannot produce the
 * value (a double with an integral value), with the emulator's REST API. The
 * rules runtime is the emulator's, not production's, and the client is not the
 * native Android SDK the app ships: this pins what was measured here.
 *
 * The rules text lives in this file: nothing here is `firestore.rules` or
 * `firestore.rules.draft`.
 */
import {
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import {rulesEnv, seed, stored} from './harness';

type Db = ReturnType<RulesTestContext['firestore']>;
type Data = Record<string, unknown>;

const FUTURE_MARGIN_MS = 300000;

const RULES = `
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function owner(uid) {
      return request.auth != null && request.auth.uid == uid;
    }

    // The candidate of the brief, verbatim.
    function lwwOk() {
      return resource == null
          || !('updatedAt' in resource.data) || !(resource.data.updatedAt is number)
          || !('updatedAt' in request.resource.data) || !(request.resource.data.updatedAt is number)
          || request.resource.data.updatedAt >= resource.data.updatedAt;
    }

    // The request MUST carry a numeric updatedAt; a cloud doc without one
    // (or with a string, or null) is still open, once.
    function lwwStrict() {
      return 'updatedAt' in request.resource.data
          && request.resource.data.updatedAt is number
          && (resource == null
              || !('updatedAt' in resource.data)
              || !(resource.data.updatedAt is number)
              || request.resource.data.updatedAt >= resource.data.updatedAt);
    }

    function notFuture() {
      return request.resource.data.updatedAt <= request.time.toMillis() + ${FUTURE_MARGIN_MS};
    }

    // Candidate on create + update, delete apart.
    match /users/{uid}/notes/{id} {
      allow read, delete: if owner(uid);
      allow create, update: if owner(uid) && lwwOk();
    }
    // Candidate on "write" (create + update + delete in one).
    match /users/{uid}/wnotes/{id} {
      allow read: if owner(uid);
      allow write: if owner(uid) && lwwOk();
    }
    match /users/{uid}/strict/{id} {
      allow read, delete: if owner(uid);
      allow create, update: if owner(uid) && lwwStrict();
    }
    match /users/{uid}/bounded/{id} {
      allow read, delete: if owner(uid);
      allow create, update: if owner(uid) && lwwStrict() && notFuture();
    }

    // Probes: each one allows if and only if ONE predicate holds.
    match /probes/reqIsNumber/items/{id} { allow write: if request.resource.data.v is number; }
    match /probes/reqIsInt/items/{id} { allow write: if request.resource.data.v is int; }
    match /probes/reqIsFloat/items/{id} { allow write: if request.resource.data.v is float; }
    match /probes/resIsNumber/items/{id} { allow update: if resource.data.v is number; }
    match /probes/resIsInt/items/{id} { allow update: if resource.data.v is int; }
    match /probes/resIsFloat/items/{id} { allow update: if resource.data.v is float; }
    match /probes/reqHasV/items/{id} { allow write: if 'v' in request.resource.data; }
    match /probes/reqEqRes/items/{id} { allow update: if request.resource.data.v == resource.data.v; }
    match /probes/resNull/items/{id} { allow write: if resource == null; }
    match /probes/reqResNull/items/{id} { allow write: if request.resource == null; }
    match /probes/cmpGe/items/{id} { allow update: if request.resource.data.v >= resource.data.v; }
    match /probes/notIsNumber/items/{id} { allow write: if !(request.resource.data.v is number); }
    match /probes/getNum/items/{id} { allow write: if request.resource.data.get('v', null) is number; }
    match /probes/timeEq/items/{id} { allow read, write: if request.resource == null || request.resource.data.ts == request.time; }
    match /probes/timeLe/items/{id} { allow write: if request.resource.data.t <= request.time.toMillis(); }
    match /probes/timeGe/items/{id} { allow write: if request.resource.data.t >= request.time.toMillis(); }
    match /probes/millisIsInt/items/{id} { allow write: if request.time.toMillis() is int; }
  }
}
`;

/** 'ok', or the `code` the SDK rejected with. */
async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as {code?: string}).code ?? e);
  }
}

const DENIED = 'permission-denied';
const BIG = 1765800000000; // 2025-12-15, in ms: the size of a real updatedAt

describe('F3 — the LWW rule, case by case (emulator, web SDK)', () => {
  let env: RulesTestEnvironment;
  let db: Db;
  let n = 0;
  /** A fresh doc path under `users/ana/<col>`. */
  const fresh = (col: string): string => 'users/ana/' + col + '/d' + ++n;
  const probe = (kind: string): string => 'probes/' + kind + '/items/p' + ++n;

  const host = (): string => String(process.env.FIRESTORE_EMULATOR_HOST);
  const restUrl = (docPath: string): string =>
    'http://' +
    host() +
    '/v1/projects/' +
    env.projectId +
    '/databases/(default)/documents/' +
    docPath;

  /** Writes raw Firestore values past the rules (`Bearer owner`): the only
   *  way to store a DOUBLE with an integral value (the JS SDK sends every
   *  safe integer as `integerValue`). */
  async function restSeed(docPath: string, fields: Data): Promise<void> {
    const res = await fetch(restUrl(docPath), {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({fields}),
    });
    if (!res.ok) {
      throw new Error('restSeed ' + res.status + ' ' + (await res.text()));
    }
  }
  async function restRead(docPath: string): Promise<Data> {
    const res = await fetch(restUrl(docPath), {
      headers: {Authorization: 'Bearer owner'},
    });
    return ((await res.json()) as {fields: Data}).fields;
  }
  /** A write through the rules, as `ana`, with raw Firestore values. With
   *  `mask` it is a merge of those fields; without, the whole doc. Returns
   *  the HTTP status (200, or 403 when the rules deny). */
  async function restWriteAsAna(
    docPath: string,
    fields: Data,
    mask?: string[],
  ): Promise<number> {
    const b64 = (o: unknown): string =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const token =
      b64({alg: 'none', type: 'JWT'}) +
      '.' +
      b64({
        iss: 'https://securetoken.google.com/' + env.projectId,
        aud: env.projectId,
        sub: 'ana',
        user_id: 'ana',
        iat: now,
        exp: now + 3600,
        auth_time: now,
        firebase: {sign_in_provider: 'custom', identities: {}},
      }) +
      '.';
    const q = mask
      ? '?' + mask.map(f => 'updateMask.fieldPaths=' + f).join('&')
      : '';
    const res = await fetch(restUrl(docPath) + q, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({fields}),
    });
    return res.status;
  }

  beforeAll(async () => {
    env = await rulesEnv('f3-lww-semantics', {text: RULES});
    db = env.authenticatedContext('ana').firestore();
  });
  afterAll(async () => {
    await env.cleanup();
  });

  const merge = (p: string, data: Data): Promise<string> =>
    outcome(db.doc(p).set(data, {merge: true}));

  describe('the candidate, on create + update (delete apart)', () => {
    it('create: with and without updatedAt', async () => {
      expect(await merge(fresh('notes'), {note: 'x', updatedAt: 1000})).toBe(
        'ok',
      );
      expect(await merge(fresh('notes'), {note: 'x'})).toBe('ok');
    });

    it('update: newer and equal pass, older is denied', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await merge(p, {note: 'newer', updatedAt: 3000})).toBe('ok');
      expect(await merge(p, {note: 'equal', updatedAt: 3000})).toBe('ok');
      expect(await merge(p, {note: 'older', updatedAt: 2999})).toBe(DENIED);
      expect(await stored(env, p)).toEqual({note: 'equal', updatedAt: 3000});
    });

    it('a cloud doc without updatedAt, with an ISO string, or with null takes ANY write', async () => {
      const none = fresh('notes');
      const iso = fresh('notes');
      const nul = fresh('notes');
      await seed(env, {
        [none]: {note: 'cloud'},
        [iso]: {note: 'cloud', updatedAt: '2026-12-15T00:00:00.000Z'},
        [nul]: {note: 'cloud', updatedAt: null},
      });
      expect(await merge(none, {note: 'w', updatedAt: 1})).toBe('ok');
      expect(await merge(iso, {note: 'w', updatedAt: 1})).toBe('ok');
      expect(await merge(nul, {note: 'w', updatedAt: 1})).toBe('ok');
      // ...and from then on the doc is under LWW.
      expect(await merge(iso, {note: 'w', updatedAt: 0})).toBe(DENIED);
    });

    it('a merge WITHOUT updatedAt: request.resource.data carries the one of the cloud, so it passes', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await merge(p, {note: 'no clock'})).toBe('ok');
      expect(await stored(env, p)).toEqual({note: 'no clock', updatedAt: 2000});

      // The two facts apart, with probes: under {merge: true} the request's
      // doc is the MERGED one (the absent field is there, with the cloud's
      // value); under a plain set() it is not.
      const has = probe('reqHasV');
      const eq = probe('reqEqRes');
      await seed(env, {[has]: {v: 7}, [eq]: {v: 7}});
      expect(await outcome(db.doc(has).set({w: 1}, {merge: true}))).toBe('ok');
      expect(await outcome(db.doc(eq).set({w: 1}, {merge: true}))).toBe('ok');
      expect(await outcome(db.doc(has).set({w: 1}))).toBe(DENIED);
    });

    it('int against float: "is number" covers both, and the comparison mixes them', async () => {
      // The types, first (web SDK: 1000 goes as integerValue, 1000.5 as
      // doubleValue).
      expect(await outcome(db.doc(probe('reqIsNumber')).set({v: 1000}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(probe('reqIsNumber')).set({v: 1000.5}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(probe('reqIsInt')).set({v: 1000}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(probe('reqIsInt')).set({v: 1000.5}))).toBe(
        DENIED,
      );
      expect(await outcome(db.doc(probe('reqIsFloat')).set({v: 1000}))).toBe(
        DENIED,
      );
      expect(await outcome(db.doc(probe('reqIsFloat')).set({v: 1000.5}))).toBe(
        'ok',
      );

      // Cloud int, request double.
      const a = fresh('notes');
      await seed(env, {[a]: {updatedAt: 2000}});
      expect(await merge(a, {updatedAt: 1999.5})).toBe(DENIED);
      expect(await merge(a, {updatedAt: 2000.5})).toBe('ok');
      // Cloud double (2000.5 now), request int.
      expect(await merge(a, {updatedAt: 2000})).toBe(DENIED);
      expect(await merge(a, {updatedAt: 2001})).toBe('ok');
    });

    it('a DOUBLE with an integral value (REST: the JS SDK cannot send one) behaves the same', async () => {
      // In the cloud.
      const p = fresh('notes');
      await restSeed(p, {updatedAt: {doubleValue: 2000}});
      expect(await restRead(p)).toEqual({updatedAt: {doubleValue: 2000}});
      const isNum = probe('resIsNumber');
      const isInt = probe('resIsInt');
      const isFloat = probe('resIsFloat');
      for (const q of [isNum, isInt, isFloat]) {
        await restSeed(q, {v: {doubleValue: 2000}});
      }
      expect(await outcome(db.doc(isNum).set({w: 1}, {merge: true}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(isInt).set({w: 1}, {merge: true}))).toBe(
        DENIED,
      );
      expect(await outcome(db.doc(isFloat).set({w: 1}, {merge: true}))).toBe(
        'ok',
      );
      expect(await merge(p, {updatedAt: 1999})).toBe(DENIED);
      expect(await merge(p, {updatedAt: 2000})).toBe('ok'); // int 2000 >= double 2000
      // In the request.
      const r = fresh('notes');
      await seed(env, {[r]: {updatedAt: 2000}});
      expect(
        await restWriteAsAna(r, {updatedAt: {doubleValue: 1999}}, [
          'updatedAt',
        ]),
      ).toBe(403);
      expect(
        await restWriteAsAna(r, {updatedAt: {doubleValue: 2000}}, [
          'updatedAt',
        ]),
      ).toBe(200);
      expect(await restRead(r)).toEqual({updatedAt: {doubleValue: 2000}});
    });

    it('integers the size of a real clock (1.7e12) compare exactly', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {updatedAt: BIG}});
      expect(await merge(p, {updatedAt: BIG - 1})).toBe(DENIED);
      expect(await merge(p, {updatedAt: BIG})).toBe('ok');
      expect(await merge(p, {updatedAt: BIG + 1})).toBe('ok');
      expect(await merge(p, {updatedAt: BIG + 0.5})).toBe(DENIED);
      expect(await merge(p, {updatedAt: BIG + 1.5})).toBe('ok');
      expect(await merge(p, {updatedAt: BIG + 1})).toBe(DENIED);
    });

    it('a tombstone is one more update: older denied, newer passes', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await merge(p, {deleted: true, updatedAt: 1999})).toBe(DENIED);
      expect(await merge(p, {deleted: true, updatedAt: 2001})).toBe('ok');
      // ...and an older edit does not revive it.
      expect(await merge(p, {deleted: false, updatedAt: 2000})).toBe(DENIED);
    });

    it('a real delete() goes to the DELETE rule, not to update; a re-create with an old clock then passes', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await outcome(db.doc(p).delete())).toBe('ok');
      expect(await stored(env, p)).toBeUndefined();
      // resource == null: nothing to compare with.
      expect(await merge(p, {note: 'old', updatedAt: 1})).toBe('ok');
    });

    it('set() without merge and update() are updates too: older is denied', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await outcome(db.doc(p).set({note: 'w', updatedAt: 1999}))).toBe(
        DENIED,
      );
      expect(
        await outcome(db.doc(p).update({note: 'w', updatedAt: 1999})),
      ).toBe(DENIED);
      expect(await stored(env, p)).toEqual({note: 'cloud', updatedAt: 2000});
    });

    it('a writeBatch with one old write and one valid: the WHOLE batch is denied', async () => {
      const old = fresh('notes');
      const fine = fresh('notes');
      await seed(env, {
        [old]: {note: 'cloud', updatedAt: 2000},
        [fine]: {note: 'cloud', updatedAt: 2000},
      });
      const batch = db.batch();
      batch.set(db.doc(fine), {note: 'w', updatedAt: 3000}, {merge: true});
      batch.set(db.doc(old), {note: 'w', updatedAt: 1000}, {merge: true});
      expect(await outcome(batch.commit())).toBe(DENIED);
      expect(await stored(env, fine)).toEqual({note: 'cloud', updatedAt: 2000});
      expect(await stored(env, old)).toEqual({note: 'cloud', updatedAt: 2000});
    });

    it('a transaction: older is denied, newer commits', async () => {
      const p = fresh('notes');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      const tx = (updatedAt: number): Promise<string> =>
        outcome(
          db.runTransaction(async t => {
            await t.get(db.doc(p));
            t.set(db.doc(p), {note: 'tx', updatedAt}, {merge: true});
          }),
        );
      expect(await tx(1999)).toBe(DENIED);
      expect(await stored(env, p)).toEqual({note: 'cloud', updatedAt: 2000});
      expect(await tx(2001)).toBe('ok');
      expect(await stored(env, p)).toEqual({note: 'tx', updatedAt: 2001});
    });

    it('the ways OUT of the candidate: a request with null, a string, deleteField() or no updatedAt passes, and the doc is then open', async () => {
      const escapes: Array<[string, (p: string) => Promise<unknown>]> = [
        ['null', p => db.doc(p).set({updatedAt: null}, {merge: true})],
        ['string', p => db.doc(p).set({updatedAt: 'x'}, {merge: true})],
        [
          'deleteField',
          p =>
            db
              .doc(p)
              .set(
                {updatedAt: firebase.firestore.FieldValue.delete()},
                {merge: true},
              ),
        ],
        ['set without merge', p => db.doc(p).set({note: 'no clock'})],
      ];
      for (const [name, escape] of escapes) {
        const p = fresh('notes');
        await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
        expect([name, await outcome(escape(p))]).toEqual([name, 'ok']);
        // The older write that was denied a moment ago now passes.
        expect([name, await merge(p, {note: 'old', updatedAt: 1})]).toEqual([
          name,
          'ok',
        ]);
      }
    });
  });

  describe('the candidate on "allow write" (delete included)', () => {
    it('a delete() is DENIED when the cloud doc has a numeric updatedAt, and passes when it has none', async () => {
      // request.resource is null on a delete: every clause of the candidate
      // that reads request.resource.data is an evaluation error.
      const numeric = fresh('wnotes');
      const none = fresh('wnotes');
      await seed(env, {
        [numeric]: {note: 'cloud', updatedAt: 2000},
        [none]: {note: 'cloud'},
      });
      expect(await outcome(db.doc(numeric).delete())).toBe(DENIED);
      expect(await outcome(db.doc(none).delete())).toBe('ok');
      // The probes behind it.
      const reqNull = probe('reqResNull');
      await seed(env, {[reqNull]: {v: 1}});
      expect(await outcome(db.doc(reqNull).set({v: 2}))).toBe(DENIED);
      expect(await outcome(db.doc(reqNull).delete())).toBe('ok');
    });

    it('create and update answer as in the other placement', async () => {
      const p = fresh('wnotes');
      expect(await merge(p, {note: 'x', updatedAt: 2000})).toBe('ok');
      expect(await merge(p, {note: 'x', updatedAt: 1999})).toBe(DENIED);
      expect(await merge(p, {note: 'x', updatedAt: 2000})).toBe('ok');
      // "resource == null" is true on a create, not an error.
      expect(await outcome(db.doc(probe('resNull')).set({v: 1}))).toBe('ok');
    });
  });

  describe('the strict variant: the request must carry a numeric updatedAt', () => {
    it('closes the ways out, and still takes over a cloud doc with no numeric updatedAt', async () => {
      expect(await merge(fresh('strict'), {note: 'x'})).toBe(DENIED);
      expect(await merge(fresh('strict'), {note: 'x', updatedAt: null})).toBe(
        DENIED,
      );
      expect(await merge(fresh('strict'), {note: 'x', updatedAt: 'x'})).toBe(
        DENIED,
      );
      expect(await merge(fresh('strict'), {note: 'x', updatedAt: 1})).toBe(
        'ok',
      );

      const p = fresh('strict');
      await seed(env, {[p]: {note: 'cloud', updatedAt: 2000}});
      expect(await merge(p, {updatedAt: null})).toBe(DENIED);
      expect(await merge(p, {updatedAt: 'x'})).toBe(DENIED);
      expect(
        await merge(p, {updatedAt: firebase.firestore.FieldValue.delete()}),
      ).toBe(DENIED);
      expect(await outcome(db.doc(p).set({note: 'no clock'}))).toBe(DENIED);
      expect(await merge(p, {note: 'older', updatedAt: 1999})).toBe(DENIED);
      // A merge without updatedAt still passes: the merged doc has the
      // cloud's, which is numeric and equal.
      expect(await merge(p, {note: 'no clock'})).toBe('ok');
      expect(await merge(p, {note: 'newer', updatedAt: 2001})).toBe('ok');

      // Old cloud docs.
      const none = fresh('strict');
      const iso = fresh('strict');
      const nul = fresh('strict');
      await seed(env, {
        [none]: {note: 'cloud'},
        [iso]: {note: 'cloud', updatedAt: '2026-12-15T00:00:00.000Z'},
        [nul]: {note: 'cloud', updatedAt: null},
      });
      // A merge without updatedAt on them is denied (the merged doc has no
      // numeric updatedAt)...
      expect(await merge(none, {note: 'w'})).toBe(DENIED);
      expect(await merge(iso, {note: 'w'})).toBe(DENIED);
      expect(await merge(nul, {note: 'w'})).toBe(DENIED);
      // ...and one with a number passes.
      expect(await merge(none, {note: 'w', updatedAt: 1})).toBe('ok');
      expect(await merge(iso, {note: 'w', updatedAt: 1})).toBe('ok');
      expect(await merge(nul, {note: 'w', updatedAt: 1})).toBe('ok');
    });

    it('why the "in" guard: "is" on an absent key is an error (a deny), not false', async () => {
      // !(absent is number) would be true if "is" answered false.
      expect(await outcome(db.doc(probe('notIsNumber')).set({w: 1}))).toBe(
        DENIED,
      );
      expect(await outcome(db.doc(probe('notIsNumber')).set({v: 'x'}))).toBe(
        'ok',
      );
      // Map.get with a default is the short way to write the guard.
      expect(await outcome(db.doc(probe('getNum')).set({w: 1}))).toBe(DENIED);
      expect(await outcome(db.doc(probe('getNum')).set({v: 1}))).toBe('ok');
    });
  });

  describe('request.time in the emulator', () => {
    it('is the clock of the machine the emulator runs on, in whole milliseconds', async () => {
      const p = probe('timeEq');
      const before = Date.now();
      expect(
        await outcome(
          db.doc(p).set({ts: firebase.firestore.FieldValue.serverTimestamp()}),
        ),
      ).toBe('ok');
      const after = Date.now();
      const ts = (await stored(env, p))!.ts as {
        toMillis(): number;
        nanoseconds: number;
      };
      if (process.env.F3_TRACE) {
        process.stdout.write(
          '\nF3 request.time: nanoseconds=' +
            ts.nanoseconds +
            ', ' +
            (ts.toMillis() - before) +
            ' ms after the client clock, ' +
            (after - ts.toMillis()) +
            ' ms before the answer\n',
        );
      }
      // Whole milliseconds: no microseconds in the stored server timestamp.
      expect(ts.nanoseconds % 1000000).toBe(0);
      // The same clock, read by two processes (the JVM and node): a few
      // milliseconds of slack. Exact bounds failed once in a full run
      // (S230, 1 of 224) and passed alone.
      expect(ts.toMillis()).toBeGreaterThanOrEqual(before - 50);
      expect(ts.toMillis()).toBeLessThanOrEqual(after + 50);
      expect(await outcome(db.doc(probe('millisIsInt')).set({v: 1}))).toBe(
        'ok',
      );
      // A client clock is NOT request.time: a Date written by the client
      // does not equal it.
      expect(
        await outcome(
          db.doc(probe('timeEq')).set({ts: new Date(Date.now() - 60000)}),
        ),
      ).toBe(DENIED);
      // toMillis() compares with a client number.
      const now = Date.now();
      expect(await outcome(db.doc(probe('timeLe')).set({t: now - 60000}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(probe('timeLe')).set({t: now + 60000}))).toBe(
        DENIED,
      );
      expect(await outcome(db.doc(probe('timeGe')).set({t: now + 60000}))).toBe(
        'ok',
      );
      expect(await outcome(db.doc(probe('timeGe')).set({t: now - 60000}))).toBe(
        DENIED,
      );
    });
  });

  describe('a clock that runs ahead', () => {
    const DAY = 86400000;

    it('without a bound: one write from the future locks the doc for every honest clock', async () => {
      const p = fresh('strict');
      await seed(env, {[p]: {note: 'cloud', updatedAt: Date.now()}});
      expect(await merge(p, {note: 'ahead', updatedAt: Date.now() + DAY})).toBe(
        'ok',
      );
      expect(await merge(p, {note: 'honest', updatedAt: Date.now()})).toBe(
        DENIED,
      );
      // A tombstone with an honest clock is denied too: it cannot be
      // deleted through the sync path either.
      expect(await merge(p, {deleted: true, updatedAt: Date.now()})).toBe(
        DENIED,
      );
      // The only ways through: a real delete(), or a merge with no clock.
      expect(await merge(p, {note: 'no clock'})).toBe('ok');
      expect(await outcome(db.doc(p).delete())).toBe('ok');
    });

    it('with updatedAt <= request.time + 5 min: the write from the future is denied at the door', async () => {
      const p = fresh('bounded');
      await seed(env, {[p]: {note: 'cloud', updatedAt: Date.now() - 1000}});
      expect(await merge(p, {note: 'ahead', updatedAt: Date.now() + DAY})).toBe(
        DENIED,
      );
      expect(
        await merge(p, {
          note: 'a bit ahead',
          updatedAt: Date.now() + FUTURE_MARGIN_MS - 30000,
        }),
      ).toBe('ok');
      // Create is bounded too.
      expect(
        await merge(fresh('bounded'), {note: 'x', updatedAt: Date.now() + DAY}),
      ).toBe(DENIED);
    });

    it('the bound does not heal a doc that is ALREADY ahead: every write on it is denied, even one without a clock', async () => {
      const p = fresh('bounded');
      await seed(env, {[p]: {note: 'cloud', updatedAt: Date.now() + DAY}});
      // Honest clock: older than the cloud's.
      expect(await merge(p, {note: 'honest', updatedAt: Date.now()})).toBe(
        DENIED,
      );
      // Newer than the cloud's: beyond the bound.
      expect(
        await merge(p, {note: 'ahead', updatedAt: Date.now() + 2 * DAY}),
      ).toBe(DENIED);
      // No clock: the merged doc carries the cloud's, beyond the bound.
      expect(await merge(p, {note: 'no clock'})).toBe(DENIED);
      // Only a real delete() gets it out.
      expect(await outcome(db.doc(p).delete())).toBe('ok');
    });
  });
});
