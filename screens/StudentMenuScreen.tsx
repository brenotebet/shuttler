// src/screens/StudentMenuScreen.tsx

import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Alert, Switch, ScrollView, Linking } from 'react-native'
import { Text } from '../components/Text';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { signOut } from 'firebase/auth';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import ScreenContainer from '../components/ScreenContainer';
import MenuItem from '../components/MenuItem';
import MenuSectionLabel, { MenuSectionSpacer } from '../components/MenuSectionLabel';
import { auth, db } from '../firebase/firebaseconfig';
import { doc, setDoc } from 'firebase/firestore';
import { clearSamlSession } from '../src/auth/samlAuth';
import { clearPushToken } from '../src/utils/pushNotifications';
import { useOrg } from '../src/org/OrgContext';
import { useAuth } from '../src/auth/AuthProvider';
import { spacing } from '../src/styles/common';
import { GRAY_100, GRAY_200, GRAY_400, GRAY_500, GRAY_600, GRAY_900 } from '../src/constants/theme';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { useAccessibility } from '../src/contexts/AccessibilityContext';
import { useProfileStatus } from '../src/hooks/useProfileStatus';
import { FEEDBACK_ENABLED_KEY } from '../src/components/PickupConfirmModal';
import type { RootStackParamList } from '../navigation/StackNavigator';
import { useRoleTour } from '../src/components/RoleTour';

export default function StudentMenuScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { role, displayName } = useAuth();
  const { primaryColor } = useOrgTheme();
  const { org, clearOrg } = useOrg();
  const isParent = role === 'parent';
  const tour = useRoleTour();
  const firstName = displayName?.split(' ')[0] ?? null;
  const { fontScale } = useAccessibility();
  const profileStatus = useProfileStatus();
  const [feedbackEnabled, setFeedbackEnabled] = useState(true);

  useEffect(() => {
    AsyncStorage.getItem(FEEDBACK_ENABLED_KEY).then((val) => {
      if (val === 'false') setFeedbackEnabled(false);
    });
  }, []);

  const toggleFeedback = (value: boolean) => {
    setFeedbackEnabled(value);
    AsyncStorage.setItem(FEEDBACK_ENABLED_KEY, value ? 'true' : 'false');
  };

  const handleLogout = () => {
    Alert.alert(
      'Log out',
      'Are you sure you want to log out?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Log out', style: 'destructive', onPress: confirmLogout },
      ],
    );
  };

  // Switching keeps the user signed in, so take this device's push token off
  // the old org's user doc first, or that org's alerts keep arriving here.
  const handleSwitchOrg = () => {
    const uid = auth.currentUser?.uid;
    if (uid && org?.orgId) clearPushToken(org.orgId, uid);
    clearOrg();
  };

  const confirmLogout = async () => {
    try {
      // Clear push token so stale notifications aren't sent to this device
      const uid = auth.currentUser?.uid;
      const orgId = org?.orgId;
      if (uid && orgId) {
        setDoc(
          doc(db, 'orgs', orgId, 'users', uid),
          { expoPushToken: null },
          { merge: true },
        ).catch(() => {});
      }
      await clearSamlSession();
      await signOut(auth);
    } catch (err) {
      console.error('Error signing out', err);
    }
  };

  return (
    <ScreenContainer>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.container}
      >
      <View style={styles.hero}>
        {firstName ? (
          <Text style={styles.greeting}>Hi, {firstName} 👋</Text>
        ) : null}
        <Text style={[styles.title, { color: primaryColor }]}>{isParent ? 'Parent Center' : 'Rider Center'}</Text>
        <Text style={styles.subtitle}>
          {isParent ? 'Track your child\'s shuttle' : 'Manage your rides and profile'}
        </Text>
      </View>

      <View style={styles.menuSection}>
        <MenuSectionLabel label="Rides" first />
        {isParent && (
          <MenuItem
            icon="people"
            title="My Children"
            description={
              profileStatus.missingFields.includes('Child Profile')
                ? 'Add your child to start tracking their shuttle'
                : "Manage your children's profiles"
            }
            onPress={() => navigation.navigate('ParentChildLink')}
            badge={profileStatus.missingFields.includes('Child Profile')}
          />
        )}

        <MenuItem
          icon="history"
          title={isParent ? "Ride History" : "My Rides"}
          description={isParent ? "See your children's completed rides" : 'See your completed rides'}
          onPress={() => navigation.navigate('StudentHistory')}
        />

        <MenuItem
          icon="campaign"
          title="Service Alerts"
          description="Check for active delays, detours, and notices"
          onPress={() => navigation.navigate('Announcements')}
        />

        <MenuItem
          icon="auto-awesome"
          title="AI Assistant"
          description="Ask questions about routes, stops, or how to use the app"
          onPress={() => navigation.navigate('AdminChat')}
        />


        <MenuSectionLabel label="My account" />
        <MenuItem
          icon="person"
          title="My Profile"
          description={
            profileStatus.isComplete || profileStatus.missingFields.every((f) => f === 'Child Profile')
              ? 'Edit your name, phone, and preferences'
              : `Missing: ${profileStatus.missingFields.filter((f) => f !== 'Child Profile').join(', ')}`
          }
          onPress={() => navigation.navigate('Profile')}
          badge={profileStatus.missingFields.some((f) => f !== 'Child Profile')}
        />

        <MenuItem
          icon="notifications"
          title="Notifications"
          description="Choose which push notifications you receive"
          onPress={() => navigation.navigate('NotificationPrefs')}
        />

        <View style={styles.toggleRow}>
          <View style={styles.toggleInfo}>
            <Text style={styles.toggleTitle}>Pickup Feedback</Text>
            <Text style={styles.toggleDesc}>After a confirmed pickup, show a one-question survey</Text>
          </View>
          <Switch
            value={feedbackEnabled}
            onValueChange={toggleFeedback}
            trackColor={{ false: GRAY_200, true: `${primaryColor}60` }}
            thumbColor={feedbackEnabled ? primaryColor : GRAY_400}
          />
        </View>

        <MenuItem
          icon="accessibility"
          title="Accessibility"
          description="Adjust text size and motion preferences"
          onPress={() => navigation.navigate('Accessibility')}
        />


        <MenuSectionLabel label="Help" />
        <MenuItem
          icon="help-outline"
          title="How to Use"
          description={isParent ? 'Guide for parents tracking the shuttle' : 'Step-by-step guide to requesting a ride'}
          onPress={() => navigation.navigate('HowToUse', { role: isParent ? 'parent' : 'student' })}
        />

        {tour.canReplay && (
          <MenuItem
            icon="assistant-direction"
            title="Show me around"
            description="A quick tour of the map"
            onPress={() => {
              tour.replay();
              navigation.navigate('StudentHome', { screen: 'Map', params: {} });
            }}
          />
        )}

        <MenuItem
          icon="mail-outline"
          title="Get Help"
          description="Contact support or report an issue"
          onPress={() => Linking.openURL('mailto:support@shuttler.net').catch(() => {})}
        />

        <MenuItem
          icon="gavel"
          title="Legal"
          description="Terms of Service and Privacy Policy"
          onPress={() => navigation.navigate('Legal')}
        />


        <MenuSectionSpacer />
        <MenuItem
          icon="swap-horiz"
          title="Switch Organization"
          description={org?.name ? `Currently: ${org.name}` : 'Switch to a different organization'}
          onPress={handleSwitchOrg}
        />

        <MenuItem
          icon="logout"
          title="Logout"
          description="Sign out of your account"
          onPress={handleLogout}
          variant="danger"
        />
      </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingTop: spacing.section * 3,
    paddingBottom: spacing.section * 2,
    flexGrow: 1,
  },
  hero: {
    marginBottom: spacing.section * 1.5,
  },
  greeting: {
    fontSize: 14,
    fontWeight: '500',
    color: GRAY_500,
    marginBottom: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 15,
    color: GRAY_600,
  },
  menuSection: {
    marginTop: spacing.section,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 4,
    borderBottomWidth: 1,
    borderBottomColor: GRAY_100,
    marginBottom: 4,
  },
  toggleInfo: { flex: 1, marginRight: 16 },
  toggleTitle: { fontSize: 15, fontWeight: '600', color: GRAY_900 },
  toggleDesc: { fontSize: 13, color: GRAY_500, marginTop: 2 },
});
