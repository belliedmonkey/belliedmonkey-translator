# BEL-454 · ECAPA-TDNN 12-Lang v3 ONNX 导出与 Apple Silicon ORT 等价性实测报告

- **日期**：2026-12-19
- **关联工单**：`BEL-454`（剥离 `@available(iOS 26.0, macOS 26.0, *)`，将 `BEL-412 v3` ECAPA LID 从 `iOS 18` CoreML 迁至跨系统 ONNX Runtime，解锁 `iOS 16.4 / macOS 13.3` 下限）
- **实测环境**：Apple Silicon Mac，链接仓库现役 vendored **`onnxruntime.framework 1.28.2`**（**零新增二进制**），对比冻结 PyTorch `ecapa_12lang_v3` FP32 参考权重（`T_policy = 0.65` 烘焙进输出层）。
- **现金花费**：`$0.00` BYOK / `$0.00` 免费额度 / `0.00 CUs` Colab。
- **导出脚本**：[`eval/colab/ecapa_lid/export_onnx_mac.py`](../../../../eval/colab/ecapa_lid/export_onnx_mac.py)
- **原始机器读数**：[`parity_report.json`](parity_report.json)

## 1. 变体对照与致命坑捕获

| 变体 | ONNX / ZIP 大小 | PyTorch FP32 最大绝对误差（真实音频） | `Δ\|LLR\|`（门禁 ≤ 0.01） | 裁定 |
|---|---|---|---|---|
| **`ecapa_12lang_v3.onnx` (FP32, opset 17, 单文件)** | **`81.19 MB` / `76.39 MB` zip** | **`0.000067`**（合成 `0.000009`） | **`0.000035`**（比原 CoreML `0.559` 精 8,300×） | **唯一通过门禁 · 选定生产包** |
| `ecapa_12lang_v3.w16a32.onnx` (FP16 存 / FP32 算) | `40.73 MB` / `38.21 MB` zip | `0.0235` | `<= 0.0145` | 紧凑备选（规避 ORT 1.28.2 FP16 Bug） |
| `ecapa_12lang_v3.fp16_safe.onnx` | `40.93 MB` / `38.32 MB` zip | Python ORT 1.32 `0.04`，**vendored ARM64 ORT 1.28.2 数值爆炸 `1.79e11`** | FAIL | **禁止使用** |
| `ecapa_12lang_v3.fp16_full.onnx` | `40.73 MB` / `38.17 MB` zip | ASP `clamp(1e-12)` 下溢为 `0.0`（漂移 `4.41`） | FAIL | **禁止使用** |
| 动态 INT8 (`quint8` / `qint8_pc`) | `20.85 MB` / `~11.4 MB` zip | 漂移 `2.14–2.64` | FAIL | **禁止使用** |

## 2. Apple Silicon 原生 Swift `OrtSession` 性能（`intraThreads = 2`, `ORT_ENABLE_ALL`）

- **冷启动加载耗时**：**`62.73 ms`**（较 CoreML 冷启快 **~9×**；生产 `MTEcapaLid.load(dir:)` 实测 `78.7 ms` 含前端表初始化）。
- **推理 P50 时延**（远低于 `250 ms` `judgeMs`，彻底消除 CoreML 动态变长重 plan 抖动）：
  - `0.5 s`：`15.33 ms`
  - `1.0 s`：`26.26 ms`
  - `2.0 s`：`47.23 ms`
  - `4.0 s`：`90.00 ms`
- **动态帧长**：`T = 10..600` 全通过；Peak RSS `264.1 MB`。
- **Swift `-O` 内存安全红线**：`OrtApi.CreateTensorWithDataAsOrtValue` 不拷贝输入缓冲，`app/native/lid-ecapa.swift` 的 `MTEcapaOrtSession.run` 严格在 `mutableFeats.withUnsafeMutableBytes { ... }` 闭包内执行 `a.Run(...)` 并立即释放输入张量。
- **交付产物 SHA-256**：`ecapa_12lang_v3.onnx` (`85,131,040 B`) = `f1c06bdbcdc226e876fb14739ff9e93a83449052d3ebd49b0eac2df210adff78`；`labels.json` 逐字节与现网一致；`app/native/lid-ecapa.swift` 优先加载 `.onnx` 并保持旧 `.mlmodelc` 向后兼容。
