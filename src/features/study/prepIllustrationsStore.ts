/**
 * 💡 prepIllustrationsStore — device-local AsyncStorage I/O for the "Banco de
 * ilustraciones" ([[prepIllustrations]], Tanda 4).
 *
 * Persists the whole `PrepIllustrationsMap` under one key, same shape as
 * [[prepSeriesStore]]. Writes are SERIALIZED through a single promise chain —
 * a title edit right after a body edit (or two rapid autosaves) must never
 * race a read-modify-write into losing an edit. NOT synced: a preacher's
 * illustration bank is device-local like every other prep artifact
 * (privacy-first, like [[prepSeriesStore]] / [[prepNotesStore]]).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '@lib/utils/logger';
import {prepKey, prepWrite} from './prepAccount';
import {
  type IllustrationCategory,
  type PrepIllustration,
  type PrepIllustrationsMap,
  createIllustration,
  deleteIllustration,
  generateIllustrationId,
  parsePrepIllustrationsMap,
  serializePrepIllustrationsMap,
  setIllustrationBody,
  setIllustrationCategory,
  setIllustrationTitle,
} from './prepIllustrations';

const PREP_ILLUSTRATIONS_KEY = '@prep_illustrations';

/** Read the whole map (empty map if none/corrupt). */
export async function getAllPrepIllustrations(): Promise<PrepIllustrationsMap> {
  try {
    const raw = await AsyncStorage.getItem(
      await prepKey(PREP_ILLUSTRATIONS_KEY),
    );
    return parsePrepIllustrationsMap(raw);
  } catch (error) {
    logger.warn('Failed to read prep illustrations', {error: String(error)});
    return {};
  }
}

/** Read one illustration (null if it doesn't exist). */
export async function getPrepIllustration(
  id: string,
): Promise<PrepIllustration | null> {
  const map = await getAllPrepIllustrations();
  return map[id] ?? null;
}

// One pending tail keeps every read-modify-write in order.
let writeQueue: Promise<void> = Promise.resolve();

/** Read-modify-write the whole map through the shared queue. */
function mutate(
  fn: (map: PrepIllustrationsMap) => PrepIllustrationsMap,
): Promise<void> {
  // R9-59 — the account of the key `prepKey` gives (see there), save the two
  // detours of `prepWrite`: R9-330 (behind an adoption, to the adopted
  // account) and R9-275 (to the Mesa «sin cuenta»).
  const key = prepKey(PREP_ILLUSTRATIONS_KEY);
  const run = async (resolved: string) => {
    const raw = await AsyncStorage.getItem(resolved);
    const next = fn(parsePrepIllustrationsMap(raw));
    await AsyncStorage.setItem(resolved, serializePrepIllustrationsMap(next));
  };
  // `attempt` reflects the real outcome for the immediate caller; `writeQueue`
  // always resolves so a failed write never wedges the next one behind it.
  const attempt = writeQueue.then(() => prepWrite(key, run));
  writeQueue = attempt.catch(error => {
    logger.warn('Failed to save prep illustrations', {error: String(error)});
  });
  return attempt;
}

/**
 * Create a new BLANK illustration. Returns the created `PrepIllustration`, or
 * `null` if the store was already at `MAX_ILLUSTRATIONS` (callers should
 * check `canCreateIllustration` first for a real "banco lleno" message; this
 * is the defensive result to branch on). R9-52 — rejects when the write
 * failed: `null` keeps meaning "full", not "not saved".
 */
export async function createPrepIllustration(
  category?: IllustrationCategory,
): Promise<PrepIllustration | null> {
  const id = generateIllustrationId();
  const now = Date.now();
  let created: PrepIllustration | null = null;
  await mutate(map => {
    const next = createIllustration(map, now, id, category);
    created = next[id] ?? null;
    return next;
  });
  return created;
}

// R9-52 — every write below rejects when it failed (and logs it): a caller
// that does not await it must `.catch` it. They used to swallow it, and the
// screens reported success.

/** Save an illustration's title. */
export function savePrepIllustrationTitle(
  id: string,
  title: string,
): Promise<void> {
  return mutate(map => setIllustrationTitle(map, id, title));
}

/** Save an illustration's body. */
export function savePrepIllustrationBody(
  id: string,
  body: string,
): Promise<void> {
  return mutate(map => setIllustrationBody(map, id, body));
}

/** Save an illustration's category. */
export function savePrepIllustrationCategory(
  id: string,
  category: IllustrationCategory,
): Promise<void> {
  return mutate(map => setIllustrationCategory(map, id, category));
}

/** Delete an illustration. */
export function deletePrepIllustration(id: string): Promise<void> {
  return mutate(map => deleteIllustration(map, id));
}
