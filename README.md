# CadenceLock (Lite): Keystroke Rhythm Authenticator

Unlock with *how* you type, not just *what* you type. Pure Vanilla HTML, CSS and JavaScript. No frameworks, no libraries.

**Live demo:** https://scriptwars-task-01-cadence-lock.vercel.app/
**Repo:** https://github.com/harshanallamilli-builds/scriptwars-task-01-cadence-lock

## Screenshots / recording


![Enrollment](screenshots/enroll.png)
![Unlocked](screenshots/unlocked.png)
![Denied](screenshots/denied.png) 

## Features

- Enroll a passphrase 3 times; the average gap between keys is saved in `localStorage`.
- Unlock mode compares a live attempt to the saved rhythm, with a tolerance slider.
- Live cadence bar: expected vs. actual gap for every character pair.
- Input hygiene: paste/drop/cut/copy blocked, `event.repeat` ignored, Backspace handled.
- Numeric similarity percentage with accessible unlocked/denied feedback (`<output aria-live>`).
- Optional: Normalized Rhythm Mode toggle, and a last-5 attempt history.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Semantic structure (`main`, `section`, `form`, `output`) |
| `style.css` | CSS custom properties, responsive layout, bar styling |
| `script.js` | Tracker, scoring, enrollment, unlock, storage |

## How the similarity algorithm works

1. Timestamps come from `performance.now()`, one per typed character. `getIntervals()` turns *n* timestamps into *n - 1* gaps.
2. Enrollment: 3 rounds of the same passphrase. `averageRounds()` averages them gap by gap into the saved profile.
3. For each gap, `gapScore(expected, actual)`:

   ```
   score = max(0, 1 - |actual - expected| / max(expected, 30ms))
   ```

   Exact match gives 1.0. Off by 100% of the expected gap (or more) gives 0.
4. Overall similarity = average of all gap scores x 100.
5. Access is granted when `similarity >= 100 - tolerance`. Tolerance 30% needs 70% similarity.
6. Normalized mode first rescales the attempt so its total time equals the profile's total time (`normalizeTo()`), so a uniformly faster or slower typist still matches. Strict mode compares raw milliseconds.
7. The passphrase text must also match exactly, otherwise access is denied.

## Question 01

> If I type 5 letters, hit Backspace twice, and then hold Shift for a capital letter, how does your keydown handler keep the timestamps synced with the actual text?

`createTracker()` in `script.js` splits the work between two listeners so the `stamps` array always has exactly one entry per character in `input.value`:

- The **`keydown`** listener only *remembers* a time (`pendingTs = performance.now()`), and only for real character keys (`event.key.length === 1` with no Ctrl/Meta/Alt). Repeated keydowns (`event.repeat`) for character keys are `preventDefault()`ed and ignored. Held-down Backspace is allowed so you can delete quickly; the `input` handler pops one stamp per deleted character.
- The **`input`** listener is the one place that changes `stamps`. If the text got shorter it pops stamps until `stamps.length === value.length`; if it got longer it pushes `pendingTs`.

Walkthrough: 5 letters gives 5 stamps. Backspace twice: each fires `input` with a shorter value, so 2 stamps are popped (3 left, matching 3 characters). Holding Shift fires keydown with `event.key === "Shift"` (length 5), which is ignored. Then the capital letter's keydown has `event.key === "A"`, so it is stamped once and pushed in the `input` handler. The 4th stamp is the capital letter, and gaps stay correct. If a user edits mid-word or replaces a selection, the `isAppendOrTrim` check fails, the stamps reset, and the attempt restarts instead of being corrupted.

## Question 02

> If the saved gap between two keys is 200ms and I type it in 300ms, what exact score does your code give me, and what changes when I drag the tolerance slider?

`gapScore(200, 300)` = `1 - |300 - 200| / max(200, 30)` = `1 - 100/200` = **0.5**, so that gap scores 50%. (For a one-gap passphrase the overall similarity is 50.0%. With more gaps it is the average of all gap scores.)

The slider does **not** change that score. It changes the pass mark: `required = 100 - tolerance`. At tolerance 30% you need 70%, so 50% is denied. At 50% tolerance you need 50%, so 50% is granted. Dragging the slider re-judges the last attempt instantly using the same similarity.

## Run locally

Open `index.html` in a browser, or serve the folder:

```bash
npx serve .
```

## Deploy

Drag the folder into Vercel / Netlify / GitHub Pages, or push to GitHub and import the repo.