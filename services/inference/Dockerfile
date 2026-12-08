# Atlas model service for a GPU host: vLLM serving the ORIGINAL pinned weights (not the MLX conversions the Mac uses).
# STATUS: UNTESTED. No GPU and no Docker on the machine this was written on; never built, never run.
# Build:   docker build -f services/inference/Dockerfile -t atlas-inference services/inference
# Run:     see deploy/compose.yml (profile "gpu") and services/inference/README.md.
#
# Version pins (sources re-read on 2026-12-08, see services/inference/README.md):
#   vllm 0.19.1          MolmoWeb 2 card: "Tested with vLLM 0.19.1 on one H100"; Fara 1.5 card: "vllm >= 0.19.1".
#   transformers 5.18.0  allenai/molmoweb README: "We use vLLM 0.19.1 with transformers 5.18.0; newer transformers
#                        releases (e.g. 5.25) fail to start the server".
# Image tag and digest read from Docker Hub (vllm/vllm-openai:v0.19.1) on 2026-12-08.
FROM vllm/vllm-openai:v0.19.1@sha256:2622f38a0aa646c15ccc27bd5033911a58fd94ac69fd8f86aba0692d77cfe5b9

# The vLLM image installs Python packages with "uv pip install --system" (its docker/Dockerfile at tag v0.19.1).
# UNVERIFIED: which transformers version the image already carries, and that this pin installs cleanly over it.
RUN uv pip install --system "transformers==5.18.0"

# Weights are mounted read-only at /models, never baked in and never downloaded by the server.
ENV HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    DO_NOT_TRACK=1 \
    ATLAS_MODEL_DIR="" \
    ATLAS_SERVED_MODEL_NAME="" \
    ATLAS_MAX_MODEL_LEN=32768 \
    ATLAS_VLLM_EXTRA_ARGS=""

EXPOSE 8000
# /health answers 200 without a key once the engine is up (liveness). Readiness = GET /v1/models with the key.
HEALTHCHECK --interval=30s --timeout=10s --start-period=600s --retries=3 CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=5)"]

# The API key is required: the server refuses to start without one. It is read from VLLM_API_KEY (vLLM's own
# variable, equivalent to --api-key) so the key never appears in the process list.
# 0.0.0.0 is inside the container only; deploy/compose.yml publishes the port on one private address, never publicly.
ENTRYPOINT ["/bin/sh", "-c", ": \"${VLLM_API_KEY:?VLLM_API_KEY is required}\"; : \"${ATLAS_MODEL_DIR:?ATLAS_MODEL_DIR is required (a folder under /models)}\"; : \"${ATLAS_SERVED_MODEL_NAME:?ATLAS_SERVED_MODEL_NAME is required}\"; exec vllm serve \"/models/${ATLAS_MODEL_DIR}\" --served-model-name \"${ATLAS_SERVED_MODEL_NAME}\" --host 0.0.0.0 --port 8000 --dtype bfloat16 --max-model-len \"${ATLAS_MAX_MODEL_LEN}\" ${ATLAS_VLLM_EXTRA_ARGS}"]
