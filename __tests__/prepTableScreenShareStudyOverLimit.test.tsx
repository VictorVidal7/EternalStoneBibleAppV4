/**
 * R9-640 — «Compartir estudio» on the Mesa shared `makeStudyBundle(…, drafts)`
 * as it came: the bundle cuts each note to 4 000 characters and the whole to
 * 20 000, and the Mesa has no `maxLength` and no notice. A 6 000-character
 * note travelled as 4 000, cut mid-word: the other phone read something other
 * than what was written. Now, the guard of R9-511 (the devotional): if the
 * bundle would leave text out, the share does not go out and a toast says how
 * much is over. The Mesa keeps every note.
 *
 * Lo REAL: the Mesa, the prep notes store (the notes come from disk), the
 * PremiumProvider, `makeStudyBundle`, `studyNotesDropped`, the link encoder
 * and the decoder (the control reads back what travelled). Lo sustituido: the
 * bible database, the router params, the toast and `Share.share` (spied).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {Share} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import {
  decodeTogetherParam,
  extractSharedLinkPayload,
} from '../src/lib/together/bundle';
import {translations} from '../src/i18n/translations';

const mockRouteParams = {book: 'John', chapter: '3', startVerse: '16'};
// ONE router object, like the real useRouter() (R9-159): a fresh one per
// render would hide a useCallback that is missing a dependency.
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
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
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
      text: `Texto del versiculo ${v}`,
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

const tg = translations.es.together;
const KEY = 'John/3/16';
const BIG_IDEA = translations.es.prepTable.sections.bigIdea.label;

let shareSpy: jest.SpyInstance;

beforeEach(async () => {
  Object.values(mockToast).forEach(fn => fn.mockClear());
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  shareSpy = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({action: Share.sharedAction});
});

afterEach(() => {
  shareSpy.mockRestore();
});

/** The Mesa with `note` saved in «La gran idea», then «Compartir estudio». */
async function shareWith(note: string) {
  await savePrepNote(KEY, 'bigIdea', note, undefined, 'expository');
  const screen = render(
    <PremiumProvider>
      <PrepTableScreen />
    </PremiumProvider>,
  );
  await screen.findByText('Juan 3:16');
  // Control: the note from disk is on screen, whole.
  expect(screen.getByLabelText(BIG_IDEA).props.value).toBe(note);
  await act(async () => {
    fireEvent.press(screen.getByLabelText(tg.shareStudy));
  });
  return screen;
}

describe('R9-640 — the Mesa does not share a study the link would cut', () => {
  it('a 6 000-character note: nothing is shared, the toast says 2 000 over, the note stays', async () => {
    const note = 'Dios amó. '.repeat(599) + 'Amén, amén'; // 6 000
    expect(note.length).toBe(6000);
    const screen = await shareWith(note);

    // Pre-fix: shared, with the note cut to 4 000 mid-word.
    expect(shareSpy).not.toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledTimes(1);
    const shown = mockToast.show.mock.calls[0][0];
    expect(shown.message).toBe(
      tg.shareStudyNotesOverLimit.replace('{{n}}', '2000'),
    );
    expect(shown.variant).toBe('error');
    // Four lines: the default two would cut "tus notas siguen aquí".
    expect(shown.numberOfLines).toBe(4);
    // The Mesa keeps it all, on screen and on disk.
    expect(screen.getByLabelText(BIG_IDEA).props.value).toBe(note);
    expect((await getPrepNotes(KEY)).sections.bigIdea).toBe(note);
    screen.unmount();
  }, 30000);

  it('control: a 4 000-character note travels whole, with no toast', async () => {
    const note = 'x'.repeat(4000);
    const screen = await shareWith(note);

    expect(mockToast.show).not.toHaveBeenCalled();
    expect(shareSpy).toHaveBeenCalledTimes(1);
    const message: string = shareSpy.mock.calls[0][0].message;
    const link = message.match(/https:\/\/\S+/)?.[0] ?? '';
    const decoded = decodeTogetherParam(extractSharedLinkPayload(link));
    expect(decoded.ok).toBe(true);
    if (decoded.ok && decoded.bundle.t === 'study') {
      expect(decoded.bundle.n.bigIdea).toBe(note);
    } else {
      throw new Error('not a study bundle');
    }
    screen.unmount();
  }, 30000);
});

describe('R9-716 — only the sections of the template on screen travel', () => {
  const p = translations.es.prepTable;
  const TENSION = p.sections.tension.label;
  const INTERPRETATION = p.sections.interpretation.label;

  it('a hidden section of another template: not shared, not measured for the cap, kept on disk', async () => {
    // The entry is narrative, and holds `interpretation` (expository only)
    // too: what a restore of sections with no template, read under the
    // template picked, leaves behind.
    const hidden = 'Oculto. '.repeat(562) + 'Fin'; // 4 499
    expect(hidden.length).toBeGreaterThan(4000);
    await savePrepNote(KEY, 'tension', 'La tensión', undefined, 'narrative');
    await savePrepNote(KEY, 'interpretation', hidden);
    expect(await getPrepNotes(KEY)).toMatchObject({
      template: 'narrative',
      sections: {tension: 'La tensión', interpretation: hidden},
    });
    const screen = render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );
    await screen.findByText('Juan 3:16');
    // Control: the narrative template is on screen; `interpretation` is not.
    expect(screen.getByLabelText(TENSION).props.value).toBe('La tensión');
    expect(screen.queryByLabelText(INTERPRETATION)).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(tg.shareStudy));
    });
    // Pre-fix: the toast «sobran 499 caracteres», for text not on screen.
    expect(mockToast.show).not.toHaveBeenCalled();
    expect(shareSpy).toHaveBeenCalledTimes(1);
    const message: string = shareSpy.mock.calls[0][0].message;
    const link = message.match(/https:\/\/\S+/)?.[0] ?? '';
    const decoded = decodeTogetherParam(extractSharedLinkPayload(link));
    expect(decoded.ok).toBe(true);
    if (decoded.ok && decoded.bundle.t === 'study') {
      expect(decoded.bundle.n).toEqual({tension: 'La tensión'});
    } else {
      throw new Error('not a study bundle');
    }
    // The hidden section stays on disk, untouched.
    expect((await getPrepNotes(KEY)).sections.interpretation).toBe(hidden);
    screen.unmount();
  }, 30000);
});
