import { describe, expect, it } from "vitest";
import { joinUrl, ProviderError } from "../src/providers/http.js";

describe("ProviderError", () => {
  it.each([
    [401, "deepgram transcription failed (HTTP 401): check the API key"],
    [403, "deepgram transcription failed (HTTP 403): check the API key"],
    [413, "deepgram transcription failed (HTTP 413): the audio is too large for this provider"],
    [429, "deepgram transcription failed (HTTP 429): rate limited, try again later"],
  ])("explains HTTP %i in a fixed message", (status, message) => {
    const err = new ProviderError("deepgram", status);
    expect(err.message).toBe(message);
    expect(err.status).toBe(status);
  });

  it("adds the detail to any other status", () => {
    expect(new ProviderError("gemini", 500, "unexpected answer shape").message).toBe(
      "gemini transcription failed (HTTP 500): unexpected answer shape",
    );
  });

  it("gives just the status when another status has no detail", () => {
    expect(new ProviderError("gemini", 502).message).toBe("gemini transcription failed (HTTP 502)");
  });

  it("gives the detail alone when there is no status", () => {
    const err = new ProviderError("assemblyai", undefined, "timed out waiting for the transcript");
    expect(err.message).toBe("assemblyai transcription failed: timed out waiting for the transcript");
    expect(err.status).toBeUndefined();
  });

  it("says the provider could not be reached when there is neither status nor detail", () => {
    expect(new ProviderError("elevenlabs").message).toBe("elevenlabs transcription failed: the provider could not be reached");
  });

  it.each([401, 403, 413, 429])("never puts a detail passed with HTTP %i in the message", (status) => {
    const detail = "Invalid key sk-live-SECRET-123 for this account";
    const err = new ProviderError("openai-compatible", status, detail);
    expect(err.message).not.toContain("sk-live-SECRET-123");
    expect(err.message).not.toContain(detail);
  });

  it("is an Error named ProviderError that names its provider", () => {
    const err = new ProviderError("assemblyai", 401);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ProviderError");
    expect(err.provider).toBe("assemblyai");
  });
});

describe("joinUrl", () => {
  it.each([
    ["https://api.example.com/v1", "audio/transcriptions"],
    ["https://api.example.com/v1/", "audio/transcriptions"],
    ["https://api.example.com/v1", "/audio/transcriptions"],
    ["https://api.example.com/v1/", "/audio/transcriptions"],
    ["https://api.example.com/v1///", "///audio/transcriptions"],
  ])("joins %j and %j with one slash", (base, path) => {
    expect(joinUrl(base, path)).toBe("https://api.example.com/v1/audio/transcriptions");
  });

  it("keeps slashes inside the base and the path", () => {
    expect(joinUrl("https://api.example.com/openai/v1/", "/models/m:generateContent")).toBe(
      "https://api.example.com/openai/v1/models/m:generateContent",
    );
  });
});
