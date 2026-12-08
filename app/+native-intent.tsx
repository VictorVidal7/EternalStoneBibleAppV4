/**
 * 🔗 Expo Router native-intent hook — Android App Links (autoVerify).
 *
 * Once the `eternalstonebible.github.io` domain is verified (Digital Asset
 * Links + the autoVerify intent-filter), tapping a share link opens it DIRECTLY
 * in the app, with no browser flash. But the share payload rides in the URL
 * **#fragment** (`…/o/#d=<payload>`), which Expo Router does not parse into
 * route params.
 *
 * `redirectSystemPath` runs on the RAW incoming URL — for both the cold-start
 * deep link (`initial: true`) and runtime `'url'` events (`initial: false`) —
 * BEFORE Expo Router matches a route. So here we recover the payload and
 * rewrite the URL to the join screen, exactly as the in-browser redirector
 * would (the join screen already forwards `study` bundles to their viewer, so
 * one route covers every bundle type). Every other URL — notably the
 * `eternalbible://` scheme links Expo Router already routes natively — passes
 * through untouched, except a runtime link to the devotional while one is
 * already open under another screen (R9-775, below).
 *
 * Per the Expo Router docs a throw here can crash the app, so the logic is
 * wrapped defensively (it also never throws by construction).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */
import {router, type NativeIntent} from 'expo-router';
// Internal (expo-router has no `exports` map): the only hook-free read of the
// live stack. If this module path moves in an expo-router upgrade, Metro and
// jest fail to bundle (a static import: the try/catch cannot catch that); the
// try/catch below only covers a renamed or undefined `store` export.
import {store} from 'expo-router/build/global-state/store';
import {extractSharedLinkPayload} from '@lib/together';

const DEVOTIONAL_ROUTE = 'features/devotional/index';

/** `eternalbible://features/devotional` (exact: not `devotional-shared`). */
function isDevotionalLink(path: string): boolean {
  const bare = path
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/^\/+|\/+$/g, '');
  return bare === 'features/devotional' || bare === DEVOTIONAL_ROUTE;
}

type StackNode = {routes?: {name: string; state?: StackNode}[]};

/** True when a devotional sits in a stack with another screen above it. */
function devotionalBelowTop(state: StackNode | undefined): boolean {
  const routes = state?.routes ?? [];
  const at = routes.findIndex(r => r.name === DEVOTIONAL_ROUTE);
  if (at !== -1) return at < routes.length - 1;
  return routes.some(r => devotionalBelowTop(r.state));
}

export const redirectSystemPath: NonNullable<
  NativeIntent['redirectSystemPath']
> = ({path, initial}) => {
  try {
    const payload = extractSharedLinkPayload(path);
    if (payload) return `/features/together?d=${payload}`;
    // R9-775 — a runtime `eternalbible://features/devotional` with another
    // screen above an open devotional is a NAVIGATE that pushes a second
    // builder: two drafts that overwrite each other. Pop back to the open one
    // instead (a plain pop: no screen moves, unlike `dangerouslySingular`).
    if (
      !initial &&
      isDevotionalLink(path) &&
      devotionalBelowTop(store.state as StackNode | undefined)
    ) {
      router.dismissTo('/features/devotional');
      return null;
    }
  } catch {
    // Never let URL handling crash the launch — fall through to the raw path.
  }
  return path;
};
