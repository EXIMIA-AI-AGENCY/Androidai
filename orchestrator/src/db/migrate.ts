import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import "dotenv/config";
import { neon } from "@neondatabase/serverless";

/** Aplica schema.sql en la base de DATABASE_URL. Uso: npm run db:migrate */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Falta DATABASE_URL");
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(path.join(here, "schema.sql"), "utf8");
const statements = schema
  .split(/;\s*$/m)
  .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);

const sql = neon(url);
for (const stmt of statements) {
  await sql.query(stmt);
}
console.log(`Esquema aplicado (${statements.length} sentencias).`);
