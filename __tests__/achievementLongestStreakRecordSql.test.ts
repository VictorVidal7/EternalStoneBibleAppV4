/**
 * R9-140 — the `MAX(longest_streak, ?)` of `recomputeReadingStreak` (the
 * last piece of R9-49), watched by a test that runs the SQL for real.
 *
 * `longest_streak` is a lifetime record. `initialize()` recomputes the
 * streak from `reading_streak_log` on every launch, and a restore can put a
 * real record back into `user_stats` without being able to refill the log
 * (an empty or withheld log section). A plain `longest_streak = ?` then
 * overwrote the record with 0 on the next boot. The existing suites mock
 * `executeSql` by matching strings, so swapping the `MAX` for an assignment
 * left all of them green (confirmed by revert in session 21).
 *
 * Here nothing is pattern-matched: the real `AchievementService` talks to
 * the real `BibleDatabase.executeSql`, over a real SQLite (sql.js, the same
 * engine and adapter shape as insertVersesBatchedSql.test.ts). The `MAX` is
 * evaluated by SQLite.
 */
import initSqlJs, {SqlJsDatabase, SqlJsStaticApi} from 'sql.js/dist/sql-asm.js';
import {BibleDatabase} from '../src/lib/database';
import {
  AchievementService,
  type AchievementBackupData,
} from '../src/lib/achievements/AchievementService';
import {localDayKey} from '../src/lib/utils/dateKey';

type Param = string | number | null;

/** The subset of expo-sqlite's `SQLiteDatabase` that `BibleDatabase.executeSql`
 *  and `AchievementService` call, executed by a real sql.js database. */
class RealSqlJsAdapter {
  constructor(private readonly raw: SqlJsDatabase) {}

  async runAsync(
    sql: string,
    params: Param[] = [],
  ): Promise<{changes: number; lastInsertRowId: number}> {
    const stmt = this.raw.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
    return {changes: this.raw.getRowsModified(), lastInsertRowId: 0};
  }

  async getAllAsync<T>(sql: string, params: Param[] = []): Promise<T[]> {
    const stmt = this.raw.prepare(sql);
    const rows: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
    } finally {
      stmt.free();
    }
    return rows;
  }

  async getFirstAsync<T>(sql: string, params: Param[] = []): Promise<T | null> {
    return (await this.getAllAsync<T>(sql, params))[0] ?? null;
  }

  async execAsync(sql: string): Promise<void> {
    this.raw.run(sql);
  }
}

let SQL: SqlJsStaticApi;

beforeAll(async () => {
  SQL = await initSqlJs();
});

/** A device: one SQLite file that outlives the app's launches. */
function makeDevice(): {raw: SqlJsDatabase; db: BibleDatabase} {
  const raw = new SQL.Database();
  const db = new BibleDatabase();
  (db as unknown as {db: RealSqlJsAdapter}).db = new RealSqlJsAdapter(raw);
  return {raw, db};
}

/** One app launch: a fresh service (no in-memory cache) over the same file. */
async function launch(db: BibleDatabase): Promise<AchievementService> {
  const service = new AchievementService(db);
  await service.initialize();
  return service;
}

function streakColumns(raw: SqlJsDatabase): {current: number; longest: number} {
  const [current, longest] = raw.exec(
    'SELECT current_streak, longest_streak FROM user_stats WHERE id = 1',
  )[0].values[0];
  return {current: Number(current), longest: Number(longest)};
}

function daysAgoKey(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDayKey(d.getTime());
}

function backup(
  longestStreak: number,
  streakLog: AchievementBackupData['streakLog'],
): AchievementBackupData {
  return {
    stats: {
      totalVersesRead: 1200,
      totalChaptersRead: 40,
      totalBooksCompleted: 1,
      totalReadingTime: 3600,
      currentStreak: 0,
      longestStreak,
      lastReadDate: '2026-01-01',
      totalHighlights: 0,
      totalNotes: 0,
      totalBookmarks: 0,
      totalSearches: 0,
      totalShares: 0,
      level: 1,
      totalPoints: 0,
    },
    achievements: [],
    streakLog,
    completedBooks: [],
    bookReadingLog: [],
    chaptersReadLog: [],
  };
}

describe('R9-140 — the longest-streak record survives the launch-time recompute (real SQLite)', () => {
  it('a restored record of 40 with an empty log is still 40 after the next launch', async () => {
    const {raw, db} = makeDevice();
    const service = await launch(db);
    await service.restoreBackup(backup(40, []));
    expect(streakColumns(raw)).toEqual({current: 0, longest: 40});

    // Next boot: the log is empty, so the recompute comes up with 0.
    const next = await launch(db);

    expect(streakColumns(raw)).toEqual({current: 0, longest: 40});
    expect((await next.getUserStats()).longestStreak).toBe(40);
  });

  it('a restored record of 40 over a 3-day log keeps 40, and the current streak follows the log', async () => {
    const {raw, db} = makeDevice();
    const service = await launch(db);
    await service.restoreBackup(
      backup(
        40,
        [2, 1, 0].map(n => ({
          date: daysAgoKey(n),
          versesRead: 5,
          timeSpent: 60,
        })),
      ),
    );

    await launch(db);

    expect(streakColumns(raw)).toEqual({current: 3, longest: 40});
  });

  it('control: the recompute still RAISES the record when the log has a longer run', async () => {
    const {raw, db} = makeDevice();
    const service = await launch(db);
    await service.restoreBackup(
      backup(
        1,
        [2, 1, 0].map(n => ({
          date: daysAgoKey(n),
          versesRead: 5,
          timeSpent: 60,
        })),
      ),
    );
    expect(streakColumns(raw)).toEqual({current: 0, longest: 1});

    await launch(db);

    expect(streakColumns(raw)).toEqual({current: 3, longest: 3});
  });

  it('control: reading today raises it too (the write path of the same statement)', async () => {
    const {raw, db} = makeDevice();
    const service = await launch(db);
    expect(streakColumns(raw)).toEqual({current: 0, longest: 0});

    await service.trackVersesRead(5, 60);

    expect(streakColumns(raw)).toEqual({current: 1, longest: 1});
  });
});
