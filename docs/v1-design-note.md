# Model Probe v1 Design Note

## Why This v1 Exists

The practical operator need is not "prove the exact hidden node with certainty".
The need is "run one local prompt pack against a target, compare it with our reference families, and get a conservative family-level read".

That keeps the workflow usable while staying honest about what offline evidence can and cannot prove.

## Decision Boundary

Allowed in v1:

- compare a target output bundle against a local baseline pack
- emit one family label when score, margin, and overlap thresholds all clear
- emit `inconclusive` when evidence is weak, mixed, or too sparse

Not allowed in v1:

- exact model IDs or checkpoints
- provider-side deployment or node claims
- live or network-based probing
- overclaiming from one weak text match

## Method Shape

v1 uses a seed-baseline method:

1. operator runs one fixed probe pack against a target model
2. target outputs are saved locally as Markdown or `response-set` JSON
3. runner normalizes the text and compares it against local family baselines
4. scoring blends prompt-level similarity, whole-document similarity, and prompt coverage
5. only threshold-clearing results become `identified`

This is intentionally less ambitious than full fingerprint attribution, but it is already operationally useful.

## Manifest / Summary Split

The manifest records operator intent, target evidence, and which baseline/probe pack to use.
The summary records the offline verdict, candidate scores, rationale, and limitations for auditability.

## Seed Baselines

The bundled seed baselines are not universal truth.
They are local reference outputs that make v1 usable immediately.
As more controlled runs accumulate, the baseline pack can be refreshed or expanded without changing the outer workflow.
