# Planning a Hunk release video

Use this before capturing a release promo and again when reviewing the cut. The
launch-video skill owns the rendering recipe; the release skill owns publication.
Reuse the visual style, not the previous release's feature list, timing or claims.

## Decide what the viewer should remember

Read the highlights, changelog and relevant docs for the target build. Ask where
this will play, who it should reach, and what the viewer should try next. Write
one sentence in the viewer's language, for example: “I can now compare two
commits without leaving the review.” If the release has several unrelated wins,
give each its own short promise instead of inventing a connection.

Choose a structure based on what there is to demonstrate:

- **One big change:** follow one task from the familiar starting point to the
  new result. Spend the time on the payoff, not a countdown of minor changes.
- **Related improvements:** follow a realistic workflow. For example, find a
  revision, narrow the diff, then leave feedback. Carry the same file and edit
  across cuts so viewers can tell what changed.
- **Independent features:** lead with the strongest visible result. Give each
  feature a self-contained demonstration and use short transitions when the
  task changes. Combine small improvements in a montage only if each is legible.
- **Reliability or performance:** recreate the condition that matters. For
  recovery, interrupt an isolated session and show the same note and selection
  afterward. For speed, show representative work at real speed. If the benefit
  can't be shown honestly, leave it in the release notes.

Treat chapter counts and runtime targets as planning defaults, not quotas. Cut
weaker claims before speeding up the useful ones. Include a fix if it changes a
workflow substantially; don't describe it as a new capability.

## Write the shot list before recording

For each beat, fill in this line and review the proposed order with the user:

```text
Viewer benefit | starting state → action → visible result | capture needed | cue/copy | hold | qualification
```

- **Open with the point.** Establish Hunk and the change in a few seconds. A
  familiar phrase that changes one word can explain a shift in scope. Go straight
  to the demonstration if the action explains it better. Keep badges secondary;
  verify any numbers, version and release channel before using them.
- **Show cause and effect.** Give the viewer a moment to see the original state,
  show the actual input, then hold the result. For a handoff, show the save or
  trigger _before_ the receiving side changes. An animated cue may connect the
  two real states, never substitute for the result.
- **Make scope clear.** If multiple modes, providers or environments matter,
  establish shared behavior first, then label what is specific to one. Show a
  shared shortcut once, centered between paired views, with the key and action.
  Don't repeat an action just to reset the scene; reset off camera.
- **Close with one next step.** Choose the site, a verified command or another
  relevant action. Make commands look runnable with a prompt, cursor and compact
  terminal. Hold long enough to read or copy. Keep credits separate and confirm
  the wording and order; don't carry forward old milestones or partner claims.

## Capture evidence, then direct attention

Build a small, plausible fixture with short filenames, readable edits and a
recognizable detail the viewer can track. Use a separate large fixture only
when scale matters. Run the target build in a disposable workspace with isolated
config, state and services. Never restart a user's terminal or daemon for a shot.
Keep private paths, credentials, session URLs and unrelated work out of frame.

Capture real product states on the relevant surface: PTY frames for terminal
work, actual rendered UI for graphical workflows, real integration behavior for
cross-tool claims. Check the result before recording transitions. If a required
environment is unavailable, propose a narrower demonstration rather than staging
success. Label a time compression; accelerated footage demonstrates **scale**, not
latency. Use a reproducible measurement for any quantitative speed claim.

- Start with the whole working view. Keep enough navigation and surrounding code
  to orient the viewer. Use natural window proportions and restrained chrome. A
  small shell can expand into the app rather than showing a nearly empty screen.
- Keep the camera still when the UI moves. Direct attention with one short label
  beside its target, an arrow or a highlight. Zoom only if the detail fails the
  half-size readability check. Avoid covering the control or its result.
- Show how to open a control once. For subsequent variants, cut directly between
  results with matching framing. Let the last state settle before changing tasks.
- Design for muted playback. If using approved music or narration, time the edit
  to it without shortening reading holds. Keep input sounds subtle and aligned
  with real actions. Recheck sync and the ending after trims or reordering.

## Review in small passes

1. Preview the riskiest interaction and representative stills before a full
   encode. Check the start, midpoint and end of transitions at feed size.
2. Watch the draft muted, without pausing. Can a newcomer name the action, see
   its result and tell where it works? Remove redundant copy and repeated demos.
   Then listen for audio drift, clipped ends and abrupt loops if applicable.
3. Keep named source captures and versioned drafts in the ignored work directory.
   Share a private preview with timestamps for changed scenes. Verify the file
   is accessible to its intended recipient. A draft approval isn't permission
   to publish. Recheck release claims against the final build before handoff.
