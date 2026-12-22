# Bandsearch UI Examples

## Purpose

This file provides practical examples that translate `UI_GUIDELINES.md` into implementation-ready patterns.

## Recommendation Card Example (Desktop)

### Do
- Title is the artist name and visually dominant.
- "Why selected" is concise and specific.
- Country/genres are short metadata lines.
- Connection text references prior bands in plain language.
- Rating stars and Save are always visible, on every screen size; Category/Note are compact actions.
- Tapping a star saves the band with that rating — rating implies saving.
- Saving does not imply rating: Save alone keeps a band unrated, which is a real state.
- Both are reversible on the card: the active star clears the rating, Saved removes the band.
- Saving an earlier Odessa recommendation acts on that card's MusicBrainz ID,
  even when a later turn recommends a different artist named Odessa.
- A repeated recommendation of the same artist shows the existing rating and
  annotations. Its newer explanation never replaces the saved note.
- Saving only a category leaves an untouched suggested note out of preference
  context. Editing or clearing the note records the user's own input.

Example content structure:

- Band: `Fen`
- Why selected: `Strong atmospheric overlap with your recent blackgaze picks.`
- Country/Genres: `UK · Post-black, atmospheric metal`
- Connected to: `Similar mood progression to Alcest and Agalloch.`
- Actions: `★★★☆☆` `Save` `···` `⎘`

### Don't
- Don't put country/genre above "why selected".
- Don't hide all actions behind menus on desktop.
- Don't hide Save or the rating stars on mobile — saving is the core loop, not a secondary action.
- Don't render a control that has no handler behind it.
- Don't write a rating the user did not pick — no silent defaults behind Save.
- Don't show long generic AI paragraphs as rationale text.

## Iconography Example

### Do
- Use a single icon family with consistent stroke style.
- Keep icon sizing on approved steps (e.g. 16/20/24).
- Pair unclear icons with text labels in action-heavy areas.

### Don't
- Don't mix outlined and filled icon sets without purpose.
- Don't use decorative icons where text hierarchy already communicates meaning.
- Don't rely on icon color alone to indicate status.

## Mode Accent Example

### Fresh mode
- Accent `#7aa7d9` on:
  - mode toggle active state (bg `#1c2d42`, text `#7aa7d9`)
  - card left border stripe (`#5b9bd5`)
  - submit button background
  - saved-badge text and selection indicators

### Preference-aware mode
- Accent `#d7a870` on the same roles (bg `#2d2318`, stripe `#c4944a`).
- No full-card color flood; keep editorial restraint.

## Chat Turn Example

### User turn
- User query bubble appears.

### Assistant loading
- Inline assistant loading row appears in timeline, its text following the progress line in UI_GUIDELINES.
- The reply grows in the timeline as an assistant message; cards follow when it is complete.

### Assistant result
- Recommendation cards render below assistant row.
- Meta label reflects mode used.
- Fallback indicator appears only when deterministic fallback is active.

### Returning on another device

A listener asked for slowcore on their phone and later saved Bedhead. On
desktop, their latest chat opens with the question, reply and Bedhead card
showing its current saved state. “Continue this chat” keeps the thread on
screen. “New chat” clears it and leaves the previous conversation on the server. In the empty composer, “Choose saved bands” opens the existing Saved Artists picker. Confirming Fen returns to a preference-aware composer showing Fen and “Start clean”.

### Going back to an earlier chat

A listener asked about slowcore last week and about drum-machine shoegaze
today, where a search is still running. They tap “Chats”: the list shows
“Shoegaze with drum machines” above “Sparse slowcore”, each with its date. They
open the slowcore chat; its question, reply and Bedhead card appear, Bedhead
showing its current rating. Back in the shoegaze chat, the running search shows
its progress line again, and its answer when it is done.

They delete the slowcore chat: it leaves the list at once and “Deleted “Sparse
slowcore”. Undo” appears. Without Undo, the app deletes it on the server
8 seconds later, even if they went back to the chat meanwhile.

### Naming a chat

The slowcore chat is listed as “Bands that sound like a rainy Sunday in a small
harbour…”, cut from its first question. The listener taps “Rename” on its row;
the row turns into a field holding that name, selected, with Save and Cancel.
They type “Rainy Sunday” and press Enter: the row shows “Rainy Sunday” in the
same place, and their phone lists it so too. Asking more in that chat later
does not change the name.

### Do / Don't (past chats)

- Do render a chat's name as text: it is whatever the user typed.
- Do count a name's 60 characters as characters; don't use `maxlength`, which
  counts an emoji twice.
- Don't move a renamed chat to the top of the list; a rename is not a new
  message.
- Don't show the new name before the server kept it, and don't drop what the
  user typed when saving fails.
- Do keep a search with its chat; don't cancel it because the user looked at
  another chat.
- Don't ask “Are you sure?” before deleting a chat; Undo is the safety net.
- Don't delete on the server before the undo window has passed.

## Connecting

On opening Saved Artists, the listener sees “Starting the server” before the
first check. At attempt four the heading changes to “Still starting…”. If the
server wakes after 100 seconds and the listener is signed in, Saved Artists
opens. If the device configuration cannot be read, “Try again” reloads the
settings without sending a request first.

## Server choice

A listener opens an upgraded source checkout. Sign-in names the hosted server
and says their local data is still on this computer. They open Settings, read
the reload warning and choose “Use Local”. Their saved artists are available
on the local server. An installer explains why Local needs a source checkout.
If a server fails to answer, “Settings” beside “Try again” opens the same
server choices without requiring a login.

## Automatic quality checks

In Settings → Privacy & data, a listener unchecks “Allow automatic quality
checks”. While “Saving…” is shown, the box stays checked and disabled. A
failed save keeps that value and offers “Try again”. After the server confirms
the change, the box clears. The listener can still send “Spot on” and that
feedback is stored. With no account the checkbox is absent.

## Error State Example

### Do
- Show inline message near failed assistant request.
- Include explicit retry action.
- Preserve prior successful recommendations in the timeline.

### Don't
- Don't replace the whole screen with blocking error modals.
- Don't lose user-entered query text on failure.

## AI Microcopy Example

### Good rationale style
- `Why selected: Atmospheric progression and guitar texture align with your Alcest and Fen preferences.`
- `Connected to: Similar mood arc to Agalloch, but with a cleaner post-black production profile.`

### Avoid
- `Why selected: This is a perfect match for your taste.`
- `Connected to: It is related to many bands.` (too vague)

## Empty State Example

### First-run chat empty state
- Headline: `Start with 1-3 bands you already like`
- Body: `We use those to generate niche recommendations with clear connection notes.`

### Preference-aware empty state

Choosing references replaces this hint with their names in the composer.

- Headline: `No saved preferences yet`
- Body: `Save or rate a few artists to improve preference-aware recommendations.`

## Desktop-first to Mobile-next Mapping

### Desktop MVP
- Inline card actions visible where practical.
- Multi-column breathing room if layout supports it.

### Mobile (Phase 7, Android)
- Keep field order unchanged.
- Category and Note open behind `···` as a full-screen editor (#335; not yet built, #154). Rating stars, Save and Copy stay inline.
- Every interactive control is at least 44 × 44 px.
- Preserve readability first; let the action row wrap rather than shrinking targets.
