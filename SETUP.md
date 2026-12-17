# How this is set up, and how to change it

Everything below is already done. This is the record, so you can change it later
without working it out again.

---

## What exists

| | |
|---|---|
| **Live site** | https://fpvnyc.github.io/freespotify-phone/ |
| **Repo** | https://github.com/fpvnyc/freespotify-phone (public) |
| **Host** | GitHub Pages, free, HTTPS, from `main` |
| **Google Cloud project** | `freespotify` (`freespotify-518015`), personal account |
| **API** | YouTube Data API v3, enabled |
| **API key** | named `freespotify phone web` |

The repo is **public** because GitHub Pages needs it to be on the free plan.
That means your playlist names, song titles and the API key are readable by
anyone with the link. That is expected for a browser key — see below.

---

## The API key

It is in `config.js`, which is served to the browser, so it is readable. That is
normal and the reason it is restricted:

- **Application restriction:** Websites → `https://fpvnyc.github.io/*`
- **API restriction:** YouTube Data API v3 only

So a copied key only works from your own site, and only against one API. The
worst case is someone spending your free daily searches. There is no card
attached to the project and nothing to bill.

**If it ever gets abused:** console.cloud.google.com → APIs & Services →
Credentials → delete the key, make a new one, restrict it the same way, paste it
into `config.js`, publish.

### The quota

10,000 units a day, free. A search is `search.list` (100) plus one `videos.list`
for durations (1) = **101 units**, so about **99 fresh searches a day**. Every
result set is cached on the phone, so repeating a search costs nothing. The
count left is shown under Search and in Settings.

It resets at **midnight Pacific**, not midnight here.

---

## Changing the playlists

On the Mac, after editing playlists in the desktop app:

```
cd "/Users/julien/Desktop/Claude Projects/FreeSpotify"
python3 phone-web/tools/export_playlists.py
```

That rewrites `phone-web/playlists.json` with **title, artist, duration and
video ID only**. It never reads `data/history.json` or `data/cache.json`, and no
audio file goes near it. Then publish the new `playlists.json` (below).

---

## Publishing a change

GitHub web UI, no git needed:

1. https://github.com/fpvnyc/freespotify-phone → **Add file → Upload files**
2. Drag the changed files on. Same filename overwrites.
3. **Commit changes.**

Pages rebuilds in about a minute.

**Every time you change `app.js`, `style.css` or `index.html`, also bump
`VERSION` in `sw.js`** (`fs-1` → `fs-2` …). The service worker caches the app
shell, so without a bump your phone keeps the old build. If a phone seems stuck
on an old version, Settings → *Reset this phone's data* and reload.

Note the repo is flat on purpose — one folder, no subdirectories — because
GitHub's web uploader cannot create folders from a file picker.

---

## What is published, and what is not

Published:

- `playlists.json` — titles, artists, durations, YouTube video IDs
- the app: `index.html`, `style.css`, `app.js`, `sw.js`, `manifest.json`, icons
- `config.js`, with the restricted key

Never published, and never read by the exporter:

- `data/history.json` — what you listened to
- `data/cache.json`
- `~/Desktop/YouTube MP3s` and every other audio file

---

## Which songs won't play

All **644** unique videos across the five playlists were checked against the API
on 17 December 2026: every one is alive and embeddable. **Nothing is blocked.**

If that changes — uploaders do turn embedding off — the app skips the song with
a note naming it and collects it under **Library → Unplayable**. The
**Check all playlists** button there re-tests all 644 for about 13 units of
quota.

**Do not judge this from a local test.** Served from `localhost`, YouTube
refuses to embed plenty of videos that embed fine from the real site, with the
same error. The app knows it is on localhost and will not record skips there,
but the skipping still happens, so test playback on the live URL.

---

## Known limits

- YouTube's ads play. It is YouTube's player.
- Music stops when the phone locks or you switch apps — iOS does not allow
  background playback from a web page. Use VLC for music with the screen off.
- The player must stay visible and at least 200×200; that is YouTube's rule for
  embeds, and the reason the docked card is as large as it is.
- Auto-advance between tracks may occasionally want a tap, because iOS unlocks
  playback per user gesture.
- Likes, history, queue and playlist edits live in Safari's storage for this
  site. Clearing website data wipes them; publishing does not.
