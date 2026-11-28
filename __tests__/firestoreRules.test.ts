/**
 * R9-4 — the Firestore security rules live in the repo, and they are the
 * LIVE ones.
 *
 * They used to exist only in the Firebase console: no diff, no review, no
 * rollback, and `firebase deploy --only firestore:rules` could not work
 * because `firebase.json` had no `firestore` section. Now `firestore.rules`
 * holds the live ruleset byte for byte (read with a GET in session 192, never
 * deployed from here), and `firebase.json` points at it.
 *
 * The sha below is the live ruleset's. Change it ONLY after publishing new
 * rules from this file AND reading the live ones back: the point of R9-4 is
 * that the repo says what the console enforces.
 *
 * R9-136 (only the draft): `firestore.rules.draft` holds the stricter rules
 * proposed in session 169 (a list of collections, generous size caps). It is
 * NOT published and `firebase.json` must not point at it until App Check is
 * in and Victor approves each live step. Its collection list is tied here to
 * the one the app wipes on account deletion, so a new collection cannot be
 * forgotten in it.
 *
 * @jest-environment node
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {USER_DATA_COLLECTIONS} from '@lib/sync/deleteAccountData';

const ROOT = path.join(__dirname, '..');
const LIVE_RULES_SHA256 =
  '6da9e0c56a17dc96636052b523ece7dde8ec4b141e7bdf13d3208aa4c7615124';

function firebaseConfig(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
}

/** The rules file `firebase.json` deploys, or null when it names none. */
function pointedRulesFile(): string | null {
  const firestore = firebaseConfig().firestore as {rules?: unknown} | undefined;
  return typeof firestore?.rules === 'string' ? firestore.rules : null;
}

describe('R9-4: the Firestore rules are versioned', () => {
  it('firebase.json points the firestore deploy at firestore.rules', () => {
    expect(pointedRulesFile()).toBe('firestore.rules');
  });

  it('firestore.rules is the live ruleset, byte for byte', () => {
    // A Buffer, not a string: a CRLF or a BOM would be a different ruleset
    // on paper, and a utf8 decode could hide the BOM.
    const bytes = fs.readFileSync(path.join(ROOT, 'firestore.rules'));
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    expect(sha).toBe(LIVE_RULES_SHA256);
  });

  it('the live ruleset keeps every document under its owner (default deny)', () => {
    const text = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    expect(text).toContain("rules_version = '2';");
    expect(text).toContain('match /users/{uid}/{collection=**}');
    expect(text).toContain('request.auth.uid == uid');
    // The only `allow` is the owner's.
    expect(text.match(/\ballow\b/g)).toHaveLength(1);
  });
});

/** The quoted names inside `function <name>(c) { ... c in [ ... ] ... }`. */
function listedIn(source: string, fn: string): string[] {
  const body = new RegExp('function ' + fn + '\\(c\\)\\s*\\{([^}]*)\\}').exec(
    source,
  );
  if (!body) throw new Error('no function ' + fn + ' in the draft');
  const list = /c in \[([^\]]*)\]/.exec(body[1]);
  if (!list) throw new Error('no `c in [...]` in ' + fn);
  return Array.from(list[1].matchAll(/'([^']+)'/g), m => m[1]);
}

describe('R9-136: the stricter rules are a draft, not what deploys', () => {
  const DRAFT = 'firestore.rules.draft';
  const draft = (): string => fs.readFileSync(path.join(ROOT, DRAFT), 'utf8');

  it('the draft exists and firebase.json does not point at it', () => {
    expect(fs.existsSync(path.join(ROOT, DRAFT))).toBe(true);
    expect(pointedRulesFile()).not.toBe(DRAFT);
    // And the file that does deploy is not the draft under another name.
    const pointed = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    expect(pointed).not.toBe(draft());
  });

  it('the draft knows exactly the collections the app keeps per user', () => {
    // A collection the draft forgot would be default-deny once published:
    // every write to it rejected, retried and discarded (R9-33).
    const source = draft();
    const known = [
      ...listedIn(source, 'syncedCollection'),
      ...listedIn(source, 'knownCollection'),
    ];
    expect([...known].sort()).toEqual([...USER_DATA_COLLECTIONS].sort());
  });

  it('the draft still keeps every document under its owner', () => {
    const source = draft();
    expect(source).toContain("rules_version = '2';");
    expect(source).toContain('request.auth != null && request.auth.uid == uid');
    // Every `allow` goes through the owner check.
    const allows = source.match(/^\s*allow [^:]+: if (.*)$/gm) ?? [];
    expect(allows.length).toBeGreaterThanOrEqual(2);
    for (const line of allows) expect(line).toContain('signedInOwner(uid)');
  });
});
