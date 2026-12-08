#!/bin/sh
# Atlas's own model service: open weights served on this computer by mlx-vlm (OpenAI-compatible API on 127.0.0.1).
# Usage: services/inference/start.sh [port]      First run downloads the pinned weights (about 3 GB) and installs mlx-vlm.
# The repo@revision pairs below must match ATLAS_MODELS in packages/core/src/ai/atlas.ts.
# More pins (space separated) come from ATLAS_EXTRA_MODELS. The screenshot-driven task model "atlas-browser-fara"
# (packages/core/src/tasks/visual.ts, 5 GB more) is one of them:
#   ATLAS_EXTRA_MODELS="mlx-community/Fara1.5-4B-8bit@e9d0e3afaba915bd436097151dc25cabffbf8cc4" services/inference/start.sh
# The service keeps one model in memory at a time and swaps on request (about 9.4 GB at peak with Fara, 4.8 GB with the default).
set -eu
cd "$(dirname "$0")"
PORT="${1:-8484}"
PINS="mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ecf65426fc3306969496342d504bfa13f3 ${ATLAS_EXTRA_MODELS:-}"
[ -x .venv/bin/python ] || { uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python -r requirements.txt; }
HUB="${HF_HOME:-$HOME/.cache/huggingface}/hub"
for pin in $PINS; do
  repo="${pin%@*}"; rev="${pin#*@}"; dir="$HUB/models--$(echo "$repo" | sed 's|/|--|g')"
  [ -d "$dir/snapshots/$rev" ] || HF_HUB_DISABLE_TELEMETRY=1 .venv/bin/hf download "$repo" --revision "$rev"
  # Point the repo's name at exactly the pinned revision, so the server (run offline below) can load nothing else.
  mkdir -p "$dir/refs" && printf '%s' "$rev" > "$dir/refs/main"
done
first="${PINS%% *}"
# Offline: the server can only load what was pinned above, and sends nothing out.
# ATLAS_ADAPTER: a folder with a LoRA adapter Atlas trained (ml/train/train.sh), applied on top of the pinned base model.
ADAPTER="${ATLAS_ADAPTER:-}"
[ -z "$ADAPTER" ] || case "$ADAPTER" in /*) ;; *) ADAPTER="$OLDPWD/$ADAPTER" ;; esac
HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 exec .venv/bin/python -m mlx_vlm.server --host 127.0.0.1 --port "$PORT" --model "${first%@*}" ${ADAPTER:+--adapter-path "$ADAPTER"}
