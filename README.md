# Clinic token & queue board

A free, single-page **token kiosk and now-serving display** for walk-in clinics. The front
desk issues sequential tokens; a second window shows the number being called, in very large
high-contrast type, on a TV or a second monitor in the waiting room — so patients stop
crowding the counter to ask whose turn it is.

No accounts, no install, no build step, no server, and **no network calls at all**: the queue
lives in the browser's own storage, on the clinic's own machine. Part of the **Open MSME**
family of free tools for micro and small businesses in **India and the Philippines**.

**Live tool:** <https://sreenivas-sadhu-prabhakara.github.io/clinic-token-queue-board/>

## What it does

**At the front desk** (`index.html`)

- **Issue next token** — hands out the next number, starting at 1 each clinic day. Patient
  name and mobile are optional and are for the desk only.
- **Print slip** — prints the number in large type with the clinic name, the time issued and
  the patient's position in the queue. Works on a normal printer or a small thermal receipt
  printer; your browser's print dialogue picks the paper.
- **Prepare SMS** — writes the message text and gives you a link that opens it, already typed,
  in the messaging app of the phone or tablet you are holding. **It does not send anything**
  (see *Scope and accuracy* below).
- **Call next patient** — marks whoever was on the board as seen and calls the lowest waiting
  number.
- **Repeat call** — announces the same number again without moving the queue.
- **Not present** — parks the called token and calls the next one. The parked patient keeps
  their number and can be put back **at that number**, so someone who stepped out at 12 is
  called before 20 rather than sent to the back of the queue.
- **Start a new day** — clears the day on purpose (two presses to confirm).

**In the waiting room** (`display.html`)

The token being served, in type sized to the screen, with the next waiting numbers underneath
and a **Full screen** button. It follows the desk the instant a button is pressed.

## Who it's for

Single-doctor and small walk-in clinics in India and the Philippines that run a first-come,
first-served queue from a front desk, have one computer and a spare screen, and do not want
an account, a subscription or an installer.

## The rules it implements

There is **no statute** that governs a clinic token board, so this tool cites none. What it
does guarantee are the queue rules a waiting room actually depends on. Each is enforced in
`assets/queue.js` and covered by a test in `test/queue.test.js`.

| Rule | What it means | Test |
|---|---|---|
| Sequential from 1 | Tokens start at 1 each clinic day and increase by one. | *tokens are issued in sequence from 1* |
| Never duplicated | No two patients can hold the same number, including when two desk windows issue at the same moment. | *two windows issuing at once cannot hand out the same number* |
| Survives a reload | Reloading the page or closing the tab by accident does not restart or lose the sequence. | *a reload mid-session restores the queue exactly* · *a tab closed right after issuing…* |
| Survives a corrupt key | A half-written or hand-edited stored queue is repaired, never replayed as a duplicate number. | *a corrupt or hand-edited key never yields a duplicate* |
| Local day rollover | The day rolls over at **local** midnight (IST / PHT), not UTC, and the next patient gets token 1. | *dayKey uses the LOCAL calendar day* · *the sequence resets to 1 on day rollover* |
| Called in order | `Call next` always takes the lowest waiting number. | *callNext serves in token order* |
| Recall moves nothing | Announcing again does not advance the queue or mark anyone seen. | *recall announces the same token again and moves nothing* |
| Absent keeps the number | A skipped patient rejoins at their own number, ahead of later tokens. | *a returning patient rejoins at their own number* |
| Empty board says so | With nothing called the board shows words, never "0". | *an empty day reads as 'nothing called yet', not token zero* |

Run them with `npm test` (or `node --test`): 31 tests, no dependencies.

## Install and run

Nothing to install. Open `index.html` in a browser, or serve the folder:

```sh
git clone https://github.com/Sreenivas-Sadhu-Prabhakara/clinic-token-queue-board.git
cd clinic-token-queue-board
python3 -m http.server 8257
```

Then open <http://localhost:8257/>, press **Open waiting-room display**, drag that window to
the TV or second monitor and press **Full screen**.

Running the tests needs only Node (18 or newer):

```sh
node --test
```

## Scope and accuracy

**The display must be a second window of the same browser on the same machine.** This tool has
no server and makes no network calls, so a tablet at the desk cannot drive a TV across the room
— those are two separate browsers and they cannot see each other. Connect the TV as a second
screen of the desk machine (HDMI or screen mirroring), or run the desk on the machine the TV is
plugged into. A genuinely separate device would need a server, which this tool deliberately does
not have. Windows of the same browser are kept in step with `BroadcastChannel`, falling back to
the `storage` event.

**"Prepare SMS" prepares, it does not send.** Nothing here can send a message, because nothing
here talks to the network. You get the message text and an `sms:` link that opens your own
phone's messaging app with the text already in it; you press send, from your own number, at
your own carrier's rate. There is no gateway, no API key and no delivery report.

**Where the data lives.** One `localStorage` key in this browser on this machine: a token
number, an optional name and an optional mobile, for the day. Nothing is uploaded, there is no
account, and you can confirm the silence in your browser's network panel. Clearing site data,
or using a private window, clears the queue. **It is not a medical record** and must not be
used as one.

**Accessibility.** The display is built to be read from across a waiting room by people who may
be elderly or low-vision: a fixed dark board with measured contrast — the number at about 18:1,
every label above 7:1 — and type that scales with the screen. "Now serving" and "Waiting" are
distinguished by words and size, never by colour alone. The board announces each change through
an ARIA live region, so a screen reader speaks "Now serving token 7, three patients waiting".
The kiosk is fully keyboard-operable: Tab between controls, Enter or Space to press, Enter in
the name or mobile field to issue.

**What it does not do.** No appointments, no patient records, no billing, no prescriptions, no
consultation notes, no average-wait estimate, no multi-doctor or multi-room queues, no calling
by name, no audio chime, and no way to reach a device that is not this browser. It is one
counter and one board for one walk-in clinic day.

MIT licensed.
