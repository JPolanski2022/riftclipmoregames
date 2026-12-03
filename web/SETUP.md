# Online match history: setup

Riftclip on your PC uploads a summary of each match to your own Supabase
project; a small website (hosted on Vercel) shows it on your phone or any
browser, with your PC off. No video is uploaded.

## 1. Supabase

1. Create a free project at https://supabase.com (any name and region close
   to you). Note the **Project URL** and the public key: the **anon** key, or
   on newer projects the **publishable** key (`sb_publishable_…`), under
   Project Settings → API Keys / Data API. Both are safe to put in the
   website; the database rules below keep your data private. Never use the
   service role or secret key.
2. SQL Editor → New query → paste all of `web/supabase/schema.sql` → Run.
3. Authentication → Sign In / Providers → Email: keep it **on**; magic links
   are the default.
4. Authentication → Emails: in both the **Magic Link** and the **Confirm
   signup** templates (the very first sign-in uses the second), add a line
   with the one-time code, so the desktop app (which cannot open the link)
   can sign in with it. For example, below the link:

   ```
   <p>Or enter this code in Riftclip: <strong>{{ .Token }}</strong></p>
   ```

5. Sign in once (from the website or Riftclip) so your account exists, then
   Authentication → Sign In / Providers → turn **off** "Allow new users to
   sign up", so nobody else can make an account.
6. Authentication → URL Configuration: set **Site URL** to your Vercel
   address (step 2), and add it under Redirect URLs too.

Free projects pause after about a week with no activity. Playing games
(uploads) or opening the site keeps it awake; a paused project is restored
from the Supabase dashboard.

## 2. Vercel

1. Sign in at https://vercel.com with GitHub → **Add New → Project** →
   import the `riftclip` repository.
2. **Root Directory**: `web`. Framework preset: **Other** (the build command
   and output folder come from `web/vercel.json`).
3. **Environment Variables**: `SUPABASE_URL` = the Project URL, and
   `SUPABASE_ANON_KEY` = the anon / publishable key. → **Deploy**.
4. Copy the address it gives you (e.g. `https://riftclip-xyz.vercel.app`) into
   Supabase step 6 (Site URL and Redirect URLs).
5. On your phone: open the address, sign in with the emailed link (or type the
   code), then Share → **Add to Home Screen** for an app-like icon.

Every push to `main` redeploys the site by itself. The site only reads; it
never changes your matches.

## 3. Riftclip

1. Settings → **Online history**: paste the Project URL and the key.
2. Enter your email → **Email me a code** → type the code from the email →
   **Sign in**. The URL and key are saved with it.
3. The first upload starts by itself and sends your whole library in batches
   of 50 (a few minutes for a few thousand matches); the card shows how far
   it is. Afterwards Riftclip uploads by itself after each match, after
   deleting matches, imports and champion fills, and every 15 minutes if
   anything changed. Never during a game.

What is uploaded per match: champion, queue, result, date, length, K/D/A,
all ten players (Riot IDs, champions, ranks, scores), the timeline of kills
and objectives, the gold lead (one point per 15 s) and op.gg links. Not
uploaded: videos, clips, thumbnails, file paths.

Deleting a match in Riftclip deletes it online too. **Sign out** stops
uploads; what is online stays (delete it in the Supabase Table Editor if
wanted). Problems are written to `riftclip.log` as `online history: …`.
