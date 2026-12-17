// Thin client for the Google AI Studio (Gemini) REST API.
// Free API keys: https://aistudio.google.com/apikey

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";

export class GeminiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

type Part =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } }
  | { file_data: { mime_type: string; file_uri: string } };

function apiKey() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new GeminiError("GEMINI_API_KEY is not set on the server", 500);
  return key;
}

async function failure(res: Response, what: string): Promise<never> {
  const body = await res.text();
  let message = body.slice(0, 500);
  try {
    message = JSON.parse(body).error?.message ?? message;
  } catch {}
  throw new GeminiError(`${what} ${res.status}: ${message}`, res.status === 429 ? 429 : 502);
}

const ROOT = "https://generativelanguage.googleapis.com";

/**
 * Starts a resumable upload to the Gemini Files API and returns the one-time upload URL.
 * The browser then sends the file straight to Google, so large recordings never pass
 * through our server (which is limited to 4.5 MB per request on Vercel).
 */
export async function startUpload(opts: { size: number; mimeType: string; displayName: string; origin: string | null }) {
  const headers: Record<string, string> = {
    "x-goog-api-key": apiKey(),
    "content-type": "application/json",
    "x-goog-upload-protocol": "resumable",
    "x-goog-upload-command": "start",
    "x-goog-upload-header-content-length": String(opts.size),
    "x-goog-upload-header-content-type": opts.mimeType,
  };
  // The upload session only answers browser (CORS) requests from the origin that started it.
  if (opts.origin) headers.origin = opts.origin;
  const res = await fetch(`${ROOT}/upload/v1beta/files`, {
    method: "POST",
    headers,
    body: JSON.stringify({ file: { display_name: opts.displayName } }),
  });
  if (!res.ok) await failure(res, "Gemini upload");
  const url = res.headers.get("x-goog-upload-url");
  if (!url) throw new GeminiError("Gemini did not return an upload URL", 502);
  return url;
}

/** Waits until an uploaded file has been processed and can be used in a prompt. */
export async function waitForFile(name: string, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const res = await fetch(`${ROOT}/v1beta/${name}`, { headers: { "x-goog-api-key": apiKey() } });
    if (!res.ok) await failure(res, "Gemini file");
    const file = await res.json();
    if (file.state === "ACTIVE") return file as { name: string; uri: string; mimeType: string };
    if (file.state === "FAILED") throw new GeminiError("Gemini could not process this audio file", 502);
    if (Date.now() > deadline) throw new GeminiError("Gemini is still processing the file. Try again shortly.", 503);
    await new Promise((r) => setTimeout(r, 3000));
  }
}

export async function deleteFile(name: string) {
  await fetch(`${ROOT}/v1beta/${name}`, { method: "DELETE", headers: { "x-goog-api-key": apiKey() } }).catch(() => {});
}

// Used when the main model is overloaded (HTTP 503) or failing; Flash-Lite has more free capacity.
export const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-lite-latest";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function generateWith(model: string, parts: Part[], temperature: number) {
  const res = await fetch(`${BASE}/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey() },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { temperature },
    }),
  });
  if (!res.ok) {
    // Keep 503 ("high demand") distinguishable so we can retry or switch models.
    if (res.status === 503 || res.status === 500) {
      const err = await failure(res, "Gemini").catch((e: GeminiError) => e);
      throw Object.assign(err, { overloaded: true });
    }
    await failure(res, "Gemini"); // 429 = free-tier rate limit; the browser retries after a pause.
  }

  const data = await res.json();
  const candidate = data.candidates?.[0];
  const text: string =
    candidate?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
  if (!text && candidate?.finishReason && candidate.finishReason !== "STOP") {
    throw new GeminiError(`Gemini stopped early: ${candidate.finishReason}`, 502);
  }
  return text.trim();
}

/**
 * Calls the main model, retrying briefly when Google reports high demand (HTTP 503),
 * then falls back to the lighter model before giving up.
 */
export async function generate(parts: Part[], opts: { temperature?: number } = {}) {
  const temperature = opts.temperature ?? 0.2;
  const plan = [
    { model: MODEL, wait: 0 },
    { model: MODEL, wait: 4000 },
    { model: FALLBACK_MODEL, wait: 2000 },
    { model: FALLBACK_MODEL, wait: 8000 },
  ].filter((step, i, all) => i < 2 || step.model !== all[0].model);
  let lastError: unknown;
  for (const step of plan) {
    if (step.wait) await sleep(step.wait);
    try {
      return await generateWith(step.model, parts, temperature);
    } catch (err) {
      lastError = err;
      if (!(err as { overloaded?: boolean }).overloaded) throw err;
      console.warn(`Gemini ${step.model} overloaded, trying next option`);
    }
  }
  const err = lastError as GeminiError;
  throw new GeminiError(
    "Google's AI service is overloaded right now. Wait a few minutes and try again.",
    err?.status === 429 ? 429 : 503,
  );
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function transcriptionPrompt(previousTail: string, range?: { start: number; end: number }) {
  return `You are transcribing ${range ? `the part of this recording from ${clock(range.start)} to ${clock(range.end)}` : "a recording"} of an in-person staff meeting in Ghana.
The speakers mostly use English, but may switch to Twi or other Ghanaian languages.

Rules:
- Transcribe everything said${range ? ` between ${clock(range.start)} and ${clock(range.end)} only` : ""}, in order. Do not summarise.
- Start a new line each time the speaker changes, formatted as "Speaker N: words".
  If a speaker states their name or is addressed by name, use the name instead.
- When someone speaks Twi or another local language, write what they said, then the English
  translation in square brackets, e.g. "Me pɛ sɛ ... [I want ...]". If you cannot tell the
  words, give only the English meaning in square brackets marked "(translated)".
- Mark inaudible parts as [inaudible]. Never invent words.
- If there is no speech, reply with exactly: [no speech]
- Output only the transcript, no headings or commentary.
${previousTail ? `\nFor continuity, the previous part of the transcript ended with:\n"""${previousTail}"""\nKeep the same speaker labels where you can.` : ""}`;
}

export function minutesPrompt(input: {
  title: string;
  date: string | null;
  location: string | null;
  attendees: string | null;
  notes: string | null;
  template: string | null;
  transcript: string;
}) {
  return `Write formal minutes for the meeting below, based only on the transcript.

Meeting: ${input.title}
Date: ${input.date ?? "not given"}
Venue: ${input.location ?? "not given"}
Attendees listed by the organiser: ${input.attendees || "not given"}
Organiser's notes: ${input.notes || "none"}

Write in clear, professional English. Translate anything said in Twi or other languages.
Use only facts from the transcript; never invent names, figures or decisions.
Where something is unclear, write "[unclear]" rather than guessing.

Use Markdown with this structure (omit a section only if nothing in the transcript fits it):

# Minutes of ${input.title}
**Date:** ... | **Venue:** ... | **Time started/ended:** (if mentioned)

## Attendance
- Present: ...
- Absent / apologies: ... (if mentioned)

## Summary
Three to five sentences on what the meeting was about and its main outcomes.

## Agenda and Discussion
### 1. <topic>
Short paragraphs on what was discussed.
**Decision:** ... (when one was made)

## Action Items
| # | Action | Responsible | Due |
|---|--------|-------------|-----|
| 1 | ... | ... | ... |

## Any Other Business

## Next Meeting
Date and topics, if mentioned.

## Closing
Who closed the meeting and when, if mentioned.
${input.template ? `\nThe organisation's own minutes template or house style follows. Follow it where it differs from the structure above:\n"""${input.template}"""\n` : ""}
Transcript:
"""
${input.transcript}
"""`;
}
