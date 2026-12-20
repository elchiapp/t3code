// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- spawns OS-native afconvert/ffmpeg with a hard timeout to decode compressed M4A voice uploads.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { isSpeechM4aContainer, speechPcm16ToFloat32 } from "@t3tools/shared/speech";
import * as Effect from "effect/Effect";

import { SpeechInvalidAudioError } from "./SpeechService.ts";

const AFCONVERT_PATH = "/usr/bin/afconvert";
const MAX_M4A_BYTES = 128 * 1024 * 1024;
const MAX_DECODED_PCM16_BYTES = 512 * 1024 * 1024;
const DECODE_TIMEOUT_MS = 30_000;

type DecoderBackend = "afconvert" | "ffmpeg" | null;

let cachedBackend: DecoderBackend | undefined;

function detectM4aDecoder(): DecoderBackend {
  if (cachedBackend !== undefined) return cachedBackend;
  if (NodeFS.existsSync(AFCONVERT_PATH)) {
    cachedBackend = "afconvert";
    return cachedBackend;
  }
  const probe = NodeChildProcess.spawnSync("ffmpeg", ["-version"], {
    stdio: "ignore",
    timeout: 2_000,
    windowsHide: true,
  });
  cachedBackend = probe.status === 0 ? "ffmpeg" : null;
  return cachedBackend;
}

/** True when this host has a local decoder (`afconvert` on macOS or `ffmpeg`) for M4A uploads. */
export function isM4aDecoderAvailable(): boolean {
  return detectM4aDecoder() !== null;
}

function extractWavPcm16(wav: Uint8Array): Uint8Array {
  // RIFF....WAVE container header check
  if (
    wav.byteLength < 44 ||
    wav[0] !== 0x52 ||
    wav[1] !== 0x49 ||
    wav[2] !== 0x46 ||
    wav[3] !== 0x46 ||
    wav[8] !== 0x57 ||
    wav[9] !== 0x41 ||
    wav[10] !== 0x56 ||
    wav[11] !== 0x45
  ) {
    throw new Error("Invalid WAV header from M4A decoder.");
  }
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const id = String.fromCharCode(
      wav[offset]!,
      wav[offset + 1]!,
      wav[offset + 2]!,
      wav[offset + 3]!,
    );
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > wav.byteLength) break;
    if (id === "data") return wav.subarray(dataStart, dataEnd);
    offset = dataEnd + (size % 2);
  }
  throw new Error("Missing WAV data chunk from M4A decoder.");
}

function runCommand(command: string, args: ReadonlyArray<string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 1024) stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out after ${DECODE_TIMEOUT_MS}ms`));
    }, DECODE_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}: ${stderr.trim()}`));
    });
  });
}

/**
 * Decodes an M4A/AAC container upload into 16 kHz mono Float32 PCM bytes using the host's
 * built-in `afconvert` (macOS) or `ffmpeg`.
 */
export const decodeM4aToFloat32Pcm = Effect.fn("SpeechService.decodeM4a")(function* (
  m4aBytes: Uint8Array,
) {
  const backend = detectM4aDecoder();
  if (!backend) {
    return yield* new SpeechInvalidAudioError({
      byteLength: m4aBytes.byteLength,
      message: "M4A audio decoding is not available on this environment.",
    });
  }
  if (m4aBytes.byteLength > MAX_M4A_BYTES || !isSpeechM4aContainer(m4aBytes)) {
    return yield* new SpeechInvalidAudioError({
      byteLength: m4aBytes.byteLength,
      message: "audio must be a valid M4A container",
    });
  }

  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: async () => {
        const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-voice-m4a-"));
        await NodeFSP.chmod(dir, 0o700);
        return dir;
      },
      catch: (cause) =>
        new SpeechInvalidAudioError({
          byteLength: m4aBytes.byteLength,
          message: cause instanceof Error ? cause.message : "Could not allocate decode workspace.",
        }),
    }),
    (dir) =>
      Effect.tryPromise({
        try: async () => {
          const inputPath = NodePath.join(dir, "input.m4a");
          await NodeFSP.writeFile(inputPath, m4aBytes, { mode: 0o600 });
          let pcm16: Uint8Array;
          if (backend === "afconvert") {
            const wavPath = NodePath.join(dir, "output.wav");
            await runCommand(AFCONVERT_PATH, [
              "-f",
              "WAVE",
              "-d",
              "LEI16@16000",
              "-c",
              "1",
              inputPath,
              wavPath,
            ]);
            const stat = await NodeFSP.stat(wavPath);
            if (stat.size > MAX_DECODED_PCM16_BYTES + 1024) {
              throw new Error("Decoded M4A audio exceeds maximum length.");
            }
            const wavBytes = await NodeFSP.readFile(wavPath);
            pcm16 = extractWavPcm16(wavBytes);
          } else {
            const rawPath = NodePath.join(dir, "output.s16le");
            await runCommand("ffmpeg", [
              "-hide_banner",
              "-loglevel",
              "error",
              "-nostdin",
              "-y",
              "-i",
              inputPath,
              "-vn",
              "-sn",
              "-dn",
              "-f",
              "s16le",
              "-acodec",
              "pcm_s16le",
              "-ac",
              "1",
              "-ar",
              "16000",
              rawPath,
            ]);
            const stat = await NodeFSP.stat(rawPath);
            if (stat.size > MAX_DECODED_PCM16_BYTES) {
              throw new Error("Decoded M4A audio exceeds maximum length.");
            }
            pcm16 = await NodeFSP.readFile(rawPath);
          }
          if (pcm16.byteLength === 0 || pcm16.byteLength % 2 !== 0) {
            throw new Error("Decoded M4A audio was empty or misaligned.");
          }
          return speechPcm16ToFloat32(pcm16);
        },
        catch: (cause) =>
          new SpeechInvalidAudioError({
            byteLength: m4aBytes.byteLength,
            message: cause instanceof Error ? cause.message : "Could not decode M4A audio.",
          }),
      }),
    (dir) =>
      Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {})),
  );
});
