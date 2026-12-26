import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexGlobalInstructionsContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  it("keeps every entry within Codex's per-entry cap with browser and device tools", () => {
    const context = buildCodexAdditionalContext(
      { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
      { browser: true, device: true },
    );

    for (const [key, entry] of Object.entries(context)) {
      // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
      const bytes = Buffer.byteLength(entry.value, "utf8");
      const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
      NodeAssert.ok(
        bytes <= limit,
        `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
      );
    }
  });

  it("splits long global agent instructions into Codex-safe additionalContext entries", () => {
    NodeAssert.equal(buildCodexGlobalInstructionsContext("   "), undefined);
    const longText = Array.from(
      { length: 120 },
      (_, i) => `Rule ${i + 1}: Store memory in OpenTodo notes with clear labels.`,
    ).join("\n");
    const entries = buildCodexGlobalInstructionsContext(longText);
    NodeAssert.ok(entries !== undefined);
    const keys = Object.keys(entries);
    NodeAssert.ok(keys.length >= 2);
    NodeAssert.equal(keys[0], "t3_code_global_instructions_01");
    for (const [key, entry] of Object.entries(entries)) {
      const bytes = Buffer.byteLength(entry.value, "utf8");
      NodeAssert.ok(
        bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
        `${key} exceeded Codex per-entry cap (${bytes} bytes)`,
      );
    }
    const rejoined = keys.map((k) => entries[k]!.value).join("\n");
    NodeAssert.ok(rejoined.includes("<global_agent_instructions>"));
    NodeAssert.ok(rejoined.includes("</global_agent_instructions>"));
    NodeAssert.ok(rejoined.includes("Rule 120:"));
  });
});
