// The Firestore RULES tests (R9-136, R9-126): they need the Firestore
// emulator, so they are NOT part of `npm test` / `npm run validate`
// (jest.config.js ignores `rules-tests/`). Run them with `npm run test:rules`
// (scripts/test-rules.cjs starts the emulator and then jest with this config).
process.env.NODE_ENV = 'test';

module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  // Not anchored on <rootDir>: an agent's worktree lives under `.claude/`, and
  // a glob does not cross a dot folder that the pattern spells out. `roots`
  // keeps the search inside this checkout's rules-tests/.
  roots: ['<rootDir>/rules-tests'],
  testMatch: ['**/*.rules.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  // One emulator, one worker: every file loads its own ruleset under its own
  // project id, but a single process keeps the output readable and the load
  // on the emulator predictable.
  maxWorkers: 1,
  testTimeout: 30000,
};
