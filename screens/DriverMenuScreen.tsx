// src/screens/DriverMenuScreen.tsx

import React, { useCallback, useEffect, useState } from 'react';
import { TouchableOpacity, View, StyleSheet, Alert, ScrollView, Linking } from 'react-native'
import { Text } from '../components/Text';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { useRoleTour } from '../src/components/RoleTour';
import { RootStackParamList } from '../navigation/StackNavigator';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useDriver } from '../drivercontext/DriverContext';
import { useLocationSharing } from '../location/LocationContext';
import { useAuth } from '../src/auth/AuthProvider';
import { useOrg } from '../src/org/OrgContext';
import { useAccessibility } from '../src/contexts/AccessibilityContext';
import { useProfileStatus } from '../src/hooks/useProfileStatus';
import { useOrgSetupProgress, type OrgSetupTabKey } from '../src/hooks/useOrgSetupProgress';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase/firebaseconfig';
import { signOut } from 'firebase/auth';
import { auth } from '../firebase/firebaseconfig';
import { clearSamlSession } from '../src/auth/samlAuth';
import { clearPushToken } from '../src/utils/pushNotifications';
import Icon from 'react-native-vector-icons/MaterialIcons';

import MenuItem from '../components/MenuItem';
import ScreenContainer from '../components/ScreenContainer';
import MenuSectionLabel, { MenuSectionSpacer } from '../components/MenuSectionLabel';
import { cardShadow, spacing } from '../src/styles/common';
import { useOrgTheme } from '../src/org/useOrgTheme';
import {
  WHITE,
  GRAY_100,
  GRAY_200,
  GRAY_300,
  GRAY_400,
  GRAY_500,
  GRAY_600,
  GRAY_700,
  GRAY_900,
  WARNING_COLOR,
  WARNING_TEXT,
} from '../src/constants/theme';
import { useFirstLoginOnboarding } from '../src/hooks/useFirstLoginOnboarding';

// ── Setup checklist (admins only) ────────────────────────────────────────────

function SetupChecklist({
  orgId,
  primaryColor,
  onNavigate,
  onStartGuide,
}: {
  orgId: string;
  primaryColor: string;
  onNavigate: (tab: OrgSetupTabKey) => void;
  /** Opens Org Setup with the interactive setup guide running. */
  onStartGuide: () => void;
}) {
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const storageKey = `setup_checklist_dismissed_${orgId}`;
  const { steps, doneCount, total, pct, allDone, hasDanglingSamlDraft, isReady } = useOrgSetupProgress();

  useEffect(() => {
    AsyncStorage.getItem(storageKey)
      .then((val) => setDismissed(val === '1'))
      .catch(() => setDismissed(false));
  }, [storageKey]);

  useEffect(() => {
    if (allDone) {
      AsyncStorage.setItem(storageKey, '1').catch(() => {});
      setDismissed(true);
    }
  }, [allDone, storageKey]);

  const dismiss = useCallback(() => {
    AsyncStorage.setItem(storageKey, '1').catch(() => {});
    setDismissed(true);
  }, [storageKey]);

  if (dismissed === null || dismissed || !isReady) return null;

  return (
    <View style={checklistStyles.card}>
      <View style={checklistStyles.header}>
        <View style={checklistStyles.titleRow}>
          <Icon name="assignment-turned-in" size={16} color={primaryColor} />
          <Text style={checklistStyles.title}>Getting Started</Text>
          <Text style={checklistStyles.progress}>{doneCount}/{total}</Text>
        </View>
        <TouchableOpacity onPress={dismiss} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}>
          <Icon name="close" size={18} color={GRAY_400} />
        </TouchableOpacity>
      </View>

      <View style={checklistStyles.progressBarBg}>
        <View style={[checklistStyles.progressBarFill, { backgroundColor: primaryColor, width: `${pct}%` as any }]} />
      </View>

      {steps.map((step, i) => (
        <TouchableOpacity
          key={step.key}
          style={[checklistStyles.step, i === 0 && checklistStyles.stepFirst]}
          onPress={() => { if (!step.done) onNavigate(step.tab); }}
          disabled={step.done}
          activeOpacity={step.done ? 1 : 0.7}
        >
          <View style={[checklistStyles.circle, step.done && { backgroundColor: primaryColor, borderColor: primaryColor }]}>
            {step.done && <Icon name="check" size={11} color={WHITE} />}
          </View>
          <Text style={[checklistStyles.stepLabel, step.done && checklistStyles.stepLabelDone]}>
            {step.label}
          </Text>
          {!step.done && <Icon name="chevron-right" size={18} color={GRAY_400} />}
        </TouchableOpacity>
      ))}

      {hasDanglingSamlDraft && (
        <TouchableOpacity
          style={checklistStyles.step}
          onPress={() => onNavigate('auth')}
        >
          <Icon name="error-outline" size={18} color={WARNING_COLOR} />
          <Text style={[checklistStyles.stepLabel, checklistStyles.attentionLabel]}>
            You have an unfinished SSO draft — test or activate it
          </Text>
          <Icon name="chevron-right" size={18} color={GRAY_400} />
        </TouchableOpacity>
      )}

      <TouchableOpacity
        style={[checklistStyles.guideBtn, { borderColor: `${primaryColor}40`, backgroundColor: `${primaryColor}0d` }]}
        onPress={onStartGuide}
        accessibilityRole="button"
        accessibilityHint="Opens Org Setup and points out each step"
      >
        <Icon name="assistant-direction" size={16} color={primaryColor} />
        <Text style={[checklistStyles.guideBtnText, { color: primaryColor }]}>Walk me through it</Text>
      </TouchableOpacity>
    </View>
  );
}

const checklistStyles = StyleSheet.create({
  guideBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  guideBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  card: {
    backgroundColor: WHITE,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: GRAY_200,
    padding: 14,
    marginBottom: 16,
    ...cardShadow,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: GRAY_900,
  },
  progress: {
    fontSize: 12,
    color: GRAY_400,
    marginRight: 8,
  },
  progressBarBg: {
    height: 4,
    backgroundColor: GRAY_100,
    borderRadius: 2,
    overflow: 'hidden',
    marginBottom: 10,
  },
  progressBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: GRAY_100,
  },
  stepFirst: {
    borderTopWidth: 0,
  },
  circle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: GRAY_300,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepLabel: {
    flex: 1,
    fontSize: 13,
    color: GRAY_700,
  },
  stepLabelDone: {
    color: GRAY_400,
    textDecorationLine: 'line-through',
  },
  attentionLabel: {
    color: WARNING_TEXT,
    fontWeight: '500',
  },
});

export default function DriverMenuScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  // The driver tabs (see tabs/DriverTabs.tsx) aren't typed; this reaches the Live tab.
  const tabNavigation = useNavigation<BottomTabNavigationProp<{ LiveLocation: undefined }>>();
  const tour = useRoleTour();
  const { primaryColor } = useOrgTheme();
  const { logout: clearDriverContext } = useDriver();
  useFirstLoginOnboarding();
  const { stopSharing, isSharing } = useLocationSharing();
  const { role, displayName } = useAuth();
  const firstName = displayName?.split(' ')[0] ?? null;
  const { org, clearOrg } = useOrg();
  const { fontScale } = useAccessibility();
  const profileStatus = useProfileStatus();
  const needsSetup = role === 'admin' && (org?.stops?.length ?? 0) === 0;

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
  // the old org's user doc first, or that org's stop-request alerts keep
  // arriving here.
  const handleSwitchOrg = () => {
    const uid = auth.currentUser?.uid;
    if (uid && org?.orgId) clearPushToken(org.orgId, uid);
    clearOrg();
  };

  const confirmLogout = async () => {
    try {
      // 1️⃣ Stop location sharing FIRST
      if (isSharing) {
        await stopSharing();
      }

      // 2️⃣ Clear local driver UI state
      clearDriverContext();

      // 3️⃣ Clear push token from Firestore so stale notifications aren't sent to this device
      const uid = auth.currentUser?.uid;
      const orgId = org?.orgId;
      if (uid && orgId) {
        setDoc(
          doc(db, 'orgs', orgId, 'users', uid),
          { expoPushToken: null },
          { merge: true },
        ).catch(() => {});
      }

      // 4️⃣ Clear SAML session so the next login prompts for fresh credentials
      await clearSamlSession();

      // 5️⃣ Sign out of Firebase Auth
      await signOut(auth);

      // ❌ DO NOT navigate manually
      // StackNavigator will switch to Login automatically
    } catch (err) {
      console.error('Error during driver logout', err);
    }
  };

  const profileItem = (
    <MenuItem
      icon="person"
      title="My Profile"
      description={
        profileStatus.isComplete
          ? 'Edit your name, phone, and preferences'
          : `Missing: ${profileStatus.missingFields.join(', ')}`
      }
      onPress={() => navigation.navigate('Profile')}
      badge={!profileStatus.isComplete}
    />
  );
  const aiAssistantItem = (
    <MenuItem
      icon="auto-awesome"
      title="AI Assistant"
      description="Ask questions about routes, stops, or your operation"
      onPress={() => navigation.navigate('AdminChat')}
    />
  );
  const stopRequestsItem = (
    <MenuItem
      icon="list"
      title="Stop Requests"
      description="See and act on active stop requests"
      onPress={() => navigation.navigate('AdminDriver')}
    />
  );
  const serviceAlertsItem = (
    <MenuItem
      icon="campaign"
      title="Service Alerts"
      description="Post delays, detours, and notices to riders"
      onPress={() => navigation.navigate('Announcements')}
    />
  );
  const rideHistoryItem = (
    <MenuItem
      icon="history"
      title={role === 'admin' ? 'My Shift History' : 'Ride History'}
      description={
        role === 'admin'
          ? 'Shifts you drove yourself — see Dashboard for all drivers'
          : 'See your past shifts and completed pickups'
      }
      onPress={() => navigation.navigate('DriverHistory')}
    />
  );
  const dashboardItem = (
    <MenuItem
      icon="dashboard"
      title="Dashboard"
      description="Who's driving now, riders waiting, and today's numbers"
      onPress={() => navigation.navigate('AdminDashboard')}
    />
  );
  const analyticsItem = (
    <MenuItem
      icon="bar-chart"
      title="Analytics"
      description="AI insights, ridership trends, and data exports"
      onPress={() => navigation.navigate('AdminAnalytics')}
    />
  );
  const billingItem = (
    <MenuItem
      icon="credit-card"
      title="Billing & Plan"
      description="Manage your subscription, plan limits, and add-ons"
      onPress={() => navigation.navigate('AdminOrgSetup', { initialTab: 'billing' })}
    />
  );
  const orgSetupItem = (
    <MenuItem
      icon="settings"
      title="Org Setup"
      description={
        needsSetup
          ? 'No stops configured yet — tap to get started'
          : 'Manage stops, routes, and users'
      }
      onPress={() => navigation.navigate('AdminOrgSetup')}
      badge={needsSetup}
    />
  );
  const notificationsItem = (
    <MenuItem
      icon="notifications"
      title="Notifications"
      description="Choose which push notifications you receive"
      onPress={() => navigation.navigate('NotificationPrefs')}
    />
  );
  const accessibilityItem = (
    <MenuItem
      icon="accessibility"
      title="Accessibility"
      description="Adjust text size and motion preferences"
      onPress={() => navigation.navigate('Accessibility')}
    />
  );
  const howToUseItem = (
    <MenuItem
      icon="help-outline"
      title="How to Use"
      description="Step-by-step guide to the app"
      onPress={() => navigation.navigate('HowToUse', { role: role === 'admin' ? 'admin' : 'driver' })}
    />
  );
  // Admins only. Always here, unlike the Getting Started card, which goes
  // away once dismissed or once setup is done.
  // Drivers only (admins have the Setup Guide). Starts the tour on the Live tab.
  const showMeAroundItem = tour.canReplay ? (
    <MenuItem
      icon="assistant-direction"
      title="Show me around"
      description="A quick tour of the driver screen"
      onPress={() => {
        tour.replay();
        tabNavigation.navigate('LiveLocation');
      }}
    />
  ) : null;
  const setupGuideItem = (
    <MenuItem
      icon="assistant-direction"
      title="Setup Guide"
      description="Walk through adding stops, a route, and a driver"
      onPress={() => navigation.navigate('AdminOrgSetup', { startGuide: true })}
    />
  );
  const getHelpItem = (
    <MenuItem
      icon="mail-outline"
      title="Get Help"
      description="Contact support or report an issue"
      onPress={() => Linking.openURL('mailto:support@shuttler.net').catch(() => {})}
    />
  );
  const legalItem = (
    <MenuItem
      icon="gavel"
      title="Legal"
      description="Terms of Service and Privacy Policy"
      onPress={() => navigation.navigate('Legal')}
    />
  );
  const switchOrgItem = (
    <MenuItem
      icon="swap-horiz"
      title="Switch Organization"
      description={org?.name ? `Currently: ${org.name}` : 'Switch to a different organization'}
      onPress={handleSwitchOrg}
    />
  );
  const logoutItem = (
    <MenuItem
      icon="logout"
      title="Logout"
      description="Sign out of your account"
      onPress={handleLogout}
      variant="danger"
    />
  );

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
        <Text style={[styles.title, { color: primaryColor }]}>
          {role === 'admin' ? 'Admin Hub' : 'Driver Hub'}
        </Text>
        <Text style={styles.subtitle}>
          {role === 'admin' ? 'Manage your org and operations' : 'Stay on top of requests and routes'}
        </Text>
      </View>

      {role === 'admin' && org?.orgId ? (
        <SetupChecklist
          orgId={org.orgId}
          primaryColor={primaryColor}
          onNavigate={(tab) => navigation.navigate('AdminOrgSetup', { initialTab: tab })}
          onStartGuide={() => navigation.navigate('AdminOrgSetup', { startGuide: true })}
        />
      ) : null}

      {role === 'admin' ? (
        // Admins get the same items grouped by job, so their tools aren't
        // buried between driver-only items and settings.
        <View style={styles.menuSection}>
          <MenuSectionLabel label="Operations" first />
          {dashboardItem}
          {stopRequestsItem}
          {serviceAlertsItem}
          {aiAssistantItem}

          <MenuSectionLabel label="Data" />
          {analyticsItem}

          <MenuSectionLabel label="Organization" />
          {orgSetupItem}
          {billingItem}

          <MenuSectionLabel label="My account" />
          {profileItem}
          {rideHistoryItem}
          {notificationsItem}
          {accessibilityItem}

          <MenuSectionLabel label="Help" />
          {howToUseItem}
          {setupGuideItem}
          {getHelpItem}
          {legalItem}

          <MenuSectionSpacer />
          {switchOrgItem}
          {logoutItem}
        </View>
      ) : (
        <View style={styles.menuSection}>
          <MenuSectionLabel label="Driving" first />
          {stopRequestsItem}
          {serviceAlertsItem}
          {rideHistoryItem}
          {aiAssistantItem}

          <MenuSectionLabel label="My account" />
          {profileItem}
          {notificationsItem}
          {accessibilityItem}

          <MenuSectionLabel label="Help" />
          {howToUseItem}
          {showMeAroundItem}
          {getHelpItem}
          {legalItem}

          <MenuSectionSpacer />
          {switchOrgItem}
          {logoutItem}
        </View>
      )}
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
});
