// Pure-helper unit tests for offline saving (no new dependencies:
// Node's built-in test runner + type stripping for the .ts import).
// Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBytes,
  friendlySaveError,
  isQuotaError,
  progressPercent,
  savedState,
  sortSavedTracks,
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
