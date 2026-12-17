# Kasa: meetings to minutes

Record an in-person meeting in the browser (or upload a recording) and get a transcript plus
formal minutes you can edit, export to Word/PDF and share. It handles English mixed with Twi and
other Ghanaian languages, translating local-language speech into English.

## How it works

- Recordings are uploaded **straight from the browser to the Gemini Files API** (our server only
  hands out a one-time upload URL), so file size is not limited by Vercel. Several files can be
  picked at once; they are processed in name order.
- Audio-only files (MP3, M4A/MP4, WAV, AAC, OGG, FLAC, WebM) are uploaded as they are. Files with
  a video track, or formats Gemini can't read, are converted to 16 kHz mono WAV in the browser first.
- Live recordings are captured in the browser and sent in 30-minute WAV blocks.
- `/api/meetings/:id/transcribe` transcribes each file in windows of up to 30 minutes (one Gemini
  request each, keeping within free-tier daily limits), stores the text in **Neon Postgres**, then
  deletes the audio from Gemini. Audio is never stored on our server.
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
- Free-tier rate limits: one request per 30 minutes of audio, sent one at a time and retried on HTTP 429.
  Check your project's daily limits at https://aistudio.google.com/rate-limit
- Converting a video file in the browser needs ~250 MB RAM per hour of audio; use a laptop for long videos.

## Roadmap ideas

Per-organisation accounts, email/WhatsApp sharing, action-item tracking across meetings,
speaker names, calendar integration, custom templates stored per organisation.
