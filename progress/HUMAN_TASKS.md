# HUMAN TASKS — things only the developers can do

Claude keeps this list current. It is reviewed and updated at every sub-phase and phase close, at every `/handoff`, and whenever a new dependency appears. Claude does everything it can itself first (CLI tools, generated configs, scripts); only what truly needs a human is listed here, with exact steps.

**Priority legend**
- 🔴 **Blocking now**: work is waiting on it; Claude has moved on to other tasks meanwhile
- 🟠 **Needed soon**: needed within the current or next phase
- 🟢 **Later**: needed before launch or a later phase; do it whenever convenient

**Secrets rule (SECURITY, plan v5).** Laptops hold **dev-only** keys (`.env.local`, shared through the password-manager note). **Staging and production secrets go only into GitHub secrets (you run `gh secret set NAME` and paste the value into your own terminal) and the password manager.** Never paste a staging or production secret into chat, and never give one to Claude — Claude never needs to see it.


**Order now (no deadlines, CLAUDE.md "Pace"):** H-45 first (quick, staging is live); H-12 early (Google verification takes days), then the rest as each "Needed by" comes up. Finished tasks live in **`progress/HUMAN_TASKS_DONE.md`** (index + full log + the steps as followed).

## Open

_Cross-checked by Claude on 23 Nov 2026 (Mac): staging health answers without a password, the Mac's `gh` scopes, the remote branch list and Renovate activity were checked directly; tasks only the human can see (Sentry, UptimeRobot, Play Console, the Windows laptop) are marked "ask"._

| ID | Priority | Task | Needed by | Why | Est. time |
|---|---|---|---|---|---|
| H-58 | 🟠 | **Night mode setup: Mac done 3 Dec (folder trusted, checked in `~/.claude.json`); WSL laptop open** (`docs/plans/night-mode.md` §8). **WSL laptop, once:** in a WSL terminal `cd` into the repo, run `claude` (or the CLI bundled with the VS Code server extension), log in if asked, accept the "trust this folder" dialog, `/exit` (KI-139); Windows power plan "never sleep when plugged in". **Each night (either laptop):** charger in, lid open, Docker running, `git switch main && git pull`, `pnpm night` in a terminal; don't use Claude on this repo while it runs. | First night run on the WSL laptop | Unattended night work | 2 min |
| H-57 | 🟢 | **Confirm the shop plan prices with the client** (P2-08): `/join` shows Monthly **£19 / month** and Lifetime **£299 one-time**, taken from the desktop design mock-up (the mobile mock-up says £29 / £499). Ask the client which prices to show (and whether they include VAT); tell Claude the answer and Claude changes `PLANS` in `src/lib/registration-fields.ts`. Display only: the admin records what was actually paid (P2-09). **Ask:** confirmed prices? | Before the public launch of `/join` (P5) | The page states a price to every applicant | 5 min |
| H-45 | 🟠 | **UptimeRobot staging monitors: mostly done (Syed, 26 Nov).** Done in account "Mozrewardss" (H-27 login): HTTP(s) `https://staging.mozrewards.com/api/health/ready` and `…/api/health/worker`, Keyword `…/api/health/live` for `"status":"ok"` (case-insensitive, incident when it does NOT exist; first saved inverted, one false incident, fixed), all 5 min, tag `staging`, all Up; email alerts to the account's own address; Syed signed in to the phone app. **Left:** (a) done 1 Dec (Syed): Push ticked and saved on all 4 monitors (a 4th, HTTP `https://staging.mozrewards.com`, exists too); the push itself is proven in (c); (b) add Talha's email + the app on Talha's phone as alert contacts (RUNBOOK §3: both developers); (c) tell Claude, who stops the staging web container briefly for the phone-alert test on both phones. | P1-18 (C-48; was "P0-15 E", carried when P0 closed 17 Nov) | Outside uptime alerts are a P0-15 acceptance criterion, carried to P1-18 | 5 min + alert test with Claude |
| H-56 | 🟢 | **WSL laptop `.env.local`: add the private bucket** (KI-98): open `.env.local` in the repo and add the line `S3_PRIVATE_BUCKET=moz-rewards-private` (or tell Claude "you may add it"); then tell Claude "H-56 done". Also run `wsl --shutdown` in Windows PowerShell once and reopen (KI-97, host Chromium draws no frames) | Next local `gate:task` without the shell export | `.env.local` predates P1-12; Claude doesn't open `.env.local` without your OK | 2 min |
| H-12 | 🟠 | Google Play Console — **organisation** developer account (avoids the 14-day closed test for new personal accounts); verification takes days | **Start now**; verified before P5-04 (verification takes days) | Android app; launch date | 20 min + Google verification |
| H-23 | 🟠 | Solicitor: review compliance drafts (ROPA, DPIA, processor register, retention schedule) after P0-21 | Before any real customer data (launch); DPIA well before launch | UK GDPR / PECR / DUAA obligations | Client side |
| H-37 | 🟠 | Listen and feel check of the four sounds and three haptic patterns on desktop Chrome, an **iPhone (Safari)** and an Android phone (Chrome) | Before P1-15 builds the points-credited moment (it is the first sound not started by a tap; P1-06 was the pure engine, no sound) | Claude can prove what is synthesised and when, not how it sounds; tuning "warm, short, never gamey" needs ears (DESIGN §9) | 10 min |
| H-31b | 🟢 | **Renovate isn't running.** Installed 13 Nov (H-31), but Claude found no Renovate PR and no "Dependency Dashboard" issue on 23 Nov, although `renovate.json` (`config:recommended`) schedules it every Monday before 7am London (16 Nov passed with nothing). Check the installation; steps below | Before P1 closes | Dependency and security updates (ENGINEERING §14) | 5 min |
| H-29 | 🟢 | Phase-end backup check: run `pnpm backup:verify` on your laptop (needs the backup private key from the password manager) | Next: the P1 phase close (covers P0 and P1, C-49) | Proves the encrypted backups can really be restored (the server never holds the private key) | 10 min / phase |
| H-13 | 🟢 | Test each demo on a real Android phone and a real iPhone. **PD-B (23 Nov):** on `/dev/molten`, the member card's tilt and idle sway (iOS + Android), its 3D flip in Safari, and the slider's touch drag. PD-C adds the floating dock (PD-07). **P2-02 (29 Nov):** on an iPhone in Safari, staff `/dashboard/scan`: allow the camera, scan a customer's member QR from a second phone and see the award panel open (the jsQR path; its WebKit E2E is quarantined, C-114) | Every phase end; PD items by the PD phase close | Real-device check | 15 min / phase |
| H-14 | 🟢 | Send the client the demo notes and collect feedback | Every phase end | Client sign-off | — |
| H-30 | 🟢 | **Mac** `gh` billing scope: `gh auth refresh -h github.com -s user` (browser sign-in). Claude checked 23 Nov: the Mac token still has only `gist, read:org, repo, workflow` (Windows done 21 Nov) | Next time on the Mac | `pnpm ci:usage` then reads the exact Actions minutes instead of an estimate | 2 min |
| H-38 | 🟢 | **Delete merged remote branches** (Claude's branch deletion is refused by the permission settings). List re-checked 23 Nov: the first group was squash-merged and verified on main (14 Nov audit, P1 branches 17–19 Nov); the second group is fully contained in main (`git merge-base --is-ancestor`, 23 Nov). One command: `git push origin --delete wip/P0-08 wip/P0-09 wip/P0-10 wip/P0-12 wip/P0-12-b wip/P0-13 wip/P0-18 wip/P0-C-close wip/h40-check wip/P1-02 wip/P1-03 wip/P1-04 wip/P1-07 wip/P1-09 wip/P1-A-close wip/e2e-timing wip/PD-01 wip/P0-15 wip/PD-03 wip/PD-04 wip/PD-05 wip/PD-06 wip/p0-17-test-infra wip/process-gate` (`wip/P0-15` was kept earlier while unmerged; it is now in main). Then tell Claude, who prunes and re-lists **Added 23 Nov evening (all merged into main or superseded):** remote `wip/PD-07`, `wip/PD-07-b`, `wip/PD-07-bisect-css`, `wip/PD-07-bisect-code`, `wip/PD-08`, `wip/PD-08-b`, `wip/process-fixes` (e.g. `git push origin --delete wip/PD-07 wip/PD-07-b wip/PD-07-bisect-css wip/PD-07-bisect-code wip/PD-08 wip/PD-08-b wip/process-fixes`), or tell Claude to and approve the prompt. **Added 24 Nov:** `wip/PD-09` (in main, `git merge-base --is-ancestor` checked). **Added 26 Nov (P1-C close, all in main or scratch):** `wip/P1-10`, `wip/P1-11`, `wip/P1-12`, `wip/P1-13`, `wip/P1-19`, `wip/dbg-P1-12-f`, `wip/P1-C-close`, `wip/dbg-P1-C-c93`, `wip/dbg-P1-C-mcard`. **Added 27 Nov (P1-D close, all in main or scratch):** `wip/P1-14`, `wip/P1-15`, `wip/P1-16`, `wip/P1-17`, `wip/P1-D-close`, `wip/dbg-J1`, `wip/dbg-P1-16`. **Added 28 Nov:** `wip/wallet-quarantine` (in main), `wip/dbg-wallet-enter` (scratch), `wip/apt-refresh` (in main). **Added 28 Nov:** `wip/apt-refresh` (in main), `wip/dbg-wallet-enter` (scratch, C-113). **Added 2 Dec (P2-A close):** `wip/P2-A-close-2` (in main), `wip/dbg-celebration-longtask` and `wip/dbg-settings-rsc` (scratch). **Added 2 Dec evening:** `wip/ci-deploy-status` (in main). | Any time | Tidy branch list; nobody switches to a stale branch | 2 min |
| H-26b | 🟢 | **Delete the backup private key from the Windows laptop's GnuPG keyring.** The password-manager copy is proven (both staging `backup:verify` runs passed from it, 16 Nov), so the keyring copy is no longer needed; steps below | Any time (H-26 leftover) | The private key should live only in the password manager (H-26) | 2 min |
| H-51 | 🟢 | **Windows laptop in WSL2: leftovers** (your steps 1–4 done 22 Nov; Claude did the rest: `gh` installed and signed in, node 24 + pnpm, repo in `~/moz-reward`, `.wslconfig` 11 GB / 8 CPUs, Docker integration on, Ubuntu the default distro, Playwright browsers, `setup:env`, services, migrations; DECISIONS 22 Nov; (a) VPS from WSL done 22 Nov). Left, your part only: (b) **optional dev keys**: if the Windows `D:\moz-reward-git\moz-reward\.env.local` holds dev-only provider keys beyond what `pnpm setup:env` generates, copy those lines into `~/moz-reward/.env.local` (Claude never reads env files); (c) **optional tidy (H-34 leftover)**: delete the dead `.env.sentry-build-plugin` and the local branch `local/sentry-wizard` in the old Windows checkout. From now on open this laptop's work in the VS Code **WSL** window. **Ask:** (b) done? | Before the next VPS step (deploys go through CI, so not urgent) | Same results as the Mac and CI | 5 min |
| H-46 | 🟢 | **Cloudflare rate-limit backstop on `/s/*`** (free plan, one rule; our own 60/min/IP limit is the real control) | Before launch (P5-12); any time | Stops floods of shop-code lookups before they reach the VPS (C-15, SECURITY §6) | 3 min (steps below) |
| H-08b | 🟠 | **Storage buckets on R2 (or B2 like the backups; decide then)** (1 Dec: also an `incoming/` expiry lifecycle rule on the private bucket, C-127; Claude prepares the rule file in `infra/storage/` and says what to paste), two kinds per environment: (1) **private** `moz-rewards-private-staging` / `moz-rewards-private` for receipt PDFs (P1-12): **never** connect a custom domain or public access to these; (2) uploads `moz-rewards-staging` / `moz-rewards` for P2 (its `public/` files are served by `cdn.`). One bucket-scoped read/write key per bucket; store each in the password manager. Claude's part: set them as GitHub secrets from a local file (never shown), add them to the deploy env (P2-05: web.env gets only the private bucket's key, worker.env both; the web refuses to boot with the uploads key), apply `infra/storage/private-bucket-cors.json` to the private bucket and the `infra/cdn/headers.json` headers as a Cloudflare rule on `cdn.`, and smoke-test a receipt download and `curl -I` a `cdn.` image on staging. **Ask:** buckets made? | P1-C close (receipt download on staging); uploads before P2 | Receipt PDFs need private storage (DECISIONS 26 Nov "receipt PDFs"): until then staging receipts answer "still being prepared" | 15 min **2 Dec (P2-A close review): when Claude writes `S3_PRIVATE_BUCKET` into the staging/production env, `S3_PUBLIC_BASE_URL` (the `cdn.` origin, https) goes into web.env and worker.env in the same change, or both refuse to boot (env.ts, C-128/M2).** |
| H-53 | 🟢 | **Rotate the staging site password** (T-11): it was shared in chat on 26 Nov. Make a new strong one in the password manager, then tell Claude; Claude sets `BASIC_AUTH_PASSWORD_STAGING` from a local file you create (never shown) and redeploys. **Ask:** rotated? | After P4, before launch | A weak password that has been in a chat transcript | 5 min |
| H-28b | 🟢 | Google OAuth **branding**: Branding → app name, logo, support email, privacy policy and terms URLs → **Publish app** → brand verification Both clients are done (H-28 in HUMAN_TASKS_DONE.md); steps below | Before P5-04 | App name and logo on the Google sign-in screen; until then only the consent screen's test users can sign in with Google if it is still in Testing | 15 min (+ Google brand review: minutes to 3 working days) |
| H-09 | 🟢 | Gemini **paid** (pay-as-you-go) API key with a project spend cap | P3 start | AI review help; UK apps may use only Gemini's paid services | 15 min |
| H-24 | 🟢 | Client: pen test (optional, client-funded); support after launch | P5 start | Launch readiness; see steps | 20 min with the client |
| H-15 | 🟢 | Client's solicitor reviews the legal page drafts | P5 | Launch | Client side |

## Steps (open tasks only)

### H-46 — Cloudflare rate-limit backstop on `/s/*`
Cloudflare dashboard → mozrewards.com → Security → WAF → Rate limiting rules → Create: name `moz-shop-lookup`; expression `starts_with(http.request.uri.path, "/s/")`; characteristics **IP**; **50 requests per 10 seconds**; action **Block**, duration 10 s → Deploy. Tell Claude when done (Claude checks it from outside). Details: RUNBOOK §17.

### H-28b — Google OAuth branding (the leftover of H-28)
Both OAuth clients exist (H-28 in HUMAN_TASKS_DONE.md). Sign-in-only apps (scopes `openid email profile`) are exempt from Google's "Testing" limits; publishing is needed only to show the app name and logo.
1. Google Cloud → project `Moz Rewards` → Google Auth Platform → **Branding**: app name, logo, support email, privacy policy and terms URLs.
2. **Publish app** → complete brand verification (automated in minutes, or 2–3 working days).
3. Tell Claude "H-28b done".

### H-31b — Renovate isn't running
1. github.com → your avatar → Settings → Applications → **Installed GitHub Apps** → Renovate → **Configure**: check `weddydev/moz-reward` is listed under "Only select repositories" (add it if not) → Save.
2. Open https://developer.mend.io, sign in with GitHub, pick `weddydev/moz-reward`: the job log says whether Renovate ran and why it made nothing (e.g. onboarding waiting, config error).
3. Tell Claude what you saw. **Claude's part:** fix `renovate.json` if the log shows a config error, then check for the Dependency Dashboard issue after the next Monday run.

### H-26b — Delete the backup private key from the Windows keyring
1. On the Windows laptop, in PowerShell (Gpg4win): `gpg --delete-secret-keys 1D1D1BF1F6FDA0F2EDA8FAA0D356B5CAA21C0F58` and confirm the prompts. The public key stays.
2. `gpg -K` must no longer list that fingerprint. Tell Claude "H-26b done".
3. Later restores and the phase-end check (H-29) import the private key from the password manager ("Moz Rewards backup key") when needed.

### H-12 — Google Play Console
1. play.google.com/console → sign up as an **organisation** (needs the client's D-U-N-S number) → pay $25. An organisation account avoids the closed-testing requirement (12 testers for 14 days) that new personal accounts must complete before production.
2. Complete identity verification (can take several days — start now).
3. Tell Claude when verified; the TWA listing assets are prepared in P5.

### H-23 — Solicitor review of compliance drafts
1. Send the solicitor the whole `docs/compliance/` folder (start with its README: ten questions that need a decision) and COMPLIANCE §2–§4, §7.
1a. Client side, before launch: pay the ICO data protection fee, name the data protection contact, and sign a processing agreement with each provider in `PROCESSOR_REGISTER.md`.
2. Return the changes to Claude before real customer data (launch).

### H-09 — Gemini (paid tier)
1. aistudio.google.com → project `Moz Rewards` → set up billing (pay-as-you-go) → set a **project spend cap** (Billing → spend cap) → create an API key.
2. Dev key → `.env.local` as `AI_API_KEY`; staging/production key → GitHub secrets yourself. The feature stays off (flag) until the key exists; the app also enforces its own daily cap.

### H-24 — Launch support decisions (client)
1. **Pen test:** optional and paid by the client. Without it, P5 relies on authenticated ZAP, the SECURITY checklist and our reviewers — we don't promise a pen test.
2. **Support after launch:** best-effort business hours by the two developers, uptime alerts to both phones, no 24/7 rota. Ongoing support is outside the build scope and needs a separate agreement.
3. Admin SSO is dropped (super admins use passkeys).

### H-37 — Sound and haptics listen check (P0-11)
1. Run `pnpm dev` and open `http://localhost:3000/dev/motion` on desktop Chrome (staging URL `/dev/motion` once P0-15 is live, for the phones).
2. Scroll to "Sound and haptics". Press each "Play …" button: `credit` (two rising notes), `reward` (three-note arpeggio), `tick` (one short blip), `arrival` (a soft swell). They should be quiet, warm and short; nothing harsh or game-like.
3. On the iPhone (the important one: audio unlock on iOS can only be proven on a real device): reload the page, tap once anywhere that is not a button, then press "Play credit": the very first press must produce sound (ring switch on, volume up). Then lock the phone for a minute, unlock, press "Play tick": it must sound on the first or second press, and never as a burst of several sounds at once; the "Vibrate" buttons say "No vibration" (expected: iPhone has none for web pages).
4. On the Android phone: the "Vibrate" buttons buzz (short press, double pulse for credit, longer pattern for reward).
5. Switch "Sounds and haptics" off: every button stays silent and still. Switch it on again: they work.
6. Tell Claude anything that sounds wrong (which sound, which device, too loud / too sharp / too long).

