import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, SPEECH_MAX_OPTIONS_BYTES } from "@t3tools/contracts";

import {
  chooseSetupSpeechModel,
  decodeSpeechImaAdpcmToFloat32,
  decodeSpeechPcmRequest,
  decodeSpeechUploadRequest,
  encodeSpeechImaAdpcm,
  encodeSpeechPcm16,
  encodeSpeechPcmRequest,
  isSpeechM4aContainer,
  recommendSpeechModels,
  resolveSpeechVocabulary,
} from "./speech.ts";

describe("speech PCM request framing", () => {
  it("round-trips options and unaligned PCM without changing audio bytes", () => {
    const pcm = new Uint8Array(new Float32Array([0.25, -0.5]).buffer);
    const options = { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "fr" };
    const body = encodeSpeechPcmRequest(pcm, options);
    const pool = new Uint8Array(body.length + 3);
    pool.set(body, 3);
    expect(decodeSpeechPcmRequest(pool.subarray(3))).toEqual({ pcm, options });
  });

  it("rounds and clamps Float32 to the PCM16 the live stream sends", () => {
    const pcm16 = encodeSpeechPcm16(new Float32Array([0.5, -1, 2]));
    expect([...new Int16Array(pcm16.buffer)]).toEqual([16384, -32768, 32767]);
  });

  it("accepts recordings from clients that predate silence filtering", () => {
    const metadata = new TextEncoder().encode(
      JSON.stringify({
        speechLanguage: "fr",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
      }),
    );
    const body = new Uint8Array(4 + metadata.length + 4);
    new DataView(body.buffer).setUint32(0, metadata.length, true);
    body.set(metadata, 4);
    expect(decodeSpeechPcmRequest(body).options).toEqual({
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: "fr",
      speechRemoveFillerWords: false,
      speechSilenceFiltering: true,
    });
  });

  it("widens 16-bit PCM, which a server that reads only Float32 rejects as oversized options", () => {
    const s16le = new Uint8Array(new Int16Array([0, 16384, -32768]).buffer);
    const body = encodeSpeechPcmRequest({ s16le }, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
    expect(new DataView(body.buffer).getUint32(0, true)).toBeGreaterThan(SPEECH_MAX_OPTIONS_BYTES);
    // The samples start on an even byte in one of these frames and an odd byte in the other.
    const pool = new Uint8Array(body.length + 1);
    pool.set(body, 1);
    for (const frame of [body, pool.subarray(1)]) {
      expect(decodeSpeechPcmRequest(frame).pcm).toEqual(
        new Uint8Array(new Float32Array([0, 0.5, -1]).buffer),
      );
    }
    expect(() => decodeSpeechPcmRequest(body.subarray(0, -1))).toThrow(
      "Invalid 16-bit PCM audio length.",
    );
  });

  it("rejects truncated frames, oversized option lengths and missing audio", () => {
    expect(() => decodeSpeechPcmRequest(new Uint8Array(3))).toThrow();
    const oversized = new Uint8Array(5);
    new DataView(oversized.buffer).setUint32(0, SPEECH_MAX_OPTIONS_BYTES + 1, true);
    expect(() => decodeSpeechPcmRequest(oversized)).toThrow();
    expect(() =>
      decodeSpeechPcmRequest(
        encodeSpeechPcmRequest(new Uint8Array(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS),
      ),
    ).toThrow();
  });

  it("frames and decodes 4-bit IMA-ADPCM uploads with exact sample counts", () => {
    for (const count of [1, 2, 17, 160]) {
      const samples = new Int16Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = Math.round(Math.sin((i / 16) * Math.PI) * 12000);
      }
      const s16le = new Uint8Array(samples.buffer);
      const adpcm = encodeSpeechImaAdpcm(s16le);
      if (count >= 160) expect(adpcm.byteLength).toBeLessThan(s16le.byteLength / 3);
      const body = encodeSpeechPcmRequest({ adpcm }, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
      expect(new DataView(body.buffer).getUint32(0, true)).toBeGreaterThan(
        SPEECH_MAX_OPTIONS_BYTES,
      );
      const decoded = decodeSpeechUploadRequest(body);
      expect(decoded.kind).toBe("pcm");
      if (decoded.kind !== "pcm") continue;
      const out = new Float32Array(
        decoded.pcm.buffer,
        decoded.pcm.byteOffset,
        decoded.pcm.byteLength / 4,
      );
      expect(out.length).toBe(count);
      expect(out[0]).toBeCloseTo(samples[0]! / 32768, 4);
      for (let i = 1; i < count; i++) {
        expect(Math.abs(out[i]! - samples[i]! / 32768)).toBeLessThan(0.08);
      }
    }
    expect(() => decodeSpeechImaAdpcmToFloat32(new Uint8Array(4))).toThrow();
  });

  it("frames and validates compressed M4A container uploads", () => {
    const fakeM4a = new Uint8Array([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0,
    ]);
    expect(isSpeechM4aContainer(fakeM4a)).toBe(true);
    expect(isSpeechM4aContainer(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]))).toBe(
      false,
    );
    const body = encodeSpeechPcmRequest({ m4a: fakeM4a }, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
    expect(new DataView(body.buffer).getUint32(0, true)).toBeGreaterThan(SPEECH_MAX_OPTIONS_BYTES);
    const decoded = decodeSpeechUploadRequest(body);
    expect(decoded).toEqual({
      kind: "m4a",
      m4a: fakeM4a,
      options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    });
    expect(() => decodeSpeechPcmRequest(body)).toThrow();
    const badM4a = encodeSpeechPcmRequest(
      { m4a: new Uint8Array(16) },
      DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    );
    expect(() => decodeSpeechUploadRequest(badM4a)).toThrow("Invalid M4A audio container.");
  });
});

describe("resolveSpeechVocabulary", () => {
  it("prefers project spellings and keeps hints out of the dictionary", () => {
    const personal = Array.from({ length: 100 }, (_, index) => ({
      term: `word${index}`,
      aliases: index === 0 ? ["Effect"] : [],
    }));
    const resolved = resolveSpeechVocabulary({
      personal,
      project: [{ term: "effect", aliases: ["a fact"] }],
      hints: ["  T3   Code ", "word1", "", "x".repeat(51), "t3 code"],
    });
    expect(resolved.speechHints).toEqual(["T3 Code"]);
    expect(resolved.speechCustomWords).toHaveLength(100);
    expect(resolved.speechCustomWords.slice(0, 2)).toEqual([
      { term: "effect", aliases: ["a fact"] },
      { term: "word0", aliases: [] },
    ]);
    expect(resolved.speechCustomWords.at(-1)?.term).toBe("word98");
  });
});

describe("chooseSetupSpeechModel", () => {
  const model = (
    id: string,
    languages: string[],
    supportsLanguageDetection: boolean,
    recommended: boolean,
  ) => ({
    id,
    languages,
    supportsLanguageDetection,
    recommended,
    benchmark: {
      accuracy: Object.fromEntries(
        languages.map((language) => [language, { errorPercent: recommended ? 4 : 10 }]),
      ),
      secondsPer30s: { accelerated: 2, cpu: 3 },
    },
  });
  const catalog = [
    model("unrecommended", ["en", "de", "es"], true, false),
    model("english", ["en"], false, true),
    model("fixed", ["en", "de"], false, true),
    model("detecting", ["en", "de", "fr"], true, true),
  ];

  it.each([
    [
      "keeps the selected English model for an English speaker",
      "english",
      "auto",
      ["en"],
      { id: "english", language: "en" },
    ],
    [
      "skips models that would transcribe English instead of German",
      "english",
      "auto",
      ["de", "en"],
      { id: "detecting", language: "de" },
    ],
    [
      "accepts a model without detection for a chosen language",
      "english",
      "de",
      ["en"],
      { id: "fixed", language: "de" },
    ],
    ["offers nothing when no model transcribes the language", "english", "auto", ["ja"], undefined],
  ] as const)("%s", (_, selectedModelId, intent, preferred, expected) => {
    const choice = chooseSetupSpeechModel(catalog, {
      selectedModelId,
      intent,
      preferred,
      benchmarkTier: "accelerated",
    });
    expect(choice && { id: choice.model.id, language: choice.language }).toEqual(expected);
  });
});

describe("recommendSpeechModels", () => {
  const model = (
    id: string,
    errors: Record<string, number>,
    wait: number | null,
    cpu: number | null,
  ) => ({
    id,
    languages: Object.keys(errors),
    benchmark: {
      accuracy: Object.fromEntries(
        Object.entries(errors).map(([language, errorPercent]) => [language, { errorPercent }]),
      ),
      secondsPer30s: { accelerated: wait, cpu },
    },
  });
  const models = [
    model("balanced", { en: 4, de: 16 }, 2, 7),
    model("fast", { en: 7, de: 7 }, 1, 3),
    model("accurate", { en: 2, de: 2 }, 8, 20),
    model("incomplete", { en: 1 }, 1, 1),
  ];

  it("balances all requested languages and assigns each model its first role", () => {
    expect([...recommendSpeechModels(models.slice(0, 3), ["en"], "accelerated")]).toEqual([
      ["balanced", "recommended"],
      ["fast", "faster"],
      ["accurate", "accurate"],
    ]);
    expect([...recommendSpeechModels(models, ["en", "de", "de"], "accelerated")]).toEqual([
      ["fast", "recommended"],
      ["accurate", "accurate"],
    ]);
    expect([...recommendSpeechModels(models.slice(0, 3), ["en"], "cpu")]).toEqual([
      ["fast", "recommended"],
      ["balanced", "accurate"],
    ]);
    expect([...recommendSpeechModels(models, ["en", "de"], "cpu")]).toEqual([
      ["fast", "recommended"],
    ]);
  });
});
