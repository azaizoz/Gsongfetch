# songfetch v2 plan

The web app (library, albums, download queue, Review, PWA offline) works. Add the features below on
branch `web-app`.

## Rules for every phase
- Start with a short plan and your questions. Wait for my approval.
- Stop after each phase and tell me how to test it.
- Pass before moving on: all tests (none skipped or weakened), clean build, real browser check on
  desktop and 390px, earlier features still work, one or more commits.
- Tests never contact YouTube or Deezer. Never touch my real music in tests.
- Do not change the matching rules, request pacing or error limits. Keep the CLI behaviour identical.
- Treat links and text from outside as untrusted input.
- Don't restart the service while a download is running. No push, no sudo.
- Report what you did not verify.

## Phase 1: one identity per song, and "All music"
- Give each song a stable key: Deezer track ID or ISRC when known; otherwise normalised artist and
  title plus a close duration. Build it for existing files without moving them.
- Every download path checks the key first. A song I already have is linked, never downloaded or
  stored again. Live, remix and remaster versions stay different songs.
- "All music" screen: every song, search, sort (title, artist, album, date added), play all, shuffle,
  download to device.

## Phase 2: single song
- In Add: Album or Song. For Song, show up to 5 Deezer matches (cover, artist, album, duration) and
  download only the one I pick.
- Same queue, sound check and Review as albums. Keep the real album name in tags and folders.
- Adding the whole album later fetches only the missing songs.

## Phase 3: playlists and player
- Create, rename, delete; add, remove and reorder songs. A playlist stores song keys, never copies of
  files. Deleting a playlist deletes no music.
- When a playlist ends, continue with the next one in my list. Settings: auto-continue on/off,
  shuffle, repeat one / playlist / off.
- Offline: "Download playlist" stores each song once on the device, even if several playlists use it.
  Remove audio only when nothing I saved still needs it. Offline playback skips unsaved songs.

## Phase 4: import a YouTube playlist
- Accept a public or unlisted YouTube or YouTube Music playlist link; read it with yt-dlp.
- Preview before downloading: already have, matched, doubtful, not found. I can untick songs.
- Download only the missing ones, then create the playlist in the original order. Unfinished songs
  keep their place and appear when ready.

## Phase 5: all songs of an artist
- Search the artist and let me pick the right one. List albums and singles with cover, year, song
  count and estimated size. Albums are ticked by default; singles, compilations and live releases are
  not.
- Remove duplicates across editions. Show total size and free disk space before confirming.
- Large requests run in batches through the queue, can be paused or cancelled, and survive a restart.

## Phase 6: suggestions from YouTube
- "Discover" screen: playlists and albums from YouTube Music, based on artists in my library.
- Check first what can be read without an account (for example with ytmusicapi), and show me the
  result before building. No login, no cookies.
- Nothing downloads by itself. A suggestion opens the same preview as Phase 4.
- Cache results. If YouTube fails or changes, hide the section; the rest of the app keeps working.
