// Add screen (album/song) pure-helper tests (PLAN-V2 Phase 2).
import assert from "node:assert/strict";
import test from "node:test";
import {
  canConfirmSongPreview,
  jobHeading,
  jobSubheading,
  songResultLabel,
  songResultState,
} from "../src/addLogic.ts";

test("owned and queued results are not downloadable again", () => {
  assert.equal(
    songResultState({ alreadyOwned: true, alreadyQueued: false }),
    "owned",
  );
  assert.equal(
    songResultState({ alreadyOwned: true, alreadyQueued: true }),
    "owned",
  );
  assert.equal(
    songResultState({ alreadyOwned: false, alreadyQueued: true }),
    "queued",
  );
  assert.equal(
    songResultState({ alreadyOwned: false, alreadyQueued: false }),
    "available",
  );
  assert.equal(songResultLabel("owned"), "Already in your library");
  assert.equal(songResultLabel("queued"), "Already queued");
  assert.equal(songResultLabel("available"), null);
});

test("only a fresh single-song preview can be confirmed", () => {
  assert.equal(
    canConfirmSongPreview({
      trackCount: 1,
      alreadyOwned: 0,
      alreadyQueued: 0,
    }),
    true,
  );
  assert.equal(
    canConfirmSongPreview({
      trackCount: 0,
      alreadyOwned: 1,
      alreadyQueued: 0,
    }),
    false,
  );
  assert.equal(
    canConfirmSongPreview({
      trackCount: 0,
      alreadyOwned: 0,
      alreadyQueued: 1,
    }),
    false,
  );
  assert.equal(canConfirmSongPreview(null), false);
});

test("Downloads names song jobs by song and album jobs by album", () => {
  const song = {
    kind: "song",
    title: "Roygbiv",
    artist: "Boards of Canada",
    album: "Music Has the Right to Children",
    year: "1998",
  };
  assert.equal(jobHeading(song), "Roygbiv");
  assert.equal(
    jobSubheading(song),
    "Boards of Canada · Music Has the Right to Children · 1998",
  );
  const album = {
    kind: "album",
    artist: "Boards of Canada",
    album: "Geogaddi",
    year: "2002",
  };
  assert.equal(jobHeading(album), "Geogaddi");
  assert.equal(jobSubheading(album), "Boards of Canada · 2002");
  // Jobs saved before kinds existed still read as albums.
  const legacy = { artist: "A", album: "Old Album", year: "" };
  assert.equal(jobHeading(legacy), "Old Album");
  assert.equal(jobSubheading(legacy), "A");
});

test("Downloads names import jobs by playlist", () => {
  const job = {
    kind: "import",
    title: "Road Mix",
    artist: "YouTube playlist",
    album: "Road Mix",
    year: "",
  };
  assert.equal(jobHeading(job), "Road Mix");
  assert.equal(jobSubheading(job), "YouTube playlist import");
});
