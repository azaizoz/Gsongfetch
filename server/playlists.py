"""Playlists + player settings for the songfetch web app (PLAN-V2 Phase 3).

A playlist stores song keys, never copies of files. Deleting a playlist
deletes no music. Entries are ``{"key", "title", "artist"}``: the key is
the stable song identity from Phase 1 (``dz:<id>``, ``isrc:<ISRC>`` or
``norm:...``) and title/artist are a display snapshot. An entry whose
key does not resolve to a song in the library right now is KEPT, marked
unavailable, and shown with its snapshot title/artist -- Phase 4 (YouTube
playlist import) needs unfinished songs to keep their place and appear
when ready, and a song deleted from the library must not silently
vanish from a playlist either.

Storage is one JSON file, ``data/web/playlists.json``, written
atomically (tmp + fsync + os.replace, like the songkeys index):

    {"version": 1,
     "playlists": [{"id", "name", "entries": [...],
                    "createdAt", "updatedAt"}],
     "settings": {"autoContinue": bool, "shuffle": bool,
                  "repeat": "off" | "playlist" | "one"}}

Player settings live server-side so phone and desktop share them.
List order is creation order; "continue with the next playlist" means
the next one in that order.

Names, keys and snapshot text are untrusted input: length-bounded, no
control characters. A corrupt playlists file is never overwritten --
every operation fails with a clear error and the file stays untouched
for manual rescue.
"""
import json
import os
import re
import secrets
import threading
from datetime import datetime, timezone

MAX_PLAYLISTS = 200
MAX_ENTRIES = 1000
MAX_NAME = 80
MAX_KEY = 300
MAX_TEXT = 200
REPEAT_MODES = ("off", "playlist", "one")
DEFAULT_SETTINGS = {"autoContinue": True, "shuffle": False, "repeat": "off"}

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


class PlaylistError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def validate_name(value):
    if not isinstance(value, str):
        raise PlaylistError("playlist name is required")
    name = value.strip()
    if not name:
        raise PlaylistError("playlist name is required")
    if len(name) > MAX_NAME:
        raise PlaylistError(
            "playlist name is too long (max %d characters)" % MAX_NAME)
    if _CONTROL_RE.search(name):
        raise PlaylistError("playlist name contains invalid characters")
    return name


def _validate_text(value, field):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise PlaylistError("%s must be text" % field)
    text = value.strip()
    if len(text) > MAX_TEXT:
        raise PlaylistError("%s is too long (max %d characters)"
                            % (field, MAX_TEXT))
    if _CONTROL_RE.search(text):
        raise PlaylistError("%s contains invalid characters" % field)
    return text


def validate_entry(value):
    if not isinstance(value, dict):
        raise PlaylistError("each playlist entry must be an object")
    key = value.get("key")
    if not isinstance(key, str) or not key.strip():
        raise PlaylistError("each playlist entry needs a song key")
    key = key.strip()
    if len(key) > MAX_KEY or _CONTROL_RE.search(key):
        raise PlaylistError("song key is invalid")
    return {
        "key": key,
        "title": _validate_text(value.get("title"), "title"),
        "artist": _validate_text(value.get("artist"), "artist"),
    }


def validate_entries_input(body):
    if not isinstance(body, dict) or not isinstance(body.get("entries"), list):
        raise PlaylistError("entries must be a list")
    if not body["entries"]:
        raise PlaylistError("no songs to add")
    if len(body["entries"]) > MAX_ENTRIES:
        raise PlaylistError("too many songs at once (max %d)" % MAX_ENTRIES)
    return [validate_entry(entry) for entry in body["entries"]]


def validate_settings_input(body):
    """Partial player-settings update; returns only the given fields."""
    if not isinstance(body, dict) or not body:
        raise PlaylistError("no settings given")
    out = {}
    for field in ("autoContinue", "shuffle"):
        if field in body:
            if not isinstance(body[field], bool):
                raise PlaylistError("%s must be true or false" % field)
            out[field] = body[field]
    if "repeat" in body:
        if body["repeat"] not in REPEAT_MODES:
            raise PlaylistError(
                "repeat must be one of: %s" % ", ".join(REPEAT_MODES))
        out["repeat"] = body["repeat"]
    if not out:
        raise PlaylistError("no known settings given")
    return out


class PlaylistManager:
    def __init__(self, data_dir, music_dir):
        self.data_dir = data_dir
        self.music_dir = music_dir
        self.path = os.path.join(data_dir, "web", "playlists.json")
        self._lock = threading.Lock()

    # -- storage -------------------------------------------------------
    def _load(self):
        """Parsed file, or a fresh structure when it does not exist yet.

        A corrupt file raises instead of being treated as empty: the
        next mutation would otherwise overwrite the user's playlists.
        """
        try:
            with open(self.path, encoding="utf8") as handle:
                raw = json.load(handle)
        except FileNotFoundError:
            return {"version": 1, "playlists": [],
                    "settings": dict(DEFAULT_SETTINGS)}
        except (OSError, ValueError):
            raise PlaylistError(
                "playlists file could not be read; it was left untouched",
                500)
        if not isinstance(raw, dict) \
                or not isinstance(raw.get("playlists"), list):
            raise PlaylistError(
                "playlists file could not be read; it was left untouched",
                500)
        settings = dict(DEFAULT_SETTINGS)
        stored = raw.get("settings")
        if isinstance(stored, dict):
            for field in ("autoContinue", "shuffle"):
                if isinstance(stored.get(field), bool):
                    settings[field] = stored[field]
            if stored.get("repeat") in REPEAT_MODES:
                settings["repeat"] = stored["repeat"]
        playlists = []
        for item in raw["playlists"]:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            entries = []
            for entry in item.get("entries") or []:
                try:
                    entries.append(validate_entry(entry))
                except PlaylistError:
                    continue
            playlists.append({
                "id": str(item["id"]),
                "name": str(item.get("name") or "Playlist"),
                "entries": entries,
                "createdAt": item.get("createdAt") or "",
                "updatedAt": item.get("updatedAt") or "",
            })
        return {"version": 1, "playlists": playlists, "settings": settings}

    def _save(self, data):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=1)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.path)

    def _find(self, data, playlist_id):
        for playlist in data["playlists"]:
            if playlist["id"] == playlist_id:
                return playlist
        raise PlaylistError("playlist not found", 404)

    # -- resolution ------------------------------------------------------
    def _resolve(self, playlist, songs_by_key):
        entries = []
        available = 0
        duration = 0.0
        size = 0
        seen_size_keys = set()
        for entry in playlist["entries"]:
            song = songs_by_key.get(entry["key"])
            if song is not None:
                available += 1
                duration += song.get("duration") or 0
                if entry["key"] not in seen_size_keys:
                    seen_size_keys.add(entry["key"])
                    size += song.get("size") or 0
            entries.append({
                "key": entry["key"],
                "title": (song or {}).get("title") or entry["title"]
                         or "Unknown song",
                "artist": (song or {}).get("artist") or entry["artist"],
                "available": song is not None,
                "song": song,
            })
        return {
            "id": playlist["id"],
            "name": playlist["name"],
            "createdAt": playlist["createdAt"],
            "updatedAt": playlist["updatedAt"],
            "entries": entries,
            "songCount": len(entries),
            "availableCount": available,
            "duration": round(duration, 3),
            "size": size,
        }

    def _songs_by_key(self):
        from .library import scan_songs

        songs = scan_songs(self.music_dir, self.data_dir)
        return {
            song["key"]: {k: v for k, v in song.items()
                          if not k.startswith("_")}
            for song in songs
        }

    # -- API -------------------------------------------------------------
    def list_playlists(self):
        with self._lock:
            data = self._load()
        songs_by_key = self._songs_by_key()
        return {
            "playlists": [self._resolve(p, songs_by_key)
                          for p in data["playlists"]],
            "settings": data["settings"],
        }

    def get_settings(self):
        with self._lock:
            return {"settings": self._load()["settings"]}

    def update_settings(self, body):
        changes = validate_settings_input(body)
        with self._lock:
            data = self._load()
            data["settings"].update(changes)
            self._save(data)
            return {"settings": data["settings"]}

    def create(self, body):
        name = validate_name((body or {}).get("name")
                             if isinstance(body, dict) else None)
        with self._lock:
            data = self._load()
            if len(data["playlists"]) >= MAX_PLAYLISTS:
                raise PlaylistError(
                    "too many playlists (max %d)" % MAX_PLAYLISTS)
            playlist = {
                "id": "pl_" + secrets.token_hex(6),
                "name": name,
                "entries": [],
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            data["playlists"].append(playlist)
            self._save(data)
        return {"playlist": self._resolve(playlist, {})}

    def create_with_entries(self, name, entries):
        """Create a playlist with entries in one atomic write
        (PLAN-V2 Phase 4 import). A name that already exists gets a
        " (2)", " (3)", ... suffix instead of failing; the playlist
        stays renameable afterwards."""
        name = validate_name(name)
        entries = [validate_entry(entry) for entry in entries]
        if len(entries) > MAX_ENTRIES:
            raise PlaylistError(
                "playlist is full (max %d songs)" % MAX_ENTRIES)
        with self._lock:
            data = self._load()
            if len(data["playlists"]) >= MAX_PLAYLISTS:
                raise PlaylistError(
                    "too many playlists (max %d)" % MAX_PLAYLISTS)
            taken = {p["name"].casefold() for p in data["playlists"]}
            unique = name
            suffix = 2
            while unique.casefold() in taken:
                tail = " (%d)" % suffix
                unique = name[:MAX_NAME - len(tail)].rstrip() + tail
                suffix += 1
            playlist = {
                "id": "pl_" + secrets.token_hex(6),
                "name": unique,
                "entries": entries,
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            data["playlists"].append(playlist)
            self._save(data)
        return {"playlist": self._resolve(
            playlist, self._songs_by_key())}

    def rename(self, playlist_id, body):
        name = validate_name((body or {}).get("name")
                             if isinstance(body, dict) else None)
        with self._lock:
            data = self._load()
            playlist = self._find(data, playlist_id)
            playlist["name"] = name
            playlist["updatedAt"] = _now()
            self._save(data)
        return {"playlist": self._resolve(playlist, self._songs_by_key())}

    def delete(self, playlist_id):
        """Remove the playlist only; music files are never touched."""
        with self._lock:
            data = self._load()
            playlist = self._find(data, playlist_id)
            data["playlists"] = [p for p in data["playlists"]
                                 if p["id"] != playlist["id"]]
            self._save(data)
        return {"ok": True, "id": playlist_id}

    def add_entries(self, playlist_id, body):
        entries = validate_entries_input(body)
        with self._lock:
            data = self._load()
            playlist = self._find(data, playlist_id)
            if len(playlist["entries"]) + len(entries) > MAX_ENTRIES:
                raise PlaylistError(
                    "playlist is full (max %d songs)" % MAX_ENTRIES)
            playlist["entries"].extend(entries)
            playlist["updatedAt"] = _now()
            self._save(data)
        return {"playlist": self._resolve(playlist, self._songs_by_key()),
                "added": len(entries)}

    def remove_entry(self, playlist_id, index):
        with self._lock:
            data = self._load()
            playlist = self._find(data, playlist_id)
            if not isinstance(index, int) \
                    or not 0 <= index < len(playlist["entries"]):
                raise PlaylistError("song not in playlist", 404)
            playlist["entries"].pop(index)
            playlist["updatedAt"] = _now()
            self._save(data)
        return {"playlist": self._resolve(playlist, self._songs_by_key())}

    def move_entry(self, playlist_id, body):
        if not isinstance(body, dict):
            raise PlaylistError("move needs from and to positions")
        source, target = body.get("from"), body.get("to")
        with self._lock:
            data = self._load()
            playlist = self._find(data, playlist_id)
            count = len(playlist["entries"])
            for value in (source, target):
                if not isinstance(value, int) or isinstance(value, bool) \
                        or not 0 <= value < count:
                    raise PlaylistError("move position out of range")
            entry = playlist["entries"].pop(source)
            playlist["entries"].insert(target, entry)
            playlist["updatedAt"] = _now()
            self._save(data)
        return {"playlist": self._resolve(playlist, self._songs_by_key())}
