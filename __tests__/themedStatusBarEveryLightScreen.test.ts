/**
 * R9-715 — every screen whose top (under the status bar) is the app's light
 * background mounts `<ThemedStatusBar />`, in EVERY branch of its render.
 *
 * Nobody sets the status bar app-wide (decided in R9-621: the gradient
 * headers are dark and want the default white icons), so a screen painted
 * `colors.background` under the bar showed white clock and icons on white
 * in the light theme. S195's sweep found 8 screens and ~10 transitional
 * states (loading, error, empty, invalid link) like that.
 *
 * Part 1: the screens fixed, by name, with how many renders mount the bar —
 * dropping it from one branch fails here.
 *
 * Part 2: the rule, over `app/` and `src/screens/`, so a NEW screen is caught.
 * It reads each `return (` block: the root element paints
 * `backgroundColor: colors.background` (or it is a SafeAreaView, which pads
 * the top with that same background), and its first child is not a gradient
 * header (`<LinearGradient>`, or an `<Animated.View>` wrapping one): then the
 * first child must be `<ThemedStatusBar />`. It does not see a background
 * that is not `colors.background` (the pulpit's `bg`: listed in part 1) nor
 * a screen whose root comes from a child component.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');

/** The screens fixed in R9-715 (and Home, R9-621): renders that mount it. */
const COVERED: Record<string, number> = {
  // Home: one element (`const statusBar`) placed in both branches, so this
  // count (1) does not see a branch that drops it. Its own test
  // (homeStatusBarThemeR9621) mounts both: the loading skeleton, and the
  // main render (three cases), each one fails without its `{statusBar}`.
  'app/(tabs)/index.tsx': 1,
  'src/screens/BadgeCollectionScreen.tsx': 2, // loading + main
  'src/screens/VersionComparisonScreen.tsx': 1,
  'src/screens/WidgetsDemoScreen.tsx': 1,
  'src/screens/AchievementsScreen.tsx': 2, // loading + main (SafeAreaView)
  'app/features/devotional/index.tsx': 1,
  'app/features/plan-builder/index.tsx': 1,
  'app/features/together/index.tsx': 1,
  // Pulpit: locked teaser + main. The main one's `darkBackground={darkStage}`
  // (inverted, or dropped) is caught by themedStatusBarPulpitR9715, not here.
  'app/features/prep/pulpit.tsx': 2,
  'app/(tabs)/achievements.tsx': 1, // loading
  'app/(tabs)/plan/[id].tsx': 1, // plan not found
  'app/features/devotional-shared/index.tsx': 1, // invalid link
  'app/features/study-shared/index.tsx': 1, // invalid link
  'app/features/journey/index.tsx': 3, // loading, error, empty
  'app/features/badges.tsx': 1, // loading (no user yet)
  'app/features/version-comparison.tsx': 1, // loading (no user yet)
};

/**
 * Light renders the rule finds that are NOT fixed yet, each with why. Found
 * by this guard in S196, outside R9-715's files: reported as a new finding.
 * An entry that stops matching fails (remove it once it is fixed).
 */
const KNOWN_UNCOVERED: Record<string, string> = {
  'app/(tabs)/favorites.tsx#loading':
    'blank loading View (colors.background), no StatusBar; outside R9-715',
  'app/(tabs)/notes.tsx#loading':
    'blank loading View (colors.background), no StatusBar; outside R9-715',
  'app/features/prayer/scripture/[passageId].tsx#invalid':
    'blank View for an unknown passage, no StatusBar; outside R9-715',
};
/** Which block of the file each known entry names (its first line's text). */
const KNOWN_BLOCK_HINT: Record<string, RegExp> = {
  'app/(tabs)/favorites.tsx#loading': /^\s*<View [^\n]*\/>\s*$/,
  'app/(tabs)/notes.tsx#loading': /^\s*<View [^\n]*\/>\s*$/,
  'app/features/prayer/scripture/[passageId].tsx#invalid':
    /<Stack\.Screen[^\n]*\/>\s*<\/View>\s*$/,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (
      /\.tsx$/.test(entry.name) &&
      !/\.web\.tsx$/.test(entry.name) &&
      !/^(_layout|\+)/.test(entry.name)
    )
      out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function stripComments(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Each `return (` ... `);` block, by indentation. */
function blocks(src: string): {line: number; body: string}[] {
  const out: {line: number; body: string}[] = [];
  const re = /^([ \t]*)return \($/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const rest = src.slice(start);
    const end = rest.search(new RegExp('^' + m[1] + '\\);?$', 'm'));
    if (end < 0) continue;
    out.push({
      line: src.slice(0, m.index).split('\n').length,
      body: rest.slice(0, end),
    });
  }
  return out;
}

/** The first opening tags of a block (no fragments, no Stack.Screen). */
function firstTags(body: string): {name: string; open: string}[] {
  const res: {name: string; open: string}[] = [];
  const re = /<([A-Z][\w.]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) && res.length < 4) {
    let i = m.index + m[0].length;
    let depth = 0;
    for (; i < body.length; i++) {
      const c = body[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && body[i - 1] !== '=') break;
    }
    if (m[1] !== 'Stack.Screen')
      res.push({name: m[1], open: body.slice(m.index, i + 1)});
  }
  return res;
}

type Light = {file: string; line: number; body: string; hasBar: boolean};

/** Every render whose top is the light background, and whether it has it. */
function lightRenders(): Light[] {
  const files = [
    ...walk(path.join(ROOT, 'app')),
    ...walk(path.join(ROOT, 'src', 'screens')),
  ];
  const out: Light[] = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const block of blocks(src)) {
      const {line} = block;
      const body = stripComments(block.body);
      const [root, first, second] = firstTags(body);
      if (!root) continue;
      const safeArea = root.name === 'SafeAreaView';
      const light =
        safeArea || /backgroundColor:\s*colors\.background\b/.test(root.open);
      if (!light) continue;
      const gradientTop =
        !safeArea &&
        (first?.name === 'LinearGradient' ||
          (first?.name === 'Animated.View' &&
            second?.name === 'LinearGradient'));
      if (gradientTop) continue;
      out.push({
        file: rel(file),
        line,
        body,
        hasBar: first?.name === 'ThemedStatusBar',
      });
    }
  }
  return out;
}

function knownKey(r: Light): string | undefined {
  return Object.keys(KNOWN_BLOCK_HINT).find(
    k => k.split('#')[0] === r.file && KNOWN_BLOCK_HINT[k].test(r.body),
  );
}

describe('R9-715 — the status bar of every light screen', () => {
  it('part 1: each fixed screen mounts <ThemedStatusBar /> in each of its light renders', () => {
    const counts: Record<string, number> = {};
    for (const file of Object.keys(COVERED)) {
      const src = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8'));
      counts[file] = (src.match(/<ThemedStatusBar\b/g) ?? []).length;
    }
    expect(counts).toEqual(COVERED);
  });

  it('part 2: every render with the light background under the bar has <ThemedStatusBar /> as its first child', () => {
    const missing = lightRenders()
      .filter(r => !r.hasBar && !knownKey(r))
      .map(r => `${r.file}:${r.line}`);
    expect(missing).toEqual([]);
  });

  it('part 2 sees the fixed screens (the rule is not blind to them)', () => {
    const seen = new Set(
      lightRenders()
        .filter(r => r.hasBar)
        .map(r => r.file),
    );
    // All but Home (its own background, a gradient of the app theme). The
    // pulpit is seen by its teaser; its main render (`bg`) only in part 1.
    const expected = Object.keys(COVERED).filter(
      f => f !== 'app/(tabs)/index.tsx',
    );
    expect(expected.filter(f => !seen.has(f))).toEqual([]);
  });

  it('every known uncovered render is still found, and still has no bar', () => {
    const found = lightRenders()
      .map(r => ({key: knownKey(r), hasBar: r.hasBar}))
      .filter(r => r.key);
    expect(found.map(r => r.key).sort()).toEqual(
      Object.keys(KNOWN_UNCOVERED).sort(),
    );
    expect(found.every(r => !r.hasBar)).toBe(true);
  });
});
