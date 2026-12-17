# Colab GPU & Neural Evaluator Toolkit (`BEL-411`)

Reproducible local-to-Colab workflow using Google's official `google-colab-cli` (`colab`, Apache-2.0) for:
1. **`$0` Offline Neural MT Evaluation** (`google/metricx-24-hybrid-large-v2p6` & `xl-v2p6`, both Apache-2.0, ungated, QE reference-free) calibrated against BM-Bench's 40-item blind human audit (`human-audit.csv`).
2. **Pre-Flight Compliance & License Gating** (`check_license.py` + `license-policy.json`) enforcing:
   - Zero Gemini / closed-API output distillation for model training;
   - Zero `CC-BY-NC` / proprietary weights or corpora in `commercial_shippable` builds;
   - Zero user private data (`AGENTS.md` Rule 4/5);
   - China-flavor brand/host cleanliness (`china_compatible: true`).
3. **Resumable 24h Colab Training Skeleton** (`train_checkpoint_template.py`) with atomic checkpoint sync and `MANIFEST.json`-compatible SHA-256 ledgers.

## 1. One-Time Authentication (Recommended: ADC for Headless Automation)

```bash
# Install official Google Colab CLI
uv tool install google-colab-cli

# Option A (Recommended for agents / scripts): ADC with required 4 scopes
gcloud auth application-default login \
  --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory
colab --auth=adc usage

# Option B (Default interactive OAuth2 cached in macOS Keychain)
colab usage
```

## 2. Quick Workflow: Probe Ultra GPU & Score BM-Bench M2/M2b at `$0`

```bash
# 1) Pre-flight license gate
python3 eval/colab/check_license.py eval/colab/manifests/bel411-metricx24-eval.json

# 2) Pack 972 M2 + 128 M2b frozen translations (deduplicated)
python3 eval/colab/pack_bm_bench_mt.py

# 3) Spin up GPU session, probe hardware, upload packed JSONL, score with MetricX-24-QE, stop VM
colab --auth=adc new -s bel411-eval --gpu L4
colab --auth=adc exec -s bel411-eval -f eval/colab/probe_ultra_env.py
colab --auth=adc upload .local/bel411-colab-work/metricx_unique_inputs.jsonl /content/metricx_unique_inputs.jsonl -s bel411-eval
colab --auth=adc exec -s bel411-eval -f eval/colab/score_metricx24_colab.py
colab --auth=adc download /content/ultra_env_probe.json .local/bel411-colab-work/ultra_env_probe.json -s bel411-eval
colab --auth=adc download /content/metricx_scores.json .local/bel411-colab-work/metricx_scores.json -s bel411-eval
colab --auth=adc stop -s bel411-eval

# 4) Reconcile locally against 40-item blind human audit
python3 eval/colab/reconcile_neural_vs_human.py \
  --manifest .local/bel411-colab-work/manifest_records.json \
  --scores .local/bel411-colab-work/metricx_scores.json \
  --out-json .local/bel411-colab-work/neural_calibration.json \
  --out-md .local/bel411-colab-work/NEURAL_CALIBRATION_REPORT.md
```

> **Always run `colab stop -s <name>` immediately after downloading outputs** — idle GPU runtimes continue burning Compute Units.
