"""Stable song identity for the songfetch web app (PLAN-V2 Phase 1).

One key per song, however many album copies of it sit in the library:

- ``dz:<id>``     Deezer track ID known (data/added.jsonl maps the final
                  file path to the batch row id, whose ``dz`` field is the
                  Deezer ID; the row id itself is ``dz<id>``).
- ``isrc:<ISRC>`` ISRC from the file tags, when no Deezer ID is known.
- ``norm:<main artist>|<title core>|<version tokens>|d<anchor seconds>``
                  normalised artist/title, matched against existing songs
                  by duration within +/-2 seconds. The anchor is the
                  duration of the earliest-added occurrence in the cluster;
                  matching itself always compares real durations, never a
                  rounded bucket, so 201.9s and 202.1s still match.

Rules (user-approved): how "feat." is written in the title never splits a
song and featured-artist differences do not split it either, but the main
artist must match -- different main artists never merge. Version tokens
(live, remix, remaster, acoustic, ...) are part of the identity, so those
versions stay different songs. When a candidate matches more than one
existing song it is ambiguous and gets its own key: when in doubt,
separate. Files are never moved or deleted by anything in here; the index
(data/web/songkeys.json) is rebuilt atomically on scan.
"""
import json
import os
import re
import time
import unicodedata
from datetime import datetime, timezone

DURATION_TOLERANCE = 2.0

# Canonical version tokens. Keys are spellings found in titles; values are
# the canonical token stored in the key. Only tokens found inside a
# bracketed segment or a " - " suffix count, so a song actually called
# "Live Forever" keeps "live" in its core title.
_VERSION_WORDS = {
    "live": "live",
    "remix": "remix",
    "remixed": "remix",
    "remaster": "remaster",
    "remastered": "remaster",
    "acoustic": "acoustic",
    "unplugged": "unplugged",
    "instrumental": "instrumental",
    "edit": "edit",
    "mix": "mix",
    "demo": "demo",
    "cover": "cover",
    "extended": "extended",
    "alternate": "alternate",
    "alternative": "alternate",
    "reprise": "reprise",
    "karaoke": "karaoke",
    "slowed": "slowed",
    "sped": "sped",
    "nightcore": "nightcore",
    "piano": "piano",
    "orchestral": "orchestral",
    "session": "session",
    "bonus": "bonus",
    "single": "single",
    "radio": "radio",
    "club": "club",
    "dub": "dub",
    "version": "version",
}
# Words that may sit next to a version token without being part of the
# core title ("Remastered 2011", "Live Version", "Radio Edit").
_VERSION_FILLER = {"the", "a", "an", "at", "in", "on", "from", "of"}

_FEAT_RE = re.compile(
    r"(?:^|[\s(\[])(?:feat\.?|featuring|ft\.?)(?=[\s)\]]|$)", re.IGNORECASE)


def normalize_text(value):
    """Casefold, drop punctuation, collapse whitespace."""
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    text = text.replace("’", "'").replace("‘", "'")
    text = re.sub(r"['`]", "", text)          # don't -> dont
    text = re.sub(r"[^\w\s]", " ", text, flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()


def main_artist(artist):
    """Normalised main artist: any feat./featuring/ft. clause is dropped,
    everything else (including "&" collaborations) must match exactly."""
    text = str(artist or "")
    match = _FEAT_RE.search(text)
    if match:
        text = text[:match.start()]
    return normalize_text(text.strip(" ([-"))


def _strip_feat_from_title(title):
    text = str(title or "")
    # Bracketed feat clause: "Song (feat. X) (Live)" -> "Song (Live)".
    text = re.sub(r"[\(\[][^\)\]]*?(?:feat\.?|featuring|ft\.?)\b[^\)\]]*[\)\]]",
                  " ", text, flags=re.IGNORECASE)
    # Unbracketed: "Song feat. X" / "Song feat. X - Live". The clause runs
    # to the end or to a " - " suffix, which is kept (it may carry a
    # version token).
    match = _FEAT_RE.search(text)
    if match:
        head = text[:match.start()]
        rest = text[match.end():]
        dash = rest.find(" - ")
        text = head + (" " + rest[dash + 1:] if dash >= 0 else "")
    return text


def title_identity(artist, title):
    """(main artist, title core, version tokens tuple), all normalised."""
    text = _strip_feat_from_title(title)
    versions = []

    def scan_segment(segment):
        """Record version tokens in one bracket/dash segment; return the
        segment text that still belongs to the core title ('' if the
        segment was only version words, years and filler)."""
        words = normalize_text(segment).split()
        found = [_VERSION_WORDS[w] for w in words if w in _VERSION_WORDS]
        if not found:
            return segment
        for token in found:
            if token not in versions:
                versions.append(token)
        rest = [w for w in words
                if w not in _VERSION_WORDS and w not in _VERSION_FILLER
                and not w.isdigit()]
        return " ".join(rest)

    # Bracketed segments first: "(Live)", "[Remastered 2011]", "(X Remix)".
    def bracket_sub(match):
        rest = scan_segment(match.group(1))
        return " %s " % rest if rest else " "

    text = re.sub(r"[\(\[]([^\)\]]*)[\)\]]", bracket_sub, text)
    # Dash suffixes: "Song - Live", "Song - Radio Edit", "Song - Part 2"
    # (the last has no version token and stays in the core).
    if " - " in text:
        head, _, tail = text.partition(" - ")
        rest = scan_segment(tail)
        text = head + (" " + rest if rest else "")
    core = normalize_text(text)
    return main_artist(artist), core, tuple(sorted(versions))


def _durations_match(a, b):
    a = float(a or 0)
    b = float(b or 0)
    if a <= 0 or b <= 0:
        return a <= 0 and b <= 0
    return abs(a - b) <= DURATION_TOLERANCE


def parse_when(value):
    """Epoch seconds from an added.jsonl ``when`` value, or None.

    get.py/review.py write local "%Y-%m-%d %H:%M:%S"; ISO strings with a
    timezone are honoured as written."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        parsed = None
    if parsed is not None:
        if parsed.tzinfo is None:
            return time.mktime(parsed.timetuple())
        return parsed.timestamp()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return time.mktime(time.strptime(text, fmt))
        except ValueError:
            continue
    return None


def _load_jsonl(path):
    rows = []
    try:
        with open(path, encoding="utf8") as handle:
            for line in handle:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass
    except OSError:
        pass
    return rows


def load_added(data_dir):
    """{absolute file path: {"id": batch row id, "when": epoch or None}}.

    Latest row per path wins (a file kept from Review is recorded again
    with its music path)."""
    out = {}
    if not data_dir:
        return out
    for row in _load_jsonl(os.path.join(data_dir, "added.jsonl")):
        path = row.get("path")
        if path:
            out[os.path.abspath(path)] = {
                "id": row.get("id") or "",
                "when": parse_when(row.get("when")),
            }
    return out


def load_batch_dz(data_dir):
    """{batch row id: Deezer track id} from data/batches/*.jsonl."""
    out = {}
    if not data_dir:
        return out
    batches = os.path.join(data_dir, "batches")
    try:
        names = sorted(os.listdir(batches))
    except OSError:
        return out
    for name in names:
        if not re.fullmatch(r"\d+\.jsonl", name):
            continue
        for row in _load_jsonl(os.path.join(batches, name)):
            if row.get("id") and row.get("dz"):
                out[row["id"]] = row["dz"]
    return out


def dz_from_row_id(row_id, batch_dz=None):
    """Deezer ID from a batch row id ("dz123") or the batch row's dz."""
    if batch_dz and row_id in batch_dz:
        return batch_dz[row_id]
    match = re.fullmatch(r"dz(\d+)", str(row_id or ""))
    return int(match.group(1)) if match else None


def normalize_isrc(value):
    text = re.sub(r"[^A-Za-z0-9]", "", str(value or "")).upper()
    return text or None


class _Group:
    __slots__ = ("key", "occurrences", "anchor_duration", "strong")

    def __init__(self, key=None, strong=False):
        self.key = key
        self.occurrences = []
        self.anchor_duration = 0.0
        self.strong = strong

    def matches(self, identity, duration):
        return any(occ["_identity"] == identity
                   and _durations_match(occ.get("duration"), duration)
                   for occ in self.occurrences)


def assign_keys(occurrences):
    """Give every occurrence dict a ``songKey``; return song dicts.

    Occurrence dicts need: title, artist, album, albumId, trackId, path,
    duration, size, date (epoch), and optionally dz / isrc / coverUrl.
    Songs are returned sorted by (artist, title) casefolded; each song's
    representative fields come from its earliest-added occurrence."""
    occs = sorted(occurrences,
                  key=lambda o: (o.get("date") or 0, o.get("path") or ""))
    for occ in occs:
        occ["_identity"] = title_identity(occ.get("artist"),
                                          occ.get("title"))

    groups = []
    by_key = {}

    def strong_group(key):
        if key not in by_key:
            group = _Group(key=key, strong=True)
            by_key[key] = group
            groups.append(group)
        return by_key[key]

    remaining = []
    for occ in occs:
        if occ.get("dz"):
            strong_group("dz:%s" % occ["dz"]).occurrences.append(occ)
        elif normalize_isrc(occ.get("isrc")):
            key = "isrc:%s" % normalize_isrc(occ["isrc"])
            strong_group(key).occurrences.append(occ)
        else:
            remaining.append(occ)

    # An ISRC-only copy of a song that also has a Deezer-known copy joins
    # the dz group when the identity+duration match is unambiguous. Two
    # different dz (or isrc) groups never merge with each other.
    dz_groups = [g for g in groups if g.key.startswith("dz:")]
    for group in list(groups):
        if not group.key.startswith("isrc:"):
            continue
        candidates = [g for g in dz_groups
                      if any(g.matches(occ["_identity"], occ.get("duration"))
                             for occ in group.occurrences)]
        if len(candidates) == 1:
            candidates[0].occurrences.extend(group.occurrences)
            candidates[0].occurrences.sort(
                key=lambda o: (o.get("date") or 0, o.get("path") or ""))
            groups.remove(group)
            del by_key[group.key]

    # Remaining copies: join a strong group on a unique identity+duration
    # match; ambiguous matches stay separate; the rest cluster among
    # themselves by identity and duration within +/-2s of the cluster
    # anchor (earliest-added occurrence), never by chaining.
    norm_groups = []
    for occ in remaining:
        identity = occ["_identity"]
        duration = occ.get("duration")
        strong_hits = [g for g in groups
                       if g.strong and g.matches(identity, duration)]
        if len(strong_hits) == 1:
            strong_hits[0].occurrences.append(occ)
            continue
        if len(strong_hits) > 1:
            group = _Group()
            group.anchor_duration = float(duration or 0)
            group.occurrences.append(occ)
            norm_groups.append(group)
            continue
        hits = [g for g in norm_groups
                if g.occurrences[0]["_identity"] == identity
                and _durations_match(g.anchor_duration, duration)]
        if len(hits) == 1:
            hits[0].occurrences.append(occ)
        else:
            # No cluster yet, or ambiguous between clusters: own key.
            group = _Group()
            group.anchor_duration = float(duration or 0)
            group.occurrences.append(occ)
            norm_groups.append(group)

    for group in norm_groups:
        first = group.occurrences[0]
        artist, core, versions = first["_identity"]
        group.key = "norm:%s|%s|%s|d%d" % (
            artist, core, "+".join(versions) if versions else "-",
            round(group.anchor_duration))
        groups.append(group)

    songs = []
    for group in groups:
        group.occurrences.sort(
            key=lambda o: (o.get("date") or 0, o.get("path") or ""))
        for occ in group.occurrences:
            occ["songKey"] = group.key
        first = group.occurrences[0]
        albums = []
        seen_albums = set()
        for occ in group.occurrences:
            if occ.get("albumId") not in seen_albums:
                seen_albums.add(occ.get("albumId"))
                albums.append({"id": occ.get("albumId"),
                               "title": occ.get("album")})
        songs.append({
            "key": group.key,
            "title": first.get("title"),
            "artist": first.get("artist"),
            "album": first.get("album"),
            "albumId": first.get("albumId"),
            "trackId": first.get("trackId"),
            "streamUrl": "/api/stream/%s" % first.get("trackId"),
            "coverUrl": first.get("coverUrl"),
            "duration": first.get("duration") or 0,
            "dateAdded": datetime.fromtimestamp(
                first.get("date") or 0, timezone.utc).isoformat(),
            "occurrences": len(group.occurrences),
            "albums": albums,
            "occurrenceTrackIds": [o.get("trackId")
                                   for o in group.occurrences],
            "size": first.get("size") or 0,
            "_occurrences": group.occurrences,
        })
    songs.sort(key=lambda s: ((s["artist"] or "").casefold(),
                              (s["title"] or "").casefold(), s["key"]))
    return songs


def find_owned(songs, dz=None, artist="", title="", duration=0):
    """The existing song a download candidate already is, or None.

    Deezer ID first; otherwise normalised main artist + title core +
    version tokens with duration within +/-2s. An ambiguous identity
    match (more than one existing song) is not owned: separate."""
    if dz:
        key = "dz:%s" % dz
        for song in songs:
            if song["key"] == key:
                return song
    identity = title_identity(artist, title)
    hits = []
    for song in songs:
        for occ in song.get("_occurrences", []):
            if occ.get("_identity") == identity and _durations_match(
                    occ.get("duration"), duration):
                hits.append(song)
                break
    return hits[0] if len(hits) == 1 else None


def write_index(data_dir, songs):
    """Atomically write data/web/songkeys.json. Best effort: a failed
    write must never break the library scan that triggered it."""
    if not data_dir:
        return None
    path = os.path.join(data_dir, "web", "songkeys.json")
    payload = {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(
            timespec="seconds"),
        "songs": {
            song["key"]: {
                "title": song["title"],
                "artist": song["artist"],
                "album": song["album"],
                "albumId": song["albumId"],
                "dateAdded": song["dateAdded"],
                "occurrences": [{
                    "path": occ.get("path"),
                    "albumId": occ.get("albumId"),
                    "album": occ.get("album"),
                    "trackId": occ.get("trackId"),
                    "duration": occ.get("duration") or 0,
                    "size": occ.get("size") or 0,
                    "dateAdded": datetime.fromtimestamp(
                        occ.get("date") or 0, timezone.utc).isoformat(),
                } for occ in song["_occurrences"]],
            } for song in songs
        },
    }
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=1)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except OSError:
        return None
    return path
