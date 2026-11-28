// validateDisplaySize is pure: these tests start no Xvfb and run on every OS.
import { describe, expect, it } from "vitest";
import { validateDisplaySize } from "../src/virtualDisplay.js";

const RANGE = "virtual display size must be between 320x240 and 7680x4320";

describe("validateDisplaySize", () => {
  it("accepts the smallest size, 320x240", () => {
    expect(validateDisplaySize(320, 240)).toEqual({ width: 320, height: 240 });
  });

  it("accepts the largest size, 7680x4320", () => {
    expect(validateDisplaySize(7680, 4320)).toEqual({ width: 7680, height: 4320 });
  });

  it("keeps an even size in between as it is", () => {
    expect(validateDisplaySize(1280, 720)).toEqual({ width: 1280, height: 720 });
  });

  it("rounds odd sizes down to even, as video encoders need", () => {
    expect(validateDisplaySize(1001, 601)).toEqual({ width: 1000, height: 600 });
  });

  it("rounds a fractional size down to even", () => {
    expect(validateDisplaySize(1279.9, 721.5)).toEqual({ width: 1278, height: 720 });
  });

  it.each([
    [319, 240],
    [320, 239],
    [7681, 4320],
    [7680, 4321],
    [0, 0],
    [-1280, 720],
  ])("rejects %ix%i with the allowed range and the size it got", (width, height) => {
    expect(() => validateDisplaySize(width, height)).toThrow(`${RANGE} (got ${width}x${height})`);
  });

  it.each([
    [Number.NaN, 720, "NaNx720"],
    [1280, Number.NaN, "1280xNaN"],
    [Number.POSITIVE_INFINITY, 720, "Infinityx720"],
    [1280, Number.POSITIVE_INFINITY, "1280xInfinity"],
    [Number.NEGATIVE_INFINITY, 720, "-Infinityx720"],
    [1280, Number.NEGATIVE_INFINITY, "1280x-Infinity"],
  ])("rejects a size that is not a finite number (%s, %s)", (width, height, got) => {
    expect(() => validateDisplaySize(width, height)).toThrow(`${RANGE} (got ${got})`);
  });
});
