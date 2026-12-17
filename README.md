# Kasa: meetings to minutes

Record an in-person meeting in the browser (or upload a recording) and get a transcript plus
formal minutes you can edit, export to Word/PDF and share. It handles English mixed with Twi and
other Ghanaian languages, translating local-language speech into English.

## How it works

- Audio is captured or decoded **in the browser** and cut into 2-minute, 16 kHz mono WAV parts
  (~3.8 MB each). Long meetings never hit upload limits, and parts are transcribed *while you record*.
- Each part goes to `/api/meetings/:id/chunks`, which sends it to the **Gemini API** and stores the
  text in **Neon Postgres**. Audio is never stored on the server; the organiser can download a
  compressed copy (~10 MB/hour) after recording.
- "Generate minutes" sends the full transcript (plus optional house template) to Gemini.
- Minutes are Markdown, editable in the app, exported to `.docx` in the browser or printed to PDF.
- Access is protected by a shared passcode (`APP_PASSCODE`).

## Setup

1. Get a free Gemini key at https://aistudio.google.com/apikey
2. Create a Neon project and copy the **pooled** connection string.
3. `cp .env.example .env.local` and fill it in.
4. `npm install && npm run db:migrate && npm run dev`

## Deploy to Vercel

1. Push this folder to a GitHub repository and import it at https://vercel.com/new
2. Add the environment variables from `.env.example` in the project settings.
3. Deploy. Open the site on a laptop or phone, sign in with the passcode, and start a meeting.

## Before real (non-demo) use

- **Privacy:** Gemini's free tier may use submitted data to improve Google's products. For meetings
  that could mention patients or staff matters, switch to a paid Gemini tier (or another provider
  with no-training terms) before going live, or agree that such details are not discussed on record.
- **Vercel Hobby** is for non-commercial use; an organisation's production use needs Vercel Pro.
- Free-tier rate limits: parts are sent one at a time and retried automatically on HTTP 429.
- Browser decoding of uploaded files needs ~250 MB RAM per hour of audio; use a laptop for long files.

## Roadmap ideas

Per-organisation accounts, email/WhatsApp sharing, action-item tracking across meetings,
speaker names, calendar integration, custom templates stored per organisation.
