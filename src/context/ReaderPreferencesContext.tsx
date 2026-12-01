/**
 * 📖 READER PREFERENCES CONTEXT
 *
 * Persisted typography/layout preferences for the verse reader. Hydrates
 * from AsyncStorage on mount and writes every change back. Defaults match
 * the legacy hard-coded reader values so existing users see no visual
 * change until they touch a control.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  subscribeBackupRestored,
  subscribeBackupRestoring,
} from '../lib/backup/restoreSignal';
import {ReaderTheme, isReaderTheme} from '../styles/readerThemes';
import {ReaderFontFamily, isReaderFontFamily} from '../lib/reader/typefaces';

export type {ReaderFontFamily};
export type ReaderTextAlign = 'left' | 'justify';
export type ReaderMargin = 'small' | 'medium' | 'large';
export type {ReaderTheme};

export interface ReaderPreferences {
  fontFamily: ReaderFontFamily;
  /** 14 – 26, stepped by 2 (matches the existing A+/A- bounds). */
  fontSize: number;
  /** Multiplier applied to fontSize → lineHeight. 1.2 – 2.0 by 0.2. */
  lineHeightMultiplier: number;
  textAlign: ReaderTextAlign;
  margin: ReaderMargin;
  /** Reading-surface palette. 'system' (default) follows the app theme. */
  theme: ReaderTheme;
  /**
   * T6.3b grandfathering: permanently `true` once this device is observed,
   * at hydration, to have `theme: 'sepia'` already persisted from BEFORE
   * Sepia became an offering-gated theme. Device-local, never re-derived
   * once set, never synced. See the hydration effect below for the single
   * moment this is computed, and `isReaderThemeUnlocked` in `readerThemes.ts`
   * for how it's consumed.
   */
  sepiaGrandfathered: boolean;
  /**
   * Open the immersive reader automatically when audio starts from the
   * reader's Audio button (Sprint 77, opt-in). Also guarantees the immersive
   * binds to the engine before the first ∞ chapter advance (the S73 follow
   * needs an early bind).
   */
  autoImmersiveOnListen: boolean;
  /**
   * Keep the screen on while reading (opt-in, default off). When enabled, the
   * OS screen-timeout is suspended on the long-dwell screens — the reader, the
   * study tools, the memorization drills and the guided prayer ([[
   * keepAwakeRoutes]]) — so the phone doesn't sleep mid-passage. Off elsewhere
   * to preserve battery.
   */
  keepScreenAwake: boolean;
  /**
   * Change chapter by swiping left/right in the reader (opt-in, default off).
   * The gesture only claims the middle band of the screen width — see
   * [[chapterSwipeGesture]] — so it never fights the Android system
   * back-gesture, which owns the outer edge strip.
   */
  swipeChapterNavigation: boolean;
  /**
   * Highlight the words of Jesus in red while reading (opt-out, default on —
   * a well-known Bible convention). Only takes visible effect on WEB and
   * RVR1960, the reading versions with the underlying marking today
   * (see hasRedLetterData in src/lib/reading/redLetterText.ts); silently
   * inert on every other version.
   */
  redLetterWords: boolean;
}

interface ReaderPreferencesContextValue {
  preferences: ReaderPreferences;
  /** True until AsyncStorage has been read once; reader can render with
   * defaults while this is true. */
  hydrated: boolean;
  setFontFamily: (next: ReaderFontFamily) => void;
  setFontSize: (next: number) => void;
  setLineHeightMultiplier: (next: number) => void;
  setTextAlign: (next: ReaderTextAlign) => void;
  setMargin: (next: ReaderMargin) => void;
  setTheme: (next: ReaderTheme) => void;
  setAutoImmersiveOnListen: (next: boolean) => void;
  setKeepScreenAwake: (next: boolean) => void;
  setSwipeChapterNavigation: (next: boolean) => void;
  setRedLetterWords: (next: boolean) => void;
  /** Reset to defaults. Useful for a "Restore defaults" button. */
  reset: () => void;
}

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  fontFamily: 'sans',
  fontSize: 16,
  lineHeightMultiplier: 1.6,
  textAlign: 'left',
  margin: 'medium',
  theme: 'system',
  sepiaGrandfathered: false,
  autoImmersiveOnListen: false,
  keepScreenAwake: false,
  swipeChapterNavigation: false,
  redLetterWords: true,
};

export const READER_FONT_SIZE_MIN = 14;
export const READER_FONT_SIZE_MAX = 26;
export const READER_FONT_SIZE_STEP = 2;

/** Horizontal padding (dp) the reader applies to verse rows per margin level. */
export const READER_MARGIN_PADDING: Record<ReaderMargin, number> = {
  small: 12,
  medium: 24,
  large: 40,
};

const STORAGE_KEY = '@reader_preferences';

/** `release`: the backup's reload, which ends the hold (R9-284). */
type Hydrate = (release?: boolean) => Promise<boolean>;

const ReaderPreferencesContext = createContext<
  ReaderPreferencesContextValue | undefined
>(undefined);

interface ReaderPreferencesProviderProps {
  children: ReactNode;
}

export const ReaderPreferencesProvider: React.FC<
  ReaderPreferencesProviderProps
> = ({children}) => {
  const [preferences, setPreferences] = useState<ReaderPreferences>(
    DEFAULT_READER_PREFERENCES,
  );
  const [hydrated, setHydrated] = useState(false);
  // R9-413 — the persist effect writes the WHOLE object, so after a read that
  // REJECTED the defaults must not reach the disk (they erased every
  // preference, and `sepiaGrandfathered` with them, for good). While the disk
  // is unread, each change is also kept as a patch; the persist effect
  // re-reads first (one re-read at a time) and lays the patch over what it
  // read. Without a change nothing is written. If the re-read fails too, it
  // writes from memory as before (the way out of R9-212: a read can fail
  // forever), and the disk stays unread: the next change tries again.
  const unreadRef = useRef(false);
  const rereadingRef = useRef(false);
  const pendingRef = useRef<Partial<ReaderPreferences>>({});
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  // R9-284 — from the moment a backup is about to write until its reload
  // (`release`) reads the disk, nothing is written (as the memory deck does,
  // R9-278): a write could run after the backup's `multiSet` and its reload
  // read the object from before over what was restored, or (the Mesa has
  // the turn) run before it and be erased. Each change meanwhile is kept in
  // the patch (`pendingRef`), and the reload lays it over what it reads.
  const holdingRef = useRef(false);

  const hydrateFromStorage = useCallback<Hydrate>(async (release = false) => {
    let raw: string | null;
    try {
      raw = await AsyncStorage.getItem(STORAGE_KEY);
    } catch {
      unreadRef.current = true;
      // The disk stays unread with the patch kept: the next change re-reads
      // and lays it over (R9-413). If that re-read fails too, the effect
      // writes from memory (R9-212): the object from before the backup,
      // with the patch, over what was restored.
      if (release) holdingRef.current = false;
      setHydrated(true);
      return false;
    }
    unreadRef.current = false;
    if (release) holdingRef.current = false;
    const pending = pendingRef.current;
    // A read during the backup is not the reload: the patch waits for it.
    if (!holdingRef.current) pendingRef.current = {};
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<ReaderPreferences>;
        // T6.3b grandfathering — a blob WITHOUT the `sepiaGrandfathered`
        // key predates the gate (every blob written since carries it), and
        // that is the only moment in this device's lifetime where we can
        // observe "what theme did this device have selected before Sepia
        // became offering-gated": `theme: 'sepia'` there marks the device
        // grandfathered for good. A blob that carries the key is obeyed as
        // is (R9-421): re-deriving it from `theme` on every hydration made
        // Sepia picked WITH premium "grandfathered" on the next cold start,
        // outliving the entitlement. No blob at all (new install, the
        // `if (raw)` guard) never sets it: those devices are correctly gated.
        const sepiaGrandfathered =
          parsed.sepiaGrandfathered === undefined
            ? parsed.theme === 'sepia'
            : parsed.sepiaGrandfathered === true;
        // Merge with defaults so new fields added later don't crash an
        // older persisted blob. Sanitize `theme` so a foreign/corrupt
        // value falls back to 'system' rather than a broken palette.
        setPreferences(prev => ({
          ...prev,
          ...parsed,
          theme: isReaderTheme(parsed.theme) ? parsed.theme : prev.theme,
          fontFamily: isReaderFontFamily(parsed.fontFamily)
            ? parsed.fontFamily
            : prev.fontFamily,
          sepiaGrandfathered,
          ...pending,
        }));
      } catch {
        // Corrupt blob — fall through to defaults.
      }
    } else if (release && Object.keys(pending).length > 0) {
      // No blob: a fresh object makes the effect write what was changed.
      setPreferences(prev => ({...prev}));
    }
    setHydrated(true);
    return true;
  }, []);

  useEffect(() => {
    void hydrateFromStorage();
  }, [hydrateFromStorage]);

  // R9-28 — an import rewrites `@reader_preferences` wholesale; the effect
  // below would otherwise persist the pre-import object back over it on the
  // next preference the reader touches.
  useEffect(
    () => subscribeBackupRestored(() => void hydrateFromStorage(true)),
    [hydrateFromStorage],
  );
  useEffect(
    () =>
      subscribeBackupRestoring(() => {
        holdingRef.current = true;
      }),
    [],
  );

  // Whenever preferences change post-hydration, persist them. Don't write
  // during the initial render or we'd overwrite the user's stored value
  // with defaults before hydration finishes.
  useEffect(() => {
    if (!hydrated || holdingRef.current) return;
    if (unreadRef.current) {
      if (rereadingRef.current || Object.keys(pendingRef.current).length === 0)
        return;
      rereadingRef.current = true;
      void hydrateFromStorage().then(ok => {
        rereadingRef.current = false;
        if (ok) {
          // A fresh object re-runs this effect, which writes the merge (also
          // when the re-read found no blob and nothing else changed).
          setPreferences(prev => ({...prev}));
          return;
        }
        // R9-284 — a backup began meanwhile: its reload decides.
        if (holdingRef.current) return;
        pendingRef.current = {};
        AsyncStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(preferencesRef.current),
        ).catch(() => undefined);
      });
      return;
    }
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)).catch(
      () => undefined,
    );
  }, [preferences, hydrated, hydrateFromStorage]);

  // Every change goes through here, so a change made while the disk is
  // unread (R9-413) is kept to lay over what the re-read finds.
  const update = useCallback((patch: Partial<ReaderPreferences>) => {
    if (unreadRef.current || holdingRef.current) {
      pendingRef.current = {...pendingRef.current, ...patch};
    }
    setPreferences(prev => ({...prev, ...patch}));
  }, []);

  const setFontFamily = useCallback(
    (next: ReaderFontFamily) => {
      update({fontFamily: next});
    },
    [update],
  );

  const setFontSize = useCallback(
    (next: number) => {
      const clamped = Math.min(
        READER_FONT_SIZE_MAX,
        Math.max(READER_FONT_SIZE_MIN, Math.round(next)),
      );
      update({fontSize: clamped});
    },
    [update],
  );

  const setLineHeightMultiplier = useCallback(
    (next: number) => {
      update({lineHeightMultiplier: next});
    },
    [update],
  );

  const setTextAlign = useCallback(
    (next: ReaderTextAlign) => {
      update({textAlign: next});
    },
    [update],
  );

  const setMargin = useCallback(
    (next: ReaderMargin) => {
      update({margin: next});
    },
    [update],
  );

  const setTheme = useCallback(
    (next: ReaderTheme) => {
      update({theme: isReaderTheme(next) ? next : 'system'});
    },
    [update],
  );

  const setAutoImmersiveOnListen = useCallback(
    (next: boolean) => {
      update({autoImmersiveOnListen: !!next});
    },
    [update],
  );

  const setKeepScreenAwake = useCallback(
    (next: boolean) => {
      update({keepScreenAwake: !!next});
    },
    [update],
  );

  const setSwipeChapterNavigation = useCallback(
    (next: boolean) => {
      update({swipeChapterNavigation: !!next});
    },
    [update],
  );

  const setRedLetterWords = useCallback(
    (next: boolean) => {
      update({redLetterWords: !!next});
    },
    [update],
  );

  const reset = useCallback(() => {
    // R9-636 — `sepiaGrandfathered` is not a preference: a reset that put the
    // default `false` over it took Sepia away from a grandfathered device
    // for good. The patch leaves the key out, so it survives also when the
    // disk is unread (R9-413).
    const {sepiaGrandfathered: _notAPreference, ...defaults} =
      DEFAULT_READER_PREFERENCES;
    update(defaults);
  }, [update]);

  const value = useMemo<ReaderPreferencesContextValue>(
    () => ({
      preferences,
      hydrated,
      setFontFamily,
      setFontSize,
      setLineHeightMultiplier,
      setTextAlign,
      setMargin,
      setTheme,
      setAutoImmersiveOnListen,
      setKeepScreenAwake,
      setSwipeChapterNavigation,
      setRedLetterWords,
      reset,
    }),
    [
      preferences,
      hydrated,
      setFontFamily,
      setFontSize,
      setLineHeightMultiplier,
      setTextAlign,
      setMargin,
      setTheme,
      setAutoImmersiveOnListen,
      setKeepScreenAwake,
      setSwipeChapterNavigation,
      setRedLetterWords,
      reset,
    ],
  );

  return (
    <ReaderPreferencesContext.Provider value={value}>
      {children}
    </ReaderPreferencesContext.Provider>
  );
};

export const useReaderPreferences = (): ReaderPreferencesContextValue => {
  const ctx = useContext(ReaderPreferencesContext);
  if (!ctx) {
    throw new Error(
      'useReaderPreferences must be used within a ReaderPreferencesProvider',
    );
  }
  return ctx;
};
