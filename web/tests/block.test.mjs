import assert from "node:assert/strict";
import test from "node:test";
import { blockDetail, blockKey, currentBlock } from "../src/blockLogic.ts";

const block = (over) => ({
  kind: "rate",
  when: "2027-01-01T10:00:00Z",
  retryAt: "2027-01-01T11:00:00Z",
  waiting: false,
  cookiesPath: "/x/data/cookies.txt",
  hasCookies: false,
  ...over,
});

test("the newest block wins; jobs without one are ignored", () => {
  const found = currentBlock([
    { id: "a", block: block() },
    { id: "b", block: null },
    { id: "c", block: block({ when: "2027-01-01T12:00:00Z" }) },
  ]);
  assert.equal(blockKey(found), "c:2027-01-01T12:00:00Z");
  assert.equal(currentBlock([{ id: "b" }]), null);
});

test("a rate limit says when to resume", () => {
  const found = { job: { id: "a" }, block: block() };
  assert.match(blockDetail(found, Date.parse("2027-01-01T10:30:00Z")), /resume after /);
  assert.match(blockDetail(found, Date.parse("2027-01-01T11:30:00Z")), /resume now/);
});

test("a bot check asks for cookies, or fresh ones", () => {
  const at = (hasCookies) =>
    blockDetail({ job: {}, block: block({ kind: "bot", retryAt: null, hasCookies }) }, 0);
  assert.match(at(false), /Add your cookies/);
  assert.match(at(true), /expired/);
});
