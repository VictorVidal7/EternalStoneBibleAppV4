/**
 * 📱 WIDGET TASK HANDLER
 *
 * Feeds the in-app preview of the home-screen "Verse of the Day" widget with
 * the same calendar-deterministic verse the Home screen shows. The progress
 * and mission data providers were retired in Sprint 91 along with their
 * demo-only widget previews (no native counterpart existed for them).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import * as Localization from 'expo-localization';
import bibleDB from '../lib/database';
import {getDailyVerseRef} from '../constants/daily-verses';

/**
 * R9-451: the preview looks like the REAL home-screen widget
 * (plugins/widget-files/VerseWidgetProvider.kt), which follows the PHONE's
 * language on purpose: "es" → RVR1960, anything else → WEB. It used to show
 * RVR1960 in Spanish to everyone. Text, reference and version label always
 * come from the same version.
 */
function widgetLanguage(): 'es' | 'en' {
  try {
    return Localization.getLocales()[0]?.languageCode === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

export interface VerseWidgetData {
  verse: string;
  reference: string;
  book: string;
  chapter: number;
  verseNumber: number;
  translation: string;
  theme: 'light' | 'dark';
}

class WidgetTaskHandler {
  private initialized = false;

  async initialize() {
    if (!this.initialized) {
      // Reuse the app's shared database instance.
      await bibleDB.initialize();
      this.initialized = true;
    }
  }

  /**
   * Today's verse for the widget preview — the same curated,
   * calendar-deterministic verse the Home screen shows (getDailyVerseRef),
   * so the widget and the app never disagree on "today's verse".
   */
  async getVerseOfTheDay(): Promise<VerseWidgetData> {
    const language = widgetLanguage();
    const version = language === 'es' ? 'RVR1960' : 'WEB';
    try {
      await this.initialize();

      const ref = getDailyVerseRef();
      const verse = await bibleDB.getVerse(
        ref.book,
        ref.chapter,
        ref.verse,
        version,
      );

      if (!verse) {
        return FALLBACK_VERSE[language];
      }

      // `verse.book` is the row's book_name, already in the version's
      // language («1 Pedro» / «1 Peter»), like the native widget's reference.
      return {
        verse: verse.text,
        reference: `${verse.book} ${verse.chapter}:${verse.verse}`,
        book: verse.book,
        chapter: verse.chapter,
        verseNumber: verse.verse,
        translation: version,
        theme: 'light',
      };
    } catch (error) {
      console.error('Error loading verse widget:', error);
      return FALLBACK_VERSE[language];
    }
  }
}

/**
 * Shown if the curated daily ref can't be resolved (e.g. DB not ready): John
 * 3:16 whole, in the same version the preview would have used.
 */
const FALLBACK_VERSE: Record<'es' | 'en', VerseWidgetData> = {
  es: {
    verse:
      'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.',
    reference: 'Juan 3:16',
    book: 'Juan',
    chapter: 3,
    verseNumber: 16,
    translation: 'RVR1960',
    theme: 'light',
  },
  en: {
    verse:
      'For God so loved the world, that he gave his only born Son, that whoever believes in him should not perish, but have eternal life.',
    reference: 'John 3:16',
    book: 'John',
    chapter: 3,
    verseNumber: 16,
    translation: 'WEB',
    theme: 'light',
  },
};

// Singleton instance
export const widgetTaskHandler = new WidgetTaskHandler();
