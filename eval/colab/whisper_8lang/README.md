# BEL-413 Wave 1.2B: On-Device 8-Language (+zh/en Replay) Low-Volume Whisper Distillation

Reproducible pipeline for distilling & fine-tuning MIT-licensed `whisper-small` (12-enc + 12-dec, 241.7M) using frozen MIT `whisper-large-v3-turbo` (809M) clean-audio soft-logit KL + gold cross-entropy across the 8 SenseVoice-missing BelliedMonkey languages (`th, ar, ru, fr, de, es, pt, it` at 80% weight) plus `zh/en` bilingual-conversation replay (20% weight) under compound low-volume speakerphone degradation (`vol38_quiet / vol58_pip / noise5db_babble`) and pure-noise anti-hallucination supervision.

## Files

- `metrics_12lang.py` — 12-language ASR error-rate evaluator (`zh/yue/ja/ko/th` CER, `ar` tashkeel-stripped WER, `en/ru/fr/de/es/pt/it` Unicode WER, `mixed` MER).
- `export_whisper_sherpa.py` — Strict HuggingFace `WhisperForConditionalGeneration` → `sherpa-onnx` QUInt8 ONNX exporter (`max_abs_diff < 2.5e-5`, dynamic `positional_embedding[:x.shape[1]]` slice for variable-length `tail_paddings`, `MatMul + Gather` QUInt8 decoder shrinking decoder size by 120 MB, exact `blank_id` metadata, zero brand strings).
- `bench_whisper_zeroshot_colab.py` — 10-language zero-shot benchmark comparing `whisper-small` (BF16 & `sherpa-onnx` INT8) vs `whisper-large-v3-turbo` teacher ceiling and exporting both 12-dec & 4-dec skeletons for real Apple Silicon RTF comparison.
- `train_whisper_8lang_colab.py` — 3-epoch Colab L4 trainer (`google/fleurs` CC-BY-4.0 + `fsicoli/common_voice_17_0` CC0-1.0 + `AISHELL-1` Apache-2.0 + `LibriSpeech` CC-BY-4.0) with aligned `0..50257` shared-vocab soft-logit KL distillation from frozen `whisper-large-v3-turbo`, 2% pure-noise silence guard (`20/20` zero hallucinations), `sherpa-onnx` QUInt8 export, and full 10-language evaluation (`max_tokens_per_second=24` for Thai/Arabic UTF-8 BPE safety).
- `train_whisper_12lang_v3_colab.py` — `BEL-450` full 12-language (`76.5%` 8-lang + `23.5%` `zh/en/ja/ko` replay, 35% clean anchor, adaptive `0.85/0.55` KL + L2-SP) trainer eliminating `v1`'s cross-pack `ko`/`ja` catastrophic forgetting while holding `20/20` zero-hallucination silence guard and low-volume gains.
- `verify_macos_whisper.swift` — Apple Silicon macOS native verifier compiling directly against vendored `SherpaOnnxC.framework` + `onnxruntime.framework` (`avgRTF = 0.148–0.204` at `threads=2`, `loadMs = 650–847 ms`).
