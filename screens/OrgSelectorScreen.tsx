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
  BLACK,
  GRAY_200,
  GRAY_300,
  GRAY_400,
  GRAY_500,
  GRAY_900,
  DANGER_COLOR,
} from '../src/constants/theme';
import { borderRadius, cardShadow, spacing } from '../src/styles/common';
import Icon from 'react-native-vector-icons/MaterialIcons';

type Nav = NativeStackNavigationProp<RootStackParamList, 'OrgSelector' | 'CreateOrg'>;

const AUTH_METHOD_LABEL: Record<string, string> = {
  saml: 'SSO',
  email: 'Email',
  'email+google': 'Email',
};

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

  return (
    <ScreenContainer>
      <View style={styles.hero}>
        <View style={styles.brandCircle}>
          <Icon name="directions-bus" size={30} color={WHITE} />
        </View>
        <Text style={styles.title}>Shuttler</Text>
        <Text style={styles.subtitle}>Choose your school or venue</Text>
      </View>

      <View style={styles.searchRow}>
        <Icon name="search" size={20} color={GRAY_400} style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search organizations…"
          placeholderTextColor={GRAY_400}
          value={query}
          onChangeText={handleSearch}
          autoCorrect={false}
          autoCapitalize="none"
        />
      </View>

      {showCodeEntry ? (
        <View style={styles.codeBox}>
          <Text style={styles.codeLabel}>Enter the code your organization gave you</Text>
          <View style={styles.codeRow}>
            <TextInput
              style={styles.codeInput}
              placeholder="e.g. K7Q4MX"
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
          >
            <Text style={styles.codeCancel}>Cancel</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity
          style={styles.codeLink}
          onPress={() => setShowCodeEntry(true)}
          accessibilityRole="button"
        >
          <Icon name="vpn-key" size={16} color={PRIMARY_COLOR} />
          <Text style={styles.codeLinkText}>Have an organization code?</Text>
        </TouchableOpacity>
      )}

      {isLoading ? (
        <ActivityIndicator style={styles.centered} size="large" color={PRIMARY_COLOR} />
      ) : error ? (
        <View style={styles.centered}>
          <Icon name="wifi-off" size={40} color={GRAY_300} />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={loadOrgs}>
            <Text style={styles.retryBtnText}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.centered}>
          <Icon name="search-off" size={40} color={GRAY_300} />
          <Text style={styles.emptyText}>
            {query.length > 0 ? 'No organizations found.' : 'No organizations yet.'}
          </Text>
          {query.length > 0 && (
            <Text style={styles.emptyHint}>Try a different search term.</Text>
          )}
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.orgId}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isLoading} onRefresh={loadOrgs} tintColor={PRIMARY_COLOR} />}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.orgCard} onPress={() => handleSelect(item)} activeOpacity={0.75}>
              {item.logoUrl ? (
                <OrgLogo uri={item.logoUrl} primaryColor={item.primaryColor} />
              ) : (
                <View style={[styles.orgLogo, styles.orgLogoPlaceholder, { backgroundColor: `${item.primaryColor ?? PRIMARY_COLOR}22` }]}>
                  <Icon name="directions-bus" size={26} color={item.primaryColor ?? PRIMARY_COLOR} />
                </View>
              )}
              <View style={styles.orgInfo}>
                <Text style={styles.orgName}>{item.name}</Text>
                <Text style={styles.orgType}>{item.mapCenter ? 'Active' : ''}</Text>
              </View>
              <View style={styles.authBadge}>
                <Text style={styles.authBadgeText}>
                  {AUTH_METHOD_LABEL[item.authMethod] ?? item.authMethod}
                </Text>
              </View>
              <Icon name="chevron-right" size={22} color={GRAY_300} />
            </TouchableOpacity>
          )}
        />
      )}

      {!isLoading && !error && (
        <TouchableOpacity
          style={styles.createOrgBtn}
          onPress={() => navigation.navigate('CreateOrg')}
          activeOpacity={0.8}
        >
          <Icon name="add-circle-outline" size={20} color={PRIMARY_COLOR} />
          <Text style={styles.createOrgBtnText}>Request access for your organization</Text>
        </TouchableOpacity>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: 'center',
    paddingTop: spacing.section * 4,
    paddingBottom: spacing.section * 2.5,
  },
  brandCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: PRIMARY_COLOR,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 18,
    shadowColor: PRIMARY_COLOR,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
  title: {
    fontSize: 30,
    fontWeight: '800',
    color: GRAY_900,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 14,
    color: GRAY_500,
    marginTop: 6,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: WHITE,
    borderRadius: borderRadius.lg,
    marginHorizontal: spacing.section,
    marginBottom: spacing.item,
    paddingHorizontal: spacing.item,
    height: 48,
    borderWidth: 1,
    borderColor: GRAY_200,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  searchIcon: {
    marginRight: 8,
  },
  codeLink: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginHorizontal: spacing.section,
    marginBottom: spacing.item,
    paddingVertical: 4,
  },
  codeLinkText: { fontSize: 14, fontWeight: '600', color: PRIMARY_COLOR },
  codeBox: {
    backgroundColor: WHITE,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: GRAY_200,
    marginHorizontal: spacing.section,
    marginBottom: spacing.item,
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
    borderRadius: borderRadius.md,
    paddingHorizontal: 12,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 3,
    color: GRAY_900,
  },
  codeBtn: {
    minWidth: 76,
    height: 46,
    borderRadius: borderRadius.md,
    backgroundColor: PRIMARY_COLOR,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  codeBtnText: { color: WHITE, fontSize: 15, fontWeight: '700' },
  codeError: { fontSize: 13, color: DANGER_COLOR },
  codeCancel: { fontSize: 13, color: GRAY_500, alignSelf: 'flex-start' },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: GRAY_900,
  },
  list: {
    paddingHorizontal: spacing.section,
    paddingBottom: spacing.section * 2,
  },
  orgCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: WHITE,
    borderRadius: borderRadius.xl,
    padding: spacing.item,
    marginBottom: spacing.item / 2,
    ...cardShadow,
  },
  orgLogo: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.md,
    marginRight: spacing.item,
  },
  orgLogoPlaceholder: {
    backgroundColor: '#f0f4ff',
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
  },
  orgName: {
    fontSize: 15,
    fontWeight: '600',
    color: GRAY_900,
  },
  orgType: {
    fontSize: 12,
    color: GRAY_500,
    marginTop: 2,
  },
  authBadge: {
    backgroundColor: '#eef2ff',
    borderRadius: borderRadius.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginRight: 8,
  },
  authBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    color: PRIMARY_COLOR,
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  errorText: {
    color: GRAY_500,
    textAlign: 'center',
    maxWidth: 260,
    fontSize: 14,
  },
  emptyText: {
    color: GRAY_500,
    fontSize: 14,
  },
  createOrgBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 16,
    marginTop: 8,
    marginBottom: 8,
  },
  createOrgBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: PRIMARY_COLOR,
  },
  retryBtn: {
    marginTop: 12,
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
  emptyHint: {
    color: GRAY_400,
    fontSize: 13,
    marginTop: 4,
  },
});
