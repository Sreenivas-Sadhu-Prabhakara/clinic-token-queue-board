/* The waiting-room board. Read-only: it never changes the queue, it only shows it.
   Kept in step with the front desk by store.js (BroadcastChannel, with the storage
   event as a fallback) — same browser, same machine, as the footer says. */
(function () {
  "use strict";

  var Q = window.Queue, S = window.Store;
  var el = function (id) { return document.getElementById(id); };

  var CHIPS = 6;   // more than this across a room is unreadable anyway

  var ui = {
    clinic: el("clinic"), serving: el("serving"), label: el("serving-label"),
    num: el("serving-num"), note: el("serving-note"),
    chips: el("chips"), chipsEmpty: el("chips-empty"), live: el("live"), full: el("full")
  };

  var spokenFor = -1;
  var flashTimer = null;

  function flash() {
    ui.serving.classList.remove("flash");
    void ui.serving.offsetWidth;            // restart the animation
    ui.serving.classList.add("flash");
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { ui.serving.classList.remove("flash"); }, 1300);
  }

  function render(state, moved) {
    var cur = Q.servingToken(state);
    var q = Q.queueAhead(state);

    if (cur) {
      ui.serving.classList.remove("idle");
      ui.label.textContent = "Now serving";
      ui.num.textContent = String(cur.n);
      ui.note.textContent = q.length === 0
        ? "No one else is waiting."
        : q.length === 1 ? "1 patient waiting · next number " + q[0].n
          : q.length + " patients waiting · next number " + q[0].n;
    } else {
      // Not "0" and not a blank panel: the words say what is happening.
      ui.serving.classList.add("idle");
      ui.label.textContent = "Now serving";
      ui.num.textContent = q.length ? "Waiting for the doctor" : "No token called yet";
      ui.note.textContent = q.length
        ? q.length + (q.length === 1 ? " patient is" : " patients are") + " waiting to be called."
        : "Please take a token at the front desk.";
    }

    ui.chips.textContent = "";
    for (var i = 0; i < q.length && i < CHIPS; i++) {
      var li = document.createElement("li");
      li.textContent = q[i].n;
      ui.chips.appendChild(li);
    }
    if (q.length > CHIPS) {
      var more = document.createElement("li");
      more.className = "more";
      more.textContent = "+" + (q.length - CHIPS) + " more";
      ui.chips.appendChild(more);
    }
    ui.chipsEmpty.hidden = q.length > 0;

    // Speak only when the desk actually called something, not on every redraw.
    if (state.announce !== spokenFor) {
      var first = spokenFor === -1;
      spokenFor = state.announce;
      ui.live.textContent = Q.announcement(state);
      if (!first && moved !== false) flash();
    }
  }

  function refresh(state) {
    var s = state || S.load();
    ui.clinic.textContent = S.loadSettings().clinic || "The clinic";
    render(s, true);
  }

  ui.full.addEventListener("click", function () {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen();
      return;
    }
    var p = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
    if (p && p.catch) p.catch(function () { /* blocked without a gesture, or not supported */ });
  });

  document.addEventListener("fullscreenchange", function () {
    ui.full.textContent = document.fullscreenElement ? "Leave full screen" : "Full screen";
  });

  S.subscribe(refresh);
  refresh(S.load());
})();
