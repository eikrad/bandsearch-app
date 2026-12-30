# Bandsearch UI Guidelines

## Purpose

This document defines practical UI guardrails for Bandsearch so the product feels intentional, editorial, and non-generic while remaining fast to build.

Scope:
- Desktop-first MVP
- Chat-first recommendation experience
- Shared standards for future mobile adaptation

## Design Direction

### Brand posture
- Editorial
- Curated
- Precise
- Atmospheric

### Anti-patterns to avoid
- Generic neon gradients and "AI dashboard" styling
- Heavy glassmorphism as a default visual language
- Oversized playful controls that reduce readability
- Over-decorated cards that hide recommendation content hierarchy

## Core Visual System

### Color tokens (locked)

| Token | Value | Role |
|-------|-------|------|
| `pageBg` | `#0d0f14` | Page/shell background |
| `cardBg` | `#111827` | Card and input surfaces |
| `border` | `#1e2a3a` | Borders and dividers |
| `textPrimary` | `#f0f4f8` | Band name, body text |
| `textSecondary` | `#8896a8` | Meta, country, connection text |
| `textTertiary` | `#5a6880` | Labels, chips, helper text |
| `buttonBg` | `#161e2e` | Secondary button fill |
| `buttonBorder` | `#243044` | Secondary button border |
| `buttonText` | `#c8d4e8` | Secondary button label |
| `inputBg` | `#0b0e18` | Query input background |
| `inputBorder` | `#1e2a3a` | Query input border (idle) |

**Fresh mode accent tokens:**

| Token | Value |
|-------|-------|
| `accent` | `#7aa7d9` |
| `accentDim` | `#1c2d42` |
| `accentStripe` | `#5b9bd5` |

**Preference-aware mode accent tokens:**

| Token | Value |
|-------|-------|
| `accent` | `#d7a870` |
| `accentDim` | `#2d2318` |
| `accentStripe` | `#c4944a` |

### Accent usage rules (medium intensity)
- Always on active mode toggle.
- On active controls (selected tabs/buttons/actions).
- On subtle section separators and small emphasis elements.
- Never as full-screen or full-card fill for standard content states.

## Iconography

### MVP approach (locked)
- No external icon library in desktop MVP: use text labels for all primary actions ("Save", "Rate", "···" for overflow).
- Unicode symbols (`⎘`, `✓`, `○`, `×`) may be used only for supplementary controls (copy, tick/untick, delete) that have a `title` tooltip fallback.
- Do not use color alone to indicate icon meaning.

### Icon family for future phases
- If a dedicated icon library is added post-MVP, use one family with consistent outline stroke style across the product (no mixing).
- Fixed size scale: 16 / 20 / 24 px — no arbitrary per-component sizing.
- Keep icon density low: readability over decoration.

### App icon (locked)
- **Mark:** the "Linie" (line) version of the turntable b, chosen by the owner on 2026-11-30 from the logo drafts (round 3). The stem is a tonearm with counterweight and pivot; the bowl is the record; one stroke weight throughout.
- **Colours** (from the tokens above): mark `#f0f4f8`, record grooves `#7aa7d9` (Fresh blue), label `#d7a870` (amber: the find), on a dark tile `#1a2436` → `#0b0f17`.
- **Source of truth:** `apps/desktop/src-tauri/icons/icon.svg`. The PNG, `.icns` and `.ico` files next to it are generated from it with `npx tauri icon src-tauri/icons/icon.svg`; the favicon (`apps/desktop/public/favicon.svg`) is a copy. Edit the SVG, never the generated files.
- **Small sizes:** thin lines fade first; the mark is legible at 32 px, at 16 px only as a shape. Do not draw it below 16 px.
- **Android:** the adaptive icon (mark without the tile on the foreground layer, inside the 66 of 108 dp safe zone) is part of the tracked Android project, `apps/desktop/src-tauri/gen/android/app/src/main/res/` (#390).

## Typography

### Type scale (locked)

| Role | Size | Weight | Style | Color token |
|------|------|--------|-------|-------------|
| Page title (h1) | 15px | 700 | normal | `textPrimary` |
| Section headings | 15px | 700 | normal | `textPrimary` |
| Band name (h2) | 15px | 600, `-0.01em` tracking | normal | `textPrimary` |
| Why selected | 13px | 400 | italic, 1.5 line-height | `textPrimary` |
| Meta (country, genres) | 13px | 400 | normal | `textSecondary` |
| Connection text | 13px | 400 | italic | `textSecondary` |
| Body / assistant prose | 14px | 400 | normal, 1.45 line-height | `textPrimary` |
| Action buttons | 13px | 400 | normal | `buttonText` |
| Genre chips / badges | 11px | 400 | uppercase, 0.04em tracking | `textTertiary` |
| Section rail labels | 11px | 600 | uppercase, 0.06em tracking | `textTertiary` |
| Helper / hint text | 12px | 400 | normal | `textTertiary` |

Base font stack: `Inter, "Segoe UI", Roboto, Arial, sans-serif` at 15px / 1.5 line-height.

### Readability rules
- Keep recommendation rationale concise and scannable.
- Avoid long dense paragraphs in cards.
- Preserve clear line-height differences between hierarchy levels.

## Spacing and Layout Rhythm

### Spacing scale (locked, 4/8-based)

| Step | Value | Typical use |
|------|-------|-------------|
| xs | 4px | Tight chip/badge padding, icon nudges |
| sm | 8px | Card internal gap, button gap in rows |
| md | 10px | Card padding, section internal gap |
| lg | 12px | Card internal grid gap, composer margin |
| xl | 16px | Composer padding-top, header divider margin |
| 2xl | 20px | Desktop rail gap |
| 3xl | 24px | Header margin-bottom, page section separation |
| 4xl | 32px | Page horizontal padding (desktop) |

### Layout (locked)
- Single-column content max-width: **760px**, centered.
- Desktop split layout (chat + results rail): `grid-template-columns: minmax(0, 1fr) minmax(280px, 340px)`, gap 20px. Combined max-width: `min(1120px, 100%)`.
- Page horizontal padding: 32px desktop / 16px mobile.
- Maintain clear vertical separation between chat turns (grid gap: 16px in message thread).
- Recommendation card gap: 10px between cards in grid.

## Recommendation Card Anatomy (Locked)

Each recommendation tile renders fields in this exact order:

1. Band name (h2, 15px/600, accent left stripe on card border)
2. Saved badge (11px chip, inline with title, visible only when saved)
3. Why selected (13px italic, `textPrimary`)
4. Country + genres as a single meta line (`country · genre1, genre2`, 13px `textSecondary`)
5. Genre chips row (11px uppercase chips, same genre data, visual emphasis)
6. Platform links (11px chips, e.g. Bandcamp, Spotify — only when present)
7. Connection text (13px italic `textSecondary`, separated by top border)
8. Action row

Card visual spec:
- Background: `cardBg` (`#111827`)
- Border: 1px `border` (`#1e2a3a`) + 3px left `accentStripe` (mode-dependent)
- Border radius: 8px
- Padding: 10px

Action row policy (locked, all viewports):

The card renders rating stars, Save/Saved, Category/Note (`···`), and Copy.

| Control | Visibility | Behaviour |
|---|---|---|
| Rating stars (1–5) | Always | Tapping star *n* saves the band **with rating *n***. Tapping the currently active star clears the rating — the band stays saved, now unrated. |
| Save / Saved | Always | A toggle. Unsaved → saves **without** a rating ("remember this, undecided"). Saved → removes it again. Label and state are visible, never implied. |
| `···` overflow | Always | Category and Note. Must open something — see the rule below. |
| Copy `⎘` | Always, row end | Icon-only, `title="Copy"` tooltip. |

- **The stars and Save are primary and never collapse**, on any screen size.
  Saving is what makes `preference-aware` mode work, so it is the one action
  that must always be one tap away. Only Category/Note and Copy are secondary.
- **Rating implies saving, and saving does not imply rating.** "Saved but not
  yet rated" is a real state (see `CONTEXT.md`), which is why both controls
  exist and neither is redundant.
- **Every write is reversible from the card.** Tapping an active star clears the
  rating; tapping Saved removes the band. A mis-tap must never require going to
  another screen to undo — on a phone that is an expensive detour.
- **No hidden default values.** A control must never write a value the user did
  not choose. The previous row had two: Save silently wrote rating 3 and Rate
  silently wrote 5, neither shown anywhere.
- **No control may render without an action behind it.** If Category/Note is not
  implemented, the `···` button is not rendered at all. A visible control that
  does nothing on click is a defect, not a placeholder.
- **Actions belong to the selected card**, including earlier turns. A present
  MusicBrainz ID determines identity; two artists sharing a name but carrying
  different IDs never share saved state or annotations. Normalized-name fallback
  applies only when the card has no ID. Cards for the same identity share saved
  state, rating, categories, and note across turns.
- **Existing annotations survive repeated recommendations.** Save preserves an
  existing saved band; Rate changes only its rating. A newer explanation never
  replaces a saved note. An open Category/Note draft belongs to its artist and
  must not carry over when a different same-named artist replaces the card.

Category/Note editor (behind `···`):

> **Mobile: full screen, not yet built** — tracked in #154 (decided in #335,
> 2026-11-27). Below 768 px the editor is an edge screen with `←` and the band
> name that fills the visible area; the form scrolls with Cancel and Save at
> the end; 44 px controls and 16 px inputs; it adds one history entry, so Back
> closes it (the first Back closes only the keyboard). Desktop keeps the inline
> panel. Earlier text called this a "sheet".

- **Category** shapes what gets recommended; the editor says so in as many words.
  A user cannot be expected to infer that from the label, and the distinction
  from an artist group — which does *not* affect recommendations — is otherwise
  invisible.
- **Note** is pre-filled with the model's explanation of why the artist was
  recommended. It is shown as such, and only counts as the user's own input once
  they edit it. See ADR 0002.
- Saving categories without touching the note preserves its provenance. Editing
  an unsaved card saves the artist first; an actual note edit then marks that
  note as user-authored. Clearing the textarea saves an empty note, without
  restoring the suggested explanation. Category/Note edits preserve the rating.
- The editor writes only the fields the user edits. Editing a note leaves
  categories unchanged; editing categories leaves the note unchanged.

**In Saved Artists (#380).** Each row has a `···` button ("Edit category and
note of *name*") beside the style-reference tick and `×`. It opens the same
editor inline under the row, so a band can be annotated after its card has left
the chat. The editor is the same component (`CategoryNoteEditor`) with the same
field rule. It edits the band the row shows, found by its id, never by name, so
two saved bands that share a name stay apart. Save closes the editor and says
"Saved changes to *name*."; a failed save says "Could not save changes to
*name*." and leaves the editor open with what was typed. Saving without having
touched a field sends nothing.

> **Phone, not yet built.** The row's 44 px targets and the full-screen editor
> on the phone belong to #156 and #154. Until then the inline panel is used at
> every width.

## Connecting State (locked)

Shown at startup while the API is being polled, and when polling gives up. It
exists because an unreachable API was previously indistinguishable from "auth is
switched off", which dropped the user into an app whose every request then
failed.

| State | Heading | Controls |
|---|---|---|
| `waiting` | "Starting the server" | **None.** A manual retry is meaningless while an automatic one is running. |
| `waiting`, 4+ attempts | "Still starting…" | "Settings", min 44px tall, so a wrong address can be fixed without waiting out the budget. The copy must change, so a long wait cannot be mistaken for a hang. A late answer never pulls the user back from Settings. |
| `config-error` | "Could not load connection settings" | Name bandsearch/config.json and offer "Try again" to reload before connecting. |
| `failed` | "Could not reach the server" | "Try again" and "Settings" buttons, min 44px tall. |

- **Never show a bare spinner here.** A spinner looks identical at second 1 and
  second 60. The first message already says that waking an idle server can
  take over a minute.
- **Mount before the first status check**, including on a healthy server.
  Allow 15 seconds per check and a 120 second retry budget. Preserve a deep
  link when the session is admitted. Back must never reopen a finished wait.
- The `failed` copy points at Settings, since a wrong API endpoint produces the
  same symptom as an unreachable one.

## Server choice (locked)

- Hosted startup goes from Connecting to sign-in when required. Only Local
  offers Welcome. Show the server address above the login fields and provide a
  Settings button. When Local is available on a remote connection, also say
  “Used Bandsearch locally? Your data is still on this computer.”
- Settings is available before sign-in. Keep Language first. API endpoint shows
  the active server, a reload and unsent-text warning, alternative destinations
  and a custom address field. Disable custom submission for a blank draft.
  Explain how Saved Artists transfers work and what stays behind.
- Offer “Use Local” only with a local API available. Explain the source checkout
  requirement in installers. If Local is unavailable or failed to start, open
  Settings with an alert and “Use Hosted” without contacting a server.
  Only Local shows provider keys, their warning and the Turso controls.
  A failed local process can accept keys but cannot test a database connection.
  It offers “Try again” to restart, and a key that was stored says so.
- Keep the privacy policy available to everyone. Export, automatic checks and
  deletion require a signed-in account. Back goes through the session gate.
  Server addresses wrap and the new actions are at least 44 px tall.

## Register View: Invite Code (locked)

On a closed deployment (`GET /auth/status` reports `inviteRequired: true`,
which the API does when `AUTH_MODE=enforced`; ADR 0005) registration needs an
invite code. The Register view then gains one field; on an open deployment it
is not rendered at all, and the view is unchanged.

- **Where:** first field of the form, above Email — the code is what gates the
  rest. Label "Invite code", same input styling as the other fields, `required`,
  `autocomplete="off"`, spellcheck off. Case, dashes and spaces in the code do
  not matter; the client sends it trimmed and otherwise as typed.
- **Helper text** under the input, 12px, `textTertiary`: "Enter the code from
  your invitation. It only works for the email address you were invited with."
  Without it a user cannot tell why a correct code is refused when they typed a
  different address.
- **Errors** use the existing inline error line above the form. The API answers
  every unusable code (wrong, expired, used, revoked, other address) with the
  same message, "invite code is invalid or expired"; the view shows it as is and
  does not try to explain which case it was.
- **Routing:** with `inviteRequired` and zero users the startup gate goes to
  Login, not Register — a visitor without an invite has nothing to do on the
  register form, and Login still links to it for those who do.

## Language (locked)

The app's screens speak English, German or Danish (#329). Copy quoted
elsewhere in this spec is the English source; every screen renders the same
keys from `apps/desktop/src/i18n/locales/` in the chosen language, and a key
missing in German or Danish falls back to English.

- **First start:** the system's language when Bandsearch speaks it, English
  otherwise. No prompt.
- **Where to change it:** a "Language" card in Settings, the first card under
  the header (above API endpoint). Unlike keys and endpoints, every user may
  want it.
- **Control:** three buttons in a row, each language named in itself —
  "English", "Deutsch", "Dansk" — and never translated, so a user who cannot
  read the current language still finds theirs. The look of the Obscurity
  Target Picker (transparent / `#6b7a90` inactive, `accentDim` bg and
  `accent` text active, `border-radius: 6px`, no border), but at least
  **44px tall**. The active one carries `aria-pressed="true"`; clicking it
  again does nothing (a language cannot be "off").
- **Helper text** under the buttons, 12px, `textTertiary`: "Chat replies
  follow the language you write in." Chat replies follow the language of each
  message, not this setting (owner decision, `CONTEXT.md` "Reply language").
- **Effect:** immediate; the whole app renders again, no restart. Remembered
  on this device (`localStorage`).
- **Machine-translated drafts** are shown until someone reviews them, **except
  legal text**: the privacy policy is binding in all three languages, so it
  shows English until its translation in the chosen language is reviewed.
- **Longer strings:** German and Danish run longer than English. Buttons and
  headings wrap rather than truncate; text containers get no fixed widths.

> **Not built yet (#329, after #349):** the chat screen and the privacy policy
> text are still English in every language, and the "English until reviewed"
> rule for the privacy policy is not implemented, because #349 rewrites those
> files. Until then this section describes Welcome, Sign-in, Register, Reset
> password, Connecting, Settings, Saved Artists and the update banner.

## Settings → Privacy & data (locked)

- Show **Allow automatic quality checks** only for an account with a working
  settings client. Place the checkbox below the policy and export buttons,
  above account deletion. Keep it visible at all widths.
- Load on each visit without delaying the rest of Settings. The checkbox is
  marked `aria-disabled` (dimmed, changes ignored, still focusable) while
  loading and saving. Show the last confirmed value until the server replies. Checking the box allows checks if the server runs them.
- Use a wrapping 14 px label with a 44 px minimum hit height, an 8 px gap and
  visible keyboard focus. Link the 12 px `textTertiary` explanation to the
  checkbox. Mention the stored search and results, possible second model and
  the separate storage of feedback. Keep the 760 px page maximum and 32 px
  horizontal padding (16 px at 767 px and below).
- Announce loading and saving as a local status. On failure keep the box
  disabled, announce an inline alert and offer **Try again** (44 × 44 px
  minimum). Retry repeats the failed read or the requested save.

## Interaction and State Design

### Chat and request states
- Show a clear loading state in the assistant flow while fetching recommendations.
- **Progress line** (next to the spinner) says what is happening, in these words:
  "Sending your message…" until the API answers, then "Thinking…", "Looking for
  bands near A, B and C…" (at most three reference artists; "Searching the web…"
  without any), "Found N bands, checking them…", "Too few good matches yet,
  searching once more…", "Choosing the best matches…". The "server may be waking
  up" hint appears after 8 s only while nothing was heard from the API.
- **The reply is shown while it is written**, as an ordinary assistant message;
  its cards appear together when the answer is complete. A reply that a later
  stage discards, or that fails, disappears.
- The submit button reads "Answering…" meanwhile: not every message is a search.
- The thread follows the newest message while the user is within 120 px of its
  end; scrolled further up, it stays where they are reading. Their own message
  always comes into view.
- Show inline recoverable errors with retry.
- Keep state feedback local to the interaction context (not global alerts by default).

### Returning to a chat

At launch the app opens the account’s most recently updated chat, including its
cards. “Continue this chat” dismisses the restore bar. “New chat” in the bar or
header opens an empty composer. The first question creates the chat; there are
no empty chats. A pending search reopens its own chat directly, but only the
user's newest search decides: one a newer search replaced never does. Saved
states and ratings reflect the current library. Only the newest batch with a
retained feedback record can be judged again.

**A search belongs to the chat it was asked in** (#373). Switching to another
chat or to New chat leaves it running on the server; opening its chat again
shows its progress line while it runs, and its answer once it is done. Nothing
of one chat's search ever appears in another chat. Asking in another chat
replaces the running search (one search per user, #345); its own chat then shows
the ordinary inline error “This search was stopped, perhaps by a newer search on
another device. Retry to ask again.” with Retry, which asks again in that chat.
Stop ends a search without an error, as before. Deleting a chat stops its
search.

The empty composer offers “Choose saved bands” at desktop and mobile widths.
It opens Saved Artists. Confirming the selection returns to the composer,
shows the chosen names and sets preference-aware mode. “Start clean” clears
the choice and returns to Fresh. Switching to Fresh before asking also clears the draft selection. Asking directly starts clean by default.
Only the first question creates the chat. The reference subset stays with
that chat after it is reopened. The composer lists its surviving reference names. Confirming a selection from Saved later
applies it to one question. The mode control shows preference-aware while the
selection is pending and when a failed question can be retried with that selection.
Choosing Fresh cancels the one-question selection, including for a retry.
The chat keeps its saved references for future preference-aware questions. Reopening restores the last answered mode, excluding a one-question override. With no answered mode, surviving references select preference-aware and otherwise the composer opens in Fresh. An explicit draft selection takes precedence over automatic restoration. Opening the previous chat resumes its kept search. Checking a band alone has no effect on a search.

### Past chats (Chats screen)

Decided on #373 (owner, #352, 2026-11-24); renaming on #374 (owner, 2026-12-08,
following the #334 prototype).

- **Entry:** a “Chats” button beside “New chat” in the Chat header, styled like
  it (`chat-session-action`, 44 px tall on mobile). It opens the Chats screen
  on its own route (`#/chats`). How the header fits 360 px is #154's (not
  built).
- **Header:** a `←` button (44 × 44 px, top-left, labelled “Back to the chat”)
  and the title “Chats”. `←` returns to the chat as it was left. Like every
  screen today it navigates forward to the chat; the history order of
  “Mobile navigation” is #156's.
- **List:** every chat with something in it, newest change first, no search.
  Each row is one 44 px button that opens the chat: its name (14 px / 600,
  `textPrimary`) over the date and time of its last change in the UI language
  (13 px, `textSecondary`), and beside it a `×` delete button (44 × 44 px,
  tooltip “Delete”, labelled “Delete the chat “name””). Names are the user's
  text: rendered as text only, wrapping, never truncated into a sideways
  scroll. Between them a “Rename” text button (44 px tall, at least 44 px
  wide, labelled “Rename the chat “name””). Page padding 32 px desktop / 16 px
  mobile, max width 760 px.
- **States:** “Loading your chats…” until the list arrives (loaded again on
  every visit); “No chats yet. Your first question in the chat starts one.”;
  on failure, “Your chats could not be loaded.” as an alert with “Try again”.
- **Opening** shows the chat's stored messages and cards, as at launch. While
  it loads, the row reads “Opening…” and the list waits. A chat that is gone
  (deleted on another device) says “This chat no longer exists.” and the list
  reloads; a failed load says “Could not open this chat. Check your connection
  and try again.” Both stay on the Chats screen. Opening the chat already on
  screen returns to it unchanged.
- **Renaming** (#374): “Rename” replaces the row with a form in the same place,
  on every width: a text input labelled “Name of the chat” (44 px tall, 16 px
  text, `inputBg` / `inputBorder`, the input-area focus ring), filled with the
  current name, focused and selected; then Save and Cancel (44 px). Enter
  saves, Escape or Cancel closes the form unchanged, and focus returns to the
  row's Rename. One chat is renamed at a time: Rename on another row moves the
  form there, input focused. Leaving the screen closes the form. An Escape that
  only ends an input method's composition does not. The name follows the rule
  automatic names follow (`shared/schemas/src/chatTitle.ts`): spaces trimmed,
  line breaks and runs of white space made one space, control and
  text-direction characters dropped, then 1–60 characters, counted as
  characters (an emoji counts once), never `maxlength`. An empty name says
  “Give the chat a name.”, a longer one “A name can have at most 60
  characters. This one has N.” (12 px, `textSecondary`, below the input, linked
  by `aria-describedby`, input `aria-invalid`), and Save stays disabled.
  While it saves, Save reads “Saving…”, the input and Cancel are locked and the
  other rows wait. The new name shows once the server kept it; the old one
  stays until then. A rename keeps the chat where it is: it is not a change to
  the chat, so the list order and the chat reopened at launch stay as they
  were. Keeping the same name closes the form without asking the server. A
  failed save (server error or offline) says “Could not rename the chat.
  Check your connection and try again.” as an alert and keeps the form open
  with what the user typed; a chat deleted elsewhere says “This chat no longer
  exists.” and the list reloads. Renaming stays on the Chats screen, the chat
  on screen included. The chat screen shows no chat name.
- **Deleting:** no confirmation dialog. The chat leaves the list at once and a
  row “Deleted “name”. Undo” appears above the list, one per deleted chat, for
  8 seconds. Only then does the app delete it on the server, whether or not the
  user is still on the screen. Undo puts it back in the list. A deletion the
  server refuses brings the chat back with the error ““name” could not be
  deleted, so it is back in your chats.”, shown on the Chats screen and, if the
  user is there by then, on the Chat screen. Deleting the chat on screen leaves
  an empty new chat at once; Undo returns it to the list, not to the screen.
  A chat in its undo window is never reopened at launch. If the app is closed
  within the window, the chat is kept. Signing out drops pending deletions (the
  chats are kept) and the searches kept on the device, so nothing reaches the
  next account.

> **Not built yet (#156):** the undo row belongs in the shared status slot
> above the tab bar (“Mobile navigation”). Until that slot exists it is shown
> on the Chats screen only, and a deletion that fails is reported on the Chats
> and Chat screens only.

### Recommendation quality states
- If deterministic fallback is used, show a small fallback indicator.
- Preserve trust by always showing "why selected" and connection text.

### Persistence actions
- Save/Rate should provide immediate visual confirmation.
- Category/Note interactions should not block the main flow.

### Component state matrix (locked baseline)
- Recommendation card: default, hover (`.action-btn:hover` via CSS), loading, fallback.
- Primary actions: default, hover (`filter: brightness(1.1)`), disabled (`opacity: 0.45`, `cursor: not-allowed`), active.
- Secondary action buttons: default, hover (`background: #2d374f`, `border-color: #3a4a63`), focus-visible (2px `#7aa7d9` outline, 2px offset).
- Mode toggle: default (transparent/`#6b7a90`), active-fresh (`#1c2d42` bg / `#7aa7d9` text), active-warm (`#2d2318` bg / `#d7a870` text), hover (inactive: `#aeb8cc` text).
- Input area: idle, focus (`border-color: #3a5070`, `box-shadow: 0 0 0 2px rgba(90,150,210,0.12)`), submitting (disabled).
- Loading indicator: 18px spinner, 2px border, `border-top-color` = current accent, 0.75s linear spin.

## Obscurity Target Picker

Three-button segmented selector (cult / underground / obscure). Shares the same visual language as the mode pill:

- Container: `display: inline-flex`, `gap: 4px`
- Inactive button: transparent bg, `#6b7a90` text, no border
- Active button: `accentDim` bg, `accent` text, no border
- Button shape: `border-radius: 6px`, `padding: 5px 12px`, `font-size: 12px`
- Deselect by clicking the active button again (toggle-off)

CSS must be defined in `styles.css` under `.obscurity-target-picker` and `.obscurity-target-picker button.active`.

## Mode Behavior

### Fresh mode
- Uses current query context only.
- UI accent uses cool neutral profile.

### Preference-aware mode
- Uses saved profile context (ratings/categories/notes).
- UI accent uses muted warm profile.

## Accessibility Baseline

- Full keyboard navigation for chat and card actions.
- Visible focus states on interactive controls.
- Strong contrast for body/meta text against dark backgrounds.
- Touch/click targets sized for reliable interaction.

## AI Microcopy and Content Rules (Recommended)

- Keep "why selected" concise (prefer 1-2 short sentences).
- Keep connection text explicit and user-relevant (reference prior bands by name).
- Avoid generic claims ("best match", "perfect choice") without concrete rationale.
- If deterministic fallback is used, label it clearly but calmly.
- Keep microcopy consistent across cards: same tone and sentence structure.

## Empty, Error, and Feedback Patterns (Recommended)

### Empty states
- First-use state: prompt user to enter favorite bands.
- No saved preferences state: explain that preference-aware mode improves after saving bands.

### Error states
- Show request errors inline in chat context.
- Provide a clear retry action near the failed interaction.
- Retry re-runs the failed question in place: the question appears once, is not
  sent again as conversation history, and is saved to the chat session once.
- A failed retry shows the same inline error as a failed search. Stopping a
  search or a retry is not an error and shows none (#304).
- The retry action under the question appears on hover; after a failed search
  it stays in view until the next search starts, since a phone has no hover.
- **A search outlives the app** (ADR 0006, #345). Leaving the app, the screen
  turning off or the system stopping the app does not end a search. Coming back
  (launch, or the app shown again) picks it up: a finished search shows its
  answer under its question, as if the user had waited; a running one shows its
  progress line again. A dropped connection is not an error: the app attaches
  again quietly and only reports one that does not come back within about 15 s
  ("The connection to the server dropped. Your search keeps running there;
  Bandsearch picks it up when you come back to the app."). A search the server
  no longer knows shows "This search was lost: the server restarted or kept it
  too long. Retry to ask again."; one stopped by a newer search on another
  device, "This search was stopped, perhaps by a newer search on another
  device. Retry to ask again." Both are ordinary inline errors with Retry.

### Feedback states
- Use local confirmations for Save/Rate actions. A confirmation clears itself
  after 3 seconds, an error after 10, without waiting for the next interaction
  (#311).
- Saved Artists has the same status line, under its header, with the same
  timing. Every action there reports a failure in it: adding, removing,
  searching, exporting, importing, creating or deleting a group, grouping by
  genre, and loading the list. Adding and removing an artist confirm
  ("Added Fen.", "Removed Fen."); an import says how many artists arrived and
  how many were already saved, and is an error if the API refused any. A file
  that is not a Bandsearch export is refused before anything is sent ("That
  file isn't a Bandsearch export."). Nothing on this screen fails silently
  (#313).
- A status line is announced to screen readers: an error as an alert, a
  confirmation as a polite status.
- Avoid disruptive global notifications for routine success events.
- The recommendation feedback bar under a batch (Spot on / Too mainstream /
  Wrong direction) closes on the click or on dismiss; a successful verdict shows
  no confirmation. A verdict the API refuses shows the inline error "Your
  feedback could not be sent." — it is never dropped silently (#307).

## Responsiveness Policy

Mobile is a first-class target as of Phase 7 (Android), not a later adaptation.

### Locked values

| Rule | Value |
|---|---|
| Mobile breakpoint | `max-width: 767px` |
| Minimum touch target | **44 × 44 px** for every interactive control on mobile |
| Page horizontal padding | 32px desktop / 16px mobile |
| Card action row | wraps on mobile (`flex-wrap: wrap`), never scrolls horizontally |

### What may and may not collapse

- **Never collapsed, any viewport:** rating stars, Save, the query input, the
  mode toggle, primary navigation.
- **May collapse into the `···` overflow on mobile:** Category and Note. Copy
  stays inline on the card's second action row (#322, #334; not yet built, #154).

"Non-primary" previously appeared here without a definition, and was read as
including Save and Rate — which the Recommendation Card section lists as always
visible. The two lists above replace that ambiguity; when adding a control,
place it in one of them.

### Views

Every view must be usable at 360px width, not only `ChatAppView`. The
onboarding path a new mobile user hits first — Welcome → Register/Login →
Settings → Chat → Saved Artists — is part of this requirement, not a follow-up.

### Mobile navigation (locked)

> **Not yet built** — tracked in #156 (frame, non-chat screens), #154 (Chat
> screen), #391 (portrait) and #394 (WebView floor). The Saved selection bar is fixed at the bottom (#375). No view renders a tab bar yet, and only the Chats screen has its back arrow
> (#373); the header still has the two small "Settings" / "Saved" buttons.
> This section is the target.

Decided in the 2026-09-28 grilling session for #156. This text is the spec;
the [mockup](https://claude.ai/artifact/GanWpZoaWJxPyn4nCFpNKQ) is a private,
non-authoritative illustration.

- **Trigger: viewport, not platform.** Everything in this section applies at
  the mobile breakpoint (`max-width: 767px`, the existing `matchMedia` in
  `startDesktopBrowserApp.ts`), so it is testable in a narrow browser window.
  Platform-specific behaviour — no storage switch, voice input — stays tied to
  the Android build.
- **Bottom tab bar** — three tabs (Chat, Saved Artists, Settings), 44px+
  touch targets each. Is to replace the two small header buttons in
  `ChatAppView.ts` ("Settings" / "Saved"), which are under the 44px minimum.
- **Hidden while the keyboard is open**, so the composer sits directly above
  the keyboard. The bar clears the system gesture/navigation bar (bottom
  inset) — required, since Android 15 enforces edge-to-edge.
- **System back (Android).** In order: an open sheet, hint or editor closes
  first; an edge screen behaves like its ← arrow; Saved Artists and Settings go
  to the Chat tab; on Chat the app goes to the background. There is no back
  handler: the hash history *is* this order (#316, #322). Saved and Settings
  push one entry and switching between them replaces it; auth and Connecting
  redirects use `location.replace`; sheets and edge screens push one entry and
  close on `popstate`. With no history left, Tauri hands back to Android, which
  backgrounds the app on Android 12+ (it does not close it). The recovery-code
  screens block back until "I've saved it".
- **Insets.** `viewport-fit=cover` plus `env(safe-area-inset-top)` and
  `env(safe-area-inset-bottom)`, applied once at the root, not per header. On
  the phone today the status bar covers the header and the 3-button bar covers
  the page bottom (#319, 2026-11-30).
- **One status slot** above the tab bar for Chat, Saved and Settings (same
  texts, timings and ARIA roles). Deleting a saved artist shows inline undo
  there ("Removed X. Undo"), no confirmation dialog.
- **Settings Account section:** the signed-in email and a 44 px Sign out,
  above Delete account. Order on Android: Connection, Account, Privacy & data,
  Delete. In hosted mode the key cards and the missing-keys banner are hidden.
- **Portrait only** on phones (manifest, #391). Tablets (768 px and up) get the
  desktop layout in v1.
- **Old WebView:** below the supported Android System WebView (M144, #394) the
  app shows a plain "Please update Android System WebView" message instead of
  starting. Not yet built.
- **Scope — the three tabs above only.** Login, Register, ResetPassword,
  Welcome, Connecting and PrivacyPolicy never show the tab bar.
- **Back arrow on edge screens.** A single `←` button (44px, top-left of the
  header) is the only navigation those screens get: Register → Login,
  ResetPassword → Login, PrivacyPolicy → Settings. Welcome and Connecting keep
  their own existing flows (Skip/Continue; the "Try again" retry button from
  the Connecting State spec above) and get no back arrow. The Chats screen
  (#373) is an edge screen too: Chats → Chat, built.
- **Selection bar at the bottom.** `SavedArtistsView`'s selection exists for
  one purpose — picking style references — and its bar has one action, "Use
  as style reference" (`SelectionBar`). On mobile that bar ("N selected · Use
  as style reference") sits directly above the tab bar instead of in the page
  flow. Delete stays per card (×), Export and "Group by genre" stay page-level
  actions; there are no bulk delete/group/export actions.

### Voice input (locked)

> **Not yet built** — tracked in #157. No mic button, plugin, endpoint or
> Settings switch exists today. This section is the target.

Decided in the 2026-09-28 grilling session for #157; **engine revised
2026-10-06** from Android's `SpeechRecognizer` (audio may go to Google) to
`whisper-large-v3` on Scaleway, reached through our API. Dictation only: the
reply stays text (spoken replies are #259, not decided). The
[mockup](https://claude.ai/artifact/GanWpZoaWJxPyn4nCFpNKQ) (Chat and Settings
screens) is a private, non-authoritative illustration and predates the engine
change.

- **Off by default; opt-in with a notice.** The Settings voice-input switch
  starts off, and the composer has no mic button until it is turned on.
  Turning it on first shows a notice with "Cancel" / "Turn on": the recording
  is sent to Bandsearch's server and processed by Scaleway in France, and is
  not stored. Only "Turn on" enables it. *(Revised 2026-09-28 — an earlier
  version of this section had the button visible by default.)*
- **Mic button.** Sits in the composer next to Send, 44px target. Tap to start
  recording, tap again to stop; a recording stops by itself after 60 seconds.
  While recording the button shows a listening state; after stopping it shows
  a busy state until the text arrives. `RECORD_AUDIO` is requested on the
  first tap after enabling, never at launch or at the switch.
- **Needs the server.** Transcription runs on the hosted API, so a mic tap with
  no connection, or a failed transcription, shows an inline dismissible hint
  above the composer ("Couldn't transcribe — try again") and leaves the
  composer untouched. There is no on-phone fallback.
- **Permission denied — inline hint, not a modal.** A banner above the
  composer: "Microphone access denied", an "Open Android settings" button
  (opens Android's app-info page for Bandsearch, where the permission lives)
  and a × to dismiss. The mic button stays visible but visibly inactive;
  tapping it again while still denied re-shows the hint if dismissed.
- **No auto-submit.** The transcript fills the composer input; the user
  reviews and sends it. Whisper still misreads band names and slang now and
  then, so sending straight through isn't safe.

## Roadmap UI Ideas

- Artist relationship graph (node view) for collection exploration.
- Advanced visual analytics of saved artist clusters and connection paths.

This remains explicitly post-MVP and must not delay the core recommendation workflow.
