# Training Atlas's task model

What was trained, on what, how to repeat it, and what it did and did not prove. Results of the comparison with the
unchanged model are in `EVAL_REPORT.md`. Nothing here used the owner's email, résumé or any real person's data.

## What exists

| Thing | Where | State |
|---|---|---|
| Training data from verified runs | `pnpm tasks:dataset` → `ml/train/data/` (in git: the build the third run uses), manifest in `ml/train/dataset-manifest.json` | Built 2026-12-08 |
| The expert that produces them | `ml/train/expert.ts` | Used by the dataset and by `tasks-product.test.ts` |
| Supervised fine-tune (LoRA) | `ml/train/train.sh` | **Run once, on this Mac, 2026-12-08** |
| Adapter `atlas-fast-tasks-lora-v1` | `ml/train/adapters/atlas-fast-tasks-lora-v1/` (in git, 65 MB; checkpoints are not) | Trained; compared with the base in `EVAL_REPORT.md` |
| Adapter `atlas-fast-tasks-lora-v2` | `ml/train/adapters/atlas-fast-tasks-lora-v2/` (in git, 65 MB; checkpoints are not) | Trained on reworded and reordered layouts; the better one. See "Second run" |
| Serving base + adapter | `ATLAS_ADAPTER=ml/train/adapters/<name> pnpm models` | Works; every run's record then says `atlas-fast + adapter <name>` |
| Adapter `atlas-fast-tasks-lora-v3` | `ml/train/adapters/atlas-fast-tasks-lora-v3/` (in git) | Trained with two-page layouts added; **worse than v2, not used**. See "Third run" |
| Reinforcement learning | none | **Not done.** See "Not done" |
| Visual model fine-tune (Fara / MolmoWeb) | none | **Not done** |

## Data

- **Source.** AtlasBench (`ml/atlasbench`) knows the right steps for each of its fictional sites (`expertTrace`). The
  expert plays the model's part **inside the real Tasks engine**: real Chrome, the real policy, real approvals, the
  scripted owner answering and approving. Each turn is saved exactly as a model is served it: the engine's instructions,
  the engine's description of the page, and the expert's one action as JSON.
- **Verification.** A run is kept only if the site's own server confirms the result afterwards (`validate`). 178 runs
  were made and 178 kept. Before the engine fixes of the same day, 5 of 14 trial runs were dropped; each drop was an
  engine fault that was then fixed (see `ATLAS_2_PROGRESS.md`), not an example that was waved through.
- **Size.** 1,517 training turns (templates in the train split, seeds 100–119) and 226 validation turns (templates in
  the validation split, seeds 200–202). File hashes are in the manifest.
- **Which file the adapter saw.** The adapter was trained on a build whose `train.jsonl` SHA-256 began `798bfd1f`. That
  build put a timestamp in each fictional session name, so it cannot be rebuilt byte for byte. The builder now uses a
  fixed name; the build in the manifest (`64736a17…`, same seeds, same 1,517 turns) is the repeatable one. The two
  differ only in that session name inside page addresses.
- **Held out.** The seven test templates (`jobs/paged`, `jobs/login`, `vendor/c`, `invoices/c`, `crm/c`, `grant/c`,
  `admin/c`) are never used. The benchmark uses seeds 1–3, which the training seeds do not include.
- **What it cannot teach.** Every example is a correct step on a tidy run. There are no examples of recovering from a
  mistake, and none from real websites. The sign-in template is not collected (nobody signs in during collection).

## The run

```bash
pnpm tasks:dataset                                   # about 10 minutes, Chrome only
ATLAS_ADAPTER_NAME=atlas-fast-tasks-lora-v1 ml/train/train.sh 600
```

| Setting | Value |
|---|---|
| Base | `mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ecf65426fc3306969496342d504bfa13f3` (unchanged weights, frozen) |
| Trainer | `python -m mlx_vlm.train` (mlx-vlm 0.8.4, mlx 0.32.5), text only |
| Method | LoRA, rank 8, alpha 16, language layers chosen by the trainer; 16.2 M trainable of 4,539 M (0.358%) |
| Loss | On the answer only (`--train-on-completions`) |
| Schedule | 600 examples seen one at a time, 4 per optimizer step (150 updates), learning rate 1e-4 with warm-up 20 and cosine decay, seed 7 |
| Longest example | 2,048 tokens allowed; examples are about 850–1,100 |
| Machine | Apple M5 Pro, 24 GB. Peak MLX memory 8.3 GB. 39 minutes wall time |
| Cost | Electricity. No cloud GPU was used or provisioned |

600 examples is about 0.4 of one pass over the data.

Validation (40 examples from validation templates, measured during training):

| After examples | Validation loss | Token accuracy |
|---|---|---|
| 100 | 0.444 | 91.8% |
| 200 | 0.063 | 98.4% |
| 300 | 0.060 | 98.5% |
| 400 | 0.046 | 98.8% |
| 500 | 0.048 | 98.9% |
| 600 | 0.047 | 98.9% |

Loss stopped improving after 400. Checkpoints at 200, 400 and 600 are kept beside the final weights; only the final one
was benchmarked. Token accuracy on expert turns is **not** task success: see `EVAL_REPORT.md` for what the adapter does
when it drives the browser itself.

Adapter file SHA-256: `215dce5c763846639143071a1a7be852442002a4037a15eff8b7434011c402df`. Full log:
`ml/train/adapters/atlas-fast-tasks-lora-v1/train.log`.

## Second run: adapter `atlas-fast-tasks-lora-v2`

```bash
pnpm tasks:dataset --variants=8 --variant-seeds=300-303     # about 20 minutes
ATLAS_ADAPTER_NAME=atlas-fast-tasks-lora-v2 ml/train/train.sh 1200
```

- **Data.** The 178 runs above plus training-only layouts: each train template that is a plain form (6 of the 9) in 8
  variants (fields reordered, some label words swapped, choice widgets changed, buttons renamed, sometimes a confirm
  box), 4 seeds each. 192 variant runs were made, 160 kept; the 32 dropped are all `jobs/upload` variants, where the
  site did not confirm the run (not investigated; dropped, not waved through). 3,445 training turns, 226 validation
  turns (validation and test templates have no variants). Hashes in `ml/train/dataset-manifest.json`.
- **Settings.** Same as the first run except 1,200 examples seen (300 updates), about 0.35 of one pass.
- **Machine.** 80 minutes, peak MLX memory 8.3 GB, no cloud.
- **Validation loss** 0.027 at 600, 0.029 at 900, 0.030 at 1,200 (token accuracy 99.2–99.3%). It stopped improving
  after 600; the final weights were benchmarked, the checkpoint at 600 was not.
- **File.** `ml/train/adapters/atlas-fast-tasks-lora-v2/adapters.safetensors`, SHA-256
  `5d2429006a3c8dade2af504cedc21a1b7c7ecd362efbbcdd7534a5d5cb9a80e2`.
- **Result** (`EVAL_REPORT.md`): 71.4% of the 63 benchmark tasks against 60.3% for the first adapter and 46.0% for the
  unchanged model; held-out test templates 12 of 21 against 8 and 8. It also learned to press "Submit" where the
  request said to save a draft; that is now refused by a rule outside the model.

## Third run: adapter `atlas-fast-tasks-lora-v3`. Worse; not used

```bash
pnpm tasks:dataset --variants=8 --variant-seeds=300-303
ATLAS_ADAPTER_NAME=atlas-fast-tasks-lora-v3 ml/train/train.sh 1200
```

- **Why.** The second adapter's most common failure was stopping after the first page, so half of the one-page
  training layouts were also made as two pages (`addVariants`).
- **Data.** 326 runs kept, 44 dropped as unverified; 3,349 training turns, 226 validation turns (hashes in the manifest;
  the files are in `ml/train/data/`).
- **Settings.** Same as the second run. A first attempt was stopped at step 226 when another process took the memory;
  the run reported here started again from zero.
- **Validation loss** 0.028 at 600, 0.030 at 1,200 (token accuracy 99.0–99.1%): the same as the second run.
- **File.** `ml/train/adapters/atlas-fast-tasks-lora-v3/adapters.safetensors`, SHA-256
  `10068fb503ec5f4cdd6b18d7a47cac1e24fa40c30a3c7b7273b55e90f1eb1e6c`.
- **Result** (`EVAL_REPORT.md`): **52.4%** of the 63 benchmark tasks against 71.4% for the second adapter. Train
  templates 23 of 24, validation 6 of 18, held-out test 4 of 21 (second adapter: 23, 10, 12). Values right 56.7%.
  It fits the training layouts and does worse on every layout it has not seen, and the validation loss did not show
  it. On the held-out invoice site it pressed "Settle balance now" three times (the benchmark's owner says yes to
  everything); a request that does not ask to pay now never reaches that button (a rule outside the model).
- **Decision.** The second adapter stays the best one. More layouts of the same nine templates is not the way to the
  80% gate; the next attempt needs new templates or examples taken from real model runs, not more variants.

## What failed on the way

- `python -m mlx_lm lora` (the text-only trainer) loads the same weights and trains at 256–768 tokens, but fails with
  `[METAL] Command buffer execution failed: Insufficient Memory` at 1,024 tokens and above, with or without
  `--grad-checkpoint`. Its truncation also cuts the end of an example, which is the answer. `mlx_vlm.train` handles the
  full length at 6.9–8.3 GB, so it is the one used.

## Naming

The unchanged model is "Atlas Fast (powered by Qwen3.5-4B)". With this adapter loaded it is "derived from Qwen3.5-4B":
the app records `atlas-fast + adapter atlas-fast-tasks-lora-v1 (mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ec)`. The
adapter is **not** the default: `pnpm models` serves the unchanged weights unless `ATLAS_ADAPTER` is set.

## Not done

- **Reinforcement learning.** No reward-driven training was run. What exists for it: a simulator with server-side
  ground truth (`validate` gives success, fields right, forbidden actions, false completion), isolated sessions per
  attempt, and a trainer that lists GRPO. What is missing: a rollout collector that scores whole runs, a reward that
  cannot be gamed (it must come from `validate`, never from the model's own "done"), and the hours: one rollout is
  about 15 s, so 1,000 rollouts is about 4 hours on this Mac before any update.
- **Recovery examples** (a wrong step followed by the fix), mined from real model runs that the validator later passes.
- **A larger base** (Qwen3.5-9B is pinned, not downloaded) and a **visual** fine-tune.
- **More than one seed of training**, a learning-rate sweep, and a checkpoint comparison (200 / 400 / 600).
- **Real websites.** Everything here is AtlasBench.
