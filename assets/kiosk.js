/* Front-desk kiosk. All queue arithmetic lives in queue.js; all persistence and
   cross-window sync in store.js. This file only moves values between the two and
   the DOM, and keeps every control reachable from the keyboard. */
(function () {
  "use strict";

  var Q = window.Queue, S = window.Store;
  var el = function (id) { return document.getElementById(id); };

  var ui = {
    banner: el("banner"), live: el("live"), liveline: el("liveline"),
    clinic: el("clinic"), pname: el("pname"), pphone: el("pphone"),
    issue: el("issue"), print: el("print"), sms: el("sms"),
    lastWrap: el("last-wrap"), lastNum: el("last-num"), lastSub: el("last-sub"),
    msgbox: el("msgbox"), msgtext: el("msgtext"), smslink: el("smslink"),
    nomobile: el("nomobile"), copymsg: el("copymsg"),
    serveWrap: el("serve-wrap"), serveK: el("serve-k"), serveNum: el("serve-num"), serveSub: el("serve-sub"),
    next: el("next"), again: el("again"), skipbtn: el("skipbtn"),
    cWait: el("c-wait"), cServed: el("c-served"), cSkip: el("c-skip"), cIssued: el("c-issued"),
    waiting: el("waiting"), waitingEmpty: el("waiting-empty"),
    parked: el("parked"), parkedEmpty: el("parked-empty"),
    display: el("display"), newday: el("newday")
  };

  var state = S.load();
  var settings = S.loadSettings();
  var last = null;          // the token this window issued most recently
  var spokenFor = -1;       // the announce counter we have already voiced

  /* ---------- small helpers ---------- */

  function say(msg) { ui.banner.textContent = msg || ""; ui.banner.classList.toggle("on", !!msg); }

  function plural(n, one, many) { return n === 1 ? one : many; }

  function text(node, s) { if (node.textContent !== s) node.textContent = s; }

  /* ---------- rendering ---------- */

  function renderLast() {
    var t = last && Q.find(state, last.n);
    if (!t) {
      ui.lastWrap.classList.add("empty");
      text(ui.lastNum, "None yet");
      text(ui.lastSub, "Issue a token to start the day.");
      ui.print.disabled = true; ui.sms.disabled = true;
      ui.msgbox.hidden = true;
      return;
    }
    ui.lastWrap.classList.remove("empty");
    text(ui.lastNum, String(t.n));
    var ahead = Q.aheadOf(state, t.n);
    var bits = [];
    if (t.name) bits.push(t.name);
    if (Q.timeOf(t)) bits.push("issued " + Q.timeOf(t));
    if (t.status === "skipped") bits.push("marked absent");
    else if (t.status === "served") bits.push("seen");
    else if (t.n === state.serving) bits.push("with the doctor");
    else if (ahead !== null) bits.push(ahead === 0 ? "next in" : ahead + " " + plural(ahead, "patient", "patients") + " ahead");
    text(ui.lastSub, bits.join(" · "));
    ui.print.disabled = false; ui.sms.disabled = false;
  }

  function renderServing() {
    var cur = Q.servingToken(state);
    var q = Q.queueAhead(state);
    if (cur) {
      ui.serveWrap.classList.remove("empty");
      text(ui.serveK, "Now serving");
      text(ui.serveNum, String(cur.n));
      text(ui.serveSub, (cur.name ? cur.name + " · " : "") +
        (q.length ? "next up: " + q[0].n : "last patient in the queue"));
    } else {
      ui.serveWrap.classList.add("empty");
      text(ui.serveK, q.length ? "Nobody called yet" : "Board is clear");
      text(ui.serveNum, "—");
      text(ui.serveSub, q.length
        ? q.length + " " + plural(q.length, "patient is", "patients are") + " waiting. Press “Call next patient”."
        : "No patient is waiting. Issue a token when the next one arrives.");
    }
    ui.again.disabled = !cur;
    ui.skipbtn.disabled = !cur;
    ui.next.disabled = !cur && q.length === 0;
  }

  function chip(t, withButton) {
    var li = document.createElement("li");
    var num = document.createElement("span");
    num.textContent = t.n;
    li.appendChild(num);
    if (t.name) {
      var who = document.createElement("span");
      who.className = "who"; who.textContent = t.name;
      li.appendChild(who);
    }
    if (withButton) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "mini";
      b.textContent = "Back in queue";
      b.setAttribute("aria-label", "Put token " + t.n + " back in the queue");
      b.addEventListener("click", function () { act(function (s) { return Q.restore(s, t.n); }); });
      li.appendChild(b);
    }
    return li;
  }

  function renderLists() {
    var q = Q.queueAhead(state), p = Q.skipped(state), i;
    ui.waiting.textContent = "";
    for (i = 0; i < q.length; i++) ui.waiting.appendChild(chip(q[i], false));
    ui.waitingEmpty.hidden = q.length > 0;

    ui.parked.textContent = "";
    for (i = 0; i < p.length; i++) ui.parked.appendChild(chip(p[i], true));
    ui.parkedEmpty.hidden = p.length > 0;
  }

  function render() {
    var c = Q.counts(state);
    text(ui.cWait, String(c.waiting));
    text(ui.cServed, String(c.served));
    text(ui.cSkip, String(c.skipped));
    text(ui.cIssued, String(c.issued));
    renderServing();
    renderLists();
    renderLast();

    var line = Q.announcement(state);
    text(ui.liveline, line);
    // Only speak when the board actually moved, not on every re-render.
    if (state.announce !== spokenFor) { spokenFor = state.announce; ui.live.textContent = line; }

    if (last && !Q.find(state, last.n)) {
      say("Token " + last.n + " is no longer in the queue — another window of this browser started a new day. Issue a fresh token for that patient.");
      last = null;
      renderLast();
    }
  }

  /* ---------- acting ---------- */

  // Run a queue operation, report a storage failure honestly, redraw.
  function act(fn) {
    var r = S.mutate(fn);
    state = r.state;
    if (!r.ok) say(r.error); else say("");
    render();
    return r;
  }

  function doIssue() {
    var patient = { name: ui.pname.value, phone: ui.pphone.value };
    var r = act(function (s) { return Q.issue(s, patient, Date.now()); });
    if (!r.ok) return;
    if (r.result && r.result.error) { say(r.result.error); return; }
    last = r.result.token;
    ui.pname.value = ""; ui.pphone.value = "";
    ui.msgbox.hidden = true;
    render();
    ui.live.textContent = "Token " + last.n + " issued.";
    ui.pname.focus();
  }

  /* ---------- slip & SMS ---------- */

  function fillSlip() {
    var lines = Q.slipLines(state, last.n, settings.clinic);
    var t = Q.find(state, last.n);
    el("slip-clinic").textContent = lines[0] || "";
    el("slip-num").textContent = "Token " + last.n;
    el("slip-name").textContent = t.name || "";
    el("slip-time").textContent = Q.timeOf(t) ? "Issued " + Q.timeOf(t) : "";
    var cur = Q.servingToken(state);
    el("slip-serving").textContent = cur ? "Now serving " + cur.n : "Nobody called yet";
    var ahead = Q.aheadOf(state, last.n);
    el("slip-ahead").textContent = ahead === null ? ""
      : ahead === 0 ? "You are next" : ahead + " " + plural(ahead, "patient", "patients") + " ahead of you";
  }

  function showMessage() {
    var msg = Q.smsText(state, last.n, settings.clinic);
    ui.msgtext.textContent = msg;
    ui.msgbox.hidden = false;
    var href = Q.smsHref(last.phone, msg);
    // No usable mobile: say so rather than offer a dead link.
    ui.smslink.hidden = !href;
    ui.nomobile.hidden = !!href;
    if (href) {
      ui.smslink.href = href;
      ui.smslink.textContent = "Open in this device's messaging app (to " + last.phone + ")";
    }
    ui.copymsg.textContent = "Copy text";
    ui.msgbox.scrollIntoView({ block: "nearest" });
  }

  /* ---------- wiring ---------- */

  ui.issue.addEventListener("click", doIssue);

  function enterIssues(ev) { if (ev.key === "Enter") { ev.preventDefault(); doIssue(); } }
  ui.pname.addEventListener("keydown", enterIssues);
  ui.pphone.addEventListener("keydown", enterIssues);

  ui.next.addEventListener("click", function () { act(Q.callNext); });
  ui.again.addEventListener("click", function () { act(Q.recall); });
  ui.skipbtn.addEventListener("click", function () { act(Q.skip); });

  ui.print.addEventListener("click", function () {
    if (!last || !Q.find(state, last.n)) return;
    fillSlip();
    window.print();
  });

  ui.sms.addEventListener("click", function () {
    if (!last || !Q.find(state, last.n)) return;
    showMessage();
  });

  ui.copymsg.addEventListener("click", function () {
    var txt = ui.msgtext.textContent;
    var done = function () { ui.copymsg.textContent = "Copied"; };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { ui.copymsg.textContent = "Select the text above to copy"; });
    } else {
      ui.copymsg.textContent = "Select the text above to copy";
    }
  });

  ui.display.addEventListener("click", function () {
    window.open("display.html", "omsme-clinic-display");
  });

  // Two-step confirm instead of a browser dialog: one keystroke to arm, one to fire,
  // and it reads out loud properly for a screen reader.
  var armed = null;
  ui.newday.addEventListener("click", function () {
    if (!armed) {
      ui.newday.textContent = "Press again to clear today";
      say("Starting a new day clears every token on this machine and sets the next patient back to token 1. Press the button again to confirm, or click anywhere else to cancel.");
      armed = setTimeout(disarm, 8000);
      return;
    }
    disarm();
    last = null; spokenFor = -1;
    act(function (s) { return Q.resetDay(s, S.today()); });
    ui.live.textContent = "New day started. The next token will be 1.";
  });

  function disarm() {
    if (armed) { clearTimeout(armed); armed = null; }
    ui.newday.textContent = "Start a new day";
  }
  document.addEventListener("click", function (ev) { if (ev.target !== ui.newday) disarm(); }, true);

  ui.clinic.addEventListener("input", function () {
    settings.clinic = ui.clinic.value;
    S.saveSettings(settings);
  });

  // Another window of this browser changed the queue.
  S.subscribe(function (s) { state = s; render(); });

  ui.clinic.value = settings.clinic;
  render();
})();
