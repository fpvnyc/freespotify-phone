# FreeSpotify — phone web

**Live: https://fpvnyc.github.io/freespotify-phone/**

Your five playlists on the iPhone, over cellular, with the Mac asleep. Add it to
the Home Screen and it behaves like an app.

Playback is YouTube's official IFrame player, kept visible. Search is the
official YouTube Data API, cached hard because the free quota is small. Likes,
history, the queue, shuffle, repeat and any playlist edits live in this phone's
browser storage. No yt-dlp, no downloads, no ad blocking.

## Install it on the phone

1. Open the link above in **Safari** (only Safari can install a web app).
2. **Share → Add to Home Screen**.

## What it does

| | |
|---|---|
| **Home** | Your playlists, liked songs, recently played |
| **Search** | YouTube, ~99 fresh searches a day, repeats free from cache |
| **Library** | Playlists, liked, history, unplayable, settings |
| **Queue** | What's lined up, shuffle, repeat, remove |

Tap the player strip or **▲** for full screen. **⋯** on any row gives play next,
add to queue, like, add to a playlist, open on YouTube.

Playlist edits made on the phone are an overlay on top of the published file, so
re-publishing the playlists never wipes them.

## Known limits

- **YouTube's ads play.** It is YouTube's player; there is no way around it and
  no attempt to make one.
- **Music stops when the phone locks** or you switch apps. iOS does not let a
  web page keep a video playing in the background. For music with the screen
  off, use the 644 songs already in VLC.
- **The player stays visible** — YouTube requires embeds be at least 200×200,
  which is why the docked card takes the space it does.
- **Auto-advance may need a tap** now and then; iOS unlocks playback per gesture.
- Likes and history are **per browser**. Clearing Safari's website data wipes
  them. Re-publishing the site does not.

## Files

```
index.html       bottom tabs, docked player, full-screen now playing
style.css        the desktop app's tokens, phone-only layout
app.js           player, views, storage, the Data API client
config.js        the API key
sw.js            app-shell cache - bump VERSION on every publish
playlists.json   title, artist, duration, video ID. Nothing else.
```

`tools/export_playlists.py` rebuilds `playlists.json` from the Mac app's
`data/playlists.json`. It lives in the FreeSpotify project on the Mac, not in
this repo, and it only ever copies those four fields — `history.json`,
`cache.json` and the MP3s cannot leak through it.

## Publishing a change

See [SETUP.md](SETUP.md). Short version: upload the changed files here, and
**bump `VERSION` in `sw.js`**, or phones keep serving the cached old build.

## Note

This plays copyrighted music through YouTube's own player. Using the official
embed and the official API is the point: nothing is downloaded or re-hosted and
the ads are left alone. Personal use.
