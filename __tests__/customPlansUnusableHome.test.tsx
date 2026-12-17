/**
 * R9-754 — Home over a stored `@custom_plans` that a backup file brought
 * (it travels since S163, and nothing checked it): `[null]` made
 * `useCustomPlans` consumers throw, and a plan without `days` threw in «Mis
 * planes» (`plan.days…`). Home is the first screen, so the app fell into the
 * error boundary on every launch. Now the provider keeps only the plans a
 * screen can show: Home draws the good ones.
 *
 * Lo REAL: the Home screen, `CustomPlansProvider` and
 * `ReadingProgressProvider` (with the AsyncStorage
 * mock of `jest.setup.js`). Lo sustituido: the rest of Home's providers and
 * cards (the harness, `helpers/homeHarness`); the plan card shows its name
 * in a `Text` (as the real card does).
 */
import {home, flush} from './helpers/homeHarness';
import {render, screen} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The focus runs Home's data load once (it ends the loading skeleton).
jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('onMount'),
);
// The plan card shows its name in a `Text` (as the real card does).
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial({ReadingPlanCard: 'name'}),
);
jest.mock('@hooks/useTheme', () =>
  require('./helpers/homeHarness').fakeTheme(),
);
jest.mock('@context/FavoritesContext', () =>
  require('./helpers/homeHarness').fakeFavorites(),
);

import HomeScreen from '../app/(tabs)/index';
import {CustomPlansProvider} from '../src/context/CustomPlansContext';
import {ReadingProgressProvider} from '../src/context/ReadingProgressContext';
import {customPlanFromBundle} from '../src/lib/reading/customPlans';
import {makeCustomPlanBundle} from '../src/lib/together';

const GOOD = customPlanFromBundle(
  makeCustomPlanBundle('Romanos corto', [[[45, 1]], [[45, 2]]]),
)!;
const OTHER = customPlanFromBundle(
  makeCustomPlanBundle('Salmos breves', [[[19, 1]], [[19, 2]]]),
)!;
const {days: _days, ...NO_DAYS} = OTHER;

async function openHomeWith(list: unknown[]) {
  await AsyncStorage.setItem('@custom_plans', JSON.stringify(list));
  render(
    <ReadingProgressProvider>
      <CustomPlansProvider>
        <HomeScreen />
      </CustomPlansProvider>
    </ReadingProgressProvider>,
  );
  await flush(6);
}
const cards = () =>
  screen
    .queryAllByTestId('plan-card')
    .map(n => ([] as unknown[]).concat(n.props.children).join(''))
    .filter(s => /^(Romanos corto|Salmos breves)\|/.test(s));

beforeEach(async () => {
  await AsyncStorage.clear();
  // No verse of the day; a plan the reader has started: Home reads the next
  // day's readings.
  home.data.verse = null;
  home.data.planStartedAt = '2026-11-01T12:00:00.000Z';
});

describe('R9-754 — Home over an unusable custom plan list', () => {
  it('a null entry: Home opens and draws the good plan', async () => {
    await openHomeWith([null, GOOD]);
    expect(cards()).toEqual([expect.stringMatching(/^Romanos corto\|/)]);
  });

  it('a plan without days: Home opens and draws the good plan', async () => {
    await openHomeWith([NO_DAYS, GOOD]);
    expect(cards()).toEqual([expect.stringMatching(/^Romanos corto\|/)]);
  });

  it('CONTROL: two good plans are both drawn, with their next day', async () => {
    await openHomeWith([OTHER, GOOD]);
    expect(cards()).toEqual([
      expect.stringMatching(/^Salmos breves\|.*Salmos 1/),
      expect.stringMatching(/^Romanos corto\|.*Romanos 1/),
    ]);
  });
});
