import type { CapacitorConfig } from "@capacitor/cli";

/*
 * Majick Music University — app shell.
 * The app opens MMU from our server, so fixes reach everyone without a store review.
 * Two versions, the same shell:
 *   live (default):  npx cap sync           → the live site (App Store / Google Play)
 *   test:            MMU_ENV=test npx cap sync → the test site (TestFlight / Play closed test)
 * The bundled www/ folder only holds the "no connection" page.
 */
const LIVE_URL = "https://frontend-production-19da.up.railway.app/app.html";
const TEST_URL = process.env.MMU_TEST_URL || "https://frontend-staging.up.railway.app/app.html"; // set MMU_TEST_URL once the Railway test site exists
const isTest = process.env.MMU_ENV === "test";
const url = isTest ? TEST_URL : LIVE_URL;

const config: CapacitorConfig = {
  appId: "com.majickmusic.mmu", // permanent once the first build is uploaded — change it before then if needed
  appName: "Majick Music",
  webDir: "www",
  server: {
    url,
    errorPath: "offline.html",
    allowNavigation: [new URL(LIVE_URL).host, new URL(TEST_URL).host],
  },
  ios: {
    contentInset: "never",
    backgroundColor: "#0f1115",
    limitsNavigationsToAppBoundDomains: false,
  },
  android: {
    backgroundColor: "#0f1115",
    allowMixedContent: false,
  },
};

export default config;
