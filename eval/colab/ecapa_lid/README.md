# BEL-412: On-Device 12-Language ECAPA-TDNN LID Fine-Tuning & CoreML Export

Reproducible pipeline for fine-tuning Apache-2.0 `speechbrain/lang-id-voxlingua107-ecapa` (21M) to BelliedMonkey's 12 listen languages (`zh, en, ja, ko, fr, de, es, pt, it, ru, ar, th`) under low-volume PiP (`BEL-379`), room reverb, speaker bandpass, 5 dB noise, and short windows (`0.5s–2.0s`), then exporting a zero-code-change drop-in Apple CoreML `.mlmodelc` bundle compatible with `app/native/lid-ecapa.swift`.

## Files

- `ecapa_frontend.py` — Bit-exact Python twin of `app/native/lid-ecapa.swift` (`16 kHz`, `N_FFT=400`, `HOP=160`, `60` mels, `±200` zero pad, periodic Hamming, SpeechBrain symmetric lower-sideband filterbank, `10*log10(max(mel, 1e-10))`, `max-80 dB` floor).
- `augmentations.py` — Fixed-duration acoustic degradation simulating phone/laptop speaker playback (`vol 58` `-18 dBFS`, quiet pickup `-32 dBFS`, synthetic RIR reverb `RT60 0.15–0.55s`, speaker bandpass, `pink/babble/road/hvac` noise `2–20 dB SNR`).
- `ecapa_model.py` — Pure-PyTorch SpeechBrain-exact `ECAPA_TDNN` + `XvectorClassifier` (`strict=True` weight loading, zero SpeechBrain runtime dependency, in-graph utterance mean normalization, `107 → 12` head slicer, CoreML export wrapper with baked LLR temperature).
- `train_ecapa_lid_colab.py` — Colab L4/A100 trainer (`v3`: multi-corpus `google/fleurs` CC-BY-4.0 + `fsicoli/common_voice_17_0` CC0-1.0 with anti-aliased `resample_poly` 16 kHz, zero-padding `BalancedDurationBatchSampler`, frozen `blocks[0..2]` BatchNorm stats, 6,628h clean-teacher cross-view KL distillation, L2-SP anchor, per-language Clean 1.0s non-regression dev gate, dev FAR-constrained `T_policy` sweep, and dual held-out evaluation on `FLEURS test` + `Common Voice 17.0 test`).
- `export_coreml_mac.py` — macOS exporter converting `.pt` → mixed-precision CoreML `MLProgram` (`FP16` conv/linear + `FP32` ASP/stats, `~40.8 MB`) → `.mlmodelc` via `xcrun coremlcompiler` + `labels.json` + PyTorch parity reference.
- `verify_swift_parity.swift` — macOS Swift CoreML verifier measuring `.cpuOnly` (iOS background PiP mode per `BEL-370`) & `.all` latency across `0.5s / 1.0s / 2.0s / 4.0s` windows and checking Swift-vs-Python parity.

## Reproduction

1. **Train on Colab L4** (uploads 4 Python modules and executes `train_ecapa_lid_colab.py` inside a Colab L4 session; consumes ~2 CUs):
   ```bash
   python3 -u /content/train_ecapa_lid_colab.py
   ```
   Outputs `/content/bel412_out/ecapa_12lang_best.pt` and `/content/bel412_out/bel412_ecapa_eval.json`.
2. **Export CoreML `.mlmodelc` on macOS**:
   ```bash
   uv run --python 3.12 --with torch --with coremltools --with numpy \
     eval/colab/ecapa_lid/export_coreml_mac.py \
     --ckpt .local/bel412-ecapa-work/ecapa_12lang_best.pt \
     --out-dir .local/bel412-ecapa-work/coreml_bundle
   ```
3. **Verify Swift CoreML parity & latency on macOS**:
   ```bash
   swift eval/colab/ecapa_lid/verify_swift_parity.swift \
     .local/bel412-ecapa-work/coreml_bundle \
     .local/bel412-ecapa-work/coreml_bundle/swift_parity_ref.json
   ```

See archived experimental report and honest blockers at [`docs/qa/experiments/bel412-ecapa-12lang-20261217/REPORT.md`](../../../docs/qa/experiments/bel412-ecapa-12lang-20261217/REPORT.md) and [`models/ecapa-12lang-lid.md`](../../../models/ecapa-12lang-lid.md).
