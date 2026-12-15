import type { CapacitorConfig } from '@capacitor/cli';

// Native wrapper config. The web app is BUNDLED into the native app (webDir = dist),
// not loaded from the live site, which is what Apple prefers. Build web first: npm run build
const config: CapacitorConfig = {
  appId: 'com.gridviewuasservices.gridview',
  appName: 'GridView',
  webDir: 'dist',
  backgroundColor: '#021f33',
  ios: {
    contentInset: 'always',
    backgroundColor: '#021f33',
    scheme: 'GridView',
  },
  android: {
    backgroundColor: '#021f33',
    allowMixedContent: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#021f33',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
      splashFullScreen: true,
      splashImmersive: false,
    },
    StatusBar: {
      style: 'DARK', // light text on the navy header
      backgroundColor: '#021f33',
      overlaysWebView: false,
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
