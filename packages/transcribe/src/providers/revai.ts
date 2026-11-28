/**
 * Rev.ai asynchronous speech-to-text: upload the audio as a job, poll until
 * it is transcribed, read the JSON transcript, then delete the job so Rev.ai
 * keeps neither the audio nor the transcript. A failed job is deleted too. A
 * job still in progress cannot be deleted (Rev.ai answers 409), so one left
 * by a cancel, the time limit or a polling error stays under Rev.ai's own
 * retention.
 *
 * No language is sent. Rev.ai's async jobs have no automatic language
 * detection, so a job uses Rev.ai's own default language. A spoken-language
 * setting (M11) would pass it as the `language` option.
 */
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { joinUrl, ProviderError, request, requestJson, sleep } from "./http.js";
import { groupWordsIntoSegments, toTimeline, type TimedWord } from "../chunking.js";
import type { AudioInput, EngineOutput } from "./common.js";

export const REVAI_BASE_URL = "https://api.rev.ai/speechtotext/v1";

const TRANSCRIPT_ACCEPT = "application/vnd.rev.transcript.v1.0+json";

/** Rev.ai's documented failure codes. Only these are ever put in an error; `failure_detail` never is. */
const FAILURE_CODES = new Set([
  "internal_processing",
  "download_failure",
  "duration_exceeded",
  "duration_too_short",
  "invalid_media",
  "empty_media",
  "transcription",
  "insufficient_balance",
  "invoicing_limit_exceeded",
  "custom_vocabulary",
]);

const Job = z
  .object({
    id: z.string().min(1),
    status: z.string(),
    failure: z.string().nullish(),
  })
  .passthrough();

const Element = z
  .object({ type: z.string(), value: z.string(), ts: z.number().nullish(), end_ts: z.number().nullish() })
  .passthrough();
const Transcript = z
  .object({ monologues: z.array(z.object({ elements: z.array(Element) }).passthrough()) })
  .passthrough();

export interface RevAILimits {
  pollIntervalMs?: number;
  /** Give up after this long; long recordings take a while to process. */
  timeoutMs?: number;
}

/** A job deletion must not hold up a finished transcript for long. */
const DELETE_TIMING = { idleMs: 30_000, answerWaitMs: 30_000 };

/**
 * The only `transcriber` this accepts. Rev.ai's other one, "human", is paid
 * human transcription that takes hours: it would outlast the time limit, and
 * a job still in progress cannot be deleted, so it would be billed and left
 * behind.
 */
const MACHINE_TRANSCRIBER = "machine";

export async function transcribeRevAI(
  input: AudioInput,
  config: { apiKey: string; model?: string; baseUrl?: string },
  limits: RevAILimits = {},
): Promise<EngineOutput> {
  const provider = "revai";
  const base = config.baseUrl || REVAI_BASE_URL;
  const auth = { Authorization: `Bearer ${config.apiKey}` };
  const pollMs = limits.pollIntervalMs ?? 3000;
  const timeoutMs = limits.timeoutMs ?? 60 * 60 * 1000;
  const jobUrl = (id: string, path = "") => joinUrl(base, `jobs/${encodeURIComponent(id)}${path}`);
  const readJob = (raw: unknown) => {
    const parsed = Job.safeParse(raw);
    if (!parsed.success) throw new ProviderError(provider, 200, "unexpected answer shape");
    return parsed.data;
  };
  // Best effort, and not tied to the caller's cancel signal: a cancel that
  // arrives while the transcript is read must still clear the job.
  const deleteJob = (id: string) =>
    request(provider, jobUrl(id), { method: "DELETE", headers: auth }, undefined, DELETE_TIMING).then(
      () => undefined,
      () => undefined,
    );

  if (config.model && config.model !== MACHINE_TRANSCRIBER) {
    throw new ProviderError(provider, undefined, `the model must be "${MACHINE_TRANSCRIBER}", not "${config.model}"`);
  }
  // Diarization is skipped: the transcript has no speakers, and it is faster without.
  const options: Record<string, unknown> = { skip_diarization: true };
  if (config.model) options.transcriber = config.model;
  const audio = await readFile(input.wavPath);
  const form = new FormData();
  form.append("media", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "audio.wav");
  form.append("options", JSON.stringify(options));
  let job = readJob(await requestJson(provider, joinUrl(base, "jobs"), { method: "POST", headers: auth, body: form }, input.signal));
  input.onProgress?.(0.2);

  const started = Date.now();
  while (job.status !== "transcribed") {
    if (job.status === "failed") {
      await deleteJob(job.id);
      const code = job.failure && FAILURE_CODES.has(job.failure) ? ` (${job.failure})` : "";
      throw new ProviderError(provider, undefined, `the provider could not transcribe this audio${code}`);
    }
    if (Date.now() - started > timeoutMs) throw new ProviderError(provider, undefined, "timed out waiting for the transcript");
    await sleep(pollMs, input.signal);
    job = readJob(await requestJson(provider, jobUrl(job.id), { headers: auth }, input.signal));
    input.onProgress?.(Math.min(0.95, 0.2 + (Date.now() - started) / Math.max(60_000, input.info.durationSec * 300)));
  }

  const id = job.id;
  let raw: unknown;
  try {
    raw = await requestJson(provider, jobUrl(id, "/transcript"), { headers: { ...auth, Accept: TRANSCRIPT_ACCEPT } }, input.signal);
  } finally {
    // Whether or not the read worked, the job is finished and can go.
    await deleteJob(id);
  }
  const parsed = Transcript.safeParse(raw);
  if (!parsed.success) throw new ProviderError(provider, 200, "unexpected answer shape");

  input.onProgress?.(1);
  // No language is reported: Rev.ai's `language` is the one the job was run
  // in (its default here), not one it detected.
  return {
    segments: toTimeline(groupWordsIntoSegments(wordsOf(parsed.data))),
    engine: `revai${config.model ? `:${config.model}` : ""}`,
    gaps: [],
  };
}

/** Punctuation that belongs to the word after it. */
const OPENING_PUNCT = /^[¿¡(\[{«“‘]+$/;

/**
 * Timed words, times in seconds, in time order. Punctuation comes as
 * separate untimed elements: closing marks are joined onto the word before
 * them, so sentence ends still split segments, and opening marks (or any mark
 * before a monologue's first word) onto the word after. Spaces and unknown
 * elements (`<inaudible>`) are dropped.
 */
function wordsOf(transcript: z.infer<typeof Transcript>): TimedWord[] {
  const words: TimedWord[] = [];
  for (const monologue of transcript.monologues) {
    let previous: TimedWord | null = null;
    let pending = "";
    for (const el of monologue.elements) {
      const value = el.value.trim();
      if (el.type === "text" && typeof el.ts === "number" && typeof el.end_ts === "number") {
        previous = { start: el.ts, end: el.end_ts, text: pending + el.value };
        pending = "";
        words.push(previous);
      } else if (el.type === "punct" && value) {
        if (previous && !OPENING_PUNCT.test(value)) previous.text += value;
        else pending += value;
      }
    }
  }
  return words.sort((a, b) => a.start - b.start);
}
