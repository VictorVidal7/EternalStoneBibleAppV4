/**
 * KaraokeText (Sprint 76) — word-by-word highlight for the NORMAL reader.
 *
 * The Sprint 75 karaoke lit the word being voiced in the IMMERSIVE reader
 * only; this carries it to the regular chapter screen. Renders a verse's text
 * around the spoken word (before / word / after; the before and after parts
 * cut where `redLetterSpans` start or end, R9-794), subscribing to the engine's
 * word boundaries ITSELF so per-word events re-render exactly one verse —
 * never the provider, never the whole verses.map (the S75 ref-based fan-out
 * taken one level further).
 *
 * `active` gates the subscription: every verse mounts one of these, but only
 * the voiced verse listens, and the subscription drops the moment the engine
 * moves on. Until a boundary arrives — or on engines that never emit them —
 * it renders `children` (the reader's linkified segments), byte-identical to
 * the non-karaoke verse, so inline reference links stay tappable.
 *
 * Static restyle of one run per word — no motion — so it is reduce-motion
 * safe by construction.
 *
 * Para la gloria de Dios - Eternal Stone Bible App
 */

import React, {useEffect, useMemo, useState} from 'react';
import {Text, type StyleProp, type TextStyle} from 'react-native';
import {useAudioPlayer} from '../context/AudioPlayerContext';
import {tokenizeForKaraoke, activeTokenIndex} from '../lib/karaoke';
import type {SpeechBoundary} from '../types/audio';

interface KaraokeTextProps {
  /** The verse's full text (what the engine's char offsets index into). */
  text: string;
  /** Engine index of THIS verse — boundaries for other verses are ignored. */
  verseIndex: number;
  /** Subscribe + highlight only while the engine voices this very verse. */
  active: boolean;
  /** Style of the word being voiced (layered on the inherited text style). */
  wordStyle: StyleProp<TextStyle>;
  /** Fallback body while no word is lit (the reader's linkified segments). */
  children?: React.ReactNode;
  /**
   * R9-794 — `[start, end)` offsets into `text` (the words of Jesus) painted
   * with `redLetterStyle` while a word is lit, as `children` paints them
   * otherwise. The lit word itself keeps the inherited text ink under
   * `wordStyle`: red on the word's tint fell under 4.5:1 on 24 of the 40
   * reading surfaces (night 2.95, crepúsculo 2.89); the text ink holds.
   */
  redLetterSpans?: ReadonlyArray<readonly [number, number]>;
  redLetterStyle?: StyleProp<TextStyle>;
}

export const KaraokeText: React.FC<KaraokeTextProps> = ({
  text,
  verseIndex,
  active,
  wordStyle,
  children,
  redLetterSpans,
  redLetterStyle,
}) => {
  const {subscribeToBoundary} = useAudioPlayer();
  const [boundary, setBoundary] = useState<SpeechBoundary | null>(null);

  useEffect(() => {
    if (!active) {
      setBoundary(null);
      return;
    }
    return subscribeToBoundary(setBoundary);
  }, [active, subscribeToBoundary]);

  // Drop a stale boundary if the verse under this row changes (chapter swap).
  useEffect(() => {
    setBoundary(null);
  }, [text]);

  const word = useMemo(() => {
    if (!active || !boundary || boundary.verseIndex !== verseIndex) {
      return null;
    }
    const tokens = tokenizeForKaraoke(text);
    const idx = activeTokenIndex(tokens, boundary.charIndex);
    return idx >= 0 ? tokens[idx] : null;
  }, [active, boundary, verseIndex, text]);

  if (!word) return <>{children ?? text}</>;
  // `text` from `from` to `to`, cut wherever a red-letter span starts or ends,
  // each red piece in `redLetterStyle`.
  const paint = (from: number, to: number): React.ReactNode[] => {
    const cuts = new Set([from, to]);
    for (const [s, e] of redLetterSpans ?? []) {
      if (s > from && s < to) cuts.add(s);
      if (e > from && e < to) cuts.add(e);
    }
    const at = [...cuts].sort((a, b) => a - b);
    return at.slice(0, -1).map((start, i) => {
      const piece = text.slice(start, at[i + 1]);
      return redLetterSpans?.some(([s, e]) => s <= start && start < e) ? (
        <Text key={start} style={redLetterStyle}>
          {piece}
        </Text>
      ) : (
        piece
      );
    });
  };
  return (
    <>
      {paint(0, word.start)}
      <Text style={wordStyle}>{text.slice(word.start, word.end)}</Text>
      {paint(word.end, text.length)}
    </>
  );
};

export default KaraokeText;
