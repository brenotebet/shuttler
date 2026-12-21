import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native'
import { Text } from '../../components/Text';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { borderRadius } from '../styles/common';
import { DANGER_BG, DANGER_BORDER, DANGER_DARK } from '../constants/theme';

interface Props {
  message: string | null;
  onDismiss?: () => void;
  style?: object;
}

export default function ErrorBanner({ message, onDismiss, style }: Props) {
  if (!message) return null;
  return (
    <View style={[styles.banner, style]}>
      <Icon name="error-outline" size={18} color={DANGER_DARK} style={styles.icon} />
      <Text style={styles.text}>{message}</Text>
      {onDismiss && (
        <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}>
          <Icon name="close" size={18} color={DANGER_DARK} />
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: DANGER_BG,
    borderWidth: 1,
    borderColor: DANGER_BORDER,
    borderRadius: borderRadius.md,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 16,
  },
  icon: {
    marginTop: 1,
  },
  text: {
    flex: 1,
    fontSize: 14,
    color: DANGER_DARK,
    lineHeight: 20,
  },
});
