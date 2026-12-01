import {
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
import {BibleVersion} from '../types/bible';
import {BIBLE_VERSIONS, installedVersions} from '../constants/bible';
import bibleDB from '../lib/database';
import {
  setAsideBootstrapVersions,
  subscribeSetAsideVersions,
} from '../lib/database/data-loader';
import {subscribeBackupRestored} from '../lib/backup/restoreSignal';
import {useLanguage} from './useLanguage';
import {useToast} from '../context/ToastContext';

const VERSION_STORAGE_KEY = '@bible_version';

/** The versions that ship in the seeded DB — always available, even offline. */
const BUNDLED_IDS = BIBLE_VERSIONS.filter(v => v.bundled).map(v => v.id);

/**
 * Undefined when version `id` is installed; otherwise the installed one to
 * show instead: same language, then the UI language, then any. The safety
 * net below and the restore re-read share it.
 */
function fallbackIfMissing(
  id: string,
  versionLanguage: string,
  available: BibleVersion[],
  language: string,
): BibleVersion | undefined {
  if (available.some(v => v.id === id)) return undefined;
  return (
    available.find(v => v.language === versionLanguage) ??
    available.find(v => v.language === language) ??
    available[0]
  );
}

interface BibleVersionContextType {
  selectedVersion: BibleVersion;
  setVersion: (versionId: string) => Promise<void>;
  /** Versions usable RIGHT NOW (bundled + any downloaded pack) — never empties. */
  availableVersions: BibleVersion[];
  /** The DISTINCT version ids currently present in the DB (bundled + downloaded). */
  installedVersionIds: string[];
  /** Re-read which versions the DB holds (call after importing a pack). */
  refreshInstalledVersions: () => Promise<void>;
  /**
   * R9-730 — no explicit pick, and no version in the UI language is offered
   * (web: its bundled one was set aside, R9-724 b). The language sync keeps
   * the current version; {@link BibleVersionLanguageNotice} says so.
   */
  languageVersionMissing: boolean;
}

const BibleVersionContext = createContext<BibleVersionContextType | undefined>(
  undefined,
);

export function BibleVersionProvider({children}: {children: ReactNode}) {
  const {language} = useLanguage();
  const [selectedVersion, setSelectedVersion] = useState<BibleVersion>(
    BIBLE_VERSIONS[0],
  );
  // Whether the user has explicitly picked a version in Settings. Until then
  // the version simply follows the UI language.
  const [hasExplicitChoice, setHasExplicitChoice] = useState(false);
  // Which versions the DB actually holds. Starts with the bundled ids so the
  // picker is never empty before the DB read resolves (and so onboarding, which
  // runs while the DB seeds, still shows the shipped versions).
  const [installedVersionIds, setInstalledVersionIds] =
    useState<string[]>(BUNDLED_IDS);
  // Whether the DB has answered at least once (R9-424). Until it has,
  // `installedVersionIds` is only the bundled placeholder above, NOT a fact
  // about the DB — so nothing may conclude "that version isn't installed" yet.
  const [installedKnown, setInstalledKnown] = useState(false);
  // Whether the saved-version read has answered once (R9-730): until then
  // `hasExplicitChoice` false is not a fact either.
  const [savedReadDone, setSavedReadDone] = useState(false);

  // R9-724 (b) — bundled versions the web loader set aside this page load
  // (not whole, and the pack did not arrive; their rows are gone). Native:
  // always none. Read again on subscribe, in case one landed before it.
  const [setAsideIds, setSetAsideIds] = useState<string[]>(
    setAsideBootstrapVersions,
  );
  useEffect(() => {
    const sync = () => {
      const next = setAsideBootstrapVersions();
      setSetAsideIds(prev =>
        prev.length === next.length && prev.every(id => next.includes(id))
          ? prev
          : next,
      );
    };
    sync();
    return subscribeSetAsideVersions(sync);
  }, []);

  // The catalog filtered to what's installed — what every picker should offer.
  // A set-aside bundled version is not: the language sync, the safety net and
  // setVersion below all read this list, so none of them can land on it.
  const availableVersions = useMemo(
    () =>
      installedVersions(installedVersionIds).filter(
        v => !setAsideIds.includes(v.id),
      ),
    [installedVersionIds, setAsideIds],
  );

  // Read the versions present in the `verses` table (bundled + any imported
  // pack). Non-fatal: on failure we keep the bundled defaults so the app still
  // works offline. Exposed so the pack importer can refresh after a download.
  const refreshInstalledVersions = useCallback(async () => {
    try {
      await bibleDB.initialize();
      const stats = await bibleDB.getDatabaseStats();
      if (stats.versions && stats.versions.length > 0) {
        setInstalledVersionIds(stats.versions);
      }
    } catch {
      // Keep the bundled defaults.
    } finally {
      // After the ids (same batch), and ALSO when the read failed: a DB that
      // can't answer must not leave a rowless downloaded version selected for
      // the whole session — the safety net below then falls back to a bundled
      // one, exactly as it did before R9-424.
      setInstalledKnown(true);
    }
  }, []);

  useEffect(() => {
    refreshInstalledVersions();
  }, [refreshInstalledVersions]);

  // Bumped by every explicit pick (R9-30): a saved-version read that started
  // before it must not land over it.
  const pickSeq = useRef(0);
  // What the saved-version read needs to know once its await returns.
  const live = useRef({installedKnown, availableVersions, language});
  live.current = {installedKnown, availableVersions, language};

  const loadSavedVersion = useCallback(async () => {
    const seq = pickSeq.current;
    try {
      const savedVersionId = await AsyncStorage.getItem(VERSION_STORAGE_KEY);
      if (seq !== pickSeq.current) return;
      if (savedVersionId) {
        // Restore from the full catalog; the safety-net effect below corrects it
        // if that version turns out not to be installed (once the DB answers).
        const version = BIBLE_VERSIONS.find(v => v.id === savedVersionId);
        if (version) {
          // Once the DB has answered (a restore, R9-30), resolve it here: a
          // version this device lacks never reaches the tree, not even for
          // one render the net would then undo.
          const now = live.current;
          const shown =
            (now.installedKnown &&
              fallbackIfMissing(
                version.id,
                version.language,
                now.availableVersions,
                now.language,
              )) ||
            version;
          setSelectedVersion(prev => (prev.id === shown.id ? prev : shown));
          setHasExplicitChoice(true);
        }
      }
      // No saved version: the language-sync effect below picks the default.
    } catch (error) {
      console.error('Error loading saved version:', error);
    } finally {
      setSavedReadDone(true);
    }
  }, []);

  useEffect(() => {
    void loadSavedVersion();
  }, [loadSavedVersion]);

  // R9-30 — `@bible_version` travels in the backup, and this provider sits at
  // the root: re-read it when a restore lands, or the whole app keeps reading
  // the pre-import version until a cold start. The same read as the cold
  // start, not `setVersion`: that one drops an id this device lacks (memory
  // and disk would then disagree) and writes the disk back. The restored id
  // stays on disk as the user's choice, exactly like a cold start keeps it.
  useEffect(
    () => subscribeBackupRestored(() => void loadSavedVersion()),
    [loadSavedVersion],
  );

  // While the user has not made an explicit choice, keep the Bible version in
  // sync with the UI language (English → KJV, Spanish → RVR1960) — but only
  // among INSTALLED versions, so we never select an un-downloaded one.
  useEffect(() => {
    if (hasExplicitChoice) return;
    const match = availableVersions.find(v => v.language === language);
    if (match && match.id !== selectedVersion.id) {
      setSelectedVersion(match);
    }
  }, [language, hasExplicitChoice, selectedVersion.id, availableVersions]);

  // R9-730 — when that sync finds nothing, the reader stays in another
  // language. Not a change of version: only what the notice reads.
  const languageVersionMissing =
    savedReadDone &&
    !hasExplicitChoice &&
    !availableVersions.some(v => v.language === language);

  // Safety net: if the selected version isn't installed (a 'WEB' id saved from
  // the old buggy state, or a pack the user later deleted), fall back to a
  // bundled version of the same language, then of the UI language.
  //
  // It waits for the DB's first answer (R9-424). The saved id comes back from a
  // single AsyncStorage read, long before `refreshInstalledVersions` (DB init +
  // two queries); judging it against the bundled placeholder threw away a
  // downloaded version (KJV, RV1909…) on every cold start, and since
  // `hasExplicitChoice` was already true nothing put it back.
  //
  // The fallback is deliberately NOT persisted: this read races the startup
  // re-seed (`initializeBibleData`), so a partial list could otherwise replace
  // the user's saved choice for good.
  useEffect(() => {
    if (!installedKnown) return;
    const fallback = fallbackIfMissing(
      selectedVersion.id,
      selectedVersion.language,
      availableVersions,
      language,
    );
    if (fallback) setSelectedVersion(fallback);
  }, [
    installedKnown,
    availableVersions,
    selectedVersion.id,
    selectedVersion.language,
    language,
  ]);

  const setVersion = useCallback(
    async (versionId: string) => {
      // Only an INSTALLED version can be selected — the picker offers exactly
      // those, but guard here too against stale/programmatic ids.
      const version = availableVersions.find(v => v.id === versionId);
      if (version) {
        pickSeq.current += 1;
        setSelectedVersion(version);
        setHasExplicitChoice(true);
        await AsyncStorage.setItem(VERSION_STORAGE_KEY, versionId);
      }
    },
    [availableVersions],
  );

  return (
    <BibleVersionContext.Provider
      value={{
        selectedVersion,
        setVersion,
        availableVersions,
        installedVersionIds,
        refreshInstalledVersions,
        languageVersionMissing,
      }}>
      {children}
    </BibleVersionContext.Provider>
  );
}

export function useBibleVersion() {
  const context = useContext(BibleVersionContext);
  if (!context) {
    throw new Error('useBibleVersion must be used within BibleVersionProvider');
  }
  return context;
}

/**
 * R9-730 — tells the user, once each time it starts, that the UI language's
 * version is not available in this page load (set aside offline, or with
 * bytes that do not verify, or a 404; only a reload brings it back) and the
 * reader stays where it was. A
 * component and not the provider: the toast provider sits BELOW this one in
 * both root layouts. Mounted by app/_layout.web.tsx (on native every bundled
 * version is always offered, so the condition never holds).
 */
export function BibleVersionLanguageNotice() {
  const {languageVersionMissing, selectedVersion} = useBibleVersion();
  const {language, t} = useLanguage();
  const toast = useToast();
  const message = t.settings.versionLanguageUnavailable.replace(
    '{version}',
    selectedVersion.abbreviation,
  );
  const messageRef = useRef(message);
  messageRef.current = message;
  useEffect(() => {
    if (languageVersionMissing) toast.info(messageRef.current, 6000);
  }, [languageVersionMissing, language, toast]);
  return null;
}

/**
 * Non-throwing variant for code that lives ABOVE the version provider in some
 * trees (or renders without it in unit tests) — returns undefined when there is
 * no provider. The audio engine uses it to follow the selected version's
 * language without hard-coupling to the provider (Sprint 100).
 */
export function useBibleVersionOptional() {
  return useContext(BibleVersionContext);
}
