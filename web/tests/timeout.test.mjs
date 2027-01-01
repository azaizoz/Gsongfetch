// Bounded-request tests: a server that accepts but never answers must
// not hang the app. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  TimeoutError,
  createTimeout,
  fetchWithTimeout,
  isTimeoutError,
} from "../src/timeout.ts";

test("fetchWithTimeout rejects a never-answering server", async () => {
  const hanging = (input, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () =>
        reject(init.signal.reason),
      );
    });
  const t0 = Date.now();
  await assert.rejects(
    fetchWithTimeout("/api/status", {}, 60, hanging),
    (err) => err instanceof TimeoutError,
  );
  assert.ok(Date.now() - t0 < 1000, "settled near the timeout, not hanging");
});

test("fetchWithTimeout passes through fast answers and real errors", async () => {
  const ok = async () => new Response("{}", { status: 200 });
  const res = await fetchWithTimeout("/x", {}, 1000, ok);
  assert.equal(res.status, 200);
  const boom = async () => {
    throw new TypeError("network down");
  };
  await assert.rejects(fetchWithTimeout("/x", {}, 1000, boom), /network down/);
});

test("createTimeout reset() is stall detection", async () => {
  const timeout = createTimeout(70);
  await new Promise((r) => setTimeout(r, 40));
  timeout.reset(); // bytes arrived: clock restarts
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(timeout.signal.aborted, false);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(timeout.timedOut, true);
  timeout.clear();
});

test("isTimeoutError distinguishes timeout from other failures", () => {
  assert.equal(isTimeoutError(new TimeoutError()), true);
  assert.equal(isTimeoutError(new TypeError("Failed to fetch")), false);
  assert.equal(isTimeoutError(null), false);
});

test("service worker: cache-first navigation, timed network, api untouched", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /CACHE_VERSION = "v12"/);
  // Navigation returns the cached shell before any network answer.
  const nav = sw.slice(sw.indexOf('request.mode === "navigate"'));
  assert.ok(
    nav.indexOf('cache.match("/index.html")') <
      nav.indexOf("fetchWithTimeout(request, 3000)"),
    "cached shell is read before revalidation starts",
  );
  assert.match(nav, /if \(cached\) \{\s*event\.waitUntil\(revalidate\);\s*return cached;/);
  // Every SW network call goes through the timed helper: the only raw
  // fetch( in the file is inside fetchWithTimeout itself.
  const rawFetches = sw.match(/await fetch\(/g) ?? [];
  assert.equal(rawFetches.length, 1);
  // API is never intercepted (page-side timeouts govern it).
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)\) return;/);
});
