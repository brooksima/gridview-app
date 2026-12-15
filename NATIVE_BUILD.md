# GridView — Native iOS & Android build guide

Plain-language guide for turning the GridView web app into the App Store / Google Play apps.

## What is already set up

The web app is wrapped with **Capacitor 9** (pinned versions in `package.json`). The web files are **bundled inside** the app (not loaded from the website), which is what Apple prefers.

| Item | Value |
|---|---|
| App name | GridView |
| Bundle / application ID | `com.gridviewuasservices.gridview` |
| Version | **1.0.0** (iOS build **1**, Android versionCode **1**) |
| Config | `capacitor.config.ts` |
| iOS project | `ios/` (Swift Package Manager — no CocoaPods needed) |
| Android project | `android/` |
| Icon / splash source art | `resources/` (regenerate with `npm run assets`) |
| Push scaffold (unused until keys exist) | `src/lib/nativePush.ts` |

Permissions already declared:
- **iOS** (`ios/App/App/Info.plist`): camera, photo library (read + save), location while in use, with plain-English reasons. Also `ITSAppUsesNonExemptEncryption=false` (the app only uses standard HTTPS) so you skip the export-compliance question.
- **Android** (`AndroidManifest.xml`): INTERNET, ACCESS_NETWORK_STATE, CAMERA, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION, POST_NOTIFICATIONS. Camera/location hardware are marked "not required". The FileProvider that the WebView camera (`<input capture>`) needs is present.

The build-time check done in the box: web build OK, `tsc` OK, `npx cap sync` OK, **Android debug APK built OK**. iOS could not be built here (needs a Mac).

## Everyday command (after any web change)

```bash
npm install
npm run cap:sync        # = npm run build  +  npx cap sync  (copies the web app into ios/ and android/)
```

## Android

Free. Needs JDK 21 + Android SDK (Android Studio installs both; it runs on Windows, e.g. the ASUS ROG Strix laptop).

**Debug APK (for testing on a phone, no accounts needed):**
```bash
npm run android:debug
# result: android/app/build/outputs/apk/debug/app-debug.apk   (copy it to a phone and install)
```
In Android Studio instead: *File > Open > the `android` folder*, then *Build > Build APK(s)*.

**Release for Google Play** (needs the Play Console account, $25 one-time):
1. Create an **upload keystore** once (keep it and its passwords safe — **if lost, you cannot update the app without a Google recovery process**; back it up in 2 places, never commit it to git):
   `keytool -genkeypair -v -keystore gridview-upload.jks -alias gridview -keyalg RSA -keysize 2048 -validity 10000`
2. In Android Studio: *Build > Generate Signed App Bundle / APK > Android App Bundle*, choose the keystore. Or add a `signingConfigs.release` block to `android/app/build.gradle` reading the keystore path/passwords from `~/.gradle/gradle.properties`, then `npm run android:bundle`.
3. Upload `android/app/build/outputs/bundle/release/app-release.aab` in Play Console. Turn on **Play App Signing** (default) so Google holds the final signing key.
4. New personal Play accounts must run a closed test (12 testers for 14 days) before production; a **business/organization** account (GridView UAS Services L.L.C., uses the D-U-N-S number) skips that requirement.

Build in the box (already installed, not committed): JDK in `/workspace/toolchains/jdk`, SDK in `/workspace/toolchains/android-sdk`; `export JAVA_HOME=/workspace/toolchains/jdk ANDROID_HOME=/workspace/toolchains/android-sdk` then `npm run android:debug`. The built test APK is copied to `/workspace/gridview-builds/gridview-1.0.0-debug.apk`.

## iOS — requires a Mac (or a cloud Mac)

Apple only allows iOS apps to be built and uploaded with Xcode on macOS. Nothing here can be done on Windows/Linux.

**Steps (on a Mac with Xcode, after joining the Apple Developer Program, $99/yr):**
```bash
git clone https://github.com/brooksima/gridview-app && cd gridview-app
npm install
npm run cap:sync
npx cap open ios        # opens Xcode
```
In Xcode: select the **App** target > *Signing & Capabilities* > pick your Team (automatic signing; bundle ID `com.gridviewuasservices.gridview`). Choose *Any iOS Device (arm64)* > *Product > Archive* > *Distribute App > App Store Connect*. Then in App Store Connect add the listing, privacy answers and submit for review. TestFlight lets you test on real iPhones first.

**Cheapest ways to get a Mac:**
1. **Codemagic** (cloud, free tier ≈ 500 macOS build-minutes/month) — connects to the GitHub repo, builds, signs and uploads to TestFlight with no Mac of your own. Best option. You provide an App Store Connect API key + let it create signing certificates.
2. **GitHub Actions macOS runners** — free minutes for private repos are limited and macOS counts 10×; public repos are free. Needs the same signing secrets.
3. A used/borrowed **Mac mini** (older M1 minis are the cheapest hardware route) — only needed for a couple of builds a year.
4. Ionic Appflow — paid; not recommended.

## Push notifications (later)

The web app's own web push keeps working in browsers/installed PWA, but **not** inside the iOS app. For native:
- **iOS**: Apple Developer account > Keys > create an **APNs Auth Key** (.p8). In Xcode add the *Push Notifications* capability.
- **Android**: free **Firebase** project > add Android app `com.gridviewuasservices.gridview` > download `google-services.json` into `android/app/` (the Gradle build already switches the Google services plugin on automatically when that file exists).
- A small Supabase Edge Function must save each device token and send via APNs/FCM. `src/lib/nativePush.ts` has the app side; it is intentionally not wired into the UI yet.

## Things to know / later work

- **Password reset and sign-up confirmation emails** link to the website. Inside the native app, tapping them opens the browser, not the app. To fix: add a deep link / universal link (Associated Domains on iOS, an intent filter on Android) and add the redirect to Supabase Auth settings. Not needed for first submission; users can reset on the web.
- The service worker (offline app shell) does not run inside iOS's wrapper but does on Android; both are fine because the web files are bundled. The offline upload queue (IndexedDB) works in both.
- **Apple review**: the app must work for reviewers — use the App Review demo account (see the store-listing notes) and keep in-app account deletion and the privacy/terms/support links (already in the app).
- Icons: iOS uses a 1024×1024 opaque icon (no transparency); Android uses an adaptive icon (white background + logo mark). The splash is the full logo on a white card over brand navy (#021f33). Replace files in `resources/` and run `npm run assets` to change them.
- Don't commit keystores, `.p8` files, `google-services.json` secrets you consider private, or `local.properties` (the last is already ignored).

## Inventory export on Android
Exports are saved to the app cache and opened with the system share sheet (@capacitor/filesystem + @capacitor/share). Layout was checked at DJI RC Plus (1920x1200) and RC Pro Enterprise (1920x1080) landscape sizes.
