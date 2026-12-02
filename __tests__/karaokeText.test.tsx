/**
 * Sprint 76 — KaraokeText: word-by-word highlight in the NORMAL reader.
 *
 * The pure span math (tokenizeForKaraoke / activeTokenIndex) is covered by
 * karaoke.test.ts; these tests pin the component contract — subscribe only
 * while active, ignore other verses' boundaries, re-render just this node per
 * word, and fall back to children until a boundary arrives.
 */
import {Text} from 'react-native';
import {render, act} from '@testing-library/react-native';
import {KaraokeText} from '../src/features/audio/components/KaraokeText';
import type {SpeechBoundary} from '../src/features/audio/types/audio';

// Fan-out double for the provider: capture subscribers, push boundaries.
const mockListeners = new Set<(b: SpeechBoundary) => void>();
jest.mock('../src/features/audio/context/AudioPlayerContext', () => ({
  useAudioPlayer: () => ({
    subscribeToBoundary: (cb: (b: SpeechBoundary) => void) => {
      mockListeners.add(cb);
      return () => mockListeners.delete(cb);
    },
  }),
}));

const emitBoundary = (boundary: SpeechBoundary) => {
  act(() => {
    mockListeners.forEach(cb => cb(boundary));
  });
};

const VERSE = 'Jehová es mi pastor; nada me faltará.';
const WORD_STYLE = {fontWeight: '700'} as const;

const renderKaraoke = (active: boolean) =>
  render(
    <Text>
      <KaraokeText
        text={VERSE}
        verseIndex={3}
        active={active}
        wordStyle={WORD_STYLE}>
        {VERSE}
      </KaraokeText>
    </Text>,
  );

afterEach(() => mockListeners.clear());

describe('KaraokeText', () => {
  it('renders the fallback children until a boundary arrives', () => {
    const screen = renderKaraoke(true);
    expect(screen.getByText(VERSE)).toBeTruthy();
  });

  it('does not subscribe while inactive', () => {
    renderKaraoke(false);
    expect(mockListeners.size).toBe(0);
  });

  it('lights the word at the boundary, splitting the verse into runs', () => {
    const screen = renderKaraoke(true);
    expect(mockListeners.size).toBe(1);

    // "pastor;" starts at char 13. The lit word becomes its own styled run
    // (the wrapping Text still composes the full verse around it).
    emitBoundary({verseIndex: 3, charIndex: 13, charLength: 6});

    expect(screen.getByText('pastor;')).toBeTruthy();
  });

  it("ignores boundaries for OTHER verses' engine indices", () => {
    const screen = renderKaraoke(true);

    emitBoundary({verseIndex: 9, charIndex: 13, charLength: 6});

    expect(screen.getByText(VERSE)).toBeTruthy();
    expect(screen.queryByText('pastor;')).toBeNull();
  });

  it('drops the highlight (and subscription) when deactivated', () => {
    const screen = renderKaraoke(true);
    emitBoundary({verseIndex: 3, charIndex: 13, charLength: 6});
    expect(screen.getByText('pastor;')).toBeTruthy();

    screen.rerender(
      <Text>
        <KaraokeText
          text={VERSE}
          verseIndex={3}
          active={false}
          wordStyle={WORD_STYLE}>
          {VERSE}
        </KaraokeText>
      </Text>,
    );

    expect(screen.getByText(VERSE)).toBeTruthy();
    expect(mockListeners.size).toBe(0);
  });

  it('advances the lit word as later boundaries arrive', () => {
    const screen = renderKaraoke(true);

    emitBoundary({verseIndex: 3, charIndex: 0, charLength: 6});
    expect(screen.getByText('Jehová')).toBeTruthy();

    // "faltará." ends the verse (starts at char 29).
    emitBoundary({verseIndex: 3, charIndex: 29, charLength: 7});
    expect(screen.getByText('faltará.')).toBeTruthy();
    expect(screen.queryByText('Jehová')).toBeNull();
  });
});

// R9-794 — with a word lit, the red-letter spans stay red (the reader passes
// the same spans its body paints) around the lit word, which keeps the
// inherited text ink (red on its tint fell under 4.5:1 on 24 of the 40 reading
// surfaces). Span edges can fall inside a word (after an opening «, before a
// closing »,): the cut is the span's, not the word's.
describe('KaraokeText — red-letter spans with a word lit (R9-794)', () => {
  const SAID = 'Y dijo: «Yo soy el camino», y calló.';
  const RED = {color: '#aa0000'} as const;
  type Node = {
    type: unknown;
    props: {style?: unknown};
    children: (Node | string)[];
    findAll: (p: (n: Node) => boolean) => Node[];
  };
  const flat = (n: Node | string): string =>
    typeof n === 'string' ? n : n.children.map(flat).join('');

  function lit(spans: [number, number][], charIndex: number) {
    const screen = render(
      <Text>
        <KaraokeText
          text={SAID}
          verseIndex={3}
          active
          wordStyle={WORD_STYLE}
          redLetterSpans={spans}
          redLetterStyle={RED}>
          {SAID}
        </KaraokeText>
      </Text>,
    );
    emitBoundary({verseIndex: 3, charIndex, charLength: 2});
    const root = screen.UNSAFE_root as unknown as Node;
    const hosts = root.findAll(n => n.type === 'Text');
    const outer = hosts[0];
    return {
      all: flat(outer),
      red: hosts.filter(n => n.props.style === RED).map(flat),
      word: flat(hosts.find(n => n.props.style === WORD_STYLE)!),
      wordRed: hosts
        .find(n => n.props.style === WORD_STYLE)!
        .findAll(n => n.type === 'Text' && n.props.style === RED)
        .map(flat),
    };
  }
  const open = SAID.indexOf('«');
  const close = SAID.indexOf('»');

  it('a word outside the span lit: the span stays red, the text whole', () => {
    const out = lit([[open, close + 1]], 0);
    expect(out.word).toBe('Y');
    expect(out.red).toEqual(['«Yo soy el camino»']);
    expect(out.wordRed).toEqual([]);
    expect(out.all).toBe(SAID);
  });

  it('the first word of the span lit («Yo): the rest red, the lit word in the text ink', () => {
    const out = lit([[open, close + 1]], open);
    expect(out.word).toBe('«Yo');
    expect(out.wordRed).toEqual([]);
    expect(out.red).toEqual([' soy el camino»']);
    expect(out.all).toBe(SAID);
  });

  it('a word inside the span lit (soy): red on both sides of it', () => {
    const out = lit([[open, close + 1]], SAID.indexOf('soy'));
    expect(out.word).toBe('soy');
    expect(out.wordRed).toEqual([]);
    expect(out.red).toEqual(['«Yo ', ' el camino»']);
    expect(out.all).toBe(SAID);
  });

  it('a span that starts after the opening « and ends before »,: cut where the span is', () => {
    const spans: [number, number][] = [[open + 1, close]];
    const second = lit(spans, SAID.indexOf('soy'));
    expect(second.red).toEqual(['Yo ', ' el camino']);
    expect(second.all).toBe(SAID);

    mockListeners.clear();
    const first = lit(spans, open);
    expect(first.word).toBe('«Yo');
    expect(first.wordRed).toEqual([]);
    expect(first.red).toEqual([' soy el camino']);
    expect(first.all).toBe(SAID);

    mockListeners.clear();
    const last = lit(spans, SAID.indexOf('camino'));
    expect(last.word).toBe('camino»,');
    expect(last.wordRed).toEqual([]);
    expect(last.red).toEqual(['Yo soy el ']);
    expect(last.all).toBe(SAID);
  });

  it('two spans: each stays red, nothing between them', () => {
    const y = SAID.lastIndexOf('y calló');
    const out = lit(
      [
        [0, 1],
        [y, SAID.length],
      ],
      SAID.indexOf('soy'),
    );
    expect(out.word).toBe('soy');
    expect(out.red).toEqual(['Y', 'y calló.']);
    expect(out.all).toBe(SAID);
  });

  it('no spans: the three plain runs as before', () => {
    const out = lit([], SAID.indexOf('soy'));
    expect(out.word).toBe('soy');
    expect(out.red).toEqual([]);
    expect(out.all).toBe(SAID);
  });
});
