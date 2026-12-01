/**
 * R9-284 (N1 del revisor de L1R) — la pulsacion larga de la barra del
 * reproductor fija el versiculo que suena: lee `@audio_bookmarks`, suma el
 * marcador y escribe la lista ENTERA. No retenia nada durante un respaldo:
 *  - `turno` (R9-287): escribia antes del `multiSet`, que la borraba: se
 *    perdia el marcador nuevo ([r1, r2]).
 *  - `lectura en vuelo`: escribia detras del `multiSet` lo leido antes: se
 *    perdia lo restaurado ([nuevo, pre]).
 *  - `lectura antes del aviso`: la lectura salio antes del aviso de inicio
 *    y volvio con la lista de antes, ya con la retencion prendida.
 * Ahora retiene con la misma retencion que la hoja de la cola
 * (`bookmarksHold`), y la relectura del aviso de fin pone el marcador encima
 * de lo restaurado: [nuevo, r1, r2] en todos los casos.
 *
 * Lo REAL: `MiniAudioPlayer`, la retencion de `AudioQueueSheet.tsx` (la hoja
 * misma no se dibuja: la barra retiene sola), `importBackup` y el modelo
 * serie de `backupRestoringAudioBookmarks.test.tsx`. Lo sustituido: el
 * contexto de audio (un valor fijo que suena Marcos 1:1) y el mismo arnes de
 * `miniAudioPlayerFontScaleS197.test.tsx`.
 */
import {act, cleanup, fireEvent, render} from '@testing-library/react-native';

jest.mock('../src/features/audio/context/AudioPlayerContext', () => {
  const verses = [1, 2].map(verse => ({
    id: verse,
    book: 'Marcos',
    chapter: 1,
    verse,
    text: `Marcos 1:${verse}`,
    version: 'RVR1960',
  }));
  const noop = () => {};
  const value = {
    state: {
      isPlaying: true,
      isPaused: false,
      isLoading: false,
      currentVerseIndex: 0,
      totalVerses: 2,
      playbackSpeed: 1,
      selectedVoice: null,
      selectedLanguage: 'es-ES',
      contentLanguage: 'es',
      contentVersionId: 'RVR1960',
      isExpanded: false,
      bottomOffset: 0,
      chapterEndCount: 0,
    },
    sleepTimer: {
      isActive: false,
      remainingMinutes: 0,
      endTime: null,
      mode: 'time',
    },
    currentVerse: verses[0],
    verses,
    isVisible: true,
    isSuppressed: false,
    togglePlayPause: noop,
    nextVerse: noop,
    previousVerse: noop,
    goToVerse: noop,
    setPlaybackSpeed: noop,
    expand: noop,
    collapse: noop,
    hidePlayer: async () => {},
    setSleepTimer: noop,
    setSleepTimerEndOfChapter: noop,
    setSleepTimerEndOfBook: noop,
    cancelSleepTimer: noop,
    setVoice: noop,
    clearVoice: noop,
    setLanguage: noop,
    autoAdvanceChapter: true,
    setAutoAdvanceChapter: noop,
    readerFollowsAudio: false,
    setReaderFollowsAudio: noop,
    repeatVerse: false,
    setRepeatVerse: noop,
    queueInfo: {mode: 'chapter', label: null},
    hasSpainVoice: true,
  };
  return {__esModule: true, useAudioPlayer: () => value};
});
jest.mock('../src/hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#123456'});
  const value = {isDark: false, colors};
  return {useTheme: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('../src/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));
jest.mock('../src/context/ToastContext', () => {
  const value = {
    show: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('../src/context/PremiumContext', () => {
  const value = {isPremium: true};
  return {usePremium: () => value};
});
jest.mock('../src/context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
    isFavorite: () => false,
  };
  return {useFavorites: () => value};
});
jest.mock('expo-router', () => ({usePathname: () => '/bible'}));
jest.mock('expo-blur', () => {
  const R = require('react');
  const {View} = require('react-native');
  return {
    BlurView: (props: {children?: unknown}) =>
      R.createElement(View, null, props.children),
  };
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('../src/features/audio/lib/narrationVoice', () => ({
  ...jest.requireActual('../src/features/audio/lib/narrationVoice'),
  shouldPromptForSpainVoice: () => false,
}));
jest.mock('../src/features/audio/components/AudioControls', () => ({
  AudioControls: () => null,
}));
jest.mock('../src/features/audio/components/AudioProgressBar', () => ({
  MiniVerseProgress: () => null,
}));
jest.mock('../src/features/audio/components/VerseScrubber', () => ({
  VerseScrubber: () => null,
}));
jest.mock('../src/features/audio/components/AudioWaveform', () => ({
  AudioWaveform: () => null,
}));
jest.mock('../src/features/audio/components/AudioSpeedSelector', () => ({
  AudioSpeedSelector: () => null,
}));
jest.mock('../src/features/audio/components/SleepTimerModal', () => ({
  SleepTimerModal: () => null,
}));
// La hoja no se dibuja; su retencion (lo que se prueba) queda real.
jest.mock('../src/features/audio/components/AudioQueueSheet', () => ({
  ...jest.requireActual('../src/features/audio/components/AudioQueueSheet'),
  AudioQueueSheet: () => null,
}));
jest.mock('../src/features/audio/components/VoiceSelector', () => ({
  VoiceSelector: () => null,
}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
    }),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
  };
  return {
    __esModule: true,
    default: instance,
    bibleDB: instance,
    BibleDatabase: jest.fn(),
  };
});
jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});
jest.mock('../src/lib/sync', () => ({
  ...jest.requireActual('../src/lib/sync'),
  getSyncEngine: () => null,
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {MiniAudioPlayer} from '../src/features/audio/components/MiniAudioPlayer';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  __resetBackupRestoredListenersForTests,
  subscribeBackupRestoring,
} from '../src/lib/backup/restoreSignal';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import * as prepAccount from '../src/features/study/prepAccount';

type Mk = jest.Mock;
const AS = AsyncStorage as unknown as {
  multiGet: Mk;
  multiSet: Mk;
  __INTERNAL_MOCK_STORAGE__: Record<string, string>;
};
const realMG = AS.multiGet.getMockImplementation()!;
const realMS = AS.multiSet.getMockImplementation()!;

let cola: Promise<unknown> = Promise.resolve();
const encolar = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = cola.then(fn);
  cola = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};
let retenerRespaldo: Promise<void> | null = null;
let respaldoPedido = false;
let lecturaRetenida: {key: string; p: Promise<void>} | null = null;
const traza: string[] = [];

beforeAll(() => {
  AS.multiGet.mockImplementation((keys: string[], cb?: unknown) => {
    let retener: Promise<void> | null = null;
    if (lecturaRetenida && keys.includes(lecturaRetenida.key)) {
      retener = lecturaRetenida.p;
      lecturaRetenida = null;
      traza.push('pide-lectura-retenida');
    }
    return encolar(async () => {
      if (retener) await retener;
      return realMG(keys, cb);
    });
  });
  AS.multiSet.mockImplementation(
    (pairs: Array<[string, string]>, cb?: unknown) => {
      const esRespaldo = pairs.length > 1;
      if (esRespaldo) {
        respaldoPedido = true;
        traza.push('pide-respaldo');
      } else traza.push('pide-' + pairs[0][0]);
      const retener = esRespaldo ? retenerRespaldo : null;
      return encolar(async () => {
        if (retener) await retener;
        return realMS(pairs, cb);
      });
    },
  );
});
afterAll(() => {
  AS.multiGet.mockImplementation(realMG);
  AS.multiSet.mockImplementation(realMS);
});

const KEY = '@audio_bookmarks';
const bm = (
  id: string,
  book: string,
  bookId: number,
  chapter: number,
  verse: number,
) => ({id, bookId, book, chapter, verse, createdAt: 1});
const PRE = [bm('pre', 'Psalms', 19, 1, 1)];
const REST = [bm('r1', 'John', 43, 3, 16), bm('r2', 'Romans', 45, 8, 28)];

function respaldo(): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {favorites: [], notes: [], highlights: [], lastReadPosition: null},
    user: {
      searchHistory: undefined,
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    memory: {memoryDeck: {}, reviewEvents: []},
    prep: {notes: null, series: null},
    local: {
      [KEY]: JSON.stringify(REST),
      '@devotional_saved': '[]',
    },
  } as unknown as BackupPayload;
}
const tick = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
const vueltas = async (n = 4) => {
  for (let i = 0; i < n; i++) await tick();
};
const puerta = () => {
  let abrir!: () => void;
  const p = new Promise<void>(r => (abrir = r));
  return {p, abrir};
};

beforeEach(async () => {
  cleanup();
  cola = Promise.resolve();
  retenerRespaldo = null;
  respaldoPedido = false;
  lecturaRetenida = null;
  traza.length = 0;
  __resetBackupRestoredListenersForTests();
  prepAccount.__resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  await AsyncStorage.clear();
});
afterEach(() => cleanup());

type Caso =
  | 'control'
  | 'multiSet en vuelo'
  | 'turno'
  | 'lectura en vuelo'
  | 'lectura antes del aviso';

it.each([
  'control',
  'multiSet en vuelo',
  'turno',
  'lectura en vuelo',
  'lectura antes del aviso',
] as const)(
  'R9-284: el pin de la barra durante el respaldo (%s)',
  async (caso: Caso) => {
    AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify(PRE);
    const screen = render(<MiniAudioPlayer />);
    await vueltas();
    const pin = () =>
      act(async () => {
        fireEvent(screen.getByLabelText('Marcos 1:1'), 'longPress');
      });
    if (caso === 'control') {
      await act(async () => {
        await importBackup(respaldo());
      });
      await vueltas();
      traza.push('edita');
      await pin();
      await vueltas();
    } else if (caso === 'lectura antes del aviso') {
      let aviso = false;
      subscribeBackupRestoring(() => {
        aviso = true;
        traza.push('aviso');
      });
      const lect = puerta();
      lecturaRetenida = {key: KEY, p: lect.p};
      traza.push('edita');
      await pin();
      const imp = importBackup(respaldo());
      for (let i = 0; i < 40 && !aviso; i++) await tick();
      lect.abrir();
      await act(async () => {
        await imp;
      });
      await vueltas(6);
    } else {
      const g = puerta();
      const lect = puerta();
      let store: Promise<void> | null = null;
      const turno = jest.spyOn(prepAccount, 'prepMultiSet');
      if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
      else {
        store = prepAccount.prepWrite(
          Promise.resolve('@prep_notes'),
          () => g.p,
        );
        await vueltas(1);
      }
      const imp = importBackup(respaldo());
      if (caso === 'multiSet en vuelo') {
        for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
      } else {
        for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
          await tick();
      }
      turno.mockRestore();
      if (caso === 'lectura en vuelo') lecturaRetenida = {key: KEY, p: lect.p};
      traza.push('edita');
      await pin();
      await vueltas(2);
      g.abrir();
      await vueltas(2);
      lect.abrir();
      await act(async () => {
        await store;
        await imp;
      });
      await vueltas(6);
    }
    const disco = (
      JSON.parse(AS.__INTERNAL_MOCK_STORAGE__[KEY]) as Array<{
        id: string;
        book: string;
      }>
    ).map(b => (b.book === 'Mark' ? 'nuevo' : b.id));
    screen.unmount();
    // En disco, Salmos 1:1 (pre); el respaldo trae r1 y r2; en la ventana se
    // fija Marcos 1:1, el versiculo que suena.
    expect({
      ventana: traza
        .filter(p => /^(edita|pide-respaldo|aviso)$/.test(p))
        .join(' > '),
      disco,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' || caso === 'lectura en vuelo'
          ? 'edita > pide-respaldo'
          : caso === 'lectura antes del aviso'
            ? 'edita > aviso > pide-respaldo'
            : 'pide-respaldo > edita',
      disco: ['nuevo', 'r1', 'r2'],
    });
  },
);
