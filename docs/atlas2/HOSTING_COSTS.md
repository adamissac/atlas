# Atlas 2.0 hosting costs

Prices looked up on **2026-12-08**. **Nothing was provisioned and no money was spent.** Renting any of this needs the
owner's approval and a budget cap set first (see "Before spending anything").

Every price below was read from the provider's own page or price file on that date. Prices change; re-check before
deciding. Where a price could not be read it says "not confirmed". Taxes, storage, and data transfer are not included.

## 1. GPU for the model service (24 GB class)

| Option | GPU (VRAM) | Published price | Always on, 730 h | Source |
|---|---|---|---|---|
| AWS `g6.xlarge`, on-demand, us-east-1, Linux | NVIDIA L4 (24 GB), 4 vCPU, 16 GiB | $0.8048 / h | $587.50 | AWS price file [1] |
| AWS `g5.xlarge`, on-demand, us-east-1, Linux | NVIDIA A10G (24 GB), 4 vCPU, 16 GiB | $1.0060 / h | $734.38 | AWS price file [1] |
| AWS `g6e.xlarge`, on-demand, us-east-1, Linux | NVIDIA L40S (48 GB), 4 vCPU, 32 GiB | $1.8610 / h | $1,358.53 | AWS price file [1] |
| RunPod Secure Cloud | RTX A5000 (24 GB), 9 vCPU, 25 GB | $0.27 / h | $197.10 | RunPod pricing [2] |
| RunPod Secure Cloud | L4 (24 GB), 12 vCPU, 50 GB | $0.69 / h | $503.70 | RunPod pricing [2] |
| RunPod Secure Cloud | L40S (48 GB), 16 vCPU, 94 GB | $1.09 / h | $795.70 | RunPod pricing [2] |
| RunPod Community Cloud | RTX A5000 / L4 / L40S | $0.16 / $0.44 / $0.79 / h | $116.80 / $321.20 / $576.70 | RunPod pricing, page metadata [2] |
| Lambda instances | NVIDIA Quadro RTX 6000 (24 GB), 14 vCPU, 46 GiB | $0.69 / h | $503.70 | Lambda pricing [3] |
| Lambda instances | NVIDIA A10 (24 GB), 30 vCPU, 226 GiB | $1.29 / h | $941.70 | Lambda pricing [3] |
| Google Cloud, L4 | NVIDIA L4 (24 GB) | not confirmed | not confirmed | page too long to read with the tools used [4] |

"Always on" is the hourly price times 730. It is arithmetic, not a quote.

Notes that matter for the choice:

- The GPU model per AWS instance family is from AWS's instance pages [5]; the price file lists price, vCPU and memory.
- RunPod's Community Cloud runs on third-party hosts. It is not a fit for a service that sees the owner's facts.
  The Community prices come from structured data in the page, not the visible price cards.
- Lambda's page calls these "Instances" (self-serve), prices "plus applicable sales tax/VAT/GST".
- **Whether the 9B model fits a 24 GB card is not measured.** The original `Qwen/Qwen3.5-9B` weights are 19.31 GB of
  safetensors (Hugging Face file listing, 2026-12-08), before any context memory. If it does not fit in bf16, the
  options are a 48 GB card (the L40S rows) or a quantized build, which would be different weights and need its own
  pin and model-card entry. The 4B originals are 9.32 GB.

## 2. Compute for the Tasks runner (browser)

`deploy/compose.yml` limits the runner to 2 CPUs and 4 GB.

| Option | Size | Published price | Always on | Source |
|---|---|---|---|---|
| AWS `t3.medium`, on-demand, us-east-1, Linux | 2 vCPU (burstable), 4 GiB | $0.0416 / h | $30.37 (730 h) | AWS price file [1] |
| AWS `c7i.large`, on-demand, us-east-1, Linux | 2 vCPU, 4 GiB | $0.08925 / h | $65.15 (730 h) | AWS price file [1] |
| Fly.io Machine `performance-2x`, iad/ewr | 2 dedicated vCPU, 4 GB | $66.00 / month | $66.00 | Fly.io pricing [6] |
| Fly.io Machine `shared-cpu-2x`, iad/ewr | 2 shared vCPU, 2 GB (+ $6.00 / GB / month extra RAM) | $13.39 / month | $13.39 (2 GB); 4 GB = $25.39 by the page's own RAM rate | Fly.io pricing [6] |

Whether a burstable or shared CPU is enough for Chromium under real tasks is not measured.

## 3. Cost per task: an estimate from local measurements

**Measured** (this Mac, Apple M5 Pro, `atlas-fast` = Qwen3.5-4B, 4-bit MLX; copied from `ATLAS_2_PROGRESS.md`):

- One whole task (fill 6 fields, 1 question, check): **12-21 s, 8-12 model calls, 6-10k tokens in**.
- One browser step: about **0.95 s per model call, 700-900 tokens in, ~55 out**.
- n = 8 runs, one form family, a scripted owner who answers at once.

**Not measured:** anything hosted. No GPU was rented, so tokens per second, time to first token, concurrency and
cold-start time on an L4, A10G, A5000 or L40S are unknown, and so is the 9B model's speed anywhere.

A rented GPU is billed by the hour, not by the token. So the cost of a task is the GPU time it occupies:

```
GPU cost per task = hourly price x (seconds the GPU is busy for the task) / 3600
```

**Assumption A (stated, not measured):** the hosted GPU is busy for the task's whole local wall-clock time, 12-21 s,
and serves one task at a time. This borrows a Mac measurement of a different build of the 4B model. It is a
placeholder until a hosted run replaces it.

| GPU option | Price / h | 12 s task | 21 s task | Idle cost per day |
|---|---|---|---|---|
| RunPod Secure, RTX A5000 | $0.27 | $0.0009 | $0.0016 | $6.48 |
| RunPod Secure, L4 / Lambda RTX 6000 | $0.69 | $0.0023 | $0.0040 | $16.56 |
| AWS `g6.xlarge` (L4) | $0.8048 | $0.0027 | $0.0047 | $19.32 |
| AWS `g5.xlarge` (A10G) | $1.0060 | $0.0034 | $0.0059 | $24.14 |

Runner cost on the same assumption is small: `t3.medium` at $0.0416 / h is $0.0001-0.0002 for 12-21 s. A task that
waits for the owner keeps its browser open for up to `budget.maxMinutes` (default 15): 15 minutes of `t3.medium` is
$0.0104, and the GPU is not in use while it waits.

**What the table really says:** under these assumptions a single task costs well under one cent of GPU time, and the
bill is almost entirely **idle time**. One always-on `g6.xlarge` is $587.50 a month whether it runs 10 tasks or
10,000. At 1,000 tasks a month that is about $0.59 a task; at 100 tasks, about $5.88. The cheapest correct setup
for a single owner is the one that already works: the model on the owner's Mac (electricity only). A rented GPU
makes sense only with enough volume, or if it is started for a batch and stopped afterwards (cold-start time and
the provider's minimum billing period: not confirmed).

## Before spending anything

1. The owner approves a provider, an instance type and a **monthly budget cap**, in writing.
2. A billing alert and a hard limit are set at the provider before the first instance starts.
3. One measured run replaces Assumption A: the same AtlasBench seeds, tokens per second and seconds per task on the
   chosen GPU, and whether the 9B fits. Record it in `ATLAS_2_PROGRESS.md`.
4. The instance is stopped when the measurement ends. An always-on service is a separate decision.

## Sources (all read 2026-12-08)

1. AWS EC2 on-demand price file for US East (N. Virginia), Linux, the file the pricing page itself loads:
   `https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/US%20East%20(N.%20Virginia)/Linux/index.json`
   (Last-Modified 2026-12-07). Page: https://aws.amazon.com/ec2/pricing/on-demand/
2. https://www.runpod.io/pricing
3. https://lambda.com/pricing
4. https://cloud.google.com/compute/gpus-pricing (not readable with the tools used; price not confirmed)
5. https://aws.amazon.com/ec2/instance-types/g6/ , `/g5/` , `/g6e/` (GPU model per family; these pages were not re-read today)
6. https://docs.fly.io/about/pricing
