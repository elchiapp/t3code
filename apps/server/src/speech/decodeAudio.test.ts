// oxlint-disable effecttsgo/node-builtin-import -- spawns native afconvert/ffmpeg to generate a fixture M4A file for end-to-end decode testing.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { decodeM4aToFloat32Pcm, isM4aDecoderAvailable } from "./decodeAudio.ts";

function buildSineWav(durationSeconds = 0.25, sampleRate = 16_000): Uint8Array {
  const sampleCount = Math.floor(sampleRate * durationSeconds);
  const dataBytes = sampleCount * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataBytes, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8);
  wav.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < sampleCount; i++) {
    view.setInt16(
      44 + i * 2,
      Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000),
      true,
    );
  }
  return wav;
}

describe("decodeM4aToFloat32Pcm", () => {
  effectIt.effect("rejects malformed or non-M4A payloads", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decodeM4aToFloat32Pcm(new Uint8Array([1, 2, 3, 4])));
      expect(error._tag).toBe("SpeechInvalidAudioError");
    }),
  );

  effectIt.effect.skipIf(!isM4aDecoderAvailable())(
    "decodes a real 24 kbps mono M4A recording into 16 kHz Float32 PCM",
    () =>
      Effect.gen(function* () {
        const m4aBytes = yield* Effect.acquireUseRelease(
          Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-m4a-test-"))),
          (dir) =>
            Effect.promise(async () => {
              const wavPath = NodePath.join(dir, "in.wav");
              const m4aPath = NodePath.join(dir, "in.m4a");
              await NodeFSP.writeFile(wavPath, buildSineWav(0.3));
              if (NodeFS.existsSync("/usr/bin/afconvert")) {
                NodeChildProcess.execFileSync("/usr/bin/afconvert", [
                  "-f",
                  "m4af",
                  "-d",
                  "aac@16000",
                  "-c",
                  "1",
                  "-b",
                  "24000",
                  wavPath,
                  m4aPath,
                ]);
              } else {
                NodeChildProcess.execFileSync("ffmpeg", [
                  "-hide_banner",
                  "-loglevel",
                  "error",
                  "-y",
                  "-i",
                  wavPath,
                  "-c:a",
                  "aac",
                  "-b:a",
                  "24k",
                  "-ac",
                  "1",
                  "-ar",
                  "16000",
                  m4aPath,
                ]);
              }
              return await NodeFSP.readFile(m4aPath);
            }),
          (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
        );
        const decoded = yield* decodeM4aToFloat32Pcm(m4aBytes);
        expect(decoded.byteLength).toBeGreaterThan(16_000 * 0.2 * 4);
        expect(decoded.byteLength % 4).toBe(0);
        const samples = new Float32Array(
          decoded.buffer,
          decoded.byteOffset,
          decoded.byteLength / 4,
        );
        let peak = 0;
        for (const s of samples) {
          expect(Number.isFinite(s)).toBe(true);
          if (Math.abs(s) > peak) peak = Math.abs(s);
        }
        expect(peak).toBeGreaterThan(0.1);
      }),
  );
});
