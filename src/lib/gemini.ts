// Thin client for the Google AI Studio (Gemini) REST API.
// Free API keys: https://aistudio.google.com/apikey

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";

export class GeminiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

type Part = { text: string } | { inline_data: { mime_type: string; data: string } };

export async function generate(parts: Part[], opts: { temperature?: number } = {}) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new GeminiError("GEMINI_API_KEY is not set on the server", 500);

  const res = await fetch(`${BASE}/${MODEL}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { temperature: opts.temperature ?? 0.2 },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    let message = body.slice(0, 500);
    try {
      message = JSON.parse(body).error?.message ?? message;
    } catch {}
    // 429 = free-tier rate limit; the browser retries after a pause.
    throw new GeminiError(`Gemini ${res.status}: ${message}`, res.status === 429 ? 429 : 502);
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

export function transcriptionPrompt(previousTail: string) {
  return `You are transcribing one segment of an in-person staff meeting recorded in Ghana.
The speakers mostly use English, but may switch to Twi or other Ghanaian languages.

Rules:
- Transcribe everything said in this audio segment, in order. Do not summarise.
- Start a new line each time the speaker changes, formatted as "Speaker N: words".
  If a speaker states their name or is addressed by name, use the name instead.
- When someone speaks Twi or another local language, write what they said, then the English
  translation in square brackets, e.g. "Me pɛ sɛ ... [I want ...]". If you cannot tell the
  words, give only the English meaning in square brackets marked "(translated)".
- Mark inaudible parts as [inaudible]. Never invent words.
- If the segment has no speech, reply with exactly: [no speech]
- Output only the transcript, no headings or commentary.
${previousTail ? `\nFor continuity, the previous segment ended with:\n"""${previousTail}"""\nKeep the same speaker labels where you can.` : ""}`;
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
