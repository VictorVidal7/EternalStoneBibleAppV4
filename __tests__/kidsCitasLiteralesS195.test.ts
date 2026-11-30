/**
 * S195, carril C11 — `R9-677`: las 11 citas entre comillas de las escenas de
 * Niños son el texto LITERAL de su versículo (RVR1960 para el español, WEB
 * para el inglés), con el borrador que Victor aprobó (opción A de
 * `detail/S194-triaje-p3.md` §9).
 *
 * Patrón de `citasLiteralesS193.test.ts`: subcadena EXACTA (mayúsculas,
 * acentos y puntuación), leída de la base real (`assets/bible-seed.db`, con
 * `node:sqlite`). Solo se normalizan las comillas y los apóstrofos curvos de
 * WEB a rectos. Un recorte en el MEDIO va marcado con «…»: cada tramo se busca
 * por separado y en orden. Ninguna prueba trae pegado un versículo.
 *
 * No se miden aquí las tres ACEPTADAS (`good-samaritan-5` segunda en,
 * `creation-1` en, `jesus-birth-3` primera mitad en) ni `good-samaritan-1` en.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {getBookByName} from '../src/constants/bible';
import {KIDS_STORIES} from '../src/features/kids/kidsStories';
import {translations} from '../src/i18n/translations';

const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => seed.close());

type Lang = 'es' | 'en';
const VERSION = {es: 'RVR1960', en: 'WEB'} as const;

/** The verse text the app ships, read from the real seed database. */
function verse(lang: Lang, ref: string): string {
  const [bookName, chapter, verseNumber] = ref.split('/');
  const bookId = getBookByName(bookName)?.id;
  const row = seed
    .prepare(
      'SELECT text FROM verses WHERE version = ? AND book_id = ? AND chapter = ? AND verse = ?',
    )
    .get(VERSION[lang], bookId ?? -1, Number(chapter), Number(verseNumber)) as
    {text: string} | undefined;
  if (!row) throw new Error(`no verse ${VERSION[lang]} ${ref} in the seed`);
  return row.text;
}

/** WEB prints curly quotes; the app's English strings use straight ones. */
const straight = (text: string) =>
  text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

type SceneTexts = Record<
  string,
  {scenes: Record<string, {text: string}>} | undefined
>;
function sceneText(lang: Lang, sceneId: string): string {
  const storyId = sceneId.replace(/-\d+$/, '');
  const stories = translations[lang].kids.stories as unknown as SceneTexts;
  return stories[storyId]?.scenes[sceneId]?.text ?? '';
}

/** Every fragment the scene puts between quotes («…» in es, "…" in en). */
function quotes(lang: Lang, text: string): string[] {
  const re = lang === 'es' ? /«([^»]+)»/g : /"([^"]+)"/g;
  return [...text.matchAll(re)].map(m => m[1]);
}

/** The scene's own `refs`, so the test reads the verses the box shows. */
function sceneRefs(sceneId: string): readonly string[] {
  for (const story of KIDS_STORIES) {
    const scene = story.scenes.find(s => s.id === sceneId);
    if (scene) return scene.refs;
  }
  throw new Error(`no scene ${sceneId}`);
}

/**
 * [lang, scene, how many quotes the scene carries, which of them is the
 * verse's text (the rest are accepted or narration), the scene refs whose
 * text the quote is cut from].
 */
const CASES: ReadonlyArray<
  readonly [Lang, string, number, number[], string[]]
> = [
  ['es', 'moses-3', 1, [0], ['Exodus/5/1']],
  ['es', 'david-goliath-4', 1, [0], ['1 Samuel/17/45']],
  ['es', 'jesus-birth-3', 1, [0], ['Luke/2/10', 'Luke/2/11']],
  // 10:36 is no longer quoted (paraphrase, as narration); what stays between
  // quotes is 10:37.
  ['es', 'good-samaritan-5', 1, [0], ['Luke/10/37']],
  ['en', 'moses-3', 1, [0], ['Exodus/5/1']],
  ['en', 'david-goliath-4', 1, [0], ['1 Samuel/17/45']],
  ['en', 'jonah-4', 1, [0], ['Jonah/3/2']],
  // Quote 0 («Do not be afraid,») is the accepted first half.
  ['en', 'jesus-birth-3', 2, [1], ['Luke/2/10', 'Luke/2/11']],
  // 10:36 is no longer quoted; the one quote left («Go, and do likewise.») is
  // accepted.
  ['en', 'good-samaritan-5', 1, [], ['Luke/10/37']],
  ['en', 'resurrection-3', 1, [0], ['Matthew/28/5', 'Matthew/28/6']],
  ['en', 'resurrection-5', 1, [0], ['Matthew/28/10']],
];

describe('la sonda lee la base real (control)', () => {
  it('Juan 3:16 está en RVR1960 y en WEB', () => {
    expect(verse('es', 'John/3/16')).toContain(
      'de tal manera amó Dios al mundo',
    );
    expect(verse('en', 'John/3/16')).toContain('God so loved the world');
  });
});

describe('R9-677 — Niños: lo que la escena pone entre comillas es el texto literal de su versículo', () => {
  it.each(CASES)(
    '%s %s: %i cita(s), literal de la versión de la base',
    (lang, sceneId, count, checked, refs) => {
      for (const ref of refs) expect(sceneRefs(sceneId)).toContain(ref);
      const found = quotes(lang, sceneText(lang, sceneId));
      expect(found).toHaveLength(count);
      const text = straight(refs.map(ref => verse(lang, ref)).join(' '));
      for (const index of checked) {
        let from = 0;
        const pieces = found[index]
          .split('…')
          .map(piece => piece.trim())
          // A cut that closes an inner quote leaves only its mark: «go…'».
          .filter(piece => !/^['".,;:]*$/.test(piece));
        expect(pieces.length).toBeGreaterThan(0);
        for (const piece of pieces) {
          const at = text.indexOf(piece, from);
          expect({piece, found: at >= 0}).toEqual({piece, found: true});
          from = at + piece.length;
        }
      }
    },
  );

  it('es, jesus-birth-3: «CRISTO» literal de RVR1960, y el inciso del narrador fuera de las comillas', () => {
    const text = sceneText('es', 'jesus-birth-3');
    expect(quotes('es', text)[0]).toContain('CRISTO el Señor');
    expect(quotes('es', text)[0]).not.toContain('les dijo');
  });
});

/**
 * S196, carril D3 — `R9-726`: the correct answer of `david-goliath-q2` is the
 * literal of the verse the app ships (WEB in en, RVR1960 in es), the same
 * words the scene `david-goliath-4` quotes. Only the option's first letter is
 * lowered: it is capitalised because it opens the option.
 */
describe('R9-726 — Niños: la respuesta correcta de david-goliath-q2 dice lo mismo que el versículo y la escena', () => {
  type QuizTexts = Record<
    string,
    {quiz: Record<string, {options: string[]}>} | undefined
  >;
  const quizSpec = KIDS_STORIES.find(
    story => story.id === 'david-goliath',
  )?.quiz.find(q => q.id === 'david-goliath-q2');
  const options = (lang: Lang) =>
    (translations[lang].kids.stories as unknown as QuizTexts)['david-goliath']
      ?.quiz['david-goliath-q2']?.options ?? [];
  const lowerFirst = (text: string) =>
    text.charAt(0).toLowerCase() + text.slice(1);

  it('el quiz conserva 3 opciones en cada idioma y la correcta en la posición 1', () => {
    expect(quizSpec?.ref).toBe('1 Samuel/17/45');
    expect(quizSpec?.correctIndex).toBe(1);
    expect(options('en')).toHaveLength(3);
    expect(options('es')).toHaveLength(3);
  });

  it.each(['en', 'es'] as const)(
    '%s: la opción correcta es subcadena del versículo y de la cita de la escena',
    lang => {
      const answer = lowerFirst(options(lang)[quizSpec?.correctIndex ?? -1]);
      const verseText = straight(verse(lang, quizSpec?.ref ?? ''));
      expect({answer, inVerse: verseText.includes(answer)}).toEqual({
        answer,
        inVerse: true,
      });
      const sceneQuote = quotes(lang, sceneText(lang, 'david-goliath-4'))[0];
      expect({answer, inScene: sceneQuote.includes(answer)}).toEqual({
        answer,
        inScene: true,
      });
    },
  );
});
