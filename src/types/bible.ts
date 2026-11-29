export interface BibleVerse {
  id: number;
  book: string;
  bookNumber: number;
  chapter: number;
  verse: number;
  text: string;
  version: string;
}

export interface BibleBook {
  id: number;
  name: string;
  nameEn: string;
  testament: 'old' | 'new';
  chapters: number;
  abbr: string;
  abbrEn: string;
}

export interface BibleChapter {
  book: string;
  chapter: number;
  verses: BibleVerse[];
}

export interface Note {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  /**
   * R9-56 — the version `text` was quoted from (a `BIBLE_VERSIONS` id), and
   * the last verse of the quote when it is a run of two or more. `null` (or
   * absent) is «not known»: a note written before these existed whose text
   * matches no installed version. Nothing guesses it.
   */
  version?: string | null;
  verseEnd?: number | null;
}

export interface ReadingProgress {
  book: string;
  chapter: number;
  verse: number;
  timestamp: string;
}

export interface BibleVersion {
  id: string;
  name: string;
  abbreviation: string;
  language: string;
  year?: string;
  /**
   * Whether this version ships inside the app (its verses are in the seeded DB).
   * Bundled versions are ALWAYS available; non-bundled ones (translation packs)
   * become available only once downloaded + imported (translation-packs feature).
   */
  bundled?: boolean;
}
