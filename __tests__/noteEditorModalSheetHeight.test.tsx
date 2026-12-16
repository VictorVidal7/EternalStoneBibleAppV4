/**
 * R9-953 (S234) — the verse note sheet with a note longer than the screen.
 * Measured on the emulator (S233, capturas c1-teclado / c1-sin-teclado):
 * with 199 990 characters the sheet grew with the text and left its title,
 * the X, the cap notice and «Guardar» off the screen, so a long note could
 * not be saved. Now the sheet has a height cap, the passage, the note and
 * the chips sit in one body that scrolls under it, the note field has a
 * height limit of its own and scrolls its text, and the ends never move. The layout itself is not measured here (see
 * helpers/sheetHeight.ts for what is read instead).
 *
 * Lo REAL: the sheet. Lo sustituido: theme, language, version, router,
 * haptics, icons, the share-image modal.
 */
import {render, screen} from '@testing-library/react-native';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {translations} from '../src/i18n/translations';
import {NOTE_MAX_CHARS, capNotice} from '../src/lib/limits/syncedFieldCaps';
import {
  hugsShortContent,
  rightAbove,
  scrollsItsOwnText,
  sheetReport,
  tapsWithKeyboardUp,
} from './helpers/sheetHeight';

const mockColors = new Proxy({}, {get: () => '#123456'});
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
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
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
// R9-159 — one stable router object, not a new one per call.
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({useRouter: () => mockRouter}));
jest.mock('../src/components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));

const t = translations.es;

/** A note of `len` characters, one line per row, citing a few verses. */
const longNote = (len: number) => {
  const line = 'Linea de una nota de prueba, ver Romanos 8:28 y Salmos 23:1.\n';
  return line.repeat(Math.ceil(len / line.length)).slice(0, len);
};
const longPassage = Array.from(
  {length: 30},
  (_, i) => `${i + 1} En el principio era el Verbo.`,
).join(' ');

const renderSheet = (value: string, verseText = 'Porque de tal manera...') =>
  render(
    <NoteEditorModal
      visible
      verseReference="Juan 3:16"
      verseText={verseText}
      value={value}
      initialValue=""
      onChangeText={jest.fn()}
      onSave={jest.fn()}
      onClose={jest.fn()}
      onDelete={jest.fn()}
    />,
  );

const ends = (count: number) => ({
  title: screen.getByText('Juan 3:16'),
  close: screen.getByLabelText(t.close),
  save: screen.getByText(t.notes.saveNote),
  capNotice: screen.getByText(
    capNotice(t.notes.tooLong, {count, max: NOTE_MAX_CHARS}, 'es'),
  ),
});
const STAYS = 'capped, does not scroll, stays in view';
const SCROLLS = 'capped, scrolls inside, can leave the view';

it('a note over the cap: the title, the X, the notice and «Guardar» stay; the note scrolls in its field', () => {
  const note = longNote(NOTE_MAX_CHARS + 10);
  renderSheet(note, longPassage);
  expect(
    sheetReport({
      ...ends(note.trim().length),
      note: screen.getByPlaceholderText(t.notes.placeholder),
      passage: screen.getByText(`"${longPassage}"`),
      chip: screen.getAllByLabelText(/Romanos 8:28/)[0],
    }),
  ).toEqual({
    title: STAYS,
    close: STAYS,
    capNotice: STAYS,
    save: STAYS,
    note: SCROLLS,
    passage: SCROLLS,
    chip: SCROLLS,
  });
  // The notice says why «Guardar» is held: right above it, not above the
  // chips, which scroll.
  const {capNotice: notice, save} = ends(note.trim().length);
  expect(rightAbove(notice, save)).toBe(true);
  // The field does not grow as tall as the note: past its limit it scrolls
  // its own text, so the passage and the chips stay a short scroll away.
  expect(
    scrollsItsOwnText(screen.getByPlaceholderText(t.notes.placeholder)),
  ).toBe(true);
  // The sheet opens with the keyboard up (the field autofocuses): one tap
  // on a chip in the body still jumps, as before the body scrolled.
  expect(tapsWithKeyboardUp(screen.getAllByLabelText(/Romanos 8:28/)[0])).toBe(
    true,
  );
});

it('a short note: the sheet is not stretched to its cap', () => {
  renderSheet('Una nota corta, ver Romanos 8:28.');
  const note = screen.getByPlaceholderText(t.notes.placeholder);
  const chip = screen.getAllByLabelText(/Romanos 8:28/)[0];
  const passage = screen.getByText('"Porque de tal manera..."');
  expect([note, chip, passage].map(hugsShortContent)).toEqual([
    true,
    true,
    true,
  ]);
});
