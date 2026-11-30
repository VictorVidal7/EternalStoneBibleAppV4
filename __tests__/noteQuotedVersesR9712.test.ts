/**
 * R9-712 — `quotedVerseNumbers`: the verses a note's quote holds, read from
 * the `N. ` prefixes the reader writes, only when they are certain and agree
 * with the row (`verse`, `verseEnd`). Anything else: `null` (the Notes tab
 * then shows what the row's fields say, as before).
 */
import {quotedVerseNumbers} from '../src/lib/notes/noteCard';

const V16 = 'Porque de tal manera amó Dios al mundo…';
const V17 = 'Porque no envió Dios a su Hijo al mundo…';
const V18 = 'El que en él cree, no es condenado…';

describe('quotedVerseNumbers — what the reader stores', () => {
  it('a selection with a gap (16 and 18, no verseEnd): [16, 18]', () => {
    expect(quotedVerseNumbers(`16. ${V16}\n18. ${V18}`, 16, null)).toEqual([
      16, 18,
    ]);
  });

  it('a run (16-18, verseEnd 18): [16, 17, 18]', () => {
    expect(
      quotedVerseNumbers(`16. ${V16}\n17. ${V17}\n18. ${V18}`, 16, 18),
    ).toEqual([16, 17, 18]);
  });

  it('one verse with its prefix: [16]', () => {
    expect(quotedVerseNumbers(`16. ${V16}`, 16, null)).toEqual([16]);
    expect(quotedVerseNumbers(`16. ${V16}`, 16)).toEqual([16]);
  });

  it('a verse whose text starts with a number: only the prefix counts', () => {
    expect(
      quotedVerseNumbers('1. 1 Habló Jehová a Moisés\n3. 3 de veinte años', 1),
    ).toEqual([1, 3]);
  });

  it('gaps and runs mixed (1, 3-4): [1, 3, 4]', () => {
    expect(quotedVerseNumbers('1. a\n3. b\n4. c', 1, null)).toEqual([1, 3, 4]);
  });
});

describe('quotedVerseNumbers — not certain: null', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
  ])('a %s quote', (_w, quote) => {
    expect(quotedVerseNumbers(quote, 16, null)).toBeNull();
  });

  it('a quote with no prefixes (lectio, the reader of old)', () => {
    expect(quotedVerseNumbers(V16, 16, null)).toBeNull();
  });

  it('a line without a prefix (a stray break, a fold)', () => {
    expect(quotedVerseNumbers(`16. ${V16}\n${V18}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n\n18. ${V18}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n`, 16, null)).toBeNull();
  });

  it('the first number is not the row’s verse', () => {
    expect(quotedVerseNumbers(`17. ${V17}\n18. ${V18}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`18. ${V18}`, 16, null)).toBeNull();
  });

  it('numbers that do not go up', () => {
    expect(quotedVerseNumbers(`16. ${V16}\n16. ${V16}`, 16, null)).toBeNull();
    expect(
      quotedVerseNumbers(`16. ${V16}\n18. ${V18}\n17. ${V17}`, 16, null),
    ).toBeNull();
  });

  it('a verseEnd the quote does not end on, or a gap under a verseEnd', () => {
    expect(quotedVerseNumbers(`16. ${V16}`, 16, 18)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n17. ${V17}`, 16, 18)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n18. ${V18}`, 16, 18)).toBeNull();
  });

  it('a run with no verseEnd (a note from before R9-56): as before', () => {
    expect(
      quotedVerseNumbers(`16. ${V16}\n17. ${V17}\n18. ${V18}`, 16, null),
    ).toBeNull();
  });
});

/**
 * Reviewer L: a verse number counts only at the very start of a line. A
 * `N. ` inside a verse's text — in the middle of its line, or on a line the
 * verse's own text broke onto — is not another verse; counting it would put
 * on the Notes tab a reference the note does not have.
 */
describe('quotedVerseNumbers — only a number at the start of a line', () => {
  it('a «N. » in the middle of a verse’s text is not another verse', () => {
    const inner = 'Y dijo: en el año 18. de su reinado…';
    expect(quotedVerseNumbers(`16. ${inner}`, 16, null)).toEqual([16]);
    // The same text broken onto a second line: that line has no prefix of
    // its own, so nothing is certain — never [16, 18].
    expect(
      quotedVerseNumbers('16. Y dijo:\nen el año 18. de su reinado…', 16, null),
    ).toBeNull();
  });

  it('two lines of their own and a «N. » inside: only the two at the start', () => {
    expect(
      quotedVerseNumbers(`16. ${V16}\n18. en el año 20. de su reinado`, 16),
    ).toEqual([16, 18]);
    // The second verse's text breaks, and the break holds a «20. »: null,
    // never [16, 18, 20].
    expect(
      quotedVerseNumbers(
        `16. ${V16}\n18. Y dijo:\nen el año 20. de su reinado`,
        16,
        null,
      ),
    ).toBeNull();
    // Under a verseEnd the inner number would even fill the run 16-18.
    expect(
      quotedVerseNumbers(
        `16. ${V16}\n17. Y dijo:\nen el año 18. ${V18}`,
        16,
        18,
      ),
    ).toBeNull();
  });

  it('a number after spaces or a quote mark is not a prefix: null (as today)', () => {
    expect(quotedVerseNumbers(` 16. ${V16}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`  16. ${V16}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`«16. ${V16}»`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`"16. ${V16}"`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n 18. ${V18}`, 16, null)).toBeNull();
    expect(quotedVerseNumbers(`16. ${V16}\n«18. ${V18}`, 16, null)).toBeNull();
  });
});
