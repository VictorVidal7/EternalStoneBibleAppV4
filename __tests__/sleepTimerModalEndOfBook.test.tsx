/**
 * R9-573 (S180) — the real SleepTimerModal hides "End of book" when told to
 * (MiniAudioPlayer does so while a verse playlist is loaded: a list has no
 * book of its own). Every other option stays, in both languages.
 *
 * R9-635 (S195) — over a loaded list (a plan's day of several chapters,
 * favorites) "End of chapter" stops at the end of the LIST (the engine looks
 * at the last queue item, on purpose: R9-573). So the option and its status
 * are named for the list there, not for a chapter.
 */
import {render} from '@testing-library/react-native';
import {translations} from '../src/i18n/translations';
import type {SleepTimerState} from '../src/features/audio/types/audio';

let mockLanguage: 'es' | 'en' = 'es';
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: mockLanguage,
    t: require('../src/i18n/translations').translations[mockLanguage],
  }),
}));
jest.mock('../src/hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#123456'});
  return {useTheme: () => ({isDark: false, colors})};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));

import {SleepTimerModal} from '../src/features/audio/components/SleepTimerModal';

const idle: SleepTimerState = {
  isActive: false,
  remainingMinutes: 0,
  endTime: null,
  mode: null,
};
const endOfChapter: SleepTimerState = {
  isActive: true,
  remainingMinutes: 0,
  endTime: null,
  mode: 'end-of-chapter',
};

function renderModal(showEndOfBook?: boolean, currentTimer = idle) {
  return render(
    <SleepTimerModal
      visible
      onClose={jest.fn()}
      onSetTimer={jest.fn()}
      onSetEndOfChapter={jest.fn()}
      onSetEndOfBook={jest.fn()}
      onCancelTimer={jest.fn()}
      currentTimer={currentTimer}
      {...(showEndOfBook === undefined ? {} : {showEndOfBook})}
    />,
  );
}

describe.each(['es', 'en'] as const)('SleepTimerModal (%s)', language => {
  const tSleep = translations[language].audio.sleepTimer;
  beforeEach(() => {
    mockLanguage = language;
  });

  it('by default (a chapter) offers both "End of chapter" and "End of book"', () => {
    const screen = renderModal();
    expect(screen.queryByText(tSleep.endOfChapterTitle)).toBeTruthy();
    expect(screen.queryByText(tSleep.endOfBookTitle)).toBeTruthy();
    expect(screen.queryByText(tSleep.endOfListTitle)).toBeNull();
  });

  it('showEndOfBook={false} (a playlist) hides "End of book"; the stop option reads "End of the list"', () => {
    const screen = renderModal(false);
    expect(screen.queryByText(tSleep.endOfListTitle)).toBeTruthy();
    expect(screen.queryByText(tSleep.endOfListSubtitle)).toBeTruthy();
    expect(screen.queryByText(tSleep.endOfChapterTitle)).toBeNull();
    expect(screen.queryByText(tSleep.endOfBookTitle)).toBeNull();
    expect(screen.queryByText(tSleep.endOfBookSubtitle)).toBeNull();
  });

  it('R9-635 — the armed mode reads "end of the list" over a list, "end of the chapter" over a chapter', () => {
    const overList = renderModal(false, endOfChapter);
    expect(overList.queryByText(tSleep.endOfListStatus)).toBeTruthy();
    expect(overList.queryByText(tSleep.endOfChapterStatus)).toBeNull();
    overList.unmount();

    const overChapter = renderModal(true, endOfChapter);
    expect(overChapter.queryByText(tSleep.endOfChapterStatus)).toBeTruthy();
    expect(overChapter.queryByText(tSleep.endOfListStatus)).toBeNull();
  });

  it('R9-635 — an "end of book" armed on a chapter reads "end of the list" once a list is loaded (where the engine stops it)', () => {
    const endOfBook: SleepTimerState = {...endOfChapter, mode: 'end-of-book'};
    const overList = renderModal(false, endOfBook);
    expect(overList.queryByText(tSleep.endOfListStatus)).toBeTruthy();
    expect(overList.queryByText(tSleep.endOfBookStatus)).toBeNull();
    overList.unmount();

    const overChapter = renderModal(true, endOfBook);
    expect(overChapter.queryByText(tSleep.endOfBookStatus)).toBeTruthy();
  });
});
