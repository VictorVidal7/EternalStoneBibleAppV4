/**
 * The LIVE ruleset (`firestore.rules`, R9-4) in the emulator: what it allows
 * and what it does not. This is the base every stricter rule is compared
 * with, and the smoke test of the harness.
 */
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {LIVE_RULES, rulesEnv, seed, stored} from './harness';

describe('the live Firestore rules', () => {
  let env: RulesTestEnvironment;

  beforeAll(async () => {
    env = await rulesEnv('live-smoke', {file: LIVE_RULES});
  });
  afterEach(async () => {
    await env.clearFirestore();
  });
  afterAll(async () => {
    await env.cleanup();
  });

  it('the owner reads and writes under users/{uid}', async () => {
    const db = env.authenticatedContext('ana').firestore();
    await assertSucceeds(
      db.doc('users/ana/notes/n1').set({note: 'x', updatedAt: 1000}),
    );
    await assertSucceeds(db.doc('users/ana/notes/n1').get());
    expect(await stored(env, 'users/ana/notes/n1')).toEqual({
      note: 'x',
      updatedAt: 1000,
    });
  });

  it('nobody else does, signed in or not', async () => {
    await seed(env, {'users/ana/notes/n1': {note: 'x', updatedAt: 1000}});
    const beto = env.authenticatedContext('beto').firestore();
    const nobody = env.unauthenticatedContext().firestore();
    await assertFails(beto.doc('users/ana/notes/n1').get());
    await assertFails(beto.doc('users/ana/notes/n1').set({note: 'y'}));
    await assertFails(nobody.doc('users/ana/notes/n1').get());
    await assertFails(nobody.doc('users/ana/notes/n1').set({note: 'y'}));
  });

  it('a path outside users/{uid} is closed', async () => {
    const db = env.authenticatedContext('ana').firestore();
    await assertFails(db.doc('giftCodes/abc').get());
    await assertFails(db.doc('giftCodes/abc').set({used: true}));
  });

  it('R9-126 (4): an older updatedAt overwrites a newer one', async () => {
    // The hole the stricter rules close: the live ones do not look at the
    // clock, so the cloud keeps whatever arrives last.
    await seed(env, {'users/ana/notes/n1': {note: 'new', updatedAt: 2000}});
    const db = env.authenticatedContext('ana').firestore();
    await assertSucceeds(
      db
        .doc('users/ana/notes/n1')
        .set({note: 'old', updatedAt: 1000}, {merge: true}),
    );
    expect(await stored(env, 'users/ana/notes/n1')).toEqual({
      note: 'old',
      updatedAt: 1000,
    });
  });
});
