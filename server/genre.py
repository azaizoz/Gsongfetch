"""The genre of an album, for the player's automatic sound preset.

The file's own genre tag is used when there is one. Otherwise Deezer is
asked once and the answer is kept in ``<data>/genres.json``.
"""
import json
import os
import threading
import urllib.parse

from .jobs import JobError, _deezer_int, _deezer_text

UNKNOWN = {"unknown artist", "unknown album"}


def _same(a, b):
    return " ".join(a.split()).casefold() == " ".join(b.split()).casefold()


class GenreFinder:
    def __init__(self, data_dir, deezer):
        self.path = os.path.join(data_dir, "genres.json")
        self.deezer = deezer
        self.lock = threading.Lock()

    def _load(self):
        try:
            with open(self.path, encoding="utf-8") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def _save(self, key, genre):
        with self.lock:
            data = self._load()
            data[key] = genre
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path + ".tmp", "w", encoding="utf-8") as handle:
                json.dump(data, handle, ensure_ascii=False)
            os.replace(self.path + ".tmp", self.path)

    def _ask(self, artist, album):
        """Genre of the artist's album of that name, else of the first
        album of theirs the search returns; "" when Deezer has none."""
        query = urllib.parse.quote("%s %s" % (artist, album))
        data = self.deezer("search/album?limit=10&q=%s" % query)
        rows = [row for row in data.get("data") or []
                if isinstance(row, dict) and isinstance(row.get("artist"), dict)
                and _same(_deezer_text(row["artist"].get("name")), artist)]
        rows.sort(key=lambda row: not _same(_deezer_text(row.get("title")), album))
        if not rows or not _deezer_int(rows[0].get("id")):
            return ""
        found = self.deezer("album/%d" % rows[0]["id"]).get("genres")
        genres = found.get("data") if isinstance(found, dict) else None
        if isinstance(genres, list) and genres and isinstance(genres[0], dict):
            return _deezer_text(genres[0].get("name"), 100)
        return ""

    def find(self, album):
        """`album` is one entry of scan_library()'s albums."""
        if album["genre"]:
            return album["genre"]
        artist, title = album["albumArtist"], album["title"]
        if artist.casefold() in UNKNOWN or title.casefold() in UNKNOWN:
            return ""
        key = "%s\x1f%s" % (artist.casefold(), title.casefold())
        cached = self._load().get(key)
        if isinstance(cached, str):
            return cached
        try:
            genre = self._ask(artist, title)
        except JobError:
            return ""       # Deezer unreachable: ask again next time
        self._save(key, genre)
        return genre
