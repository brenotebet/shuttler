// screens/HowToUseScreen.tsx
//
// Role-aware "How to Use" onboarding walkthrough.
// Accessible from both Student and Driver/Admin menus via the
// RootStack so users can revisit it at any time.

import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Platform, StyleSheet, TouchableOpacity, View } from 'react-native'
import { Text } from '../components/Text';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/MaterialIcons';

import ScreenContainer from '../components/ScreenContainer';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { useAuth } from '../src/auth/AuthProvider';
import { useAccessibility } from '../src/contexts/AccessibilityContext';
import { borderRadius, cardShadow, spacing } from '../src/styles/common';
import type { RootStackParamList } from '../navigation/StackNavigator';
import { TEXT_SECONDARY, DANGER_COLOR, WHITE, GRAY_100, GRAY_300, GRAY_600, GRAY_900, BORDER_COLOR } from '../src/constants/theme';

// ─── Types ───────────────────────────────────────────────────────────────────

type HowToUseRoute = RouteProp<RootStackParamList, 'HowToUse'>;

interface Step {
  icon: string;
  title: string;
  body: string;
  color: string;
}

// ─── Step definitions ─────────────────────────────────────────────────────────

const STUDENT_STEPS: Step[] = [
  {
    icon: 'map',
    title: 'Open the Map',
    body: 'When you log in you land on the Map tab. Your campus stops are shown as pins — zoom in or pan to find the one nearest to you.',
    color: '#3B82F6',
  },
  {
    icon: 'layers',
    title: 'Pick Your Route',
    body: 'Each route has its own color — its line, its stops and the ring around its buses all match. Tap the "Now watching" pill to pick the routes you ride — one or several — or switch back to All routes any time. A stop on several routes shows a dot for each one.',
    color: '#0891B2',
  },
  {
    icon: 'place',
    title: 'Tap Your Stop',
    body: 'Tap any stop pin on the map to select it. A callout will appear showing the stop name and a "Request Stop" button.',
    color: '#8B5CF6',
  },
  {
    icon: 'notifications-active',
    title: 'Request a Pickup',
    body: 'Tap "Request Stop" to let the driver know you need a pickup there. Your request is logged instantly — no need to stay on that screen.',
    color: '#F59E0B',
  },
  {
    icon: 'directions-bus',
    title: 'Watch for Your Shuttle',
    body: 'The live shuttle position appears on your map in real time. You\'ll receive a push notification the moment the driver arrives at your stop.',
    color: '#10B981',
  },
  {
    icon: 'check-circle',
    title: 'Board & Go',
    body: 'Board the shuttle when it arrives. The driver will mark you as picked up and your ride will appear in your History once completed.',
    color: '#6366F1',
  },
  {
    icon: 'history',
    title: 'View Past Rides',
    body: 'Tap Menu → History at any time to see a log of all your completed rides, including stops and timestamps.',
    color: TEXT_SECONDARY,
  },
];

const DRIVER_STEPS: Step[] = [
  {
    icon: 'login',
    title: 'Log In & Start Your Shift',
    body: 'Log in with your org credentials. You\'ll land on the Live Location tab — this is your main workspace while driving.',
    color: '#3B82F6',
  },
  {
    icon: 'alt-route',
    title: 'Choose Your Route',
    body: 'If your organization has routes, pick the one you\'re driving under Route Progress before going online — your admin may have pre-selected it, and you can switch during your shift. Some organizations assign routes instead: then your route shows a lock, and your admin changes it for you.',
    color: '#0891B2',
  },
  {
    icon: 'location-on',
    title: 'Start Sharing Location',
    body: 'Tap "Start Sharing" to broadcast your GPS position. Students and admins can now see where the shuttle is in real time. Always start this before your route begins.',
    color: '#10B981',
  },
  {
    icon: 'list',
    title: 'See Stop Requests',
    body: 'Active stop requests appear as a list below the map. Each card shows the stop name and how many students are waiting. They\'re sorted by your route order.',
    color: '#F59E0B',
  },
  {
    icon: 'near-me',
    title: 'Drive to the Stop',
    body: 'The app tracks your position continuously. When you get within range of a requested stop it highlights automatically — no manual navigation needed.',
    color: '#8B5CF6',
  },
  {
    icon: 'where-to-vote',
    title: 'Mark Arrived & Complete',
    body: 'Tap "Arrived" when you reach the stop. After boarding students, tap "Complete" to close out the request. Students receive a notification for each action.',
    color: DANGER_COLOR,
  },
  {
    icon: 'stop-circle',
    title: 'End Your Shift',
    body: 'When your route is done, tap "Stop Sharing" to turn off location broadcasting. Your completed rides are saved to History automatically.',
    color: TEXT_SECONDARY,
  },
];

const ADMIN_STEPS: Step[] = [
  {
    icon: 'business',
    title: 'Set Up Your Organization',
    body: 'Go to Menu → Org Setup → Stops tab. Add every pickup stop your shuttle serves — give each a clear name and pin it precisely on the map.',
    color: '#3B82F6',
  },
  {
    icon: 'alt-route',
    title: 'Create Routes',
    body: 'In the Stops tab, group stops into named routes, set their order and give each a color. Riders see each route\'s line, stops and buses in its color and can choose which routes to watch. Once you have routes, drivers must have one to go online — let them pick, or assign routes yourself (Operations → Allow drivers to choose their route).',
    color: '#8B5CF6',
  },
  {
    icon: 'people',
    title: 'Add Users',
    body: 'Open the Users tab in Org Setup. Invite drivers and students by email. Assign roles — drivers get the Live Location controls, students get the Map view.',
    color: '#10B981',
  },
  {
    icon: 'credit-card',
    title: 'Manage Your Plan',
    body: 'The Billing tab shows your current plan, vehicle limits, and subscription status. Tap "Manage Billing" to update payment info or upgrade your plan.',
    color: '#F59E0B',
  },
  {
    icon: 'bar-chart',
    title: 'Track Analytics',
    body: 'The Analytics tab aggregates boarding counts across all stops and drivers. Use it to find peak demand stops, measure driver activity, and spot patterns.',
    color: '#6366F1',
  },
  {
    icon: 'list-alt',
    title: 'Review Ride Requests',
    body: 'Menu → Requested Rides gives you a real-time admin view of all active and pending stop requests across your organization.',
    color: DANGER_COLOR,
  },
];

// Shown only on admin's very first login — focused on initial setup, not the full feature tour
const ADMIN_SETUP_STEPS: Step[] = [
  {
    icon: 'celebration',
    title: "You're in!",
    body: "Welcome to Shuttler. Your organization is set up and your admin account is ready. Let's get your shuttle service live in a few quick steps. When you close this, we'll point out each button as you go.",
    color: '#6366F1',
  },
  {
    icon: 'place',
    title: 'Step 1 — Add Your Stops',
    body: "Tap the Org Setup screen that's already open. Go to the Stops tab and pin each pickup location on the map — give every stop a short, clear name.",
    color: '#3B82F6',
  },
  {
    icon: 'alt-route',
    title: 'Step 2 — Create a Route',
    body: 'Group your stops into a named route, set their order and pick a color. Riders see each route in its own color and can choose which ones to watch. Drivers need a route to go online: they pick it, or you assign it (Operations tab).',
    color: '#8B5CF6',
  },
  {
    icon: 'people',
    title: 'Step 3 — Add Your Team',
    body: 'Open the Users tab in Org Setup. Invite your drivers by email and set their role to Driver. Add students the same way, or let them self-register with your org.',
    color: '#10B981',
  },
  {
    icon: 'directions-bus',
    title: "Step 4 — You're Live!",
    body: "Once stops are set, drivers can open the app, start sharing location, and accept ride requests. Students see the shuttle in real time and tap to request a stop.",
    color: '#F59E0B',
  },
  {
    icon: 'bar-chart',
    title: 'Track Everything',
    body: 'The Dashboard and Analytics tabs give you a live view of active drivers, boarding counts, and stop demand — all in one place. You can revisit this guide any time from the menu.',
    color: DANGER_COLOR,
  },
];

const PARENT_STEPS: Step[] = [
  {
    icon: 'phone-iphone',
    title: 'Sign In with Your Phone',
    body: 'Open the app and select your school district. Enter your mobile number and we\'ll send a one-time code to verify it — no password needed.',
    color: '#3B82F6',
  },
  {
    icon: 'map',
    title: 'See the Live Bus Map',
    body: 'Once signed in you\'ll see the map with your child\'s bus stop and the shuttle\'s real-time position. The bus icon moves as the driver reports location.',
    color: '#10B981',
  },
  {
    icon: 'layers',
    title: 'Pick Your Child\'s Route',
    body: 'Each route has its own color on the map. Tap the "Now watching" pill to show only your child\'s route (or routes) — their stops and buses — or switch back to All routes any time.',
    color: '#0891B2',
  },
  {
    icon: 'place',
    title: 'Find Your Child\'s Stop',
    body: 'Stop pins are shown on the map. Tap any stop to see its name and how many students are waiting there. Your child\'s regular stop is closest to your address.',
    color: '#8B5CF6',
  },
  {
    icon: 'notifications-active',
    title: 'Get Notified When Bus Arrives',
    body: 'You\'ll receive a push notification the moment the driver marks the bus as arrived at your child\'s stop — so you know exactly when to send them out.',
    color: '#F59E0B',
  },
  {
    icon: 'history',
    title: 'View Past Rides',
    body: 'Tap Menu → History to see a log of all completed pickups, including stop names and timestamps. Useful for confirming your child was picked up on time.',
    color: TEXT_SECONDARY,
  },
];

function stepsForRole(role: RootStackParamList['HowToUse']['role'], isOnboarding?: boolean): Step[] {
  if (role === 'student') return STUDENT_STEPS;
  if (role === 'admin') return isOnboarding ? ADMIN_SETUP_STEPS : ADMIN_STEPS;
  if (role === 'parent') return PARENT_STEPS;
  return DRIVER_STEPS;
}

function titleForRole(role: RootStackParamList['HowToUse']['role'], isOnboarding?: boolean): string {
  if (role === 'student') return 'How to Ride';
  if (role === 'admin') return isOnboarding ? 'Getting Started' : 'Admin Guide';
  if (role === 'parent') return 'Parent Guide';
  return 'Driver Guide';
}

// ─── Step card ────────────────────────────────────────────────────────────────

function StepCard({ step, index, total }: { step: Step; index: number; total: number }) {
  return (
    <View style={styles.card}>
      <View style={[styles.iconWrap, { backgroundColor: step.color + '1A' }]}>
        <Icon name={step.icon} size={36} color={step.color} />
      </View>

      <View style={styles.stepBadgeRow}>
        <View style={[styles.stepBadge, { backgroundColor: step.color }]}>
          <Text style={styles.stepBadgeText}>
            {index + 1} / {total}
          </Text>
        </View>
      </View>

      <Text style={styles.stepTitle}>{step.title}</Text>
      <Text style={styles.stepBody}>{step.body}</Text>
    </View>
  );
}

// ─── Dot pagination ───────────────────────────────────────────────────────────

function Dots({ count, active }: { count: number; active: number }) {
  const { primaryColor } = useOrgTheme();
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: count }).map((_, i) => (
        <View
          key={i}
          style={[styles.dot, i === active && { backgroundColor: primaryColor, width: 20, borderRadius: 4 }]}
        />
      ))}
    </View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

type Nav = NativeStackNavigationProp<RootStackParamList, 'HowToUse'>;

// Determines where to land after onboarding when there's no back history
function homeScreenForRole(role: RootStackParamList['HowToUse']['role'] | null | undefined): keyof RootStackParamList {
  if (role === 'driver' || role === 'admin') return 'DriverHome';
  return 'StudentHome';
}

export default function HowToUseScreen() {
  const navigation = useNavigation<Nav>();
  const route = useRoute<HowToUseRoute>();
  const { role, isOnboarding } = route.params;
  const { role: liveRole } = useAuth();
  const { primaryColor } = useOrgTheme();
  const { motionReduced: reduceMotion } = useAccessibility();

  const steps = stepsForRole(role, isOnboarding);
  const title = titleForRole(role, isOnboarding);

  const [activeIndex, setActiveIndex] = useState(0);
  // Measured rather than read from Dimensions once at load, so slides stay
  // one-per-page when an iPad rotates or resizes in Split View.
  const [sliderSize, setSliderSize] = useState({ width: 0, height: 0 });
  const listRef = useRef<FlatList<Step>>(null);

  const dismiss = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      // Use the live role in case the stack changed since this screen was pushed
      navigation.navigate(homeScreenForRole(liveRole ?? role) as any);
    }
  };

  // Keep the current slide in view after a resize — the old offset no longer
  // lines up with a page boundary at the new width.
  useEffect(() => {
    if (sliderSize.width > 0) {
      listRef.current?.scrollToIndex({ index: activeIndex, animated: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sliderSize.width]);

  const goNext = () => {
    if (activeIndex < steps.length - 1) {
      const next = activeIndex + 1;
      listRef.current?.scrollToIndex({ index: next, animated: !reduceMotion });
      setActiveIndex(next);
    } else {
      dismiss();
    }
  };

  const goPrev = () => {
    if (activeIndex > 0) {
      const prev = activeIndex - 1;
      listRef.current?.scrollToIndex({ index: prev, animated: !reduceMotion });
      setActiveIndex(prev);
    }
  };

  return (
    <ScreenContainer style={styles.screen}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={dismiss} style={styles.backBtn}>
          <Icon name={isOnboarding && activeIndex === 0 ? 'close' : 'arrow-back'} size={24} color={primaryColor} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{title}</Text>
        {activeIndex < steps.length - 1 ? (
          <TouchableOpacity onPress={dismiss} style={styles.skipBtn} accessibilityRole="button" accessibilityLabel="Skip guide">
            <Text style={[styles.skipText, { color: primaryColor }]}>Skip</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 32 }} />
        )}
      </View>

      {/* Slides */}
      <View
        style={styles.sliderWrapper}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          setSliderSize({ width, height });
        }}
      >
        {sliderSize.height > 0 && (
          <FlatList
            ref={listRef}
            data={steps}
            keyExtractor={(_, i) => String(i)}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            scrollEnabled={false}
            getItemLayout={(_, index) => ({
              length: sliderSize.width,
              offset: sliderSize.width * index,
              index,
            })}
            renderItem={({ item, index }) => (
              <View style={{ width: sliderSize.width, height: sliderSize.height, paddingHorizontal: spacing.section }}>
                <StepCard step={item} index={index} total={steps.length} />
              </View>
            )}
            style={styles.slider}
          />
        )}
      </View>

      {/* Dots */}
      <Dots count={steps.length} active={activeIndex} />

      {/* Navigation buttons */}
      <View style={styles.navRow}>
        <TouchableOpacity
          style={[styles.navBtn, styles.navBtnSecondary, activeIndex === 0 && styles.navBtnHidden]}
          onPress={goPrev}
          disabled={activeIndex === 0}
        >
          <Icon name="chevron-left" size={22} color={primaryColor} />
          <Text style={[styles.navBtnSecondaryText, { color: primaryColor }]}>Back</Text>
        </TouchableOpacity>

        <TouchableOpacity style={[styles.navBtn, styles.navBtnPrimary, { backgroundColor: primaryColor }]} onPress={goNext}>
          <Text style={styles.navBtnPrimaryText}>
            {activeIndex === steps.length - 1 ? 'Done' : 'Next'}
          </Text>
          {activeIndex < steps.length - 1 && (
            <Icon name="chevron-right" size={22} color={WHITE} />
          )}
        </TouchableOpacity>
      </View>
    </ScreenContainer>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  skipBtn: { minWidth: 32, paddingVertical: 4, alignItems: 'flex-end' },
  skipText: { fontSize: 15, fontWeight: '600' },
  screen: {
    paddingHorizontal: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.section,
    paddingVertical: spacing.item,
    borderBottomWidth: 1,
    borderBottomColor: BORDER_COLOR,
  },
  backBtn: { padding: 4 },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: GRAY_900,
  },
  sliderWrapper: {
    flex: 1,
    marginTop: spacing.section,
  },
  slider: {
    flex: 1,
  },
  card: {
    flex: 1,
    backgroundColor: WHITE,
    borderRadius: borderRadius.lg,
    padding: 28,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    ...cardShadow,
    marginVertical: 8,
  },
  iconWrap: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stepBadgeRow: {
    flexDirection: 'row',
  },
  stepBadge: {
    borderRadius: borderRadius.md,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  stepBadgeText: {
    color: WHITE,
    fontSize: 12,
    fontWeight: '700',
  },
  stepTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: GRAY_900,
    textAlign: 'center',
  },
  stepBody: {
    fontSize: 15,
    color: GRAY_600,
    textAlign: 'center',
    lineHeight: 22,
  },
  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 6,
    marginTop: spacing.item,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: GRAY_300,
  },
  dotActive: {},
  navRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.section,
    paddingVertical: spacing.section,
    gap: 12,
    paddingBottom: Platform.OS === 'ios' ? spacing.section * 2 : spacing.section,
  },
  navBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: borderRadius.md,
    paddingVertical: 12,
    paddingHorizontal: 20,
    gap: 4,
  },
  navBtnPrimary: {
    flex: 1,
    justifyContent: 'center',
  },
  navBtnSecondary: {
    backgroundColor: GRAY_100,
  },
  navBtnHidden: {
    opacity: 0,
    pointerEvents: 'none',
  },
  navBtnPrimaryText: {
    color: WHITE,
    fontWeight: '700',
    fontSize: 16,
    textAlign: 'center',
    flex: 1,
  },
  navBtnSecondaryText: {
    fontWeight: '600',
    fontSize: 15,
  },
});
