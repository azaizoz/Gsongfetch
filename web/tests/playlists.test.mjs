// Playlist + player pure-helper tests (PLAN-V2 Phase 3). Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  entriesFromAlbum,
  isSnapshotSynced,
  moveItem,
  nextPlaylistAfter,
  playlistDownloadSelection,
  playlistQueue,
  playlistsAfter,
} from "../src/playlistLogic.ts";
import {
  cycleRepeat,
  endDecision,
  shuffleNext,
  shuffleRestart,
} from "../src/playerLogic.ts";

function song(key, title, extra = {}) {
  return {
    key,
    title,
    artist: "Alpha",
    album: "First",
    albumId: "a_first",
    trackId: `t_${key}`,
    streamUrl: `/api/stream/t_${key}`,
    coverUrl: null,
    duration: 200,
    dateAdded: "2026-01-01",
    occurrences: 1,
    albums: [{ id: "a_first", title: "First" }],
    occurrenceTrackIds: [`t_${key}`],
    size: 1000,
    ...extra,
  };
}

function playlist(id, entries) {
  return {
    id,
    name: id,
    createdAt: "",
    updatedAt: "",
    entries,
    songCount: entries.length,
    availableCount: entries.filter((e) => e.available).length,
    duration: 0,
    size: 0,
  };
}

const entry = (key, available = true) => ({
  key,
  title: key,
  artist: "Alpha",
  available,
  song: available ? song(key, key) : null,
});

test("playlistQueue skips unavailable entries and maps positions", () => {
  const list = playlist("p1", [entry("k1"), entry("dz:9", false), entry("k2")]);
  const { album, skipped, queueIndexByEntry } = playlistQueue(list);
  assert.equal(skipped, 1);
  assert.deepEqual(album.tracks.map((t) => t.songKey), ["k1", "k2"]);
  assert.equal(queueIndexByEntry.get(0), 0);
  assert.equal(queueIndexByEntry.has(1), false);
  assert.equal(queueIndexByEntry.get(2), 1);
  assert.equal(album.id, "playlist:p1");
});

test("next playlist in list order, no wrap at the end", () => {
  const lists = [playlist("a", []), playlist("b", []), playlist("c", [])];
  assert.equal(nextPlaylistAfter(lists, "a").id, "b");
  assert.equal(nextPlaylistAfter(lists, "c"), null);
  assert.equal(nextPlaylistAfter(lists, "nope"), null);
  assert.deepEqual(playlistsAfter(lists, "a").map((p) => p.id), ["b", "c"]);
  assert.deepEqual(playlistsAfter(lists, "c"), []);
});

test("moveItem reorders and ignores out-of-range", () => {
  assert.deepEqual(moveItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveItem(["a"], 0, 5), ["a"]);
});

test("entriesFromAlbum keeps album order and song keys", () => {
  const album = {
    tracks: [
      { songKey: "k2", title: "B", artist: "Alpha" },
      { title: "No key", artist: "Alpha" },
      { songKey: "k1", title: "A", artist: "Alpha" },
    ],
  };
  assert.deepEqual(entriesFromAlbum(album).map((e) => e.key), ["k2", "k1"]);
});

test("playlistDownloadSelection dedupes and counts unavailable", () => {
  const list = playlist("p1", [
    entry("k1"),
    entry("k1"), // same song twice in the playlist
    entry("k2"),
    entry("dz:9", false),
  ]);
  const selection = playlistDownloadSelection(
    list,
    new Set(["t_k2"]), // k2 already saved via its album copy
    new Set(),
  );
  assert.deepEqual(selection.songs.map((s) => s.key), ["k1"]);
  assert.equal(selection.count, 1);
  assert.equal(selection.bytes, 1000);
  assert.equal(selection.alreadySaved, 1);
  assert.equal(selection.unavailable, 1);
});

test("isSnapshotSynced compares keys in order", () => {
  const list = playlist("p1", [entry("k1"), entry("k2")]);
  assert.equal(isSnapshotSynced(["k1", "k2"], list), true);
  assert.equal(isSnapshotSynced(["k2", "k1"], list), false);
  assert.equal(isSnapshotSynced(["k1"], list), false);
});

test("shuffleNext never repeats until the cycle is exhausted", () => {
  const played = new Set([0]);
  let current = 0;
  const order = [0];
  for (let i = 0; i < 4; i += 1) {
    const next = shuffleNext(5, current, played, () => 0.42);
    assert.notEqual(next, null);
    assert.equal(played.has(next), false);
    played.add(next);
    order.push(next);
    current = next;
  }
  assert.equal(new Set(order).size, 5);
  assert.equal(shuffleNext(5, current, played), null);
  assert.equal(shuffleNext(1, 0, new Set([0])), null);
});

test("shuffleRestart avoids the song that just finished", () => {
  for (const random of [0, 0.2, 0.5, 0.99]) {
    assert.notEqual(shuffleRestart(4, 1, () => random), 1);
  }
  assert.equal(shuffleRestart(1, 0), 0);
});

test("endDecision: repeat one, advance, repeat queue, continue, stop", () => {
  const base = {
    repeat: "off",
    shuffle: false,
    count: 3,
    index: 0,
    playedCount: 1,
    isPlaylist: true,
    autoContinue: true,
    hasNextPlaylist: true,
  };
  assert.equal(endDecision({ ...base, repeat: "one", index: 2 }), "repeat-one");
  assert.equal(endDecision(base), "advance");
  assert.equal(endDecision({ ...base, index: 2 }), "next-playlist");
  assert.equal(
    endDecision({ ...base, index: 2, autoContinue: false }),
    "stop",
  );
  assert.equal(
    endDecision({ ...base, index: 2, hasNextPlaylist: false }),
    "stop",
  );
  assert.equal(
    endDecision({ ...base, index: 2, repeat: "playlist" }),
    "repeat-queue",
  );
  // Albums do not auto-continue; they stop or repeat the queue.
  assert.equal(
    endDecision({ ...base, index: 2, isPlaylist: false }),
    "stop",
  );
  assert.equal(
    endDecision({ ...base, index: 2, isPlaylist: false, repeat: "playlist" }),
    "repeat-queue",
  );
  // Shuffle advances while unplayed songs remain, even at the last index.
  assert.equal(
    endDecision({ ...base, shuffle: true, index: 2, playedCount: 2 }),
    "advance",
  );
  assert.equal(
    endDecision({ ...base, shuffle: true, index: 2, playedCount: 3 }),
    "next-playlist",
  );
  assert.equal(endDecision({ ...base, count: 0 }), "stop");
});

test("cycleRepeat goes off -> playlist -> one -> off", () => {
  assert.equal(cycleRepeat("off"), "playlist");
  assert.equal(cycleRepeat("playlist"), "one");
  assert.equal(cycleRepeat("one"), "off");
});
