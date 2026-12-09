#!/bin/sh
# LoRA fine-tune of Atlas Fast (the pinned Qwen3.5-4B 4-bit weights) on the verified AtlasBench trajectories.
# Runs on this Mac with mlx-vlm's trainer (the runtime that also serves the model). Text only: the hybrid policy reads
# Atlas's element list, not the screenshot. Loss is taken on the answer (the action) only.
#   1. pnpm tasks:dataset            builds ml/train/data/{train,valid}.jsonl (fictional data, verified runs only)
#   2. ml/train/train.sh [iters]     writes ml/train/adapters/<name>/adapters.safetensors + train.log
#   3. ATLAS_ADAPTER=ml/train/adapters/<name> services/inference/start.sh     serves base + adapter
#   4. pnpm tasks:eval --split=test  compare with the base model's numbers before believing anything
set -eu
cd "$(dirname "$0")"
ITERS="${1:-600}"
NAME="${ATLAS_ADAPTER_NAME:-atlas-fast-tasks-lora-$(date +%Y%m%d)}"
REV=32f3e8ecf65426fc3306969496342d504bfa13f3
MODEL="${HF_HOME:-$HOME/.cache/huggingface}/hub/models--mlx-community--Qwen3.5-4B-MLX-4bit/snapshots/$REV"
DATA="${ATLAS_TRAIN_DATA:-data}"
[ -f "$DATA/train.jsonl" ] || { echo "No data. Run: pnpm tasks:dataset"; exit 1; }
mkdir -p "adapters/$NAME"
HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 ../../services/inference/.venv/bin/python -m mlx_vlm.train \
  --model "$MODEL" --data "$DATA" --train-type lora --lora-rank 8 --lora-alpha 16 \
  --iters "$ITERS" --batch-size 1 --gradient-accumulation-steps 4 --learning-rate 1e-4 --lr-schedule cosine_decay --warmup-steps 20 \
  --max-seq-length 2048 --train-on-completions --grad-checkpoint --seed 7 \
  --steps-per-report 20 --steps-per-eval 100 --val-batches 40 --steps-per-save 200 --max-memory-gb 14 \
  --progress-file "adapters/$NAME/progress.jsonl" --output-path "adapters/$NAME" 2>&1 | tee "adapters/$NAME/train.log"
