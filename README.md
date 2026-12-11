# Retro Arcade (template)

A private, browser-based retro game library you host yourself on Google Cloud with Firebase. Upload your own ROMs to a private bucket. Browse them in a console-style carousel. Play them in the browser with [EmulatorJS](https://emulatorjs.org). Save states sync to the cloud, so you can stop on a laptop and pick up on a phone.

Only email addresses you list can sign in. No ROMs, BIOS files, or saves ship with this repo. **Bring your own legally obtained games.**

## Features

- **Carousel library.** Up/down picks a system, left/right picks a game. Works with keyboard, gamepad, and touch swipes. Each system has its own color theme.
- **Fuzzy search** across the whole library (Fuse.js, client-side).
- **Cloud save slots.** Every save makes a new slot with a screenshot. Nothing gets overwritten. Load from a thumbnail picker.
- **Automatic indexing.** Upload a ROM to the bucket and a Cloud Function adds it to the library. Delete it and it disappears.
- **Descriptions and box art** from EmulationStation `gamelist.xml` files, scraper images, and libretro-thumbnails, with hand corrections via a CSV round trip.
- **One copy per game.** The upload and cleanup scripts keep the best region/revision of each title.
- **ROM cache** in IndexedDB, so each game downloads once per device.
- **One-command deploys.** `firebase deploy` from your machine pushes the site, rules, and functions. No service account keys anywhere.
- **Cheap.** Gameplay runs in the browser. Expect about $1–3/month, mostly storage.

Supported systems: Game Boy / Color / Advance, DS, NES / Famicom / FDS, SNES / Super Famicom, N64, Virtual Boy, PlayStation, Genesis / Mega Drive, Master System, Game Gear, Sega CD, 32X, PC Engine, Neo Geo Pocket (Color), WonderSwan (Color), Atari 2600 / 7800 / Lynx, ColecoVision, and FBNeo arcade. Folder names follow the R36 / EmulationStation convention (`roms/gba`, `roms/snes`, …); see `SYSTEMS` in `functions/parse.js`.

## How it works

```
your ROM folder ──upload-library.sh──▶ Cloud Storage (private bucket)
                                          roms/<system>/...   bios/   art/   saves/<uid>/...
                                                │ object finalized / deleted
                                                ▼
                                    Cloud Functions v2 (indexRom / unindexRom)
                                                │
                                                ▼
                                    Firestore  games/{id}  gameMeta/{id}  users/{uid}/saves/{id}
                                                │
                                                ▼
Firebase Hosting ── index.html (library) ── play.html (EmulatorJS) ◀── getBlob() + IndexedDB cache
```

| Piece | Where |
|---|---|
| Library UI | `public/index.html`, `public/js/app.js`, `public/js/systems.js` (themes) |
| Player | `public/play.html`, `public/js/play.js` (pinned EmulatorJS CDN version), `public/js/saves.js`, `public/js/romcache.js` |
| Indexer | `functions/index.js`, `functions/parse.js` (path → game doc, the single source of truth) |
| Admin scripts | `functions/backfill.js`, `import-gamelists.js`, `dedupe.js`, `stage-library.js` (run locally, not deployed) |
| Access control | `storage.rules`, `firestore.rules` |
| Deploy config | `firebase.json`, `.firebaserc` |
| One-time IAM | `scripts/setup-indexer.sh` |

There is no build step. The frontend is plain ES modules; the functions are CommonJS on Node 22.

## Setting up your own

### What you need

- A Google Cloud account with billing enabled (Firebase Blaze plan; Cloud Functions require it). Set a budget alert in **Billing → Budgets & alerts**. $5 is plenty.
- `gcloud`, `firebase-tools`, and `node` 22 on your machine.
- A copy of this repo.

### 1. Create the projects

This template uses two projects: dev (to try changes) and prod (the one you play on). One project is fine too; just skip the prod steps.

1. Create the GCP projects, e.g. `my-arcade-dev` and `my-arcade-prod`. Pick your own IDs; they must be globally unique.
2. In the [Firebase console](https://console.firebase.google.com), add Firebase to each project. Enable:
   - **Authentication** → Google sign-in.
   - **Firestore** (Native mode).
   - **Storage**, in `us-central1`, Standard class.
3. Enforce public access prevention on the bucket:

       gcloud storage buckets update gs://my-arcade-dev.firebasestorage.app --public-access-prevention

### 2. Put your names in the config

Find and replace these placeholders across the repo:

| Placeholder | Replace with | Files |
|---|---|---|
| `my-arcade-dev` / `my-arcade-prod` | Your project IDs | `.firebaserc`, `cors/*.json`, docs |
| `you@example.com` | The Google accounts allowed to play | `storage.rules` **and** `firestore.rules` (keep both lists identical) |

`.firebaserc` also maps the storage target `roms` to each project's bucket. Keep that shape: `firebase.json` points rules at the target, not a bucket name, because the CLI's default-bucket lookup can fail.

### 3. One-time IAM

Run as a project owner, once per project. It enables the APIs, creates the indexer service account, and grants the service agents what Cloud Functions needs. It's idempotent, so re-running is safe.

    ./scripts/setup-indexer.sh my-arcade-dev

Wait a couple of minutes for IAM to propagate before the first deploy.

If a later deploy fails on a missing IAM role, add the grant to this script rather than granting it by hand, so the next project gets it too.

### 4. Deploy to Firebase

Deploys run from your machine with the Firebase CLI, logged in as a project owner:

    firebase login
    firebase deploy --only hosting,storage,firestore,functions --project dev

`--project` takes an alias from `.firebaserc` (`dev` or `prod`) or a project ID. The functions `predeploy` step runs `npm ci` in `functions/` for you.

The first deploy creates the functions but fails on the container image cleanup policy, which can only be set once the image repo exists. Set it, then deploy again:

    firebase functions:artifacts:setpolicy --project dev --location us-central1 --days 1 --force
    firebase deploy --only hosting,storage,firestore,functions --project dev

After that, deploy only what you changed:

| Changed | Command |
|---|---|
| `public/` (the site) | `firebase deploy --only hosting --project dev` |
| `storage.rules` | `firebase deploy --only storage --project dev` |
| `firestore.rules` / `firestore.indexes.json` | `firebase deploy --only firestore --project dev` |
| `functions/index.js` or `functions/parse.js` | `firebase deploy --only functions --project dev` |

Hosting keeps previous releases. Roll back in the Firebase console under **Hosting → Release history**.

### 5. Bucket CORS

Applied by hand, not by deploy. Edit `cors/dev.json` to list your Hosting URL, then:

    gcloud storage buckets update gs://my-arcade-dev.firebasestorage.app --cors-file=cors/dev.json

### 6. Sign in

Open `https://my-arcade-dev.web.app` and sign in with an allowlisted Google account. If a personal Gmail is rejected, your OAuth consent screen is set to Internal: **Google Auth Platform → Audience → External (Testing)**, then add your accounts as test users.

Then upload some games (below). New ROMs show up in the library on their own.

### Dev and prod

Try changes in dev first, then deploy the same commit to prod:

    firebase deploy --only hosting,storage,firestore,functions --project dev
    # test at https://my-arcade-dev.web.app
    firebase deploy --only hosting,storage,firestore,functions --project prod

Run `./scripts/setup-indexer.sh my-arcade-prod` and the cleanup policy step above once for prod before its first deploy.

## Logins

Local scripts and deploys use three separate logins that expire independently.

| Login | Used for | Check | Fix |
|---|---|---|---|
| gcloud CLI | `gcloud storage` (uploads, listing) | `gcloud auth list` | `gcloud auth login` |
| Application Default Credentials | Node scripts (`backfill.js`, `import-gamelists.js`, `dedupe.js`) | `gcloud auth application-default print-access-token >/dev/null && echo ok` | `gcloud auth application-default login` then `gcloud auth application-default set-quota-project my-arcade-dev` |
| Firebase CLI | Deploys | `firebase projects:list` | `firebase login --reauth` |

`gcloud auth login` and ADC are different. Scripts fail with `invalid_rapt` or `invalid_grant` when ADC has expired, even if `gcloud` works.

## Security model

- Every read is gated on `allowed()`: a verified email on the allowlist.
- `games` and `gameMeta` are read-only to clients. Only the Admin SDK (functions and local scripts) writes them.
- Saves live under `saves/{uid}/` and `users/{uid}/saves/`, owner-only, create/read/delete with no updates. Save files are capped at 50 MB.
- ROMs and saves are fetched with `getBlob()`, never `getDownloadURL()`. Download URLs carry a token that bypasses the rules forever.
- No service account keys. Deploys use your own Firebase CLI login; local scripts use your own ADC.
- `.gitignore` blocks ROM, disc, and save extensions. Keep it that way.

## Notes and limits

- The app runs EmulatorJS cores unthreaded. Threaded cores would need COOP/COEP headers in `firebase.json`; sign-in already uses redirect (not popup) so those headers won't break it.
- PlayStation and Sega CD need BIOS files in `bios/`. DS BIOS is optional.
- Big N64/PS1 games run poorly on phones and cost more storage.
- Original Xbox and later consoles can't be emulated in a browser.
- System themes are original designs; they don't copy any console's dashboard or logos.

## Uploading your games

Never committed. Uploaded straight to the bucket with `scripts/upload-library.sh`, run on the machine that holds your library (`~/retro-library` by default, override with `LIBRARY=`). It needs `gcloud` (logged in) and `node`.

It is a dry run by default: it prints each new game it would upload, folder by folder, with sizes. Add `--go` to upload. It never deletes from the bucket, and games already there are skipped, so re-running is safe.

    ./scripts/upload-library.sh my-arcade-dev [--go] [--only REGEX] [--all-copies] [--show-skipped] [folder ...]

### One copy per game

An R36-style handheld library often holds many copies of the same game: every region and revision in the "complete works" folders, repeats in `Featured Games`/`Classic Game`, GB games in the GBC folder, and translation folders (`# PT-BR #`, `# SUPER FAMICOM (JP) #`). The upload script uploads one copy of each title:

- Copies are grouped by system family (gb+gbc, snes+sfc, nes+famicom) and a loose title ("022 Final Fantasy Adventure.gb" = "Final Fantasy Adventure (USA).zip").
- Best first: USA, then World, then Europe/other English, then untagged; newest revision; a file straight in the system folder over one in a subfolder. Beta/proto/demo/pirate copies only win when nothing else exists.
- Non-English copies are skipped, including Japan-only games.
- A title the bucket already has isn't uploaded again, unless the local copy is better. The dry run then says which bucket copies to remove.

`--show-skipped` lists every skipped copy and the copy kept instead. `--all-copies` turns picking off.

**Adjusting picks:** `metadata/copies.txt`. One rule per line, matched against the bucket path:

    keep Dragon Ball Z - Super Gokuuden.*\(J\)     # a Japan-only game you want
    drop \(Pirate\)                                 # never upload pirate games

**Cleaning up the bucket:** `functions/dedupe.js` applies the same rules to what's already uploaded and deletes the extra copies plus leftover junk (videos, handheld `.srm`/`.state`/`.rtc` files). Dry run by default. A copy anyone has save states for is always kept. Needs ADC (see Logins).

    node functions/dedupe.js my-arcade-dev          # review the list
    node functions/dedupe.js my-arcade-dev --go     # delete
    node functions/import-gamelists.js my-arcade-dev --fetch-art

### Choosing what to upload

**By title: `--only`.** A case-insensitive regex matched against each game's path. Join titles with `|`. Each chosen game's box art (named after the ROM in `downloaded_images/` etc.) and its folder's `gamelist.xml` come along.

    ./scripts/upload-library.sh my-arcade-dev --only 'zelda'
    ./scripts/upload-library.sh my-arcade-dev --only 'zelda|metroid|kirby'

**By system: folder names** after the options. Without any, every playable folder is scanned.

    ./scripts/upload-library.sh my-arcade-dev --only 'zelda' gb gbc gba nds nes snes

Combine both to keep phone-friendly sizes: big N64/PS1 games run poorly on phones and cost more storage.

**Different library folder:** `LIBRARY=/Volumes/SD/roms ./scripts/upload-library.sh ...`

### Changing the script itself

- **Which folders count as playable** comes from `SYSTEMS` and `HACK_FOLDERS` in `functions/parse.js`; the script reads them, so there's no list to edit in the script. To add a system, add `folder: { core, name }` to `SYSTEMS` (core = an EmulatorJS core name) and a theme entry in `public/js/systems.js` `SYSTEM_META`. A hack folder (e.g. `n64h`) goes in `HACK_FOLDERS` mapped to its base system. Parser changes need `node functions/backfill.js my-arcade-dev` afterwards.
- **Which files are skipped** is the `JUNK` regex near the top of `scripts/upload-library.sh` (videos, manuals, saves, macOS junk). Add an extension inside `.*\.(mp4|mkv|...)$` to skip it. It's also passed to gcloud, so no commas.
- **How copies are ranked** is `rank()` and `foreign()` in `functions/copies.js`. Which files go up with each game (art, disc tracks, gamelist) is in `functions/stage-library.js`.
- **The bios folder** always uploads in full; `--only` doesn't apply to it.

### After uploading

The indexer adds new ROMs on its own. Then refresh descriptions and art:

    node functions/backfill.js my-arcade-dev --dry-run          # confirm counts
    node functions/import-gamelists.js my-arcade-dev --fetch-art

## Descriptions, tags, and art

Each game's preview shows:

| Field | Comes from |
|---|---|
| Description, Developer, Publisher, Genre, Players, Rating, Released | `gamelist.xml` in the game's system folder (EmulationStation scraper data, uploaded with the ROMs) |
| Region, Tags, Type | The ROM's file name: `(USA)` is a region, `(Rev A)` / `(SGB Enhanced)` are tags (`functions/parse.js`) |
| Cover art | The gamelist's image, else scraper art next to the ROM, else libretro-thumbnails box art |
| **Your corrections** | `metadata/overrides.json` and `metadata/art/`, which win over everything above |

`functions/import-gamelists.js` combines these into Firestore `gameMeta`. Re-run it after any change. Needs ADC.

### Reviewing everything in a spreadsheet

1. Export every game's current data:

       node functions/import-gamelists.js my-arcade-dev --export-review metadata/review.csv

2. Open `metadata/review.csv` in Numbers, Excel, or Google Sheets. The `needs` column says what's missing (`art`, `desc`); filter or sort by it.
3. Edit only these columns: `desc`, `developer`, `publisher`, `genre`, `players` (`1`, `1-2`, `4+`), `year`, `rating` (0-10), `art`. Clear a cell to blank that field. Leave `path` alone; it's how rows are matched. Other columns are information only.
4. For `art`, paste an image URL, or a file name under `metadata/art/` (see below).
5. Save as CSV, then preview and apply. Only cells you changed are recorded:

       node functions/import-gamelists.js my-arcade-dev --apply-review metadata/review.csv --dry-run
       node functions/import-gamelists.js my-arcade-dev --apply-review metadata/review.csv

6. Commit `metadata/overrides.json`, then push the changes live:

       node functions/import-gamelists.js my-arcade-dev --fetch-art

Spreadsheets like to turn `1-2` into a date. The apply step skips values that don't look like a player count, year, or rating, and warns.

Export right before editing and apply soon after. A changed cell is compared with the current data, so a stale sheet can re-apply old values.

### Fixing data by hand

`metadata/overrides.json` is keyed by the ROM's bucket path. Include only the fields you want to change:

    {
      "roms/snes/Chrono Trigger (USA).zip": {
        "desc": "A band of adventurers travel through time to stop Lavos.",
        "genre": "RPG",
        "rating": "9.5",
        "art": "https://example.com/chrono-trigger.jpg"
      }
    }

An override is lost if the ROM is renamed or moved. The import prints any entries with no matching game.

### Adding art

Drop an image in `metadata/art/<system folder>/`, named exactly like the ROM file but with the image extension:

    metadata/art/snes/Chrono Trigger (USA).png
    metadata/art/gbc/Pokemon - Crystal Version (USA, Europe) (Rev A).jpg

No overrides entry needed. The import uploads it to `art/` in the bucket (re-uploads only if the file changes) and uses it over any other art. Good sources: libretro-thumbnails, ScreenScraper, or a scan of your own box.

## License

MIT. See [LICENSE](LICENSE). This covers the code in this repo only, not EmulatorJS (which has its own license) or any ROMs, BIOS files, or art you add.
