/**
 * R9-775 — a runtime deep link to the devotional with another screen above an
 * open devotional must not stack a second builder.
 *
 * `eternalbible://features/devotional` reaches Expo Router as a NAVIGATE: with
 * the devotional on top it is reused, but with any screen above it a second
 * devotional is pushed, each with its own draft (what was typed in one was
 * overwritten when typing in the other). The real `+native-intent` hook in the
 * route map and `renderRouter`; the 'url' events are emitted through the
 * expo-linking listener Expo Router subscribes to. What is measured is the
 * root stack, read from the router state.
 */
import {Text} from 'react-native';
import {Stack, Tabs, router, useLocalSearchParams} from 'expo-router';
import {renderRouter, act, screen} from 'expo-router/testing-library';
import {redirectSystemPath} from '../app/+native-intent';
import {ETERNAL_WEB_BASE} from '../src/lib/together/bundle';

const S = (name: string) =>
  function Stub() {
    return <Text>{name}</Text>;
  };
function TogetherStub() {
  const {d} = useLocalSearchParams<{d?: string}>();
  return <Text>{d ? `together d=${d}` : 'together'}</Text>;
}
let emit: ((url: string) => void) | null = null;
function routes() {
  return {
    _layout: () => (
      <Stack screenOptions={{headerShown: false}}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="settings" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/settings': S('settings'),
    'features/devotional/index': S('devocional'),
    'features/devotional-shared/index': S('devocional compartido'),
    'features/together/index': TogetherStub,
    '+native-intent': {redirectSystemPath},
  };
}
const ExpoLinking = jest.requireActual('expo-linking');
beforeEach(() => {
  emit = null;
  jest.spyOn(ExpoLinking, 'addEventListener').mockImplementation(((
    _type: string,
    cb: (e: {url: string}) => void,
  ) => {
    emit = (url: string) => cb({url});
    return {remove() {}};
  }) as never);
});
afterEach(() => jest.restoreAllMocks());

type R = ReturnType<typeof renderRouter>;
const rootStack = (r: R) =>
  (
    (r.getRouterState()?.routes?.[0] as {state?: {routes: {name: string}[]}})
      ?.state?.routes ?? []
  ).map(x => x.name);
const DEV = 'features/devotional/index';
const TOGETHER = 'features/together/index';
async function drain() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
async function link(url: string) {
  await act(async () => emit!(url));
  await drain();
}

describe('R9-775 — the devotional deep link opens one devotional', () => {
  test('another screen above the devotional: the link pops back to it, no second one', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
    await link('eternalbible://features/together');
    expect(rootStack(r)).toEqual(['(tabs)', DEV, TOGETHER]);
    await link('eternalbible://features/devotional');
    expect(rootStack(r).filter(n => n === DEV)).toHaveLength(1);
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
    expect(screen.getByText('devocional')).toBeTruthy();
  });

  test('a pushed tab screen above the devotional: the link pops back to it', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    // prep's «go to settings» is `router.push('/(tabs)/settings')`.
    await act(async () => router.push('/(tabs)/settings' as never));
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)', DEV, '(tabs)']);
    await link('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('no devotional open: the link still opens one', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('no devotional open, another screen on top: the link opens one above it', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/together');
    await link('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', TOGETHER, DEV]);
  });

  test('the devotional on top: the link keeps one', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    await link('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('a devotional-shared link with a screen above an open devotional reaches its own screen (exact match, no pop)', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    await link('eternalbible://features/together');
    await link('eternalbible://features/devotional-shared?d=abc');
    expect(rootStack(r)).toEqual([
      '(tabs)',
      DEV,
      TOGETHER,
      'features/devotional-shared/index',
    ]);
  });

  test('the devotional link with a query or a trailing slash is still the devotional', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    await link('eternalbible://features/together');
    await link('eternalbible://features/devotional/?x=1');
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('a share link above an open devotional still goes to together with its payload', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    await link(`${ETERNAL_WEB_BASE}#d=abc`);
    expect(rootStack(r)).toEqual(['(tabs)', DEV, TOGETHER]);
    expect(screen.getByText('together d=abc')).toBeTruthy();
  });
});

describe('R9-775 — the hook alone', () => {
  test('cold start passes the devotional link through untouched', async () => {
    // Its own stack (a devotional with together above it), so `initial` is
    // the only thing that keeps the hook from popping, whatever ran before.
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await link('eternalbible://features/devotional');
    await link('eternalbible://features/together');
    expect(rootStack(r)).toEqual(['(tabs)', DEV, TOGETHER]);
    let out: string | null | undefined;
    await act(async () => {
      out = await redirectSystemPath({
        path: 'eternalbible://features/devotional',
        initial: true,
      });
    });
    await drain();
    expect(out).toBe('eternalbible://features/devotional');
    expect(rootStack(r)).toEqual(['(tabs)', DEV, TOGETHER]);
  });
});
