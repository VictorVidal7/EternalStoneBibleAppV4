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

  const loadCustomPlans = useCallback(async (): Promise<boolean> => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          listRef.current = parsed as ReadingPlan[];
          setCustomPlans(parsed as ReadingPlan[]);
        }
      }
      setLoaded(true);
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
