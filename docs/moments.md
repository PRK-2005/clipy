# How Clipy Local picks moments

When a take finishes, Clipy Local picks the moments worth a screenshot and
writes them into `recording.arec`, each with a frame from the video and a
one-line reason. This guide explains, in plain words, what makes something a
moment, so you can record in a way that gets the screenshots you want.

Two things to know first:

- **The rules always run, on your computer.** They read the interaction
  sidecar (`recording.cursor.json`: pointer moves, clicks, keys, the pen
  overlay) and need no network, no account and no model.
- **A model is optional.** If you set a model provider, it reads the
  transcript and a summary of your clicks and pointer, and points out the
  moments you *talked about* ("this button", "it breaks here"). Video, audio
  and screenshots are never sent. The model only names moments; the rules
  below still decide where each one is framed.

The desktop app runs these rules in Rust
([`clipy-local-moments`](../desktop/src-tauri/crates/clipy-local-moments/README.md)).
The TypeScript package [`@clipy/moments`](../packages/moments) implements the
same rules, and golden tests hold the two to the same output. Every number
below has the same value in both.

## The quick version

| You do this | You get | Screenshot taken |
|---|---|---|
| Hold **Control** for a moment (Flare) | a `flare` moment | 120 ms before you let go, while the highlight is still on screen |
| Draw with the pen overlay | a `draw` moment | when the drawing is finished |
| Click something nobody talked about | a `click` moment (at most 8) | at the click |
| Rest the pointer on something for 2 s or more | a `hover` moment (at most 6) | where the pointer settled |
| Say "look at this" with a model set up | a moment named after what it lands on: `fused` (a click), `flare`, `draw` or `hover`, or `spoken` if nothing is nearby | at that click, highlight, drawing or rest; at the cue itself for `spoken` |

Highlights and drawings are the strongest signal: you made them on purpose,
so they are kept ahead of clicks and rests and have a budget of their own.

## The rules

### Hold-Control highlights (Flare)

Press and hold either **Control** key, then let go. Clipy treats it as a
highlight when:

- the hold lasts longer than the **120 ms** grace period (the highlight
  starts counting 120 ms after the key goes down), and
- you press **no other key** during the hold. Control + C is a shortcut, not
  a highlight. Other modifier keys, such as Shift, Option or Alt, Command and
  Caps Lock, don't cancel it.

On its own, a highlight must last at least **400 ms** (after the grace) to
become a moment; anything shorter is treated as a stray tap. The frame is
taken **120 ms before you let go**, so the screenshot shows the highlight
while it is still painted, at the pointer position at that instant.

Up to **30** highlights become moments on their own, longest first.

### Pen drawings

Strokes you draw while the pen overlay is switched on by hand become
drawings. Each stroke runs from a primary-button press to its release. Strokes
that start within **2.5 s** (2500 ms) of the previous one ending are one
drawing, so a circle plus an arrow drawn together is one moment, not two.

The moment is placed at the centre of the drawing's bounding box, and the
frame is taken when the last stroke ends, so the whole drawing is visible.
A pen session that overlaps a Control highlight is the highlight, not a
drawing.

Drawings get what is left of the same budget of **30** once highlight
moments, including any a spoken cue landed on, have taken theirs.

### Click clusters

Several clicks on the same thing count once. A click joins the cluster
before it when all of these hold:

- it comes within **1.5 s** (1500 ms) of the cluster's first click,
- it lands within **28 px** of that first click, and
- it is on the same accessibility element (same label), when both clicks
  have one.

Each cluster carries the label of the element you clicked, taken from the
accessibility element recorded within **50 ms** of the click. Whitespace is
collapsed and the label is cut to **80** characters. A cluster of three
clicks on *Save* becomes `Clicks 'Save' 3 times`. A click with no label
becomes `Clicks here`.

At most **8** clicks become moments on their own. The most-clicked clusters
win, then the earliest. When the recorded area is known, a click outside it
gets no moment, but it is dropped only after the 8 are chosen, so it can
still use up one of them. When the recorded area isn't known, every click
counts.

### Pointer rests

A rest is a stretch where the pointer stays within **28 px** of where it
stopped for at least **900 ms**. Short rests are only evidence: they help
place a spoken cue (see below) and are summarised for the model.

To become a moment *on its own*, a rest must last at least **2 s**
(2000 ms). At most **6** rests become moments, longest first. The frame is
the last position of the rest, where the pointer settled.

### What doesn't become a moment

Scrolling and typing never become moments by themselves. Scrolls are grouped
into bursts (gaps of up to 900 ms) and key presses into bursts (gaps of up to
1 s) only to describe the recording to a model.

### Avoiding duplicates

Moments are added in this order: spoken cues first, then highlights,
drawings, clicks and rests. A click, highlight, drawing or rest that a
spoken cue already landed on isn't added again. Beyond that:

- a highlight is skipped if a spoken cue sits within **2 s** (2000 ms) of
  its start;
- a drawing is skipped if a spoken cue or a highlight sits within 2 s of its
  start;
- a click is never skipped for being close to another moment;
- a rest is skipped if any moment sits within 2 s of its start, or anywhere
  between 2 s before it starts and 2 s after it ends.

Finally, a plan keeps one moment per timestamp and at most **96** moments.

## What a model adds: spoken cues

With a model provider set and a non-empty transcript, the model reads what
you said, plus a compact summary of your clicks, rests, highlights and
drawings, and returns up to **30** spoken cues: an instant and a one-line
reason. Each cue is then anchored to what your hands were doing, looking
from **3 s before** to **5 s after** the cue. The first match wins:

1. **A click in that window** gives a `fused` moment, framed at the click,
   with `, clicked 'Save'` added to the reason. Each click is used once. Any
   click up to 5 s after a cue beats any click before it, since people
   usually say "click this" and then click. Clicks and cues are paired
   closest first across the whole recording.
2. **Otherwise, a highlight** gives a `flare` moment, framed 120 ms before
   the nearest highlight's release.
3. **Otherwise, a drawing** gives a `draw` moment, framed when the nearest
   drawing ends.
4. **Otherwise, a pointer rest** (of any length, 900 ms or more) in the
   window gives a `hover` moment, framed where the pointer settled. If there
   is no rest, Clipy uses a pointer sample within **600 ms** of the cue,
   but only if the pointer was moving at **180 px/s** or slower (measured
   over 250 ms either side): a pointer in flight isn't pointing at anything.
   That also gives a `hover` moment, framed at the cue.
5. **Otherwise**, the cue stays a plain `spoken` moment, framed at the cue,
   with no pointer position.

So in the AREC, a cue you made while holding Control shows as a Flare
highlight with the model's reason, not as a spoken reference.

Cues share a budget of 30 with the clicks and rests that become moments on
their own: standalone clicks and rests only fill what the cues leave, so a
take with many cues has fewer of them. Cues that land on a highlight or a
drawing don't use up that budget.

If no model is set, the model fails, or there is no transcript, you still
get every rule-based moment above. The AREC says why spoken references are
missing.

### Reasons

Rule-based reasons quote what you were saying, so the screenshot has context:
the transcript within **8 s** of the moment, cut to **110** characters with
`…`, as in `, while saying: "…"`. With no speech nearby the reason ends with
`(no narration at this moment)`. Rule-based and `fused` reasons are cut to
220 characters. A model's reason used as is can be up to 1000. (Characters
here are UTF-16 code units, so an emoji counts as two.)

## Extra steps in the desktop app

After the plan, the desktop app does three more things:

- **Gesture guarantee.** It re-reads the full interaction sidecar and adds
  any highlight or drawing that no frame shows yet, still within the budget
  of 30. These moments have no pointer position, quote speech as
  ` — while saying: "…"`, and end with `added on this Mac from the
  interaction sidecar` (or `PC`). In `frames.json` that ending is in square
  brackets; `recording.arec` drops the brackets.
- **Narration marks.** Notes an agent added while recording become
  `narration` moments, framed at the mark.
- **Overview samples.** If moment selection failed or found nothing, it adds
  frames at the start, the middle and near the end, labelled as overview
  samples and not as key moments.

## What it looks like in the AREC

Each moment is a section under **Important moments and screenshots**, with
its frame in `frames/`. This one is the highlight from the `flare-sample`
golden case: a highlight of about 2.5 s made while talking about a build
log.

```markdown
### 00:00:20.223

- Moment: 20223 ms; frame requested at 22633 ms; extracted frame: 00:00:22.620 (22620 ms).
- Evidence: Flare highlight (hold-Control gesture); frame taken at the end of the sweep
- Pointer at frame (normalized capture space): x=0.2427, y=0.4796
- Reason (recording evidence): Highlights this spot with Flare for 2.5s, while saying: "at the same step every single time I run it it fails here let me open the build log and look this is the line …"

![Screenshot at 00:00:22.620](frames/000000020223.jpg)
```

The heading and **Moment** are when the highlight started. The frame is
requested 120 ms before it ended. The video decoder returns the nearest
frame it has, here 13 ms earlier (the same values the desktop app's own
test for this section uses). `x` and `y` are the pointer at the requested
instant, from 0 to 1 across and down the recorded area. The same moments are
listed in `frames.json` for tools, with `source` set to `flare`, `draw`,
`click`, `hover`, `fused`, `spoken` or `narration`.

## Where the numbers live

Each threshold has the same value, and mostly the same name, in the Rust
crate and the generated TypeScript. If you change one, change both and
refresh the golden files (see the crate README).

| Rule | Value | Rust | TypeScript |
|---|---|---|---|
| Click cluster gap | 1500 ms | `CLICK_CLUSTER_GAP_MS`, `evidence.rs` | `CLICK_CLUSTER_GAP_MS`, `keyMomentsCursorContext.ts` |
| Click cluster radius | 28 px | `CLICK_CLUSTER_RADIUS_PX`, `evidence.rs` | `CLICK_CLUSTER_RADIUS_PX`, `keyMomentsCursorContext.ts` |
| Click label match window | 50 ms | `click_label_at`, `evidence.rs` | `clickLabelAt`, `keyMomentsCursorContext.ts` |
| Click label length | 80 | `parse_click_elements`, `evidence.rs` | `parseClickElements`, `keyMomentsCursorContext.ts` |
| Rest radius | 28 px | `HOVER_RADIUS_PX`, `evidence.rs` | `HOVER_RADIUS_PX`, `keyMomentsCursorContext.ts` |
| Shortest rest | 900 ms | `HOVER_MIN_MS`, `evidence.rs` | `HOVER_MIN_MS`, `keyMomentsCursorContext.ts` |
| Shortest standalone rest | 2000 ms | `STANDALONE_HOVER_MIN_MS`, `fusion.rs` | `STANDALONE_HOVER_MIN_MS`, `keyMomentsFusion.ts` |
| Flare grace | 120 ms | `FLARE_GRACE_MS`, `evidence.rs` | `FLARE_GRACE_MS`, `keyMomentsCursorContext.ts` |
| Shortest standalone flare | 400 ms | `STANDALONE_FLARE_MIN_MS`, `fusion.rs` | `STANDALONE_FLARE_MIN_MS`, `keyMomentsFusion.ts` |
| Flare frame lead | 120 ms | `FLARE_TRAIL_LEAD_MS`, `fusion.rs` | `FLARE_TRAIL_LEAD_MS`, `keyMomentsFusion.ts` |
| Drawing stroke gap | 2500 ms | `DRAW_CLUSTER_GAP_MS`, `fusion.rs` | `DRAW_CLUSTER_GAP_MS`, `keyMomentsFusion.ts` |
| Scroll burst gap | 900 ms | `SCROLL_CLUSTER_GAP_MS`, `evidence.rs` | `SCROLL_CLUSTER_GAP_MS`, `keyMomentsCursorContext.ts` |
| Key burst gap | 1000 ms | `KEY_CLUSTER_GAP_MS`, `evidence.rs` | `KEY_CLUSTER_GAP_MS`, `keyMomentsCursorContext.ts` |
| Cue window before / after | 3000 / 5000 ms | `FUSE_BEFORE_MS`, `FUSE_AFTER_MS`, `fusion.rs` | `FUSE_BEFORE_MS`, `FUSE_AFTER_MS`, `keyMomentsFusion.ts` |
| Pointer sample for a cue | 600 ms | `FALLBACK_MAX_SAMPLE_GAP_MS`, `fusion.rs` | `FALLBACK_MAX_SAMPLE_GAP_MS`, `keyMomentsFusion.ts` |
| Pointer "in flight" above | 180 px/s | `MID_FLIGHT_MAX_SPEED_PX_S`, `fusion.rs` | `MID_FLIGHT_MAX_SPEED_PX_S`, `keyMomentsFusion.ts` |
| Pointer speed window | 250 ms | `cursor_speed_at`, `evidence.rs` | `cursorSpeedAt`, `keyMomentsCursorContext.ts` |
| Already covered within | 2000 ms | `INTERACTION_DEDUPE_MS`, `fusion.rs` | `INTERACTION_DEDUPE_MS`, `keyMomentsFusion.ts` |
| Standalone clicks | 8 | `MAX_STANDALONE_CLICKS`, `fusion.rs` | `MAX_STANDALONE_CLICKS`, `keyMomentsFusion.ts` |
| Standalone rests | 6 | `MAX_STANDALONE_HOVERS`, `fusion.rs` | `MAX_STANDALONE_HOVERS`, `keyMomentsFusion.ts` |
| Narration window | 8000 ms | `narration_around`, `fusion.rs` | `narrationAround`, `keyMomentsFusion.ts` |
| Narration quote length | 110 | `saying_suffix`, `fusion.rs` | `sayingSuffix`, `keyMomentsFusion.ts` |
| Reason length | 220 | `fuse`, `fusion.rs` | `fuseMoments`, `keyMomentsFusion.ts` |
| Spoken cues (shared with clicks and rests) | 30 | `SPOKEN_MOMENTS_MAX`, `plan.rs` | `LOCAL_SPOKEN_MOMENTS_MAX`, `localMomentPlan.ts` |
| Highlights and drawings | 30 | `GESTURE_MOMENTS_MAX`, `plan.rs` | `LOCAL_GESTURE_MOMENTS_MAX`, `localMomentPlan.ts` |
| Moments per plan | 96 | `PLAN_MOMENTS_MAX`, `plan.rs` | `LOCAL_V2_MOMENTS_MAX`, `localMomentPlan.ts` |

Rust files are in `desktop/src-tauri/crates/clipy-local-moments/src/`;
TypeScript files are in `packages/moments/src/generated/`. The desktop app
always uses the values above. The TypeScript package reads a few
`KEY_MOMENTS_*` environment variables, which change some of them in any
program that uses it with those variables set.
