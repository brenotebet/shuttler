// src/components/RoleTour.tsx
//
// The first-login tour for riders, parents and drivers (steps in
// src/utils/roleTour.ts). It wraps the tab navigator, so the spotlight dims
// the whole screen, tab bar included, and can point at the Menu tab.
//
// - RoleTourProvider: decides whether to run, and which step is up.
// - useRoleTourReport: the home screen reports which controls it shows and
//   whether it's ready (focused, loaded).
// - useRoleTour().target(id): a ref callback marking a control for a step.
// - RoleTourMenuTabButton: the Menu tab's button, marked as a target.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useIsFocused } from '@react-navigation/native';
import { PlatformPressable } from '@react-navigation/elements';
import type { BottomTabBarButtonProps } from '@react-navigation/bottom-tabs';
import { Text } from '../../components/Text';
import { useAuth } from '../auth/AuthProvider';
import { useOrg } from '../org/OrgContext';
import { useOrgTheme } from '../org/useOrgTheme';
import { GRAY_500, WHITE } from '../constants/theme';
import { showToast } from './Toast';
import { Spotlight } from './Spotlight';
import {
  buildRoleTourSteps,
  currentRoleTourStep,
  roleTourStorageKey,
  shouldAutoRunRoleTour,
  type RoleTourRole,
  type RoleTourStatus,
  type RoleTourStep,
  type RoleTourTarget,
} from '../utils/roleTour';

type Report = { ready: boolean; available: RoleTourTarget[] };

type RoleTourContextValue = {
  step: RoleTourStep | null;
  stepNumber: number;
  stepCount: number;
  report: (r: Report) => void;
  target: (id: RoleTourTarget) => (node: View | null) => void;
  relayout: () => void;
  next: () => void;
  skip: () => void;
  /** Start again from the first step (Menu → Show me around). */
  replay: () => void;
  canReplay: boolean;
  targetNode: (id: RoleTourTarget) => View | null;
  layoutTick: number;
};

const noop = () => {};
const RoleTourContext = createContext<RoleTourContextValue>({
  step: null,
  stepNumber: 0,
  stepCount: 0,
  report: noop,
  target: () => noop,
  relayout: noop,
  next: noop,
  skip: noop,
  replay: noop,
  canReplay: false,
  targetNode: () => null,
  layoutTick: 0,
});

export const useRoleTour = () => useContext(RoleTourContext);

/** Reports the home screen's state while it's mounted; not ready once it unmounts. */
export function useRoleTourReport(ready: boolean, available: RoleTourTarget[]) {
  const { report } = useRoleTour();
  const key = `${ready}|${available.join(',')}`;
  useEffect(() => {
    report({ ready, available });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, report]);
  useEffect(() => () => report({ ready: false, available: [] }), [report]);
}

const REPLAY_HINT = 'Replay it from Menu → Show me around.';

export function RoleTourProvider({
  role,
  children,
}: {
  /** null (an admin on the driver tabs): no tour. */
  role: RoleTourRole | null;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  const { org } = useOrg();
  // False while a stack screen (a guide, settings) is on top of the tabs.
  const tabsFocused = useIsFocused();
  const [running, setRunning] = useState(false);
  const [seen, setSeen] = useState<ReadonlySet<RoleTourTarget>>(new Set());
  const [reported, setReported] = useState<Report>({ ready: false, available: [] });
  const [layoutTick, setLayoutTick] = useState(0);
  const nodes = useRef(new Map<RoleTourTarget, View | null>());
  const refCallbacks = useRef(new Map<RoleTourTarget, (node: View | null) => void>());

  const orgId = org?.orgId;
  const uid = user?.uid;
  const storageKey = role && orgId && uid ? roleTourStorageKey(orgId, uid) : null;
  const save = useCallback((status: RoleTourStatus) => {
    if (storageKey) AsyncStorage.setItem(storageKey, status).catch(() => {});
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || !orgId || !uid) return;
    let cancelled = false;
    // The welcome slides used this key. Seeing it means an existing user.
    const legacyKey = `onboarding_seen_${orgId}_${uid}`;
    Promise.all([AsyncStorage.getItem(storageKey), AsyncStorage.getItem(legacyKey)])
      .then(([saved, legacy]) => {
        if (cancelled) return;
        if (!shouldAutoRunRoleTour(saved as RoleTourStatus | null, !!legacy)) return;
        // Also marks the slides seen, so they don't open on top of the tour.
        AsyncStorage.setItem(legacyKey, '1').catch(() => {});
        save('active');
        setSeen(new Set());
        setRunning(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [storageKey, orgId, uid, save]);

  const report = useCallback((r: Report) => {
    setReported((prev) =>
      prev.ready === r.ready && prev.available.join(',') === r.available.join(',') ? prev : r);
  }, []);

  const steps = useMemo(
    // The Menu tab is always there.
    () => (role ? buildRoleTourSteps(role, [...reported.available, 'menuTab']) : []),
    [role, reported.available],
  );
  const active = running && reported.ready && tabsFocused;
  const step = active ? currentRoleTourStep(steps, seen) : null;

  // Every step seen: finished.
  useEffect(() => {
    if (!active || step || steps.length === 0) return;
    setRunning(false);
    save('done');
    showToast(`You're all set. ${REPLAY_HINT}`, 'success', 5000);
  }, [active, step, steps.length, save]);

  // Screen readers hear each step as it comes up.
  useEffect(() => {
    if (!step) return;
    AccessibilityInfo.announceForAccessibility(`Tour. ${step.title}. ${step.body}`);
  }, [step]);

  const stepNumber = step ? steps.indexOf(step) + 1 : 0;

  const value = useMemo<RoleTourContextValue>(() => ({
    step,
    stepNumber,
    stepCount: steps.length,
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
    next: () => {
      if (step) setSeen((prev) => new Set(prev).add(step.target));
    },
    skip: () => {
      setRunning(false);
      save('skipped');
      showToast(`Tour hidden. ${REPLAY_HINT}`, 'info', 5000);
    },
    replay: () => {
      setSeen(new Set());
      save('active');
      setRunning(true);
    },
    canReplay: !!role,
    targetNode: (id) => nodes.current.get(id) ?? null,
    layoutTick,
  }), [step, stepNumber, steps.length, report, save, layoutTick, role]);

  return (
    <RoleTourContext.Provider value={value}>
      <View style={styles.fill}>
        {children}
        <RoleTourSpotlight />
      </View>
    </RoleTourContext.Provider>
  );
}

function RoleTourSpotlight() {
  const { step, stepNumber, stepCount, targetNode, layoutTick, next, skip } = useRoleTour();
  const { primaryColor } = useOrgTheme();
  const getNode = useCallback(() => (step ? targetNode(step.target) : null), [step, targetNode]);
  const last = stepNumber === stepCount;

  return (
    <Spotlight
      stepKey={step?.target ?? null}
      getNode={getNode}
      layoutTick={layoutTick}
      label={`Tour · ${stepNumber} of ${stepCount}`}
      title={step?.title ?? ''}
      body={step?.body ?? ''}
      // Nothing behind the tour reacts while it's up: tapping around does
      // nothing, tapping the highlighted control moves on.
      onDimPress={noop}
      onHolePress={next}
      actions={
        <>
          <TouchableOpacity onPress={skip} hitSlop={8} accessibilityRole="button">
            <Text style={styles.skip}>Skip tour</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={next}
            style={[styles.nextBtn, { backgroundColor: primaryColor }]}
            accessibilityRole="button"
          >
            <Text style={styles.nextText}>{last ? 'Done' : 'Next'}</Text>
          </TouchableOpacity>
        </>
      }
    />
  );
}

/** The Menu tab's button, marked so the tour can point at it. */
export function RoleTourMenuTabButton(props: BottomTabBarButtonProps) {
  const { target, relayout } = useRoleTour();
  return (
    <View ref={target('menuTab')} collapsable={false} style={styles.fill} onLayout={relayout}>
      <PlatformPressable {...props} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  skip: { fontSize: 14, color: GRAY_500, fontWeight: '600' },
  nextBtn: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 999 },
  nextText: { color: WHITE, fontSize: 14, fontWeight: '700' },
});
