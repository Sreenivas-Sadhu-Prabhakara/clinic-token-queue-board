/* Clinic token & queue board — pure queue logic. No DOM, no storage, no network.

   Every operation is a pure function from a state to a NEW state, so the same code
   runs in the browser and under `node --test`. State shape:

     { schema, day, nextToken, tokens[], serving, announce, rev }

   - day        local calendar day ("YYYY-MM-DD"); a clinic day is a LOCAL day, never UTC.
   - nextToken  the number the next patient will get. Only ever moves forward within a day.
   - tokens[]   { n, at, status: "waiting"|"served"|"skipped", name, phone }
   - serving    the token number on the display right now, or null.
   - announce   bumped every time the display should re-announce (call next, recall).
   - rev        monotonic revision. Two windows share one localStorage key; a writer
                checks rev before and after writing so a concurrent write is detected
                and retried instead of silently issuing a duplicate token.

   Works as a browser global (window.Queue) and a CommonJS module. */
(function (root) {
  "use strict";

  var SCHEMA = 1;
  var MAX_TOKENS = 2000;      // a one-doctor clinic day; guards a runaway loop/paste
  var NAME_MAX = 40;

  /* ---------- day ---------- */

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // Local calendar day. Using toISOString() here would roll the clinic day over at
  // 05:30 local time in India and 08:00 in the Philippines, mid-consultation.
  function dayKey(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function emptyState(day, rev) {
    return {
      schema: SCHEMA, day: day, nextToken: 1, tokens: [],
      serving: null, announce: 0, rev: rev || 0
    };
  }

  /* ---------- loading & repair ---------- */

  function cleanStatus(s) {
    return (s === "served" || s === "skipped") ? s : "waiting";
  }

  function cleanText(v, max) {
    if (typeof v !== "string") return "";
    return v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  }

  // Accept anything that was in localStorage and return a state we can trust.
  // A half-written or hand-edited key must not take the clinic's queue down.
  function normalise(raw, day) {
    if (!raw || typeof raw !== "object" || raw.schema !== SCHEMA) return emptyState(day, 0);
    var rev = (typeof raw.rev === "number" && raw.rev >= 0) ? Math.floor(raw.rev) : 0;
    if (typeof raw.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.day)) {
      return emptyState(day, rev);
    }

    var seen = {}, tokens = [], i, t;
    var list = Array.isArray(raw.tokens) ? raw.tokens : [];
    for (i = 0; i < list.length && tokens.length < MAX_TOKENS; i++) {
      t = list[i];
      if (!t || typeof t.n !== "number" || !isFinite(t.n) || t.n < 1) continue;
      var n = Math.floor(t.n);
      if (seen[n]) continue;             // a duplicate number is the one bug that matters
      seen[n] = true;
      tokens.push({
        n: n,
        at: (typeof t.at === "number" && isFinite(t.at)) ? t.at : 0,
        status: cleanStatus(t.status),
        name: cleanText(t.name, NAME_MAX),
        phone: cleanPhone(t.phone)
      });
    }
    tokens.sort(function (a, b) { return a.n - b.n; });

    // nextToken must be past every token we hold, whatever the stored value said.
    var highest = tokens.length ? tokens[tokens.length - 1].n : 0;
    var next = (typeof raw.nextToken === "number" && isFinite(raw.nextToken))
      ? Math.floor(raw.nextToken) : 1;
    if (next < highest + 1) next = highest + 1;
    if (next < 1) next = 1;

    var serving = (typeof raw.serving === "number" && seen[Math.floor(raw.serving)])
      ? Math.floor(raw.serving) : null;

    return {
      schema: SCHEMA, day: raw.day, nextToken: next, tokens: tokens, serving: serving,
      announce: (typeof raw.announce === "number" && raw.announce >= 0) ? Math.floor(raw.announce) : 0,
      rev: rev
    };
  }

  // Day rollover. Returns the SAME object when nothing changed, so callers can test
  // identity and skip a pointless write. rev keeps climbing across the boundary, or a
  // window still holding yesterday's high rev would ignore the fresh day's writes.
  function rollover(state, day) {
    return state.day === day ? state : emptyState(day, state.rev + 1);
  }

  function clone(state) {
    var tokens = [], i;
    for (i = 0; i < state.tokens.length; i++) {
      tokens.push({
        n: state.tokens[i].n, at: state.tokens[i].at, status: state.tokens[i].status,
        name: state.tokens[i].name, phone: state.tokens[i].phone
      });
    }
    return {
      schema: SCHEMA, day: state.day, nextToken: state.nextToken, tokens: tokens,
      serving: state.serving, announce: state.announce, rev: state.rev + 1
    };
  }

  /* ---------- lookups ---------- */

  function find(state, n) {
    for (var i = 0; i < state.tokens.length; i++) {
      if (state.tokens[i].n === n) return state.tokens[i];
    }
    return null;
  }

  function byStatus(state, status) {
    var out = [];
    for (var i = 0; i < state.tokens.length; i++) {
      if (state.tokens[i].status === status) out.push(state.tokens[i]);
    }
    return out;
  }

  function waiting(state) { return byStatus(state, "waiting"); }
  function skipped(state) { return byStatus(state, "skipped"); }

  // The token on the board, or null when the clinic has not called anyone yet.
  function servingToken(state) {
    return state.serving === null ? null : find(state, state.serving);
  }

  // Patients still to be seen, in token order, excluding whoever is being seen.
  function queueAhead(state) {
    var out = [], w = waiting(state);
    for (var i = 0; i < w.length; i++) {
      if (w[i].n !== state.serving) out.push(w[i]);
    }
    return out;
  }

  function counts(state) {
    return {
      issued: state.tokens.length,
      waiting: queueAhead(state).length,
      served: byStatus(state, "served").length,
      skipped: skipped(state).length
    };
  }

  // How many patients are called before this one. null when the token is not waiting.
  function aheadOf(state, n) {
    var q = queueAhead(state);
    for (var i = 0; i < q.length; i++) { if (q[i].n === n) return i; }
    return null;
  }

  /* ---------- phone ---------- */

  // Keep a single leading +, digits and nothing else. Spaces/dashes/brackets as typed.
  function cleanPhone(v) {
    if (typeof v !== "string") return "";
    var s = v.trim();
    var plus = s.charAt(0) === "+";
    var digits = s.replace(/\D/g, "").slice(0, 15);
    return digits ? (plus ? "+" : "") + digits : "";
  }

  function phoneLooksUsable(phone) {
    return phone.replace(/\D/g, "").length >= 7;
  }

  /* ---------- operations ---------- */

  // Issue the next token. Returns { state, token, error }. On error, state is unchanged.
  function issue(state, patient, nowMs) {
    patient = patient || {};
    if (state.tokens.length >= MAX_TOKENS) {
      return { state: state, token: null, error: "Token limit for one day reached. Start a new day to continue." };
    }
    var next = clone(state);
    var token = {
      n: next.nextToken,
      at: (typeof nowMs === "number" && isFinite(nowMs)) ? nowMs : 0,
      status: "waiting",
      name: cleanText(patient.name, NAME_MAX),
      phone: cleanPhone(patient.phone)
    };
    next.tokens.push(token);
    next.nextToken = token.n + 1;
    return { state: next, token: token, error: null };
  }

  // Finish whoever is being seen and call the lowest waiting token.
  // With nobody waiting the board clears: serving goes back to null.
  function callNext(state) {
    var q = queueAhead(state);
    var next = clone(state), cur = next.serving === null ? null : find(next, next.serving);
    if (cur && cur.status === "waiting") cur.status = "served";
    next.serving = q.length ? q[0].n : null;
    next.announce = next.announce + 1;
    return next;
  }

  // Say the same number again — the patient did not hear it. Nothing else moves.
  function recall(state) {
    if (state.serving === null) return state;
    var next = clone(state);
    next.announce = next.announce + 1;
    return next;
  }

  // The called patient is not in the room: park the token and call the next one.
  // A parked token keeps its number and can be put back with restore().
  function skip(state) {
    if (state.serving === null) return state;
    var q = queueAhead(state);
    var next = clone(state), cur = find(next, next.serving);
    if (cur) cur.status = "skipped";
    next.serving = q.length ? q[0].n : null;
    next.announce = next.announce + 1;
    return next;
  }

  // Patient came back. The token rejoins the queue at its own number, so a patient
  // who stepped out at 12 is called before 20, not sent to the back.
  function restore(state, n) {
    var t = find(state, n);
    if (!t || t.status !== "skipped") return state;
    var next = clone(state);
    find(next, n).status = "waiting";
    return next;
  }

  // Start a fresh day on purpose (first patient of the morning, or a mistaken test run).
  function resetDay(state, day) { return emptyState(day, state.rev + 1); }

  /* ---------- concurrency ---------- */

  // Two windows of the same browser share one key. A writer reads `base`, computes
  // `next`, writes, then re-reads: commit() says whether that write is still safe.
  // null means "someone else wrote first" — re-read and redo the operation, which is
  // what stops two front-desk windows handing out the same number.
  function commit(current, base, next) {
    return (current && base && current.rev === base.rev) ? next : null;
  }

  /* ---------- patient-facing text ---------- */

  function clinicName(name) {
    var c = cleanText(name, NAME_MAX);
    return c || "The clinic";
  }

  function timeOf(token) {
    if (!token.at) return "";
    var d = new Date(token.at);
    var h = d.getHours(), m = pad2(d.getMinutes());
    var ap = h < 12 ? "am" : "pm";
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ":" + m + " " + ap;
  }

  // The message a staff member sends from their OWN phone. This tool never sends it.
  function smsText(state, n, clinic) {
    var t = find(state, n);
    if (!t) return "";
    var ahead = aheadOf(state, n);
    var cur = servingToken(state);
    var parts = [clinicName(clinic) + ": your token is " + n + "."];
    if (cur) parts.push("Now serving " + cur.n + ".");
    if (ahead !== null) {
      parts.push(ahead === 0 ? "You are next." : ahead + " ahead of you.");
    }
    parts.push("Please be at the clinic before your number is called.");
    return parts.join(" ");
  }

  // sms: link for the staff member's own phone to open. The "?&body=" form is the one
  // both iOS and Android accept; a plain "?body=" is ignored by some iOS versions.
  function smsHref(phone, text) {
    var p = cleanPhone(phone);
    if (!p || !phoneLooksUsable(p)) return "";
    return "sms:" + p + "?&body=" + encodeURIComponent(text);
  }

  // Lines for the printed slip handed to the patient.
  function slipLines(state, n, clinic) {
    var t = find(state, n);
    if (!t) return [];
    var ahead = aheadOf(state, n);
    var cur = servingToken(state);
    var lines = [clinicName(clinic), "Token " + n];
    if (t.name) lines.push(t.name);
    if (timeOf(t)) lines.push("Issued " + timeOf(t));
    lines.push(cur ? "Now serving " + cur.n : "Nobody called yet");
    if (ahead !== null) lines.push(ahead === 0 ? "You are next" : ahead + " patient(s) ahead");
    return lines;
  }

  // What a screen reader should speak when the board changes. Spoken, not just coloured.
  function announcement(state) {
    var cur = servingToken(state);
    if (!cur) return "No token is being called yet.";
    var q = queueAhead(state);
    var tail = q.length === 0 ? "Nobody is waiting."
      : q.length === 1 ? "One patient waiting."
        : q.length + " patients waiting.";
    return "Now serving token " + cur.n + ". " + tail;
  }

  var api = {
    SCHEMA: SCHEMA, MAX_TOKENS: MAX_TOKENS,
    dayKey: dayKey, emptyState: emptyState, normalise: normalise, rollover: rollover,
    find: find, waiting: waiting, skipped: skipped, servingToken: servingToken,
    queueAhead: queueAhead, counts: counts, aheadOf: aheadOf,
    cleanPhone: cleanPhone, phoneLooksUsable: phoneLooksUsable,
    issue: issue, callNext: callNext, recall: recall, skip: skip, restore: restore,
    resetDay: resetDay, commit: commit,
    smsText: smsText, smsHref: smsHref, slipLines: slipLines, announcement: announcement,
    timeOf: timeOf
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Queue = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
