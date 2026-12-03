// Vercel build: copy site/ to dist/ and write config.js from the project's
// environment variables (SUPABASE_URL and SUPABASE_ANON_KEY, both public).
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const key = (process.env.SUPABASE_ANON_KEY || "").trim();
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_ANON_KEY in the Vercel project's environment variables.");
  process.exit(1);
}
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("site", "dist", { recursive: true });
writeFileSync("dist/config.js", `window.RIFTCLIP = ${JSON.stringify({ url, key })};\n`);
console.log("built dist/ for", url);
