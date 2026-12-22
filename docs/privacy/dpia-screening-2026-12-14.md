# DPIA screening note — 2026-12-14

**Issue:** [#136](https://github.com/eikrad/bandsearch-app/issues/136) · **Scope:** the hosted closed beta of Bandsearch ([ADR 0005](../adr/0005-closed-beta-via-email-bound-invites.md)), operated by the maintainer · **Status:** self-assessment by the maintainer, not legal advice · **Re-do when:** a trigger in the last section happens, and in any case within 12 months.

Art. 35 GDPR requires a Data Protection Impact Assessment where processing is *likely to result in a high risk* to people. Art. 5(2) means the reasoning has to be written down. This note walks the Art. 35(3) cases and the nine criteria of the Article 29 Working Party's guidelines WP248 rev.01, and records the conclusion. It is not a DPIA.

## What is processed

Per the [privacy policy](../../apps/desktop/src/ui/privacyPolicyText.ts): account (email, display name, password and recovery-code hashes); taste profile (saved artists, ratings, categories, notes); chats with their recommendation cards; feedback on recommendations (with the search text and the artists shown, 90 days); anonymous pipeline telemetry (no account identifier, 90 days). Search text and conversation context go to Scaleway (France) and Brave (search queries, US); artist names go to MusicBrainz and, if enabled, Last.fm. Accounts exist only by personal invitation, from age 16. The user can export and delete everything in Settings.

## Art. 35(3)

| Case | Applies? | Why |
|---|---|---|
| (a) Systematic and extensive evaluation of personal aspects based on automated processing, including profiling, on which decisions are based that produce legal or similarly significant effects | **No** | A taste profile is built (profiling under Art. 4(4)), but the only output is a list of bands. No decision about a person, no legal or similarly significant effect. |
| (b) Large-scale processing of special-category or criminal-offence data | **No** | None is asked for or inferred. See the caveat on free text below. |
| (c) Systematic large-scale monitoring of a publicly accessible area | **No** | Nothing is observed in the physical world. |

## WP248 criteria

| # | Criterion | Met? | Reasoning |
|---|---|---|---|
| 1 | Evaluation or scoring, including profiling, of personal preferences or interests | **Yes, read literally** | Ratings and categories shape later recommendations. Low stakes: music taste, used only to choose what to suggest. |
| 2 | Automated decision-making with legal or similar effect | No | See 35(3)(a). |
| 3 | Systematic monitoring | No | The app records what the user does inside it (searches, saves, ratings, feedback they choose to give). It does not track them elsewhere, and telemetry carries no account identifier. |
| 4 | Sensitive data or data of a highly personal nature | **No, with a caveat** | No special categories are requested. Chat text is free text, and a user could type anything. It reaches Scaleway and Brave. The policy tells users what is sent; the prompt envelope limits injection, not what a user chooses to write. |
| 5 | Data processed on a large scale | No | A closed beta of invited testers. The operator sends every invite personally. |
| 6 | Matching or combining datasets | No | Artist data from MusicBrainz and Last.fm is about artists, not about the users, and is not joined to anything that identifies a person. |
| 7 | Vulnerable data subjects | No | No children (minimum age 16), no employees, no patients. |
| 8 | Innovative use or new technological solutions | **Yes, arguably** | Language models are used to plan searches and write recommendations. |
| 9 | Processing that prevents people from exercising a right or using a service | No | No contract, benefit or access depends on it. |

Two criteria (1 and 8) are met on a literal reading. WP248 says that two usually point to a DPIA, and that a controller who concludes otherwise must justify it in writing. That is what the next section does.

## Conclusion

**No full DPIA is carried out now.** Processing that meets two criteria is not automatically high-risk; the question is likelihood and severity of harm. Here both are low:

- the only output is a band suggestion; no decision about the person follows;
- the data is small in kind (an email, a taste profile, chat text) and the group of users is small and invited;
- no special-category data is requested or inferred; none of the processing is hidden: the policy names every recipient, the AI is disclosed (Art. 50) and the user can export and delete everything at once;
- the recipients of the most personal data are in the EU (Scaleway, France; Render compute in Frankfurt), Turso's region is selectable and still has to be confirmed ([processor check](processor-terms-check-2026-12-14.md)), and telemetry is anonymous and deleted after 90 days.

> **Correction, 2026-12-22 (#132).** The anonymity claim above and in the
> data inventory was incorrect. A quality event contains search text and may
> carry the chat ID in `session_id`. Its batch ID also appears in saved chat
> messages and feedback linked to the account. Account export and deletion
> cover the saved choice and voluntary feedback, but exclude these events
> and their scores. Earlier quality records remain until the scheduled purge
> (normally 90 days). Users can stop new checks in Settings → Privacy & data.
> Consider this linkability when reassessing the risks before live scoring.

**Open item that could change this.** Art. 35(4) lets each national authority publish a list of processing that always needs a DPIA. The German Datenschutzkonferenz list has an entry (no. 11) for AI used to evaluate personal aspects of people or to steer the interaction with them (confirmed through secondary sources on 2026-12-14; the list itself was not read for this note). Whether that entry applies depends on which authority is competent for the operator. **Not checked here:** the list of the operator's own authority, including Denmark's Datatilsynet. The operator must read it before the beta grows. If a list names this kind of processing, do the DPIA.

## Re-do this screening when

- signup opens beyond personal invitations ([#268](https://github.com/eikrad/bandsearch-app/issues/268)) or the user count grows beyond a group the operator knows;
- new kinds of data arrive: voice recordings ([#157](https://github.com/eikrad/bandsearch-app/issues/157)), a Spotify import ([#148](https://github.com/eikrad/bandsearch-app/issues/148)), anything about location, age or beliefs;
- recommendations start driving something other than a listening list (sharing, ranking people, matching users);
- telemetry or live scoring starts to carry an account identifier ([#132](https://github.com/eikrad/bandsearch-app/issues/132), [#248](https://github.com/eikrad/bandsearch-app/issues/248));
- a processor, region or model provider changes ([processor check](processor-terms-check-2026-12-14.md)).
