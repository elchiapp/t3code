/// <reference types="node" />

import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const withAndroidReleaseSigning = require("./withAndroidReleaseSigning.cjs") as {
  applyAndroidReleaseSigning: (contents: string) => string;
};
const SAMPLE_BUILD_GRADLE = `
apply plugin: "com.android.application"

android {
    namespace 'io.elchiapp.t3attested'
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`;

describe("mobile security Expo config plugins", () => {
  it("app.config.ts strips permissive network security config and wires attested security plugins", async () => {
    const { default: appConfig } = await import("../app.config.ts");
    const plugins = appConfig.plugins ?? [];
    const pluginNames = plugins.map((entry) => (Array.isArray(entry) ? entry[0] : entry));

    expect(pluginNames).not.toContain("./plugins/withAndroidNetworkSecurityConfig.cjs");
    expect(pluginNames).toContain("./plugins/withDeviceAttestation.cjs");
    expect(pluginNames).toContain("./plugins/withAndroidReleaseSigning.cjs");

    const buildPropsEntry = plugins.find(
      (entry): entry is [string, { android?: Record<string, unknown> }] =>
        Array.isArray(entry) && entry[0] === "expo-build-properties",
    );
    expect(buildPropsEntry?.[1]?.android?.enableMinifyInReleaseBuilds).toBe(true);
    expect(buildPropsEntry?.[1]?.android?.enableShrinkResourcesInReleaseBuilds).toBe(true);
  });

  it("withAndroidReleaseSigning replaces release debug signing and guards release tasks", () => {
    const updated = withAndroidReleaseSigning.applyAndroidReleaseSigning(SAMPLE_BUILD_GRADLE);

    expect(updated).toContain("T3_ANDROID_KEYSTORE_PATH");
    expect(updated).toContain("T3_ANDROID_KEYSTORE_PASSWORD");
    expect(updated).toContain("T3_ANDROID_KEY_ALIAS");
    expect(updated).toContain("T3_ANDROID_KEY_PASSWORD");
    expect(updated).toContain("signingConfig signingConfigs.release");
    expect(updated).toContain("gradle.taskGraph.whenReady");

    // Debug buildType keeps debug signing, release buildType does NOT.
    const buildTypesSection = updated.slice(updated.indexOf("buildTypes {"));
    const releaseSection = buildTypesSection.slice(buildTypesSection.indexOf("release {"));
    expect(releaseSection).not.toContain("signingConfig signingConfigs.debug");
    expect(releaseSection).toContain("signingConfig signingConfigs.release");

    // Idempotent when applied twice.
    expect(withAndroidReleaseSigning.applyAndroidReleaseSigning(updated)).toBe(updated);
  });

  it("withAndroidReleaseSigning throws when release debug signing anchor is missing", () => {
    expect(() =>
      withAndroidReleaseSigning.applyAndroidReleaseSigning("android { buildTypes { } }"),
    ).toThrow(/signingConfigs/);
  });
});
