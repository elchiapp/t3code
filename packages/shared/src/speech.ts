import {
  SPEECH_MAX_OPTIONS_BYTES,
  SpeechTranscriptionOptions,
  type SpeechCustomWords,
  type SpeechAudioEncoding,
  type SpeechBenchmarkTier,
} from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import recommendationPolicy from "./speechRecommendationPolicy.json" with { type: "json" };

const decodeOptions = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechTranscriptionOptions));
const encodeOptions = Schema.encodeSync(Schema.fromJsonString(SpeechTranscriptionOptions));

export type SpeechRecommendationRole = "recommended" | "faster" | "accurate";
type RecommendationModel = {
  readonly id: string;
  readonly languages: readonly string[];
  readonly supportsStreaming?: boolean;
  readonly benchmark?: {
    readonly accuracy: Readonly<Record<string, { readonly errorPercent: number }>>;
    readonly secondsPer30s: {
      readonly cpu?: number | null;
      readonly accelerated: number | null;
    };
  };
};

/** Reference accuracy/speed picks; no preference or incomplete measurements get no badge. */
export function recommendSpeechModels(
  models: readonly RecommendationModel[],
  languages: readonly string[],
  tier: SpeechBenchmarkTier | undefined,
) {
  const wanted = [...new Set(languages)];
  const roles = new Map<string, SpeechRecommendationRole>();
  if (wanted.length === 0 || tier === undefined) return roles;
  const policy = recommendationPolicy;
  const scored = models.flatMap((model) => {
    if (!wanted.every((language) => model.languages.includes(language))) return [];
    const errors = wanted.map((language) => model.benchmark?.accuracy[language]?.errorPercent);
    const wait = model.benchmark?.secondsPer30s[tier];
    if (
      wait == null ||
      !Number.isFinite(wait) ||
      wait < 0 ||
      errors.some((error) => error === undefined || !Number.isFinite(error) || error < 0)
    )
      return [];
    const measured = errors as number[];
    const error = Math.exp(
      measured.reduce((sum, value) => sum + Math.log(value), 0) / measured.length,
    );
    const worst = Math.max(...measured);
    // A model three times as fast may make speedTradeErrorShare more errors.
    const blended = (1 - policy.worstLanguageWeight) * error + policy.worstLanguageWeight * worst;
    const accuracy = model.supportsStreaming
      ? blended * (1 - policy.streamingErrorDiscount)
      : blended;
    const speedWeight = Math.log(1 / (1 - policy.speedTradeErrorShare)) / Math.log(3);
    return [
      {
        id: model.id,
        error,
        worst,
        wait,
        cost:
          Math.log(accuracy + policy.errorOffsetPercent) +
          speedWeight * Math.log(Math.max(wait, policy.instantWaitSeconds)),
      },
    ];
  });
  if (scored.length === 0) return roles;
  const useful = scored.filter((model) => model.worst < policy.maxLanguageErrorPercent);
  const pool = useful.length ? useful : scored;
  const lowest = (items: typeof scored, score: (item: (typeof scored)[number]) => number) =>
    items.reduce<(typeof scored)[number] | undefined>(
      (best, item) => (best === undefined || score(item) < score(best) ? item : best),
      undefined,
    );
  const withinBudget = pool.filter((model) => model.wait <= policy.overallMaxWaitSeconds);
  const withinAccurateBudget = pool.filter((model) => model.wait <= policy.accurateMaxWaitSeconds);
  // Past the overall budget the score decides within the Accurate budget, then the quickest wins.
  const best = (
    useful.length
      ? (lowest(withinBudget, (model) => model.cost) ??
        lowest(withinAccurateBudget, (model) => model.cost) ??
        lowest(pool, (model) => model.wait + model.error / 1000))
      : lowest(pool, (model) => model.worst + model.error / 1000)
  )!;
  const quicker = pool.filter((model) => model.wait < best.wait);
  const fast = useful.length
    ? (lowest(
        quicker.filter((model) => model.wait <= policy.fastMaxWaitSeconds),
        (model) => model.error,
      ) ?? lowest(quicker, (model) => model.wait + model.error / 1000))
    : undefined;
  const accurate = useful.length
    ? lowest(
        pool.filter(
          (model) => model.error < best.error && model.wait <= policy.accurateMaxWaitSeconds,
        ),
        (model) => model.error,
      )
    : undefined;
  for (const [model, role] of [
    [best, "recommended"],
    [fast, "faster"],
    [accurate, "accurate"],
  ] as const) {
    if (model && !roles.has(model.id)) roles.set(model.id, role);
  }
  return roles;
}

// Only offer explicit hints understood by all cloud APIs; other languages can still be detected.
export const cloudSpeechLanguages = {
  supportsLanguageDetection: true,
  languages:
    "ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh".split(
      " ",
    ),
};

/** Resolve the language the model can produce from the requested language. */
export function effectiveSpeechLanguage(
  model: { readonly languages: readonly string[]; readonly supportsLanguageDetection: boolean },
  intent: string,
): string {
  if (model.languages.length === 1) return model.languages[0]!;
  if (intent !== "auto" && model.languages.includes(intent)) return intent;
  if (model.supportsLanguageDetection) return "auto";
  return model.languages.find((language) => language === "en") ?? model.languages[0] ?? "auto";
}

/** The final byte count can arrive before the download finishes writing to disk. */
export function speechModelDownloadPercent(downloaded: number, size: number) {
  return Math.min(99, Math.floor((downloaded * 100) / size));
}

/**
 * The model first-run setup offers: the selected one, else the benchmark pick, else any that the
 * server would really transcribe the person's language with. Without a language hint,
 * offer only the selected model, without a recommendation.
 */
export function chooseSetupSpeechModel<
  Model extends RecommendationModel & {
    readonly supportsLanguageDetection: boolean;
  },
>(
  models: readonly Model[],
  input: {
    readonly selectedModelId: string;
    readonly intent: string;
    readonly preferred: readonly string[];
    readonly benchmarkTier: SpeechBenchmarkTier | undefined;
  },
) {
  if (input.intent === "auto" && input.preferred.length === 0) {
    const model = models.find(({ id }) => id === input.selectedModelId);
    return model && { model, language: null, recommended: false };
  }
  for (const language of input.intent === "auto" ? input.preferred : [input.intent]) {
    const capable = models.filter((model) => {
      const effective = effectiveSpeechLanguage(model, input.intent);
      return effective === language || (effective === "auto" && model.languages.includes(language));
    });
    const recommendedId = recommendSpeechModels(capable, [language], input.benchmarkTier)
      .keys()
      .next().value;
    const model =
      capable.find(({ id }) => id === input.selectedModelId) ??
      capable.find(({ id }) => id === recommendedId) ??
      capable[0];
    if (model) return { model, language, recommended: model.id === recommendedId };
  }
  return undefined;
}

const vocabularyKey = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase();

/**
 * Project spellings win over personal ones. Hint terms, such as the project name or the
 * correction cue, only steer recognition, so they travel apart from the dictionary.
 */
export function resolveSpeechVocabulary(input: {
  readonly personal: SpeechCustomWords;
  readonly project: SpeechCustomWords;
  readonly hints?: ReadonlyArray<string>;
}): { readonly speechCustomWords: SpeechCustomWords; readonly speechHints: string[] } {
  const seen = new Set<string>();
  const speechCustomWords = [...input.project, ...input.personal]
    .flatMap(({ term, aliases }) => {
      if (seen.has(vocabularyKey(term))) return [];
      seen.add(vocabularyKey(term));
      const uniqueAliases = aliases.filter((alias) => {
        if (seen.has(vocabularyKey(alias))) return false;
        seen.add(vocabularyKey(alias));
        return true;
      });
      return [{ term, aliases: uniqueAliases }];
    })
    .slice(0, 100);
  const known = new Set(
    speechCustomWords.flatMap(({ term, aliases }) => [term, ...aliases].map(vocabularyKey)),
  );
  // A hint that is already a dictionary entry keeps that entry and its aliases in place.
  const speechHints = (input.hints ?? []).flatMap((hint) => {
    const term = hint.replace(/\s+/g, " ").trim();
    if (term.length === 0 || term.length > 50 || known.has(vocabularyKey(term))) return [];
    known.add(vocabularyKey(term));
    return [term];
  });
  return { speechCustomWords, speechHints };
}

/** Rounds Float32 samples to the 16-bit PCM a live stream sends, halving its bytes. */
export function encodeSpeechPcm16(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    samples[i] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return new Uint8Array(samples.buffer);
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

// Big-endian ASCII chunk tags for RIFF/WAVE headers, avoiding per-WAV TextEncoder allocations.
const WAV_TAG_RIFF = 0x52494646;
const WAV_TAG_WAVE = 0x57415645;
const WAV_TAG_FMT = 0x666d7420;
const WAV_TAG_DATA = 0x64617461;

/** Encodes the recorder's 16 kHz mono samples as PCM16 WAV. */
export function encodeSpeechWav(samples: Float32Array | { readonly s16le: Uint8Array }) {
  const pcm = samples instanceof Float32Array ? encodeSpeechPcm16(samples) : samples.s16le;
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, WAV_TAG_RIFF, false);
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, WAV_TAG_WAVE, false);
  view.setUint32(12, WAV_TAG_FMT, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, WAV_TAG_DATA, false);
  view.setUint32(40, buffer.byteLength - 44, true);
  new Uint8Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

export function voiceM4aMode(capabilities: object | undefined) {
  const mode = capabilities && "voiceM4a" in capabilities ? capabilities.voiceM4a : undefined;
  return mode === "decode" || mode === "passthrough" ? mode : undefined;
}

const acceptsM4a = (driver: string | undefined) => driver === "codex" || driver === "antigravity";

export interface SelectableAudioModel {
  readonly driver: string;
  readonly supportsAudioInput?: boolean | undefined;
}

// ACP registry agents report audio support only after their session starts.
const needsWav = (model: SelectableAudioModel) =>
  (model.supportsAudioInput === true || model.driver === "acpRegistry") &&
  !acceptsM4a(model.driver);

// The attachment can upload before the user switches agents. Without host conversion,
// keep it playable by every selectable audio model.
export function m4aRecordingName(
  path: string,
  driver: string | undefined,
  durationMillis: number | undefined,
  createdAt: number,
  capabilities?: object,
  selectableModels: readonly SelectableAudioModel[] = [],
) {
  if (
    !path.endsWith(".m4a") ||
    (voiceM4aMode(capabilities) !== "decode" &&
      (!acceptsM4a(driver) || selectableModels.some(needsWav)))
  )
    return null;
  const ms = Math.round(durationMillis ?? 0);
  return Number.isSafeInteger(ms) && ms > 0 && ms < 1_000_000_000
    ? `recording-${createdAt}-${ms}ms.m4a`
    : null;
}

/** M4A is variable-rate. Recorder WAVs have a 44-byte header and 32,000 bytes per second. */
export function voiceMessageDuration(file: {
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly sizeBytes: number;
}): number | null {
  if (file.name.endsWith(".m4a")) {
    if (file.sizeBytes <= 0 || (file.mimeType && file.mimeType !== "audio/mp4")) return null;
    const match = /^recording-\d{13}-([1-9]\d{0,8})ms\.m4a$/.exec(file.name);
    return match ? Number(match[1]) / 1_000 : null;
  }
  if (
    (file.mimeType && file.mimeType !== "audio/wav") ||
    !/^(?:Voice(?: [1-9]\d*)?|recording-\d{13})\.wav$/.test(file.name) ||
    file.sizeBytes <= 44 ||
    file.sizeBytes % 2 !== 0
  )
    return null;
  return (file.sizeBytes - 44) / 32_000;
}

/** 16 kHz mono PCM: Float32 bytes, or the 16-bit samples a phone records. */
export type SpeechPcm = Uint8Array | { readonly s16le: Uint8Array };

/** Widens 16-bit little-endian samples to the Float32 bytes speech models read. */
export function speechPcm16ToFloat32(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.byteLength % 2 !== 0) throw new Error("Invalid 16-bit PCM audio length.");
  // Samples that start on an odd byte are copied, because a typed array view must be aligned.
  const aligned = bytes.byteOffset % 2 === 0 ? bytes : Uint8Array.from(bytes);
  const samples = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 2);
  const pcm = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = samples[i]! / 32768;
  return new Uint8Array(pcm.buffer);
}

const IMA_INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8] as const;
const IMA_STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73,
  80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494,
  544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
  2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
] as const;
const IMA_HEADER_BYTES = 8;

/** Encodes 16-bit little-endian mono PCM into 4-bit IMA-ADPCM (~4x smaller, zero native deps). */
export function encodeSpeechImaAdpcm(s16le: Uint8Array): Uint8Array<ArrayBuffer> {
  if (s16le.byteLength === 0 || s16le.byteLength % 2 !== 0) {
    throw new Error("Invalid 16-bit PCM audio length.");
  }
  const aligned = s16le.byteOffset % 2 === 0 ? s16le : Uint8Array.from(s16le);
  const samples = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 2);
  const sampleCount = samples.length;
  const out = new Uint8Array(IMA_HEADER_BYTES + Math.ceil((sampleCount - 1) / 2));
  const view = new DataView(out.buffer);
  let predictor = samples[0]!;
  let stepIndex = 0;
  if (sampleCount > 1) {
    const initialDelta = Math.abs(samples[1]! - predictor);
    while (stepIndex < IMA_STEP_TABLE.length - 1 && IMA_STEP_TABLE[stepIndex]! < initialDelta) {
      stepIndex++;
    }
  }
  view.setInt16(0, predictor, true);
  view.setUint8(2, stepIndex);
  view.setUint8(3, 0);
  view.setUint32(4, sampleCount, true);
  for (let i = 1; i < sampleCount; i++) {
    const step = IMA_STEP_TABLE[stepIndex]!;
    let diff = samples[i]! - predictor;
    let code = 0;
    if (diff < 0) {
      code = 8;
      diff = -diff;
    }
    let delta = step >> 3;
    if (diff >= step) {
      code |= 4;
      diff -= step;
      delta += step;
    }
    if (diff >= step >> 1) {
      code |= 2;
      diff -= step >> 1;
      delta += step >> 1;
    }
    if (diff >= step >> 2) {
      code |= 1;
      delta += step >> 2;
    }
    predictor = Math.max(-32768, Math.min(32767, predictor + (code & 8 ? -delta : delta)));
    stepIndex = Math.max(
      0,
      Math.min(IMA_STEP_TABLE.length - 1, stepIndex + IMA_INDEX_TABLE[code]!),
    );
    const byteIndex = IMA_HEADER_BYTES + ((i - 1) >> 1);
    if ((i - 1) & 1) out[byteIndex] = out[byteIndex]! | (code << 4);
    else out[byteIndex] = code;
  }
  return out;
}

/** Decodes 4-bit IMA-ADPCM back to Float32 PCM bytes for speech models. */
export function decodeSpeechImaAdpcmToFloat32(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.byteLength < IMA_HEADER_BYTES) throw new Error("Invalid IMA-ADPCM audio header.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let predictor = view.getInt16(0, true);
  let stepIndex = view.getUint8(2);
  const sampleCount = view.getUint32(4, true);
  if (stepIndex >= IMA_STEP_TABLE.length || sampleCount === 0) {
    throw new Error("Invalid IMA-ADPCM audio header.");
  }
  // Cap at ~4.6 hours of 16 kHz mono audio (matches server MAX_TRANSCRIBE_BODY_BYTES).
  if (sampleCount > 268_435_456) throw new Error("IMA-ADPCM audio is too long.");
  const expectedBytes = IMA_HEADER_BYTES + Math.ceil((sampleCount - 1) / 2);
  if (bytes.byteLength !== expectedBytes) throw new Error("Invalid IMA-ADPCM audio length.");
  const pcm = new Float32Array(sampleCount);
  pcm[0] = predictor / 32768;
  for (let i = 1; i < sampleCount; i++) {
    const packed = bytes[IMA_HEADER_BYTES + ((i - 1) >> 1)]!;
    const code = (i - 1) & 1 ? packed >> 4 : packed & 0x0f;
    const step = IMA_STEP_TABLE[stepIndex]!;
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;
    predictor = Math.max(-32768, Math.min(32767, predictor + (code & 8 ? -delta : delta)));
    stepIndex = Math.max(
      0,
      Math.min(IMA_STEP_TABLE.length - 1, stepIndex + IMA_INDEX_TABLE[code]!),
    );
    pcm[i] = predictor / 32768;
  }
  return new Uint8Array(pcm.buffer);
}

/** Checks that raw bytes start with an ISO-BMFF `ftyp` box (MP4/M4A container). */
export function isSpeechM4aContainer(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  );
}

const FORMAT_MASK = 0xc000_0000;
export type SpeechUpload =
  | SpeechPcm
  | { readonly adpcm: Uint8Array }
  | { readonly m4a: Uint8Array };
const M4A_FLAG = 0x4000_0000;
const PCM16_FLAG = 0x8000_0000;
const ADPCM_FLAG = 0xc000_0000;

/**
 * Binary requests contain a four-byte LE header (top 2 bits = audio format, low 30 bits = JSON
 * options byte length), UTF-8 options, then audio payload. Non-zero format flags set high bits so
 * older servers that read only Float32 reject them as oversized options rather than misparsing.
 */
export function encodeSpeechPcmRequest(
  pcm: SpeechUpload,
  options: SpeechTranscriptionOptions,
): Uint8Array<ArrayBuffer> {
  const metadata = textEncoder.encode(encodeOptions(options));
  if (metadata.byteLength > SPEECH_MAX_OPTIONS_BYTES)
    throw new Error("Speech options are too large.");
  let flag = 0;
  let audio: Uint8Array;
  if ("s16le" in pcm) {
    flag = PCM16_FLAG;
    audio = pcm.s16le;
  } else if ("m4a" in pcm) {
    flag = M4A_FLAG;
    audio = pcm.m4a;
  } else if ("adpcm" in pcm) {
    flag = ADPCM_FLAG;
    audio = pcm.adpcm;
  } else {
    audio = pcm;
  }
  const body = new Uint8Array(4 + metadata.byteLength + audio.byteLength);
  new DataView(body.buffer).setUint32(0, (metadata.byteLength + flag) >>> 0, true);
  body.set(metadata, 4);
  body.set(audio, 4 + metadata.byteLength);
  return body;
}

export type DecodedSpeechUpload =
  | { readonly kind: "pcm"; readonly pcm: Uint8Array; readonly options: SpeechTranscriptionOptions }
  | {
      readonly kind: "m4a";
      readonly m4a: Uint8Array;
      readonly options: SpeechTranscriptionOptions;
    };

/** Splits the framed request without widening PCM16, so WAV/PCM16 consumers avoid extra copies. */
export function decodeSpeechUpload(body: Uint8Array) {
  if (body.byteLength < 4) throw new Error("Missing speech options.");
  const header = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true);
  const format = (header & FORMAT_MASK) >>> 0;
  const pcm16 = format === PCM16_FLAG;
  const m4a = format === M4A_FLAG;
  const length = header - format;
  if (length > SPEECH_MAX_OPTIONS_BYTES || 4 + length >= body.byteLength)
    throw new Error("Invalid speech options length.");
  const options = decodeOptions(textDecoder.decode(body.subarray(4, 4 + length)));
  const audio = body.subarray(4 + length);
  if (format === ADPCM_FLAG) {
    return { audio: decodeSpeechImaAdpcmToFloat32(audio), encoding: "float32" as const, options };
  }
  if (pcm16 && audio.byteLength % 2 !== 0) throw new Error("Invalid 16-bit PCM audio length.");
  const encoding: SpeechAudioEncoding | "m4a" = m4a ? "m4a" : pcm16 ? "pcm16" : "float32";
  return { audio, encoding, options };
}

/** Returns Float32 PCM for an uncompressed request. */
export function decodeSpeechPcmRequest(body: Uint8Array) {
  const { audio, encoding, options } = decodeSpeechUpload(body);
  if (encoding === "m4a") throw new Error("Expected PCM audio.");
  return { pcm: encoding === "pcm16" ? speechPcm16ToFloat32(audio) : audio, options };
}

export function decodeSpeechUploadRequest(body: Uint8Array): DecodedSpeechUpload {
  const { audio, encoding, options } = decodeSpeechUpload(body);
  if (encoding === "m4a") {
    if (!isSpeechM4aContainer(audio)) throw new Error("Invalid M4A audio container.");
    return { kind: "m4a", m4a: audio, options };
  }
  return {
    kind: "pcm",
    pcm: encoding === "pcm16" ? speechPcm16ToFloat32(audio) : audio,
    options,
  };
}
