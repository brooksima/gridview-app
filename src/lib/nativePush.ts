// Native push notification scaffold (iOS APNs / Android FCM) for the Capacitor app.
//
// NOT wired into the UI and does nothing on the web: every function returns immediately unless the app is
// running inside the native iOS/Android shell. The web app keeps using its own web push (service worker).
//
// TODO before this can work (needs accounts that cost money or setup by the owner):
//   iOS:     Apple Developer Program ($99/yr) -> create an APNs Auth Key (.p8) -> enable the "Push Notifications"
//            capability in Xcode (App target > Signing & Capabilities).
//   Android: free Firebase project -> add Android app com.gridviewuasservices.gridview -> download
//            google-services.json into android/app/ -> (FCM v1 service account for the server that sends).
//   Server:  a Supabase Edge Function (or similar) must store each device token (register()'s 'registration' event)
//            and send through APNs / FCM. Create a table for tokens with RLS (user can only write their own row).
//   UI:      call registerNativePush() from a settings toggle or after login, once the above exists.
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

export const isNativeApp = (): boolean => Capacitor.isNativePlatform();

export type NativePushHandlers = {
  /** Called with the APNs/FCM device token; send it to your backend and store it for the signed-in user. */
  onToken?: (token: string, platform: 'ios' | 'android') => void;
  /** Called when a notification arrives while the app is open. */
  onReceive?: (title: string | undefined, body: string | undefined, data: Record<string, unknown>) => void;
  /** Called when the user taps a notification. */
  onOpen?: (data: Record<string, unknown>) => void;
  onError?: (message: string) => void;
};

/** Ask permission and register for native push. Returns false on the web or if permission is denied. */
export async function registerNativePush(handlers: NativePushHandlers = {}): Promise<boolean> {
  if (!isNativeApp()) return false;
  const platform = Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';

  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
    perm = await PushNotifications.requestPermissions();
  }
  if (perm.receive !== 'granted') return false;

  await PushNotifications.removeAllListeners();
  await PushNotifications.addListener('registration', (t) => handlers.onToken?.(t.value, platform));
  await PushNotifications.addListener('registrationError', (e) => handlers.onError?.(String(e.error)));
  await PushNotifications.addListener('pushNotificationReceived', (n) =>
    handlers.onReceive?.(n.title, n.body, (n.data ?? {}) as Record<string, unknown>),
  );
  await PushNotifications.addListener('pushNotificationActionPerformed', (a) =>
    handlers.onOpen?.((a.notification.data ?? {}) as Record<string, unknown>),
  );
  await PushNotifications.register();
  return true;
}

/** Stop listening for native push (e.g. on sign-out). Safe to call on the web. */
export async function unregisterNativePush(): Promise<void> {
  if (!isNativeApp()) return;
  await PushNotifications.removeAllListeners();
  await PushNotifications.unregister();
}
