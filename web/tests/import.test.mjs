// YouTube playlist import pure-helper tests (PLAN-V2 Phase 4).
// Run: npm test
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSelections,
  choiceReady,
  defaultChoices,
  importCounts,
  reasonLabel,
  statusLabel,
} from "../src/importLogic.ts";

const candidate = (dzId) => ({
  dzId,
  title: `Song ${dzId}`,
  artist: "Alpha",
  album: "First",
  duration: 200,
  coverUrl: null,
  alreadyQueued: false,
});

const entries = [
  { index: 0, title: "Owned", artist: "Alpha", duration: 200,
    status: "owned", reason: null, match: null, candidates: [],
    ownedAlbum: "First" },
  { index: 1, title: "Matched", artist: "Alpha", duration: 200,
    status: "matched", reason: null, match: candidate(102),
    candidates: [], ownedAlbum: null },
  { index: 2, title: "Doubtful", artist: "Alpha", duration: 200,
    status: "doubtful", reason: "duration_off", match: null,
    candidates: [candidate(104), candidate(105)], ownedAlbum: null },
  { index: 3, title: "Missing", artist: "Alpha", duration: 200,
    status: "notfound", reason: "no_match", match: null,
    candidates: [], ownedAlbum: null },
  { index: 4, title: "Matched again", artist: "Alpha", duration: 200,
    status: "matched", reason: null, match: candidate(102),
    candidates: [], ownedAlbum: null },
];

test("doubtful songs start unticked, owned and matched ticked", () => {
  const choices = defaultChoices(entries);
  assert.equal(choices.get(0).checked, true);
  assert.equal(choices.get(1).checked, true);
  assert.equal(choices.get(1).dzId, 102);
  assert.equal(choices.get(2).checked, false);
  assert.equal(choices.get(2).dzId, null);
  assert.equal(choices.get(3).checked, false);
});

test("a ticked doubtful song needs a picked candidate", () => {
  const choices = defaultChoices(entries);
  choices.set(2, { checked: true, dzId: null });
  assert.equal(choiceReady(entries[2], choices.get(2)), false);
  assert.deepEqual(
    buildSelections(entries, choices).map((s) => s.index),
    [0, 1, 4],
  );
  choices.set(2, { checked: true, dzId: 105 });
  assert.equal(choiceReady(entries[2], choices.get(2)), true);
  assert.deepEqual(buildSelections(entries, choices), [
    { index: 0 },
    { index: 1, dzId: 102 },
    { index: 2, dzId: 105 },
    { index: 4, dzId: 102 },
  ]);
});

test("counts: duplicates download once, owned never downloads", () => {
  const choices = defaultChoices(entries);
  assert.deepEqual(importCounts(entries, choices), {
    selected: 3,
    alreadyHave: 1,
    toDownload: 1,
  });
  choices.set(2, { checked: true, dzId: 104 });
  assert.deepEqual(importCounts(entries, choices), {
    selected: 4,
    alreadyHave: 1,
    toDownload: 2,
  });
});

test("status and reason labels are friendly", () => {
  assert.equal(statusLabel("owned"), "Already have");
  assert.equal(statusLabel("matched"), "Matched");
  assert.equal(statusLabel("doubtful"), "Doubtful");
  assert.equal(statusLabel("notfound"), "Not found");
  assert.match(reasonLabel(entries[2]), /Length differs/);
  assert.match(reasonLabel(entries[3]), /No match/);
  assert.equal(reasonLabel(entries[1]), null);
});
