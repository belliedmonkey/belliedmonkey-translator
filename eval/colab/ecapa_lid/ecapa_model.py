#!/usr/bin/env python3
"""Pure-PyTorch SpeechBrain-exact ECAPA-TDNN + Classifier (Apache-2.0, CoreML-traceable, BEL-412).

Matches `speechbrain/lang-id-voxlingua107-ecapa` (`embedding_model.ckpt` + `classifier.ckpt`)
with `strict=True` weight loading and zero SpeechBrain runtime dependency (Python 3.12/3.13 safe).
"""

from __future__ import annotations

import pathlib
from typing import Any

import torch
import torch.nn as nn
import torch.nn.functional as F

# BelliedMonkey 12 target languages (matching build/langs.config.js) & VoxLingua107 pretrained indices
BM_12_LANGS = ["zh", "en", "ja", "ko", "fr", "de", "es", "pt", "it", "ru", "ar", "th"]
VOXLINGUA107_IDX = {
    "ar": 3,
    "de": 18,
    "en": 20,
    "es": 22,
    "fr": 28,
    "it": 43,
    "ja": 45,
    "ko": 51,
    "pt": 75,
    "ru": 77,
    "th": 94,
    "zh": 106,
}


class SBConv1d(nn.Module):
    """Matches SpeechBrain Conv1d key layout (`conv.weight`, `conv.bias`) with reflect 'same' padding."""

    def __init__(self, in_ch: int, out_ch: int, kernel_size: int = 1, dilation: int = 1, bias: bool = True):
        super().__init__()
        self.pad = (kernel_size - 1) * dilation // 2
        self.conv = nn.Conv1d(in_ch, out_ch, kernel_size=kernel_size, dilation=dilation, padding=0, bias=bias)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.pad > 0:
            x = F.pad(x, (self.pad, self.pad), mode="reflect")
        return self.conv(x)


class SBBatchNorm1d(nn.Module):
    """Matches SpeechBrain BatchNorm1d key layout (`norm.weight`, ...)."""

    def __init__(self, channels: int):
        super().__init__()
        self.norm = nn.BatchNorm1d(channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.norm(x)


class TDNNBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, kernel_size: int, dilation: int):
        super().__init__()
        self.conv = SBConv1d(in_ch, out_ch, kernel_size=kernel_size, dilation=dilation)
        self.activation = nn.ReLU()
        self.norm = SBBatchNorm1d(out_ch)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.norm(self.activation(self.conv(x)))


class Res2NetBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, scale: int = 8, kernel_size: int = 3, dilation: int = 1):
        super().__init__()
        assert in_ch % scale == 0 and out_ch % scale == 0
        self.scale = scale
        in_c = in_ch // scale
        out_c = out_ch // scale
        self.blocks = nn.ModuleList(
            [TDNNBlock(in_c, out_c, kernel_size=kernel_size, dilation=dilation) for _ in range(scale - 1)]
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        chunks = torch.chunk(x, self.scale, dim=1)
        outs = [chunks[0]]
        y_prev = chunks[0]
        for i, blk in enumerate(self.blocks):
            inp = chunks[i + 1] if i == 0 else (chunks[i + 1] + y_prev)
            y_prev = blk(inp)
            outs.append(y_prev)
        return torch.cat(outs, dim=1)


class SEBlock(nn.Module):
    def __init__(self, in_ch: int, se_ch: int, out_ch: int):
        super().__init__()
        self.conv1 = SBConv1d(in_ch, se_ch, kernel_size=1)
        self.relu = nn.ReLU(inplace=True)
        self.conv2 = SBConv1d(se_ch, out_ch, kernel_size=1)
        self.sigmoid = nn.Sigmoid()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        s = x.mean(dim=2, keepdim=True)
        s = self.sigmoid(self.conv2(self.relu(self.conv1(s))))
        return x * s


class SERes2NetBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, res2net_scale: int, se_ch: int, kernel_size: int, dilation: int):
        super().__init__()
        self.tdnn1 = TDNNBlock(in_ch, out_ch, kernel_size=1, dilation=1)
        self.res2net_block = Res2NetBlock(out_ch, out_ch, scale=res2net_scale, kernel_size=kernel_size, dilation=dilation)
        self.tdnn2 = TDNNBlock(out_ch, out_ch, kernel_size=1, dilation=1)
        self.se_block = SEBlock(out_ch, se_ch, out_ch)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        residual = x
        x = self.tdnn1(x)
        x = self.res2net_block(x)
        x = self.tdnn2(x)
        x = self.se_block(x)
        return x + residual


class AttentiveStatisticsPooling(nn.Module):
    def __init__(self, channels: int, attention_channels: int = 128, global_context: bool = True):
        super().__init__()
        self.eps = 1e-12
        self.global_context = global_context
        in_ch = channels * 3 if global_context else channels
        self.tdnn = TDNNBlock(in_ch, attention_channels, kernel_size=1, dilation=1)
        self.tanh = nn.Tanh()
        self.conv = SBConv1d(attention_channels, channels, kernel_size=1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T]
        if self.global_context:
            mean = x.mean(dim=2, keepdim=True)
            std = torch.sqrt(torch.clamp(x.var(dim=2, unbiased=False, keepdim=True), min=self.eps))
            attn = torch.cat([x, mean.expand_as(x), std.expand_as(x)], dim=1)
        else:
            attn = x
        attn = self.conv(self.tanh(self.tdnn(attn)))
        attn = F.softmax(attn, dim=2)
        mean = torch.sum(attn * x, dim=2)
        var = torch.sum(attn * (x - mean.unsqueeze(2)) ** 2, dim=2)
        std = torch.sqrt(torch.clamp(var, min=self.eps))
        return torch.cat([mean, std], dim=1).unsqueeze(2)  # [B, 2C, 1]


class ECAPAEmbeddingModel(nn.Module):
    """Exact replica of SpeechBrain ECAPA_TDNN for VoxLingua107 (21M params)."""

    def __init__(
        self,
        input_size: int = 60,
        channels: tuple[int, ...] = (1024, 1024, 1024, 1024, 3072),
        kernel_sizes: tuple[int, ...] = (5, 3, 3, 3, 1),
        dilations: tuple[int, ...] = (1, 2, 3, 4, 1),
        attention_channels: int = 128,
        res2net_scale: int = 8,
        se_channels: int = 128,
        lin_neurons: int = 256,
    ):
        super().__init__()
        self.blocks = nn.ModuleList()
        self.blocks.append(TDNNBlock(input_size, channels[0], kernel_sizes[0], dilations[0]))
        for i in range(1, len(channels) - 1):
            self.blocks.append(
                SERes2NetBlock(
                    channels[i - 1],
                    channels[i],
                    res2net_scale=res2net_scale,
                    se_ch=se_channels,
                    kernel_size=kernel_sizes[i],
                    dilation=dilations[i],
                )
            )
        self.mfa = TDNNBlock(channels[-1], channels[-1], kernel_sizes[-1], dilations[-1])
        self.asp = AttentiveStatisticsPooling(channels[-1], attention_channels=attention_channels, global_context=True)
        self.asp_bn = SBBatchNorm1d(channels[-1] * 2)
        self.fc = SBConv1d(channels[-1] * 2, lin_neurons, kernel_size=1)

    def forward(self, mel_btc: torch.Tensor) -> torch.Tensor:
        # mel_btc: [B, T, 60] (already sentence-mean normalized)
        x = mel_btc.transpose(1, 2)  # [B, 60, T]
        xl = []
        for idx, layer in enumerate(self.blocks):
            if idx == 0:
                x = layer(x)
            else:
                x = layer(x)
                xl.append(x)
        x = torch.cat(xl, dim=1)  # [B, 3072, T]
        x = self.mfa(x)
        x = self.asp(x)
        x = self.asp_bn(x)
        x = self.fc(x)  # [B, 256, 1]
        return x.squeeze(2)  # [B, 256]


class SBLinear(nn.Module):
    def __init__(self, in_f: int, out_f: int):
        super().__init__()
        self.w = nn.Linear(in_f, out_f)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.w(x)


class SBDNNBlock(nn.Module):
    def __init__(self, in_f: int, out_f: int):
        super().__init__()
        self.linear = SBLinear(in_f, out_f)
        self.act = nn.LeakyReLU()
        self.norm = SBBatchNorm1d(out_f)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.norm(self.act(self.linear(x)))


class XvectorClassifier(nn.Module):
    """Exact replica of SpeechBrain Xvector.Classifier (lin_blocks=1, lin_neurons=512)."""

    def __init__(self, in_dim: int = 256, lin_neurons: int = 512, out_neurons: int = 107):
        super().__init__()
        self.act = nn.LeakyReLU()
        self.norm = SBBatchNorm1d(in_dim)
        self.DNN = nn.ModuleDict({"block_0": SBDNNBlock(in_dim, lin_neurons)})
        self.out = SBLinear(lin_neurons, out_neurons)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, 256]
        x = self.norm(self.act(x))
        x = self.DNN["block_0"](x)
        return self.out(x)


class ECAPALangID(nn.Module):
    """Full end-to-end model taking raw log-mel [B, T, 60], performing in-graph sentence mean norm."""

    def __init__(self, num_classes: int = 107):
        super().__init__()
        self.embedding_model = ECAPAEmbeddingModel()
        self.classifier = XvectorClassifier(out_neurons=num_classes)

    def forward_logits(self, mel_btc: torch.Tensor) -> torch.Tensor:
        # In-graph sentence mean normalization (matches hyperparams.yaml InputNormalization norm_type=sentence, std_norm=false)
        x = mel_btc - mel_btc.mean(dim=1, keepdim=True)
        emb = self.embedding_model(x)
        return self.classifier(emb)

    def forward(self, mel_btc: torch.Tensor) -> torch.Tensor:
        return F.log_softmax(self.forward_logits(mel_btc), dim=-1)


class ECAPA12CoreMLWrapper(nn.Module):
    """CoreML export wrapper baking calibrated LLR temperature directly into log_softmax."""

    def __init__(self, model: ECAPALangID, temperature: float = 1.0):
        super().__init__()
        self.model = model
        self.inv_temp = float(1.0 / max(temperature, 1e-4))

    def forward(self, mel_features: torch.Tensor) -> torch.Tensor:
        logits = self.model.forward_logits(mel_features) * self.inv_temp
        return F.log_softmax(logits, dim=-1)


def load_pretrained_voxlingua107(emb_ckpt: str | pathlib.Path, cls_ckpt: str | pathlib.Path) -> ECAPALangID:
    model = ECAPALangID(num_classes=107)
    emb_sd = torch.load(emb_ckpt, map_location="cpu", weights_only=True)
    cls_sd = torch.load(cls_ckpt, map_location="cpu", weights_only=True)
    model.embedding_model.load_state_dict(emb_sd, strict=True)
    model.classifier.load_state_dict(cls_sd, strict=True)
    return model


def slice_to_12_langs(pretrained_107: ECAPALangID, target_langs: list[str] = BM_12_LANGS) -> ECAPALangID:
    """Create a 12-class ECAPALangID initialized with exact pretrained weights + sliced output rows."""
    model12 = ECAPALangID(num_classes=len(target_langs))
    model12.embedding_model.load_state_dict(pretrained_107.embedding_model.state_dict(), strict=True)
    model12.classifier.norm.load_state_dict(pretrained_107.classifier.norm.state_dict(), strict=True)
    model12.classifier.DNN.load_state_dict(pretrained_107.classifier.DNN.state_dict(), strict=True)
    idxs = [VOXLINGUA107_IDX[c] for c in target_langs]
    with torch.no_grad():
        model12.classifier.out.w.weight.copy_(pretrained_107.classifier.out.w.weight[idxs])
        model12.classifier.out.w.bias.copy_(pretrained_107.classifier.out.w.bias[idxs])
    return model12


def load_finetuned_checkpoint(ckpt_path: str | pathlib.Path) -> tuple[ECAPALangID, list[str], float, dict[str, Any]]:
    payload = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    labels = list(payload["labels"])
    model = ECAPALangID(num_classes=len(labels))
    model.load_state_dict(payload["state_dict"], strict=True)
    model.eval()
    return model, labels, float(payload.get("temperature", 1.0)), dict(payload.get("meta", {}))
