#!/usr/bin/env node
/* eslint-disable */
/**
 * Gift-code redemption — local admin script.
 *
 * Creates/lists/revokes rows in the top-level `giftCodes` Firestore
 * collection, which the `redeemGiftCode` Cloud Function (functions/src/
 * index.ts) reads/writes via the Admin SDK. The mobile app never reads or
 * writes this collection directly.
 *
 * Auth: requires scripts/firebase-admin-key.json (gitignored), exactly like
 * scripts/device2.js. The key grants full admin rights; do NOT commit,
 * paste, or share it.
 *
 * Usage:
 *   node scripts/generate-gift-codes.js create <n> [--note="..."]
 *   node scripts/generate-gift-codes.js list
 *   node scripts/generate-gift-codes.js revoke <code>
 *
 * `create` prints each generated code to stdout — that's the only place
 * they're shown; copy them out before closing the terminal.
 *
 * `revoke` DELETES an available code outright. It refuses to touch one that
 * an account already holds, whatever its state (see codeState below). There's
 * no separate "revoked" status: a mistakenly-created code is meant to simply
 * stop existing.
 *
 * R9-651 — the states of a row, as the endpoint that runs
 * (vercel/gift-code-redeem/api/redeem.ts) writes them:
 *   available  redeemed: false
 *   RESERVED   redeemed: true,  granted: false  — bound to redeemedByUid, and
 *              the grant is NOT recorded: RevenueCat refused it, it is still
 *              out, or its mark failed. That account's next try gets the grant.
 *   DELIVERED  redeemed: true,  granted: true   — RevenueCat accepted the
 *              grant. It does not grant again, not even to that account.
 *   unknown    redeemed: true,  no `granted`    — redeemed before the field
 *              existed. The endpoint treats it as not delivered (that
 *              account's next try gets the grant, once).
 * To stop a code from ever granting again (after revoking its entitlement by
 * hand in RevenueCat), set `granted` to the BOOLEAN true on its row.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEY_PATH = path.join(__dirname, 'firebase-admin-key.json');
const COLLECTION = 'giftCodes';

// Set by connect(), only when this file is run as a command: requiring it
// (the tests do) must not look for the key nor open Firebase.
let admin = null;
let db = null;

function connect() {
  if (!fs.existsSync(KEY_PATH)) {
    console.error(`error: service-account key missing at ${KEY_PATH}`);
    console.error(
      'Generate one in Firebase Console → Project settings → Service accounts ' +
        '→ Generate new private key, save it at that exact path.',
    );
    process.exit(1);
  }
  admin = require('firebase-admin');
  admin.initializeApp({credential: admin.credential.cert(require(KEY_PATH))});
  db = admin.firestore();
}

// Unambiguous, human-typeable charset — excludes 0/O, 1/I/L (easily confused
// when read aloud or hand-copied). 31 symbols, not power-of-two; randomInt()
// below is used specifically because it's unbiased for a non-power-of-two range.
// MUST match RedeemCodeSheet.tsx's CODE_CHARSET (used there for clipboard
// paste-detection) — keep both in sync by hand if this ever changes.
const CODE_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const GROUP_LEN = 4;
const GROUPS = 2;
const MAX_GENERATE_ATTEMPTS = 10;

function randomCode() {
  let out = '';
  for (let g = 0; g < GROUPS; g++) {
    if (g > 0) out += '-';
    for (let i = 0; i < GROUP_LEN; i++) {
      out += CODE_CHARSET[crypto.randomInt(0, CODE_CHARSET.length)];
    }
  }
  return out;
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [k, ...rest] = a.slice(2).split('=');
      flags[k] = rest.length ? rest.join('=') : true;
    } else {
      positional.push(a);
    }
  }
  return {flags, positional};
}

function usage() {
  console.error('commands: create | list | revoke');
  console.error('  create <n> [--note="..."]');
  console.error('  list');
  console.error('  revoke <code>');
  process.exit(1);
}

/** Reserves one never-before-seen code via Firestore's create() (fails if the doc id already exists). */
async function createOneCode(note) {
  for (let attempt = 0; attempt < MAX_GENERATE_ATTEMPTS; attempt++) {
    const code = randomCode();
    try {
      await db
        .collection(COLLECTION)
        .doc(code)
        .create({
          redeemed: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          redeemedByUid: null,
          redeemedAt: null,
          granted: false,
          grantedAt: null,
          note: note || null,
        });
      return code;
    } catch (err) {
      // ALREADY_EXISTS (gRPC code 6) — vanishingly unlikely at this charset
      // size, but retry with a fresh code rather than fail the whole batch.
      if (err && err.code === 6) continue;
      throw err;
    }
  }
  throw new Error(
    `could not reserve a unique code after ${MAX_GENERATE_ATTEMPTS} attempts`,
  );
}

/**
 * R9-651 — what a giftCodes row says. `redeemed` alone means RESERVED, not
 * delivered: this used to print REDEEMED for a code whose grant RevenueCat had
 * refused. Same rule as the endpoint: only the boolean true is "delivered".
 */
function codeState(data) {
  if (!data.redeemed) return 'available';
  if (data.granted === true) return 'delivered';
  if (data.granted === undefined) return 'unknown';
  return 'reserved';
}

const STATE_LABEL = {
  available: 'available',
  reserved: 'RESERVED, not delivered',
  delivered: 'DELIVERED',
  unknown: 'REDEEMED, delivery unknown (old code)',
};

/** One line of `list`. */
function listLine(id, data) {
  const by = data.redeemedByUid ? ` by=${data.redeemedByUid}` : '';
  const note = data.note ? ` note="${data.note}"` : '';
  // A hand-typed value of the wrong type (the string "true") does NOT stop
  // the endpoint from granting again: say so instead of hiding it.
  const odd =
    data.granted !== undefined && typeof data.granted !== 'boolean'
      ? ` (!) granted=${JSON.stringify(data.granted)} is not a boolean`
      : '';
  return `  ${id}  [${STATE_LABEL[codeState(data)]}]${by}${note}${odd}`;
}

async function listCodes(db) {
  const snap = await db
    .collection(COLLECTION)
    .orderBy('createdAt', 'desc')
    .get();
  const lines = [`${snap.size} code(s) in ${COLLECTION}:`];
  snap.forEach(d => lines.push(listLine(d.id, d.data())));
  return lines;
}

/**
 * Why `revoke` will not delete this row, or null when it may. Only an
 * available code is deleted: a reserved one is still owed to its account
 * (deleting it would answer that account's next try with "not found").
 */
function revokeRefusal(code, data) {
  const by = data.redeemedByUid;
  switch (codeState(data)) {
    case 'available':
      return null;
    case 'delivered':
      return `${code} was delivered (to ${by}) — refusing to delete a fulfilled code.`;
    case 'reserved':
      return (
        `${code} is RESERVED by ${by} and its grant is not recorded as delivered ` +
        "(refused, still out, or its mark failed) — refusing to delete it: that account's " +
        'next try still gets the grant. To release it by hand, first check in RevenueCat ' +
        'that the account does not hold the entitlement.'
      );
    default:
      return (
        `${code} was redeemed (by ${by}) before deliveries were recorded — nobody knows ` +
        'whether it was delivered; refusing to delete it. To stop it from granting again, ' +
        'set granted to the boolean true on its row.'
      );
  }
}

/** `revoke`: deletes an available code. Returns {ok, message}; never exits. */
async function revokeCode(db, code) {
  const ref = db.collection(COLLECTION).doc(code);
  const snap = await ref.get();
  if (!snap.exists) return {ok: false, message: `no such code ${code}`};
  const refusal = revokeRefusal(code, snap.data());
  if (refusal) return {ok: false, message: refusal};
  await ref.delete();
  return {ok: true, message: `revoked (deleted) ${code}`};
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd) usage();
  const {flags, positional} = parseFlags(rest);
  connect();

  switch (cmd) {
    case 'create': {
      const n = parseInt(positional[0], 10);
      if (!n || n < 1) usage();
      const note = typeof flags.note === 'string' ? flags.note : null;
      console.log(
        `Generating ${n} code(s)${note ? ` (note: ${note})` : ''}...`,
      );
      const codes = [];
      for (let i = 0; i < n; i++) {
        codes.push(await createOneCode(note));
      }
      console.log('');
      console.log('Generated codes:');
      codes.forEach(c => console.log(`  ${c}`));
      console.log('');
      console.log(
        `${codes.length} code(s) written to ${COLLECTION}/ — copy them out now.`,
      );
      return;
    }
    case 'list': {
      (await listCodes(db)).forEach(line => console.log(line));
      return;
    }
    case 'revoke': {
      const [code] = positional;
      if (!code) usage();
      const result = await revokeCode(db, code);
      if (!result.ok) {
        console.error(`error: ${result.message}`);
        process.exit(1);
      }
      console.log(result.message);
      return;
    }
    default:
      console.error(`unknown command: ${cmd}`);
      usage();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch(err => {
      console.error(
        'generate-gift-codes error:',
        err && err.message ? err.message : err,
      );
      process.exit(1);
    });
}

module.exports = {codeState, listLine, listCodes, revokeRefusal, revokeCode};
