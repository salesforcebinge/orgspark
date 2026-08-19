# What connecting an AI adds — every combination, drawn out

The line in our head, written down. The invariant that makes every cell below
simple: **the AI operates on derived signals + the check catalog + the Fitness
Framework — never on raw files, never on the org, regardless of where the
evidence came from.** Connecting an org changes the *evidence*; connecting
Claude changes the *judgment ceiling*. They never touch.

## The matrix

| Evidence state | Without Claude | With Claude connected |
|---|---|---|
| **Nothing yet** | Nothing to assess. | Nothing changes — Deep pass buttons live on the Results step, which is unreachable without a run. A key alone does zero. |
| **Uploaded files** (folder / SARIF / Org Check / hardis / resumed signals.json) | Deterministic floor: 77 checks, Dangeometer, review gate, full deliverables. | + Per-domain **Deep pass** (Domain Assessor → Adversarial Verifier over the signals), + **Ask about this** on any finding at the review gate. |
| **Org connected, vitals only** | Same floor, fed by the 10 live queries + limits. | Same additions — signals are signals; the AI doesn't know or care that they came in live. |
| **Org connected, live deep scan** | Floor fed by live code/flow/VR evidence + vitals. | Same additions, richer input: the fitness judgment is only as good as the signals, and the deep scan gives it the code-shape evidence. |
| **Merged (uploads + live)** | The fullest floor. | The fullest deep pass. |

## The rules that hold in every cell

1. **AI value = judgment over whatever signals exist.** More evidence → better
   deep pass. The coverage gaps are included in the prompt, so the AI knows what
   it can't see and is instructed not to fill gaps.
2. **The AI cannot fetch more evidence.** No tool use, no org access, no file
   access. Deliberate: the evidence boundary is the trust model. Your org and
   Claude never talk to each other.
3. **AI output never bypasses the human.** Deep-pass findings re-enter the
   review gate; invented citations are auto-rejected mechanically before the
   verifier even sees them.
4. **The no-key path is first-class, not crippled.** The "Regenerate as…"
   prompt pack IS the private-AI escape hatch: download the results and run the
   prompts through ANY assistant — internal, air-gapped, whatever compliance
   allows. Same reviewed data, your choice of brain.
5. **Order of connecting doesn't matter.** Key first, org first, neither, both —
   every path converges on the same two gates: evidence → review; judgment →
   review.

## Deliberately not covered (candidates, not commitments)

- AI at the *upload/scope* stage ("what evidence am I missing?") — today the AI
  speaks only at review/results. Could be a cheap, useful early touchpoint.
- AI over the *delta* ("what changed since last quarter and does it matter?") —
  natural once delta runs are common.
