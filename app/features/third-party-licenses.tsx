/**
 * LICENCIAS DE TERCEROS (R9-554) — the open-source notices the app ships
 * with: the licenses of its JavaScript components, as a GENERATED list.
 *
 * The data is `src/data/thirdPartyLicenses.json`, written by
 * `scripts/build-third-party-licenses.js` from `package-lock.json` and the
 * installed packages (regenerate with `node scripts/build-third-party-licenses.js`;
 * `__tests__/thirdPartyLicensesList.test.ts` fails when it goes stale). The
 * screen says only what was measured: each package's declared license and
 * the license/NOTICE text it carries, or «sin texto en el paquete». It does
 * not claim to be complete — the native Android libraries (Maven) are not
 * in the list yet, and the line at the top says so.
 *
 * R9-554 (fuentes) — the icon fonts the app ships through
 * `@expo/vector-icons` carry no license text in the package (its LICENSE
 * files are the MIT of the code). Entypo+ and Font Awesome come from a
 * separate, hand-copied file, `src/data/iconFontLicenses.json` (same shape;
 * texts copied verbatim from their sources), listed FIRST, before the
 * generated packages. Entypo+ has no version: its rows show the name alone.
 *
 * Two steps in one route: the searchable list, and one package's texts.
 * Android back (useBackHandlerStep) and the header arrow close the texts
 * first, then leave the screen.
 *
 * Route: `/features/third-party-licenses`.
 */
import {useCallback, useMemo, useState} from 'react';
import {
  View,
  FlatList,
  ScrollView,
  TextInput,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import {Stack, useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {LinearGradient} from 'expo-linear-gradient';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {useBackHandlerStep} from '@hooks/useBackHandlerStep';
import {AppText} from '@components/ui/AppText';
import {centeredMaxWidth} from '@/styles/responsive';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
} from '@/styles/designTokens';

type TextRef = {file: string; hash: string};
type ThirdPartyPackage = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: TextRef[];
  noticeTexts: TextRef[];
};
type LicenseList = {
  packages: ThirdPartyPackage[];
  texts: Record<string, string>;
};

// Required on first render, not at module load: the list is ~0.7 MB and
// only this screen needs it.
let cachedList: LicenseList | null = null;
function loadList(): LicenseList {
  if (!cachedList) {
    const generated: LicenseList = require('../../src/data/thirdPartyLicenses.json');
    const fonts: LicenseList = require('../../src/data/iconFontLicenses.json');
    cachedList = {
      packages: [...fonts.packages, ...generated.packages],
      texts: {...generated.texts, ...fonts.texts},
    };
  }
  return cachedList;
}

/** Name and version; the name alone when there is no version (Entypo+). */
const nameVersion = (p: ThirdPartyPackage) =>
  p.version ? `${p.name} ${p.version}` : p.name;

export default function ThirdPartyLicensesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {colors, gradient, highContrast} = useTheme();
  const {t} = useLanguage();
  const tl = t.thirdPartyLicenses;
  const list = useMemo(loadList, []);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ThirdPartyPackage | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list.packages;
    // Exact name first, then names that start with it, then the rest that
    // contain it (in the name or the license); alphabetical within each.
    const rank = (p: ThirdPartyPackage) => {
      const name = p.name.toLowerCase();
      if (name === q) return 0;
      if (name.startsWith(q)) return 1;
      if (name.includes(q)) return 2;
      return (p.license ?? '').toLowerCase().includes(q) ? 3 : -1;
    };
    return list.packages
      .map(p => ({p, r: rank(p)}))
      .filter(x => x.r >= 0)
      .sort((a, b) => a.r - b.r)
      .map(x => x.p);
  }, [list, query]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/' as never);
  }, [router]);

  const goBack = () => {
    if (selected) setSelected(null);
    else leave();
  };

  useBackHandlerStep(() => {
    if (selected) {
      setSelected(null);
      return true;
    }
    return false;
  });

  const headerGradient: readonly [string, string, ...string[]] = highContrast
    ? (gradient.headerColors as readonly [string, string, ...string[]])
    : [colors.primary, colors.primaryDark];

  const licenseLabel = (p: ThirdPartyPackage) =>
    p.license ?? tl.licenseUndeclared;

  const renderTexts = (p: ThirdPartyPackage) => {
    const blocks = [
      ...p.licenseTexts.map(ref => ({ref, notice: false})),
      ...p.noticeTexts.map(ref => ({ref, notice: true})),
    ];
    if (blocks.length === 0) {
      return (
        <AppText
          scaleRole="body"
          style={[styles.noText, {color: colors.textSecondary}]}>
          {tl.noTextDetail}
        </AppText>
      );
    }
    return blocks.map(({ref, notice}) => (
      <View
        key={(notice ? 'n:' : 'l:') + ref.file}
        style={[
          styles.textBlock,
          {backgroundColor: colors.card, borderColor: colors.border},
        ]}>
        <AppText
          scaleRole="compact"
          style={[styles.fileName, {color: colors.textSecondary}]}>
          {notice ? `${tl.noticeHeading} · ${ref.file}` : ref.file}
        </AppText>
        <AppText
          scaleRole="body"
          selectable
          style={[styles.licenseText, {color: colors.text}]}>
          {list.texts[ref.hash]}
        </AppText>
      </View>
    ));
  };

  return (
    <>
      <Stack.Screen options={{headerShown: false}} />
      <View style={[styles.container, {backgroundColor: colors.background}]}>
        <LinearGradient
          colors={headerGradient}
          start={{x: 0, y: 0}}
          end={{x: 0, y: 1}}
          style={[styles.header, {paddingTop: insets.top + spacing.md}]}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={goBack}
            accessibilityRole="button"
            accessibilityLabel={t.bible.back}>
            <Ionicons name="arrow-back" size={24} color={staticColors.white} />
          </TouchableOpacity>
          <AppText scaleRole="compact" style={styles.headerLabel}>
            {selected ? tl.title : tl.subtitle}
          </AppText>
          <AppText
            scaleRole="display"
            style={styles.headerTitle}
            accessibilityRole="header">
            {selected ? nameVersion(selected) : tl.title}
          </AppText>
        </LinearGradient>

        {selected ? (
          <ScrollView
            contentContainerStyle={[
              styles.content,
              {paddingBottom: insets.bottom + spacing['2xl']},
              centeredMaxWidth(),
            ]}>
            <AppText style={[styles.detailLicense, {color: colors.text}]}>
              {licenseLabel(selected)}
            </AppText>
            {renderTexts(selected)}
          </ScrollView>
        ) : (
          <FlatList
            data={filtered}
            keyExtractor={p => `${p.name}@${p.version}`}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.content,
              {paddingBottom: insets.bottom + spacing['2xl']},
              centeredMaxWidth(),
            ]}
            ListHeaderComponent={
              <View style={styles.listHeader}>
                <AppText
                  scaleRole="body"
                  style={[styles.scope, {color: colors.textSecondary}]}>
                  {tl.scopeNote}
                </AppText>
                <View
                  style={[
                    styles.searchBar,
                    {backgroundColor: colors.card, borderColor: colors.border},
                  ]}>
                  <Ionicons
                    name="search"
                    size={18}
                    color={colors.textSecondary}
                  />
                  <TextInput
                    style={[styles.searchInput, {color: colors.text}]}
                    value={query}
                    onChangeText={setQuery}
                    placeholder={tl.searchPlaceholder}
                    placeholderTextColor={colors.textTertiary}
                    returnKeyType="search"
                    autoCorrect={false}
                    autoCapitalize="none"
                    accessibilityLabel={tl.searchPlaceholder}
                  />
                </View>
                <AppText
                  scaleRole="compact"
                  style={[styles.count, {color: colors.textTertiary}]}>
                  {filtered.length === 1
                    ? tl.countLabelOne
                    : tl.countLabel.replace(
                        '{{count}}',
                        String(filtered.length),
                      )}
                </AppText>
              </View>
            }
            ListEmptyComponent={
              <AppText style={[styles.noText, {color: colors.textSecondary}]}>
                {tl.noResults}
              </AppText>
            }
            renderItem={({item}) => {
              const hasText = item.licenseTexts.length > 0;
              return (
                <TouchableOpacity
                  style={[
                    styles.row,
                    {backgroundColor: colors.card, borderColor: colors.border},
                  ]}
                  onPress={() => setSelected(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`${nameVersion(item)}, ${licenseLabel(item)}${hasText ? '' : `, ${tl.noText}`}`}
                  accessibilityHint={tl.openHint}>
                  <View style={styles.rowMain}>
                    <AppText
                      style={[styles.rowName, {color: colors.text}]}
                      numberOfLines={1}>
                      {item.name}
                    </AppText>
                    <AppText
                      scaleRole="compact"
                      style={[styles.rowMeta, {color: colors.textSecondary}]}>
                      {item.version
                        ? `${item.version} · ${licenseLabel(item)}`
                        : licenseLabel(item)}
                      {hasText ? '' : ` · ${tl.noText}`}
                    </AppText>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={colors.textTertiary}
                  />
                </TouchableOpacity>
              );
            }}
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  header: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
    borderBottomLeftRadius: borderRadius.xl,
    borderBottomRightRadius: borderRadius.xl,
  },
  backButton: {width: 40, height: 40, justifyContent: 'center'},
  headerLabel: {
    color: staticColors.glassWhite95,
    fontSize: fontSizes.sm,
    fontWeight: '600',
    marginTop: spacing.xs,
  },
  headerTitle: {
    color: staticColors.white,
    fontSize: fontSizes['2xl'],
    fontWeight: '800',
  },
  content: {padding: spacing.lg, gap: spacing.sm},
  listHeader: {gap: spacing.md, marginBottom: spacing.sm},
  scope: {fontSize: fontSizes.sm, lineHeight: 20},
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderRadius: borderRadius.lg,
  },
  searchInput: {flex: 1, paddingVertical: spacing.sm, fontSize: fontSizes.base},
  count: {fontSize: fontSizes.xs},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: borderRadius.lg,
  },
  rowMain: {flex: 1},
  rowName: {fontSize: fontSizes.base, fontWeight: '600'},
  rowMeta: {fontSize: fontSizes.sm, marginTop: 2},
  detailLicense: {fontSize: fontSizes.lg, fontWeight: '700'},
  noText: {fontSize: fontSizes.base, lineHeight: 22},
  textBlock: {
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    gap: spacing.sm,
  },
  fileName: {fontSize: fontSizes.xs, fontWeight: '700'},
  licenseText: {fontSize: fontSizes.sm, lineHeight: 19},
});
