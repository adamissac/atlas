# Atlas model service

Two ways to serve Atlas's models. Both speak the OpenAI-compatible API that `AtlasProvider`
(`packages/core/src/ai/atlas.ts`) calls at `ATLAS_INFERENCE_URL` with `ATLAS_INFERENCE_KEY`.

| | Where | Runtime | Weights | State |
|---|---|---|---|---|
| `start.sh` (`pnpm models`) | The owner's Mac, `127.0.0.1:8484` | mlx-vlm 0.8.4 (`requirements.txt`) | MLX 4-bit conversions, pinned by revision, server offline | Running and measured (`ATLAS_2_PROGRESS.md`) |
| `Dockerfile` | A GPU host | vLLM 0.19.1 + transformers 5.18.0 | The original weights, mounted read-only | **Untested.** Never built, never run: no GPU and no Docker here |

Nothing was provisioned. Renting a GPU needs the owner's approved budget cap (`docs/atlas2/HOSTING_COSTS.md`).

## Version pins and where they come from (re-read 2026-12-08)

| Pin | Source | What it says |
|---|---|---|
| `vllm==0.19.1` | https://huggingface.co/allenai/molmoweb2_4B (Quick Start) | "MolmoWeb2 is a standard Qwen3.5 checkpoint and serves directly with vLLM" … "Tested with vLLM 0.19.1 on one H100." |
| `vllm==0.19.1`, `transformers==5.18.0` | https://github.com/allenai/molmoweb (README) | "We use vLLM 0.19.1 with transformers 5.18.0; newer transformers releases (e.g. 5.25) fail to start the server" |
| `vllm >= 0.19.1` | https://huggingface.co/microsoft/Fara1.5-4B (Requirements) | "`torch >= 2.11.0`", "`transformers >= 5.2.0`", "`vllm >= 0.19.1`" |
| `--reasoning-parser qwen3` | https://huggingface.co/Qwen/Qwen3.5-9B and `/Qwen3.5-4B` (vLLM section) | `vllm serve Qwen/Qwen3.5-9B --port 8000 --tensor-parallel-size 1 --max-model-len 262144 --reasoning-parser qwen3` |
| Image `vllm/vllm-openai:v0.19.1@sha256:2622f38a…e5b9` | https://hub.docker.com/r/vllm/vllm-openai/tags (registry API) | Tag exists, pushed 2026-04-18, amd64 and arm64 |

Checked in vLLM's source at tag `v0.19.1`: the image's entrypoint is `vllm serve`; `--api-key` and `VLLM_API_KEY`
exist (`entrypoints/openai/cli_args.py`); `--default-chat-template-kwargs` exists; the `qwen3` reasoning parser is
registered; `GET /health` exists; `requirements/common.txt` allows transformers 5.18.0.

**UNVERIFIED** (the cards disagree, and nothing was run):

- The Qwen3.5 cards say "vLLM from the main branch of the open-source repository is required for Qwen3.5" (nightly
  wheels). The MolmoWeb 2 card serves a Qwen3.5 checkpoint on 0.19.1. Whether the Qwen3.5 originals load on 0.19.1
  is not known. vLLM's newest release on PyPI today is 0.35.0; moving the pin needs its own test.
- Fara 1.5 asks for `torch >= 2.11.0`. vLLM 0.19.1 on PyPI requires `torch==2.10.0`. Fara on this image may need a
  newer vLLM.
- Which transformers version the vLLM image already contains, and that `transformers==5.18.0` installs over it.
- `--gdn-prefill-backend triton` (MolmoWeb 2 card, for hosts without `nvcc`): not looked up in vLLM's source.
- Memory. The original weights are 9.32 GB (Qwen3.5-4B), 19.31 GB (Qwen3.5-9B), 9.08 GB (Fara 1.5 4B) and 9.08 GB
  (MolmoWeb 2 4B) of safetensors (Hugging Face file listings). 19.31 GB of weights on a 24 GB card leaves little for
  context; whether the 9B fits at a useful `--max-model-len` is not measured. `ATLAS_MAX_MODEL_LEN=32768` is a
  starting point, not a result.

## Weights: pinned, mounted, never baked in

On the GPU host, download by exact revision into one folder per model, then mount the parent folder read-only:

```bash
hf download Qwen/Qwen3.5-4B       --revision 851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a --local-dir /srv/atlas-models/Qwen3.5-4B
hf download Qwen/Qwen3.5-9B       --revision c202236235762e1c871ad0ccb60c8ee5ba337b9a --local-dir /srv/atlas-models/Qwen3.5-9B
hf download microsoft/Fara1.5-4B  --revision 776a33ae5b2ad503796a97ae20fdc66f61d2feea --local-dir /srv/atlas-models/Fara1.5-4B
hf download allenai/molmoweb2_4B  --revision 9730f89863586b65a102ff180eb04b34bdbe2110 --local-dir /srv/atlas-models/molmoweb2_4B
```

These four revisions are each repo's current `main` on 2026-12-08 (`https://huggingface.co/api/models/<repo>`,
field `sha`). The server runs with `HF_HUB_OFFLINE=1`, so it can load only what is in `/models`.
(`hf download --revision --local-dir` flags were checked with the local `hf --help`; the downloads were not run.)

## Start (on the GPU host; not run here)

```bash
docker build -f services/inference/Dockerfile -t atlas-inference services/inference
docker compose -f deploy/compose.yml --env-file deploy/.env --profile gpu up inference
curl -fsS http://$ATLAS_INFERENCE_BIND_IP:8000/health                                             # alive
curl -fsS -H "Authorization: Bearer $ATLAS_INFERENCE_KEY" http://$ATLAS_INFERENCE_BIND_IP:8000/v1/models   # ready
```

- **Key required.** The entrypoint stops if `VLLM_API_KEY` is empty. Compose fills it from `ATLAS_INFERENCE_KEY`.
- **Private interface only.** Compose publishes port 8000 on `ATLAS_INFERENCE_BIND_IP` and refuses to start if it is
  not set. Use a VPN or private-subnet address. vLLM has no TLS here; do not put it on a public address.
- **No way out.** Add on the host: `iptables -I DOCKER-USER -i atlas-models0 -m conntrack --ctstate NEW -j DROP`
  (documentation only, not tested). The server needs no outbound connection once the weights are mounted.
- Qwen3.5 thinks before answering by default (model card). Atlas asks for a JSON answer in at most 300 tokens per
  browser step, so set `ATLAS_VLLM_EXTRA_ARGS=--reasoning-parser qwen3 --default-chat-template-kwargs '{"enable_thinking": false}'`
  as a first try. UNVERIFIED on this version.

## Not wired yet

`AtlasProvider` sends `model: <repo>` from `ATLAS_MODELS`, and today both entries are the MLX repos
(`mlx-community/Qwen3.5-4B-MLX-4bit`, `mlx-community/Qwen3.5-9B-MLX-4bit`). vLLM answers only to its
`--served-model-name`. Serving the original weights under an MLX repo's name would make every run record say that
4-bit MLX weights answered when they did not, which breaks the rule that the record says what ran. Before a hosted
service is used, `ATLAS_MODELS` needs an entry (or a per-runtime repo/revision) for the vLLM-served originals, and
`ATLAS_SERVED_MODEL_NAME` must be that entry's `repo`. That is a code change and was left to the owners of `atlas.ts`.

The visual models (Fara 1.5, MolmoWeb 2) each expect their own system prompt and action format (their cards). This
image can serve their weights. A Fara 1.5 harness was being written in `packages/core/src/tasks/visual.ts` on
2026-12-08 (uncommitted, owned by another session); there is none for MolmoWeb 2.
