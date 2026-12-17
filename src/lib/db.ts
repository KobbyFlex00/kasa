import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

let client: NeonQueryFunction<false, false> | null = null;

export function sql() {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    client = neon<false, false>(url);
  }
  return client;
}

export type Meeting = {
  id: string;
  title: string;
  meeting_date: string | null;
  location: string | null;
  attendees: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type Chunk = { seq: number; text: string; source: string | null; created_at: string };
export type Minutes = { markdown: string; model: string | null; updated_at: string };
