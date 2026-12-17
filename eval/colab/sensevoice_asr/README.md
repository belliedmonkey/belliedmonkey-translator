# BEL-413 Wave 1.2A: On-Device SenseVoice-Small Low-Volume Speakerphone & ZH/EN Code-Switch Fine-Tuning

Reproducible pipeline for fine-tuning `FunAudioLLM/SenseVoiceSmall` (234M SAN-M CTC, `FunASR-Model-License-1.1` permissive commercial terms) targeting `BEL-379` compound low-volume speakerphone degradation (`vol 38` `-34 dBFS`, `vol 58` `-19 dBFS`, room reverberation, phone speaker bandpass, 5 dB babble noise) and ZH+EN code-switching — exporting a zero-Swift-code-change drop-in `model.int8.onnx` (`QUInt8` dynamic quantization, `239.2 MB`) compatible with `app/native/e1-sensevoice.swift` and vendored `SherpaOnnxC.framework`.

## Winning Recipe (`v4`: Frozen Stage-2 + Pure Discriminative Sequence CTC)

- **100% Frozen Stage-2** (`embed`, `tp_encoders[0..19]`, `tp_norm`, `ctc.ctc_lo` — `76.0M` params in `.eval()`): preserves Alibaba's 400k-hour Mandarin/English/JA/KO/YUE lexical, homophone, punctuation, and ITN brain with zero catastrophic forgetting.
- **Trainable Stage-1 Acoustic Front-End** (`encoders0`, `encoders[0..48]`, `after_norm` — `158.0M` params, `dropout=0.0`, step-0 train-vs-eval `max_abs_diff = 0.00e+00`): trained with pure alignment-free clean-teacher Sequence CTC (`1.0`) + Prefix-4 CE (`0.20`) on degraded speech (zero L1/MSE conditional-mean blurring!) plus clean-anchor-only cosine pin (`0.50`) and 8% commercial-clean spliced ZH+EN code-switching.

## Files

- `sensevoice_frontend.py` — Bit-exact Python twin of `sherpa-onnx` C++ SenseVoice frontend (`*32768` scale, 80-mel Kaldi Fbank, `LFR(7,6)`, fixed `am.mvn` global CMVN; cosine similarity `0.9967` and `6/6` exact round-trip decode match vs shipped `model.int8.onnx`).
- `augmentations.py` — Strictly length-preserving compound speakerphone degradation (zero-delay causal RIR `RT60 0.18–0.58s` × zero-phase phone speaker bandpass × HVAC/pink/babble/road/music `1–16 dB SNR` × `-38..-16 dBFS`) + commercial-clean spliced ZH+EN synthesizer.
- `metrics.py` — BM-Bench M3 aligned CER (`zh/ja/ko/yue`), WER (`en`), and MER (`mixed` ZH+EN).
- `train_sensevoice_colab.py` — Winning `v4` Colab L4 trainer (`AISHELL-1` Apache-2.0 + `LibriSpeech` CC-BY-4.0 + `FLEURS` CC-BY-4.0 + `Common Voice 17` CC0-1.0; `CAiRE/ASCEND` CC-BY-SA-4.0 strictly zero-shot eval-only), `QUInt8` ONNX export, and full real `sherpa_onnx.OfflineRecognizer` INT8 evaluation.
- `verify_macos_sherpa.swift` — Apple Silicon macOS native verifier compiling directly against vendored `SherpaOnnxC.framework` + `onnxruntime.framework` (`avgRTF = 0.0232` at `threads=2`).
