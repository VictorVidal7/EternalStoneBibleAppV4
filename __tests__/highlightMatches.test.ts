import {highlightMatches} from '../src/lib/search/highlightMatches';

const joined = (text: string, query: string) =>
  highlightMatches(text, query)
    .map(s => s.text)
    .join('');

const highlighted = (text: string, query: string) =>
  highlightMatches(text, query)
    .filter(s => s.highlight)
    .map(s => s.text);

describe('highlightMatches', () => {
  it('returns the whole text unhighlighted for an empty query', () => {
    const segs = highlightMatches('For God so loved', '   ');
    expect(segs).toEqual([{text: 'For God so loved', highlight: false}]);
  });

  it('highlights a matched word and leaves the rest plain', () => {
    const segs = highlightMatches('For God so loved the world', 'God');
    expect(segs).toEqual([
      {text: 'For ', highlight: false},
      {text: 'God', highlight: true},
      {text: ' so loved the world', highlight: false},
    ]);
  });

  it('always reconstructs the original text verbatim (accents preserved)', () => {
    expect(joined('Porque de tal manera amó Dios', 'amo')).toBe(
      'Porque de tal manera amó Dios',
    );
  });

  it('is diacritic-insensitive but keeps the accents in the slice', () => {
    // query without accent highlights the accented occurrence...
    expect(highlighted('el Espíritu Santo', 'espiritu')).toEqual(['Espíritu']);
    // ...and the displayed text retains its accent.
    expect(joined('el Espíritu Santo', 'espiritu')).toBe('el Espíritu Santo');
  });

  it('highlights every query word and merges overlaps', () => {
    expect(highlighted('faith hope and love', 'faith love')).toEqual([
      'faith',
      'love',
    ]);
  });

  it('matches case-insensitively', () => {
    expect(highlighted('LOVE conquers all', 'love')).toEqual(['LOVE']);
  });

  it('returns the whole text plain when nothing matches', () => {
    expect(highlightMatches('grace and truth', 'xyz')).toEqual([
      {text: 'grace and truth', highlight: false},
    ]);
  });
});

// R9-431 — the highlight follows what the FTS search matched (sanitizeFtsQuery
// + the `unicode61` tokenizer): tokens cut at anything not a letter or number,
// whole-token matches, `word*` as a prefix, OR/AND/NOT as operators. The
// repro strings are the entry's (S117, measured on the real seed).
describe('highlightMatches follows the FTS search (R9-431)', () => {
  it("«God's» typed with the straight apostrophe lights the curly «God’s» of WEB", () => {
    expect(
      highlighted('For God’s love endures; the Lord’s mercy', "God's"),
    ).toEqual(['God’s']);
  });

  it('«love*» is a prefix search, as in the FTS', () => {
    expect(highlighted('he loved them; love never fails', 'love*')).toEqual([
      'loved',
      'love',
    ]);
    expect(highlighted('el amor y los amores', 'amor*')).toEqual([
      'amor',
      'amores',
    ]);
  });

  it('«OR» between two terms is an operator, not «or» inside other words', () => {
    expect(
      highlighted(
        'Por la fe, y ahora la esperanza; mayor es la gloria',
        'fe OR esperanza',
      ),
    ).toEqual(['fe', 'esperanza']);
    expect(
      highlighted(
        'For the Lord gives faith and hope in glory',
        'faith OR hope',
      ),
    ).toEqual(['faith', 'hope']);
  });

  it('a whole token, not a substring of a longer word', () => {
    expect(highlighted('la fe de los fieles; café', 'fe')).toEqual(['fe']);
  });

  it('«¿quién» lights «¿Quién» (the punctuation is a separator)', () => {
    expect(highlighted('¿Quién nos separará del amor?', '¿quién')).toEqual([
      'Quién',
    ]);
  });

  it('a quoted phrase lights its adjacent words as one span, and only adjacent', () => {
    expect(
      highlighted('Dios es amor; el amor de Dios', '"amor de Dios"'),
    ).toEqual(['amor de Dios']);
  });

  it('a hyphenated word lights as the phrase the FTS searched', () => {
    expect(highlighted('mansedumbre, self-control', 'self-control')).toEqual([
      'self-control',
    ]);
  });

  it('a bare lowercase «or», or an operator with no term on one side, is a word', () => {
    expect(highlighted('or else, for or against', 'or')).toEqual(['or', 'or']);
    expect(highlighted('NOT this, but not that', 'NOT')).toEqual([
      'NOT',
      'not',
    ]);
  });
});
