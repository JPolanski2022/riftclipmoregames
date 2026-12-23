// Vercel build: copy site/ to dist/ and write config.js from the project's
// environment variables (SUPABASE_URL and SUPABASE_ANON_KEY, both public).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const key = (process.env.SUPABASE_ANON_KEY || "").trim();
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_ANON_KEY in the Vercel project's environment variables.");
  process.exit(1);
}
// The analytics and the champion cards are shared with the desktop app; take
// their current versions when the whole repository is here (site/ has copies).
for (const file of ["insights.js", "champion-cards.js", "champion-cards.css"]) {
  const shared = "../app/ui/" + file, copy = "site/" + file;
  if (existsSync(shared) && (!existsSync(copy) || readFileSync(shared, "utf8") !== readFileSync(copy, "utf8"))) {
    cpSync(shared, copy);
    console.log(`refreshed ${copy} from the app`);
  }
}
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("site", "dist", { recursive: true });
writeFileSync("dist/config.js", `window.RIFTCLIP = ${JSON.stringify({ url, key })};\n`);
console.log("built dist/ for", url);
