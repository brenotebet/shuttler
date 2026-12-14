// components/BusRouteTimeline.tsx
// Vertical stop timeline for the rider's bus card: where the bus is now, then
// the next few stops in order, so a rider sees "how far is it from my stop"
// at a glance instead of reading "Next: A → B → C".
import React from 'react';
import { View, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { Text } from './Text';
import { GRAY_300, GRAY_500, GRAY_900, WHITE } from '../src/constants/theme';
import { buildTimelineRows, TIMELINE_SHOWN_STOPS } from '../src/utils/timelineRows';

interface Props {
  /** Stop the bus is at now, or null when it's between stops. */
  atStop: string | null;
  /** Next stops in route order, soonest first (may be the whole loop). */
  upcoming: string[];
  /** Route colour (falls back to the org colour at the call site). */
  color: string;
  /** Highlights the rider's own stop when it appears in the list. */
  highlightStop?: string | null;
}

const RAIL_WIDTH = 24;
export default function BusRouteTimeline({ atStop, upcoming, color, highlightStop }: Props) {
  const rows = buildTimelineRows(upcoming, highlightStop, atStop);
  const mineAt = highlightStop && highlightStop !== atStop ? upcoming.indexOf(highlightStop) : -1;
  const summary = [
    atStop ? `At ${atStop} now` : 'On the way',
    upcoming.length ? `Next ${upcoming.slice(0, TIMELINE_SHOWN_STOPS).join(', then ')}` : null,
    mineAt >= 0 ? `Your stop is ${mineAt === 0 ? 'next' : `${mineAt + 1} stops away`}` : null,
  ].filter(Boolean).join('. ');

  return (
    <View accessible accessibilityLabel={summary} style={styles.wrap}>
      <View style={styles.row}>
        <View style={styles.rail}>
          <View style={[styles.busDot, { backgroundColor: color }]}>
            <Icon name="directions-bus" size={13} color={WHITE} />
          </View>
          {rows.length > 0 && <View style={[styles.line, styles.lineBelow, { backgroundColor: color }]} />}
        </View>
        <Text style={styles.busLabel} numberOfLines={1}>
          {atStop ? `At ${atStop}` : 'On the way'}
        </Text>
      </View>

      {rows.map((row, r) => {
        const isLast = r === rows.length - 1;
        if (row.kind === 'gap') {
          return (
            <View key="gap" style={styles.row}>
              <View style={styles.rail}>
                <View style={[styles.line, styles.lineFull, styles.lineDotted]} />
              </View>
              <Text style={styles.gapLabel}>
                +{row.count} more stop{row.count === 1 ? '' : 's'}
              </Text>
            </View>
          );
        }
        const { name, index: i } = row;
        const isMine = !!highlightStop && name === highlightStop;
        return (
          <View key={`${name}-${i}`} style={styles.row}>
            <View style={styles.rail}>
              <View style={[styles.line, styles.lineAbove, { backgroundColor: i === 0 ? color : GRAY_300 }]} />
              <View
                style={[
                  styles.stopDot,
                  { borderColor: i === 0 ? color : GRAY_300 },
                  isMine && { backgroundColor: color, borderColor: color },
                ]}
              />
              {!isLast && <View style={[styles.line, styles.lineBelow, { backgroundColor: GRAY_300 }]} />}
            </View>
            <Text style={[styles.stopLabel, i === 0 && styles.stopLabelNext]} numberOfLines={1}>
              {name}
            </Text>
            {i === 0 ? (
              <Text style={[styles.tag, { color }]}>NEXT</Text>
            ) : isMine ? (
              <Text style={[styles.tag, { color }]}>YOUR STOP</Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 2, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 30 },
  rail: { width: RAIL_WIDTH, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  line: { position: 'absolute', width: 2, left: RAIL_WIDTH / 2 - 1 },
  lineAbove: { top: 0, height: '50%' },
  lineBelow: { bottom: 0, height: '50%' },
  lineFull: { top: 0, bottom: 0 },
  lineDotted: { backgroundColor: 'transparent', borderLeftWidth: 2, borderStyle: 'dotted', borderColor: GRAY_300, width: 0 },
  busDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  stopDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2.5,
    backgroundColor: WHITE,
    zIndex: 1,
  },
  busLabel: { flex: 1, fontSize: 15, fontWeight: '800', color: GRAY_900 },
  stopLabel: { flex: 1, fontSize: 14, fontWeight: '600', color: GRAY_500 },
  stopLabelNext: { color: GRAY_900, fontWeight: '700' },
  gapLabel: { flex: 1, fontSize: 13, fontWeight: '600', color: GRAY_500, fontStyle: 'italic' },
  tag: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5, marginLeft: 8 },
});
