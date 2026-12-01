/**
 * Tanda 4 — the "Mesa de preparación" screen's narrow notes-only refocus
 * effect (`app/features/prep/index.tsx`'s `useFocusEffect` added alongside
 * the illustration-bank insert flow).
 *
 * A plain `useEffect(() => load(), [load])` only re-runs when `load`'s own
 * deps (`table`, `params.version`) change — NOT just because the reader
 * navigated away (e.g. to the illustrations bank at
 * `/features/prep/illustrations` to insert a saved illustration into these
 * notes) and came back. Without a focus-triggered re-read, a note appended
 * by that OTHER screen (a real write to the SAME `@prep_notes` AsyncStorage
 * key, via `savePrepNote`) would sit unseen in storage until some unrelated
 * reload. This file proves the fix: re-reading ONLY the notes on refocus
 * picks up a change written while this screen stayed mounted underneath.
 *
 * Deliberately does NOT locally mock `@react-native-async-storage/async-
 * storage` — unlike the sibling prepTableScreen*.test.tsx files, this test
 * needs the REAL stateful in-memory mock registered globally in
 * jest.setup.js, since it seeds a note through the real prepNotesStore and
 * must see the SAME store the component reads. `version: 'RVR1960'` is
 * passed explicitly in the route params so `resolveVersion` short-circuits
 * and never touches AsyncStorage for the reading-version key, keeping that
 * lookup out of the way of the notes assertions.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {savePrepNote} from '../src/features/study/prepNotesStore';
import {translations} from '../src/i18n/translations';

// The focus as expo-router gives it (R9-719, revisor 9): each
// `useFocusEffect` callback runs on mount (the screen opens focused) and
// again when it changes while focused; `blurScreen()` runs every cleanup,
// and `focusScreen()` runs EVERY callback again, in registration order. The
// Mesa counts its focuses in one callback and re-reads its notes in another:
// replaying only the last one made every return look like the passage moving
// under a focused Mesa (`passageMoveOnly`), which keeps typed drafts.
type MockFocusSlot = {
  cb: () => void | (() => void);
  cleanup?: void | (() => void);
};
const mockFocusSlots: MockFocusSlot[] = [];
let mockFocused = true;

// ONE object, like the real `useRouter()` (R9-159): a fresh object per
// render would rebuild every `useCallback` that lists `router`, and a
// handler missing a dependency could never go stale here.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({
      book: 'John',
      chapter: '3',
      startVerse: '16',
      version: 'RVR1960',
    }),
    useFocusEffect: (cb: () => void | (() => void)) => {
      const slot = ReactActual.useRef(null) as {current: MockFocusSlot | null};
      if (slot.current === null) slot.current = {cb};
      slot.current.cb = cb;
      ReactActual.useEffect(() => {
        const s = slot.current as MockFocusSlot;
        mockFocusSlots.push(s);
        return () => {
          mockFocusSlots.splice(mockFocusSlots.indexOf(s), 1);
        };
      }, []);
      ReactActual.useEffect(() => {
        const s = slot.current as MockFocusSlot;
        if (mockFocused) s.cleanup = s.cb();
        return () => {
          const cleanup = s.cleanup;
          s.cleanup = undefined;
          if (typeof cleanup === 'function') cleanup();
        };
      }, [cb]);
    },
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  // The Markdown format toolbar next to each section's note input renders
  // MaterialCommunityIcons — stub it the same no-op way as Ionicons above.
  MaterialCommunityIcons: () => null,
}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));

jest.mock('@context/ToastContext', () => ({
  useToast: () => ({
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
    show: jest.fn(),
  }),
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));

jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async () => ({uri: 'file://mock-prep.pdf'})),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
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
  }),
}));

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));

jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: jest.fn()}),
}));

jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));

jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(async (_b: number, _c: number, v: number) => ({
      text: `Texto del versículo ${v}`,
    })),
    getChapterVerseCount: jest.fn(async () => 36),
  },
}));

jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const PASSAGE_KEY = 'John/3/16';

function renderScreen() {
  return render(
    <PremiumProvider>
      <PrepTableScreen />
    </PremiumProvider>,
  );
}

/** The reader leaves the Mesa for another screen: every focus cleanup runs. */
async function blurScreen() {
  await act(async () => {
    mockFocused = false;
    for (const s of mockFocusSlots) {
      const cleanup = s.cleanup;
      s.cleanup = undefined;
      if (typeof cleanup === 'function') cleanup();
    }
  });
}

/** And comes back: every focus callback runs again, in order. */
async function focusScreen() {
  await act(async () => {
    mockFocused = true;
    for (const s of mockFocusSlots) s.cleanup = s.cb();
  });
}

describe('Mesa de preparación — notes refresh on refocus (Tanda 4)', () => {
  beforeEach(() => {
    mockFocusSlots.length = 0;
    mockFocused = true;
  });

  it('picks up a note saved by another screen (e.g. an inserted illustration) once refocused, without a full reload', async () => {
    const {findByText, getByLabelText} = renderScreen();

    // Initial load completes; the application note starts blank.
    await findByText('Juan 3:16');
    expect(getByLabelText(p.sections.application.label).props.value).toBe('');

    // Simulate the illustrations screen's own insert flow: a REAL write to
    // the same @prep_notes store, made while this screen stays mounted
    // underneath, blurred (the exact scenario the focus effect exists for).
    await blurScreen();
    await savePrepNote(
      PASSAGE_KEY,
      'application',
      'El reloj y el relojero\nUn argumento clásico de diseño',
    );

    // "The reader navigated back to this screen": every focus callback runs
    // again — the narrow notes-only re-read among them, not the heavy
    // `load()` (which would additionally touch cross-refs/book intro/
    // comparison versions, none of which are exercised here).
    await focusScreen();

    await waitFor(() =>
      expect(getByLabelText(p.sections.application.label).props.value).toBe(
        'El reloj y el relojero\nUn argumento clásico de diseño',
      ),
    );
  });

  // R9-719 — the same return, after the reader typed on the section: on a
  // real focus the disk goes on screen, typed on or not. Only a re-read with
  // no focus since the last one (the passage moved under the focused Mesa)
  // keeps typed drafts; a Mesa that miscounted its focuses kept the typed
  // text here and hid what the bank appended.
  it('R9-719 — back from the bank after typing on the section: what the bank appended goes on screen', async () => {
    const {findByText, getByLabelText} = renderScreen();
    await findByText('Juan 3:16');
    const field = () => getByLabelText(p.sections.application.label);
    fireEvent.changeText(field(), 'Lo tecleado');
    // The debounce writes it before the reader opens the bank.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 900));
    });

    await blurScreen();
    // The bank appends an illustration to what the section holds.
    await savePrepNote(
      PASSAGE_KEY,
      'application',
      'Lo tecleado\nEl reloj y el relojero',
    );
    await focusScreen();

    await waitFor(() =>
      expect(field().props.value).toBe('Lo tecleado\nEl reloj y el relojero'),
    );
  });
});
