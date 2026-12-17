/**
 * D28 (sesión 237) — CUÁNDO y CÓMO avisa el lector un logro.
 *
 * El lector cuenta el capítulo con un temporizador de 5 s que arma al cargar
 * los versículos (app/(tabs)/verse/[book]/[chapter].tsx, «Track reading
 * progress after 5 seconds»). Lo que devuelve trackVersesRead va a
 * notifyAchievements, y de ahí al aviso global (AchievementNotifications).
 *
 * Antes (primera versión de esta suite, commit 629ba169): el aviso era un
 * cuadro (`Modal`), y el temporizador avisaba aunque el lector ya no
 * estuviera enfocado. Ahora (decisión de Victor, C + E): un toast, y el
 * lector guarda los logros mientras está TAPADO (sin foco, o con uno de sus
 * Modal abiertos) y los avisa al destaparse. D28-6 y D28-7 se invirtieron;
 * D28-8 (H7, los logros de capítulos sin aviso) sigue igual, no se eligió
 * cambiarlo; D28-11 y D28-12 son nuevas.
 *
 * Mismo arnés que readerTrackingTimerRearm.test.tsx (el lector REAL, el
 * ToastProvider y el ReadingPlanProgressProvider REALES), con estos cambios:
 * los servicios de logros devuelven logros desbloqueados; la cola de
 * ServicesContext es un estado mínimo (agregar / vaciar, como el proveedor
 * real) para que el AchievementNotifications REAL pinte el aviso; y
 * useFocusEffect guarda cada callback con su limpieza para poder desenfocar
 * el lector (otra ruta encima: Lectio, comparar versiones) y volver a
 * enfocarlo.
 */
import React from 'react';
import {render, act, fireEvent, screen} from '@testing-library/react-native';
import {Modal} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockTrack = jest.fn(async (..._a: unknown[]): Promise<unknown[]> => []);
const mockChapterDone = jest.fn(
  async (..._a: unknown[]): Promise<unknown[]> => [],
);
const mockNotify = jest.fn();
// Every useFocusEffect of the reader (it has several), each with its live
// cleanup, so a test can blur the screen (another route pushed on top, the
// reader left mounted under it) and focus it again.
type FocusEntry = {cb: () => unknown; cleanup: unknown};
const mockFocus: {entries: Set<FocusEntry>} = {entries: new Set()};
const blurReader = () =>
  mockFocus.entries.forEach(e => {
    if (typeof e.cleanup === 'function') e.cleanup();
    e.cleanup = null;
  });
const focusReader = () =>
  mockFocus.entries.forEach(e => {
    e.cleanup = e.cb();
  });
// The reading preferences sheet, stubbed: its props, to see it open and to
// close it.
const mockPrefs: {props: any} = {props: null};
// The note sheet, stubbed the same way (D28-14).
const mockNoteSheet: {props: any} = {props: null};
const mockNoop = jest.fn();
const mockVersion = {id: 'RVR1960', language: 'es', name: 'RVR1960'};
const mockStable: any = {
  router: {push: jest.fn(), replace: jest.fn(), back: jest.fn()},
  hint: {visible: false, dismiss: jest.fn()},
  favorites: {favorites: [], addFavorite: jest.fn(), removeFavorite: jest.fn()},
  progress: {progress: {}, updateChapterProgress: jest.fn()},
  services: {
    achievementService: {
      trackVersesRead: (...a: unknown[]) => mockTrack(...a),
      trackChapterCompleted: (...a: unknown[]) => mockChapterDone(...a),
      syncBookCompletion: jest.fn(async () => []),
    },
    highlightService: null,
    notifyAchievements: (...a: unknown[]) => mockNotify(...a),
  },
  bv: {
    selectedVersion: mockVersion,
    setVersion: jest.fn(),
    availableVersions: [],
  },
  audio: null as any,
};
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    [1, 2, 3].map(v => ({
      id: v,
      bookNumber: bookId,
      book: 'Juan',
      chapter,
      verse: v,
      text: 'rvr ' + v,
      version,
    })),
);

jest.mock('expo-router', () => {
  const R = require('react');
  return {
    useLocalSearchParams: () => ({book: 'Juan', chapter: '6'}),
    useRouter: () => mockStable.router,
    // Getter: AchievementNotifications reads it only on «Ver».
    get router() {
      return mockStable.router;
    },
    useFocusEffect: (cb: any) =>
      R.useEffect(() => {
        const entry = {cb, cleanup: cb()};
        mockFocus.entries.add(entry);
        return () => {
          mockFocus.entries.delete(entry);
          if (typeof entry.cleanup === 'function') entry.cleanup();
        };
      }, [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  SafeAreaView: ({children}: any) => children,
  SafeAreaProvider: ({children}: any) => children,
}));
jest.mock('react-native-gesture-handler', () => {
  const chain: any = new Proxy({}, {get: () => () => chain});
  return {
    Gesture: {Pan: () => chain, Tap: () => chain},
    GestureDetector: ({children}: any) => children,
  };
});
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('@hooks/useTheme');
  const theme = {colors: actual.lightColors, isDark: false};
  return {...actual, useTheme: () => theme};
});
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockStable.bv,
}));
jest.mock('@hooks/useLanguage', () => {
  const R = require('react');
  const {translations} = jest.requireActual('@/i18n/translations');
  const make = (language: 'es' | 'en') => ({
    t: translations[language],
    language,
  });
  const Ctx = R.createContext(make('es'));
  const mockLangControl: {set: null | ((l: 'es' | 'en') => void)} = {set: null};
  function MockLanguageProvider({children}: {children: React.ReactNode}) {
    const [lang, setLang] = R.useState(make('es'));
    mockLangControl.set = (l: 'es' | 'en') => setLang(make(l));
    return R.createElement(Ctx.Provider, {value: lang}, children);
  }
  return {
    useLanguage: () => R.useContext(Ctx),
    MockLanguageProvider,
    mockLangControl,
  };
});
jest.mock('@hooks/useContextualHint', () => ({
  useContextualHint: () => mockStable.hint,
}));
jest.mock('@hooks/useBackHandlerStep', () => ({useBackHandlerStep: () => {}}));
// The queue of the real ServicesProvider in its smallest form: notify
// appends (counted in mockNotify), clear empties. The real
// AchievementNotifications reads it and draws the notice.
jest.mock('@context/ServicesContext', () => {
  const R = require('react');
  const Ctx = R.createContext(null);
  function MockServicesProvider({children}: {children: React.ReactNode}) {
    const [list, setList] = R.useState([]);
    const notify = R.useCallback((a: unknown[]) => {
      mockNotify(a);
      if (a.length > 0) setList((p: unknown[]) => [...p, ...a]);
    }, []);
    const clear = R.useCallback(() => setList([]), []);
    const value = R.useMemo(
      () => ({
        ...mockStable.services,
        newAchievements: list,
        notifyAchievements: notify,
        clearNewAchievements: clear,
      }),
      [list, notify, clear],
    );
    return R.createElement(Ctx.Provider, {value}, children);
  }
  return {useServices: () => R.useContext(Ctx), MockServicesProvider};
});
jest.mock('expo-blur', () => {
  const {View: RNView} = require('react-native');
  return {BlurView: RNView};
});
jest.mock('@context/FavoritesContext', () => ({
  useFavorites: () => mockStable.favorites,
}));
jest.mock('@context/ReadingProgressContext', () => ({
  useReadingProgress: () => mockStable.progress,
}));
// The REAL plan provider, with markChapterRead counted. The wrapper is cached
// per original function so its identity is exactly as stable as the real one.
const mockMark = jest.fn();
jest.mock('@context/ReadingPlanProgressContext', () => {
  const actual = jest.requireActual('@context/ReadingPlanProgressContext');
  const wrapped = new WeakMap();
  const values = new WeakMap();
  const wrap = (fn: any) => {
    if (!wrapped.has(fn)) {
      wrapped.set(fn, (...a: unknown[]) => {
        mockMark(...a);
        return fn(...a);
      });
    }
    return wrapped.get(fn);
  };
  return {
    ...actual,
    useReadingPlanProgress: () => {
      const v = actual.useReadingPlanProgress();
      if (!values.has(v)) {
        values.set(v, {...v, markChapterRead: wrap(v.markChapterRead)});
      }
      return values.get(v);
    },
  };
});
jest.mock('@context/PremiumContext', () => {
  const p = {isPremium: false};
  return {usePremium: () => p};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('@/features/audio');
  return {
    ...actual,
    getLastPosition: async () => null,
    KaraokeText: () => null,
    useAudioPlayer: () => {
      if (!mockStable.audio) {
        const base: any = {
          loadChapter: jest.fn(),
          state: {
            isPlaying: false,
            isPaused: false,
            currentVerseIndex: 0,
            contentVersionId: null,
          },
          isVisible: false,
          verses: [],
          readerFollowsAudio: false,
        };
        mockStable.audio = new Proxy(base, {
          get: (tgt, k) => (k in tgt ? tgt[k as string] : mockNoop),
        });
      }
      return mockStable.audio;
    },
  };
});
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => {}),
    getChapter: (...a: any[]) =>
      mockGetChapter(...(a as [number, number, string])),
    updateReadingProgress: jest.fn(async () => {}),
    getNoteForVerse: jest.fn(async () => null),
    getNotesForChapter: jest.fn(async () => []),
  },
}));
jest.mock('@lib/sync', () => ({getSyncEngine: () => null}));
jest.mock('@components/reading/ImmersiveReader', () => ({
  __esModule: true,
  default: () => null,
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  __esModule: true,
  default: () => null,
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  __esModule: true,
  default: () => null,
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  __esModule: true,
  default: () => null,
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/NoteEditorModal', () => ({
  __esModule: true,
  default: () => null,
  NoteEditorModal: (p: any) => {
    mockNoteSheet.props = p;
    return null;
  },
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('@components/reading/ReaderPreferencesSheet'),
  __esModule: true,
  default: () => null,
  ReaderPreferencesSheet: (p: any) => {
    mockPrefs.props = p;
    return null;
  },
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  __esModule: true,
  default: () => null,
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  __esModule: true,
  default: () => null,
  ContextualHintBanner: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  __esModule: true,
  default: () => null,
  AddToCollectionSheet: () => null,
}));

import {ReaderPreferencesProvider} from '@context/ReaderPreferencesContext';
import {ToastProvider} from '@context/ToastContext';
import {ReadingPlanProgressProvider} from '@context/ReadingPlanProgressContext';
import {ACHIEVEMENT_DEFINITIONS} from '../src/lib/achievements/definitions';
import {AchievementNotifications} from '../src/components/AchievementNotifications';
import {translations} from '../src/i18n/translations';
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';
import {useReportPlayerWindow} from '../src/features/audio/hooks/usePlayerWindowOpen';

const {MockLanguageProvider} = jest.requireMock('@hooks/useLanguage');
const {MockServicesProvider} = jest.requireMock('@context/ServicesContext');

const NOTICE = '🏅 ¡Logro desbloqueado! Lector Dedicado (+10 puntos)';

const unlocked = (id: string) => {
  const def = ACHIEVEMENT_DEFINITIONS.find(a => a.id === id)!;
  return {...def, currentProgress: def.requirement, isUnlocked: true};
};

// As in app/_layout.tsx: ServicesProvider outside, ToastProvider around the
// stack and, after it, <AchievementNotifications />.
const tree = () => (
  <MockLanguageProvider>
    <MockServicesProvider>
      <ToastProvider>
        <ReadingPlanProgressProvider>
          <ReaderPreferencesProvider>
            <VerseReadingScreen />
          </ReaderPreferencesProvider>
        </ReadingPlanProgressProvider>
        <AchievementNotifications />
      </ToastProvider>
    </MockServicesProvider>
  </MockLanguageProvider>
);
const visibleModals = () =>
  screen.UNSAFE_queryAllByType(Modal).filter(m => m.props.visible);

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 250) {
    await act(async () => {
      jest.advanceTimersByTime(250);
    });
    await flush();
  }
}
const notifiedIds = () =>
  mockNotify.mock.calls.flatMap(c => (c[0] as {id: string}[]).map(a => a.id));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.useFakeTimers();
  mockTrack.mockReset();
  mockTrack.mockImplementation(async () => [unlocked('verses_10')]);
  mockChapterDone.mockReset();
  mockChapterDone.mockImplementation(async () => []);
  mockNotify.mockClear();
  mockFocus.entries.clear();
  mockPrefs.props = null;
});
afterEach(() => {
  jest.useRealTimers();
});

it('D28-6 (invertida): a los 5 s de abrir el capítulo, sin tocar nada, sale el aviso chico; no se abre ningún cuadro', async () => {
  const r = render(tree());
  await flush();
  await advance(4500);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(screen.queryByText(NOTICE)).toBeNull();
  await advance(1000);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(notifiedIds()).toEqual(['verses_10']);
  // Antes: el cuadro («¡Genial!») en un Modal. Ahora: el toast, sin ventana.
  expect(screen.getByText(NOTICE)).toBeTruthy();
  expect(screen.queryByText('¡Genial!')).toBeNull();
  expect(visibleModals()).toHaveLength(0);
  r.unmount();
});

it('D28-7 (invertida): con el lector desenfocado (otra ruta encima) a los 5 s NO avisa; lo avisa al volver', async () => {
  const r = render(tree());
  await flush();
  await advance(1000);
  // El usuario eligió «Lectio» (o comparar versiones) al segundo: la ruta
  // nueva tapa al lector, que queda montado debajo.
  expect(mockFocus.entries.size).toBeGreaterThan(0);
  await act(async () => blurReader());
  await flush();
  await advance(5000);
  // El temporizador contó la lectura (el logro está ganado), pero no avisó.
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(screen.queryByText(NOTICE)).toBeNull();

  // Vuelve al lector: ahí sale.
  await act(async () => focusReader());
  await flush();
  expect(notifiedIds()).toEqual(['verses_10']);
  expect(screen.getByText(NOTICE)).toBeTruthy();
  // Una sola vez, aunque el lector se vuelva a tapar y destapar.
  await act(async () => blurReader());
  await act(async () => focusReader());
  await flush();
  expect(mockNotify).toHaveBeenCalledTimes(1);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  r.unmount();
});

it('D28-11 (nueva, E): con una hoja propia abierta (preferencias de lectura) a los 5 s NO avisa; lo avisa al cerrarla', async () => {
  const r = render(tree());
  await flush();
  await advance(1000);
  await act(async () => {
    fireEvent.press(
      screen.getByLabelText(translations.es.readerPrefs.openLabel),
    );
  });
  expect(mockPrefs.props.visible).toBe(true);
  await advance(5000);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(mockNotify).not.toHaveBeenCalled();

  await act(async () => mockPrefs.props.onClose());
  await flush();
  expect(mockPrefs.props.visible).toBe(false);
  expect(notifiedIds()).toEqual(['verses_10']);
  expect(screen.getByText(NOTICE)).toBeTruthy();
  r.unmount();
});

it('D28-12 (nueva, E): si el lector se desmonta tapado con logros guardados, los avisa igual (no se pierden en silencio)', async () => {
  const r = render(tree());
  await flush();
  await advance(1000);
  await act(async () => blurReader());
  await advance(5000);
  expect(mockNotify).not.toHaveBeenCalled();
  r.unmount();
  expect(notifiedIds()).toEqual(['verses_10']);
});

it('D28-8 (igual, H7 no elegido): los logros de CAPÍTULOS se desbloquean pero nunca llegan al aviso (se descartan)', async () => {
  mockTrack.mockImplementation(async () => []);
  mockChapterDone.mockImplementation(async () => [unlocked('first_chapter')]);
  const r = render(tree());
  await flush();
  await advance(6000);
  expect(mockChapterDone).toHaveBeenCalledTimes(1);
  // trackChapterCompleted devolvió «first_chapter»; el lector no lo pasa.
  expect(mockNotify).not.toHaveBeenCalled();
  r.unmount();
});

it('D28-13 (revisor, f22c3d29): el aviso de LIBRO COMPLETO que llega con el lector tapado también espera; sale al destaparse, una vez', async () => {
  // Juan entero leído (John, 21 capítulos): al montar, la detección de libro
  // completo arranca syncBookCompletion. Se resuelve DESPUÉS de tapar el
  // lector (otra ruta encima), como una sincronización lenta.
  const full: Record<number, number> = {};
  for (let c = 1; c <= 21; c++) full[c] = 100;
  const prevProgress = mockStable.progress;
  const prevSync = mockStable.services.achievementService.syncBookCompletion;
  let resolveSync: (a: unknown[]) => void = () => {};
  const sync = jest.fn(
    () =>
      new Promise<unknown[]>(res => {
        resolveSync = res;
      }),
  );
  mockStable.progress = {
    progress: {John: full},
    updateChapterProgress: jest.fn(),
  };
  mockStable.services.achievementService.syncBookCompletion = sync;
  mockTrack.mockImplementation(async () => []);
  try {
    const r = render(tree());
    await flush();
    expect(sync).toHaveBeenCalledTimes(1);
    await act(async () => blurReader());
    await flush();
    await act(async () => resolveSync([unlocked('first_book')]));
    await flush();
    // Tapado: guardado, sin aviso.
    expect(mockNotify).not.toHaveBeenCalled();
    expect(screen.queryByText(/desbloquead/)).toBeNull();

    await act(async () => focusReader());
    await flush();
    expect(notifiedIds()).toEqual(['first_book']);
    expect(screen.getByText(/¡Logro desbloqueado!/)).toBeTruthy();
    // Volver a taparlo y destaparlo no lo repite.
    await act(async () => blurReader());
    await act(async () => focusReader());
    await flush();
    expect(mockNotify).toHaveBeenCalledTimes(1);
    r.unmount();
    expect(mockNotify).toHaveBeenCalledTimes(1);
  } finally {
    mockStable.progress = prevProgress;
    mockStable.services.achievementService.syncBookCompletion = prevSync;
  }
});

it('D28-14 (revisor): con la hoja de NOTA abierta (el caso de D28) a los 5 s NO avisa; lo avisa al cerrarla', async () => {
  const r = render(tree());
  await flush();
  await advance(1000);
  // Tocar el versículo 2 lo selecciona; «Nota» de la barra abre la hoja.
  await act(async () => {
    fireEvent.press(
      screen.getByLabelText(
        translations.es.verse.verseA11yLabel
          .replace('{{n}}', '2')
          .replace('{{text}}', 'rvr 2'),
      ),
    );
  });
  await act(async () => {
    fireEvent.press(screen.getByText(translations.es.notes.note));
  });
  await flush();
  expect(mockNoteSheet.props.visible).toBe(true);
  await advance(5000);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(screen.queryByText(NOTICE)).toBeNull();

  await act(async () => mockNoteSheet.props.onClose());
  await flush();
  expect(mockNoteSheet.props.visible).toBe(false);
  expect(notifiedIds()).toEqual(['verses_10']);
  expect(screen.getByText(NOTICE)).toBeTruthy();
  r.unmount();
});

// A window of the floating player (sleep timer, queue, voices…): it lives in
// app/_layout.tsx, a sibling of the reader, and reports itself while open.
const playerWindow: {set: null | ((v: boolean) => void)} = {set: null};
function PlayerWindow() {
  const [visible, setVisible] = React.useState(false);
  playerWindow.set = setVisible;
  useReportPlayerWindow(visible);
  return null;
}

it('D28-15 (S237c, AVD): con una ventana del REPRODUCTOR abierta (el temporizador de sueño) a los 5 s NO avisa; lo avisa al cerrarla', async () => {
  const r = render(
    <>
      {tree()}
      <PlayerWindow />
    </>,
  );
  await flush();
  await advance(1000);
  await act(async () => playerWindow.set!(true));
  await advance(5000);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(screen.queryByText(NOTICE)).toBeNull();

  await act(async () => playerWindow.set!(false));
  await flush();
  expect(notifiedIds()).toEqual(['verses_10']);
  expect(screen.getByText(NOTICE)).toBeTruthy();
  r.unmount();
});
