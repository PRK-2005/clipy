import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { detectSilences, extractAudio, ffmpegFailureCause, readWavInfo, readWavSlice } from "../src/audio.js";
import { transcribe } from "../src/index.js";
import { tempDir } from "./helpers.js";

const dir = tempDir();
const video = join(dir, "clip.mp4");
const gappy = join(dir, "gappy.m4a");
const silentVideo = join(dir, "silent.mp4");

function ff(args: string[]) {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
}

beforeAll(() => {
  // 3 s of 48 kHz stereo tone with a small video track.
  ff(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=3", "-ac", "2", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
  // tone 2 s, silence 2 s, tone 2 s
  ff([
    "-f", "lavfi", "-i", "sine=frequency=300:duration=2",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
    "-f", "lavfi", "-i", "sine=frequency=300:duration=2",
    "-filter_complex", "[0:a]aresample=44100[a];[2:a]aresample=44100[c];[a][1:a][c]concat=n=3:v=0:a=1",
    "-c:a", "aac", gappy,
  ]);
  ff(["-f", "lavfi", "-i", "color=c=red:s=64x64:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", silentVideo]);
});

describe("extractAudio", () => {
  const prev = process.env.CLIPY_FFMPEG;
  afterEach(() => {
    if (prev === undefined) delete process.env.CLIPY_FFMPEG;
    else process.env.CLIPY_FFMPEG = prev;
  });

  it("turns a video into 16 kHz mono 16-bit WAV", async () => {
    const out = join(dir, "clip.wav");
    await extractAudio(video, out);
    const info = await readWavInfo(out);
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16 });
    expect(info.durationSec).toBeGreaterThan(2.9);
    expect(info.durationSec).toBeLessThan(3.2);
    const slice = await readWavSlice(out, info, 1, 0.5);
    expect(slice.readUInt32LE(40)).toBe(16000);
  });

  it("says clearly when ffmpeg is missing", async () => {
    process.env.CLIPY_FFMPEG = "/nonexistent/ffmpeg";
    await expect(extractAudio(video, join(dir, "x.wav"))).rejects.toThrow(/ffmpeg was not found/);
  });

  it("says clearly when the file has no audio", async () => {
    await expect(extractAudio(silentVideo, join(dir, "y.wav"))).rejects.toThrow(/no audio track/);
  });

  it("can be cancelled", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(extractAudio(video, join(dir, "z.wav"), ac.signal)).rejects.toThrow(/cancelled/);
  });
});

describe("detectSilences", () => {
  it("finds the silent stretch", async () => {
    const wav = join(dir, "gappy.wav");
    await extractAudio(gappy, wav);
    const spans = await detectSilences(wav);
    expect(spans.length).toBeGreaterThanOrEqual(1);
    const mid = spans.find((s) => s.startSec > 1.5 && s.endSec < 4.5);
    expect(mid).toBeDefined();
    expect(mid!.endSec - mid!.startSec).toBeGreaterThan(1.5);
  });
});

describe("a path ffmpeg cannot read", () => {
  const missing = join(dir, "missing.mp4");
  const text = join(dir, "notes.txt");
  const folder = join(dir, "a-folder");
  beforeAll(() => {
    writeFileSync(text, "not a video\n");
    mkdirSync(folder, { recursive: true });
  });

  const cases = [
    { name: "a missing file", path: missing, cause: `${missing} does not exist` },
    { name: "a text file", path: text, cause: `${text} is not a video or audio file` },
    // On Windows ffmpeg says "Permission denied" for a folder, so this also checks the path is looked at.
    { name: "a folder", path: folder, cause: `${folder} is a folder` },
  ];
  const configs = [
    { kind: "none" },
    // Fails before any request: nothing listens on port 9.
    { kind: "openai-compatible", baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
  ] as const;

  for (const { name, path, cause } of cases) {
    for (const config of configs) {
      it(`names the cause for ${name} (${config.kind})`, async () => {
        const err = await transcribe(path, config).then(
          () => null,
          (e: unknown) => e as Error,
        );
        expect(err?.message).toBe(cause);
        // Never ffmpeg's own words.
        expect(err?.message).not.toMatch(/Error opening|No such file|Invalid data|exit/);
      });
    }
  }
});

describe("ffmpegFailureCause", () => {
  it("maps ffmpeg's reasons to short causes and nothing else", () => {
    const tail = (reason: string) => `[in#0 @ 0x1] Error opening input: ${reason}\nError opening input file file:/x/y.\nError opening input files: ${reason}\n`;
    expect(ffmpegFailureCause(tail("No such file or directory"))).toBe("does not exist");
    expect(ffmpegFailureCause(tail("Invalid data found when processing input"))).toBe("is not a video or audio file");
    expect(ffmpegFailureCause(tail("Is a directory"))).toBe("is a folder");
    expect(ffmpegFailureCause(tail("Permission denied"))).toBe("cannot be opened: permission denied");
    expect(ffmpegFailureCause(tail("Protocol not found"))).toBeUndefined();
    expect(ffmpegFailureCause("")).toBeUndefined();
  });

  it("reads only the lines about the input, never the output's", () => {
    const out = "[out#0/wav @ 0x2] Error opening output file:/x/nodir/out.wav.\nError opening output files: No such file or directory\n";
    expect(ffmpegFailureCause(out, "file:/x/in.mp4")).toBeUndefined();
    expect(ffmpegFailureCause("[out#0/wav @ 0x2] Error opening output: Permission denied\n", "file:/x/in.mp4")).toBeUndefined();
    // Older ffmpeg names the input and the reason on one line, with no "Error opening input".
    expect(ffmpegFailureCause("file:/x/in.mp4: No such file or directory\n", "file:/x/in.mp4")).toBe("does not exist");
    // An input in a folder named "output" is still the input.
    expect(ffmpegFailureCause("Error opening input file file:/output/in.mp4.\nError opening input files: Is a directory\n", "file:/output/in.mp4")).toBe("is a folder");
    // ...but a line about another path that merely starts with the input's name is not about the input.
    expect(ffmpegFailureCause("file:/x/in.mp4.wav: Permission denied\n", "file:/x/in.mp4")).toBeUndefined();
  });
});

describe("an input that exists but names a missing file", () => {
  it("is not called missing", async () => {
    // ffmpeg reads this playlist, then says "Error opening input files: No such file or directory" about nope.wav.
    const list = join(dir, "list.ffconcat");
    writeFileSync(list, "ffconcat version 1.0\nfile 'nope.wav'\n");
    const err = await extractAudio(list, join(dir, "list.wav")).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toMatch(/^ffmpeg could not read the audio in .*list\.ffconcat \(exit -?\d+\)$/);
  });
});

describe("an output ffmpeg cannot write", () => {
  // The input is fine, so the message must not blame it.
  it("is not reported as a problem with the input", async () => {
    for (const out of [join(dir, "no-such-folder", "sub", "out.wav"), folderForOutput()]) {
      const err = await extractAudio(video, out).then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(err?.message, out).toMatch(/^ffmpeg could not read the audio in .*clip\.mp4 \(exit -?\d+\)$/);
    }
  });
});

function folderForOutput(): string {
  const f = join(dir, "existing-folder");
  mkdirSync(f, { recursive: true });
  return f;
}

describe("transcribe with transcription off", () => {
  it("returns no segments and one gap over the file, and cleans up its temp folder", async () => {
    const prevTmp = process.env.TMPDIR;
    const scratch = tempDir();
    process.env.TMPDIR = scratch;
    const stages: string[] = [];
    let r;
    try {
      expect(tmpdir()).toBe(scratch);
      r = await transcribe(video, { kind: "none" }, { onProgress: (p) => stages.push(p.stage) });
    } finally {
      if (prevTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmp;
    }
    expect(r.segments).toEqual([]);
    expect(r.engine).toBe("none");
    expect(r.gaps).toHaveLength(1);
    expect(r.gaps[0]).toMatchObject({ startMs: 0, reason: "transcription off" });
    expect(r.gaps[0].endMs).toBeGreaterThan(2900);
    expect(stages).toContain("extract");
    expect(readdirSync(scratch)).toEqual([]);
  });
});
