// src/components/Spotlight.tsx
//
// Dims the screen except one target view and shows a tip bubble next to it.
// Used by the admin setup guide (SetupGuide.tsx) and the rider/parent/driver
// tour (RoleTour.tsx). Render it as the last child of the area it should dim.

import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text';
import { useAccessibility } from '../contexts/AccessibilityContext';
import { useOrgTheme } from '../org/useOrgTheme';
import { MOTION } from '../constants/motion';
import { GRAY_700, GRAY_900, WHITE } from '../constants/theme';
import { borderRadius, cardShadow } from '../styles/common';

type Rect = { x: number; y: number; width: number; height: number };
const HOLE_PAD = 6;
const BUBBLE_GAP = 14;
/** A taller target (a long card) is cut to this share of the screen so the bubble still fits. */
const MAX_HOLE_SHARE = 0.45;

type Frame = {
  key: string;
  hole: Rect;
  size: { width: number; height: number };
  // The step's text, kept with its frame so the words and the highlight
  // change together instead of the text jumping ahead of the cutout.
  label: string;
  title: string;
  body: string;
};

const MOVE_MS = 280;

export function Spotlight({
  stepKey,
  getNode,
  layoutTick,
  label,
  title,
  body,
  actions,
  onDimPress,
  onHolePress,
}: {
  /** The step being shown, or null to hide. A new key re-measures and moves the highlight. */
  stepKey: string | null;
  getNode: () => View | null;
  /** Bump to re-measure (the target moved). */
  layoutTick: number;
  label: string;
  title: string;
  body: string;
  actions: ReactNode;
  onDimPress: () => void;
  /**
   * Tapping the highlighted area. Left out, the target itself gets the tap
   * (the admin guide wants the real button pressed).
   */
  onHolePress?: () => void;
}) {
  const { primaryColor } = useOrgTheme();
  const { motionReduced } = useAccessibility();
  const overlayRef = useRef<View>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const fade = useRef(new Animated.Value(0)).current;
  const bubbleIn = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  // The cutout, animated between steps (layout props, so JS-driven).
  const hx = useRef(new Animated.Value(0)).current;
  const hy = useRef(new Animated.Value(0)).current;
  const hw = useRef(new Animated.Value(0)).current;
  const hh = useRef(new Animated.Value(0)).current;
  const text = useRef({ label, title, body });
  text.current = { label, title, body };

  // Find the target on screen. Measured a second time once tab switches,
  // scrolls and layout animations have settled.
  useEffect(() => {
    if (!stepKey) { setFrame(null); return; }
    let cancelled = false;
    const measure = () => {
      const node = getNode();
      const overlay = overlayRef.current;
      if (!node || !overlay) return;
      overlay.measureInWindow((ox, oy, ow, oh) => {
        node.measureInWindow((x, y, width, height) => {
          if (cancelled) return;
          if (!width || !height) { setFrame(null); return; }
          // Padded, then kept on screen (a tab button sits at the edges).
          const left = Math.max(0, x - ox - HOLE_PAD);
          const top = Math.max(0, y - oy - HOLE_PAD);
          const right = Math.min(ow, x - ox + width + HOLE_PAD);
          const bottom = Math.min(oh, y - oy + height + HOLE_PAD);
          const hole = {
            x: left,
            y: top,
            width: right - left,
            height: Math.min(bottom - top, oh * MAX_HOLE_SHARE),
          };
          setFrame((prev) => {
            // A re-measure that lands where we already are changes nothing.
            if (prev && prev.key === stepKey
              && Math.abs(prev.hole.x - hole.x) < 2 && Math.abs(prev.hole.y - hole.y) < 2
              && Math.abs(prev.hole.width - hole.width) < 2 && Math.abs(prev.hole.height - hole.height) < 2) {
              return prev;
            }
            return { key: stepKey, hole, size: { width: ow, height: oh }, ...text.current };
          });
        });
      });
    };
    const t1 = setTimeout(measure, 60);
    const t2 = setTimeout(measure, 400);
    return () => { cancelled = true; clearTimeout(t1); clearTimeout(t2); };
  }, [stepKey, layoutTick, getNode]);

  const visible = !!stepKey && !!frame;

  // Fade the whole overlay in once; after that the cutout glides from step
  // to step and only the bubble fades.
  const shownBefore = useRef(false);
  useEffect(() => {
    if (!visible) { fade.setValue(0); shownBefore.current = false; return; }
    if (motionReduced) { fade.setValue(1); return; }
    Animated.timing(fade, { toValue: 1, duration: MOTION.fadeInMs, useNativeDriver: true }).start();
  }, [visible, motionReduced, fade]);

  const frameKey = frame?.key;
  useEffect(() => {
    if (!frame) return;
    const { hole } = frame;
    const glide = shownBefore.current && !motionReduced;
    shownBefore.current = true;
    if (!glide) {
      hx.setValue(hole.x); hy.setValue(hole.y); hw.setValue(hole.width); hh.setValue(hole.height);
      return;
    }
    const to = (v: Animated.Value, toValue: number) =>
      Animated.timing(v, { toValue, duration: MOVE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    const anim = Animated.parallel([to(hx, hole.x), to(hy, hole.y), to(hw, hole.width), to(hh, hole.height)]);
    anim.start();
    return () => anim.stop();
  }, [frame, motionReduced, hx, hy, hw, hh]);

  // The bubble fades up at its new spot for each step.
  useEffect(() => {
    if (!frameKey) return;
    if (motionReduced) { bubbleIn.setValue(1); return; }
    bubbleIn.setValue(0);
    Animated.timing(bubbleIn, {
      toValue: 1, duration: 220, delay: shownBefore.current ? MOVE_MS * 0.5 : 0,
      easing: Easing.out(Easing.quad), useNativeDriver: true,
    }).start();
  }, [frameKey, motionReduced, bubbleIn]);

  useEffect(() => {
    if (!visible || motionReduced) { pulse.setValue(0); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 0, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [visible, motionReduced, pulse]);

  const dimStyle = (style: object) => (
    <AnimatedPressable style={[spot.dim, style]} onPress={onDimPress} accessible={false} />
  );
  const holeRect = { left: hx, top: hy, width: hw, height: hh };

  return (
    <View ref={overlayRef} style={StyleSheet.absoluteFill} pointerEvents="box-none" collapsable={false}>
      {visible && frame && (() => {
        const { hole, size } = frame;
        const below = hole.y + hole.height / 2 < size.height / 2;
        const arrowLeft = Math.min(Math.max(hole.x + hole.width / 2 - 8, 24), size.width - 40);
        return (
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]} pointerEvents="box-none">
            {/* Four dim panels around the target. */}
            {dimStyle({ top: 0, left: 0, right: 0, height: hy })}
            {dimStyle({ top: Animated.add(hy, hh), left: 0, right: 0, bottom: 0 })}
            {dimStyle({ top: hy, left: 0, width: hx, height: hh })}
            {dimStyle({ top: hy, left: Animated.add(hx, hw), right: 0, height: hh })}
            {onHolePress && (
              <AnimatedPressable style={[spot.holeCatcher, holeRect]} onPress={onHolePress} accessible={false} />
            )}

            <Animated.View pointerEvents="none" style={[spot.ringBox, holeRect]}>
              <View style={[spot.ring, { borderColor: primaryColor }]} />
              {!motionReduced && (
                <Animated.View
                  style={[
                    spot.ring,
                    {
                      borderColor: primaryColor,
                      opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }),
                      transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] }) }],
                    },
                  ]}
                />
              )}
            </Animated.View>

            <Animated.View
              style={[
                spot.bubble,
                below
                  ? { top: hole.y + hole.height + BUBBLE_GAP }
                  : { bottom: size.height - hole.y + BUBBLE_GAP },
                {
                  opacity: bubbleIn,
                  transform: [{ translateY: bubbleIn.interpolate({ inputRange: [0, 1], outputRange: [below ? -6 : 6, 0] }) }],
                },
              ]}
              accessibilityViewIsModal
            >
              <View style={[spot.arrow, below ? { top: -7 } : { bottom: -7 }, { left: arrowLeft - 16 }]} />
              <Text style={[spot.label, { color: primaryColor }]}>{frame.label}</Text>
              <Text style={spot.title}>{frame.title}</Text>
              <Text style={spot.body}>{frame.body}</Text>
              <View style={spot.actions}>{actions}</View>
            </Animated.View>
          </Animated.View>
        );
      })()}
    </View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const spot = StyleSheet.create({
  dim: { position: 'absolute', backgroundColor: 'rgba(15, 23, 42, 0.55)' },
  holeCatcher: { position: 'absolute' },
  ringBox: { position: 'absolute' },
  // Square-ish so it lines up with the undimmed cutout (a rectangle).
  ring: { ...StyleSheet.absoluteFillObject, borderWidth: 2, borderRadius: 4 },
  bubble: {
    position: 'absolute',
    left: 16,
    right: 16,
    backgroundColor: WHITE,
    borderRadius: borderRadius.lg,
    padding: 16,
    ...cardShadow,
  },
  arrow: {
    position: 'absolute',
    width: 14,
    height: 14,
    backgroundColor: WHITE,
    transform: [{ rotate: '45deg' }],
  },
  label: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 },
  title: { fontSize: 17, fontWeight: '700', color: GRAY_900, marginBottom: 4 },
  body: { fontSize: 14, lineHeight: 20, color: GRAY_700 },
  actions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 },
});
