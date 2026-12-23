# Processor terms check — 2026-12-14

**Issue:** [#136](https://github.com/eikrad/bandsearch-app/issues/136) · **Checked:** Last.fm and Turso, the two the privacy policy names that had nothing behind them. **Not re-checked:** Scaleway, Brave, Render, MusicBrainz.

The pages were read on 2026-12-14. Quotes are verbatim; where a page could not be read, that is said. Nothing here is a signed agreement.

## Turso

| Question | Finding | Source |
|---|---|---|
| Who is it now? | Every turso.tech page carries a banner: "Turso is now part of Supabase. Your use of Turso is governed by the Supabase Terms of Service." The Supabase terms define the Turso Services (§1(i)), and name Supabase Pte. Ltd. (Singapore) as the contracting party, or Supabase, Inc. (Delaware) for AWS Marketplace purchases. Turso's own DPA still names **Turso Inc.**, 2093 Philadelphia Pike, #6336, Claymont, Delaware, as data importer. | turso.tech banner; [supabase.com/terms](https://supabase.com/terms); [turso.tech/dpa](https://turso.tech/dpa) |
| Is there a DPA? | Yes, two. **Turso's addendum** ([turso.tech/dpa](https://turso.tech/dpa), PDF `turso.tech/docs/turso-dpa.pdf`, no version or date shown) incorporates the EU Standard Contractual Clauses (Modules One to Three, Irish law and courts) or the Data Privacy Framework, and says it becomes binding when the customer completes and returns the signature block. **Supabase's DPA** ([supabase.com/legal/dpa](https://supabase.com/legal/dpa)) is incorporated into the Supabase terms (§7(b)), and its §12.2 says acceptance of the agreement has "the same effect as signing the SCCs". | as listed |
| Does it apply on a free plan? | **Possibly not.** Turso: signed copies are for "Customers on a paid plan (Developer and above)", requested in the dashboard under Settings → Documents. Supabase terms §7(b): the DPA "does not apply to Customer's use of any free tier of the Turso Services (unless and until Customer upgrades to a paid plan)". | [turso.tech/dpa](https://turso.tech/dpa); [supabase.com/terms](https://supabase.com/terms) |
| Where is data? | The Trust Center says: "By creating a database that only spans locations in the European Union, your data will never leave the European Union", and backups go to S3 "in the region where the database is located". The DPA, however, says Turso's "primary processing operations take place in the United States" and that transfers there are covered by the Data Privacy Framework or the SCCs. | [trust.turso.tech](https://trust.turso.tech/); the DPA PDF §5.1 |
| Sub-processors | Listed, undated, without countries: AWS, Fly.io, Stripe, Clerk, Orb, Honeycomb, Sentry, customer.io, Resend, PostHog. DPA §4.2: ten days' notice of a new one, objection allowed. | [trust.turso.tech/subprocessors](https://trust.turso.tech/subprocessors) |
| Deletion | "Customer data deleted upon leaving"; no period for backups. Privacy policy (last updated March 2024): data may stay "in our backup archives". | Trust Center; [turso.tech/privacy-policy](https://turso.tech/privacy-policy) |

**Result: the policy's claim is only half backed.** A DPA with SCCs exists, but it is not in force by itself on a free plan, the contracting party is in transition between Turso Inc. and Supabase, and nothing here shows which region the production database is in.

**For the operator to do** (not done by this note; needs the Turso dashboard):
1. Find out whether the production database is on a free or paid plan.
2. If free, either upgrade or accept that no DPA covers the account data, and say so in the policy. If paid, request the signed DPA (Settings → Documents) and keep the countersigned copy.
3. Confirm in the dashboard that the production database spans only EU locations (`turso db show`), and record the region here.
4. Ask which of the two documents (Turso's or Supabase's) governs the account.

## Last.fm

**Not read.** The three pages that matter, the [API Terms of Service](https://www.last.fm/api/tos), the [privacy policy](https://www.last.fm/legal/privacy) and the [terms of use](https://www.last.fm/legal/terms), all returned HTTP 402 to the fetcher on 2026-12-14, so none of their text was read. A web search showed only excerpts: the API terms are for non-commercial use ("for commercial use, please contact us via email at partners@last.fm"), clause 2.3 asks developers to keep privacy standards for Last.fm data at least as strict as Last.fm's privacy policy, and the policy was updated on 26 May 2026. These are search excerpts, not a reading.

What does hold from the code ([`lastFmClient.ts`](../../services/api/src/eval/lastFmClient.ts), the policy text): the server sends **artist names and the operator's API key**, nothing about the user, no account identifier and no user IP address (the request comes from the server). Artist names are not personal data of the user, so Last.fm is a recipient of non-personal data here, not a processor, and no DPA is needed. The privacy policy already says this ("artist names are sent", "off unless configured") and does not call Last.fm a processor.

**Open:** whether the hosted beta counts as "non-commercial" under the API terms, and whether the terms need attribution or limit caching. The operator should open the three pages in a browser and note the result here.

## Not covered

**LangSmith (added 2026-12-23, [#248](https://github.com/eikrad/bandsearch-app/issues/248)).** Tracing is a development option and is not a processor of the hosted service: `render.yaml` sets `LANGSMITH_TRACING: false`, which does not override the older names LangChain also reads (`docs/deployment.md`). With it on, LangSmith would receive every model prompt, including search texts, chat context and the judge's prompts. The privacy policy does not name it and its terms were not checked. Do not turn it on for a deployment with users before both are done.

Scaleway (LLM, receives search text and chat context), Brave (receives queries), Render (compute, Frankfurt) and MusicBrainz were not re-checked in this pass. Scaleway and Brave receive the most personal data of all of them and should be next.
