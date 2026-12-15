/* Shared store for the kiosk and the display.

   WHAT THIS CAN AND CANNOT DO — read this before believing the UI.

   The queue lives in this browser's localStorage, which every window, tab and
   window of THE SAME BROWSER ON THE SAME MACHINE can see. Changes are pushed to
   those windows with BroadcastChannel, falling back to the `storage` event on
   browsers without it. There is no server and no network call anywhere in this
   tool, so a tablet at the desk and a TV in the corridor are two different
   browsers and they will NOT see each other. Open the display as a second window
   of the same browser (a second monitor, or the TV as that machine's screen).

   Writing is optimistic: read, compute, check nobody wrote meanwhile, write, then
   read back and confirm our own write marker survived. If either check fails we
   redo the whole operation from the fresh state, which is what stops two front-desk
   windows handing out the same token number.

   Works as a browser global (window.Store) and a CommonJS module (for tests). */
(function (root) {
  "use strict";

  var Q = (typeof module !== "undefined" && module.exports)
    ? require("./queue.js") : root.Queue;

  var KEY = "omsme-clinic-queue-v1";
  var SETTINGS_KEY = "omsme-clinic-settings-v1";
  var CHANNEL = "omsme-clinic-queue";
  var TRIES = 8;

  var bc = null;
  var listeners = [];
  var lastSeen = "";

  function newWid() {
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  /* ---------- raw localStorage ---------- */

  function readRaw() {
    try {
      var s = localStorage.getItem(KEY);
      return s ? JSON.parse(s) : null;
    } catch (e) {
      return null;   // private mode, quota, or a hand-edited key: treat as a fresh day
    }
  }

  function writeRaw(obj) {
    try {
      localStorage.setItem(KEY, JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;  // storage disabled or full
    }
  }

  function today() { return Q.dayKey(new Date()); }

  // The current queue, with the day already rolled over (not yet written).
  function load() {
    return Q.rollover(Q.normalise(readRaw(), today()), today());
  }

  /* ---------- writing ---------- */

  function broadcast(wid) {
    lastSeen = wid;
    if (bc) { try { bc.postMessage(wid); } catch (e) { /* channel closed */ } }
  }

  /* Apply `fn` to the live state and persist the result.
     Returns { state, result, ok, error }. `fn(state)` returns either a new state or
     { state, ... } — anything else it returns comes back untouched in `result`.
     Returning the same object means "nothing to do" and nothing is written. */
  function mutate(fn) {
    var last = null;
    for (var i = 0; i < TRIES; i++) {
      var baseRaw = readRaw();
      var baseWid = baseRaw && baseRaw.wid;
      var base = Q.rollover(Q.normalise(baseRaw, today()), today());

      var out = fn(base);
      var next = (out && out.state) ? out.state : out;
      last = out;
      if (!next || next === base) return { state: base, result: out, ok: true, error: null };

      // Did another window write between our read and this point?
      var pre = readRaw();
      if ((pre && pre.wid) !== baseWid) continue;

      var wid = newWid();
      var payload = JSON.parse(JSON.stringify(next));
      payload.wid = wid;
      if (!writeRaw(payload)) {
        return {
          state: base, result: out, ok: false,
          error: "This browser will not save the queue (private window, or storage is full). Nothing was recorded."
        };
      }

      // Read back: if our marker is gone, a peer clobbered us — redo from its state.
      var post = readRaw();
      if (post && post.wid === wid) {
        broadcast(wid);
        return { state: next, result: out, ok: true, error: null };
      }
    }
    return {
      state: load(), result: last, ok: false,
      error: "Another window kept changing the queue. Nothing was recorded — try again."
    };
  }

  /* ---------- peer notification ---------- */

  function fire() {
    var s = load();
    for (var i = 0; i < listeners.length; i++) listeners[i](s);
  }

  // Call `cb(state)` whenever another window of this browser changes the queue.
  function subscribe(cb) {
    listeners.push(cb);
    if (listeners.length > 1) return;

    if (typeof BroadcastChannel === "function") {
      try {
        bc = new BroadcastChannel(CHANNEL);
        bc.onmessage = function (ev) {
          if (ev.data && ev.data === lastSeen) return;   // our own write, already drawn
          lastSeen = ev.data;
          fire();
        };
      } catch (e) { bc = null; }
    }

    // Fallback (and a belt-and-braces second path): fires in every OTHER tab of this
    // browser on a write, with no BroadcastChannel needed.
    window.addEventListener("storage", function (ev) {
      if (ev.key && ev.key !== KEY && ev.key !== SETTINGS_KEY) return;
      fire();
    });

    // Day rollover while a window sits open overnight, and a cheap self-heal if both
    // notification paths are blocked.
    setInterval(function () {
      var raw = readRaw();
      var wid = raw && raw.wid;
      if (wid !== lastSeen || (raw && raw.day !== today())) { lastSeen = wid; fire(); }
    }, 5000);
  }

  /* ---------- settings (clinic name; local to this browser) ---------- */

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      return { clinic: typeof s.clinic === "string" ? s.clinic.slice(0, 40) : "" };
    } catch (e) { return { clinic: "" }; }
  }

  function saveSettings(s) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ clinic: (s.clinic || "").slice(0, 40) })); } catch (e) { /* ignore */ }
  }

  var api = {
    KEY: KEY, load: load, mutate: mutate, subscribe: subscribe,
    loadSettings: loadSettings, saveSettings: saveSettings, today: today
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Store = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
