/**
 * D28 (sesión 237) — CUÁNDO sale el cuadro del logro desde el lector.
 * LECTURA: no cambia `src/` ni `app/`; fija lo que hace hoy el código.
 *
 * El lector cuenta el capítulo con un temporizador de 5 s que arma al cargar
 * los versículos (app/(tabs)/verse/[book]/[chapter].tsx, «Track reading
 * progress after 5 seconds»). Lo que devuelve trackVersesRead va directo a
 * notifyAchievements, y de ahí al cuadro global. El temporizador no mira si
 * la pantalla sigue enfocada, ni si hay una hoja, un menú o el teclado.
 *
 * Mismo arnés que readerTrackingTimerRearm.test.tsx (el lector REAL, el
 * ToastProvider y el ReadingPlanProgressProvider REALES), con dos cambios:
 * los servicios de logros devuelven logros desbloqueados, y useFocusEffect
 * guarda su limpieza para poder «desenfocar» el lector como cuando se empuja
 * otra ruta (Lectio, comparar versiones) encima de él.
 */
import React from 'react';
import {render, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockTrack = jest.fn(async (..._a: unknown[]): Promise<unknown[]> => []);
const mockChapterDone = jest.fn(
  async (..._a: unknown[]): Promise<unknown[]> => [],
);
const mockNotify = jest.fn();
// Every useFocusEffect cleanup of the reader (it has several), kept so a test
// can blur the screen: another route pushed on top, the reader left mounted
// under it.
const mockFocus: {cleanups: Set<() => void>} = {cleanups: new Set()};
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
    useFocusEffect: (cb: any) =>
      R.useEffect(() => {
        const cleanup = cb();
        if (typeof cleanup === 'function') mockFocus.cleanups.add(cleanup);
        return () => {
          if (typeof cleanup === 'function') {
            mockFocus.cleanups.delete(cleanup);
            cleanup();
          }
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
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockStable.services,
}));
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
  NoteEditorModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('@components/reading/ReaderPreferencesSheet'),
  __esModule: true,
  default: () => null,
  ReaderPreferencesSheet: () => null,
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
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const {MockLanguageProvider} = jest.requireMock('@hooks/useLanguage');

const unlocked = (id: string) => {
  const def = ACHIEVEMENT_DEFINITIONS.find(a => a.id === id)!;
  return {...def, currentProgress: def.requirement, isUnlocked: true};
};

const tree = () => (
  <MockLanguageProvider>
    <ToastProvider>
      <ReadingPlanProgressProvider>
        <ReaderPreferencesProvider>
          <VerseReadingScreen />
        </ReaderPreferencesProvider>
      </ReadingPlanProgressProvider>
    </ToastProvider>
  </MockLanguageProvider>
);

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
  mockFocus.cleanups.clear();
});
afterEach(() => {
  jest.useRealTimers();
});

it('D28-6: el cuadro se pide a los 5 s de abrir el capítulo, sin que el usuario toque nada', async () => {
  const r = render(tree());
  await flush();
  await advance(4500);
  expect(mockNotify).not.toHaveBeenCalled();
  await advance(1000);
  expect(mockTrack).toHaveBeenCalledTimes(1);
  expect(notifiedIds()).toEqual(['verses_10']);
  r.unmount();
});

it('D28-7: con el lector ya desenfocado (otra ruta encima), a los 5 s igual se pide el cuadro', async () => {
  const r = render(tree());
  await flush();
  await advance(1000);
  // El usuario eligió «Lectio» (o comparar versiones) al segundo: la ruta
  // nueva tapa al lector, que queda montado debajo.
  expect(mockFocus.cleanups.size).toBeGreaterThan(0);
  await act(async () => {
    const all = Array.from(mockFocus.cleanups);
    mockFocus.cleanups.clear();
    all.forEach(c => c());
  });
  await flush();
  await advance(5000);
  // El temporizador no se canceló al desenfocar: el cuadro sale encima de la
  // pantalla que el usuario abrió.
  expect(notifiedIds()).toEqual(['verses_10']);
  r.unmount();
});

it('D28-8: los logros de CAPÍTULOS se desbloquean pero nunca llegan al cuadro (se descartan)', async () => {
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
