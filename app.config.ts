import fs from 'fs';
import { ConfigContext, ExpoConfig } from 'expo/config';
import { load } from '@expo/env';

load(process.cwd());

// Firebase Android config (google-services.json) — required for FCM, which
// delivers push notifications on Android. On EAS it comes from the
// GOOGLE_SERVICES_JSON file env var; locally, place the file at the repo root.
const googleServicesFile =
  process.env.GOOGLE_SERVICES_JSON ??
  (fs.existsSync('./google-services.json') ? './google-services.json' : undefined);

const googleMapsApiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ?? '';
// Optional Android-only key for the native Maps SDK, so it can be restricted to
// the app's package + signing SHA-1 (a key can't be restricted to both Android
// and iOS apps). Falls back to the shared key until one is configured.
const googleMapsAndroidApiKey =
  process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY || googleMapsApiKey;
const googleIosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';
// Reversed form of the iOS client ID — must be registered as a URL scheme so
// Google's OAuth flow can redirect back to the app on iOS.
const reversedIosClientId = googleIosClientId
  ? googleIosClientId.split('.').reverse().join('.')
  : '';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Shuttler',
  slug: 'shuttler',
  version: '1.2.4',
  // 'com.shuttler.app' is where expo-auth-session's Google provider returns on
  // Android (`${applicationId}:/oauthredirect`); without it the sign-in tab
  // never hands control back to the app.
  scheme: ['shuttler', 'com.shuttler.app'],
  orientation: 'portrait',
  icon: './assets/icon.png',
  owner: "brenotebet",
  userInterfaceStyle: 'light',
  newArchEnabled: true,
  splash: {
    image: './assets/splash-icon.png',
    resizeMode: 'contain',
    backgroundColor: '#0d0d14',
  },
  ios: {
    bundleIdentifier: 'com.shuttler.app',
    supportsTablet: true,
    config: {
      googleMapsApiKey,
      usesNonExemptEncryption: false,
    },
    infoPlist: {
      NSLocationWhenInUseUsageDescription:
        'Shuttler uses your location to show your position on the shuttle map and find your nearest stop.',
      NSLocationAlwaysAndWhenInUseUsageDescription:
        'Drivers share their location during an active shift so riders can track the shuttle in real time, including while the app is in the background.',
      NSPhotoLibraryUsageDescription: 'Allow Shuttler to access your photo library to upload an organization logo.',
      UIBackgroundModes: ['location', 'remote-notification'],
      ...(reversedIosClientId
        ? { CFBundleURLTypes: [{ CFBundleURLSchemes: [reversedIosClientId] }] }
        : {}),
    },
  },
  android: {
    config: {
      googleMaps: { apiKey: googleMapsAndroidApiKey },
    },
    intentFilters: [
      {
        action: 'VIEW',
        category: ['BROWSABLE', 'DEFAULT'],
        data: [{ scheme: 'shuttler', host: 'sso' }],
      },
    ],
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#ffffff',
    },
    edgeToEdgeEnabled: true,
    // No ACCESS_BACKGROUND_LOCATION: Play requires a declaration and video
    // for it, and watchPositionAsync gets no extra updates from it on Android
    // without a foreground service. Blocked below so no plugin re-adds it.
    permissions: [
      'ACCESS_FINE_LOCATION',
      'ACCESS_COARSE_LOCATION',
    ],
    // Added by the native template or plugins (e.g. image-picker's video
    // recording) but unused by Shuttler — Play flags unjustified permissions.
    blockedPermissions: [
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.RECORD_AUDIO',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
    ...(googleServicesFile ? { googleServicesFile } : {}),
    package: 'com.shuttler.app',
  },
  web: {
    favicon: './assets/favicon.png',
  },
  plugins: [
    // Custom sounds are bundled into the native build — changing them needs a
    // new EAS build, not an OTA update.
    ['expo-notifications', { mode: 'production', sounds: ['./assets/sounds/stop_request.wav'] }],
    ['expo-location'],
    // Logos are only picked from the photo library (AdminOrgSetupScreen), so
    // drop the camera and microphone: no CAMERA/RECORD_AUDIO on Android and
    // no camera/microphone purpose strings on iOS.
    ['expo-image-picker', { cameraPermission: false, microphonePermission: false }],
    ['expo-apple-authentication'],
  ],
  extra: {
    eas: {
      projectId: 'b685dfa1-bef9-4081-bf5c-76e2b18ea30c',
    },
  },
});
