"use strict";

const { withAppBuildGradle, withGradleProperties } = require("expo/config-plugins");

const MARKER = "// t3-android-release-signing";

const SIGNING_PROPERTIES_HELPERS = `
${MARKER}
def t3ReleaseSigningProp = { String name ->
    def envVal = System.getenv(name)
    if (envVal != null && !envVal.trim().isEmpty()) {
        return envVal.trim()
    }
    def propVal = findProperty(name)
    if (propVal != null && !propVal.toString().trim().isEmpty()) {
        return propVal.toString().trim()
    }
    return null
}
def t3ReleaseKeystorePath = t3ReleaseSigningProp('T3_ANDROID_KEYSTORE_PATH')
def t3ReleaseKeystorePassword = t3ReleaseSigningProp('T3_ANDROID_KEYSTORE_PASSWORD')
def t3ReleaseKeyAlias = t3ReleaseSigningProp('T3_ANDROID_KEY_ALIAS')
def t3ReleaseKeyPassword = t3ReleaseSigningProp('T3_ANDROID_KEY_PASSWORD')
`;

const RELEASE_SIGNING_CONFIG_BLOCK = `        release {
            if (t3ReleaseKeystorePath) {
                storeFile file(t3ReleaseKeystorePath)
            }
            if (t3ReleaseKeystorePassword) {
                storePassword t3ReleaseKeystorePassword
            }
            if (t3ReleaseKeyAlias) {
                keyAlias t3ReleaseKeyAlias
            }
            if (t3ReleaseKeyPassword) {
                keyPassword t3ReleaseKeyPassword
            }
        }`;

const RELEASE_TASK_GRAPH_GUARD = `
${MARKER}-guard
gradle.taskGraph.whenReady { taskGraph ->
    def requiresReleaseSigning = taskGraph.allTasks.any { task ->
        def lower = task.name.toLowerCase(java.util.Locale.ROOT)
        task.project == project &&
            lower.contains('release') &&
            !lower.contains('test') &&
            !lower.contains('lint')
    }
    if (requiresReleaseSigning) {
        def missing = []
        if (!t3ReleaseKeystorePath) missing << 'T3_ANDROID_KEYSTORE_PATH'
        if (!t3ReleaseKeystorePassword) missing << 'T3_ANDROID_KEYSTORE_PASSWORD'
        if (!t3ReleaseKeyAlias) missing << 'T3_ANDROID_KEY_ALIAS'
        if (!t3ReleaseKeyPassword) missing << 'T3_ANDROID_KEY_PASSWORD'
        if (!missing.isEmpty()) {
            throw new GradleException(
                "Android release builds require signing credentials (never debug.keystore). " +
                "Missing: \${missing.join(', ')}. Set them via environment variables or gradle.properties."
            )
        }
        def keystoreFile = file(t3ReleaseKeystorePath)
        if (!keystoreFile.isFile()) {
            throw new GradleException(
                "Android release keystore file not found at T3_ANDROID_KEYSTORE_PATH=\${keystoreFile.absolutePath}."
            )
        }
    }
}
`;

function applyAndroidReleaseSigning(contents) {
  if (contents.includes(MARKER)) {
    return contents;
  }

  // 1. Insert signing property helpers immediately before the `android {` block.
  const androidBlockMatch = /^android\s*\{/m.exec(contents);
  if (!androidBlockMatch) {
    throw new Error("withAndroidReleaseSigning: could not locate `android {` in app/build.gradle.");
  }
  let next =
    contents.slice(0, androidBlockMatch.index) +
    SIGNING_PROPERTIES_HELPERS +
    "\n" +
    contents.slice(androidBlockMatch.index);

  // 2. Inject `signingConfigs.release` right inside `signingConfigs { ... }`.
  const signingConfigsPattern = /(signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\n\s*\})(\n\s*\})/;
  if (!signingConfigsPattern.test(next)) {
    throw new Error(
      "withAndroidReleaseSigning: could not locate `signingConfigs { debug { ... } }` in app/build.gradle.",
    );
  }
  next = next.replace(signingConfigsPattern, `$1\n${RELEASE_SIGNING_CONFIG_BLOCK}$2`);

  // 3. Switch `buildTypes.release` from `signingConfigs.debug` to `signingConfigs.release`.
  const releaseBlockPattern =
    /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug\b/;
  if (!releaseBlockPattern.test(next)) {
    throw new Error(
      "withAndroidReleaseSigning: could not locate `signingConfig signingConfigs.debug` inside `buildTypes.release` in app/build.gradle.",
    );
  }
  next = next.replace(releaseBlockPattern, "$1signingConfigs.release");

  // 4. Append strict release task-graph credential guard so release builds fail cleanly without credentials.
  next = `${next.trimEnd()}\n${RELEASE_TASK_GRAPH_GUARD}`;

  return next;
}

function setGradleProperty(properties, key, value) {
  const filtered = properties.filter((item) => !(item.type === "property" && item.key === key));
  filtered.push({ type: "property", key, value });
  return filtered;
}

function withAndroidReleaseSigning(config) {
  config = withAppBuildGradle(config, (nextConfig) => {
    if (nextConfig.modResults.language !== "groovy") {
      throw new Error(
        `withAndroidReleaseSigning only supports Groovy build.gradle (got ${nextConfig.modResults.language}).`,
      );
    }
    nextConfig.modResults.contents = applyAndroidReleaseSigning(nextConfig.modResults.contents);
    return nextConfig;
  });

  return withGradleProperties(config, (nextConfig) => {
    let properties = setGradleProperty(
      nextConfig.modResults,
      "android.enableMinifyInReleaseBuilds",
      "true",
    );
    properties = setGradleProperty(
      properties,
      "android.enableShrinkResourcesInReleaseBuilds",
      "true",
    );
    nextConfig.modResults = properties;
    return nextConfig;
  });
}

withAndroidReleaseSigning.applyAndroidReleaseSigning = applyAndroidReleaseSigning;

module.exports = withAndroidReleaseSigning;
