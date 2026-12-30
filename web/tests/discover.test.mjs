// Discover pure-helper tests (PLAN-V2 Phase 6).
// Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  discoverState,
  fetchedLabel,
  suggestionMeta,
  suggestionTotal,
  visibleGroups,
} from "../src/discoverLogic.ts";

const suggestion = (playlistId) => ({
  artist: "Alpha",
  title: `Mix ${playlistId}`,
  playlistId,
  url: `https://www.youtube.com/playlist?list=${playlistId}`,
  count: 12,
  uploader: "Some Channel",
});

const ready = {
  available: true,
  stale: false,
  reason: null,
  fetchedAt: "2026-12-30T10:00:00+00:00",
  artists: ["Alpha", "Beta"],
  groups: [
    { artist: "Alpha", suggestions: [suggestion("PL1"), suggestion("PL2")] },
    { artist: "Beta", suggestions: [] },
    { artist: " ", suggestions: [suggestion("PL3")] },
  ],
  total: 3,
};

test("empty and malformed groups are hidden", () => {
  assert.deepEqual(
    visibleGroups(ready).map((g) => g.artist),
    ["Alpha"],
  );
  assert.equal(suggestionTotal(ready), 2);
  assert.deepEqual(visibleGroups(null), []);
  assert.deepEqual(visibleGroups({ groups: "junk" }), []);
  assert.equal(suggestionTotal(null), 0);
});

test("states: loading, ready, stale, empty reasons, error", () => {
  assert.equal(discoverState(null, true, null), "loading");
  assert.equal(discoverState(ready, false, null), "ready");
  assert.equal(
    discoverState({ ...ready, stale: true }, false, null),
    "stale",
  );
  const empty = { ...ready, groups: [], total: 0, available: false };
  assert.equal(
    discoverState({ ...empty, reason: "no_artists" }, false, null),
    "no-artists",
  );
  assert.equal(
    discoverState({ ...empty, reason: "unavailable" }, false, null),
    "unavailable",
  );
  assert.equal(discoverState(null, false, "boom"), "error");
  // A refresh error keeps ready suggestions on screen.
  assert.equal(discoverState(ready, false, "boom"), "ready");
});

test("suggestion meta only shows what YouTube gave", () => {
  assert.equal(
    suggestionMeta({ count: 12, uploader: "Chan" }),
    "12 songs · Chan",
  );
  assert.equal(suggestionMeta({ count: 1, uploader: null }), "1 song");
  assert.equal(suggestionMeta({ count: null, uploader: "Chan" }), "Chan");
  assert.equal(suggestionMeta({ count: null, uploader: null }), "");
  assert.equal(suggestionMeta({ count: 0, uploader: null }), "");
});

test("fetched label is a human date or empty", () => {
  assert.match(fetchedLabel("2026-12-30T10:00:00+00:00"), /2026/);
  assert.equal(fetchedLabel(null), "");
  assert.equal(fetchedLabel("not a date"), "");
});
