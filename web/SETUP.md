# Online match history: setup

Riftclip on your PC uploads a summary of each match to your own Supabase
project; a small website (hosted on Vercel) shows it on your phone or any
browser, with your PC off. No video is uploaded.

## 1. Supabase

1. Create a free project at https://supabase.com (any name and region close
   to you). Note the **Project URL** and the **anon public** key under
   Project Settings → API. Both are safe to put in the website; the database
   rules below keep your data private.
2. SQL Editor → New query → paste all of `web/supabase/schema.sql` → Run.
3. Authentication → Sign In / Providers → Email: keep it **on**; magic links
   are the default.
4. Authentication → Emails → **Magic Link** template: add a line with the
   one-time code, so the desktop app (which cannot open the link) can sign in
   with it. For example, below the link:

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

Coming with the website step.

## 3. Riftclip

Coming with the upload step: Settings → Online history → your email → code
from the email → first upload.
