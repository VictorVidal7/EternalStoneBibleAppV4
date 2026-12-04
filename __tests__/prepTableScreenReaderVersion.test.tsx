/**
 * R9-558 (the rest: the Mesa) — `prep/index.tsx` read `@bible_version`
 * straight from disk. When the key names a version this device lacks (a pack
 * never downloaded, through a restored backup or a reset by an older build),
 * the Mesa painted the verse numbers with no text and no notice (confirmed on
 * the emulator in 192e), while the reader had fallen back to an installed
 * version. The model is the study-mode fix (`51e862f7`): the version the
 * reader really uses, not the disk key. The safety net still does NOT write
 * the key (decided, §7): the choice is kept on disk.
 *
 * Lo REAL: the Mesa and `BibleVersionProvider` (the cold start: the saved id,
 * then the DB's answer, then the safety net), `PremiumProvider`, the notes
 * store. Lo sustituido: the DB (it holds RVR1960 and WEB; `getVerse` answers
 * only for those), the UI language, the router, icons, theme.
 */
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider, usePremium} from '../src/context/PremiumContext';
import {
  BibleVersionProvider,
  useBibleVersion,
} from '../src/hooks/useBibleVersion';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import {setPrepSelfReviewQuestion} from '../src/features/study/prepSelfReviewStore';
import {buildPrepTable} from '../src/features/study/prepTable';

let mockRouteParams: Record<string, string> = {};
// ONE object, like the real `useRouter()` (R9-159): a fresh object per
// render would rebuild every `useCallback` that lists `router`, and a
// handler missing a dependency could never go stale here.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockRouteParams,
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
const mockTheme = {
  colors: {
    background: '#000000',
    card: '#111111',
    border: '#222222',
    primary: '#6366f1',
    primaryDark: '#4338ca',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
  },
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));
const MOCK_INSTALLED = ['RVR1960', 'WEB'];
// A verse read for this version (or this verse number) waits here until the
// test releases it.
let mockHeld: {
  version?: string;
  verse?: number;
  waiting: (() => void)[];
} | null = null;
jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getDatabaseStats: jest.fn(async () => ({
      totalVerses: 62000,
      versions: MOCK_INSTALLED,
    })),
    getVerse: jest.fn(
      async (_b: number, _c: number, v: number, version: string) => {
        if (
          mockHeld &&
          (mockHeld.version === version || mockHeld.verse === v)
        ) {
          await new Promise<void>(resolve => {
            mockHeld!.waiting.push(resolve);
          });
        }
        return MOCK_INSTALLED.includes(version)
          ? {text: `Texto ${version} ${v}`}
          : null;
      },
    ),
    getChapterVerseCount: jest.fn(async (_b: number, _c: number, version) =>
      MOCK_INSTALLED.includes(version as string) ? 36 : 0,
    ),
    originalsInstalled: jest.fn(async () => false),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = mockLang.t.prepTable;
let pick: ((id: string) => Promise<void>) | null = null;
function Picker() {
  const {setVersion} = useBibleVersion();
  pick = setVersion;
  return null;
}

// Fake clock: the waits below advance it instead of sleeping on the real one.
// After advancing, ONE real macrotask is yielded (`setImmediate` is not faked)
// so the promise chains drain as they did under the real timers. Only
// `setTimeout`/`setInterval` and `Date` are faked. A real `setTimeout(r, 0)`
// lasts 1 ms nominally in Node: a 0 advances 1.
const avanzaReloj = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(Math.max(1, ms));
  await new Promise<void>(res => setImmediate(res));
};
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await avanzaReloj(0);
    });
  }
}
function mount() {
  return render(
    <PremiumProvider>
      <BibleVersionProvider>
        <Picker />
        <PrepTableScreen />
      </BibleVersionProvider>
    </PremiumProvider>,
  );
}

beforeEach(async () => {
  mockHeld = null;
  pick = null;
  mockRouteParams = {book: 'John', chapter: '3', startVerse: '16'};
  await AsyncStorage.clear();
});

describe('R9-558 — the Mesa follows the reader version, not the disk key', () => {
  it('the key names a pack this device lacks (RV1909): the passage shows the fallback text (RVR1960)', async () => {
    await AsyncStorage.setItem('@bible_version', 'RV1909');
    mount();
    await settle();
    expect(screen.getByText(/Texto RVR1960 16/)).toBeTruthy();
    // The choice is kept on disk (the safety net does not write it).
    expect(await AsyncStorage.getItem('@bible_version')).toBe('RV1909');
  });

  it('a slow run in the saved id (before the DB answered) does not land over the fallback', async () => {
    await AsyncStorage.setItem('@bible_version', 'RV1909');
    mockHeld = {version: 'RV1909', waiting: []};
    mount();
    await settle();
    expect(screen.getByText(/Texto RVR1960 16/)).toBeTruthy();
    const held = mockHeld as {waiting: (() => void)[]};
    mockHeld = null;
    await act(async () => {
      held.waiting.forEach(release => release());
    });
    await settle();
    expect(screen.getByText(/Texto RVR1960 16/)).toBeTruthy();
  });

  it('CONTROL: an installed saved version (WEB) is the one the passage uses', async () => {
    await AsyncStorage.setItem('@bible_version', 'WEB');
    mount();
    await settle();
    expect(screen.getByText(/Texto WEB 16/)).toBeTruthy();
    expect(screen.queryByText(/Texto RVR1960 16/)).toBeNull();
  });

  it('CONTROL: an explicit `version` param wins over the reader version', async () => {
    mockRouteParams = {...mockRouteParams, version: 'WEB'};
    mount();
    await settle();
    expect(screen.getByText(/Texto WEB 16/)).toBeTruthy();
  });

  // The version is now a dependency of `load()`, which re-applies the saved
  // drafts: a reader version change must not erase what was just typed.
  it('a reader version change reloads the passage and keeps the text just typed', async () => {
    mount();
    await settle();
    expect(screen.getByText(/Texto RVR1960 16/)).toBeTruthy();
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(p.sections.bigIdea.label),
        'Recién escrito',
      );
    });
    await act(async () => {
      await pick!('WEB');
    });
    await settle();
    expect(screen.getByText(/Texto WEB 16/)).toBeTruthy();
    expect(screen.getByLabelText(p.sections.bigIdea.label).props.value).toBe(
      'Recién escrito',
    );
  });

  it('a reader version change keeps a template just picked (not saved yet)', async () => {
    mount();
    await settle();
    const tpl = p.templates.narrative;
    const option = () =>
      screen.getByLabelText(`${tpl.label} — ${tpl.description}`);
    await act(async () => {
      fireEvent.press(option());
    });
    expect(option().props.accessibilityState).toMatchObject({selected: true});
    await act(async () => {
      await pick!('WEB');
    });
    await settle();
    expect(screen.getByText(/Texto WEB 16/)).toBeTruthy();
    expect(option().props.accessibilityState).toMatchObject({selected: true});
  });

  // The guard above keeps the notes of a reload of the SAME passage. The
  // focus re-read also runs when the range moves, and puts the OTHER
  // passage's notes (and its stored template) on screen before that
  // passage's load lands. Back on the first passage, its load then took the
  // screen for its own and kept the other passage's template: typing there
  // stamped it on an entry that had none.
  it('range A → B → A before B loads: A keeps its own template (B has a stored one)', async () => {
    const keyA = buildPrepTable('John', 3, 16, 16, {
      maxCrossRefs: 12,
    })!.passageKey;
    const keyB = buildPrepTable('John', 3, 16, 17, {
      maxCrossRefs: 12,
    })!.passageKey;
    await savePrepNote(keyB, 'bigIdea', 'Idea de B', undefined, 'narrative');
    mount();
    await settle();
    const selected = (id: 'narrative' | 'expository') => {
      const tpl = p.templates[id];
      return screen.getByLabelText(`${tpl.label} — ${tpl.description}`).props
        .accessibilityState?.selected;
    };
    expect(selected('expository')).toBe(true);

    // B's load waits on verse 17; the focus re-read of B lands meanwhile.
    mockHeld = {verse: 17, waiting: []};
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${p.increase} ${p.rangeEndLabel}`),
      );
    });
    await settle();
    const held = mockHeld as {waiting: (() => void)[]};
    expect(held.waiting.length).toBeGreaterThan(0);
    // B's stored template is on screen (its notes hide the picker).
    expect(screen.queryByLabelText(p.sections.tension.label)).not.toBeNull();

    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(`${p.decrease} ${p.rangeEndLabel}`),
      );
    });
    await settle();
    mockHeld = null;
    await act(async () => {
      held.waiting.forEach(release => release());
    });
    await settle();
    expect(selected('expository')).toBe(true);
    expect(screen.queryByLabelText(p.sections.tension.label)).toBeNull();

    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText(p.sections.bigIdea.label),
        'Escrito en A',
      );
    });
    await act(async () => {
      await avanzaReloj(900);
    });
    await settle();
    const storedA = await getPrepNotes(keyA);
    expect(storedA.sections.bigIdea).toBe('Escrito en A');
    expect(storedA.template).toBe('expository');
    // B is untouched.
    expect((await getPrepNotes(keyB)).template).toBe('narrative');
  });

  // Behaviour change, on purpose: with no saved pick the Mesa used to fall
  // back to a hard 'RVR1960'; it now shows what the reader shows (the UI
  // language's installed version), like the pulpit already did.
  it('English UI, nothing saved: the passage is in the reader version (WEB), not a hard RVR1960', async () => {
    const before = {language: mockLang.language, t: mockLang.t};
    mockLang.language = 'en';
    mockLang.t = require('../src/i18n/translations').translations.en;
    try {
      mount();
      await settle();
      expect(screen.getByText(/Texto WEB 16/)).toBeTruthy();
      expect(screen.queryByText(/Texto RVR1960 16/)).toBeNull();
    } finally {
      mockLang.language = before.language;
      mockLang.t = before.t;
    }
  });
});

// 7-3 — a premium change rebuilds `table` with the same passage key, and the
// guard above skipped the self-review too: after an account change, the
// checks on screen were the previous account's (the notes were re-read).
describe('R9-558 (7-3) — a reload of the same passage re-reads the self-review', () => {
  let premium: {isPremium: boolean; setPremium: (v: boolean) => Promise<void>};
  function Premium() {
    premium = usePremium();
    return null;
  }
  const sr = mockLang.t.prepSelfReview;
  const progress = (n: number) =>
    sr.progressLabel
      .replace('{{checked}}', String(n))
      .replace('{{total}}', '14');

  it('an isPremium change on the same passage shows the self-review on disk', async () => {
    const key = 'John/3/16';
    await savePrepNote(key, 'bigIdea', 'Cuenta 1', undefined, 'expository');
    await setPrepSelfReviewQuestion(key, 'tensionBeforeResolution', true);
    render(
      <PremiumProvider>
        <BibleVersionProvider>
          <Premium />
          <PrepTableScreen />
        </BibleVersionProvider>
      </PremiumProvider>,
    );
    await settle();
    try {
      expect(premium.isPremium).toBe(false);
      expect(screen.getByText(progress(1))).toBeTruthy();
      // The account change, simulated: the same key now holds no checks.
      await setPrepSelfReviewQuestion(key, 'tensionBeforeResolution', false);
      await act(async () => {
        await premium.setPremium(true);
      });
      await settle();
      expect(screen.getByText(progress(0))).toBeTruthy();
      expect(screen.queryByText(progress(1))).toBeNull();
    } finally {
      // The premium flag outlives AsyncStorage.clear(): put it back.
      await act(async () => {
        await premium.setPremium(false);
      });
      await settle();
    }
  });
});
