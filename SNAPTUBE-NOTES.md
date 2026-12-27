# How Snaptube downloads from YouTube

Notes from reading the app's code on 2026-12-23. The app was never installed or run, so this
describes what the code says, not what was seen happening. The APK and its code are not included.

## What was read

- The APK offered on snaptube.com that day (its web address is dated 2026-08-18), 30,409,307 bytes
- SHA-256: `cf18df14e1ad4c097a9406efd409094cfd42b07771dade129ee47d08b3a32e75`
- Read with [jadx](https://github.com/skylot/jadx) 1.5.7, a few classes at a time

Modified copies of Snaptube from other sites may behave differently. The app was not checked for
safety or tracking.

## Short answer

No secret fast server for YouTube turned up in the code that was read. The app downloads from
YouTube directly, much like yt-dlp does.

## What happens for one video

1. **It poses as an official YouTube app.** The first choice is YouTube's app for Quest VR headsets
   (`ANDROID_VR`). The fallback list includes Vision Pro, TV, the embedded player, the mobile site
   and YouTube Music.
2. **It attaches a "this is a real app" pass**, which YouTube calls a PO token. There are two makers
   in the code: one for the Android app identity and one that uses a hidden browser page.
3. **It unscrambles the download links** using YouTube's own player code (`base.js`), the same idea
   as in yt-dlp. A comment in the code links to a yt-dlp change.
4. **It downloads each file in 4 pieces at once.** The setting allows 1 to 10; 4 is the default.

YouTube's answer also names a moment from which the file may be fetched, a few seconds later. The app
works this wait out, but it was only seen being written to a log. Whether it really waits is open.

## Where it is in the code

| Class | What it does |
|---|---|
| `com.snaptube.extractor.pluginlib.sites.Youtube` | order of the identities, the wait value |
| `com.snaptube.extractor.pluginlib.youtube.ClientConfig` | the list of identities |
| `com.snaptube.extractor.pluginlib.youtube.Parser` | requests to YouTube, adds the pass |
| `com.snaptube.extractor.pluginlib.youtube.potoken.*` | the hidden browser page for the pass |
| `com.snaptube.extractor.pluginlib.sites.youtube.deobfuscation.*` | unscrambling the links |
| `com.wandoujia.mtdownload.Dispatcher` | the downloader, `download_threads_per_task` |

## The same identities in yt-dlp

Tested with yt-dlp on two songs, as a guest, without making any pass:

| Identity | Result |
|---|---|
| Quest VR | failed: no audio-only file without the pass, and the fallback failed too |
| Vision Pro | failed: YouTube answered 403 |
| TV | failed: files are copy-protected |
| iPhone app, Safari | failed: no usable file |
| Mobile site, YouTube Music | worked in 10 to 12 s, with the same 4 s wait |
| Embedded player | first try cut off after 22 s; second try worked in 9 and 12 s without the wait, but as video in many pieces, and one download showed an error |
| yt-dlp's normal choice | worked in 13 to 15 s |

Two songs is a small test, and YouTube changes these checks often.

## Conclusion

Copying Snaptube would not gain much. Its speed on a few songs comes from the pass, possibly from
skipping the wait, and from the user picking the video by hand. Making a fake pass was left out on
purpose: it means forging proof of being YouTube's own app. Nothing in the code that was read would
lift YouTube's hourly limits.
