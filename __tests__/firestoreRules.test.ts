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
 * @jest-environment node
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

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
