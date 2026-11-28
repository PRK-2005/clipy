// WAVs built in memory with wavFromPcm or by hand: no ffmpeg needed.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readWavInfo, readWavSlice, wavFromPcm } from "../src/audio.js";
import { tempDir } from "./helpers.js";

const dir = tempDir();
let files = 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** `samples` 16-bit samples where sample i holds the value i, so any slice can be checked by content. */
function rampPcm(samples: number): Buffer {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(i % 32768, i * 2);
  return pcm;
}

function writeWav(bytes: Buffer): string {
  const path = join(dir, `audio-${files++}.wav`);
  writeFileSync(path, bytes);
  return path;
}

/** A RIFF chunk: id, little-endian length, body, and the pad byte an odd length needs. */
function chunk(id: string, body: Buffer, declaredLength = body.length): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, 4, "ascii");
  head.writeUInt32LE(declaredLength, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

/** A 16 kHz mono 16-bit `fmt ` chunk body. */
function fmtBody(sampleRate = 16000): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt16LE(1, 0); // PCM
  b.writeUInt16LE(1, 2); // mono
  b.writeUInt32LE(sampleRate, 4);
  b.writeUInt32LE(sampleRate * 2, 8);
  b.writeUInt16LE(2, 12);
  b.writeUInt16LE(16, 14);
  return b;
}

/** RIFF/WAVE around the given chunks. */
function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from("WAVE", "ascii"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, 4, "ascii");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** The PCM bytes of an in-memory WAV made by wavFromPcm. */
function pcmOf(wav: Buffer): Buffer {
  return wav.subarray(44);
}

describe("wavFromPcm", () => {
  it("writes a 44-byte 16 kHz mono 16-bit header with the right lengths", () => {
    const wav = wavFromPcm(rampPcm(10));
    expect(wav.length).toBe(64);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(4)).toBe(36 + 20);
    expect(wav.toString("ascii", 8, 16)).toBe("WAVEfmt ");
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(28)).toBe(32000);
    expect(wav.toString("ascii", 36, 40)).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(20);
  });

  it("writes the sample rate it is given", () => {
    const wav = wavFromPcm(rampPcm(4), 8000);
    expect(wav.readUInt32LE(24)).toBe(8000);
    expect(wav.readUInt32LE(28)).toBe(16000);
  });
});

describe("readWavInfo", () => {
  it("reads a plain file", async () => {
    const path = writeWav(wavFromPcm(rampPcm(16000 * 3)));
    expect(await readWavInfo(path)).toEqual({
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      dataOffset: 44,
      dataBytes: 96000,
      durationSec: 3,
    });
  });

  it("skips an odd-length LIST chunk before fmt, including its pad byte", async () => {
    const list = chunk("LIST", Buffer.from("INFOx", "ascii")); // 5 bytes, padded to 6
    const pcm = rampPcm(16000);
    const path = writeWav(riff(list, chunk("fmt ", fmtBody()), chunk("data", pcm)));
    const info = await readWavInfo(path);
    expect(info.dataOffset).toBe(12 + (8 + 6) + (8 + 16) + 8);
    expect(info.dataBytes).toBe(32000);
    expect(info.durationSec).toBe(1);
  });

  it("trusts the file size when the data length is the 0xFFFFFFFF streaming placeholder", async () => {
    const path = writeWav(riff(chunk("fmt ", fmtBody()), chunk("data", rampPcm(8000), 0xffffffff)));
    const info = await readWavInfo(path);
    expect(info.dataBytes).toBe(16000);
    expect(info.durationSec).toBe(0.5);
  });

  it("trusts the file size when a file is cut short of its declared data length", async () => {
    const full = wavFromPcm(rampPcm(16000));
    const path = writeWav(full.subarray(0, 44 + 1000));
    expect((await readWavInfo(path)).dataBytes).toBe(1000);
  });

  it("reads a data length of 0 as no audio, even with bytes after it", async () => {
    // The WAVs read here are written by ffmpeg to a seekable file, which
    // patches the length in; a stream it cannot seek gets 0xFFFFFFFF, which
    // is handled above. So a 0 is taken at its word rather than guessed at:
    // the bytes after it are not read as audio, and the take gets no segments.
    const path = writeWav(Buffer.concat([riff(chunk("fmt ", fmtBody()), chunk("data", Buffer.alloc(0))), rampPcm(100)]));
    const info = await readWavInfo(path);
    expect(info.dataBytes).toBe(0);
    expect(info.durationSec).toBe(0);
  });

  it("reads the format of a non-16 kHz file", async () => {
    const path = writeWav(wavFromPcm(rampPcm(8000), 8000));
    expect(await readWavInfo(path)).toMatchObject({ sampleRate: 8000, dataBytes: 16000, durationSec: 1 });
  });

  it("refuses a file that is not RIFF", async () => {
    const path = writeWav(Buffer.from("ID3\u0004 this is an mp3, not a wav file at all", "latin1"));
    await expect(readWavInfo(path)).rejects.toThrow(`${path} is not a WAV file`);
  });

  it("refuses a big-endian RIFX WAVE file", async () => {
    const rifx = wavFromPcm(rampPcm(10));
    rifx.write("RIFX", 0, "ascii");
    const path = writeWav(rifx);
    await expect(readWavInfo(path)).rejects.toThrow(`${path} is not a WAV file`);
  });

  it("refuses a RIFF file that is not WAVE", async () => {
    const avi = wavFromPcm(rampPcm(10));
    avi.write("AVI ", 8, "ascii");
    const path = writeWav(avi);
    await expect(readWavInfo(path)).rejects.toThrow(`${path} is not a WAV file`);
  });

  it("refuses a data chunk that comes before fmt", async () => {
    const path = writeWav(riff(chunk("data", rampPcm(100)), chunk("fmt ", fmtBody())));
    await expect(readWavInfo(path)).rejects.toThrow(`${path} has no PCM data chunk`);
  });

  it("refuses a file with no data chunk", async () => {
    const path = writeWav(riff(chunk("fmt ", fmtBody())));
    await expect(readWavInfo(path)).rejects.toThrow(`${path} has no PCM data chunk`);
  });
});

describe("readWavSlice", () => {
  const SECONDS = 2;
  const pcm = rampPcm(16000 * SECONDS);

  async function sliceOf(startSec: number, durSec: number): Promise<Buffer> {
    const path = writeWav(wavFromPcm(pcm));
    return readWavSlice(path, await readWavInfo(path), startSec, durSec);
  }

  it("cuts a slice as its own WAV", async () => {
    const wav = await sliceOf(0.5, 0.25);
    expect(wav.readUInt32LE(40)).toBe(8000);
    expect(pcmOf(wav)).toEqual(pcm.subarray(16000, 24000));
  });

  it("stops at the end of the audio when the slice runs past it", async () => {
    const wav = await sliceOf(1.5, 10);
    expect(pcmOf(wav)).toEqual(pcm.subarray(48000, 64000));
  });

  it("gives an empty WAV for a slice that starts past the end", async () => {
    const wav = await sliceOf(5, 1);
    expect(wav.length).toBe(44);
    expect(wav.readUInt32LE(40)).toBe(0);
  });

  it("starts at 0 when the slice starts before 0", async () => {
    const wav = await sliceOf(-1, 1.5);
    expect(pcmOf(wav)).toEqual(pcm.subarray(0, 16000));
  });

  it("gives an empty WAV for a slice that ends before 0", async () => {
    expect((await sliceOf(-3, 1)).length).toBe(44);
  });

  it("reads from the data offset when chunks come before the data", async () => {
    const path = writeWav(riff(chunk("LIST", Buffer.from("INFOx", "ascii")), chunk("fmt ", fmtBody()), chunk("data", pcm)));
    const wav = await readWavSlice(path, await readWavInfo(path), 1, 0.5);
    expect(pcmOf(wav)).toEqual(pcm.subarray(32000, 48000));
  });
});
