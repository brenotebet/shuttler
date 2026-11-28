// src/components/SetupGuide.tsx
//
// The interactive setup guide on the Org Setup screen (see
// src/utils/setupGuide.ts for which step shows when). Three pieces:
//
// - SetupGuideProvider: wraps the screen, collects what its tabs report
//   (which tab, stop form open, route editor open...) and works out the step.
// - SetupGuideSpotlight: dims the screen except the button to tap next.
//   Tapping the dimmed area hides it until the next step ("not now").
// - SetupGuideTip: an in-flow tip card for forms and sheets, where a cutout
//   would drift as the content scrolls. Context reaches into Modals, so it
//   also works inside the route editor and the invite sheet.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, TouchableOpacity, View, type ViewStyle, type StyleProp } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { Text } from '../../components/Text';
import { useAccessibility } from '../contexts/AccessibilityContext';
import { useOrgTheme } from '../org/useOrgTheme';
import { MOTION } from '../constants/motion';
import { GRAY_500, GRAY_700, GRAY_900, WHITE } from '../constants/theme';
import { borderRadius, cardShadow } from '../styles/common';
import { showToast } from './Toast';
import { Spotlight } from './Spotlight';
import {
  currentSetupGuideStep,
  getSetupGuideStep,
  setupGuideStorageKey,
  shouldRunSetupGuide,
  SETUP_GUIDE_PARTS,
  type SetupGuideState,
  type SetupGuideStatus,
  type SetupGuideStepId,
} from '../utils/setupGuide';

/** What the screen's tabs report; the rest of SetupGuideState comes from props. */
type Reported = Pick<SetupGuideState, 'tab' | 'stopsView' | 'stopMode' | 'routeEditor' | 'inviteSheetOpen'>;

type SpotlightTarget = Extract<SetupGuideStepId,
  'openStopsTab' | 'openStopsView' | 'addFirstStop' | 'newRoute' | 'openUsersTab' | 'tapInvite'>;

type GuideContextValue = {
  /** The current step, or null when the guide is off or has nothing to show. */
  stepId: SetupGuideStepId | null;
  report: (patch: Partial<Reported>) => void;
  /** A ref callback marking a view as the spotlight target for that step. */
  target: (id: SpotlightTarget) => (node: View | null) => void;
  /** Call from a target's onLayout so the spotlight follows it. */
  relayout: () => void;
  markDriverInviteShared: () => void;
  skip: () => void;
  // Spotlight internals, shared with SetupGuideSpotlight.
  targetNode: (id: SetupGuideStepId) => View | null;
  layoutTick: number;
  pausedStep: SetupGuideStepId | null;
  pause: (id: SetupGuideStepId) => void;
};

const noop = () => {};
const GuideContext = createContext<GuideContextValue>({
  stepId: null,
  report: noop,
  target: () => noop,
  relayout: noop,
  markDriverInviteShared: noop,
  skip: noop,
  targetNode: () => null,
  layoutTick: 0,
  pausedStep: null,
  pause: noop,
});

export const useSetupGuide = () => useContext(GuideContext);

/** Reports part of the guide's state while the calling component is mounted. */
export function useSetupGuideReport(patch: Partial<Reported>, resetOnUnmount?: Partial<Reported>) {
  const { report } = useSetupGuide();
  const key = JSON.stringify(patch);
  useEffect(() => {
    report(patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, report]);
  const resetKey = JSON.stringify(resetOnUnmount ?? null);
  useEffect(() => {
    if (!resetOnUnmount) return;
    return () => report(resetOnUnmount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, report]);
}

export function SetupGuideProvider({
  orgId,
  uid,
  stopCount,
  routeCount,
  unroutedStopCount,
  hasDriver,
  initialTab,
  replay,
  visible,
  children,
}: {
  orgId: string | undefined;
  uid: string | undefined;
  stopCount: number;
  routeCount: number;
  unroutedStopCount: number;
  /** null while still loading: the guide waits instead of guessing. */
  hasDriver: boolean | null;
  initialTab: string;
  /** Opened from "Show me how": start even if it was finished or skipped. */
  replay: boolean;
  /** False while another screen (e.g. the welcome slides) is on top. */
  visible: boolean;
  children: React.ReactNode;
}) {
  const [running, setRunning] = useState(false);
  const [reported, setReported] = useState<Reported>({
    tab: initialTab,
    stopsView: 'stops',
    stopMode: 'list',
    routeEditor: null,
    inviteSheetOpen: false,
  });
  const [driverInviteShared, setDriverInviteShared] = useState(false);
  const [pausedStep, setPausedStep] = useState<SetupGuideStepId | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const nodes = useRef(new Map<string, View | null>());
  const refCallbacks = useRef(new Map<string, (node: View | null) => void>());

  const storageKey = orgId && uid ? setupGuideStorageKey(orgId, uid) : null;
  const save = useCallback((status: SetupGuideStatus) => {
    if (storageKey) AsyncStorage.setItem(storageKey, status).catch(() => {});
  }, [storageKey]);

  // Decide once per screen visit whether to run. stopCount is read once:
  // the guide shouldn't stop because the admin just added a stop.
  const orgHasStopsAtOpen = useRef(stopCount > 0);
  useEffect(() => {
    if (!storageKey) return;
    let cancelled = false;
    AsyncStorage.getItem(storageKey)
      .then((saved) => {
        if (cancelled) return;
        const run = shouldRunSetupGuide(saved as SetupGuideStatus | null, {
          orgHasStops: orgHasStopsAtOpen.current,
          replay,
        });
        if (run) {
          save('active');
          setDriverInviteShared(false);
          setRunning(true);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [storageKey, replay, save]);

  const report = useCallback((patch: Partial<Reported>) => {
    setReported((prev) => {
      const next = { ...prev, ...patch };
      return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
    });
  }, []);

  const computed = running && hasDriver !== null
    ? currentSetupGuideStep({ ...reported, stopCount, routeCount, unroutedStopCount, hasDriver, driverInviteShared })
    : null;

  useEffect(() => {
    if (computed !== 'done') return;
    setRunning(false);
    save('done');
    showToast(
      hasDriver
        ? 'Setup done. Riders can request stops once a driver goes online.'
        : 'Invite shared. Once your driver signs up, make them a Driver under Users.',
      'success',
      6000,
    );
  }, [computed, hasDriver, save]);

  const stepId = visible && computed !== 'done' ? computed : null;

  // Screen readers hear each step as it comes up.
  useEffect(() => {
    if (!stepId) return;
    const s = getSetupGuideStep(stepId);
    AccessibilityInfo.announceForAccessibility(`Setup guide. ${s.title}. ${s.body}`);
  }, [stepId]);

  const value = useMemo<GuideContextValue>(() => ({
    stepId,
    report,
    target: (id) => {
      let cb = refCallbacks.current.get(id);
      if (!cb) {
        cb = (node) => { nodes.current.set(id, node); };
        refCallbacks.current.set(id, cb);
      }
      return cb;
    },
    relayout: () => setLayoutTick((t) => t + 1),
    markDriverInviteShared: () => setDriverInviteShared(true),
    skip: () => {
      setRunning(false);
      save('skipped');
      showToast('Setup guide hidden. Replay it from Menu → Setup Guide.', 'info', 5000);
    },
    targetNode: (id) => nodes.current.get(id) ?? null,
    layoutTick,
    pausedStep,
    pause: (id) => setPausedStep(id),
  }), [stepId, report, save, layoutTick, pausedStep]);

  return <GuideContext.Provider value={value}>{children}</GuideContext.Provider>;
}

// ─── Spotlight ────────────────────────────────────────────────────────────────

/** Render as the last child of the screen so it sits above everything. */
export function SetupGuideSpotlight() {
  const { stepId, targetNode, layoutTick, pausedStep, pause, skip } = useSetupGuide();
  const { primaryColor } = useOrgTheme();

  const step = stepId && stepId !== 'done' ? getSetupGuideStep(stepId) : null;
  const show = !!step && step.kind === 'spotlight' && pausedStep !== stepId;
  const getNode = useCallback(() => (stepId ? targetNode(stepId) : null), [stepId, targetNode]);

  return (
    <Spotlight
      stepKey={show && step ? step.id : null}
      getNode={getNode}
      layoutTick={layoutTick}
      label={step ? `Setup guide · ${step.part} of ${SETUP_GUIDE_PARTS}` : ''}
      title={step?.title ?? ''}
      body={step?.body ?? ''}
      onDimPress={() => step && pause(step.id)}
      actions={
        <>
          <TouchableOpacity onPress={skip} hitSlop={8} accessibilityRole="button">
            <Text style={spot.skip}>Skip guide</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => step && pause(step.id)} hitSlop={8} accessibilityRole="button">
            <Text style={[spot.later, { color: primaryColor }]}>Not now</Text>
          </TouchableOpacity>
        </>
      }
    />
  );
}

// ─── Inline tip ───────────────────────────────────────────────────────────────

/** Shows the current step's tip if it's one of `steps` (inline steps only). */
export function SetupGuideTip({
  steps,
  action,
  style,
}: {
  steps: SetupGuideStepId[];
  action?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const { stepId, skip } = useSetupGuide();
  const { primaryColor } = useOrgTheme();
  const { motionReduced } = useAccessibility();
  const enter = useRef(new Animated.Value(0)).current;

  const step = stepId && stepId !== 'done' && steps.includes(stepId) ? getSetupGuideStep(stepId) : null;
  const shown = step?.kind === 'inline' ? step : null;

  useEffect(() => {
    if (!shown) return;
    if (motionReduced) { enter.setValue(1); return; }
    enter.setValue(0);
    Animated.spring(enter, { toValue: 1, ...MOTION.popIn, useNativeDriver: true }).start();
  }, [shown?.id, motionReduced, enter]);

  if (!shown) return null;
  return (
    <Animated.View
      style={[
        tip.card,
        { borderLeftColor: primaryColor },
        {
          opacity: enter,
          transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
        },
        style,
      ]}
      accessibilityLiveRegion="polite"
    >
      <View style={tip.headerRow}>
        <Icon name="lightbulb-outline" size={16} color={primaryColor} />
        <Text style={[tip.part, { color: primaryColor }]}>
          Setup guide · {shown.part} of {SETUP_GUIDE_PARTS}
        </Text>
        <TouchableOpacity onPress={skip} hitSlop={8} accessibilityRole="button" accessibilityLabel="Skip setup guide">
          <Text style={tip.skip}>Skip</Text>
        </TouchableOpacity>
      </View>
      <Text style={tip.title}>{shown.title}</Text>
      <Text style={tip.body}>{shown.body}</Text>
      {action && (
        <TouchableOpacity
          onPress={action.onPress}
          style={[tip.actionBtn, { backgroundColor: primaryColor }]}
          accessibilityRole="button"
        >
          <Text style={tip.actionText}>{action.label}</Text>
          <Icon name="arrow-forward" size={16} color={WHITE} />
        </TouchableOpacity>
      )}
    </Animated.View>
  );
}

const spot = StyleSheet.create({
  skip: { fontSize: 14, color: GRAY_500, fontWeight: '600' },
  later: { fontSize: 14, fontWeight: '700' },
});

const tip = StyleSheet.create({
  card: {
    backgroundColor: WHITE,
    borderRadius: borderRadius.md,
    borderLeftWidth: 4,
    padding: 14,
    marginBottom: 12,
    ...cardShadow,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  part: { flex: 1, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 },
  skip: { fontSize: 13, color: GRAY_500, fontWeight: '600' },
  title: { fontSize: 15, fontWeight: '700', color: GRAY_900, marginBottom: 2 },
  body: { fontSize: 13, lineHeight: 19, color: GRAY_700 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  actionText: { color: WHITE, fontSize: 14, fontWeight: '700' },
});
