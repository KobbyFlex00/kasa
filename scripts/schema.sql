CREATE TABLE IF NOT EXISTS meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  meeting_date date,
  location text,
  attendees text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS transcript_chunks (
  meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 0),
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, seq)
);

CREATE TABLE IF NOT EXISTS minutes (
  meeting_id uuid PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
  markdown text NOT NULL,
  model text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meetings_created_at_idx ON meetings (created_at DESC);

ALTER TABLE transcript_chunks ADD COLUMN IF NOT EXISTS source text;
