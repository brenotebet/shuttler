import React, { useEffect, useRef } from 'react';
import { View, Platform, ScrollView } from 'react-native'
import { Text } from './components/Text';
import * as SplashScreen from 'expo-splash-screen';

SplashScreen.preventAutoHideAsync().catch(() => {});
import { NavigationContainer, NavigationContainerRef } from '@react-navigation/native';
import StackNavigator, { RootStackParamList } from './navigation/StackNavigator';
import { LocationProvider } from './location/LocationContext';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { DriverProvider } from './drivercontext/DriverContext';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './src/auth/AuthProvider';
import { OrgProvider } from './src/org/OrgContext';
import { AccessibilityProvider } from './src/contexts/AccessibilityContext';
import { usePushToken } from './src/hooks/usePushToken';
import { useFirestoreForegroundRestart } from './src/hooks/useFirestoreForegroundRestart';
import { notificationRoute, NOTIFICATION_ROUTE_WAIT_MS } from './src/utils/notificationRoute';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase/firebaseconfig';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN ?? '',
  enabled: !__DEV__,
  tracesSampleRate: 0.2,
});

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    Sentry.captureException(error, { extra: { componentStack: info.componentStack } });
    addDoc(collection(db, 'crashes'), {
      message: error.message,
      stack: (error.stack ?? '').slice(0, 2000),
      componentStack: (info.componentStack ?? '').slice(0, 2000),
      platform: Platform.OS,
      appVersion: Constants.expoConfig?.version ?? null,
      timestamp: serverTimestamp(),
    }).catch(() => {
      console.error('[crash]', error.message, error.stack);
    });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={{ flex: 1, backgroundColor: '#fff', padding: 32, justifyContent: 'center' }}>
        <Text style={{ fontSize: 18, fontWeight: '700', color: '#DC2626', marginBottom: 8 }}>
          Something went wrong
        </Text>
        <Text style={{ fontSize: 14, color: '#555', marginBottom: 16 }}>
          The app ran into an unexpected error. Please restart. Our team has been notified.
        </Text>
        {__DEV__ && (
          <ScrollView style={{ maxHeight: 300, backgroundColor: '#f3f4f6', borderRadius: 8, padding: 12 }}>
            <Text selectable style={{ fontFamily: 'Menlo', fontSize: 11, color: '#111' }}>
              {this.state.error?.message}
              {'\n\n'}
              {this.state.error?.stack}
            </Text>
          </ScrollView>
        )}
      </View>
    );
  }
}

// While the app is open, alerts are silent except the driver's own new-stop-
// request alert (DriverScreen) — drivers keep the app open on the road and
// need to hear it. The matching server push stays silent in the foreground so
// a request never dings twice.
const STOP_REQUEST_ALERT_KIND = 'driver_stop_request_alert';

Notifications.setNotificationHandler({
  handleNotification: async (notification) => ({
    shouldPlaySound: notification.request.content.data?.kind === STOP_REQUEST_ALERT_KIND,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

function PushTokenRegistrar() {
  usePushToken();
  return null;
}

function FirestoreForegroundRestart() {
  useFirestoreForegroundRestart();
  return null;
}

function NotificationDeepLinker({ navigationRef }: { navigationRef: React.RefObject<NavigationContainerRef<RootStackParamList> | null> }) {
  const lastResponse = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!lastResponse) return;
    const data = lastResponse.notification.request.content.data as
      | Record<string, unknown>
      | undefined;
    if (!data?.type) return;

    // A tap that cold-starts the app arrives while the sign-in stack is still
    // showing behind the loading overlay (auth and the member doc haven't
    // resolved), so its screen doesn't exist yet. Try now, then again each
    // time the navigation state changes, until the role's stack is mounted.
    const tryNavigate = (): boolean => {
      const nav = navigationRef.current;
      if (!nav?.isReady()) return false;
      const route = notificationRoute(data, nav.getRootState()?.routeNames ?? []);
      if (!route) return false;
      switch (route.name) {
        case 'StudentHome':
          nav.navigate('StudentHome', route.params);
          break;
        case 'DriverHome':
          nav.navigate('DriverHome');
          break;
        case 'StudentHistory':
          nav.navigate('StudentHistory');
          break;
      }
      return true;
    };

    if (tryNavigate()) return;

    const unsubscribe = navigationRef.current?.addListener('state', () => {
      if (tryNavigate()) stopWaiting();
    });
    const giveUp = setTimeout(stopWaiting, NOTIFICATION_ROUTE_WAIT_MS);
    function stopWaiting() {
      unsubscribe?.();
      clearTimeout(giveUp);
    }
    return stopWaiting;
  }, [lastResponse]);

  return null;
}

export default function App() {
  const navigationRef = useRef<NavigationContainerRef<RootStackParamList>>(null);

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <AccessibilityProvider>
        <OrgProvider>
          <AuthProvider>
            <PushTokenRegistrar />
            <FirestoreForegroundRestart />
            <DriverProvider>
              <LocationProvider>
                <NavigationContainer ref={navigationRef}>
                  <StackNavigator />
                  <NotificationDeepLinker navigationRef={navigationRef} />
                </NavigationContainer>
              </LocationProvider>
            </DriverProvider>
          </AuthProvider>
        </OrgProvider>
        </AccessibilityProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}
