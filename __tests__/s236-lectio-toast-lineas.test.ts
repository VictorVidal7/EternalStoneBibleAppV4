/**
 * S236 — the lectio toast of Duet D9-1 (`lectio.noteFullForPrayer`, see
 * R9-945 in BUGS.md) came out CUT on the device: measured in S235 (AVD-A,
 * `Pixel_9_Pro`, Spanish, `DOCS/REVIEW_2026-09/_scratch/S235-avd-A/l5-toast.png`)
 * it fills the 6 lines of `DEFAULT_MESSAGE_LINES` and loses
 * «…y vuel[ve a intentarlo.]». The cap is shared by every toast, so the
 * message got shorter instead.
 *
 * Jest has no text metrics, so this wraps the message with a greedy word-wrap
 * in characters per line. 34 is calibrated on the device: with it the model
 * breaks the old message exactly where the AVD broke the first 5 lines (the
 * test below checks that). The requirement is judged at 30 (about 12 % less:
 * room for a larger font or wider glyphs), in every language with the key.
 */
import {translations} from '../src/i18n/translations';
import {capNotice, NOTE_MAX_CHARS} from '../src/lib/limits/syncedFieldCaps';
import {DEFAULT_MESSAGE_LINES} from '../src/components/Toast';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-blur', () => ({BlurView: () => null}));

/** Greedy word-wrap; only an ordinary space breaks (`formatCapCount` puts a
 * U+00A0 in a Spanish count, so «199 939» stays whole, as on the device). */
function wrap(text: string, perLine: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && next.length > perLine) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

const DEVICE_PER_LINE = 34;
const SAFE_PER_LINE = 30;

describe('S236 — the lectio «note full» toast fits its toast', () => {
  it('calibration: at 34 per line the model breaks the measured message where the AVD did', () => {
    // The message of the S235 measurement (count 200 051, room 199 939).
    const measured =
      'La nota de este versículo es demasiado larga para añadirle tu oración: con ella tendría 200\u00a0051 caracteres y el máximo es 200\u00a0000. Acorta la nota del versículo a 199\u00a0939 caracteres o menos y vuelve a intentarlo.';
    const lines = wrap(measured, DEVICE_PER_LINE);
    // informe-A.md §3: the 5 full lines seen on the device.
    expect(lines.slice(0, 5)).toEqual([
      'La nota de este versículo es',
      'demasiado larga para añadirle tu',
      'oración: con ella tendría 200\u00a0051',
      'caracteres y el máximo es 200\u00a0000.',
      'Acorta la nota del versículo a',
    ]);
    // And it does not fit in 6, as on the device.
    expect(lines.length).toBeGreaterThan(DEFAULT_MESSAGE_LINES);
  });

  const languages = Object.keys(translations) as (keyof typeof translations)[];

  it.each(languages)(
    '%s: the whole message, with the number to shorten to, fits in the toast',
    language => {
      const template = translations[language].lectio.noteFullForPrayer;
      // The widest numbers it can carry: a room of six digits, a count over
      // the cap (S235 measured 200 051).
      const room = NOTE_MAX_CHARS - 1;
      const message = capNotice(
        template,
        {count: NOTE_MAX_CHARS + 99_999, max: NOTE_MAX_CHARS, room},
        language,
      );
      expect(message).not.toMatch(/\{\{/);
      expect(message).toContain(capNotice('{{max}}', {max: room}, language));
      // What would fall past the cap (empty = all of it shows). On a failure
      // the lines that would be cut are the diff.
      expect(
        wrap(message, DEVICE_PER_LINE).slice(DEFAULT_MESSAGE_LINES),
      ).toEqual([]);
      expect(wrap(message, SAFE_PER_LINE).slice(DEFAULT_MESSAGE_LINES)).toEqual(
        [],
      );
    },
  );
});
