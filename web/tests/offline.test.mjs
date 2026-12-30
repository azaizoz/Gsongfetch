// Pure-helper unit tests for offline saving (no new dependencies:
// Node's built-in test runner + type stripping for the .ts import).
// Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBytes,
  friendlySaveError,
  isQuotaError,
  neededKeys,
  progressPercent,
  savedEntryCount,
  savedIdentityKeys,
  savedState,
  sortSavedTracks,
  tracksToPrune,
  unionEntries,
} from "../src/offlineLogic.ts";

test("formatBytes uses real sizes", () => {
  assert.equal(formatBytes(0), "0 MB");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(47 * 1024 * 1024), "47 MB");
  assert.equal(formatBytes(1536 * 1024), "1.5 MB");
});

test("quota errors get a friendly message", () => {
  const quota = new Error("nope");
  quota.name = "QuotaExceededError";
  assert.equal(isQuotaError(quota), true);
  assert.match(friendlySaveError(quota), /out of storage space/);
  assert.equal(isQuotaError(new Error("x")), false);
  assert.match(friendlySaveError(new Error("session expired")), /session expired/);
});

test("savedState distinguishes none/partial/all", () => {
  assert.equal(savedState(0, 11), "none");
  assert.equal(savedState(3, 11), "partial");
  assert.equal(savedState(11, 11), "all");
  assert.equal(savedState(0, 0), "none");
});

test("sortSavedTracks orders by disc then track", () => {
  const tracks = [
    { disc: 2, track: 1, title: "B" },
    { disc: 1, track: 2, title: "A2" },
    { disc: 1, track: 1, title: "A1" },
  ];
  assert.deepEqual(
    sortSavedTracks(tracks).map((t) => t.title),
    ["A1", "A2", "B"],
  );
});

test("progressPercent clamps", () => {
  assert.equal(progressPercent(0, 11), 0);
  assert.equal(progressPercent(11, 11), 100);
  assert.equal(progressPercent(5, 0), 100);
});

const collection = (id, kind, keys) => ({
  id,
  kind,
  title: id,
  entries: keys.map((key) => ({ key, title: key, artist: "A" })),
  songKeys: keys,
  updatedAt: "",
});

test("audio is pruned only when no saved collection needs the song", () => {
  const tracks = [
    { id: "t1", songKey: "k1" },
    { id: "t2", songKey: "k2" },
    { id: "t3", songKey: "k3" },
  ];
  const playlistA = collection("playlist:a", "playlist", ["k1", "k2"]);
  const playlistB = collection("playlist:b", "playlist", ["k2", "k3"]);
  const album = collection("album:x", "album", ["k3"]);
  // k2 is shared by both playlists; k3 by playlist B and the album.
  assert.deepEqual(tracksToPrune(tracks, [playlistA, playlistB, album]), []);
  // Removing playlist A keeps k2 (playlist B needs it), prunes k1.
  assert.deepEqual(
    tracksToPrune(tracks, [playlistB, album]).map((t) => t.id),
    ["t1"],
  );
  // Removing both playlists keeps k3 for the album.
  assert.deepEqual(
    tracksToPrune(tracks, [album]).map((t) => t.id),
    ["t1", "t2"],
  );
  // Nothing saved: everything prunes.
  assert.equal(tracksToPrune(tracks, []).length, 3);
});

test("legacy tracks without a song key count by track id", () => {
  const tracks = [{ id: "t_old" }, { id: "t_new", songKey: "k9" }];
  const legacy = collection("album:old", "album", ["track:t_old"]);
  assert.deepEqual(tracksToPrune(tracks, [legacy]).map((t) => t.id), ["t_new"]);
  assert.deepEqual(
    [...savedIdentityKeys(tracks)].sort(),
    ["k9", "track:t_new", "track:t_old"],
  );
  assert.deepEqual([...neededKeys([legacy])], ["track:t_old"]);
});

test("unionEntries grows a collection without duplicates or reordering", () => {
  const existing = [
    { key: "k1", title: "One", artist: "A" },
    { key: "k2", title: "Two", artist: "A" },
  ];
  const added = [
    { key: "k2", title: "Two", artist: "A" },
    { key: "k3", title: "Three", artist: "A" },
  ];
  assert.deepEqual(
    unionEntries(existing, added).map((e) => e.key),
    ["k1", "k2", "k3"],
  );
});

test("savedEntryCount counts entries actually on the device", () => {
  const list = collection("playlist:a", "playlist", ["k1", "k2", "dz:9"]);
  assert.equal(savedEntryCount(list, new Set(["k1", "k2"])), 2);
  assert.equal(savedEntryCount(list, new Set()), 0);
});
