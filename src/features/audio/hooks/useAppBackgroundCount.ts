/**
 * useAppBackgroundCount — how many times the app went to 'background' while
 * the calling component was mounted (R9-851).
 *
 * A screen that loads the queue and plays after a short delay
 * (`setTimeout(play, 150)`) reads the count at the tap and drops the play
 * if it moved when the timer runs: Android freezes the timer with the host,
 * and on the way back the play ran and the queue sounded with no new tap.
 * Counted, not read from AppState.currentState: a deep link's own navigation
 * runs between its 'background' and its 'active', and an ask made there
 * still plays. The same rule as the reader's deferred play (R9-845).
 */
import {useEffect, useRef} from 'react';
import {AppState} from 'react-native';

export function useAppBackgroundCount(): {readonly current: number} {
  const countRef = useRef(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background') countRef.current++;
    });
    return () => sub.remove();
  }, []);
  return countRef;
}
