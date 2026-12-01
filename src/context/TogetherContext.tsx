/**
 * 🤝 TogetherContext — local "group" membership (Sprint 107).
 *
 * A "group" here is NOT a server entity. When the user joins a shared plan
 * (via a together link/code, see src/lib/together), we record — purely on the
 * device — that this plan is being read "together with [name], since [start]".
 * That lets the Home and plan screens say "leyendo … con [grupo]". Nothing
 * leaves the device; there is no backend, no cost, and no content of any other
 * user is ever stored or shown (DOCS/COMMUNITY_DESIGN.md §9.1).
 *
 * The agreed start date itself is seeded into ReadingPlanProgress via
 * `setPlanStart`, so day-alignment lives with the rest of the plan progress;
 * this context only holds the lightweight membership label.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {logger} from '@lib/utils/logger';
import {subscribeBackupRestored} from '@lib/backup/restoreSignal';

const STORAGE_KEY = '@together_groups';

export interface GroupMembership {
  /** Optional group label the creator put on the invite (already sanitized). */
  name?: string;
  /** Agreed start date, ISO calendar date `YYYY-MM-DD`. */
  startDate: string;
  /** When this device joined, ISO timestamp. */
  joinedAt: string;
}

type MembershipMap = Record<string, GroupMembership>;

/**
 * R9-742 — an entry a screen can show: Home puts `name` inside a `Text` (an
 * object there throws), and the plan screen's invite sheet splits
 * `startDate` on every render (a number there throws). `joinedAt` is never
 * read, so it is not required.
 */
function isGroupMembership(v: unknown): v is GroupMembership {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.startDate === 'string' &&
    (m.name === undefined || typeof m.name === 'string')
  );
}

/** The stored text as a plain object, or null (not JSON, or not an object). */
function parseObject(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

/**
 * R9-742 (revisor, H1; the class of R9-470) — a key no plan can have: a name
 * every object already answers to (`__proto__`, `constructor`…). JSON.parse
 * keeps `"__proto__"` as an own key, and `map["__proto__"] = entry` then
 * swapped the map's prototype: every plan inherited what that entry held.
 */
const isPrototypeKey = (key: string): boolean => key in Object.prototype;

/**
 * R9-742 — the stored map as the provider reads it: only a plain object is a
 * map (a `null` from a backup file made every `getMembership` throw, Home
 * first, on every launch), and of it only the entries a screen can show,
 * under a key a plan can have. Anything else reads as no groups.
 */
function readMembershipMap(raw: string): MembershipMap {
  const parsed = parseObject(raw) ?? {};
  const map: MembershipMap = {};
  for (const [planId, entry] of Object.entries(parsed)) {
    if (!isPrototypeKey(planId) && isGroupMembership(entry)) {
      map[planId] = entry;
    }
  }
  return map;
}

/**
 * R9-742 — a stored value as this app writes it: a plain object whose every
 * entry is a membership, under a key a plan can have. The backup restores
 * `@together_groups` only if it is; otherwise the section fails and the
 * device keeps its own groups (`LOCAL_VALUE_SHAPE`).
 */
export function isMembershipMapText(raw: string): boolean {
  const parsed = parseObject(raw);
  return (
    parsed !== null &&
    Object.entries(parsed).every(
      ([planId, entry]) => !isPrototypeKey(planId) && isGroupMembership(entry),
    )
  );
}

export interface TogetherContextValue {
  /** Membership for a plan, or null if not joined as a group. */
  getMembership: (planId: string) => GroupMembership | null;
  /** Record/refresh membership for a plan (idempotent). */
  joinPlan: (
    planId: string,
    membership: {name?: string; startDate: string},
  ) => Promise<void>;
  /** Drop the group label for a plan (does not touch reading progress). */
  leavePlan: (planId: string) => Promise<void>;
}

const TogetherContext = createContext<TogetherContextValue | undefined>(
  undefined,
);

export function TogetherProvider({children}: {children: ReactNode}) {
  const [memberships, setMemberships] = useState<MembershipMap>({});

  const loadMemberships = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) setMemberships(readMembershipMap(raw));
    } catch {
      logger.warn('Could not load together memberships', {
        component: 'TogetherContext',
      });
    }
  }, []);

  useEffect(() => {
    void loadMemberships();
  }, [loadMemberships]);

  // R9-30 — every join or leave writes a map built from this copy, and the
  // provider outlives a restore from Settings: without the re-read, the next
  // join wrote the pre-import map back over the restored groups.
  useEffect(
    () => subscribeBackupRestored(() => void loadMemberships()),
    [loadMemberships],
  );

  const persist = useCallback(async (next: MembershipMap) => {
    setMemberships(next);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      logger.error('Could not save together memberships', err as Error, {
        component: 'TogetherContext',
      });
    }
  }, []);

  const getMembership = useCallback(
    (planId: string) => memberships[planId] ?? null,
    [memberships],
  );

  const joinPlan = useCallback(
    async (planId: string, membership: {name?: string; startDate: string}) => {
      const next: GroupMembership = {
        startDate: membership.startDate,
        joinedAt: new Date().toISOString(),
      };
      if (membership.name) next.name = membership.name;
      await persist({...memberships, [planId]: next});
    },
    [memberships, persist],
  );

  const leavePlan = useCallback(
    async (planId: string) => {
      if (!memberships[planId]) return;
      const next = {...memberships};
      delete next[planId];
      await persist(next);
    },
    [memberships, persist],
  );

  const value = useMemo<TogetherContextValue>(
    () => ({getMembership, joinPlan, leavePlan}),
    [getMembership, joinPlan, leavePlan],
  );

  return (
    <TogetherContext.Provider value={value}>
      {children}
    </TogetherContext.Provider>
  );
}

export function useTogether(): TogetherContextValue {
  const ctx = useContext(TogetherContext);
  if (!ctx) {
    throw new Error('useTogether must be used within a TogetherProvider');
  }
  return ctx;
}
