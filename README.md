# Crescent University: programme discovery usability test

Two clickable prototypes, one results dashboard and a small local server that saves every session.

| | Address |
|---|---|
| Prototype A, subject-first | http://localhost:3000/subject-first.html |
| Prototype B, level-first | http://localhost:3000/level-first.html |
| Results dashboard | http://localhost:3000/results.html |

This is an internal research prototype. It is not the official website and not built for the public internet.

## Install and start

You need [Node.js](https://nodejs.org) 18 or newer. There are no other dependencies, so there is nothing to install.

```bash
cd crescent-usability-test
npm start
```

Opening the HTML files directly will not work, because nothing could be saved.

Optional settings (macOS and Linux; in PowerShell use `$env:PORT=3001; npm start`):

```bash
PORT=3001 npm start                          # another port
RESEARCHER_PASSCODE="your-code" npm start    # change the dashboard passcode
HOST=0.0.0.0 npm start                       # let phones and tablets on your network connect
```

The default passcode is `crescent-research`. Change it before using `HOST=0.0.0.0`: traffic is not encrypted, so use a network you trust.

## Run a session

1. Open either prototype and enter the participant's name. The ID is optional.
2. Keep the preselected test order. It alternates to stay balanced. The right prototype opens whichever page you started from.
3. The participant reads the consent text, ticks the box and selects **Start test**. Nothing is recorded before that.
4. For each task, the timer starts at **Start task** and stops at **I'm finished** or **I can't find it**.
5. You record the outcome on the next screen. To avoid doing that in front of the participant, choose **Mark later in the dashboard**.
6. After the confidence question, **Continue to the other version** keeps the same session ID.

**Recovering a session.** If the page closes or the server stops, open either prototype on the same device and choose **Resume this session**, or use the resume link in the dashboard. The interrupted task starts again. It is flagged, and its time is left out of averages. If the server drops out mid-task, events wait on the device and are sent when it returns.

## What is recorded

Everything goes to `data/sessions.json` within about a second. Each event has an ID, so a repeat is ignored. Writes replace the file in one step, so a crash cannot leave it half written. Do not edit it while the server is running.

**Observed** (counted directly, or marked by a person)
- Outcome, independent success, confidence, time per task and time before the first selection
- Subject, level and programme selections, filters, section opens, back navigation, restarts, giving up
- Clicks, with a 40-pixel cell rather than an exact position, and clicks that had no effect
- Hovers of 0.2 seconds or more over discovery controls
- Pointer presence as counts per cell, at most four samples a second. No paths are kept.

**Inferred** (an interpretation, labelled as such in the dashboard and CSV)
- *Backtrack:* a return to an earlier screen. In task 3, returning from a programme to the list is not counted, because comparing degrees is the task.
- *Unnecessary clicks:* clicks beyond the shortest route, for completed tasks. One use of a filter and opening Eligibility are not counted against either prototype.
- *Abandoned:* the participant gave up, stopped, or left the task for more than 30 minutes.
- *Expected destination reached:* a system check against `data/tasks.json`. It never overrides your mark.

**Never recorded:** keystrokes, passwords, clipboard contents, or activity outside the prototype.

The prototypes have no search box, because search would bypass both of the structures being compared. "Search and filter usage" therefore means filters only.

## Read the results

Open the dashboard and enter the passcode. It refreshes by itself.

- **Sessions included** switches between all sessions, completed sessions only, and *First prototype each participant saw*. The last one removes the practice effect of doing the same tasks twice.
- Task 4 starts on the same programme page in both prototypes, so it is a control. It says little about discovery order.
- A preliminary recommendation needs 8 completed sessions, at least 3 in each order, and a clear lead on 3 of 4 measures without worse task completion. These are working thresholds, not statistical significance. Change them under `analysis` in `data/tasks.json`.

## Export and reset

- **Tasks CSV:** one row per participant, prototype and task. **Events CSV:** every event. **JSON:** everything, including your notes.
- **Delete this session** (under Participants) removes one person's data, for example if they withdraw.
- **Clear all test data** (under Manage data) asks you to type DELETE. It cannot be undone, so export first.

Exports and `sessions.json` contain names. Store them accordingly.

## Edit the content

| To change | Edit |
|---|---|
| Programmes, subjects and their labels | `data/programmes.json` |
| Task wording, correct answers, thresholds | `data/tasks.json` |
| Headings and what differs between A and B | `FLOWS` in `assets/prototype.js` |

Restart the server afterwards. Do not change these part-way through a study. Both prototypes read the same files, so they cannot drift apart.

## Programme data

91 entries, checked on 28 December 2026: 37 undergraduate from [/ug/](https://crescent.education/ug/), 31 postgraduate from [/pg/](https://crescent.education/pg/), and 23 doctoral disciplines from the [Ph.D. brochure for January 2027](https://crescent.education/wp-content/uploads/2026/11/Ph.D_Admissions-Jan-2027.pdf).

- **Eligibility** is paraphrased. Many entries use a rule the site gives for a whole group, such as all M.Tech. programmes; the prototype says so. Two are "Not verified": B.Sc. (Hons.) Industry Integrated Biotechnology (its page would not load) and MBA – Real Estate Management (its page gives fee bands but no criteria).
- The undergraduate page also carries older 2022 B.Tech. text with a different age limit. The 2027 text is used.
- **School** is "Not verified" for 24 programmes. The listings do not name a School, so one is shown only where another official page supports it. Most were matched by department name on the [Schools page](https://crescent.education/?p=168346); see `school_basis`.
- **Subject** is a provisional category made for this study, not an official one.
- Doctoral names are the brochure's disciplines with "Ph.D. –" added. Where a School lists no discipline, its name is used.
- Spacing in names is normalised ("B. Tech." to "B.Tech.").

Ask Admissions to check the file before showing it to real applicants.

## Files

```text
subject-first.html, level-first.html   the prototypes (identical except for one attribute)
results.html                           the dashboard
server.js, lib/metrics.js              saving, exports, calculations
assets/                                shared styles, scripts and fonts
data/programmes.json, data/tasks.json  shared content
data/sessions.json                     recorded sessions
test/api.test.js                       run with: npm test
```

Source Serif 4 and Public Sans are bundled under the SIL Open Font License.
