/**
 * Harness of the Firestore rules tests. They run against the Firestore
 * emulator (`npm run test:rules`), never against the real project.
 *
 * Each ruleset is loaded under its OWN `demo-*` project id, so one run can
 * hold the live rules (`firestore.rules`) and the stricter ones
 * (`firestore.rules.draft`) side by side: a test of a new rule is seen to
 * fail with the old ruleset by running the same request against both.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {setLogLevel} from 'firebase/firestore';

// A denied request is what half of these tests ask for: without this the SDK
// prints a warning with a stack for each one.
setLogLevel('error');

export const ROOT = path.join(__dirname, '..');

/** The rules the console enforces today (R9-4). */
export const LIVE_RULES = 'firestore.rules';
/**
 * The stricter rules of R9-136 / R9-126. Not deployed.
 *
 * RULES_DRAFT_MUTANT (a path from the repo root) replaces them for a
 * MUTATION run only: the draft with one clause taken out, to see that some
 * test falls (S230). Only the launcher sets it, from
 * `npm run test:rules -- --mutant <file>`; it refuses the variable when it
 * comes from the environment (D3-13). Here it is refused outside the
 * launcher (no RULES_RUN_ID), so jest run by hand with a variable left over
 * cannot be green against another file either.
 */
export const NEW_RULES =
  process.env.RULES_DRAFT_MUTANT || 'firestore.rules.draft';
if (process.env.RULES_DRAFT_MUTANT) {
  if (!process.env.RULES_RUN_ID) {
    throw new Error(
      'RULES_DRAFT_MUTANT is set outside `npm run test:rules`: unset it, or ' +
        'run a mutant with `npm run test:rules -- --mutant <file>`.',
    );
  }
  console.warn('rules-tests: NEW_RULES is the mutant ' + NEW_RULES);
}

function emulator(): {host: string; port: number} {
  const at = process.env.FIRESTORE_EMULATOR_HOST;
  if (!at) {
    throw new Error(
      'No Firestore emulator: run these with `npm run test:rules`, not with jest alone.',
    );
  }
  const cut = at.lastIndexOf(':');
  return {host: at.slice(0, cut), port: Number(at.slice(cut + 1))};
}

/**
 * A test environment with the ruleset of `rulesFile` (a path from the repo
 * root) or with the rules text given. `name` keeps its data and its rules
 * apart from every other environment of the run: lowercase letters, digits
 * and dashes.
 */
// The emulator keeps one ruleset per project id, and the id comes from the
// name alone: a second environment with the same name would replace the rules
// of the first without a word, and a test "against the live rules" would run
// against the other ones (Duet D1-5).
const usedNames = new Set<string>();
const RUN = process.env.RULES_RUN_ID ? '-' + process.env.RULES_RUN_ID : '';

export async function rulesEnv(
  name: string,
  rules: {file: string} | {text: string},
): Promise<RulesTestEnvironment> {
  if (usedNames.has(name)) {
    throw new Error('rulesEnv: name already used in this file: ' + name);
  }
  usedNames.add(name);
  const text =
    'text' in rules
      ? rules.text
      : fs.readFileSync(path.join(ROOT, rules.file), 'utf8');
  return initializeTestEnvironment({
    // With the run's id (scripts/test-rules.cjs): two runs that end up on one
    // emulator do not load their rules over each other's (revA, H2).
    projectId: 'demo-essb-' + name + RUN,
    firestore: {rules: text, ...emulator()},
  });
}

/** Writes documents past the rules, to set a scene. `docs`: path → data. */
export async function seed(
  env: RulesTestEnvironment,
  docs: Record<string, Record<string, unknown>>,
): Promise<void> {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for (const [docPath, data] of Object.entries(docs)) {
      await db.doc(docPath).set(data);
    }
  });
}

/** Reads a document past the rules: what the cloud holds after a request. */
export async function stored(
  env: RulesTestEnvironment,
  docPath: string,
): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await env.withSecurityRulesDisabled(async ctx => {
    data = (await ctx.firestore().doc(docPath).get()).data();
  });
  return data;
}
