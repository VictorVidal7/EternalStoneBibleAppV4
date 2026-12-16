/**
 * R9-945 (S232) — the verse note sheet and the note cap of the Firestore
 * rules (`NOTE_MAX_CHARS`, 200 000 UTF-16 units). A note over it would be
 * refused by the rules, retried and dropped by the sync queue.
 *
 * - A draft over the cap holds «Guardar» and the reference chips (which save
 *   first), and the sheet says the cap.
 * - A stored note ALREADY over the cap (from before the rules, or another
 *   device) opens whole (no `maxLength`: on Android its LengthFilter can cut
 *   a longer value as it is shown, and «Guardar» would write the cut text),
 *   can be shortened and saved, and deleted. Only growing it is held.
 */
import {render, fireEvent} from '@testing-library/react-native';
import {TextInput} from 'react-native';
import {NoteEditorModal} from '../src/components/reading/NoteEditorModal';
import {translations} from '../src/i18n/translations';
import {NOTE_MAX_CHARS, capNotice} from '../src/lib/limits/syncedFieldCaps';

const mockColors = {
  overlay: 'rgba(0,0,0,0.5)',
  cardSolid: '#111111',
  border: '#222222',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
  surfaceVariant: '#1a1a1a',
  primary: '#6366f1',
  success: '#22c55e',
  error: '#ef4444',
  onPrimary: '#ffffff',
};

// eslint-disable-next-line no-var
var mockLanguage: 'es' | 'en' = 'es';
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: mockLanguage,
    t: require('../src/i18n/translations').translations[mockLanguage],
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({useRouter: () => mockRouter}));
jest.mock('../src/components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));

const n = translations.es.notes;

/** A note of exactly `len` characters that cites Romanos 8:28 (a chip). */
const noteOf = (len: number) => {
  const head = 'Ver Romanos 8:28. ';
  return head + 'a'.repeat(len - head.length);
};

const props = (
  over: Partial<React.ComponentProps<typeof NoteEditorModal>>,
) => ({
  visible: true,
  verseReference: 'Juan 3:16',
  verseText: 'Porque de tal manera amó Dios al mundo...',
  value: '',
  onChangeText: jest.fn(),
  onSave: jest.fn(),
  onClose: jest.fn(),
  ...over,
});

const tooLong = (count: number, lang: 'es' | 'en' = 'es') =>
  capNotice(
    translations[lang].notes.tooLong,
    {count, max: NOTE_MAX_CHARS},
    lang,
  );
const keptNotice = (count: number) =>
  capNotice(n.overCapKept, {count, max: NOTE_MAX_CHARS}, 'es');

beforeEach(() => {
  jest.clearAllMocks();
  mockLanguage = 'es';
});

describe('a new note and the cap', () => {
  it('control: exactly at the cap, no notice and «Guardar» saves', () => {
    const p = props({value: noteOf(NOTE_MAX_CHARS)});
    const r = render(<NoteEditorModal {...p} />);
    expect(r.queryByText(tooLong(NOTE_MAX_CHARS))).toBeNull();
    fireEvent.press(r.getByText(n.saveNote));
    expect(p.onSave).toHaveBeenCalledTimes(1);
  });

  it('one over: the notice says the cap, «Guardar» and the chip write nothing', () => {
    const p = props({value: noteOf(NOTE_MAX_CHARS + 1)});
    const r = render(<NoteEditorModal {...p} />);
    expect(r.getByText(tooLong(NOTE_MAX_CHARS + 1))).toBeTruthy();
    expect(r.getByText(tooLong(NOTE_MAX_CHARS + 1)).props.children).toContain(
      '200 000',
    );

    fireEvent.press(r.getByText(n.saveNote));
    expect(p.onSave).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();

    // The chip saves first: held too, or the draft would be dropped.
    fireEvent.press(r.getByText('Romanos 8:28'));
    expect(p.onSave).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('spaces at the end do not count: what is saved is trimmed', () => {
    const p = props({value: noteOf(NOTE_MAX_CHARS) + '   '});
    const r = render(<NoteEditorModal {...p} />);
    fireEvent.press(r.getByText(n.saveNote));
    expect(p.onSave).toHaveBeenCalledTimes(1);
  });

  it('in English the notice says 200,000', () => {
    mockLanguage = 'en';
    const r = render(
      <NoteEditorModal {...props({value: noteOf(NOTE_MAX_CHARS + 5)})} />,
    );
    const notice = r.getByText(tooLong(NOTE_MAX_CHARS + 5, 'en'));
    expect(notice.props.children).toContain('200,000');
  });
});

describe('a stored note already over the cap', () => {
  const STORED = noteOf(NOTE_MAX_CHARS + 1000);

  it('opens whole: the field gets every character and no maxLength', () => {
    const r = render(
      <NoteEditorModal {...props({value: STORED, initialValue: STORED})} />,
    );
    const input = r.UNSAFE_getByType(TextInput);
    expect(input.props.maxLength).toBeUndefined();
    expect(input.props.value).toHaveLength(STORED.length);
    expect(input.props.value).toBe(STORED);
    // Says it is over, without calling it unsaveable.
    expect(r.getByText(keptNotice(STORED.length))).toBeTruthy();
    expect(r.queryByText(tooLong(STORED.length))).toBeNull();
  });

  it('shortened (still over the cap): «Guardar» saves', () => {
    const shorter = STORED.slice(0, -10);
    const p = props({value: shorter, initialValue: STORED});
    const r = render(<NoteEditorModal {...p} />);
    expect(r.getByText(keptNotice(shorter.length))).toBeTruthy();
    fireEvent.press(r.getByText(n.saveNote));
    expect(p.onSave).toHaveBeenCalledTimes(1);
  });

  it('made longer: held, with the notice', () => {
    const longer = STORED + ' más';
    const p = props({value: longer, initialValue: STORED});
    const r = render(<NoteEditorModal {...p} />);
    expect(r.getByText(tooLong(longer.length))).toBeTruthy();
    fireEvent.press(r.getByText(n.saveNote));
    expect(p.onSave).not.toHaveBeenCalled();
  });

  it('control: it can be deleted', () => {
    const onDelete = jest.fn();
    const r = render(
      <NoteEditorModal
        {...props({value: STORED, initialValue: STORED, onDelete})}
      />,
    );
    fireEvent.press(r.getByLabelText(n.deleteNote));
    fireEvent.press(r.getByText(translations.es.delete));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
