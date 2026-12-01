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
import {
  __resetPrepAccountForTests,
  prepKeyFor,
  setPrepAccount,
} from '../src/features/study/prepAccount';
import {parsePrepNotesMap} from '../src/features/study/prepNotes';
import {emitBackupRestored} from '../src/lib/backup/restoreSignal';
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

/**
 * R9-702 (revisor I, hallazgo 4; revisor H, H2) — what the Mesa knows the
 * disk holds was a ref too, moved with the read: in the window, the render
 * before compared ITS drafts with what the disk held for the passage just
 * read, found them all «changed», and wrote them back over what another
 * screen had written for its own passage since.
 */
describe('R9-702 — in the window, the render before compares with what the disk holds for ITS drafts', () => {
  const NEWER = 'Sermón de 3:16, y una ilustración insertada por otro camino';

  it('a blur does not write the old text over the newer one', async () => {
    const {inTheWindow, realGetPrepNotes} = await mountAndHoldTheRange();
    // Another way in (the bank, inserting) writes 3:16; the Mesa has not
    // re-read it.
    await savePrepNote(KEY_SINGLE, 'bigIdea', NEWER);
    await inTheWindow(() => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_RANGE));
    // Pre-fix: «Sermón de 3:16» (the drafts of the render before, all
    // written: what the disk held was the range's).
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(NEWER);
    expect((await realGetPrepNotes(KEY_RANGE)).sections.bigIdea).toBe(OF_RANGE);
  }, 60000);

  it('«Banco de ilustraciones»: its flush does not either', async () => {
    const {inTheWindow, realGetPrepNotes} = await mountAndHoldTheRange();
    await savePrepNote(KEY_SINGLE, 'bigIdea', NEWER);
    await inTheWindow(() => {
      fireEvent.press(screen.getByLabelText(BANK_LABEL));
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    // Pre-fix: «Sermón de 3:16».
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(NEWER);
    expect((await realGetPrepNotes(KEY_RANGE)).sections.bigIdea).toBe(OF_RANGE);
  }, 60000);

  it('a restore of the same passage: a blur of the render before does not write the text from before over the restored one', async () => {
    const RESTORED = 'Sermón de 3:16, el restaurado';
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      OF_SINGLE,
      undefined,
      'expository',
    );
    const realGetPrepNotes = prepNotesStore.getPrepNotes;
    render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_SINGLE));
    // From here on, the next notes read (the restore's re-read) is held.
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let landed = false;
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementationOnce(async (key, options) => {
        const result = await realGetPrepNotes(key, options);
        await held;
        landed = true;
        return result;
      });
    // The restore wrote the disk, and tells.
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      RESTORED,
      undefined,
      'expository',
    );
    await act(async () => {
      emitBackupRestored();
    });
    expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
    await act(async () => {
      release();
      for (let i = 0; i < 200 && !landed; i++) await Promise.resolve();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      // Control: the window. The re-read answered; React has not rendered.
      expect(landed).toBe(true);
      expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(RESTORED));
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Pre-fix: «Sermón de 3:16» over the restored text.
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      RESTORED,
    );
  }, 60000);

  /**
   * R9-720 (revisor H, caso F2) — the same window, a keystroke: typed on the
   * text from before the restore, it is a whole section of that text. It was
   * merged into the restored drafts (same key) and saved over the restored
   * one. Decided (S197): what the read brought wins; that keystroke is
   * dropped, and the next one, typed on the restored text, is saved.
   */
  it('a restore of the same passage: a keystroke of the render before neither paints nor saves the text from before over the restored one', async () => {
    const RESTORED = 'Sermón de 3:16, el restaurado';
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      OF_SINGLE,
      undefined,
      'expository',
    );
    const realGetPrepNotes = prepNotesStore.getPrepNotes;
    render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_SINGLE));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let landed = false;
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementationOnce(async (key, options) => {
        const result = await realGetPrepNotes(key, options);
        await held;
        landed = true;
        return result;
      });
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      RESTORED,
      undefined,
      'expository',
    );
    await act(async () => {
      emitBackupRestored();
    });
    expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
    await act(async () => {
      release();
      for (let i = 0; i < 200 && !landed; i++) await Promise.resolve();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      // Control: the window. The re-read answered; React has not rendered.
      expect(landed).toBe(true);
      expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${OF_SINGLE} x`);
    });
    // Pre-fix: «Sermón de 3:16 x» (merged into the restored drafts).
    expect(bigIdeaOnScreen()).toBe(RESTORED);
    // The bank sends the save that keystroke left pending (the debounce is
    // stretched here), and the drafts, and the Mesa stays mounted.
    await act(async () => {
      fireEvent.press(screen.getByLabelText(BANK_LABEL));
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Pre-fix: «Sermón de 3:16 x» over the restored text.
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      RESTORED,
    );

    // The next keystroke, typed on the restored text, is saved.
    const typed = `${RESTORED}, y una tecla`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    expect(bigIdeaOnScreen()).toBe(typed);
    await act(async () => {
      screen.unmount();
    });
    await waitFor(async () =>
      expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(typed),
    );
  }, 60000);
});

/**
 * R9-720 — the edges of that decision. A keystroke of the render before is
 * dropped only if the read changed ITS section: «nothing is lost» otherwise
 * (the setter's `prev.sections[section] === drafts[section]` and the save's
 * `now.sections[section] !== value`). And a keystroke typed while the
 * restore's read is in flight: the read replaces it, and it is not saved
 * either (decided: what was restored wins).
 */
describe('R9-720 — a read of the same passage: what is kept, what is dropped', () => {
  const RESTORED_CONTEXT = 'Contexto restaurado';

  /**
   * The Mesa on 3:16 with its sermon on screen; the restore writes the disk
   * (`bigIdea`, and `context` if given), tells, and its re-read is held.
   */
  async function mountAndHoldTheRestore(
    restoredBigIdea: string,
    restoredContext?: string,
  ) {
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      OF_SINGLE,
      undefined,
      'expository',
    );
    const realGetPrepNotes = prepNotesStore.getPrepNotes;
    render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_SINGLE));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const read = {landed: false};
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementationOnce(async (key, options) => {
        const result = await realGetPrepNotes(key, options);
        await held;
        read.landed = true;
        return result;
      });
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      restoredBigIdea,
      undefined,
      'expository',
    );
    if (restoredContext !== undefined)
      await savePrepNote(
        KEY_SINGLE,
        'context',
        restoredContext,
        undefined,
        'expository',
      );
    await act(async () => {
      emitBackupRestored();
    });
    expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
    return {release, read, realGetPrepNotes};
  }

  /** The restore left `bigIdea` as it was, and changed `context`. */
  async function keystrokeInTheWindowOfAnUnchangedSection() {
    const held = await mountAndHoldTheRestore(OF_SINGLE, RESTORED_CONTEXT);
    await act(async () => {
      held.release();
      for (let i = 0; i < 200 && !held.read.landed; i++)
        await Promise.resolve();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      // Control: the window. The re-read answered; React has not rendered.
      expect(held.read.landed).toBe(true);
      expect(bigIdeaOnScreen()).toBe(OF_SINGLE);
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${OF_SINGLE} x`);
    });
    return held.realGetPrepNotes;
  }

  it('the read left that section as it was: the keystroke of the render before stays on screen and is saved', async () => {
    const realGetPrepNotes = await keystrokeInTheWindowOfAnUnchangedSection();
    // Without the setter's «nothing is lost» clause: «Sermón de 3:16».
    expect(bigIdeaOnScreen()).toBe(`${OF_SINGLE} x`);
    expect(screen.getByLabelText(p.sections.context.label).props.value).toBe(
      RESTORED_CONTEXT,
    );
    await act(async () => {
      fireEvent.press(screen.getByLabelText(BANK_LABEL));
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    const disk = (await realGetPrepNotes(KEY_SINGLE)).sections;
    expect(disk.bigIdea).toBe(`${OF_SINGLE} x`);
    expect(disk.context).toBe(RESTORED_CONTEXT);
  }, 60000);

  it('the same, and the screen closes (no blur, no bank): the pending save of that keystroke reaches the disk', async () => {
    const realGetPrepNotes = await keystrokeInTheWindowOfAnUnchangedSection();
    expect(bigIdeaOnScreen()).toBe(`${OF_SINGLE} x`);
    // Only the unmount flush sends it (the bank also writes the drafts, and
    // would hide a save that was dropped).
    await act(async () => {
      screen.unmount();
    });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Without the save's «nothing is lost» clause: «Sermón de 3:16».
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      `${OF_SINGLE} x`,
    );
  }, 60000);

  it('a keystroke while the restore’s read is in flight: the read replaces it, and screen and disk keep the restored text', async () => {
    const RESTORED = 'Sermón de 3:16, el restaurado';
    const {release, read, realGetPrepNotes} =
      await mountAndHoldTheRestore(RESTORED);
    // Typed on the render that showed the text from before, which is still
    // the last read: it is painted, and its save is pending.
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), `${OF_SINGLE} y`);
    });
    expect(bigIdeaOnScreen()).toBe(`${OF_SINGLE} y`);
    await act(async () => {
      release();
      for (let i = 0; i < 200 && !read.landed; i++) await Promise.resolve();
    });
    expect(read.landed).toBe(true);
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(RESTORED));
    await act(async () => {
      fireEvent.press(screen.getByLabelText(BANK_LABEL));
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Without the save's guard: «Sermón de 3:16 y» over the restored text.
    expect((await realGetPrepNotes(KEY_SINGLE)).sections.bigIdea).toBe(
      RESTORED,
    );
  }, 60000);
});

/**
 * R9-702 — the same window, for the account. The account moves, its reload
 * lands (the drafts of the new account set), and before React renders them
 * an event reaches the handlers of the render before: Ana's drafts, on
 * screen, with Beto signed in.
 */
describe('R9-702 — an event between the account reload landing and its render', () => {
  const OF_BETO_SINGLE = 'Sermón de 3:16 de Beto';

  async function storedAt(account: string | null) {
    const raw = await AsyncStorage.getItem(prepKeyFor('@prep_notes', account));
    return parsePrepNotesMap(raw)[KEY_SINGLE]?.sections.bigIdea;
  }

  /** Beto and Ana each have 3:16; Ana is signed in, her Mesa on screen. */
  async function mountAna() {
    await setPrepAccount('beto');
    await savePrepNote(KEY_SINGLE, 'bigIdea', OF_BETO_SINGLE);
    await setPrepAccount('ana');
    await savePrepNote(
      KEY_SINGLE,
      'bigIdea',
      OF_SINGLE,
      undefined,
      'expository',
    );
    render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(OF_SINGLE));
  }

  /**
   * Inside ONE `act`: Beto signs in, the reload it asks lands, and `during`
   * runs before React renders it. The control does not look at the fix: the
   * reload's self-review read answered after the change, and the load got
   * past the line where it applies the notes (its `versionAbbrev` call),
   * while the field still shows Ana's.
   */
  async function inTheAccountWindow(
    expectedOnScreen: string,
    during: () => void,
  ) {
    let changed = false;
    let answered = false;
    let applied = false;
    const realGetSelfReview = prepSelfReviewStore.getPrepSelfReview;
    jest
      .spyOn(prepSelfReviewStore, 'getPrepSelfReview')
      .mockImplementation(async key => {
        const result = await realGetSelfReview(key);
        if (changed) answered = true;
        return result;
      });
    const realVersionAbbrev = christConnections.versionAbbrev;
    jest.spyOn(christConnections, 'versionAbbrev').mockImplementation(id => {
      if (answered) applied = true;
      return realVersionAbbrev(id);
    });
    await act(async () => {
      changed = true;
      void setPrepAccount('beto');
      for (let i = 0; i < 30 && !applied; i++)
        await new Promise(r => setTimeout(r, 0));
      // Control: the window.
      expect(applied).toBe(true);
      expect(bigIdeaOnScreen()).toBe(expectedOnScreen);
      during();
    });
    await act(async () => {
      await letJsAnimationsFinish();
    });
  }

  it('a keystroke of the render before: Ana’s text is neither painted on Beto’s Mesa nor saved in it', async () => {
    await mountAna();
    await inTheAccountWindow(OF_SINGLE, () => {
      fireEvent.changeText(
        screen.getByLabelText(BIG_IDEA),
        `${OF_SINGLE}, tecla de Ana`,
      );
    });
    // Pre-fix: «Sermón de 3:16, tecla de Ana» (merged into Beto's drafts).
    const shown = bigIdeaOnScreen();
    // The pending save, if any, goes out as the screen closes.
    await act(async () => {
      screen.unmount();
    });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Pre-fix: Ana's text and the keystroke, in Beto's Mesa.
    expect(await storedAt('beto')).toBe(OF_BETO_SINGLE);
    expect(await storedAt('ana')).toBe(OF_SINGLE);
    expect(shown).toBe(OF_BETO_SINGLE);
  }, 60000);

  it('a blur of the render before: Beto’s sermon is not replaced by Ana’s', async () => {
    await mountAna();
    const typed = `${OF_SINGLE}, tecleado por Ana antes`;
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(BIG_IDEA), typed);
    });
    await inTheAccountWindow(typed, () => {
      fireEvent(screen.getByLabelText(BIG_IDEA), 'blur');
    });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Pre-fix: Ana's text in Beto's Mesa.
    expect(await storedAt('beto')).toBe(OF_BETO_SINGLE);
    // What Ana typed is in her Mesa (the pending save, pushed as she left).
    expect(await storedAt('ana')).toBe(typed);
    expect(bigIdeaOnScreen()).toBe(OF_BETO_SINGLE);
  }, 60000);

  it('a check of the self-review, of the render before: not written in Beto’s', async () => {
    const sr = translations.es.prepSelfReview;
    await mountAna();
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          `${sr.showToggle} · ${sr.progressLabel
            .replace('{{checked}}', '0')
            .replace('{{total}}', '14')}`,
        ),
      );
    });
    const question = sr.questions.tensionBeforeResolution.label;
    await screen.findByLabelText(question);
    await inTheAccountWindow(OF_SINGLE, () => {
      fireEvent.press(screen.getByLabelText(question));
    });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    // Pre-fix: checked in Beto's self-review.
    expect(
      (await prepSelfReviewStore.getPrepSelfReview(KEY_SINGLE)).checkedIds,
    ).toEqual({});
  }, 60000);
});
