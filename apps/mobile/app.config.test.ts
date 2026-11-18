import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "io.elchiapp.t3attested"],
  ["development", "io.elchiapp.t3attested.dev"],
  ["preview", "io.elchiapp.t3attested.preview"],
  ["production", "io.elchiapp.t3attested"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.updates?.enabled).toBe(false);
  expect(config.extra?.eas).toEqual({
    projectId: "20c376d3-10e2-4878-ab88-b2ccf194ce23",
    observe: { endpointUrl: "https://observe.invalid" },
  });
  expect(config.extra?.clerk.publishableKey).toBeNull();
  expect(config.ios?.associatedDomains).toEqual([]);
});
