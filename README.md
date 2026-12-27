# songfetch

Takes a list of albums, finds each song on YouTube, downloads it, adds tags and the cover, and checks
that it is the right recording. Built on [yt-dlp](https://github.com/yt-dlp/yt-dlp), with track lists,
covers and previews from Deezer.

Downloading from YouTube is against its terms of service, and most music is under copyright. What you
do with this is up to you.

## Needs

Linux with Python 3.10 or newer, ffmpeg and Node.js. The sound check needs an ffmpeg built with
chromaprint; `setup.sh` tells you if yours has it.

## Use

1. `./setup.sh`
2. Copy `albums-example.txt` to `albums.txt` and write one album per line: `artist|album|year|genre`.
   Year and genre can be left out.
   - `venv/bin/python tools/wishlist.py albums.txt` shows what would be queued. Look at lines marked
     `CHECK` (another name on Deezer) and `NOT FOUND`.
   - Add `--go` to write the batches, and `--own ~/Music` to skip songs you already have.
3. `./run.sh`

Stop it with Ctrl+C and start it again whenever you like: finished songs are skipped. Songs with an
error are tried again on the next run.

Results:

| Folder | What is in it |
|---|---|
| `data/music/Artist/Album/` | songs that passed the check |
| `data/review/` | downloads that may be the wrong recording: listen before keeping them |

`venv/bin/python tools/get.py status` shows the counts. `nomatch` means no upload fitted. Set
`SONGFETCH_MUSIC=/some/folder` to put the music elsewhere.

## How it picks a song

- It first looks for the whole album on YouTube Music, then searches the rest one by one.
- Title and artist must fit, and the length must be within 6 seconds (4 for album tracks). Live, cover,
  slowed, karaoke and similar uploads are refused unless the song itself is called that.
- The artist's own channel gets extra points.
- After the download, the sound is compared with Deezer's 30-second preview.

## Speed

As a guest it takes one song about every 13 seconds, to stay under YouTube's limit of roughly 300
videos an hour. After 5 errors in a row it waits 20 minutes.

You can use your own YouTube login for 3 songs at once: export its cookies to `data/cookies.txt`
(yt-dlp's wiki explains how). YouTube can block an account for this, so don't use your main one. The
cookie files work like a password: never share the `data` folder while they are in it.

## If it stops working

Run `./setup.sh` again to update yt-dlp. YouTube changes often.

`SNAPTUBE-NOTES.md` describes how the Snaptube app does the same job.
