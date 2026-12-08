/**
 * AudioQueueSheet (Sprint 75 — the listening queue).
 *
 * A bottom sheet listing the chapters continuous playback (∞, Sprint 72) will
 * roll through next — the "session" made visible, Spotify-queue style. Opened
 * from the expanded player's "∞ Up next" row; only meaningful while continuous
 * playback is on (the entry point hides otherwise).
 *
 * Shows the chapter playing NOW (with its live verse counter) and the next
 * {@link AUDIO_QUEUE_LENGTH} chapters via the pure `upcomingChapters` walker.
 * Tapping an upcoming chapter JUMPS the session there — the same
 * `getChapter → toAudioVerses → loadChapter → play` orchestration the
 * AudioChapterAdvancer runs on a natural boundary crossing, so jumping behaves
 * exactly like the session arriving there on its own.
 *
 * Mirrors SleepTimerModal's sheet idiom (overlay Pressable + focus trap).
 *
 * Para la gloria de Dios - Eternal Stone Bible App
 */

import React, {useEffect, useState} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Pressable,
  AccessibilityInfo,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {haptics} from '@lib/haptics';
import bibleDB, {chapterCountKey} from '@lib/database';
import {logger} from '@lib/utils/logger';
import {useTheme} from '../../../hooks/useTheme';
import {useLanguage} from '../../../hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {staticColors} from '../../../styles/designTokens';
import {focusTrapProps} from '@lib/a11y/focusTrap';
import {getBookByName} from '@/constants/bible';
import {useAudioPlayer} from '../context/AudioPlayerContext';
import {useAppBackgroundCount} from '../hooks/useAppBackgroundCount';
import {toAudioVerses} from '../lib/immersiveAudio';
import {verseIndexForNumber} from '../lib/coldStartRestore';
import {relocatedVerse} from '../lib/verseRelocations';
import {
  upcomingChapters,
  localizedChapterTitle,
  type ChapterLocation,
} from '../lib/chapterNavigation';
import {summarizeListening} from '../lib/listeningStats';
import {getListeningStats} from '../lib/listeningStatsStore';
import {
  addAudioBookmark,
  bookmarkAtVerse,
  createAudioBookmark,
  parseAudioBookmarks,
  removeAudioBookmark,
  type AudioBookmark,
} from '../lib/audioBookmarks';
import {
  getAudioBookmarks,
  saveAudioBookmarks,
} from '../lib/audioBookmarksStore';
import {
  averageMsPerVerse,
  queueRowMeta,
  formatQueueRowMeta,
} from '../lib/queueMeta';
import {playlistUpNext} from '../lib/versePlaylist';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  subscribeBackupRestored,
  subscribeBackupRestoring,
} from '@lib/backup/restoreSignal';
import {
  AUDIO_QUEUE_LENGTH,
  AUDIO_STORAGE_KEYS,
} from '../constants/audioConstants';

type BookmarksChange = (list: AudioBookmark[]) => AudioBookmark[];

/**
 * R9-284 — from the moment a backup is about to write until a re-read of
 * `@audio_bookmarks` lands, no writer of the pins writes (as the memory deck
 * does, R9-278): a list written then could run after the backup's
 * `multiSet` and be read back over the restored pins, or (the Mesa has the
 * turn) run before it and be erased. Each change meanwhile is kept here and
 * laid over what the re-read finds. Outside React, so a sheet that closes
 * in the window does not take its changes with it.
 */
const bookmarksHold: {
  on: boolean;
  held: BookmarksChange[];
  release: Promise<AudioBookmark[] | null> | null;
} = {on: false, held: [], release: null};

/**
 * A mounted writer's `subscribeBackupRestoring` listener (this sheet, and
 * the bar's long-press pin in MiniAudioPlayer).
 */
export function holdAudioBookmarks(): void {
  bookmarksHold.on = true;
  // One-shot: ends the hold even if no writer is mounted when the backup
  // ends. Every call adds one; the release below runs once.
  const off = subscribeBackupRestored(() => {
    off();
    void releaseAudioBookmarks();
  });
}

/**
 * End the hold: re-read, lay the held changes over what was read, write.
 * Every restored listener calls it; the first call does the work and the
 * others share it. A read that fails drops the changes (what was restored is
 * not written over). Resolves to the list written, or null if none was.
 */
function releaseAudioBookmarks(): Promise<AudioBookmark[] | null> {
  if (!bookmarksHold.on) return Promise.resolve(null);
  if (!bookmarksHold.release) {
    bookmarksHold.release = (async () => {
      let raw: string | null = null;
      let read = true;
      try {
        raw = await AsyncStorage.getItem(AUDIO_STORAGE_KEYS.bookmarks);
      } catch (error) {
        read = false;
        logger.warn('Bookmarks re-read failed', {error: String(error)});
      }
      const held = bookmarksHold.held;
      bookmarksHold.on = false;
      bookmarksHold.held = [];
      bookmarksHold.release = null;
      if (!read || held.length === 0) return null;
      const next = held.reduce(
        (list, change) => change(list),
        parseAudioBookmarks(raw),
      );
      // Queued, not awaited: a write asked for after this one lands after it.
      void saveAudioBookmarks(next);
      return next;
    })();
  }
  return bookmarksHold.release;
}

/**
 * The bar's long-press pin (MiniAudioPlayer): adds to the stored pins, held
 * like a tap in this sheet while a backup writes. The hold is looked at
 * again once the read lands: a read asked for before the backup's notice
 * read the list the backup replaces.
 */
export async function pinStoredAudioBookmark(
  created: AudioBookmark,
): Promise<void> {
  const change: BookmarksChange = list => addAudioBookmark(list, created);
  if (!bookmarksHold.on) {
    const stored = await getAudioBookmarks();
    if (!bookmarksHold.on) {
      await saveAudioBookmarks(change(stored));
      return;
    }
  }
  bookmarksHold.held.push(change);
}

interface AudioQueueSheetProps {
  visible: boolean;
  onClose: () => void;
}

export const AudioQueueSheet: React.FC<AudioQueueSheetProps> = ({
  visible,
  onClose,
}) => {
  const {colors} = useTheme();
  const {t} = useLanguage();
  const {selectedVersion} = useBibleVersion();
  const {
    state,
    currentVerse,
    verses,
    loadChapter,
    play,
    goToVerse,
    queueInfo,
    queueOptions,
    setQueueShuffle,
    setQueueRepeat,
  } = useAudioPlayer();
  const backgroundCount = useAppBackgroundCount();
  const tQueue = t.audio.queue;
  // Book/chapter titles in the queue follow the reading version's language.
  const lang = selectedVersion.language === 'es' ? 'es' : 'en';
  // A verse playlist (Sprint 79) lists its own next VERSES, not chapters.
  const isPlaylist = queueInfo.mode === 'playlist';

  // Localized "Salmos 118:2" reference for any queue verse.
  const verseLabel = (v: {book: string; chapter: number; verse: number}) => {
    const info = getBookByName(v.book);
    const name = info ? (lang === 'en' ? info.nameEn : info.name) : v.book;
    return `${name} ${v.chapter}:${v.verse}`;
  };

  // Title of what's playing now: the chapter ("Salmos 118") for a chapter
  // queue, the exact verse for a playlist.
  const nowPlayingTitle = (() => {
    if (!currentVerse) return null;
    if (isPlaylist) return verseLabel(currentVerse);
    const info = getBookByName(currentVerse.book);
    const name = info
      ? lang === 'en'
        ? info.nameEn
        : info.name
      : currentVerse.book;
    return `${name} ${currentVerse.chapter}`;
  })();

  const queue = isPlaylist
    ? []
    : upcomingChapters(currentVerse, AUDIO_QUEUE_LENGTH);
  // Fewer upcoming chapters than asked for = the canon ends inside the queue.
  const reachesEndOfCanon = !isPlaylist && queue.length < AUDIO_QUEUE_LENGTH;

  const playlistQueue = isPlaylist
    ? playlistUpNext(verses, state.currentVerseIndex, AUDIO_QUEUE_LENGTH)
    : [];
  const playlistEnds =
    isPlaylist &&
    state.currentVerseIndex + playlistQueue.length >= verses.length - 1;

  // Row meta (Sprint 76): real verse counts for the upcoming chapters (one
  // batched COUNT) + the user's own listening pace for an honest "~N min".
  // Keyed on the queue's chapter signature, NOT `queue` itself — the walker
  // returns a fresh array per render, but the chapters only change when the
  // session crosses a chapter boundary.
  const [chapterCounts, setChapterCounts] = useState<Map<
    string,
    number
  > | null>(null);
  const [msPerVerse, setMsPerVerse] = useState<number | null>(null);
  const queueKey = queue
    .map(target => chapterCountKey(target.bookId, target.chapter))
    .join(',');

  useEffect(() => {
    if (!visible || queue.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        await bibleDB.initialize();
        const counts = await bibleDB.getChapterVerseCounts(
          queue.map(target => ({
            bookId: target.bookId,
            chapter: target.chapter,
          })),
          selectedVersion.id,
        );
        if (!cancelled) setChapterCounts(counts);
      } catch (error) {
        logger.warn('Queue verse counts failed', {error: String(error)});
      }
    })();
    return () => {
      cancelled = true;
    };
    // queueKey stands in for `queue` (fresh array identity every render).
  }, [visible, queueKey, selectedVersion.id]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const stats = await getListeningStats();
      if (cancelled) return;
      setMsPerVerse(averageMsPerVerse(summarizeListening(stats, Date.now())));
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  // 🔖 Saved listening positions (Sprint 77) — loaded when the sheet opens;
  // mutations go through the pure model and persist via the serialized store.
  // R9-30 — every toggle saves the WHOLE list held here, so a restore that
  // lands with the sheet open must re-read it, or the next tap writes the
  // pre-import pins back over the restored ones.
  const [bookmarks, setBookmarks] = useState<AudioBookmark[]>([]);
  const [restoreTick, setRestoreTick] = useState(0);
  // R9-284 — taps are held while a backup writes (see `bookmarksHold`).
  useEffect(() => subscribeBackupRestoring(holdAudioBookmarks), []);
  useEffect(
    () =>
      subscribeBackupRestored(() => {
        void releaseAudioBookmarks().then(next => {
          if (next) setBookmarks(next);
          else setRestoreTick(n => n + 1);
        });
      }),
    [],
  );
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const stored = await getAudioBookmarks();
      if (!cancelled) setBookmarks(stored);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, restoreTick]);

  const currentBookmark = currentVerse
    ? bookmarkAtVerse(bookmarks, currentVerse)
    : undefined;

  // R9-284 — every tap goes through here: held while a backup writes.
  const applyBookmarks = (
    change: (list: AudioBookmark[]) => AudioBookmark[],
  ) => {
    const next = change(bookmarks);
    setBookmarks(next);
    if (bookmarksHold.on) bookmarksHold.held.push(change);
    else void saveAudioBookmarks(next);
  };

  const handleToggleBookmark = () => {
    if (!currentVerse) return;
    if (currentBookmark) {
      haptics.tap();
      const id = currentBookmark.id;
      applyBookmarks(list => removeAudioBookmark(list, id));
      return;
    }
    const created = createAudioBookmark(currentVerse, Date.now());
    if (!created) return;
    haptics.success();
    applyBookmarks(list => addAudioBookmark(list, created));
  };

  const handleDeleteBookmark = (id: string) => {
    haptics.tap();
    applyBookmarks(list => removeAudioBookmark(list, id));
  };

  // Localized "Salmos 118:2" label for a pin (canonical book stored).
  const bookmarkLabel = (bm: AudioBookmark): string => {
    const info = getBookByName(bm.book);
    const name = info ? (lang === 'en' ? info.nameEn : info.name) : bm.book;
    return `${name} ${bm.chapter}:${bm.verse}`;
  };

  // Jump straight to a pinned verse: load its chapter in the LIVE version,
  // then seek + play. goToVerse syncs the engine ref eagerly (S77), so the
  // same-tick play() resumes at the pin, not at verse 1.
  const handleBookmarkJump = (bm: AudioBookmark) => {
    haptics.press();
    // R9-851 — the ask: a 'background' from here on drops the play (the
    // pin is still sought: ▶ starts there).
    const askedAt = backgroundCount.current;
    onClose();
    void (async () => {
      try {
        await bibleDB.initialize();
        const raw = await bibleDB.getChapter(
          bm.bookId,
          bm.chapter,
          selectedVersion.id,
        );
        if (raw.length === 0) return;

        logger.info('Bookmark jump', {
          bookId: bm.bookId,
          chapter: bm.chapter,
          verse: bm.verse,
        });

        let audioVerses = toAudioVerses(raw);
        let index = audioVerses.findIndex(v => v.verse === bm.verse);
        // A pin saved in another version can name a verse the live one
        // lacks here. A relocated verse loads its chapter (R9-772: RVR1960
        // Romanos 16:25 is WEB 14:24); otherwise the next verse there is
        // (R9-746: WEB has no Hechos 8:37 → 8:38), past the end the last.
        if (index < 0) {
          const moved = relocatedVerse(bm.bookId, bm.chapter, bm.verse);
          let movedIndex = -1;
          if (moved) {
            try {
              const other = toAudioVerses(
                await bibleDB.getChapter(
                  bm.bookId,
                  moved.chapter,
                  selectedVersion.id,
                ),
              );
              movedIndex = other.findIndex(v => v.verse === moved.verse);
              if (movedIndex >= 0) audioVerses = other;
            } catch {
              // Keep the pinned chapter.
            }
          }
          index =
            movedIndex >= 0
              ? movedIndex
              : verseIndexForNumber(audioVerses, bm.verse, 0);
        }
        loadChapter(audioVerses);
        setTimeout(() => {
          goToVerse(Math.max(0, index));
          if (backgroundCount.current === askedAt) play();
        }, 150);

        // Name the verse the voice goes to, not the pin (R9-785): RVR1960
        // Romanos 16:25 is WEB Romans 14:24; Hechos 8:37 goes on with 8:38.
        const landed = audioVerses[Math.max(0, index)];
        AccessibilityInfo.announceForAccessibility(
          bookmarkLabel(
            landed ? {...bm, chapter: landed.chapter, verse: landed.verse} : bm,
          ),
        );
      } catch (error) {
        logger.warn('Bookmark jump failed', {error: String(error)});
      }
    })();
  };

  // Jump inside a playlist (Sprint 79): the queue is already loaded, so seek
  // the engine to the tapped verse. While playing, goToVerse re-speaks at the
  // new index; while paused, its eager ref sync (S77) makes the same-tick
  // play() land exactly there.
  const handlePlaylistJump = (index: number, label: string) => {
    haptics.press();
    onClose();
    logger.info('Playlist jump to verse', {index});
    goToVerse(index);
    if (!state.isPlaying) play();
    AccessibilityInfo.announceForAccessibility(label);
  };

  const handleJump = (target: ChapterLocation) => {
    haptics.press();
    // R9-851 — the ask: a 'background' from here on drops the play.
    const askedAt = backgroundCount.current;
    onClose();
    // Same orchestration as AudioChapterAdvancer's natural boundary crossing:
    // load the target chapter in the live version, then play after the engine's
    // refs settle.
    void (async () => {
      try {
        await bibleDB.initialize();
        const raw = await bibleDB.getChapter(
          target.bookId,
          target.chapter,
          selectedVersion.id,
        );
        if (raw.length === 0) return;

        logger.info('Queue jump to chapter', {
          bookId: target.bookId,
          chapter: target.chapter,
          verses: raw.length,
        });

        loadChapter(toAudioVerses(raw));
        setTimeout(() => {
          if (backgroundCount.current === askedAt) play();
        }, 150);

        const title = localizedChapterTitle(target, lang);
        if (title) {
          AccessibilityInfo.announceForAccessibility(
            t.audio.immersive.chapterAdvanced.replace('{{chapter}}', title),
          );
        }
      } catch (error) {
        logger.warn('Queue jump failed', {error: String(error)});
      }
    })();
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={true}
      onRequestClose={onClose}>
      <Pressable style={styles.modalOverlay} onPress={onClose}>
        <Pressable
          style={[
            styles.modalContent,
            {backgroundColor: colors.cardSolid, borderTopColor: colors.border},
          ]}
          onPress={e => e.stopPropagation()}
          {...focusTrapProps()}>
          {/* Header — a playlist shows its own identity (list icon + label) */}
          <View style={styles.modalHeader}>
            <View style={styles.headerLeft}>
              <Ionicons
                name={isPlaylist ? 'list' : 'infinite'}
                size={24}
                color={colors.primary}
              />
              <Text
                style={[styles.modalTitle, {color: colors.text}]}
                numberOfLines={1}>
                {isPlaylist
                  ? (queueInfo.label ?? tQueue.playlistTitle)
                  : tQueue.title}
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t.audio.a11y.close}>
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
          </View>

          {/* Now playing */}
          {nowPlayingTitle && (
            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, {color: colors.textSecondary}]}>
                {tQueue.nowPlaying}
              </Text>
              <View
                style={[
                  styles.nowPlayingRow,
                  {backgroundColor: colors.primary + '15'},
                ]}
                accessible={true}
                accessibilityLabel={`${tQueue.nowPlaying}, ${nowPlayingTitle}`}
                accessibilityValue={{
                  text: t.audio.scrub.preview
                    .replace('{{n}}', String(state.currentVerseIndex + 1))
                    .replace('{{total}}', String(verses.length)),
                }}>
                <Ionicons
                  name={state.isPlaying ? 'volume-high' : 'pause'}
                  size={18}
                  color={colors.primary}
                />
                <Text
                  style={[styles.nowPlayingTitle, {color: colors.text}]}
                  numberOfLines={1}>
                  {nowPlayingTitle}
                </Text>
                <Text
                  style={[styles.nowPlayingCounter, {color: colors.primary}]}>
                  {state.currentVerseIndex + 1}/{verses.length}
                </Text>
                {/* 🔖 Pin/unpin the verse being heard (Sprint 77). */}
                <TouchableOpacity
                  onPress={handleToggleBookmark}
                  hitSlop={{top: 10, bottom: 10, left: 10, right: 10}}
                  accessibilityRole="button"
                  accessibilityLabel={
                    currentBookmark ? tQueue.bookmarkRemove : tQueue.bookmarkAdd
                  }
                  accessibilityState={{selected: !!currentBookmark}}>
                  <Ionicons
                    name={currentBookmark ? 'bookmark' : 'bookmark-outline'}
                    size={18}
                    color={colors.primary}
                  />
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* 🔖 Saved listening positions (Sprint 77) */}
          {bookmarks.length > 0 && (
            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, {color: colors.textSecondary}]}>
                {tQueue.bookmarksSection}
              </Text>
              {bookmarks.map(bm => {
                const label = bookmarkLabel(bm);
                return (
                  <View
                    key={bm.id}
                    style={[
                      styles.queueRow,
                      {borderBottomColor: colors.border},
                    ]}>
                    <Ionicons
                      name="bookmark"
                      size={14}
                      color={colors.primary}
                    />
                    <TouchableOpacity
                      style={styles.bookmarkJump}
                      onPress={() => handleBookmarkJump(bm)}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      accessibilityHint={tQueue.bookmarkJumpHint}>
                      <Text
                        style={[styles.queueTitle, {color: colors.text}]}
                        numberOfLines={1}>
                        {label}
                      </Text>
                      <Ionicons
                        name="play"
                        size={16}
                        color={colors.textSecondary}
                      />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleDeleteBookmark(bm.id)}
                      hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
                      accessibilityRole="button"
                      accessibilityLabel={`${tQueue.bookmarkDelete}, ${label}`}>
                      <Ionicons
                        name="trash-outline"
                        size={16}
                        color={colors.textTertiary}
                      />
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}

          {/* Queue options (Sprint 80) — devotional shuffle + repeat-the-list.
              Selected pills paint primary + onPrimary (never white literals;
              dark themes ship light primaries). */}
          {isPlaylist && (
            <View style={styles.optionsRow}>
              <TouchableOpacity
                style={[
                  styles.optionPill,
                  {
                    backgroundColor: queueOptions.shuffle
                      ? colors.primary
                      : colors.surfaceVariant,
                    borderColor: queueOptions.shuffle
                      ? colors.primary
                      : colors.border,
                  },
                ]}
                onPress={() => {
                  haptics.tap();
                  setQueueShuffle(!queueOptions.shuffle);
                }}
                accessibilityRole="button"
                accessibilityLabel={tQueue.shuffle}
                accessibilityState={{selected: queueOptions.shuffle}}>
                <Ionicons
                  name="shuffle"
                  size={16}
                  color={queueOptions.shuffle ? colors.onPrimary : colors.text}
                />
                <Text
                  style={[
                    styles.optionText,
                    {
                      color: queueOptions.shuffle
                        ? colors.onPrimary
                        : colors.text,
                    },
                  ]}>
                  {tQueue.shuffle}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.optionPill,
                  {
                    backgroundColor: queueOptions.repeat
                      ? colors.primary
                      : colors.surfaceVariant,
                    borderColor: queueOptions.repeat
                      ? colors.primary
                      : colors.border,
                  },
                ]}
                onPress={() => {
                  haptics.tap();
                  setQueueRepeat(!queueOptions.repeat);
                }}
                accessibilityRole="button"
                accessibilityLabel={tQueue.repeat}
                accessibilityState={{selected: queueOptions.repeat}}>
                <Ionicons
                  name="repeat"
                  size={16}
                  color={queueOptions.repeat ? colors.onPrimary : colors.text}
                />
                <Text
                  style={[
                    styles.optionText,
                    {
                      color: queueOptions.repeat
                        ? colors.onPrimary
                        : colors.text,
                    },
                  ]}>
                  {tQueue.repeat}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Up next — playlist verses (Sprint 79) */}
          {isPlaylist && (
            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, {color: colors.textSecondary}]}>
                {tQueue.playlistUpNext}
              </Text>
              {playlistQueue.map((entry, i) => {
                const label = verseLabel(entry.verse);
                return (
                  <TouchableOpacity
                    key={`${entry.index}`}
                    style={[
                      styles.queueRow,
                      {borderBottomColor: colors.border},
                    ]}
                    onPress={() => handlePlaylistJump(entry.index, label)}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityHint={tQueue.playlistJumpHint}>
                    <Text
                      style={[styles.queueIndex, {color: colors.textTertiary}]}>
                      {i + 1}
                    </Text>
                    <View style={styles.queueTitleWrap}>
                      <Text
                        style={[styles.queueTitle, {color: colors.text}]}
                        numberOfLines={1}>
                        {label}
                      </Text>
                      <Text
                        style={[styles.queueMeta, {color: colors.textTertiary}]}
                        numberOfLines={1}>
                        {entry.verse.text}
                      </Text>
                    </View>
                    <Ionicons
                      name="play"
                      size={16}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                );
              })}
              {playlistEnds && (
                <View style={styles.endRow}>
                  <Ionicons
                    name={queueOptions.repeat ? 'repeat' : 'flag-outline'}
                    size={14}
                    color={colors.textTertiary}
                  />
                  <Text style={[styles.endText, {color: colors.textTertiary}]}>
                    {queueOptions.repeat
                      ? tQueue.playlistRepeats
                      : tQueue.playlistEnd}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* Upcoming chapters */}
          {!isPlaylist && (
            <View style={styles.section}>
              <Text
                style={[styles.sectionTitle, {color: colors.textSecondary}]}>
                {tQueue.upNextSection}
              </Text>
              {queue.map((target, i) => {
                const title = localizedChapterTitle(target, lang);
                if (!title) return null;
                const meta = queueRowMeta(
                  chapterCounts?.get(
                    chapterCountKey(target.bookId, target.chapter),
                  ),
                  msPerVerse,
                );
                const metaLine = meta
                  ? formatQueueRowMeta(
                      meta,
                      tQueue.versesMeta,
                      tQueue.minutesMeta,
                    )
                  : ' '; // reserved slot — the row never jumps when counts land
                return (
                  <TouchableOpacity
                    key={`${target.bookId}-${target.chapter}`}
                    style={[
                      styles.queueRow,
                      {borderBottomColor: colors.border},
                    ]}
                    onPress={() => handleJump(target)}
                    accessibilityRole="button"
                    accessibilityLabel={meta ? `${title}, ${metaLine}` : title}
                    accessibilityHint={tQueue.jumpHint}>
                    <Text
                      style={[styles.queueIndex, {color: colors.textTertiary}]}>
                      {i + 1}
                    </Text>
                    <View style={styles.queueTitleWrap}>
                      <Text
                        style={[styles.queueTitle, {color: colors.text}]}
                        numberOfLines={1}>
                        {title}
                      </Text>
                      <Text
                        style={[styles.queueMeta, {color: colors.textTertiary}]}
                        numberOfLines={1}>
                        {metaLine}
                      </Text>
                    </View>
                    <Ionicons
                      name="play"
                      size={16}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                );
              })}
              {reachesEndOfCanon && (
                <View style={styles.endRow}>
                  <Ionicons
                    name="flag-outline"
                    size={14}
                    color={colors.textTertiary}
                  />
                  <Text style={[styles.endText, {color: colors.textTertiary}]}>
                    {tQueue.endOfCanon}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* Info */}
          <View style={styles.infoContainer}>
            <Ionicons
              name="information-circle"
              size={16}
              color={colors.textTertiary}
            />
            <Text style={[styles.infoText, {color: colors.textTertiary}]}>
              {isPlaylist ? tQueue.playlistInfo : tQueue.info}
            </Text>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: staticColors.overlayBlack50,
    justifyContent: 'flex-end',
  },
  modalContent: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingBottom: 34,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: staticColors.overlayBlack10,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  section: {
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
    marginLeft: 4,
  },
  nowPlayingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 12,
  },
  nowPlayingTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  nowPlayingCounter: {
    fontSize: 12,
    fontWeight: '600',
  },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 13,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  queueIndex: {
    width: 16,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  queueTitleWrap: {
    flex: 1,
    gap: 1,
  },
  bookmarkJump: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  queueTitle: {
    fontSize: 15,
    fontWeight: '500',
  },
  queueMeta: {
    fontSize: 12,
    lineHeight: 15,
  },
  endRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  // Queue option pills (Sprint 80 — shuffle / repeat).
  optionsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  optionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  optionText: {
    fontSize: 13,
    fontWeight: '600',
  },
  endText: {
    fontSize: 12,
    fontWeight: '500',
  },
  infoContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  infoText: {
    fontSize: 12,
    flex: 1,
    lineHeight: 16,
  },
});

export default AudioQueueSheet;
