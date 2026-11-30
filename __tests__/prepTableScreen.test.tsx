/**
 * Sprint 103 — "Mesa de preparación" screen.
 *
 * Renders the prep table for a real passage and asserts it lays out the full
 * evangelical study scaffold (every outline section), surfaces the gathered
 * helps (a cross-reference parallel), and shows the pastoral guardrail.
 */
import {render, waitFor} from '@testing-library/react-native';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {translations} from '../src/i18n/translations';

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
    // Tanda 4 — the screen now uses this for a narrow notes-only refresh on
    // refocus; a dependency-aware stand-in (mirrors prepSeriesListScreen's
    // own mock) is enough for these tests, which don't exercise refocus.
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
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

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

// T8.4.2 — the screen now always mounts an offering-badge teaser for the new
// "Palabras clave en el idioma original" section, which needs this context.
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: jest.fn()}),
}));

// T8.4.2 — imported unconditionally by the screen (only actually called once
// premium); mocked here so the real expo-file-system-backed module never
// loads in this free-reader test, same precaution as the OriginalLanguages
// premium tests.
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

const p = translations.es.prepTable;

describe('Mesa de preparación — screen', () => {
  // T8.4.1 added a PremiumProvider mount (for the new history entry-point
  // button's leaf badge) around an already async-heavy render (verse text,
  // cross-refs and Christ connections all resolve via awaited DB calls) — a
  // touch more headroom than the 5s default keeps this from flaking under a
  // loaded full-suite run, even though it resolves in well under a second
  // standalone.
  it('assembles the full outline scaffold, helps and guardrail for John 3:16', async () => {
    const {findByText, getByText} = render(
      <PremiumProvider>
        <PrepTableScreen />
      </PremiumProvider>,
    );

    // Header shows the localized passage label.
    expect(await findByText('Juan 3:16')).toBeTruthy();

    // Every outline section is laid out.
    expect(getByText(p.sections.context.label)).toBeTruthy();
    expect(getByText(p.sections.observation.label)).toBeTruthy();
    expect(getByText(p.sections.interpretation.label)).toBeTruthy();
    expect(getByText(p.sections.bigIdea.label)).toBeTruthy();
    expect(getByText(p.sections.christ.label)).toBeTruthy();
    expect(getByText(p.sections.application.label)).toBeTruthy();
    expect(getByText(p.sections.questions.label)).toBeTruthy();

    // A gathered cross-reference parallel surfaces (John 3:16 → Romans 5:8).
    await waitFor(() => expect(getByText('Romanos 5:8')).toBeTruthy());

    // The pastoral guardrail is present.
    expect(getByText(p.guardrail)).toBeTruthy();

    // The export (copy outline) action is offered.
    expect(getByText(p.exportLabel)).toBeTruthy();

    // The in-screen verse-range picker is present.
    expect(getByText(p.rangeStartLabel)).toBeTruthy();
    expect(getByText(p.rangeEndLabel)).toBeTruthy();
  }, 15000);
});
