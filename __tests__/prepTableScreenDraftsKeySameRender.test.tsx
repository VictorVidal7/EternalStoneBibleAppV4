/**
 * R9-168 — the Mesa's drafts and the key of the passage they belong to moved
 * at different moments.
 *
 * The key was a ref, set in the microtask where a notes read lands; the
 * drafts are state, and `setDrafts` there only schedules a render. An event
 * handled in between reaches the handlers of the render before: the drafts
 * of the passage the reader was looking at (or the text typed on them), with
 * the key already the next passage's. They filed one sermon over another
 * (the consequence of R9-47, in a window of one task of the JS thread).
 *
 * The window is built, not waited for: the next range's notes read is held;
 * inside ONE `act`, it is released, its load is seen to land, and the event
 * is fired before React renders again (an `act` renders when it ends). Each
 * case checks that it was in the window, without looking at the fix: the
 * load got past the point where it applies the notes (its `versionAbbrev`
 * call, the line after the drafts and their key are set), and the field
 * still showed the passage from before. S25's test was «by construction» (it
 * called a handler kept from an old render); this one goes through the
 * screen's own elements and falls without the fix.
 *
 * The harness mirrors `prepTableScreenPassageKeying.test.tsx` (R9-47,
 * R9-143): the real Mesa and notes store over the stateful AsyncStorage mock.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import * as christConnections from '../src/features/study/christConnections';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import * as prepNotesStore from '../src/features/study/prepNotesStore';
import {savePrepNote} from '../src/features/study/prepNotesStore';
import * as prepSelfReviewStore from '../src/features/study/prepSelfReviewStore';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {translations} from '../src/i18n/translations';

// Animated's switch between the native and the JS driver: the stepper's
// buttons animate their opacity (see `prepTableScreenPassageKeying.test.tsx`).
const NativeAnimatedHelper: {
  shouldUseNativeDriver: (config: unknown) => boolean;
} = jest.requireActual(
  'react-native/src/private/animated/NativeAnimatedHelper',
).default;
const letJsAnimationsFinish = () =>
  new Promise(resolve => setTimeout(resolve, 400));

const mockRouterPush = jest.fn();
// ONE object, like the real `useRouter()`.
const mockRouter = {push: mockRouterPush, back: jest.fn()};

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
    useFocusEffect: (cb: () => void) => {
      ReactActual.useEffect(cb, [cb]);
    },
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
// The typing autosave, stretched: here the only thing that sends a pending
// save is the unmount flush, when the case asks for it. Only the wait changes.
jest.mock('use-debounce', () => {
  const actual = jest.requireActual('use-debounce');
  return {
    ...actual,
    useDebouncedCallback: (fn: unknown, _wait: number, options?: unknown) =>
      actual.useDebouncedCallback(fn, 60_000, options),
  };
});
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
    originalsInstalled: jest.fn(async () => false),
  },
}));
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const KEY_SINGLE = 'John/3/16';
const KEY_RANGE = 'John/3/16-17';
const BIG_IDEA = p.sections.bigIdea.label;
const BANK_LABEL = `${translations.es.prepIllustrations.entryLabel} — ${translations.es.offering.badgeA11y}`;

const OF_SINGLE = 'Sermón de 3:16';
const OF_RANGE = 'Sermón de 3:16-17';

function bigIdeaOnScreen() {
  return screen.getByLabelText(BIG_IDEA).props.value;
}

/**
 * The Mesa on 3:16 with its sermon on screen, the stepper moved to 3:16-17,
 * and that range's notes read held. Returns `inTheWindow`: it lets the read
 * land and runs `during` before React renders the range's drafts.
 */
async function mountAndHoldTheRange() {
  await savePrepNote(KEY_SINGLE, 'bigIdea', OF_SINGLE, undefined, 'expository');
  await savePrepNote(KEY_RANGE, 'bigIdea', OF_RANGE, undefined, 'expository');

  const realGetPrepNotes = prepNotesStore.getPrepNotes;
  let releaseRange!: () => void;
  const rangeHeld = new Promise<void>(resolve => {
    releaseRange = resolve;
  });
  const getSpy = jest
    .spyOn(prepNotesStore, 'getPrepNotes')
    .mockImplementation(async (key, options) => {
      if (key === KEY_RANGE) await rangeHeld;
      return realGetPrepNotes(key, options);
    });
  // `load()` reads the self-review right after the notes, and applies both
  // in the same step: its answer for the range says the load is landing.
  const realGetSelfReview = prepSelfReviewStore.getPrepSelfReview;
  let rangeAnswered!: () => void;
  const rangeLanding = new Promise<void>(resolve => {
    rangeAnswered = resolve;
  });
  let rangeHasAnswered = false;
  jest
    .spyOn(prepSelfReviewStore, 'getPrepSelfReview')
    .mockImplementation(async key => {
      const result = await realGetSelfReview(key);
      if (key === KEY_RANGE) {
        rangeHasAnswered = true;
        rangeAnswered();
      }
      return result;
    });
  // After that answer, `load()` sets the drafts and their key, and then
  // calls `versionAbbrev` for the version label (nothing in the render calls
  // it). A call after the range's answer says those lines already ran.
  const realVersionAbbrev = christConnections.versionAbbrev;
  let rangeApplied = false;
  jest.spyOn(christConnections, 'versionAbbrev').mockImplementation(id => {
    if (rangeHasAnswered) rangeApplied = true;
    return realVersionAbbrev(id);
  });

  render(
    <PremiumProvider>
      <PrepTableScreen />
    </PremiumProvider>,
  );
  await screen.findByText('Juan 3:16');
  await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_SINGLE));

  jest
    .spyOn(NativeAnimatedHelper, 'shouldUseNativeDriver')
    .mockReturnValue(false);
  await act(async () => {
    fireEvent.press(screen.getByLabelText(`${p.increase} ${p.rangeEndLabel}`));
    await letJsAnimationsFinish();
  });
  // Control: the table moved, and the range's read is held.
  await waitFor(() =>
    expect(getSpy.mock.calls.map(c => c[0])).toContain(KEY_RANGE),
  );
  expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
  expect(bigIdeaOnScreen()).toBe(OF_SINGLE);

  async function inTheWindow(during: () => void) {
    await act(async () => {
      releaseRange();
      await rangeLanding;
      for (let i = 0; i < 20 && !rangeApplied; i++)
        await new Promise(r => setTimeout(r, 0));
      // Control: the window. The range's load applied its notes, and React
      // has not rendered them: the field is still the one of 3:16.
      expect(rangeApplied).toBe(true);
      expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
      during();
    });
    await act(async () => {
      await letJsAnimationsFinish();
    });
  }

  return {inTheWindow, realGetPrepNotes};
}

beforeEach(async () => {
  mockRouterPush.mockClear();
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('R9-168 — an event between a notes read landing and its render', () => {
  it('a blur files nothing under the passage that just arrived', async () => {
    const {inTheWindow, realGetPrepNotes} = await mountAndHoldTheRange();
    await inTheWindow(() => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    // Control: after the window, the screen is the range's.
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_RANGE));

    // Pre-fix: «Sermón de 3:16» (the drafts of the render before, under
    // the key the read had already moved).
    expect((await realGetPrepNotes(KEY_RANGE)).sections.bigIdea).toBe(OF_RANGE);
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      OF_SINGLE,
    );
  }, 60000);

  it('«Banco de ilustraciones»: its flush files nothing under the passage that just arrived', async () => {
    const {inTheWindow, realGetPrepNotes} = await mountAndHoldTheRange();
    await inTheWindow(() => {
      fireEvent.press(screen.getByLabelText(BANK_LABEL));
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_RANGE));

    // Pre-fix: «Sermón de 3:16».
    expect((await realGetPrepNotes(KEY_RANGE)).sections.bigIdea).toBe(OF_RANGE);
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      OF_SINGLE,
    );
  }, 60000);

  it('a keystroke stays with the passage it was typed on: not on the screen of the next one, not under its key', async () => {
    const typed = `${OF_SINGLE}, y una tecla`;
    const {inTheWindow, realGetPrepNotes} = await mountAndHoldTheRange();
    await inTheWindow(() => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    // What the range's field shows once React rendered (checked last: the
    // disk is the loss).
    const shownOnTheRange = bigIdeaOnScreen();

    // The pending save goes out as the screen closes.
    await act(async () => {
      screen.unmount();
    });
    // Control: the save went out (under one key or the other).
    await waitFor(async () =>
      expect([
        (await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea,
        (await realGetPrepNotes(KEY_RANGE)).sections.bigIdea,
      ]).toContain(typed),
    );
    // Pre-fix: 3:16's text and the keystroke, under 3:16-17 (and 3:16 kept
    // the text from before the keystroke).
    expect((await realGetPrepNotes(KEY_RANGE)).sections.bigIdea).toBe(OF_RANGE);
    // R9-648 — not dropped: saved under the passage it was typed on.
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(typed);
    // Pre-fix: the range's field showed 3:16's text and the keystroke (the
    // change was merged into the drafts that had just arrived).
    expect(shownOnTheRange).toBe(OF_RANGE);
  }, 60000);
});
