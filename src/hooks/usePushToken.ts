// src/hooks/usePushToken.ts
// Requests notification permission and saves the device's Expo push token to
// the user's Firestore doc, once the user is signed into an org. Running this
// post-sign-in (rather than at cold app launch) means the permission prompt
// appears with real context — "you're about to use live tracking" — instead
// of blindly on first open, which App Review flags and users tend to decline.
// Must be used inside AuthProvider.
import { useEffect } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/firebaseconfig';
import { useAuth } from '../auth/AuthProvider';

/** Android channel for new-stop-request alerts. Android fixes a channel's
 *  sound when it's first created, so to change the sound later, use a new id. */
export const STOP_REQUEST_CHANNEL_ID = 'stop-requests';
export const STOP_REQUEST_SOUND = 'stop_request.wav';

export function usePushToken() {
  const { user, orgId, role } = useAuth();
  // Wait until membership is confirmed. Writing the token first (merge) made
  // Firestore briefly show a local user doc with no role, which AuthProvider
  // read as 'student': an admin or driver saw the rider screens for a moment
  // after signing in on Android.
  const memberConfirmed = !!role;

  useEffect(() => {
    if (!user || !orgId || !memberConfirmed) return;

    const registerToken = async () => {
      try {
        const current = await Notifications.getPermissionsAsync();
        let { status } = current;
        // Android 13+ reports a never-asked permission as 'denied' (with
        // canAskAgain), never 'undetermined', so ask whenever we still can.
        if (status !== 'granted' && current.canAskAgain) {
          ({ status } = await Notifications.requestPermissionsAsync());
        }
        if (status !== 'granted') return;

        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync(STOP_REQUEST_CHANNEL_ID, {
            name: 'New stop requests',
            importance: Notifications.AndroidImportance.HIGH,
            sound: STOP_REQUEST_SOUND,
            vibrationPattern: [0, 250, 150, 250],
          });
        }

        const projectId =
          Constants.expoConfig?.extra?.eas?.projectId ??
          (Constants as any).easConfig?.projectId;

        const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;

        await setDoc(
          doc(db, 'orgs', orgId, 'users', user.uid),
          { expoPushToken: token },
          { merge: true },
        );
      } catch {
        // Non-critical: push notifications degrade gracefully if token can't be saved.
      }
    };

    registerToken();
  }, [user?.uid, orgId, memberConfirmed]);
}
