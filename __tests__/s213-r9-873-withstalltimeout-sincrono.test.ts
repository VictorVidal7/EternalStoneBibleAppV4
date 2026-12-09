/**
 * R9-873 — `withStallTimeout` with a `run` that throws on the spot (the same
 * hole R9-871 closed in `withTimeout`).
 *
 * The caller has always received that throw synchronously (the same error
 * object). What was wrong: `progress()` had already armed the stall timer,
 * and when `ms` ran out it aborted the signal and rejected the deadline
 * promise with a `TimeoutError` nobody listened to (an unhandled rejection).
 *
 * jest's `unhandledRejection` listener does not see that event, so it is
 * measured where it is born: the timer (none must be left) and the signal
 * (the abort and the reject run in the same timer callback, so an aborted
 * signal means the deadline rejected).
 */
import {TimeoutError, withStallTimeout} from '../src/lib/utils/withTimeout';

describe('R9-873 — withStallTimeout with a run that throws synchronously', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('throws the same error, on the spot, and leaves no timer armed', () => {
    const boom = new Error('boom');
    let thrown: unknown;
    try {
      withStallTimeout(
        () => {
          throw boom;
        },
        30_000,
        'sync throw',
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(boom);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('never aborts the signal nor rejects the deadline when ms runs out', () => {
    let seen: AbortSignal | undefined;
    expect(() =>
      withStallTimeout(
        signal => {
          seen = signal;
          throw new Error('boom');
        },
        30_000,
        'sync throw',
      ),
    ).toThrow('boom');
    jest.advanceTimersByTime(30_001);
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(false);
  });

  it('a progress() called before the throw, or left behind for later, does not re-arm the clock', () => {
    let seen: AbortSignal | undefined;
    let later: (() => void) | undefined;
    expect(() =>
      withStallTimeout(
        (signal, progress) => {
          seen = signal;
          progress();
          later = progress;
          throw new Error('boom');
        },
        30_000,
        'sync throw',
      ),
    ).toThrow('boom');
    expect(jest.getTimerCount()).toBe(0);
    later?.();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(30_001);
    expect(seen?.aborted).toBe(false);
  });

  // Controls: the paths that do not throw on the spot are unchanged.
  it('a run that resolves still resolves and clears the timer', async () => {
    await expect(withStallTimeout(async () => 7, 30_000)).resolves.toBe(7);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a run that rejects asynchronously still rejects with its own error', async () => {
    const boom = new Error('async boom');
    await expect(
      withStallTimeout(async () => {
        throw boom;
      }, 30_000),
    ).rejects.toBe(boom);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a run that stalls still aborts and rejects with TimeoutError, and progress() moves the clock', async () => {
    let seen: AbortSignal | undefined;
    let tick: (() => void) | undefined;
    const pending = withStallTimeout(
      (signal, progress) => {
        seen = signal;
        tick = progress;
        return new Promise<never>(() => {});
      },
      30_000,
      'stuck',
    );
    const outcome = pending.catch((error: unknown) => error);
    jest.advanceTimersByTime(20_000);
    tick?.();
    jest.advanceTimersByTime(20_000);
    expect(seen?.aborted).toBe(false);
    jest.advanceTimersByTime(10_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe('stuck timed out after 30000 ms');
    expect(seen?.aborted).toBe(true);
  });
});
