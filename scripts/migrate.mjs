// Creates the database tables. Run once: DATABASE_URL=... npm run db:migrate
import { neon } from "@neondatabase/serverless";
import { readFileSync } from "node:fs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first (copy it from the Neon console).");
  process.exit(1);
}
const sql = neon(url);
const statements = readFileSync(new URL("./schema.sql", import.meta.url), "utf8")
  .split(";")
  .map((s) => s.trim())
  .filter(Boolean);
for (const s of statements) await sql.query(s);
console.log(`Applied ${statements.length} statements.`);
