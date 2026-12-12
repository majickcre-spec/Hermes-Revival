# MMU app shells (iPhone + Android)

The app opens Majick Music University from our server, so fixes to lessons, screens and sounds reach everyone without a store review.
The native side handles what a web page can't do well on a phone: the sound session (plays on silent, keeps playing when locked, comes back after a call), mic permission, and later MIDI and Bluetooth sensors.

- Live build (App Store / Google Play): `npx cap sync`, then build.
- Test build (TestFlight / Play closed test): `MMU_ENV=test MMU_TEST_URL=https://<test site>/app.html npx cap sync`, then build.
- Check the shell's settings: `npm run check`.
- The Capacitor CLI needs Node 24+.

Building:
- iPhone: needs a Mac with Xcode. `npx cap open ios`, set the Team (Apple Developer account) under Signing, then Product → Archive → upload to TestFlight.
- Android: Android Studio (or Gradle with the Android SDK). `npx cap open android`, then Build → Generate Signed App Bundle → upload to Play Console.

The app ID `com.majickmusic.mmu` is permanent once the first build is uploaded.
