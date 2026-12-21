// screens/OrgSelectorScreen.tsx
//
// Step 1 of the new two-step login flow.
// Fetches the list of active orgs from the backend, lets the user search
// and pick theirs, then navigates to AuthScreen for the actual sign-in.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, StyleSheet, TextInput, TouchableOpacity, View, RefreshControl } from 'react-native'
import { Text } from '../components/Text';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/StackNavigator';
import ScreenContainer from '../components/ScreenContainer';
import { useOrg, OrgConfig } from '../src/org/OrgContext';
import { SHUTTLER_API_URL } from '../config';
import {
  PRIMARY_COLOR,
  WHITE,
  GRAY_50,
  GRAY_200,
  GRAY_300,
  GRAY_400,
  GRAY_500,
  GRAY_700,
  GRAY_900,
  DANGER_COLOR,
} from '../src/constants/theme';
import { borderRadius, spacing } from '../src/styles/common';
import Icon from 'react-native-vector-icons/MaterialIcons';

type Nav = NativeStackNavigationProp<RootStackParamList, 'OrgSelector' | 'CreateOrg'>;

/** How riders sign in to an org, in the words the sign-in screen uses. */
function signInLabel(authMethod: string): string {
  if (authMethod === 'saml') return 'Sign in with school account';
  if (authMethod === 'phone') return 'Sign in with phone number';
  return 'Sign in with email, Google, or Apple';
}

function OrgLogo({ uri, primaryColor }: { uri: string; primaryColor?: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  return (
    <View style={[styles.orgLogo, styles.orgLogoPlaceholder, { backgroundColor: `${primaryColor ?? PRIMARY_COLOR}22` }]}>
      {loading && !error && (
        <ActivityIndicator size="small" color={primaryColor ?? PRIMARY_COLOR} />
      )}
      {error ? (
        <Icon name="directions-bus" size={26} color={primaryColor ?? PRIMARY_COLOR} />
      ) : (
        <Image
          source={{ uri }}
          style={[styles.orgLogo, styles.orgLogoAbsolute]}
          resizeMode="contain"
          onLoad={() => setLoading(false)}
          onError={() => { setLoading(false); setError(true); }}
        />
      )}
    </View>
  );
}

export default function OrgSelectorScreen() {
  const navigation = useNavigation<Nav>();
  const { selectOrg } = useOrg();

  const [orgs, setOrgs] = useState<OrgConfig[]>([]);
  const [filtered, setFiltered] = useState<OrgConfig[]>([]);
  const [query, setQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  const loadOrgs = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const res = await fetch(`${SHUTTLER_API_URL}/orgs`);
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const data: OrgConfig[] = await res.json();
      if (!isMounted.current) return;
      setOrgs(data);
      setFiltered(data);
    } catch (e: any) {
      if (isMounted.current) setError('Could not load organizations. Check your connection.');
    } finally {
      if (isMounted.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => { loadOrgs(); }, []);

  const handleSearch = useCallback(
    (text: string) => {
      setQuery(text);
      const q = text.toLowerCase().trim();
      setFiltered(q ? orgs.filter((o) => o.name.toLowerCase().includes(q)) : orgs);
    },
    [orgs],
  );

  const handleSelect = useCallback(
    async (org: OrgConfig) => {
      await selectOrg(org);
      navigation.navigate('Auth', { orgId: org.orgId });
    },
    [navigation, selectOrg],
  );

  // Organization code: how riders find an org that isn't listed publicly
  // (e.g. a K-12 school). The code only finds the org — signing in still
  // needs an account, same as picking it from the list.
  const [showCodeEntry, setShowCodeEntry] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [isFindingCode, setIsFindingCode] = useState(false);

  const handleFindCode = useCallback(async () => {
    const cleaned = code.toUpperCase().replace(/[\s-]/g, '');
    if (cleaned.length !== 6) {
      setCodeError('Codes are 6 letters and numbers.');
      return;
    }
    setIsFindingCode(true);
    setCodeError(null);
    try {
      const res = await fetch(`${SHUTTLER_API_URL}/orgs/join/${encodeURIComponent(cleaned)}`);
      if (res.status === 429) {
        setCodeError('Too many tries. Wait a minute and try again.');
        return;
      }
      if (!res.ok) {
        setCodeError('No organization uses that code. Check it with your organization.');
        return;
      }
      const org: OrgConfig = await res.json();
      setShowCodeEntry(false);
      setCode('');
      await handleSelect(org);
    } catch {
      setCodeError('Could not check the code. Check your connection.');
    } finally {
      setIsFindingCode(false);
    }
  }, [code, handleSelect]);

  const header = (
    <View>
      <View style={styles.brandRow}>
        <View style={styles.brandMark}>
          <Icon name="directions-bus" size={16} color={WHITE} />
        </View>
        <Text style={styles.brandName}>Shuttler</Text>
      </View>

      <Text style={styles.title} accessibilityRole="header">Find your school or shuttle</Text>
      <Text style={styles.subtitle}>Pick your organization to see live buses and request stops.</Text>

      <View style={styles.searchRow}>
        <Icon name="search" size={20} color={GRAY_400} style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search by name"
          placeholderTextColor={GRAY_400}
          value={query}
          onChangeText={handleSearch}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          accessibilityLabel="Search organizations"
        />
      </View>

      {!isLoading && !error && filtered.length > 0 && (
        <Text style={styles.sectionLabel}>Organizations</Text>
      )}
    </View>
  );

  const footer = isLoading || error ? null : (
    <View>
      <Text style={styles.sectionLabel}>Don't see yours?</Text>
      <View style={styles.group}>
        {showCodeEntry ? (
          <View style={styles.codeBox}>
            <Text style={styles.codeLabel}>Enter the code your organization gave you</Text>
            <View style={styles.codeRow}>
              <TextInput
                style={styles.codeInput}
                placeholder="K7Q4MX"
                placeholderTextColor={GRAY_400}
                value={code}
                onChangeText={(t) => { setCode(t.toUpperCase()); setCodeError(null); }}
                autoCapitalize="characters"
                autoCorrect={false}
                autoFocus
                maxLength={8}
                returnKeyType="go"
                onSubmitEditing={handleFindCode}
                accessibilityLabel="Organization code"
              />
              <TouchableOpacity
                style={[styles.codeBtn, isFindingCode && { opacity: 0.6 }]}
                onPress={handleFindCode}
                disabled={isFindingCode}
                accessibilityRole="button"
              >
                {isFindingCode
                  ? <ActivityIndicator size="small" color={WHITE} />
                  : <Text style={styles.codeBtnText}>Find</Text>}
              </TouchableOpacity>
            </View>
            {codeError ? <Text style={styles.codeError}>{codeError}</Text> : null}
            <TouchableOpacity
              onPress={() => { setShowCodeEntry(false); setCode(''); setCodeError(null); }}
              accessibilityRole="button"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.codeCancel}>Cancel</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity
            style={styles.row}
            onPress={() => setShowCodeEntry(true)}
            activeOpacity={0.6}
            accessibilityRole="button"
          >
            <Icon name="vpn-key" size={20} color={PRIMARY_COLOR} style={styles.rowIcon} />
            <Text style={styles.rowText}>Enter an organization code</Text>
            <Icon name="chevron-right" size={22} color={GRAY_300} />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.row, styles.rowDivider]}
          onPress={() => navigation.navigate('CreateOrg')}
          activeOpacity={0.6}
          accessibilityRole="button"
        >
          <Icon name="add-circle-outline" size={20} color={PRIMARY_COLOR} style={styles.rowIcon} />
          <Text style={styles.rowText}>Request access for your organization</Text>
          <Icon name="chevron-right" size={22} color={GRAY_300} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const emptyState = isLoading ? (
    <ActivityIndicator style={styles.centered} size="large" color={PRIMARY_COLOR} />
  ) : error ? (
    <View style={styles.centered}>
      <Icon name="wifi-off" size={40} color={GRAY_300} />
      <Text style={styles.errorText}>{error}</Text>
      <TouchableOpacity style={styles.retryBtn} onPress={loadOrgs}>
        <Text style={styles.retryBtnText}>Try again</Text>
      </TouchableOpacity>
    </View>
  ) : (
    <View style={styles.centered}>
      <Icon name="search-off" size={36} color={GRAY_300} />
      <Text style={styles.emptyText}>
        {query.length > 0 ? 'No organizations match that name.' : 'No organizations yet.'}
      </Text>
      {query.length > 0 && (
        <Text style={styles.emptyHint}>Check the spelling, or use a code below.</Text>
      )}
    </View>
  );

  return (
    <ScreenContainer padded={false}>
      <FlatList
        data={isLoading || error ? [] : filtered}
        keyExtractor={(item) => item.orgId}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={header}
        ListEmptyComponent={emptyState}
        ListFooterComponent={footer}
        refreshControl={<RefreshControl refreshing={false} onRefresh={loadOrgs} tintColor={PRIMARY_COLOR} />}
        renderItem={({ item, index }) => {
          const color = item.primaryColor ?? PRIMARY_COLOR;
          const isFirst = index === 0;
          const isLast = index === filtered.length - 1;
          const signIn = signInLabel(item.authMethod);
          return (
            <TouchableOpacity
              style={[
                styles.orgRow,
                isFirst && styles.groupTop,
                isLast && styles.groupBottom,
                !isFirst && styles.rowDivider,
              ]}
              onPress={() => handleSelect(item)}
              activeOpacity={0.6}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}. ${signIn}`}
            >
              {item.logoUrl ? (
                <OrgLogo uri={item.logoUrl} primaryColor={color} />
              ) : (
                <View style={[styles.orgLogo, styles.orgLogoPlaceholder, { backgroundColor: `${color}1A` }]}>
                  <Icon name="directions-bus" size={24} color={color} />
                </View>
              )}
              <View style={styles.orgInfo}>
                <Text style={styles.orgName} numberOfLines={2}>{item.name}</Text>
                <Text style={styles.orgMeta}>{signIn}</Text>
              </View>
              <Icon name="chevron-right" size={22} color={GRAY_300} />
            </TouchableOpacity>
          );
        }}
      />
    </ScreenContainer>
  );
}

const GROUP_BORDER = {
  borderColor: GRAY_200,
  borderLeftWidth: StyleSheet.hairlineWidth * 2,
  borderRightWidth: StyleSheet.hairlineWidth * 2,
};

const styles = StyleSheet.create({
  list: {
    paddingHorizontal: spacing.screenPadding,
    paddingBottom: spacing.section * 4,
    flexGrow: 1,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: spacing.section * 2,
  },
  brandMark: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: PRIMARY_COLOR,
    justifyContent: 'center',
    alignItems: 'center',
  },
  brandName: {
    fontSize: 16,
    fontWeight: '700',
    color: GRAY_900,
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: GRAY_900,
    letterSpacing: -0.5,
    lineHeight: 34,
    marginTop: spacing.section * 3,
  },
  subtitle: {
    fontSize: 15,
    color: GRAY_500,
    lineHeight: 21,
    marginTop: 8,
    marginBottom: spacing.section * 2.4,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: GRAY_50,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.item,
    height: 48,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: GRAY_200,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    color: GRAY_900,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: GRAY_500,
    marginTop: spacing.section * 2.4,
    marginBottom: 8,
    marginLeft: 4,
  },
  group: {
    backgroundColor: WHITE,
    borderRadius: borderRadius.md,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: GRAY_200,
    overflow: 'hidden',
  },
  groupTop: {
    borderTopWidth: StyleSheet.hairlineWidth * 2,
    borderTopLeftRadius: borderRadius.md,
    borderTopRightRadius: borderRadius.md,
  },
  groupBottom: {
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
    borderBottomLeftRadius: borderRadius.md,
    borderBottomRightRadius: borderRadius.md,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth * 2,
    borderTopColor: GRAY_200,
  },
  orgRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: WHITE,
    paddingHorizontal: spacing.item,
    paddingVertical: spacing.item,
    minHeight: 68,
    ...GROUP_BORDER,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.item,
    minHeight: 54,
  },
  rowIcon: {
    marginRight: spacing.item,
  },
  rowText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    color: GRAY_900,
    paddingVertical: spacing.item,
  },
  orgLogo: {
    width: 44,
    height: 44,
    borderRadius: 10,
    marginRight: spacing.item,
  },
  orgLogoPlaceholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  orgLogoAbsolute: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  orgInfo: {
    flex: 1,
    marginRight: 4,
  },
  orgName: {
    fontSize: 16,
    fontWeight: '600',
    color: GRAY_900,
  },
  orgMeta: {
    fontSize: 13,
    color: GRAY_500,
    marginTop: 2,
  },
  codeBox: {
    padding: spacing.item,
    gap: 10,
  },
  codeLabel: { fontSize: 14, fontWeight: '600', color: GRAY_900 },
  codeRow: { flexDirection: 'row', gap: 8 },
  codeInput: {
    flex: 1,
    height: 46,
    borderWidth: 1,
    borderColor: GRAY_300,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 12,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 3,
    color: GRAY_900,
  },
  codeBtn: {
    minWidth: 76,
    height: 46,
    borderRadius: borderRadius.sm,
    backgroundColor: PRIMARY_COLOR,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  codeBtnText: { color: WHITE, fontSize: 15, fontWeight: '700' },
  codeError: { fontSize: 13, color: DANGER_COLOR },
  codeCancel: { fontSize: 14, color: GRAY_500, alignSelf: 'flex-start' },
  centered: {
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    paddingVertical: spacing.section * 5,
  },
  errorText: {
    color: GRAY_500,
    textAlign: 'center',
    maxWidth: 260,
    fontSize: 14,
  },
  emptyText: {
    color: GRAY_700,
    fontSize: 15,
    fontWeight: '500',
  },
  emptyHint: {
    color: GRAY_500,
    fontSize: 13,
  },
  retryBtn: {
    marginTop: 8,
    paddingHorizontal: 24,
    paddingVertical: 10,
    backgroundColor: PRIMARY_COLOR,
    borderRadius: borderRadius.lg,
  },
  retryBtnText: {
    color: WHITE,
    fontWeight: '600',
    fontSize: 14,
  },
});
