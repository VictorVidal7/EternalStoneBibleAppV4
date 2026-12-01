/**
 * 🧩 CustomPlansContext — the user's own reading plans (Sprint 108).
 *
 * Holds the device-local list of custom {@link ReadingPlan}s (built in the plan
 * editor or imported from a together `cplan` link) and persists it to
 * AsyncStorage. On every change it mirrors the list into the module-level
 * registry (see src/lib/reading/customPlans), so pure resolvers
 * (`getReadingPlanById`) and the reading-plan progress context treat a custom
 * plan exactly like a curated one — no server, no cost (DOCS/COMMUNITY_DESIGN
 * §9.1).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {logger} from '@lib/utils/logger';
import type {ReadingPlan} from '@/constants/reading-plans';
import {setRegisteredCustomPlans} from '@lib/reading/customPlans';
import {subscribeBackupRestored} from '@lib/backup/restoreSignal';

const STORAGE_KEY = '@custom_plans';
// R9-697 (revisor E) — a stored list that answers but cannot be read (broken
// JSON, or JSON that is not a list) is set aside here, byte for byte, by the
// first write the user asks for: then `_2`, `_3`… so a rescue is never
// overwritten. Nothing reads them back yet (manual recovery); not in backups.
const UNREADABLE_KEY = '@custom_plans_unreadable';
// Every key a rescue is written under: the base, then `_2`, `_3`…
const RESCUE_KEY = /^@custom_plans_unreadable(_\d+)?$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** A day's reading as the screens show it: a book name and a chapter. */
function isPlanReading(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.book === 'string' &&
    typeof v.chapter === 'number' &&
    (v.verses === undefined || typeof v.verses === 'string')
  );
}

/** A plan day: its number and a list of readings. */
function isPlanDay(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.day === 'number' &&
    Array.isArray(v.readings) &&
    v.readings.every(isPlanReading)
  );
}

/**
 * R9-754 — a custom plan a screen can show, as `customPlanFromBundle` has
 * always written it: Home reads `duration.toString()` and every day's
 * `readings`, the plan screen runs `name` and `description` through
 * `getLocalizedPlan` (`.replace`), and every lookup reads `id`. `icon`,
 * `color` and `custom` are not required: no screen breaks without them.
 * The id is never a name every object already answers to (`__proto__`,
 * `constructor`…): the progress map is keyed by it (the class of R9-470;
 * this app writes `custom-<hash>`).
 */
function isUsableCustomPlan(v: unknown): v is ReadingPlan {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    !(v.id in Object.prototype) &&
    typeof v.name === 'string' &&
    typeof v.description === 'string' &&
    typeof v.duration === 'number' &&
    Array.isArray(v.days) &&
    v.days.every(isPlanDay)
  );
}

/**
 * R9-754 — a stored value as this app writes it: a list whose every entry is
 * a usable plan. The backup restores `@custom_plans` only if it is;
 * otherwise the section fails and the device keeps its own plans
 * (`LOCAL_VALUE_SHAPE`).
 */
export function isCustomPlanListText(raw: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  return Array.isArray(parsed) && parsed.every(isUsableCustomPlan);
}

export interface CustomPlansContextValue {
  /** The user's custom plans, most-recently-saved first. */
  customPlans: ReadingPlan[];
  /** Resolve a custom plan by id (reactive — re-renders when the list loads). */
  getCustomPlanById: (id: string) => ReadingPlan | undefined;
  /**
   * Add or replace a custom plan (dedup by its content-derived id). Like the
   * other two writes, it REJECTS when the list could not be written (R9-698):
   * the caller must not report it saved nor act as if it were.
   */
  saveCustomPlan: (plan: ReadingPlan) => Promise<void>;
  /**
   * Replace the plan `oldId` with `plan` in ONE write (Sprint 110 — editing a
   * custom plan rebuilds it under a fresh content-derived id). Drops both
   * `oldId` and any stale copy of the new id, then puts the edited plan at the
   * front. Atomic so the two ids can't clobber each other across renders.
   */
  replaceCustomPlan: (oldId: string, plan: ReadingPlan) => Promise<void>;
  /**
   * Remove a custom plan. Its reading progress lives in the progress context
   * (mounted outside this one): the caller clears it FIRST (R9-146, decided:
   * deleting a plan deletes its progress), so a process that dies between the
   * two writes leaves the plan at 0 %, never its progress orphaned.
   */
  deleteCustomPlan: (id: string) => Promise<void>;
  /**
   * The stored list has been read (R9-146). Until then «not in the list»
   * proves nothing, and a plan that arrives must not lose progress for it.
   * Stays false while the list is unreadable, and while an unreadable list
   * set aside (`@custom_plans_unreadable`, or `_2`, `_3`…) may hold plans the
   * list lacks.
   */
  loaded: boolean;
}

const CustomPlansContext = createContext<CustomPlansContextValue | undefined>(
  undefined,
);

export function CustomPlansProvider({children}: {children: ReactNode}) {
  const [customPlans, setCustomPlans] = useState<ReadingPlan[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Keep the module-level registry (read by pure resolvers + the progress
  // context) in sync with state, on load and on every edit.
  useEffect(() => {
    setRegisteredCustomPlans(customPlans);
  }, [customPlans]);

  // R9-697 — the list every write builds on: the one read from disk, then the
  // one each write landed. Not `customPlans`: before the read lands that is
  // `[]` (and stays so if the read fails), and a save wrote a list of one
  // over every other plan the user had.
  const listRef = useRef<ReadingPlan[]>([]);
  // The read in flight (or done): true once it answered, false if it failed.
  const readRef = useRef<Promise<boolean> | null>(null);
  // Writes run one after another, each on the list the previous one wrote.
  const writesRef = useRef<Promise<unknown>>(Promise.resolve());
  // The raw value of a list that answered but could not be read: the next
  // write sets it aside before writing over it (null: nothing to set aside).
  const unreadableRef = useRef<string | null>(null);

  const loadCustomPlans = useCallback(async (): Promise<boolean> => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      // Absent, empty or a stored `null`: no plans, nothing to rescue.
      let list: ReadingPlan[] = [];
      let unreadable: string | null = null;
      if (raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          unreadable = raw;
        }
        // R9-754 — of a list, only the plans a screen can show: a `null` or
        // a plan without `days` (a backup file brings this key) made Home
        // throw on every launch. The others stay; the next write drops them.
        if (Array.isArray(parsed)) list = parsed.filter(isUsableCustomPlan);
        else if (parsed !== null) unreadable = raw;
      }
      // R9-146 — «not in the list» proves nothing while the list is
      // unreadable, nor once a rescue holds plans the list no longer has:
      // their days stay on disk, recoverable with the rescue.
      // R9-725 (b) — a rescue may sit under any of its keys (the base, `_2`,
      // `_3`…: the first free one), and the base may be gone with `_2` left.
      let known = unreadable === null;
      if (known) {
        try {
          const keys = await AsyncStorage.getAllKeys();
          known = !keys.some(k => RESCUE_KEY.test(k));
        } catch {
          // Unknown: keep the tombstone off (it only ever clears days).
          known = false;
        }
      } else {
        logger.warn('Custom plans list unreadable: set aside on next write', {
          component: 'CustomPlansContext',
        });
      }
      unreadableRef.current = unreadable;
      listRef.current = list;
      setCustomPlans(list);
      setLoaded(known);
      return true;
    } catch {
      logger.warn('Could not load custom plans', {
        component: 'CustomPlansContext',
      });
      return false;
    }
  }, []);

  useEffect(() => {
    readRef.current = loadCustomPlans();
  }, [loadCustomPlans]);

  // R9-30 — every edit writes a list built from this copy, and the provider
  // outlives a restore from Settings: without the re-read, the next save
  // wrote the pre-import list back over the restored plans.
  useEffect(
    () =>
      subscribeBackupRestored(() => {
        readRef.current = loadCustomPlans();
      }),
    [loadCustomPlans],
  );

  // R9-698 — a write that fails REJECTS to its caller (it was swallowed: the
  // builder then dropped the old plan's progress and said «updated»), and the
  // list in memory changes only once the disk has it.
  const persist = useCallback(async (next: ReadingPlan[]) => {
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      logger.error('Could not save custom plans', err as Error, {
        component: 'CustomPlansContext',
      });
      throw err;
    }
    listRef.current = next;
    setCustomPlans(next);
  }, []);

  // R9-697 — wait for the read before writing. A read that failed is tried
  // once more; if it fails again the write REJECTS (the caller says so,
  // R9-698) rather than write over a list nobody has seen.
  const write = useCallback(
    (change: (list: ReadingPlan[]) => ReadingPlan[]): Promise<void> => {
      const run = async () => {
        readRef.current ??= loadCustomPlans();
        if (!(await readRef.current)) {
          readRef.current = loadCustomPlans();
          if (!(await readRef.current)) {
            throw new Error('Custom plans list unreadable: not overwritten');
          }
        }
        // Revisor E — a list that answered but cannot be read never heals on
        // a retry: set it aside FIRST, then write the new list over it, built
        // on an empty one. If the rescue fails, the list is not written.
        const unreadable = unreadableRef.current;
        if (unreadable !== null) {
          let key = UNREADABLE_KEY;
          for (let n = 2; (await AsyncStorage.getItem(key)) !== null; n++) {
            key = `${UNREADABLE_KEY}_${n}`;
          }
          await AsyncStorage.setItem(key, unreadable);
          logger.warn('Unreadable custom plans set aside', {
            component: 'CustomPlansContext',
            key,
          });
          unreadableRef.current = null;
          listRef.current = [];
        }
        await persist(change(listRef.current));
      };
      const next = writesRef.current.then(run, run);
      writesRef.current = next.catch(() => undefined);
      return next;
    },
    [loadCustomPlans, persist],
  );

  const saveCustomPlan = useCallback(
    // Content-derived id dedupes: re-saving the same plan replaces it in
    // place, a new plan goes to the front (most-recent first).
    (plan: ReadingPlan) =>
      write(list => [plan, ...list.filter(p => p.id !== plan.id)]),
    [write],
  );

  const replaceCustomPlan = useCallback(
    (oldId: string, plan: ReadingPlan) =>
      write(list => [
        plan,
        ...list.filter(p => p.id !== oldId && p.id !== plan.id),
      ]),
    [write],
  );

  const deleteCustomPlan = useCallback(
    (id: string) => write(list => list.filter(p => p.id !== id)),
    [write],
  );

  const getCustomPlanById = useCallback(
    (id: string) => customPlans.find(p => p.id === id),
    [customPlans],
  );

  const value = useMemo<CustomPlansContextValue>(
    () => ({
      customPlans,
      getCustomPlanById,
      saveCustomPlan,
      replaceCustomPlan,
      deleteCustomPlan,
      loaded,
    }),
    [
      customPlans,
      getCustomPlanById,
      saveCustomPlan,
      replaceCustomPlan,
      deleteCustomPlan,
      loaded,
    ],
  );

  return (
    <CustomPlansContext.Provider value={value}>
      {children}
    </CustomPlansContext.Provider>
  );
}

export function useCustomPlans(): CustomPlansContextValue {
  const ctx = useContext(CustomPlansContext);
  if (!ctx) {
    throw new Error('useCustomPlans must be used within a CustomPlansProvider');
  }
  return ctx;
}
