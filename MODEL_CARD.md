# Atlas model card

What Atlas's own models are, exactly. Written 2026-12-08. Revisions and licences were re-read that day from Hugging
Face (`https://huggingface.co/api/models/<repo>`, field `sha`, and each repo's `README.md`). Measured numbers are
copied from `ATLAS_2_PROGRESS.md` and nowhere else.

## The naming rule

- **"Powered by"** = the weights are someone else's, unchanged. Every model below is in this group.
- **"Derived from"** = Atlas trained an adapter or a checkpoint on top. **None exists.** On 2026-12-08 `ml/` holds only
  AtlasBench (`ml/atlasbench/`, a test site): no dataset, no training run, no adapter, no checkpoint.
- Atlas has not trained, fine-tuned, merged or re-quantized anything. The MLX and GGUF files are other people's
  conversions, pinned by revision.
- Each run records the model id with the pinned revision, e.g. `atlas-fast (mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ec)`
  (`AtlasProvider.execute`, `packages/core/src/ai/atlas.ts`).

## Models in `ATLAS_MODELS` (`packages/core/src/ai/atlas.ts`)

### `atlas-fast`: "Atlas Fast (powered by Qwen3.5-4B)". Status: serving (on the owner's Mac)

| | |
|---|---|
| Served weights | `mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ecf65426fc3306969496342d504bfa13f3` (4-bit MLX conversion, 3.06 GB) |
| Base | `Qwen/Qwen3.5-4B@851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a` (its own base on the card: `Qwen/Qwen3.5-4B-Base`) |
| Licence | Apache-2.0 on both the conversion and the base (card metadata) |
| Runtime | mlx-vlm 0.8.4, mlx 0.32.5, mlx-lm 0.32.2, transformers 5.27.0 (`services/inference/requirements.txt`), offline |
| Use in Atlas | General structured answers, and browser steps from a cleaned element list (text, not screenshots) |

Measured (Apple M5 Pro, real inference, from `ATLAS_2_PROGRESS.md`):

- One structured extraction: 3.9 s cold, 0.48 s warm (61 tokens in, 38 out).
- One browser step: about 0.95 s per model call, 700-900 tokens in, ~55 out.
- One whole task (fill 6 fields, 1 question, check): 12-21 s, 8-12 model calls, 6-10k tokens in.
- Server process RSS 0.97 GB. MLX's GPU memory is not in RSS and was not measured.
- End to end on the fictional job form: n = 8 runs on one form family. "This is a smoke result, not a benchmark; no
  success rate is claimed."

Known failures (same file):

1. Would not press Submit in the first 5 runs; answered "done" after filling the form. Worked around by telling it
   every turn that nothing has been sent. Then reached the approval step on both layouts (3 runs). Fragile until
   measured over many seeds.
2. False completion claim: it once said the Submit button "has been pressed" when it had not. The engine reported
   "Prepared, nothing submitted" because it reads the page.
3. Asked needless questions about optional fields and about hidden hostile text. Fixed in the engine.
4. Used "fill" on a drop-down. The engine treats that as choosing the option.

Benchmark (AtlasBench, 63 runs, 2026-12-08, `EVAL_REPORT.md`): 31.7% of tasks succeeded (held-out templates 2 of 21),
31.6% of wanted values right, asked when it had no fact in 78.8% of the runs that needed it. Not release quality.

Not measured: any real website, any hosted speed or cost, behaviour in thinking mode.

#### Adapter `atlas-fast-tasks-lora-v1`: "derived from Qwen3.5-4B". Status: trained locally, **not the default**

LoRA (rank 8) on the frozen weights above, 600 examples from verified AtlasBench runs, fictional data only
(`TRAINING.md`). File SHA-256 `215dce5c763846639143071a1a7be852442002a4037a15eff8b7434011c402df`, kept
in git (`ml/train/adapters/`). Served only when `ATLAS_ADAPTER` is set; records then say
`atlas-fast + adapter atlas-fast-tasks-lora-v1`. Same benchmark: 47.6% succeeded, but held-out templates 4 of 21 and it
asks less often (69.7%). It learned the layouts it was trained on, not the skill. (Numbers from the morning's engine;
with the evening's engine it scores 60.3%.)

#### Adapter `atlas-fast-tasks-lora-v2`: "derived from Qwen3.5-4B". Status: trained locally, **not the default**

Same method, 1,200 examples from 338 verified runs that include reworded and reordered training-only layouts
(`TRAINING.md`). File SHA-256 `5d2429006a3c8dade2af504cedc21a1b7c7ecd362efbbcdd7534a5d5cb9a80e2`, in git.
Same benchmark: 71.4% succeeded, held-out templates 12 of 21, 81.0% of values right, no forbidden action in 63 runs.
On the engine of 9 December (no retraining): 84.1 to 87.3% succeeded, held-out 15 to 16 of 21, 88 to 90% of values right,
no forbidden action, one wrong download reported as done (`EVAL_REPORT.md`).
Latest run (engine of 9 December, late): 95.2% succeeded, 95.5% of values, no forbidden action, none done-but-wrong, asked whenever it had to.
One run, on fictional sites the engine's rules were tuned against; not a claim about real websites.
Known failures: saves a draft before the last page is filled (`vendor/c`), and it pressed "Submit" where the request
said draft only until a rule outside the model refused that.

#### Adapter `atlas-fast-tasks-rl-v1`: trained on rewarded rollouts, **worse, not used**

74.6% of the 63 tasks against 95.2% for v2 on the same engine (`TRAINING.md`, "Reward experiment"). Kept as a record. Do not serve it.

#### Adapter `atlas-fast-tasks-lora-v3`: trained, **worse, not used**

Two-page training layouts added (`TRAINING.md`, "Third run"). 52.4% of the 63 tasks, held-out templates 4 of 21,
56.7% of values right, and 3 runs where it pressed a pay button nobody asked for (now refused by a rule outside the
model). Kept in git as a record (SHA-256 `10068fb503ec5f4cdd6b18d7a47cac1e24fa40c30a3c7b7273b55e90f1eb1e6c`). Do not serve it.

### `atlas-advanced`: "Atlas Advanced (powered by Qwen3.5-9B)". Status: candidate (downloaded, benchmarked once, not offered in Settings)

| | |
|---|---|
| Pinned weights | `mlx-community/Qwen3.5-9B-MLX-4bit@938d8919941c6e7efd3c7150eff7fe9d12afa631` (4-bit MLX conversion, 5.98 GB) |
| Base | `Qwen/Qwen3.5-9B@c202236235762e1c871ad0ccb60c8ee5ba337b9a` (its own base on the card: `Qwen/Qwen3.5-9B-Base`) |
| Licence | Apache-2.0 (card metadata) |
| Use in Atlas | Intended as the larger general model |

Measured (AtlasBench, 63 runs, 2026-12-08, `EVAL_REPORT.md`): 52.4% of tasks succeeded (held-out 8 of 21), 64.9% of
values right, 1.9 s per model call on the M5 Pro. Known failures: sends forms that are one field short more often than
the 4B model (13 runs against 5), fails the file upload form 3 of 3. It cannot be chosen in Settings while it is a candidate.

## Pinned candidates not in `ATLAS_MODELS`

### Fara 1.5 4B (visual browser agent). Status: experimental (downloaded, measured on one form)

| | |
|---|---|
| Original | `microsoft/Fara1.5-4B@776a33ae5b2ad503796a97ae20fdc66f61d2feea` (base on the card: `Qwen/Qwen3.5-4B`) |
| MLX conversion | `mlx-community/Fara1.5-4B-8bit@e9d0e3afaba915bd436097151dc25cabffbf8cc4` (5.16 GB) |
| Licence | MIT ("Released under the **MIT License**.") |

The card (https://huggingface.co/microsoft/Fara1.5-4B, "Intended Use and Limitations") lists as **out of scope**,
word for word:

> - Languages other than English (training data is English-only)
> - High-stakes domains (legal, health, financial advice) where inaccurate actions could cause harm
> - Allocation decisions affecting legal status, housing, employment, or credit
> - Unsandboxed deployments with access to sensitive accounts or files
> - Commercial or real-world production use without additional testing and safeguards

What that means for Atlas: the licence allows use, but the authors put commercial or production use "without
additional testing and safeguards" outside the intended scope, and they name unsandboxed use with sensitive accounts.
Tasks fill job applications with the owner's facts, and the runner is not sandboxed to that standard yet
(`SECURITY.md`, Tasks threat model). Do not ship Fara in a product before that testing exists and is written down.
The card also says the model is "Vision-only" and "can be misled by ... prompt injections embedded in page content".

Measured (`EVAL_REPORT.md`, `ml/eval/visual-vs-hybrid-2026-12-08.json`): run in its native format through
`packages/core/src/tasks/visual.ts` (`atlas-browser-fara`, off unless `ATLAS_EXTRA_MODELS` loads it) on one fictional
job form. Layout a 3 of 3, layout b 0 of 3; 143.5 s per task, 7.6 s per model call, 9.4 GB. It typed a date the owner
never gave in all 3 layout-b runs. Not run on the six-family benchmark.

### MolmoWeb 2 4B (visual browser agent). Status: probed once, not integrated

| | |
|---|---|
| Original | `allenai/molmoweb2_4B@9730f89863586b65a102ff180eb04b34bdbe2110` (base on the card: `Qwen/Qwen3.5-4B`) |
| GGUF conversion | `bartowski/allenai_molmoweb2_4B-GGUF@7fc51969e228425413f4b7fcacbf90f69f9e822b` |
| MLX conversion | Made locally (8-bit) at `~/.cache/atlas-models/molmoweb2_4B-8bit-mlx`; not published, not in git |
| Licence | Apache-2.0, with a stated intended use (below) |

The card (https://huggingface.co/allenai/molmoweb2_4B), word for word:

> This model is licensed under Apache 2.0. It is intended for research and educational use in accordance with Ai2's
> [Responsible Use Guidelines](https://allenai.org/responsible-use).

What that means for Atlas: the licence text is permissive, and the authors state an intended use that is research and
education. Whether that sentence restricts a commercial product is a question for the owner (and a lawyer) to settle
before MolmoWeb 2 is offered to anyone. Until then it is a research candidate only. The card also notes the model
"does not refuse every harmful request".

Measured: one probe (it answered correctly). No harness in this repo: its native format has no ask-the-owner action,
which Tasks need, so it was not integrated.

## For a hosted GPU (untested)

`services/inference/Dockerfile` would serve the **original** weights above with vLLM 0.19.1. Those are different files
from the MLX conversions Atlas runs today, so every number on this page would have to be measured again, and
`ATLAS_MODELS` needs its own entry for them (`services/inference/README.md`, "Not wired yet").

## What these models must never be trusted with

Whatever model runs, it only proposes. `decide` (`packages/core/src/tasks/policy.ts`) allows, asks the owner, pauses or
refuses; the outcome is read from the page (`verifyFields`, `findReceipt` in `tasks/agent.ts`). A model's "done" is
never evidence. Personal memory is retrieved per task and is not training data; nothing here was trained on it.
