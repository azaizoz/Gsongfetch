// All music pure-helper tests (PLAN-V2 Phase 1). Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  downloadSelection,
  isSongSaved,
  searchSongs,
  sortSongs,
} from "../src/songsLogic.ts";

function song(key, title, artist, album, dateAdded, extra = {}) {
  return {
    key,
    title,
    artist,
    album,
    albumId: `a_${album}`,
    trackId: `t_${key}`,
    streamUrl: `/api/stream/t_${key}`,
    coverUrl: null,
    duration: 200,
    dateAdded,
    occurrences: 1,
    albums: [{ id: `a_${album}`, title: album }],
    occurrenceTrackIds: [`t_${key}`],
    size: 1000,
    ...extra,
  };
}

const SONGS = [
  song("k1", "Zebra", "Beta", "Second", "2026-02-01T00:00:00+00:00"),
  song("k2", "apple", "Alpha", "First", "2026-01-01T00:00:00+00:00"),
  song("k3", "Mango", "Alpha", "Third", "2026-03-01T00:00:00+00:00"),
];

test("search matches title, artist and album, case-insensitively", () => {
  assert.deepEqual(searchSongs(SONGS, "APP").map((s) => s.key), ["k2"]);
  assert.deepEqual(searchSongs(SONGS, "alpha").map((s) => s.key), ["k2", "k3"]);
  assert.deepEqual(searchSongs(SONGS, "third").map((s) => s.key), ["k3"]);
  assert.deepEqual(searchSongs(SONGS, "  ").map((s) => s.key), ["k1", "k2", "k3"]);
  assert.deepEqual(searchSongs(SONGS, "nope"), []);
});

test("sort by title/artist/album/date, both directions", () => {
  const titles = (list) => list.map((s) => s.title);
  assert.deepEqual(titles(sortSongs(SONGS, "title", "asc")),
    ["apple", "Mango", "Zebra"]);
  assert.deepEqual(titles(sortSongs(SONGS, "title", "desc")),
    ["Zebra", "Mango", "apple"]);
  assert.deepEqual(titles(sortSongs(SONGS, "artist", "asc")),
    ["apple", "Mango", "Zebra"]);
  assert.deepEqual(titles(sortSongs(SONGS, "album", "asc")),
    ["apple", "Zebra", "Mango"]);
  assert.deepEqual(titles(sortSongs(SONGS, "dateAdded", "desc")),
    ["Mango", "Zebra", "apple"]);
  assert.deepEqual(titles(sortSongs(SONGS, "dateAdded", "asc")),
    ["apple", "Zebra", "Mango"]);
  // Input order is not mutated.
  assert.deepEqual(titles(SONGS), ["Zebra", "apple", "Mango"]);
});

test("isSongSaved by song key or by any album copy's track id", () => {
  const dup = song("k9", "Dup", "Alpha", "First", "2026-01-01", {
    occurrences: 2,
    occurrenceTrackIds: ["t_first", "t_second"],
  });
  assert.equal(isSongSaved(dup, new Set(["t_second"]), new Set()), true);
  assert.equal(isSongSaved(dup, new Set(), new Set(["k9"])), true);
  assert.equal(isSongSaved(dup, new Set(["t_other"]), new Set(["k1"])), false);
});

test("downloadSelection counts only songs not yet on the device", () => {
  const songs = [
    song("k1", "A", "Alpha", "First", "2026-01-01", { size: 100 }),
    song("k2", "B", "Alpha", "First", "2026-01-01", {
      size: 200,
      occurrenceTrackIds: ["t_k2", "t_k2_copy"],
    }),
    song("k3", "C", "Alpha", "First", "2026-01-01", { size: 400 }),
  ];
  // k2 saved via its other album copy, k3 saved by song key.
  const selection = downloadSelection(
    songs,
    new Set(["t_k2_copy"]),
    new Set(["k3"]),
  );
  assert.deepEqual(selection.songs.map((s) => s.key), ["k1"]);
  assert.equal(selection.count, 1);
  assert.equal(selection.bytes, 100);
  const all = downloadSelection(songs, new Set(), new Set());
  assert.equal(all.count, 3);
  assert.equal(all.bytes, 700);
});
