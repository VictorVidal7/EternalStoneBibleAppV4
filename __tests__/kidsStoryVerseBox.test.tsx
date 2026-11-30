/**
 * R9-489 — in a kids story, «Ver el versículo» showed only the FIRST verse a
 * scene anchors (`scene.refs[0]`), with no reference: in 8 of the 23 scenes
 * with 2-3 verses the box stopped mid-sentence (Mateo 27:59: «…lo envolvió en
 * una sábana limpia,»), and what the scene tells could be in the verse not
 * shown (Daniel 6:22, the angel). Now the box carries every verse of the
 * scene, numbered, under its reference.
 *
 * The real story screen. The Bible DB's `getVerse` answers from the REAL seed
 * database (`assets/bible-seed.db`, RVR1960 and WEB, with node:sqlite): what
 * the box shows is compared with the verse the app ships, never with a
 * string pasted here. From the S128 probe (`S128-a3-versoEscena`).
 */
import {render, fireEvent, act, screen} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {getBookByName} from '../src/constants/bible';
import {
  KIDS_STORIES,
  formatKidsSceneRefLabel,
  getKidsStory,
  kidsRefForVersion,
} from '../src/features/kids/kidsStories';
import {parseChristRef} from '../src/features/study/christConnections';

const path = require('path');
const {DatabaseSync} = require('node:sqlite');
const mockSeed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => mockSeed.close());

/** The verse the app ships, or null. */
function seedVerse(
  bookId: number,
  chapter: number,
  verse: number,
  version: string,
): string | null {
  const row = mockSeed
    .prepare(
      'SELECT text FROM verses WHERE book_id = ? AND chapter = ? AND verse = ? AND version = ?',
    )
    .get(bookId, chapter, verse, version) as {text: string} | undefined;
  return row ? row.text : null;
}
function seedRef(ref: string, version: string): string {
  const parsed = parseChristRef(ref);
  const book = parsed ? getBookByName(parsed.book) : undefined;
  const text =
    parsed && book
      ? seedVerse(book.id, parsed.chapter, parsed.verse, version)
      : null;
  if (text === null) throw new Error(`no ${version} verse for ${ref}`);
  return text;
}

/**
 * R9-503 — a SIMULATED RV1909 (the real pack is not in the repo): the RVR1960
 * text of Jonah renumbered the way the published pack numbers it (S128 agent
 * 7, `S128-a7-jonas.out.txt`): chapter 1 ends at 16, the fish is 2:1 and the
 * prayer goes one verse later. Other books and chapters, as RVR1960.
 */
function mockRv1909(bookId: number, chapter: number, verse: number) {
  if (bookId !== 32) return seedVerse(bookId, chapter, verse, 'RVR1960');
  if (chapter === 1) {
    return verse <= 16 ? seedVerse(32, 1, verse, 'RVR1960') : null;
  }
  if (chapter === 2) {
    return verse === 1
      ? seedVerse(32, 1, 17, 'RVR1960')
      : seedVerse(32, 2, verse - 1, 'RVR1960');
  }
  return seedVerse(32, chapter, verse, 'RVR1960');
}

/** Verses the DB «does not have», as "bookId:chapter:verse" (per test). */
const mockMissing = new Set<string>();
const mockGetVerse = jest.fn(
  async (bookId: number, chapter: number, verse: number, version: string) => {
    if (mockMissing.has(`${bookId}:${chapter}:${verse}`)) return null;
    const text =
      version === 'RV1909'
        ? mockRv1909(bookId, chapter, verse)
        : seedVerse(bookId, chapter, verse, version);
    return text === null ? null : {text};
  },
);
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => undefined,
    getVerse: (...a: [number, number, number, string]) => mockGetVerse(...a),
  },
}));
const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: () => true,
};
const mockParams = {storyId: 'resurrection'};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    light: jest.fn(),
  },
}));
const mockColors = new Proxy({}, {get: () => '#000000'});
const mockTheme = {
  colors: mockColors,
  gradient: {headerColors: ['#000000', '#111111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockTranslations = require('../src/i18n/translations').translations;
const mockLang = {language: 'es', t: mockTranslations.es};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {selectedVersion: {id: 'RVR1960', language: 'es'}};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockServices = {achievementService: null, notifyAchievements: jest.fn()};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockToast = {info: jest.fn(), success: jest.fn(), error: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockNarr = {
  speaking: false,
  walkthroughActive: false,
  toggle: jest.fn(),
  speakOnce: jest.fn(),
  stop: jest.fn(),
};
jest.mock('@hooks/useNarratedWalkthrough', () => ({
  useNarratedWalkthrough: () => mockNarr,
}));
jest.mock('@/lib/speech/narration', () => ({
  resolveSpeechLanguage: () => 'es-ES',
}));
jest.mock('@components/kids/KidsSceneCanvas', () => ({
  KidsSceneCanvas: () => null,
}));

const KidsStoryScreen = require('../app/features/kids/[storyId]').default;

const flush = (ms = 30) =>
  act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });

/** A verse that stops mid-sentence (the S128 probe's rule). */
const open = (text: string) =>
  /[,;:—-]\s*$/.test(text.trim()) || !/[.!?»”"'’)]\s*$/.test(text.trim());

function setReader(interfaceLang: 'es' | 'en', versionId: 'RVR1960' | 'WEB') {
  mockLang.language = interfaceLang;
  mockLang.t = mockTranslations[interfaceLang];
  mockVersion.selectedVersion = {
    id: versionId,
    language: versionId === 'WEB' ? 'en' : 'es',
  };
}

/** Open the story at a scene (0-based) and tap «Ver el versículo». */
async function showVerseOf(storyId: string, sceneIndex: number) {
  mockParams.storyId = storyId;
  render(<KidsStoryScreen />);
  await flush();
  for (let i = 0; i < sceneIndex; i++) {
    fireEvent.press(screen.getByLabelText(mockLang.t.kids.next));
    await flush(5);
  }
  fireEvent.press(screen.getByLabelText(mockLang.t.kids.showVerse));
  await flush();
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockMissing.clear();
  setReader('es', 'RVR1960');
  await AsyncStorage.clear();
  // the one-time «Escuchar todo» hint stays out of the way
  await AsyncStorage.setItem('@kids_listen_all_hint_v1', '1');
});

describe('R9-489 — «Ver el versículo» muestra todos los versículos de la escena, con su referencia', () => {
  it('resurrection-1 (Mateo 27:59-60, RVR1960): los dos versículos, numerados, y la referencia', async () => {
    const v59 = seedRef('Matthew/27/59', 'RVR1960');
    const v60 = seedRef('Matthew/27/60', 'RVR1960');
    // The bug's own example: the first verse alone stops at a comma.
    expect(open(v59)).toBe(true);
    expect(open(v60)).toBe(false);

    await showVerseOf('resurrection', 0);
    expect(screen.getByText(v59)).toBeTruthy();
    expect(screen.getByText(v60)).toBeTruthy();
    expect(screen.getByText('Mateo 27:59-60')).toBeTruthy();
    expect(screen.getByText('59')).toBeTruthy();
    expect(screen.getByText('60')).toBeTruthy();
    expect(mockGetVerse.mock.calls).toEqual([
      [40, 27, 59, 'RVR1960'],
      [40, 27, 60, 'RVR1960'],
    ]);
  });

  it('daniel-lions-5 (Daniel 6:21-22): el ángel de la escena está en el 22, y ahora se ve', async () => {
    const v22 = seedRef('Daniel/6/22', 'RVR1960');
    expect(v22).toMatch(/ángel/);
    expect(seedRef('Daniel/6/21', 'RVR1960')).not.toMatch(/ángel/);

    await showVerseOf('daniel-lions', 4);
    expect(screen.getByText(v22)).toBeTruthy();
    expect(screen.getByText('Daniel 6:21-22')).toBeTruthy();
  });

  it('versículos no contiguos (david-goliath-1: 17:4 y 17:10): cada uno con su número, sin rango', async () => {
    await showVerseOf('david-goliath', 0);
    expect(screen.getByText('1 Samuel 17:4, 10')).toBeTruthy();
    expect(screen.getByText(seedRef('1 Samuel/17/4', 'RVR1960'))).toBeTruthy();
    expect(screen.getByText(seedRef('1 Samuel/17/10', 'RVR1960'))).toBeTruthy();
    // Nothing in between is fetched or shown.
    expect(mockGetVerse.mock.calls.map(c => c[2])).toEqual([4, 10]);
  });

  it('dos capítulos (jonah-4: 2:1-2; 3:1-2): el número lleva el capítulo', async () => {
    await showVerseOf('jonah', 3);
    expect(screen.getByText('Jonás 2:1-2; 3:1-2')).toBeTruthy();
    for (const number of ['2:1', '2:2', '3:1', '3:2']) {
      expect(screen.getByText(number)).toBeTruthy();
    }
    expect(screen.getByText(seedRef('Jonah/3/2', 'RVR1960'))).toBeTruthy();
  });

  // R9-678: Jonás 2:1 (RVR1960) ends in a comma — the prayer goes on in 2:2,
  // which also anchors the scene's «y Dios lo escuchó» («y él me oyó»).
  it('R9-678 — jonah-4: la oración de 2:1 sigue en 2:2, y la caja la muestra entera', async () => {
    const v1 = seedRef('Jonah/2/1', 'RVR1960');
    const v2 = seedRef('Jonah/2/2', 'RVR1960');
    expect(open(v1)).toBe(true);
    expect(open(v2)).toBe(false);
    expect(v2).toMatch(/él me oyó/);
    expect(getKidsStory('jonah')?.scenes[3].refs).toEqual([
      'Jonah/2/1',
      'Jonah/2/2',
      'Jonah/3/1',
      'Jonah/3/2',
    ]);

    await showVerseOf('jonah', 3);
    expect(screen.getByText(v1)).toBeTruthy();
    expect(screen.getByText(v2)).toBeTruthy();
    expect(mockGetVerse.mock.calls).toEqual([
      [32, 2, 1, 'RVR1960'],
      [32, 2, 2, 'RVR1960'],
      [32, 3, 1, 'RVR1960'],
      [32, 3, 2, 'RVR1960'],
    ]);
  });

  it('la referencia va en el idioma del texto: versión WEB con la interfaz en español → «Matthew 27:59-60»', async () => {
    setReader('es', 'WEB');
    await showVerseOf('resurrection', 0);
    expect(screen.getByText('Matthew 27:59-60')).toBeTruthy();
    expect(screen.getByText(seedRef('Matthew/27/59', 'WEB'))).toBeTruthy();
    expect(screen.getByText(seedRef('Matthew/27/60', 'WEB'))).toBeTruthy();
    expect(screen.queryByText('Mateo 27:59-60')).toBeNull();
  });

  it('una escena de un versículo (creation-1): el versículo entero y su referencia, sin número suelto', async () => {
    await showVerseOf('creation', 0);
    expect(screen.getByText('Génesis 1:3')).toBeTruthy();
    expect(screen.getByText(seedRef('Genesis/1/3', 'RVR1960'))).toBeTruthy();
    expect(screen.queryByText('3')).toBeNull();
  });

  it('si la versión no trae uno de los versículos, la referencia nombra solo los que muestra', async () => {
    mockMissing.add('40:27:60');
    await showVerseOf('resurrection', 0);
    expect(screen.getByText('Mateo 27:59')).toBeTruthy();
    expect(screen.getByText(seedRef('Matthew/27/59', 'RVR1960'))).toBeTruthy();
    expect(screen.queryByText('Mateo 27:59-60')).toBeNull();
    expect(screen.queryByText('59')).toBeNull();
  });

  it('si no trae ninguno: «Versículo no disponible», sin referencia', async () => {
    mockMissing.add('40:27:59');
    mockMissing.add('40:27:60');
    await showVerseOf('resurrection', 0);
    expect(screen.getByText(mockLang.t.kids.missingVerse)).toBeTruthy();
    expect(screen.queryByText(/Mateo 27/)).toBeNull();
  });
});

describe('R9-489 / R9-490 — el buen samaritano, escena 1: la caja muestra lo que la escena cuenta (Lucas 10:25-29)', () => {
  const REFS = [25, 26, 27, 28, 29].map(v => `Luke/10/${v}`);

  it('la escena ancla los cinco versículos, seguidos', () => {
    expect(getKidsStory('good-samaritan')?.scenes[0].refs).toEqual(REFS);
  });

  it.each([
    [
      'es',
      'RVR1960',
      'Lucas 10:25-29',
      /heredar la vida eterna/,
      /vida eterna/,
    ],
    ['en', 'WEB', 'Luke 10:25-29', /inherit eternal life/, /eternal life/],
  ] as const)(
    '%s (%s): «%s», con la pregunta por la vida eterna (10:25) y la del prójimo (10:29)',
    async (lang, version, label, sceneSays, verseSays) => {
      setReader(lang, version);
      // What the scene tells (R9-490) is in verse 25, not in 29.
      const sceneText =
        mockTranslations[lang].kids.stories['good-samaritan'].scenes[
          'good-samaritan-1'
        ].text;
      expect(sceneText).toMatch(sceneSays);
      expect(seedRef('Luke/10/25', version)).toMatch(verseSays);
      expect(seedRef('Luke/10/29', version)).not.toMatch(verseSays);

      await showVerseOf('good-samaritan', 0);
      expect(screen.getByText(label)).toBeTruthy();
      for (const ref of REFS) {
        expect(screen.getByText(seedRef(ref, version))).toBeTruthy();
      }
      for (const number of ['25', '26', '27', '28', '29']) {
        expect(screen.getByText(number)).toBeTruthy();
      }
    },
  );
});

describe('R9-503 (Niños) — RV1909 numera Jonás a su manera: las cajas de jonah-3 y jonah-4 piden su número (versión simulada)', () => {
  const useRv1909 = () => {
    mockLang.language = 'es';
    mockLang.t = mockTranslations.es;
    mockVersion.selectedVersion = {id: 'RV1909', language: 'es'};
  };
  const fish = () => seedRef('Jonah/1/17', 'RVR1960');
  const prayer = () => seedRef('Jonah/2/1', 'RVR1960');
  const heard = () => seedRef('Jonah/2/2', 'RVR1960');

  it('control: en la versión simulada no hay 1:17, y su 2:1 es el pez', () => {
    expect(mockRv1909(32, 1, 17)).toBeNull();
    expect(mockRv1909(32, 2, 1)).toBe(fish());
    expect(mockRv1909(32, 2, 2)).toBe(prayer());
  });

  it('jonah-3: el pez, con el número de RV1909 («Jonás 2:1»), no «Versículo no disponible»', async () => {
    useRv1909();
    await showVerseOf('jonah', 2);
    expect(screen.queryByText(mockLang.t.kids.missingVerse)).toBeNull();
    expect(screen.getByText(fish())).toBeTruthy();
    expect(screen.getByText('Jonás 2:1')).toBeTruthy();
    expect(mockGetVerse.mock.calls).toEqual([[32, 2, 1, 'RV1909']]);
  });

  it('jonah-4: la oración y «él me oyó» (su 2:2-3), no el pez; el capítulo 3 sin cambio', async () => {
    useRv1909();
    await showVerseOf('jonah', 3);
    expect(screen.queryByText(fish())).toBeNull();
    expect(screen.getByText(prayer())).toBeTruthy();
    expect(screen.getByText(heard())).toBeTruthy();
    expect(screen.getByText('Jonás 2:2-3; 3:1-2')).toBeTruthy();
    expect(mockGetVerse.mock.calls).toEqual([
      [32, 2, 2, 'RV1909'],
      [32, 2, 3, 'RV1909'],
      [32, 3, 1, 'RV1909'],
      [32, 3, 2, 'RV1909'],
    ]);
  });

  it('las otras versiones piden el número del catálogo (RVR1960 en jonah-3: 1:17)', async () => {
    await showVerseOf('jonah', 2);
    expect(mockGetVerse.mock.calls).toEqual([[32, 1, 17, 'RVR1960']]);
    expect(screen.getByText('Jonás 1:17')).toBeTruthy();
  });

  it('kidsRefForVersion: solo RV1909 cambia, solo en Jonás 1:17, 2:1 y 2:2', () => {
    const changed: string[] = [];
    for (const story of KIDS_STORIES) {
      for (const scene of story.scenes) {
        for (const ref of scene.refs) {
          for (const version of ['RVR1960', 'WEB', 'KJV', 'BSB', 'SSE1569']) {
            expect(kidsRefForVersion(ref, version)).toBe(ref);
          }
          const rv = kidsRefForVersion(ref, 'RV1909');
          if (rv !== ref) changed.push(`${ref}→${rv}`);
        }
      }
    }
    expect(changed).toEqual([
      'Jonah/1/17→Jonah/2/1',
      'Jonah/2/1→Jonah/2/2',
      'Jonah/2/2→Jonah/2/3',
    ]);
  });
});

/** Every string on screen, in render order (nested Text included). */
function screenStrings(): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const children = (node as {children?: unknown[]}).children;
    if (children) children.forEach(walk);
  };
  walk(screen.toJSON());
  return out;
}

/**
 * What the box must show under its reference, in order, computed apart from
 * the screen: each verse number (only when the scene has more than one; with
 * the chapter when the scene spans two) right before ITS text from the seed.
 */
function expectedSequence(refs: readonly string[], version: string): string[] {
  const parsed = refs.map(ref => {
    const p = parseChristRef(ref);
    if (!p) throw new Error(`unreadable ref ${ref}`);
    return p;
  });
  const oneChapter = new Set(parsed.map(p => p.chapter)).size === 1;
  const seq: string[] = [];
  parsed.forEach((p, i) => {
    if (parsed.length > 1) {
      seq.push(oneChapter ? `${p.verse}` : `${p.chapter}:${p.verse}`);
    }
    seq.push(seedRef(refs[i], version));
  });
  return seq;
}

describe('R9-489 — la caja de las 55 escenas: los versículos en orden y cada número junto a su texto (base real)', () => {
  it.each([
    ['RVR1960', 'en'],
    ['WEB', 'es'],
  ] as const)(
    '%s (interfaz %s): bajo la referencia, número y texto de cada versículo, en el orden de la escena',
    async (version, ui) => {
      setReader(ui, version);
      const textLang = version === 'WEB' ? 'en' : 'es';
      const bad: string[] = [];
      let scenes = 0;
      const multi: string[] = [];
      for (const story of KIDS_STORIES) {
        for (let i = 0; i < story.scenes.length; i++) {
          const scene = story.scenes[i];
          scenes++;
          if (scene.refs.length > 1) multi.push(scene.id);
          mockParams.storyId = story.id;
          const view = render(<KidsStoryScreen />);
          await flush(20);
          for (let k = 0; k < i; k++) {
            fireEvent.press(screen.getByLabelText(mockLang.t.kids.next));
            await flush(2);
          }
          fireEvent.press(screen.getByLabelText(mockLang.t.kids.showVerse));
          await flush(20);

          const label = formatKidsSceneRefLabel(scene.refs, textLang);
          const want = expectedSequence(scene.refs, version);
          const all = screenStrings();
          const at = all.indexOf(label);
          const got = at < 0 ? [] : all.slice(at + 1, at + 1 + want.length);
          if (JSON.stringify(got) !== JSON.stringify(want)) {
            bad.push(
              `${scene.id}: under «${label}» ${JSON.stringify(got).slice(0, 160)}`,
            );
          }
          view.unmount();
        }
      }
      expect(scenes).toBe(55);
      expect(multi).toHaveLength(24);
      // contiguous, with a jump, and across two chapters
      expect(multi).toEqual(
        expect.arrayContaining([
          'resurrection-1',
          'david-goliath-1',
          'jonah-4',
        ]),
      );
      expect(bad).toEqual([]);
    },
    120000,
  );
});

describe('R9-489 — los datos: la caja de ninguna escena termina a media frase (base real)', () => {
  it.each(['RVR1960', 'WEB'])(
    '%s: todos los versículos de las 55 escenas existen, y el último que se muestra cierra la frase',
    version => {
      const cut: string[] = [];
      let scenes = 0;
      for (const story of KIDS_STORIES) {
        for (const scene of story.scenes) {
          scenes++;
          const texts = scene.refs.map(ref => seedRef(ref, version));
          if (open(texts[texts.length - 1])) cut.push(scene.id);
        }
      }
      expect(scenes).toBe(55);
      expect(cut).toEqual([]);
    },
  );

  it('control (el bug medido): con solo el primer versículo, 13 cajas quedaban cortadas en 8 escenas', () => {
    const cut: string[] = [];
    for (const story of KIDS_STORIES) {
      for (const scene of story.scenes) {
        if (scene.refs.length < 2) continue;
        for (const version of ['RVR1960', 'WEB']) {
          if (open(seedRef(scene.refs[0], version))) {
            cut.push(`${scene.id} ${version}`);
          }
        }
      }
    }
    expect(cut).toHaveLength(13);
    expect(new Set(cut.map(c => c.split(' ')[0])).size).toBe(8);
  });
});

describe('R9-489 — formatKidsSceneRefLabel', () => {
  it('un versículo, un rango, un salto y dos capítulos', () => {
    expect(formatKidsSceneRefLabel(['Genesis/1/3'], 'es')).toBe('Génesis 1:3');
    expect(
      formatKidsSceneRefLabel(['Matthew/27/59', 'Matthew/27/60'], 'en'),
    ).toBe('Matthew 27:59-60');
    expect(
      formatKidsSceneRefLabel(
        ['Exodus/14/29', 'Exodus/14/30', 'Exodus/14/31'],
        'es',
      ),
    ).toBe('Éxodo 14:29-31');
    expect(
      formatKidsSceneRefLabel(['1 Samuel/17/4', '1 Samuel/17/10'], 'en'),
    ).toBe('1 Samuel 17:4, 10');
    expect(
      formatKidsSceneRefLabel(['Jonah/2/1', 'Jonah/3/1', 'Jonah/3/2'], 'en'),
    ).toBe('Jonah 2:1; 3:1-2');
    expect(
      formatKidsSceneRefLabel(
        ['Jonah/2/1', 'Jonah/2/2', 'Jonah/3/1', 'Jonah/3/2'],
        'es',
      ),
    ).toBe('Jonás 2:1-2; 3:1-2');
  });

  it('lo que no se puede leer no entra, y sin nada no hay etiqueta', () => {
    expect(formatKidsSceneRefLabel(['nada', 'Luke/2/7'], 'es')).toBe(
      'Lucas 2:7',
    );
    expect(formatKidsSceneRefLabel([], 'es')).toBe('');
    expect(formatKidsSceneRefLabel(['nada'], 'en')).toBe('');
  });

  it('cada escena real tiene una etiqueta que nombra su libro en los dos idiomas', () => {
    for (const story of KIDS_STORIES) {
      const book = getBookByName(story.passage.book);
      for (const scene of story.scenes) {
        expect(formatKidsSceneRefLabel(scene.refs, 'es')).toMatch(
          new RegExp(`^${book?.name} \\d+:\\d`),
        );
        expect(formatKidsSceneRefLabel(scene.refs, 'en')).toMatch(
          new RegExp(`^${book?.nameEn} \\d+:\\d`),
        );
      }
    }
    expect(getKidsStory('resurrection')?.scenes[0].refs).toHaveLength(2);
  });
});
