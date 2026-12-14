# AI literacy note (EU AI Act, Art. 4)

**Written:** 2026-12-14 · **Issue:** [#136](https://github.com/eikrad/bandsearch-app/issues/136) · **Review again:** when the model, the search sources or the pipeline change in a way users would notice, and at the latest in 12 months.

Art. 4 asks providers and deployers of AI systems to take measures so that the people who operate the system on their behalf have a sufficient level of AI literacy. For a project this size that is not a course. It is this page: what the system does, where it is weak, what the person running it should check, and whom to tell when it gets something wrong. It is written for **whoever operates a deployment** (the maintainer of the hosted closed beta, or anyone running their own copy). What users are told is in the in-app privacy policy and in the "AI-generated" captions.

The system is a minimal-risk AI system under the AI Act. The transparency duty in Art. 50 applies and is met in the app ([deployment.md](../deployment.md#privacy-and-transparency)).

## What it does

You describe a sound or name some bands. A language model **plans** web searches, **reads** the results and lists candidate artists, and — after the code has **checked** each candidate against MusicBrainz — a further model call **picks at most three** and writes a short "why" for each. Last.fm listener counts decide whether a band fits the obscurity range the user chose. The models are hosted by Scaleway in France; which model runs which role is in [ADR 0004](../adr/0004-llm-models-per-role-on-scaleway.md).

## What it does not do

- It is **not a curator and not an authority.** A recommendation is a language model's reading of web search results, not a judgement by a person who has heard the band.
- It does **not know the music.** It never listens to anything. It only reads text about it.
- It does **not make decisions about people.** The output is a short list of bands to try. Nothing legal, financial or otherwise significant follows from it.
- It does **not infer sensitive traits** and building a feature that did would be out of scope ([privacy policy](../../apps/desktop/src/ui/privacyPolicyText.ts)).

## Where it is known to be weak

| Weakness | What it looks like | What limits it | What is left |
|---|---|---|---|
| **Invented or wrong artists** | A name that does not exist, or a real band that is not what the text describes | Every candidate must match a MusicBrainz record of the same name before it is shown (`candidateVerifier.ts`). Before this check was tightened, about 10% of recorded matches were a different artist with the same name ([ROADMAP](../ROADMAP.md), #336). | A real band can still be the wrong one, or can be described wrongly. Existence is checked, the description is not. |
| **Thin evidence behind the "why"** | An explanation that sounds right but is general, or whose link does not say what is claimed | Each "why" must quote a URL that was in the search results. | The judge model's weakest score is evidence quality, about 0.5 of 1.0 on the project's 16 golden queries when last measured (2026-10-05, [#257](https://github.com/eikrad/bandsearch-app/issues/257)). Treat a "why" as a lead, not a source. |
| **Hard constraints are missed** | "From Norway, early 90s" returns a Swedish or later band | The project's own evaluation checks such constraints against MusicBrainz; the search itself does not enforce them. | About 77% constraint hits on the same queries; the early-Norwegian-black-metal and "split up like Amesoeurs" queries were the worst. A user who needs a hard constraint should check it. |
| **Pull toward the well-known** | Fewer small bands than asked for, especially at the Truly Obscure end | The obscurity target is a listener range from Last.fm, applied in code ([#325](https://github.com/eikrad/bandsearch-app/issues/325)). | Last.fm counts are themselves biased toward what Last.fm's users scrobble. A band with no Last.fm page has no count. |
| **Thin coverage outside well-documented genres** | Few or repetitive results for genres, scenes or languages that web search covers poorly | None. | Say so to the user when it is asked about. |
| **Answers vary between runs** | The same question gives a different list | None; it is how the models work. | A single run swings the pass rate by about ±15 points in the project's own tests. |

These numbers come from the project's own measurements ([ROADMAP](../ROADMAP.md), work item 3, and [evaluation.md](../evaluation.md)), on a small query set. They show the order of magnitude, not a guarantee.

## What the person operating it should check

- **Before inviting anyone:** run a few searches yourself, in genres you know. Open the links behind a few "why" texts. Check that a band exists and is what the card says.
- **Keep the AI disclosure in place.** The composer states that a language model writes the recommendations; each card is captioned "AI-generated, not human-curated". Do not remove either (Art. 50).
- **After changing a model, a prompt or a search rule:** measure it the way [evaluation.md](../evaluation.md) describes (golden runs, judge) and keep the result. A change that "feels better" has not been checked.
- **Read the feedback.** "Wrong direction" and "Too mainstream" reactions are the user's way of telling you the system is off. They are stored with the search text for 90 days.
- **Treat free text as untrusted.** Queries go to the models inside an envelope that limits prompt injection ([ADR 0001](../adr/0001-prompt-injection-guardrails.md)). That is a mitigation, not a guarantee; do not give the models access to anything beyond reading search results.
- **Do not present it as more than it is.** In an invitation, a demo or a README, call it a search assistant that reads the web, not an expert.

## Who to tell when it produces something wrong

- **A user** uses the feedback reaction on the batch, or tells whoever invited them. The operator of that deployment is the contact the privacy policy names.
- **The operator** opens an issue in the [project's issue tracker](https://github.com/eikrad/bandsearch-app/issues) with the query and the wrong card. Do not paste other people's account data into a public issue. Security problems go privately, as in [SECURITY.md](../../SECURITY.md).
