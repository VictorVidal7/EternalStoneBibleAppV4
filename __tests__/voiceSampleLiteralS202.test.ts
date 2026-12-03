/**
 * S202, carril dC7 — `R9-801` (provisional): la muestra de voz del selector
 * (`useVoices().previewVoice` sin texto) lee el comienzo de Juan 3:16. Es una
 * cita: tiene que ser el literal de la versión que la app trae, RVR1960 (es)
 * o WEB (en). Decía «amo Dios» (RVR1960: «amó Dios»). El versículo sale de la
 * base real (`assets/bible-seed.db`), no de la prueba.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';
import {renderHook, act, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';

import {useVoices} from '../src/features/audio/hooks/useVoices';
import type {VoiceInfo} from '../src/features/audio/types/audio';

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));

const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => seed.close());

const john316 = (version: 'RVR1960' | 'WEB') =>
  (
    seed
      .prepare(
        'SELECT text FROM verses WHERE version = ? AND book_id = 43 AND chapter = 3 AND verse = 16',
      )
      .get(version) as {text: string}
  ).text;

const voice = (language: string): VoiceInfo => ({
  identifier: `voice-${language}`,
  name: `Voice ${language}`,
  language,
  quality: 'Default',
  isNetworkRequired: false,
});

describe('R9-801 — la muestra de voz es el literal de Juan 3:16 (RVR1960 / WEB)', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['es-MX', 'RVR1960'],
    ['en-US', 'WEB'],
  ] as const)(
    '%s: lo que se lee es subcadena exacta de %s, de palabras enteras',
    async (lang, version) => {
      const {result} = renderHook(() => useVoices());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await act(async () => {
        await result.current.previewVoice(voice(lang));
      });
      const spoken = (Speech.speak as jest.Mock).mock.calls[0][0] as string;
      expect(spoken.length).toBeGreaterThan(15);
      const text = john316(version);
      const at = text.indexOf(spoken);
      expect([spoken, at >= 0]).toEqual([spoken, true]);
      // revC (S202, V1): «…al mund» no vale; empieza y termina en límite de
      // palabra del versículo (la letra de al lado, en la base, no es letra).
      const isLetter = (ch: string | undefined) =>
        ch !== undefined && /\p{L}/u.test(ch);
      expect([
        spoken,
        isLetter(text[at - 1]),
        isLetter(text[at + spoken.length]),
      ]).toEqual([spoken, false, false]);
    },
  );
});
