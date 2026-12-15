"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("../assets/queue.js");

const DAY = "2026-12-15";
const T = (h, m) => new Date(2026, 11, 15, h, m, 0).getTime();

function fresh() { return Q.emptyState(DAY, 0); }

// Issue n tokens in a row, returning the final state.
function issueMany(state, n, at) {
  for (let i = 0; i < n; i++) state = Q.issue(state, {}, at || T(9, i)).state;
  return state;
}

/* ---------------- day key ---------------- */

test("dayKey uses the LOCAL calendar day, not UTC", () => {
  // 00:30 local on 16 Dec is still 15 Dec in UTC for IST/PHT. A UTC-based key would
  // keep yesterday's numbers running into the new clinic morning.
  assert.equal(Q.dayKey(new Date(2026, 11, 16, 0, 30)), "2026-12-16");
  assert.equal(Q.dayKey(new Date(2026, 0, 9, 23, 59)), "2026-01-09");
});

/* ---------------- issuing ---------------- */

test("tokens are issued in sequence from 1, never duplicated", () => {
  let s = fresh();
  const seen = new Set();
  for (let i = 1; i <= 25; i++) {
    const r = Q.issue(s, { name: "P" + i }, T(9, i));
    assert.equal(r.error, null);
    assert.equal(r.token.n, i);
    assert.ok(!seen.has(r.token.n), "duplicate token " + r.token.n);
    seen.add(r.token.n);
    s = r.state;
  }
  assert.equal(s.nextToken, 26);
  assert.equal(Q.counts(s).issued, 25);
});

test("issue does not mutate the state it was given", () => {
  const s = fresh();
  const r = Q.issue(s, { name: "A" }, T(9, 0));
  assert.equal(s.tokens.length, 0);
  assert.equal(s.nextToken, 1);
  assert.equal(r.state.tokens.length, 1);
  assert.ok(r.state.rev > s.rev);
});

test("issue stops at the daily cap instead of looping", () => {
  let s = fresh();
  s.tokens = [];
  for (let i = 1; i <= Q.MAX_TOKENS; i++) s.tokens.push({ n: i, at: 0, status: "served", name: "", phone: "" });
  s.nextToken = Q.MAX_TOKENS + 1;
  const r = Q.issue(s, {}, T(18, 0));
  assert.equal(r.token, null);
  assert.match(r.error, /limit/i);
  assert.equal(r.state, s);
});

/* ---------------- concurrent issue from two windows ---------------- */

test("two windows issuing at once cannot hand out the same number", () => {
  // Both windows read the same base, both compute a token 1. The second write is
  // rejected by commit(), the window re-reads and issues again -> 2, not another 1.
  const base = issueMany(fresh(), 0);
  const a = Q.issue(base, { name: "Window A" }, T(9, 0));
  const b = Q.issue(base, { name: "Window B" }, T(9, 0));
  assert.equal(a.token.n, 1);
  assert.equal(b.token.n, 1, "both windows compute the same number from the same base");

  let stored = Q.commit(base, base, a.state);         // A writes first
  assert.ok(stored, "A's write is safe");
  assert.equal(Q.commit(stored, base, b.state), null, "B's stale write is rejected");

  const bRetry = Q.issue(stored, { name: "Window B" }, T(9, 1)); // B re-reads and retries
  stored = Q.commit(stored, stored, bRetry.state);
  assert.equal(bRetry.token.n, 2);
  assert.deepEqual(stored.tokens.map((t) => t.n), [1, 2]);
  assert.deepEqual(stored.tokens.map((t) => t.name), ["Window A", "Window B"]);
});

test("every write bumps rev so peer windows notice, and rev only climbs", () => {
  let s = fresh();
  const revs = [s.rev];
  s = Q.issue(s, {}, T(9, 0)).state; revs.push(s.rev);
  s = Q.issue(s, {}, T(9, 1)).state; revs.push(s.rev);
  s = Q.callNext(s); revs.push(s.rev);
  s = Q.recall(s); revs.push(s.rev);
  s = Q.skip(s); revs.push(s.rev);
  s = Q.resetDay(s, DAY); revs.push(s.rev);
  s = Q.rollover(s, "2026-12-16"); revs.push(s.rev);
  for (let i = 1; i < revs.length; i++) assert.ok(revs[i] > revs[i - 1], "rev must climb at step " + i);
});

/* ---------------- reload mid-session ---------------- */

test("a reload mid-session restores the queue exactly", () => {
  let s = issueMany(fresh(), 5);
  s = Q.callNext(s);          // serving 1
  s = Q.callNext(s);          // 1 served, serving 2
  const wire = JSON.parse(JSON.stringify(s));           // what localStorage holds
  const back = Q.rollover(Q.normalise(wire, DAY), DAY); // what a reload reads

  assert.equal(back.serving, 2);
  assert.equal(back.nextToken, 6);
  assert.equal(Q.find(back, 1).status, "served");
  assert.deepEqual(Q.queueAhead(back).map((t) => t.n), [3, 4, 5]);
  // The next patient after a reload continues the sequence, never restarts it.
  assert.equal(Q.issue(back, {}, T(10, 0)).token.n, 6);
});

test("a tab closed right after issuing still shows that token after reopening", () => {
  const r = Q.issue(issueMany(fresh(), 3), { name: "Last in" }, T(9, 9));
  const back = Q.normalise(JSON.parse(JSON.stringify(r.state)), DAY);
  assert.equal(Q.find(back, 4).name, "Last in");
  assert.equal(back.nextToken, 5);
});

test("a corrupt or hand-edited key never yields a duplicate or a reused number", () => {
  const broken = {
    schema: 1, day: DAY, nextToken: 2,                 // stored nextToken is behind
    tokens: [
      { n: 3, at: 0, status: "waiting" },
      { n: 3, at: 0, status: "waiting" },               // duplicate
      { n: "x" }, null, { n: 1, status: "nonsense" },
      { n: 2, at: 0, status: "served" }
    ],
    serving: 99,                                        // points at nothing
    announce: -4, rev: 7
  };
  const s = Q.normalise(broken, DAY);
  assert.deepEqual(s.tokens.map((t) => t.n), [1, 2, 3]);
  assert.equal(s.nextToken, 4, "nextToken is pushed past the highest token held");
  assert.equal(s.serving, null);
  assert.equal(Q.find(s, 1).status, "waiting");
  assert.equal(s.announce, 0);
  assert.equal(s.rev, 7);
  assert.equal(Q.issue(s, {}, T(9, 0)).token.n, 4);
});

test("an unreadable key falls back to an empty day instead of throwing", () => {
  for (const junk of [null, undefined, 0, "", "{}", { schema: 99 }, { schema: 1, day: "nope" }]) {
    const s = Q.normalise(junk, DAY);
    assert.equal(s.day, DAY);
    assert.equal(s.nextToken, 1);
    assert.equal(s.tokens.length, 0);
  }
});

/* ---------------- day boundary ---------------- */

test("the sequence resets to 1 on day rollover", () => {
  let s = issueMany(fresh(), 7);
  s = Q.callNext(s);
  const next = Q.rollover(s, "2026-12-16");
  assert.equal(next.day, "2026-12-16");
  assert.equal(next.nextToken, 1);
  assert.equal(next.tokens.length, 0);
  assert.equal(next.serving, null);
  assert.equal(Q.issue(next, {}, T(9, 0)).token.n, 1);
  assert.ok(next.rev > s.rev, "the new day must outrank yesterday or peers ignore it");
});

test("rollover on the same day is a no-op, so it never wipes a live queue", () => {
  const s = Q.callNext(issueMany(fresh(), 3));
  assert.equal(Q.rollover(s, DAY), s, "same object: no write, no reset");
  assert.equal(Q.rollover(s, DAY).serving, 1);
});

test("yesterday's stored queue is replaced, not continued", () => {
  const yesterday = Q.callNext(issueMany(Q.emptyState("2026-12-14", 0), 12));
  const opened = Q.rollover(Q.normalise(JSON.parse(JSON.stringify(yesterday)), DAY), DAY);
  assert.equal(opened.day, DAY);
  assert.equal(Q.issue(opened, {}, T(9, 0)).token.n, 1);
  assert.equal(Q.counts(opened).waiting, 0);
});

/* ---------------- calling, recall, skip ---------------- */

test("callNext serves in token order and marks the finished patient served", () => {
  let s = issueMany(fresh(), 3);
  s = Q.callNext(s);
  assert.equal(s.serving, 1);
  assert.deepEqual(Q.queueAhead(s).map((t) => t.n), [2, 3]);

  s = Q.callNext(s);
  assert.equal(s.serving, 2);
  assert.equal(Q.find(s, 1).status, "served");
  assert.equal(Q.counts(s).served, 1);
});

test("recall announces the same token again and moves nothing", () => {
  let s = Q.callNext(issueMany(fresh(), 3));
  const before = { serving: s.serving, announce: s.announce, waiting: Q.counts(s).waiting };
  const after = Q.recall(s);
  assert.equal(after.serving, before.serving, "recall must not advance the queue");
  assert.equal(after.announce, before.announce + 1, "the display must speak it again");
  assert.equal(Q.counts(after).waiting, before.waiting);
  assert.equal(Q.find(after, 1).status, "waiting", "a recalled patient is not yet served");
});

test("recall with nobody called is a no-op", () => {
  const s = issueMany(fresh(), 2);
  assert.equal(Q.recall(s), s);
  assert.equal(Q.skip(s), s);
});

test("skip parks the called token and calls the next one", () => {
  let s = Q.callNext(issueMany(fresh(), 4));   // serving 1
  s = Q.skip(s);
  assert.equal(s.serving, 2);
  assert.equal(Q.find(s, 1).status, "skipped");
  assert.equal(Q.counts(s).skipped, 1);
  assert.deepEqual(Q.queueAhead(s).map((t) => t.n), [3, 4], "a parked token leaves the queue");
  assert.equal(Q.counts(s).served, 0, "a skipped patient was not seen");
});

test("a returning patient rejoins at their own number, not the back", () => {
  let s = Q.callNext(issueMany(fresh(), 5));   // serving 1
  s = Q.skip(s);                               // 1 parked, serving 2
  s = Q.callNext(s);                           // 2 served, serving 3
  s = Q.restore(s, 1);                         // patient 1 is back
  assert.equal(Q.find(s, 1).status, "waiting");
  assert.deepEqual(Q.queueAhead(s).map((t) => t.n), [1, 4, 5], "1 is called before 4");
  s = Q.callNext(s);
  assert.equal(s.serving, 1);
});

test("restore only touches a parked token", () => {
  const s = Q.callNext(issueMany(fresh(), 3));
  assert.equal(Q.restore(s, 2), s, "a waiting token is already in the queue");
  assert.equal(Q.restore(s, 99), s, "an unknown number changes nothing");
});

test("the board clears when the last patient is done", () => {
  let s = Q.callNext(issueMany(fresh(), 2));   // serving 1
  s = Q.callNext(s);                           // serving 2
  s = Q.callNext(s);                           // 2 served, nobody left
  assert.equal(s.serving, null);
  assert.equal(Q.servingToken(s), null);
  assert.equal(Q.counts(s).served, 2);
  // A patient arriving after the rush still gets the next number and can be called.
  s = Q.issue(s, {}, T(12, 0)).state;
  assert.equal(Q.callNext(s).serving, 3);
});

test("skipping the only patient leaves an empty board, recoverable", () => {
  let s = Q.skip(Q.callNext(issueMany(fresh(), 1)));
  assert.equal(s.serving, null);
  assert.equal(Q.counts(s).skipped, 1);
  s = Q.callNext(Q.restore(s, 1));
  assert.equal(s.serving, 1);
});

/* ---------------- "no tokens yet" display state ---------------- */

test("an empty day reads as 'nothing called yet', not token zero", () => {
  const s = fresh();
  assert.equal(s.serving, null);
  assert.equal(Q.servingToken(s), null);
  assert.deepEqual(Q.queueAhead(s), []);
  assert.deepEqual(Q.counts(s), { issued: 0, waiting: 0, served: 0, skipped: 0 });
  assert.equal(Q.announcement(s), "No token is being called yet.");
  assert.equal(Q.aheadOf(s, 1), null);
});

test("tokens issued but nobody called yet still shows no number on the board", () => {
  const s = issueMany(fresh(), 3);
  assert.equal(Q.servingToken(s), null);
  assert.equal(Q.announcement(s), "No token is being called yet.");
  assert.equal(Q.counts(s).waiting, 3);
});

test("the announcement names the token and the queue, in words", () => {
  let s = Q.callNext(issueMany(fresh(), 3));
  assert.equal(Q.announcement(s), "Now serving token 1. 2 patients waiting.");
  s = Q.callNext(s);
  assert.equal(Q.announcement(s), "Now serving token 2. One patient waiting.");
  s = Q.callNext(s);
  assert.equal(Q.announcement(s), "Now serving token 3. Nobody is waiting.");
});

/* ---------------- position in queue ---------------- */

test("aheadOf counts only the patients called before this one", () => {
  let s = issueMany(fresh(), 4);
  assert.equal(Q.aheadOf(s, 1), 0);
  assert.equal(Q.aheadOf(s, 4), 3);
  s = Q.callNext(s);                       // serving 1
  assert.equal(Q.aheadOf(s, 2), 0, "the next patient has nobody ahead");
  assert.equal(Q.aheadOf(s, 1), null, "the patient being seen is not in the queue");
  s = Q.skip(s);
  assert.equal(Q.aheadOf(s, 1), null, "a parked patient has no position until restored");
});

/* ---------------- phone, SMS text ---------------- */

test("phone input is cleaned, and an unusable one yields no sms link", () => {
  assert.equal(Q.cleanPhone("+91 98765 43210"), "+919876543210");
  assert.equal(Q.cleanPhone("(0917) 555-1234"), "09175551234");
  assert.equal(Q.cleanPhone("  "), "");
  assert.equal(Q.cleanPhone("abc"), "");
  assert.equal(Q.phoneLooksUsable("12345"), false);
  assert.equal(Q.smsHref("123", "hi"), "", "too short to be a number");
  assert.equal(Q.smsHref("", "hi"), "");
});

test("the sms link is prepared for the staff phone, never sent", () => {
  const s = Q.callNext(issueMany(fresh(), 3));
  const text = Q.smsText(s, 3, "Sunrise Clinic");
  assert.equal(text, "Sunrise Clinic: your token is 3. Now serving 1. 1 ahead of you. Please be at the clinic before your number is called.");
  const href = Q.smsHref("+919876543210", text);
  assert.ok(href.startsWith("sms:+919876543210?&body="));
  assert.equal(decodeURIComponent(href.split("?&body=")[1]), text);
});

test("sms text reads sensibly before anyone is called and when you are next", () => {
  const s = issueMany(fresh(), 2);
  assert.equal(Q.smsText(s, 1, ""), "The clinic: your token is 1. You are next. Please be at the clinic before your number is called.");
  const called = Q.callNext(s);
  assert.match(Q.smsText(called, 2, "C"), /Now serving 1\. You are next\./);
  assert.equal(Q.smsText(called, 99, "C"), "", "no text for a token that does not exist");
});

test("the printed slip carries the number, the name and the position", () => {
  const s = Q.callNext(Q.issue(issueMany(fresh(), 2), { name: "R. Mendoza" }, T(9, 30)).state);
  const lines = Q.slipLines(s, 3, "Sunrise Clinic");
  assert.deepEqual(lines, ["Sunrise Clinic", "Token 3", "R. Mendoza", "Issued 9:30 am", "Now serving 1", "1 patient(s) ahead"]);
  assert.deepEqual(Q.slipLines(s, 99, "X"), []);
});

test("names are trimmed and stripped of control characters", () => {
  const r = Q.issue(fresh(), { name: "  A\u0000B\n  ", phone: "x" }, T(9, 0));
  assert.equal(r.token.name, "A B");
  assert.equal(r.token.phone, "");
  const long = Q.issue(fresh(), { name: "x".repeat(200) }, T(9, 0));
  assert.equal(long.token.name.length, 40);
});

/* ---------------- a full clinic morning ---------------- */

test("a full morning: issue, call, recall, skip, restore, reload, close", () => {
  let s = fresh();
  for (let i = 0; i < 6; i++) s = Q.issue(s, { name: "Patient " + (i + 1) }, T(9, i * 5)).state;

  s = Q.callNext(s);                       // 1
  s = Q.recall(s);                         // 1 again, nothing moves
  assert.equal(s.serving, 1);
  s = Q.callNext(s);                       // 1 served, 2
  s = Q.skip(s);                           // 2 parked, 3

  // The receptionist reloads the page here.
  s = Q.rollover(Q.normalise(JSON.parse(JSON.stringify(s)), DAY), DAY);
  assert.equal(s.serving, 3);
  assert.deepEqual(Q.queueAhead(s).map((t) => t.n), [4, 5, 6]);

  s = Q.restore(s, 2);                     // patient 2 is back
  assert.deepEqual(Q.queueAhead(s).map((t) => t.n), [2, 4, 5, 6]);

  for (let i = 0; i < 5; i++) s = Q.callNext(s);   // work through 2,4,5,6 then clear
  assert.equal(s.serving, null);
  assert.deepEqual(Q.counts(s), { issued: 6, waiting: 0, served: 6, skipped: 0 });

  // Numbers were handed out once each, in order, all day.
  assert.deepEqual(s.tokens.map((t) => t.n), [1, 2, 3, 4, 5, 6]);
});
