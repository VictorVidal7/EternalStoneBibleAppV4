/**
 * R9-953 (S234) — what a bottom sheet must keep on screen when what it holds
 * grows past the screen (a note of 200 000 characters, 201 collections).
 *
 * `@testing-library/react-native` lays nothing out, so this reads the shape
 * that decides it, on the rendered host tree, from an element up to its
 * sheet (the focus-trapped container, `focusTrapProps`):
 *
 * - `capped`: the sheet has a height limit (`maxHeight`/`height`). Without
 *   one it grows with its content and pushes its ends off the screen (the
 *   symptom of R9-953: the title, the X and «Guardar» out of view).
 * - `scrollsInside`: the element sits in a region that scrolls in place (a
 *   ScrollView, or a multiline field, which scrolls its own text) and the
 *   outermost such region, and every box between it and the sheet, can give
 *   way under the cap (`flexShrink`). Without that, the cap would clip the
 *   sheet instead.
 * - `staysInView`: nothing between the element and the sheet scrolls or
 *   gives way, so a capped sheet always shows it, whatever else grows.
 */
import {Dimensions, StyleSheet} from 'react-native';
import type {ReactTestInstance} from 'react-test-renderer';

type Style = {
  display?: string;
  maxHeight?: unknown;
  height?: unknown;
  flex?: number;
  flexShrink?: number;
  flexGrow?: number;
};

const styleOf = (n: ReactTestInstance): Style =>
  (StyleSheet.flatten(n.props.style) as Style | undefined) ?? {};
/**
 * A host box that takes part in layout. `display: 'contents'` boxes (the
 * live-markdown field's decorator view) are left out, as Yoga leaves them
 * out: their children are laid out by the box above them.
 */
const isHost = (n: ReactTestInstance) =>
  typeof n.type === 'string' && styleOf(n).display !== 'contents';

/** The sheet around `el`: its nearest focus-trapped host ancestor. */
export function sheetOf(el: ReactTestInstance): ReactTestInstance {
  let n: ReactTestInstance | null = el;
  while (n) {
    if (isHost(n) && n.props.accessibilityViewIsModal === true) return n;
    n = n.parent;
  }
  throw new Error('the element is not inside a focus-trapped sheet');
}

/** The host boxes from `el` (included) up to its sheet (excluded). */
function boxesUpToSheet(el: ReactTestInstance): ReactTestInstance[] {
  const sheet = sheetOf(el);
  const out: ReactTestInstance[] = [];
  let n: ReactTestInstance | null = el;
  while (n && n !== sheet) {
    if (isHost(n)) out.push(n);
    n = n.parent;
  }
  return out;
}

/**
 * A height limit that does bound: a share of the parent up to 100 %, or a
 * number under the window's height. `maxHeight: '200%'` or `100000` is a
 * limit only in name: the sheet still grows past the screen.
 */
function bounds(v: unknown): boolean {
  if (typeof v === 'number') {
    return v > 0 && v < Dimensions.get('window').height;
  }
  if (typeof v === 'string') {
    const m = /^(\d+(?:\.\d+)?)%$/.exec(v.trim());
    return !!m && Number(m[1]) > 0 && Number(m[1]) <= 100;
  }
  return false;
}

/** A vertical ScrollView the person can scroll. */
const isVerticalScroll = (n: ReactTestInstance) =>
  (n.type as unknown) === 'RCTScrollView' &&
  n.props.scrollEnabled !== false &&
  n.props.horizontal !== true;

const scrollsInPlace = (n: ReactTestInstance) =>
  isVerticalScroll(n) ||
  // A multiline field taller than its box scrolls its own text.
  (n.props.multiline === true && 'onChangeText' in n.props);

function hostParent(n: ReactTestInstance): ReactTestInstance | null {
  let p = n.parent;
  while (p && !isHost(p)) p = p.parent;
  return p;
}

/**
 * Gives way in HEIGHT: shrinks, in a parent that stacks its children (a
 * column). A `flex: 1` title in a row (the header) shares the row's width,
 * not the sheet's height.
 */
const givesWay = (n: ReactTestInstance) => {
  const parent = hostParent(n);
  const dir = parent
    ? (StyleSheet.flatten(parent.props.style) as {flexDirection?: string})
        ?.flexDirection
    : undefined;
  if (dir === 'row' || dir === 'row-reverse') return false;
  const s = styleOf(n);
  return (s.flexShrink ?? 0) > 0 || (s.flex ?? 0) > 0;
};

export function capped(el: ReactTestInstance): boolean {
  const s = styleOf(sheetOf(el));
  return bounds(s.maxHeight) || bounds(s.height);
}

export function scrollsInside(el: ReactTestInstance): boolean {
  const boxes = boxesUpToSheet(el);
  // The outermost region that scrolls: a field may scroll its own text and
  // sit in a body that scrolls too; the body is what gives way to the cap.
  let region = -1;
  boxes.forEach((n, i) => {
    if (scrollsInPlace(n)) region = i;
  });
  if (region < 0) return false;
  return boxes.slice(region).every(givesWay);
}

/**
 * A multiline field with a height limit of its own: past it the field
 * scrolls its text, instead of growing as tall as the text.
 */
export function scrollsItsOwnText(el: ReactTestInstance): boolean {
  const s = styleOf(el);
  return (
    el.props.multiline === true && (bounds(s.maxHeight) || bounds(s.height))
  );
}

/**
 * A tap on `el` with the keyboard up reaches it: every ScrollView between it
 * and its sheet keeps taps for a child that handles them
 * (`keyboardShouldPersistTaps` 'handled' or 'always'). With the default
 * ('never') the first tap only closes the keyboard and the chip is not
 * pressed; before R9-953 there was no ScrollView there, and one tap did.
 */
export function tapsWithKeyboardUp(el: ReactTestInstance): boolean {
  return boxesUpToSheet(el).every(
    n =>
      (n.type as unknown) !== 'RCTScrollView' ||
      n.props.keyboardShouldPersistTaps === 'handled' ||
      n.props.keyboardShouldPersistTaps === 'always',
  );
}

export function staysInView(el: ReactTestInstance): boolean {
  return boxesUpToSheet(el).every(n => !scrollsInPlace(n) && !givesWay(n));
}

/**
 * «Con una nota corta, las hojas se ven como hoy»: a region that scrolls
 * hugs its content (no `flexGrow`), and the sheet has no fixed height, so
 * a short note or a few collections do not stretch it to the cap.
 */
export function hugsShortContent(el: ReactTestInstance): boolean {
  const sheetStyle = styleOf(sheetOf(el));
  if (sheetStyle.height !== undefined) return false;
  return boxesUpToSheet(el).every(n => {
    const s = styleOf(n);
    return (s.flexGrow ?? 0) === 0 && (s.flex ?? 0) <= 0;
  });
}

/** One line per element, so a failure says which end and why. */
export function sheetReport(els: Record<string, ReactTestInstance>) {
  const out: Record<string, string> = {};
  for (const [name, el] of Object.entries(els)) {
    out[name] = [
      capped(el) ? 'capped' : 'NOT capped',
      scrollsInside(el) ? 'scrolls inside' : 'does not scroll',
      staysInView(el) ? 'stays in view' : 'can leave the view',
    ].join(', ');
  }
  return out;
}

/** The one of `els` drawn inside a sheet (the screen may show the same text). */
export function theOneInASheet(els: ReactTestInstance[]): ReactTestInstance {
  const inside = els.filter(el => {
    try {
      sheetOf(el);
      return true;
    } catch {
      return false;
    }
  });
  if (inside.length !== 1) {
    throw new Error(`${inside.length} of the elements are inside a sheet`);
  }
  return inside[0];
}

/**
 * `a` sits right above `b` in their sheet: nothing is laid out between
 * them (the cap notice next to «Guardar»).
 */
export function rightAbove(a: ReactTestInstance, b: ReactTestInstance) {
  const sheet = sheetOf(a);
  const top = (el: ReactTestInstance) => boxesUpToSheet(el).pop();
  const order: ReactTestInstance[] = [];
  const walk = (n: ReactTestInstance) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (isHost(c)) order.push(c);
      else walk(c);
    }
  };
  walk(sheet);
  const ia = order.indexOf(top(a) as ReactTestInstance);
  const ib = order.indexOf(top(b) as ReactTestInstance);
  return ia >= 0 && ib === ia + 1;
}
