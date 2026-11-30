/**
 * R9-159 — no suite builds the mocked `useRouter()` as a new object per call.
 *
 * The real `useRouter()` returns one stable object (expo-router's `router`
 * singleton). A mock written as `useRouter: () => ({push: …})` hands every
 * render a fresh one, so every `useCallback` / `useEffect` that lists `router`
 * is rebuilt on every render and can never go stale in the test: a handler
 * missing a dependency passes green. ESLint carries no
 * `react-hooks/exhaustive-deps`, so these suites are the only net. S195 moved
 * every suite to one `mockRouter` declared outside the mock factory (the
 * pattern of prepTableScreenPassageKeying.test.tsx); this keeps it that way.
 *
 * It PARSES the suites (`ts.createSourceFile`, no type-check, nothing mounted),
 * so a comment or a string that spells the old pattern is not a finding. It
 * reads every way a suite can hand the screen a `useRouter`: the property of a
 * mock (`useRouter: …`, `useRouter() {…}`, `{useRouter}`), and
 * `.mockImplementation` / `.mockReturnValue` on `useRouter` itself. A form it
 * cannot read (say, `() => makeRouter()`) fails as UNREADABLE instead of
 * passing: an unread form is exactly as dangerous as a fresh one.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const REPO_ROOT = path.resolve(__dirname, '..');
// `__mocks__` too: a shared expo-router mock there would reach every suite.
const SEARCH_ROOTS = ['__tests__', '__mocks__'];

/**
 * Suites allowed to keep a non-stable router, each with its reason. Checked
 * below: an exception that stops being true fails, so it cannot outlive it.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {};

type Verdict = 'stable' | 'fresh' | 'unreadable';

interface Finding {
  line: number;
  verdict: Verdict;
  text: string;
}

type FunctionLike =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration;

const isFunctionLike = (n: ts.Node): n is FunctionLike =>
  ts.isArrowFunction(n) ||
  ts.isFunctionExpression(n) ||
  ts.isFunctionDeclaration(n) ||
  ts.isMethodDeclaration(n);

const worst = (vs: Verdict[]): Verdict =>
  vs.includes('fresh')
    ? 'fresh'
    : vs.includes('unreadable')
      ? 'unreadable'
      : 'stable';

function unwrap(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e) ||
    ts.isNonNullExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

const nameOf = (n: ts.PropertyName | ts.BindingName): string | undefined =>
  ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : undefined;

/** Every return and local `const` of `fn`, not those of nested functions. */
function bodyOf(fn: FunctionLike): {
  returns: ts.ReturnStatement[];
  locals: Map<string, ts.Expression>;
} {
  const returns: ts.ReturnStatement[] = [];
  const locals = new Map<string, ts.Expression>();
  const visit = (n: ts.Node): void => {
    if (isFunctionLike(n)) return;
    if (ts.isReturnStatement(n)) returns.push(n);
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const name = nameOf(n.name);
      if (name) locals.set(name, n.initializer);
    }
    ts.forEachChild(n, visit);
  };
  if (fn.body) ts.forEachChild(fn.body, visit);
  return {returns, locals};
}

function routerFindings(fileName: string, source: string): Finding[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    /\.[jt]sx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  // File-wide declarations by name, to resolve `useRouter: mockUseRouter`.
  const declared = new Map<string, ts.Node>();
  const collect = (n: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(n) && n.initializer) ||
      ts.isFunctionDeclaration(n) ||
      ts.isImportSpecifier(n)
    ) {
      const name = n.name && nameOf(n.name);
      if (name && !declared.has(name)) declared.set(name, n);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);

  /** What one call to `fn` returns: a new object, or one that already exists. */
  const returnsOf = (fn: FunctionLike, depth: number): Verdict => {
    if (!fn.body) return 'unreadable';
    const {returns, locals} = bodyOf(fn);
    const value = (e: ts.Expression, d: number): Verdict => {
      e = unwrap(e);
      if (
        ts.isObjectLiteralExpression(e) ||
        ts.isArrayLiteralExpression(e) ||
        ts.isNewExpression(e)
      ) {
        return 'fresh';
      }
      if (ts.isConditionalExpression(e)) {
        return worst([value(e.whenTrue, d), value(e.whenFalse, d)]);
      }
      if (ts.isIdentifier(e)) {
        // A `const r = {…}` inside the function is one object PER CALL.
        const local = locals.get(e.text);
        return local && d < 5 ? value(local, d + 1) : 'stable';
      }
      if (
        ts.isPropertyAccessExpression(e) ||
        ts.isElementAccessExpression(e) ||
        e.kind === ts.SyntaxKind.NullKeyword
      ) {
        return 'stable';
      }
      return 'unreadable';
    };
    if (!ts.isBlock(fn.body)) return value(fn.body, depth);
    if (returns.length === 0) return 'stable'; // returns undefined
    return worst(
      returns.map(r => (r.expression ? value(r.expression, depth) : 'stable')),
    );
  };

  /** `e` is the hook itself (a function): what does calling it return? */
  const hookValue = (e: ts.Expression, depth = 0): Verdict => {
    if (depth > 5) return 'unreadable';
    e = unwrap(e);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
      return returnsOf(e, depth);
    }
    if (ts.isCallExpression(e)) {
      const callee = e.expression;
      const arg = e.arguments[0];
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        // Evaluated ONCE: every call returns that same object.
        if (method === 'mockReturnValue' || method === 'mockReturnValueOnce') {
          return 'stable';
        }
        if (
          method === 'mockImplementation' ||
          method === 'mockImplementationOnce' ||
          (method === 'fn' && callee.expression.getText(sf) === 'jest')
        ) {
          return arg ? hookValue(arg, depth + 1) : 'stable';
        }
      }
      return 'unreadable';
    }
    if (ts.isIdentifier(e)) {
      const decl = declared.get(e.text);
      if (!decl) return 'unreadable';
      if (ts.isImportSpecifier(decl)) return 'stable'; // the real hook
      if (ts.isFunctionDeclaration(decl)) return returnsOf(decl, depth + 1);
      if (ts.isVariableDeclaration(decl) && decl.initializer) {
        return hookValue(decl.initializer, depth + 1);
      }
    }
    return 'unreadable';
  };

  /** `useRouter`, `jest.mocked(useRouter)`, `jest.spyOn(x, 'useRouter')`… */
  const isUseRouter = (e: ts.Expression): boolean => {
    e = unwrap(e);
    if (ts.isIdentifier(e)) return e.text === 'useRouter';
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'useRouter';
    if (ts.isCallExpression(e)) {
      return e.arguments.some(
        a =>
          (ts.isStringLiteral(a) && a.text === 'useRouter') ||
          (ts.isIdentifier(a) && a.text === 'useRouter'),
      );
    }
    return false;
  };

  const findings: Finding[] = [];
  const add = (node: ts.Node, verdict: Verdict): void => {
    findings.push({
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      verdict,
      text: node.getText(sf).replace(/\s+/g, ' ').slice(0, 90),
    });
  };
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && nameOf(n.name) === 'useRouter') {
      add(n, hookValue(n.initializer));
    } else if (ts.isMethodDeclaration(n) && nameOf(n.name) === 'useRouter') {
      add(n, returnsOf(n, 0));
    } else if (
      ts.isShorthandPropertyAssignment(n) &&
      n.name.text === 'useRouter'
    ) {
      add(n, hookValue(n.name));
    } else if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      /^mock(Implementation|ReturnValue)(Once)?$/.test(
        n.expression.name.text,
      ) &&
      isUseRouter(n.expression.expression)
    ) {
      add(n, hookValue(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return findings;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.[jt]sx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (absolute: string): string =>
  path.relative(REPO_ROOT, absolute).split(path.sep).join('/');

const scanned = SEARCH_ROOTS.flatMap(root =>
  walk(path.join(REPO_ROOT, root)),
).map(file => ({
  file: rel(file),
  findings: routerFindings(file, fs.readFileSync(file, 'utf8')),
}));

const REASON: Record<Exclude<Verdict, 'stable'>, string> = {
  fresh:
    'a NEW router object per call (declare one mockRouter outside the factory and return it)',
  unreadable:
    'a useRouter the guard cannot read (return a module-level mockRouter, or teach the guard)',
};

describe('R9-159 — the mocked router is one stable object', () => {
  it('no suite hands useRouter() a new object per call', () => {
    const offenders = scanned.flatMap(({file, findings}) =>
      file in EXCEPTIONS
        ? []
        : findings
            .filter(f => f.verdict !== 'stable')
            .map(
              f =>
                `${file}:${f.line} — ${REASON[f.verdict as 'fresh']}: ${f.text}`,
            ),
    );
    expect(offenders).toEqual([]);
  });

  it('reads the reference suite (the scan is not looking at nothing)', () => {
    // R9-67's lesson: a reader that sees zero definitions always passes.
    const reference = scanned.find(
      s => s.file === '__tests__/prepTableScreenPassageKeying.test.tsx',
    );
    expect(reference?.findings.map(f => f.verdict)).toEqual(['stable']);
    const read = scanned.filter(s => s.findings.length > 0).length;
    expect(read).toBeGreaterThan(50);
  });

  it('has no stale exceptions', () => {
    for (const file of Object.keys(EXCEPTIONS)) {
      const entry = scanned.find(s => s.file === file);
      expect(entry).toBeDefined();
      expect(entry?.findings.some(f => f.verdict !== 'stable')).toBe(true);
    }
  });

  describe('the reader itself, against synthetic sources', () => {
    const verdicts = (source: string): Verdict[] =>
      routerFindings('probe.tsx', source).map(f => f.verdict);
    const inMock = (body: string): string =>
      `jest.mock('expo-router', () => ${body});\n`;

    it('flags the old pattern, `() => ({…})`', () => {
      expect(
        verdicts(inMock('({useRouter: () => ({push: jest.fn()})})')),
      ).toEqual(['fresh']);
    });

    it('flags `jest.fn(() => ({…}))` and `.mockImplementation(() => ({…}))`', () => {
      expect(
        verdicts(inMock('({useRouter: jest.fn(() => ({push: jest.fn()}))})')),
      ).toEqual(['fresh']);
      expect(
        verdicts(
          "import {useRouter} from 'expo-router';\n" +
            'jest.mocked(useRouter).mockImplementation(() => ({push: jest.fn()}));\n' +
            "jest.spyOn(ExpoRouter, 'useRouter').mockImplementation(() => ({back}));\n",
        ),
      ).toEqual(['fresh', 'fresh']);
    });

    it('flags a block body that returns a new object, directly or via a local', () => {
      expect(
        verdicts(
          inMock('({useRouter: () => { return {push: jest.fn()}; }})') +
            inMock(
              '({useRouter() { const r = {push: jest.fn()}; return r; }})',
            ) +
            inMock('({useRouter: function () { return {back: jest.fn()}; }})'),
        ),
      ).toEqual(['fresh', 'fresh', 'fresh']);
    });

    it('flags a hook declared elsewhere, by name or as a shorthand', () => {
      expect(
        verdicts(
          'const mockUseRouter = () => ({push: jest.fn()});\n' +
            inMock('({useRouter: mockUseRouter})') +
            inMock('{ const useRouter = () => ({back}); return {useRouter}; }'),
        ),
      ).toEqual(['fresh', 'fresh']);
    });

    it('passes every stable form the repo uses (the control)', () => {
      expect(
        verdicts(
          'const mockRouter = {push: jest.fn()};\n' +
            inMock('({useRouter: () => mockRouter})') +
            inMock('({useRouter: () => mockStable.router})') +
            inMock(
              '{ const router = {push: jest.fn()}; return {useRouter: () => router}; }',
            ) +
            inMock(
              '({useRouter: jest.fn().mockReturnValue({push: jest.fn()})})',
            ),
        ),
      ).toEqual(['stable', 'stable', 'stable', 'stable']);
    });

    it('ignores the old pattern in a comment or a string', () => {
      expect(
        verdicts(
          '// was: useRouter: () => ({push: jest.fn()}),\n' +
            "const doc = 'useRouter: () => ({push})';\n" +
            '/* useRouter: () => ({back}) */\n',
        ),
      ).toEqual([]);
    });

    it('reports a form it cannot read as UNREADABLE, not as stable', () => {
      expect(verdicts(inMock('({useRouter: () => makeRouter()})'))).toEqual([
        'unreadable',
      ]);
    });
  });
});
