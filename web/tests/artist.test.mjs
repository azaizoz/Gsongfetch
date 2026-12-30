// Artist discography pure-helper tests (PLAN-V2 Phase 5).
// Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultSelectedIds,
  formatFreeDisk,
  formatSizeMb,
  releaseKindLabel,
  selectionTotals,
} from "../src/artistLogic.ts";
import {
  canCancelJob,
  canPauseJob,
  canResumeJob,
  jobHeading,
  jobSubheading,
} from "../src/addLogic.ts";

const track = (key, status, duration = 200) => ({
  dzId: Number(key.slice(1)),
  title: `Song ${key}`,
  artist: "Alpha",
  duration,
  track: 1,
  disc: 1,
  status,
  key,
});

const release = (dzId, kind, tracks, extra = {}) => ({
  dzId,
  title: `Release ${dzId}`,
  kind,
  defaultSelected: kind === "album" || kind === "ep",
  year: "2001",
  releaseDate: "2001-01-01",
  coverUrl: null,
  trackCount: tracks.length,
  uniqueCount: tracks.length,
  alreadyHave: 0,
  alreadyQueued: 0,
  newCount: tracks.filter((t) => t.status === "new").length,
  estimatedSizeMb: 0,
  unavailable: false,
  tracks,
  ...extra,
});

const preview = (freeDiskBytes = 10 ** 12) => ({
  artist: { dzId: 7, name: "Alpha", pictureUrl: null, albumCount: 5 },
  releases: [
    release(42, "album", [track("k1", "owned"), track("k2", "new", 180)]),
    release(43, "album", [track("k2", "new", 181), track("k3", "new", 170)]),
    release(44, "ep", [track("k4", "new", 160)]),
    release(45, "single", [track("k2", "new", 180), track("k5", "new", 150)]),
    release(46, "compilation", [track("k6", "queued", 140)]),
    release(47, "live", [track("k7", "new", 210)]),
    release(48, "ep", [track("k8", "new", 100)], { unavailable: true }),
  ],
  releaseCount: 7,
  truncated: false,
  freeDiskBytes,
  freeDiskMb: freeDiskBytes / 1_000_000,
  defaultTotals: {
    songs: 0,
    alreadyHave: 0,
    alreadyQueued: 0,
    duplicates: 0,
    estimatedBytes: 0,
    estimatedSizeMb: 0,
  },
  fitsDisk: true,
  warnings: [],
});

test("albums and EPs ticked by default, others not", () => {
  const selected = defaultSelectedIds(preview());
  assert.deepEqual([...selected].sort((a, b) => a - b), [42, 43, 44]);
});

test("totals dedupe across editions and count owned/queued once", () => {
  const totals = selectionTotals(preview(), new Set([42, 43, 44, 45, 46]));
  assert.equal(totals.releases, 5);
  assert.equal(totals.songs, 4); // k2, k3, k4, k5
  assert.equal(totals.alreadyHave, 1);
  assert.equal(totals.alreadyQueued, 1);
  assert.equal(totals.duplicates, 2); // k2 appears in three releases
  const seconds = 180 + 170 + 160 + 150;
  assert.equal(totals.estimatedBytes, seconds * 16 * 1024);
  assert.equal(totals.fitsDisk, true);
  assert.equal(totals.canConfirm, true);
});

test("confirm blocked when estimate exceeds free disk or nothing new", () => {
  const small = selectionTotals(preview(1000), new Set([42]));
  assert.equal(small.fitsDisk, false);
  assert.equal(small.canConfirm, false);
  const none = selectionTotals(preview(), new Set());
  assert.equal(none.songs, 0);
  assert.equal(none.canConfirm, false);
  const unavailableOnly = selectionTotals(preview(), new Set([48]));
  assert.equal(unavailableOnly.songs, 0);
  assert.equal(unavailableOnly.canConfirm, false);
});

test("kind labels and size formatting", () => {
  assert.equal(releaseKindLabel({ kind: "album" }), "Album");
  assert.equal(releaseKindLabel({ kind: "ep" }), "EP");
  assert.equal(releaseKindLabel({ kind: "single" }), "Single");
  assert.equal(releaseKindLabel({ kind: "compilation" }), "Compilation");
  assert.equal(releaseKindLabel({ kind: "live" }), "Live");
  assert.equal(formatSizeMb(0), "0 MB");
  assert.equal(formatSizeMb(180.4), "180 MB");
  assert.equal(formatSizeMb(1500), "1.5 GB");
  assert.equal(formatFreeDisk(2_500_000_000), "2.5 GB");
});

test("artist job controls only in the right states", () => {
  const job = (state, kind = "artist") => ({ kind, state });
  assert.equal(canPauseJob(job("queued")), true);
  assert.equal(canPauseJob(job("running")), true);
  assert.equal(canPauseJob(job("held")), false);
  assert.equal(canPauseJob(job("done")), false);
  assert.equal(canPauseJob(job("queued", "album")), false);
  assert.equal(canResumeJob(job("held")), true);
  assert.equal(canResumeJob(job("queued")), false);
  assert.equal(canCancelJob(job("held")), true);
  assert.equal(canCancelJob(job("paused")), true);
  assert.equal(canCancelJob(job("cancelled")), false);
  assert.equal(canCancelJob(job("done")), false);
  assert.equal(canCancelJob(job("queued", "import")), false);
});

test("artist job heading and subheading", () => {
  const job = {
    kind: "artist",
    title: "Alpha",
    album: "4 release(s)",
    artist: "Alpha",
    year: "",
  };
  assert.equal(jobHeading(job), "Alpha");
  assert.equal(jobSubheading(job), "All songs by this artist");
});
