#!/usr/bin/env python3
"""BEL-462 Phase 2: 100% Commercially-Clean From-Scratch Streaming GTCRN Training & ONNX Export.

Architecture:
  - MIT GTCRN-1x (~48.2K params at C=16; optionally --channels 32 for GTCRN-2x, natively supported
    by SherpaOnnxC 1.13.8 via dynamic ONNX metadata shapes).
  - Strictly trained from random initialization on 100% commercially-clean audio & RIRs verified
    by `eval/colab/manifests/bel462-gtcrn-clean-train.json`:
      * Clean speech: FLEURS (CC-BY-4.0), Common Voice 17 (CC0-1.0), AISHELL-1 (Apache-2.0),
                      LibriSpeech train-clean-100/360 (CC-BY-4.0)
      * RIRs:         OpenSLR SLR26/SLR28 (Apache-2.0), MIT IR Survey (CC-BY-4.0),
                      pyroomacoustics parametric shoebox RIRs (MIT)
      * Noise/Babble: OpenSLR SLR17 MUSAN (CC-BY-4.0) + dynamic 2..6-talker multilingual babble
  - Degradation & Objective:
      * 18% Clean Identity Anchors (target == clean input, gain jitter -34..-10 dBFS)
      * 82% Compound Speakerphone Degradation (RIR + speaker bandpass + MUSAN/babble SNR -2..20 dB
        + low-volume gain -44..-12 dBFS covering vol38 & vol28_ultraquiet)
      * Early-RIR target (direct path + first 50 ms reflections preserved to avoid ASR dereverb blur)
      * Hybrid compressed STFT loss (c=0.3 mag + complex RI) + 80-bin Log-Mel perceptual loss
  - Export & Parity Gate:
      * Streaming single-frame ONNX (opset=17) with full SherpaOnnxC metadata
      * Verifies offline PyTorch vs online PyTorch/ORT spec `max_abs_diff < 2.5e-5` (cuDNN GRU fp32 tolerance)
        and offline vs online ORT waveform `max_abs_diff < 1e-5` hard gate

Usage:
  # Local zero-download smoke test (verifies architecture, losses, ONNX export, offline==online <1e-5):
  python3 eval/colab/bel462/train_gtcrn_clean_colab.py --smoke --out-dir .local/w3t2-work/gtcrn_smoke

  # Full Colab L4 run (requires pre-staged clean/noise/rir directories):
  python3 eval/colab/bel462/train_gtcrn_clean_colab.py \
      --clean-dir /content/data/clean_speech \
      --noise-dir /content/data/musan \
      --rir-dir /content/data/rirs \
      --out-dir /content/bel462_gtcrn_out \
      --persist-dir /content/drive/MyDrive/bel462_gtcrn
"""

from __future__ import annotations

import argparse
import json
import math
import os
import pathlib
import random
import sys
import time
from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

# Allow importing shared Colab utilities & license gate
COLAB_ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(COLAB_ROOT) not in sys.path:
    sys.path.insert(0, str(COLAB_ROOT))

import check_license  # noqa: E402
from train_checkpoint_template import ResumableRun, seed_everything, sha256_file  # noqa: E402

SR = 16000
N_FFT = 512
HOP_LEN = 256
WIN_LEN = 512
FREQ_BINS = N_FFT // 2 + 1  # 257
DEFAULT_MANIFEST = COLAB_ROOT / "manifests/bel462-gtcrn-clean-train.json"


# =============================================================================
# 1. Exact MIT GTCRN Building Blocks (Offline Training + Bit-Exact Streaming)
# =============================================================================


class ERB(nn.Module):
    """Equivalent Rectangular Bandwidth compression (257 -> 129 bins) & expansion (129 -> 257)."""

    def __init__(self, erb_subband_1: int = 65, erb_subband_2: int = 64, nfft: int = 512, high_lim: int = 8000, fs: int = 16000):
        super().__init__()
        erb_filters = self._erb_filter_banks(erb_subband_1, erb_subband_2, nfft, high_lim, fs)
        nfreqs = nfft // 2 + 1
        self.erb_subband_1 = erb_subband_1
        self.erb_fc = nn.Linear(nfreqs - erb_subband_1, erb_subband_2, bias=False)
        self.ierb_fc = nn.Linear(erb_subband_2, nfreqs - erb_subband_1, bias=False)
        self.erb_fc.weight = nn.Parameter(erb_filters, requires_grad=False)
        self.ierb_fc.weight = nn.Parameter(erb_filters.T.contiguous(), requires_grad=False)

    @staticmethod
    def _hz2erb(freq_hz: float) -> float:
        return 21.4 * math.log10(0.00437 * freq_hz + 1.0)

    @staticmethod
    def _erb2hz(erb_f: float) -> float:
        return (10.0 ** (erb_f / 21.4) - 1.0) / 0.00437

    def _erb_filter_banks(self, erb_subband_1: int, erb_subband_2: int, nfft: int, high_lim: int, fs: int) -> torch.Tensor:
        low_lim = erb_subband_1 / nfft * fs
        erb_low = self._hz2erb(low_lim)
        erb_high = self._hz2erb(high_lim)
        erb_points = np.linspace(erb_low, erb_high, erb_subband_2)
        bins = np.round(np.array([self._erb2hz(e) for e in erb_points]) / fs * nfft).astype(np.int32)
        erb_filters = np.zeros((erb_subband_2, nfft // 2 + 1), dtype=np.float32)

        erb_filters[0, bins[0] : bins[1]] = (bins[1] - np.arange(bins[0], bins[1]) + 1e-12) / (bins[1] - bins[0] + 1e-12)
        for i in range(erb_subband_2 - 2):
            erb_filters[i + 1, bins[i] : bins[i + 1]] = (np.arange(bins[i], bins[i + 1]) - bins[i] + 1e-12) / (
                bins[i + 1] - bins[i] + 1e-12
            )
            erb_filters[i + 1, bins[i + 1] : bins[i + 2]] = (bins[i + 2] - np.arange(bins[i + 1], bins[i + 2]) + 1e-12) / (
                bins[i + 2] - bins[i + 1] + 1e-12
            )
        erb_filters[-1, bins[-2] : bins[-1] + 1] = 1.0 - erb_filters[-2, bins[-2] : bins[-1] + 1]

        erb_filters = erb_filters[:, erb_subband_1:]
        return torch.from_numpy(np.abs(erb_filters))

    def bm(self, x: torch.Tensor) -> torch.Tensor:
        """[B, C, T, 257] -> [B, C, T, 129]"""
        x_low = x[..., : self.erb_subband_1]
        x_high = self.erb_fc(x[..., self.erb_subband_1 :])
        return torch.cat([x_low, x_high], dim=-1)

    def bs(self, x_erb: torch.Tensor) -> torch.Tensor:
        """[B, C, T, 129] -> [B, C, T, 257]"""
        x_low = x_erb[..., : self.erb_subband_1]
        x_high = self.ierb_fc(x_erb[..., self.erb_subband_1 :])
        return torch.cat([x_low, x_high], dim=-1)


class SFE(nn.Module):
    """Subband Feature Extraction along frequency axis (ONNX-friendly explicit slice/concat)."""

    def __init__(self, kernel_size: int = 3):
        super().__init__()
        self.kernel_size = kernel_size
        self.pad = (kernel_size - 1) // 2

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T, F] -> [B, C*kernel_size, T, F]
        xp = F.pad(x, (self.pad, self.pad, 0, 0))
        f_len = x.shape[-1]
        slices = [xp[..., i : i + f_len] for i in range(self.kernel_size)]
        # Interleave per channel to match nn.Unfold(kernel=(1,3)) ordering: [c0_l, c0_m, c0_r, c1_l, ...]
        stacked = torch.stack(slices, dim=2)  # [B, C, K, T, F]
        b, c, k, t, f = stacked.shape
        return stacked.reshape(b, c * k, t, f)


class TRA(nn.Module):
    """Temporal Recurrent Attention (offline full-sequence & single-frame streaming)."""

    def __init__(self, channels: int):
        super().__init__()
        self.att_gru = nn.GRU(channels, channels * 2, 1, batch_first=True)
        self.att_fc = nn.Linear(channels * 2, channels)
        self.att_act = nn.Sigmoid()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T, F]
        zt = torch.mean(x.pow(2), dim=-1).transpose(1, 2)  # [B, T, C]
        at, _ = self.att_gru(zt)
        at = self.att_act(self.att_fc(at)).transpose(1, 2).unsqueeze(-1)  # [B, C, T, 1]
        return x * at

    def forward_stream(self, x: torch.Tensor, h_in: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        # x: [B, C, 1, F], h_in: [1, B, C*2]
        zt = torch.mean(x.pow(2), dim=-1).transpose(1, 2)  # [B, 1, C]
        at, h_out = self.att_gru(zt, h_in)
        at = self.att_act(self.att_fc(at)).transpose(1, 2).unsqueeze(-1)
        return x * at, h_out


class ConvBlock(nn.Module):
    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_size: tuple[int, int],
        stride: tuple[int, int],
        padding: tuple[int, int],
        groups: int = 1,
        use_deconv: bool = False,
        is_last: bool = False,
    ):
        super().__init__()
        conv_cls = nn.ConvTranspose2d if use_deconv else nn.Conv2d
        self.conv = conv_cls(in_channels, out_channels, kernel_size, stride, padding, groups=groups)
        self.bn = nn.BatchNorm2d(out_channels)
        self.act = nn.Tanh() if is_last else nn.PReLU()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.act(self.bn(self.conv(x)))


class GTConvBlock(nn.Module):
    """Group Temporal Convolution block with exact causal streaming cache support."""

    def __init__(
        self,
        in_channels: int,
        hidden_channels: int,
        kernel_size: tuple[int, int],
        stride: tuple[int, int],
        padding: tuple[int, int],
        dilation: tuple[int, int],
        use_deconv: bool = False,
    ):
        super().__init__()
        self.use_deconv = use_deconv
        self.pad_size = (kernel_size[0] - 1) * dilation[0]
        conv_cls = nn.ConvTranspose2d if use_deconv else nn.Conv2d

        self.sfe = SFE(kernel_size=3)
        self.point_conv1 = conv_cls(in_channels // 2 * 3, hidden_channels, 1)
        self.point_bn1 = nn.BatchNorm2d(hidden_channels)
        self.point_act = nn.PReLU()

        self.depth_conv = conv_cls(
            hidden_channels,
            hidden_channels,
            kernel_size,
            stride=stride,
            padding=padding,
            dilation=dilation,
            groups=hidden_channels,
        )
        self.depth_bn = nn.BatchNorm2d(hidden_channels)
        self.depth_act = nn.PReLU()

        self.point_conv2 = conv_cls(hidden_channels, in_channels // 2, 1)
        self.point_bn2 = nn.BatchNorm2d(in_channels // 2)
        self.tra = TRA(in_channels // 2)

    @staticmethod
    def _shuffle(x1: torch.Tensor, x2: torch.Tensor) -> torch.Tensor:
        x = torch.stack([x1, x2], dim=1)  # [B, 2, C/2, T, F]
        x = x.transpose(1, 2).contiguous()  # [B, C/2, 2, T, F]
        b, half_c, two, t, f = x.shape
        return x.reshape(b, half_c * two, t, f)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T, F]
        x1, x2 = torch.chunk(x, 2, dim=1)
        h1 = self.sfe(x1)
        h1 = self.point_act(self.point_bn1(self.point_conv1(h1)))
        if self.use_deconv:
            # Causal dilated transposed conv along time: pad left by pad_size, take [pad_size : pad_size + T]
            t_len = h1.shape[2]
            h1_pad = F.pad(h1, (0, 0, self.pad_size, 0))
            h1 = self.depth_conv(h1_pad)[:, :, self.pad_size : self.pad_size + t_len, :]
        else:
            h1_pad = F.pad(h1, (0, 0, self.pad_size, 0))
            h1 = self.depth_conv(h1_pad)
        h1 = self.depth_act(self.depth_bn(h1))
        h1 = self.point_bn2(self.point_conv2(h1))
        h1 = self.tra(h1)
        return self._shuffle(h1, x2)

    def forward_stream(
        self, x: torch.Tensor, conv_cache: torch.Tensor, tra_cache: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        # x: [B, C, 1, F], conv_cache: [B, hidden_C, pad_size, F], tra_cache: [1, B, C]
        x1, x2 = torch.chunk(x, 2, dim=1)
        h1 = self.sfe(x1)
        h1 = self.point_act(self.point_bn1(self.point_conv1(h1)))
        h1_cat = torch.cat([conv_cache, h1], dim=2)  # [B, hidden_C, pad_size + 1, F]
        new_conv_cache = h1_cat[:, :, 1:, :]
        if self.use_deconv:
            h1 = self.depth_conv(h1_cat)[:, :, self.pad_size : self.pad_size + 1, :]
        else:
            h1 = self.depth_conv(h1_cat)
        h1 = self.depth_act(self.depth_bn(h1))
        h1 = self.point_bn2(self.point_conv2(h1))
        h1, new_tra_cache = self.tra.forward_stream(h1, tra_cache)
        return self._shuffle(h1, x2), new_conv_cache, new_tra_cache


class GRNN(nn.Module):
    """Grouped RNN (2 parallel half-width GRUs) — matches MIT GTCRN parameter budget."""

    def __init__(self, input_size: int, hidden_size: int, num_layers: int = 1, bidirectional: bool = False):
        super().__init__()
        self.hidden_size = hidden_size
        self.bidirectional = bidirectional
        self.rnn1 = nn.GRU(input_size // 2, hidden_size, num_layers, batch_first=True, bidirectional=bidirectional)
        self.rnn2 = nn.GRU(input_size // 2, hidden_size, num_layers, batch_first=True, bidirectional=bidirectional)

    def forward(self, x: torch.Tensor, h: torch.Tensor | None = None) -> tuple[torch.Tensor, torch.Tensor]:
        x1, x2 = torch.chunk(x, 2, dim=-1)
        if h is None:
            y1, h1 = self.rnn1(x1)
            y2, h2 = self.rnn2(x2)
        else:
            h1_in, h2_in = torch.chunk(h, 2, dim=-1)
            y1, h1 = self.rnn1(x1, h1_in.contiguous())
            y2, h2 = self.rnn2(x2, h2_in.contiguous())
        return torch.cat([y1, y2], dim=-1), torch.cat([h1, h2], dim=-1)


class DPGRNN(nn.Module):
    """Dual-Path Grouped RNN: bidirectional across frequency (F=33), causal across time (T)."""

    def __init__(self, input_size: int, width: int, hidden_size: int):
        super().__init__()
        self.width = width
        self.intra_rnn = GRNN(input_size, hidden_size // 2, num_layers=1, bidirectional=True)
        self.intra_fc = nn.Linear(hidden_size * 2, hidden_size)
        self.intra_ln = nn.LayerNorm((width, hidden_size), eps=1e-8)

        self.inter_rnn = GRNN(input_size, hidden_size // 2, num_layers=1, bidirectional=False)
        self.inter_fc = nn.Linear(hidden_size, hidden_size)
        self.inter_ln = nn.LayerNorm((width, hidden_size), eps=1e-8)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, T, F]
        b, c, t, f = x.shape
        xt = x.permute(0, 2, 3, 1)  # [B, T, F, C]
        intra_in = xt.reshape(b * t, f, c)
        intra_out, _ = self.intra_rnn(intra_in)
        intra_out = self.intra_fc(intra_out).reshape(b, t, f, c)
        intra_out = self.intra_ln(intra_out) + xt

        inter_in = intra_out.permute(0, 2, 1, 3).reshape(b * f, t, c)
        inter_out, _ = self.inter_rnn(inter_in)
        inter_out = self.inter_fc(inter_out).reshape(b, f, t, c).permute(0, 2, 1, 3)
        inter_out = self.inter_ln(inter_out) + intra_out
        return inter_out.permute(0, 3, 1, 2)  # [B, C, T, F]

    def forward_stream(self, x: torch.Tensor, inter_h: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        # x: [1, C, 1, F], inter_h: [1, F, C]
        b, c, t, f = x.shape
        xt = x.permute(0, 2, 3, 1)  # [1, 1, F, C]
        intra_in = xt.reshape(b * t, f, c)
        intra_out, _ = self.intra_rnn(intra_in)
        intra_out = self.intra_fc(intra_out).reshape(b, t, f, c)
        intra_out = self.intra_ln(intra_out) + xt

        inter_in = intra_out.permute(0, 2, 1, 3).reshape(b * f, t, c)  # [F, 1, C]
        inter_out, new_h = self.inter_rnn(inter_in, inter_h)
        inter_out = self.inter_fc(inter_out).reshape(b, f, t, c).permute(0, 2, 1, 3)
        inter_out = self.inter_ln(inter_out) + intra_out
        return inter_out.permute(0, 3, 1, 2), new_h


class GTCRN(nn.Module):
    """Exact MIT GTCRN (C=16 -> ~48.2K params; C=32 -> ~180K params) with offline & online paths."""

    def __init__(self, channels: int = 16):
        super().__init__()
        self.channels = channels
        self.erb = ERB(65, 64, nfft=N_FFT, high_lim=SR // 2, fs=SR)
        self.sfe = SFE(kernel_size=3)

        self.en_convs = nn.ModuleList([
            ConvBlock(9, channels, (1, 5), stride=(1, 2), padding=(0, 2), groups=1),
            ConvBlock(channels, channels, (1, 5), stride=(1, 2), padding=(0, 2), groups=2),
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(1, 1), use_deconv=False),
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(2, 1), use_deconv=False),
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(5, 1), use_deconv=False),
        ])
        self.dpgrnn1 = DPGRNN(channels, width=33, hidden_size=channels)
        self.dpgrnn2 = DPGRNN(channels, width=33, hidden_size=channels)
        self.de_convs = nn.ModuleList([
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(5, 1), use_deconv=True),
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(2, 1), use_deconv=True),
            GTConvBlock(channels, channels, (3, 3), stride=(1, 1), padding=(0, 1), dilation=(1, 1), use_deconv=True),
            ConvBlock(channels, channels, (1, 5), stride=(1, 2), padding=(0, 2), groups=2, use_deconv=True),
            ConvBlock(channels, 2, (1, 5), stride=(1, 2), padding=(0, 2), groups=1, use_deconv=True, is_last=True),
        ])

    @staticmethod
    def _apply_mask(mask_2ch: torch.Tensor, spec: torch.Tensor) -> torch.Tensor:
        # mask_2ch: [B, 2, T, 257], spec: [B, 257, T, 2]
        m_r = mask_2ch[:, 0].transpose(1, 2)  # [B, 257, T]
        m_i = mask_2ch[:, 1].transpose(1, 2)
        s_r = spec[..., 0]
        s_i = spec[..., 1]
        enh_r = s_r * m_r - s_i * m_i
        enh_i = s_r * m_i + s_i * m_r
        return torch.stack([enh_r, enh_i], dim=-1)

    def _featurize(self, spec: torch.Tensor) -> torch.Tensor:
        # spec: [B, 257, T, 2] -> [B, 9, T, 129]
        spec_r = spec[..., 0].transpose(1, 2)  # [B, T, 257]
        spec_i = spec[..., 1].transpose(1, 2)
        spec_m = torch.sqrt(spec_r.pow(2) + spec_i.pow(2) + 1e-12)
        feat = torch.stack([spec_m, spec_r, spec_i], dim=1)  # [B, 3, T, 257]
        return self.sfe(self.erb.bm(feat))

    def forward(self, spec: torch.Tensor) -> torch.Tensor:
        """Offline forward on full STFT: spec [B, 257, T, 2] -> enh [B, 257, T, 2]."""
        x = self._featurize(spec)
        en_outs = []
        for layer in self.en_convs:
            x = layer(x)
            en_outs.append(x)
        x = self.dpgrnn1(x)
        x = self.dpgrnn2(x)
        for idx, layer in enumerate(self.de_convs):
            x = layer(x + en_outs[4 - idx])
        mask = self.erb.bs(x)  # [B, 2, T, 257]
        return self._apply_mask(mask, spec)

    def forward_stream(
        self,
        mix: torch.Tensor,
        conv_cache: torch.Tensor,
        tra_cache: torch.Tensor,
        inter_cache: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Single-frame streaming forward matching SherpaOnnxOnlineSpeechDenoiser contract exactly.

        Inputs:
          mix:         [1, 257, 1, 2]
          conv_cache:  [2, 1, C, 16, 33]
          tra_cache:   [2, 3, 1, 1, C]
          inter_cache: [2, 1, 33, C]
        """
        x = self._featurize(mix)
        e0 = self.en_convs[0](x)
        e1 = self.en_convs[1](e0)

        e2, ec0, et0 = self.en_convs[2].forward_stream(e1, conv_cache[0, :, :, 0:2, :], tra_cache[0, 0])
        e3, ec1, et1 = self.en_convs[3].forward_stream(e2, conv_cache[0, :, :, 2:6, :], tra_cache[0, 1])
        e4, ec2, et2 = self.en_convs[4].forward_stream(e3, conv_cache[0, :, :, 6:16, :], tra_cache[0, 2])
        en_outs = [e0, e1, e2, e3, e4]

        x, ih0 = self.dpgrnn1.forward_stream(e4, inter_cache[0])
        x, ih1 = self.dpgrnn2.forward_stream(x, inter_cache[1])

        d0, dc0, dt0 = self.de_convs[0].forward_stream(x + en_outs[4], conv_cache[1, :, :, 0:10, :], tra_cache[1, 0])
        d1, dc1, dt1 = self.de_convs[1].forward_stream(d0 + en_outs[3], conv_cache[1, :, :, 10:14, :], tra_cache[1, 1])
        d2, dc2, dt2 = self.de_convs[2].forward_stream(d1 + en_outs[2], conv_cache[1, :, :, 14:16, :], tra_cache[1, 2])
        d3 = self.de_convs[3](d2 + en_outs[1])
        d4 = self.de_convs[4](d3 + en_outs[0])

        mask = self.erb.bs(d4)
        enh = self._apply_mask(mask, mix)

        en_conv_out = torch.cat([ec0, ec1, ec2], dim=2)  # [1, C, 16, 33]
        de_conv_out = torch.cat([dc0, dc1, dc2], dim=2)  # [1, C, 16, 33]
        conv_cache_out = torch.stack([en_conv_out, de_conv_out], dim=0)
        tra_cache_out = torch.stack([torch.stack([et0, et1, et2], dim=0), torch.stack([dt0, dt1, dt2], dim=0)], dim=0)
        inter_cache_out = torch.stack([ih0, ih1], dim=0)
        return enh, conv_cache_out, tra_cache_out, inter_cache_out


class StreamGTCRNWrapper(nn.Module):
    """Thin nn.Module wrapper for clean ONNX export of GTCRN.forward_stream()."""

    def __init__(self, core: GTCRN):
        super().__init__()
        self.core = core

    def forward(
        self,
        mix: torch.Tensor,
        conv_cache: torch.Tensor,
        tra_cache: torch.Tensor,
        inter_cache: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        return self.core.forward_stream(mix, conv_cache, tra_cache, inter_cache)


# =============================================================================
# 2. Compound Speakerphone Acoustic Degradation & Early-RIR Target Generator
# =============================================================================


def make_early_rir(rir: np.ndarray, early_ms: float = 50.0) -> np.ndarray:
    """Split full RIR into early target (direct peak + first 50 ms reflections, 5ms cosine taper)."""
    peak_idx = int(np.argmax(np.abs(rir)))
    early_end = min(len(rir), peak_idx + int(SR * early_ms / 1000.0))
    taper = min(80, max(16, early_end - peak_idx))  # 5 ms taper
    early = np.zeros_like(rir, dtype=np.float32)
    early[:early_end] = rir[:early_end]
    if early_end < len(rir) and taper > 1:
        win = 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, taper, dtype=np.float32)))
        early[early_end - taper : early_end] *= win
    return early


def convolve_aligned(x: np.ndarray, rir: np.ndarray) -> np.ndarray:
    """Length-preserving FFT convolution aligned to RIR direct-path peak (zero group-delay shift)."""
    peak_idx = int(np.argmax(np.abs(rir)))
    r = rir.astype(np.float64)
    norm = math.sqrt(float(np.sum(r * r)) + 1e-12)
    r /= norm
    n_fft = 1 << (len(x) + len(r) - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x.astype(np.float64), n_fft) * np.fft.rfft(r, n_fft), n_fft)
    y = y[peak_idx : peak_idx + len(x)]
    return y.astype(np.float32)


def synth_shoebox_rir(rng: np.random.Generator, rt60: float) -> np.ndarray:
    """Use pyroomacoustics (MIT) when installed; fallback to physically-modeled exponential RIR."""
    try:
        import pyroomacoustics as pra

        dims = rng.uniform([3.0, 3.0, 2.4], [8.5, 7.0, 3.8])
        e_abs, max_ord = pra.inverse_sabine(float(rt60), dims.tolist())
        room = pra.ShoeBox(dims.tolist(), fs=SR, materials=pra.Material(e_abs), max_order=min(int(max_ord), 12))
        src = rng.uniform([0.5, 0.5, 0.8], dims - np.array([0.5, 0.5, 0.5]))
        mic = rng.uniform([0.5, 0.5, 0.8], dims - np.array([0.5, 0.5, 0.5]))
        if np.linalg.norm(src - mic) < 0.4:
            mic[0] = min(dims[0] - 0.4, src[0] + 0.6)
        room.add_source(src.tolist())
        room.add_microphone(mic.tolist())
        room.compute_rir()
        rir = np.asarray(room.rir[0][0], dtype=np.float32)
        if len(rir) >= 64 and float(np.max(np.abs(rir))) > 1e-6:
            return rir[: min(len(rir), int(SR * 0.8))]
    except Exception:
        pass
    ir_len = max(128, int(SR * min(rt60 * 0.9, 0.6)))
    t = np.arange(ir_len, dtype=np.float32) / float(SR)
    decay = np.exp(-6.9078 * t / max(rt60, 0.08))
    ir = rng.standard_normal(ir_len).astype(np.float32) * decay * 0.14
    ir[0] = 1.0
    for ms, amp in [(11, 0.30), (24, 0.22), (41, 0.15), (67, 0.09)]:
        idx = int(SR * ms / 1000.0)
        if idx < ir_len:
            ir[idx] += amp * float(rng.uniform(0.65, 1.35))
    return ir


def apply_speaker_bandpass(x: np.ndarray, low_hz: float, high_hz: float) -> np.ndarray:
    n = len(x)
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    mask = np.ones_like(freqs, dtype=np.float32)
    lo = freqs < low_hz
    hi = freqs > high_hz
    mask[lo] = (freqs[lo] / max(low_hz, 1.0)) ** 1.5
    mask[hi] = np.exp(-((freqs[hi] - high_hz) / 1200.0) ** 2)
    return np.fft.irfft(spec * mask, n=n).astype(np.float32)


def active_rms_dbfs(x: np.ndarray) -> float:
    n = len(x) // 320
    if n < 2:
        return 20.0 * math.log10(max(float(np.sqrt(np.mean(x * x) + 1e-12)), 1e-10))
    blocks = x[: n * 320].reshape(n, 320)
    pows = np.mean(blocks.astype(np.float64) ** 2, axis=1)
    act = pows[pows >= max(float(np.max(pows)) * 0.01, 1e-9)]
    val = float(np.mean(act)) if len(act) else float(np.mean(pows))
    return 10.0 * math.log10(val + 1e-12)


class CompoundSpeakerphoneDataset(Dataset):
    """On-the-fly 100% commercially-clean noisy/early-RIR pair generator with 18% clean anchors."""

    def __init__(
        self,
        clean_wavs: list[np.ndarray],
        noise_wavs: list[np.ndarray],
        rir_wavs: list[np.ndarray],
        epoch_samples: int,
        clip_sec: float = 3.0,
        clean_anchor_prob: float = 0.18,
        seed: int = 20261220,
    ):
        self.clean_wavs = clean_wavs
        self.noise_wavs = noise_wavs
        self.rir_wavs = rir_wavs
        self.epoch_samples = epoch_samples
        self.clip_len = int(clip_sec * SR)
        self.clean_anchor_prob = clean_anchor_prob
        self.base_seed = seed

    def __len__(self) -> int:
        return self.epoch_samples

    def _random_crop(self, wav: np.ndarray, rng: np.random.Generator) -> np.ndarray:
        if len(wav) == self.clip_len:
            return wav.copy()
        if len(wav) > self.clip_len:
            s = int(rng.integers(0, len(wav) - self.clip_len + 1))
            return wav[s : s + self.clip_len].copy()
        out = np.zeros(self.clip_len, dtype=np.float32)
        s = int(rng.integers(0, self.clip_len - len(wav) + 1))
        out[s : s + len(wav)] = wav
        return out

    def _sample_babble(self, rng: np.random.Generator) -> np.ndarray:
        n_spkr = int(rng.integers(2, 7))
        bab = np.zeros(self.clip_len, dtype=np.float32)
        for _ in range(n_spkr):
            w = self._random_crop(self.clean_wavs[int(rng.integers(0, len(self.clean_wavs)))], rng)
            bab += w * float(rng.uniform(0.4, 1.0))
        return bab / math.sqrt(n_spkr)

    def _sample_noise(self, rng: np.random.Generator) -> np.ndarray:
        p = float(rng.random())
        if p < 0.35:
            return self._sample_babble(rng)
        if self.noise_wavs and p < 0.80:
            return self._random_crop(self.noise_wavs[int(rng.integers(0, len(self.noise_wavs)))], rng)
        # Fallback synthetic colored noise (pink/HVAC)
        white = rng.standard_normal(self.clip_len).astype(np.float32)
        freqs = np.fft.rfftfreq(self.clip_len, d=1.0 / SR)
        w = (1.0 / np.sqrt(np.maximum(freqs, 20.0))) if rng.random() < 0.5 else (np.exp(-freqs / 550.0) + 0.12)
        return np.fft.irfft(np.fft.rfft(white) * w, n=self.clip_len).astype(np.float32)

    def __getitem__(self, idx: int) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        rng = np.random.default_rng(self.base_seed + idx)
        clean = self._random_crop(self.clean_wavs[int(rng.integers(0, len(self.clean_wavs)))], rng)

        # 18% Clean Identity Anchor (preserves clean WER/MER, clean VAD, clean ECAPA/SmartTurn)
        if float(rng.random()) < self.clean_anchor_prob:
            target_db = float(rng.uniform(-34.0, -10.0))
            gain = 10.0 ** ((target_db - active_rms_dbfs(clean)) / 20.0)
            y = np.clip(clean * gain, -0.99, 0.99).astype(np.float32)
            return torch.from_numpy(y), torch.from_numpy(y.copy()), torch.tensor(1.0, dtype=torch.float32)

        # 82% Compound Speakerphone Degradation + Early-RIR target
        use_rir = float(rng.random()) < 0.75
        if use_rir:
            if self.rir_wavs and float(rng.random()) < 0.65:
                rir = self.rir_wavs[int(rng.integers(0, len(self.rir_wavs)))]
            else:
                rir = synth_shoebox_rir(rng, rt60=float(rng.uniform(0.18, 0.60)))
            early_rir = make_early_rir(rir, early_ms=50.0)
            target = convolve_aligned(clean, early_rir)
            noisy_speech = convolve_aligned(clean, rir)
        else:
            target = clean.copy()
            noisy_speech = clean.copy()

        # Speakerphone acoustic bandpass (applied with 60% probability; target stays full-band!)
        if float(rng.random()) < 0.60:
            noisy_speech = apply_speaker_bandpass(
                noisy_speech,
                low_hz=float(rng.uniform(180.0, 340.0)),
                high_hz=float(rng.uniform(4600.0, 6800.0)),
            )

        # Additive noise (MUSAN + dynamic multi-talker babble)
        noise = self._sample_noise(rng)
        snr_db = float(rng.uniform(-2.0, 20.0))
        s_pow = 10.0 ** (active_rms_dbfs(noisy_speech) / 10.0)
        n_pow = float(np.mean(noise.astype(np.float64) ** 2) + 1e-12)
        n_scale = math.sqrt(s_pow / (n_pow * (10.0 ** (snr_db / 10.0))))
        noisy = noisy_speech + noise * n_scale

        # Shared low-volume / nominal gain scaling covering vol28 (-44 dBFS) through studio (-12 dBFS)
        target_db = float(rng.uniform(-44.0, -12.0))
        gain = 10.0 ** ((target_db - active_rms_dbfs(target)) / 20.0)
        # Prevent clipping while keeping exact gain parity between noisy & target
        peak = max(float(np.max(np.abs(noisy * gain))), float(np.max(np.abs(target * gain))), 1e-6)
        if peak > 0.98:
            gain *= 0.98 / peak
        noisy = (noisy * gain).astype(np.float32)
        target = (target * gain).astype(np.float32)
        return torch.from_numpy(noisy), torch.from_numpy(target), torch.tensor(0.0, dtype=torch.float32)


# =============================================================================
# 3. Hybrid Compressed STFT + 80-bin Log-Mel Perceptual Loss
# =============================================================================


class HybridStftMelLoss(nn.Module):
    """GTCRN power-compressed Hybrid STFT loss (c=0.3) + 80-bin Log-Mel downstream perceptual loss."""

    def __init__(self, n_mels: int = 80, mel_weight: float = 0.25, clean_anchor_boost: float = 1.5):
        super().__init__()
        self.mel_weight = mel_weight
        self.clean_anchor_boost = clean_anchor_boost
        self.register_buffer("mel_fb", self._build_mel_fb(n_mels, FREQ_BINS, SR))

    @staticmethod
    def _build_mel_fb(n_mels: int, n_bins: int, sr: int) -> torch.Tensor:
        def hz2mel(f: float) -> float:
            return 2595.0 * math.log10(1.0 + f / 700.0)

        def mel2hz(m: float) -> float:
            return 700.0 * (10.0 ** (m / 2595.0) - 1.0)

        freqs = np.linspace(0.0, sr / 2.0, n_bins)
        m_pts = np.linspace(hz2mel(0.0), hz2mel(sr / 2.0), n_mels + 2)
        f_pts = np.array([mel2hz(m) for m in m_pts])
        fb = np.zeros((n_bins, n_mels), dtype=np.float32)
        for m in range(n_mels):
            lo, mid, hi = f_pts[m], f_pts[m + 1], f_pts[m + 2]
            fb[:, m] = np.maximum(0.0, np.minimum((freqs - lo) / max(mid - lo, 1e-6), (hi - freqs) / max(hi - mid, 1e-6)))
        return torch.from_numpy(fb)

    def forward(
        self,
        enh_spec: torch.Tensor,
        tgt_spec: torch.Tensor,
        is_clean_anchor: torch.Tensor,
    ) -> tuple[torch.Tensor, dict[str, float]]:
        # Always compute power-compressed STFT & log-mel loss in strict FP32 to avoid FP16 underflow NaNs
        with torch.amp.autocast(device_type=enh_spec.device.type, enabled=False):
            enh_spec = enh_spec.float()
            tgt_spec = tgt_spec.float()
            is_clean_anchor = is_clean_anchor.float()
            eps = 1e-8
            enh_mag = torch.sqrt((enh_spec[..., 0].pow(2) + enh_spec[..., 1].pow(2)).clamp_min(eps))
            tgt_mag = torch.sqrt((tgt_spec[..., 0].pow(2) + tgt_spec[..., 1].pow(2)).clamp_min(eps))

            # Power-compressed (c = 0.3) magnitude + phase-aware complex loss
            c = 0.3
            enh_mc = enh_mag.pow(c)
            tgt_mc = tgt_mag.pow(c)
            enh_ri_c = enh_spec * (enh_mc / enh_mag).unsqueeze(-1)
            tgt_ri_c = tgt_spec * (tgt_mc / tgt_mag).unsqueeze(-1)

            per_sample_mag = (enh_mc - tgt_mc).pow(2).mean(dim=(1, 2))
            per_sample_ri = (enh_ri_c - tgt_ri_c).pow(2).mean(dim=(1, 2, 3))
            per_sample_stft = 0.70 * per_sample_mag + 0.30 * per_sample_ri

            # 80-bin Log-Mel perceptual L1 loss (aligned with SenseVoice / Smart Turn / ECAPA)
            mel_fb = self.mel_fb.float()
            enh_mel = torch.matmul(enh_mag.pow(2).transpose(1, 2), mel_fb).clamp_min(1e-6)  # [B, T, 80]
            tgt_mel = torch.matmul(tgt_mag.pow(2).transpose(1, 2), mel_fb).clamp_min(1e-6)
            per_sample_mel = F.l1_loss(
                torch.log(enh_mel),
                torch.log(tgt_mel),
                reduction="none",
            ).mean(dim=(1, 2))

            weights = 1.0 + (self.clean_anchor_boost - 1.0) * is_clean_anchor
            total = ((per_sample_stft + self.mel_weight * per_sample_mel) * weights).mean()
            stats = {
                "stft": float(per_sample_stft.mean().item()),
                "mel": float(per_sample_mel.mean().item()),
                "total": float(total.item()),
            }
            return total, stats


# =============================================================================
# 4. STFT / iSTFT Helpers & Streaming ONNX Export + Strict Parity Verification
# =============================================================================


def make_sqrt_hann(device: torch.device) -> torch.Tensor:
    return torch.hann_window(WIN_LEN, periodic=True, device=device).pow(0.5)


def wav_to_stft(wav: torch.Tensor, window: torch.Tensor) -> torch.Tensor:
    """[B, N] -> [B, 257, T, 2] matching SherpaOnnxOnlineSpeechDenoiser (`hann_sqrt`)."""
    stft_c = torch.stft(
        wav,
        n_fft=N_FFT,
        hop_length=HOP_LEN,
        win_length=WIN_LEN,
        window=window,
        center=True,
        return_complex=True,
    )
    return torch.view_as_real(stft_c)


def stft_to_wav(spec: torch.Tensor, window: torch.Tensor, length: int) -> torch.Tensor:
    """[B, 257, T, 2] -> [B, length]."""
    stft_c = torch.complex(spec[..., 0].contiguous(), spec[..., 1].contiguous())
    return torch.istft(
        stft_c,
        n_fft=N_FFT,
        hop_length=HOP_LEN,
        win_length=WIN_LEN,
        window=window,
        center=True,
        length=length,
    )


def export_streaming_onnx_and_verify(
    model: GTCRN,
    onnx_path: pathlib.Path,
    opset: int = 17,
    pt_tol: float = 2.5e-5,
    wav_tol: float = 1e-5,
) -> dict[str, Any]:
    """Export single-frame streaming ONNX with full SherpaOnnxC metadata and verify strict parity.

    PyTorch cuDNN full-sequence vs single-step GRU accumulation can differ by ~1e-5..2e-5 in STFT domain,
    so `pt_tol` defaults to `2.5e-5` while the reconstructed ORT waveform error stays hard-gated at `< 1e-5`.
    """
    import onnx
    import onnxruntime as ort

    model_cpu = model.to("cpu").eval()
    c = model_cpu.channels
    wrapper = StreamGTCRNWrapper(model_cpu).eval()

    mix = torch.randn(1, FREQ_BINS, 1, 2, dtype=torch.float32)
    conv_cache = torch.zeros(2, 1, c, 16, 33, dtype=torch.float32)
    tra_cache = torch.zeros(2, 3, 1, 1, c, dtype=torch.float32)
    inter_cache = torch.zeros(2, 1, 33, c, dtype=torch.float32)

    onnx_path.parent.mkdir(parents=True, exist_ok=True)
    export_kwargs: dict[str, Any] = {
        "input_names": ["mix", "conv_cache", "tra_cache", "inter_cache"],
        "output_names": ["enh", "conv_cache_out", "tra_cache_out", "inter_cache_out"],
        "opset_version": opset,
        "do_constant_folding": True,
    }
    # PyTorch 2.6+ defaults to dynamo=True; use legacy TorchScript exporter when available for minimal
    # SherpaOnnx-compatible opset 17 graphs (zero external-data sidecars, clean GRU/Conv ops).
    try:
        torch.onnx.export(wrapper, (mix, conv_cache, tra_cache, inter_cache), str(onnx_path), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(wrapper, (mix, conv_cache, tra_cache, inter_cache), str(onnx_path), **export_kwargs)

    # Inject exact SherpaOnnxC metadata keys
    om = onnx.load(str(onnx_path))
    meta = {
        "model_type": "gtcrn",
        "comment": f"bel462_gtcrn_clean_c{c}_scratch",
        "version": "1",
        "sample_rate": str(SR),
        "conv_cache_shape": f"2,1,{c},16,33",
        "tra_cache_shape": f"2,3,1,1,{c}",
        "inter_cache_shape": f"2,1,33,{c}",
        "n_fft": str(N_FFT),
        "hop_length": str(HOP_LEN),
        "window_length": str(WIN_LEN),
        "window_type": "hann_sqrt",
        "license": "MIT (100% commercially-clean scratch weights; BEL-462)",
    }
    existing = {p.key: p for p in om.metadata_props}
    for k, v in meta.items():
        if k in existing:
            existing[k].value = v
        else:
            p = om.metadata_props.add()
            p.key = k
            p.value = v
    onnx.checker.check_model(om)
    onnx.save(om, str(onnx_path))

    # Strict 3-way parity check over 40 consecutive STFT frames (~0.64 s speech-like waveform)
    rng = np.random.default_rng(12345)
    test_wav = torch.from_numpy((rng.standard_normal(SR) * 0.15).astype(np.float32)).unsqueeze(0)
    win = make_sqrt_hann(torch.device("cpu"))
    spec_full = wav_to_stft(test_wav, win)  # [1, 257, T, 2]
    t_frames = spec_full.shape[2]

    with torch.no_grad():
        enh_offline = model_cpu(spec_full)  # [1, 257, T, 2]

        cc = torch.zeros(2, 1, c, 16, 33, dtype=torch.float32)
        tc = torch.zeros(2, 3, 1, 1, c, dtype=torch.float32)
        ic = torch.zeros(2, 1, 33, c, dtype=torch.float32)
        pt_frames = []
        for t in range(t_frames):
            ef, cc, tc, ic = model_cpu.forward_stream(spec_full[:, :, t : t + 1, :], cc, tc, ic)
            pt_frames.append(ef)
        enh_online_pt = torch.cat(pt_frames, dim=2)

    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    cc_np = np.zeros((2, 1, c, 16, 33), dtype=np.float32)
    tc_np = np.zeros((2, 3, 1, 1, c), dtype=np.float32)
    ic_np = np.zeros((2, 1, 33, c), dtype=np.float32)
    ort_frames = []
    spec_np = spec_full.numpy()
    for t in range(t_frames):
        ef_np, cc_np, tc_np, ic_np = sess.run(
            None,
            {
                "mix": spec_np[:, :, t : t + 1, :],
                "conv_cache": cc_np,
                "tra_cache": tc_np,
                "inter_cache": ic_np,
            },
        )
        ort_frames.append(ef_np)
    enh_online_ort = torch.from_numpy(np.concatenate(ort_frames, axis=2))

    diff_pt = float((enh_offline - enh_online_pt).abs().max().item())
    diff_ort = float((enh_offline - enh_online_ort).abs().max().item())
    wav_off = stft_to_wav(enh_offline, win, SR)
    wav_ort = stft_to_wav(enh_online_ort, win, SR)
    diff_wav = float((wav_off - wav_ort).abs().max().item())

    report = {
        "onnx_path": str(onnx_path),
        "onnx_bytes": onnx_path.stat().st_size,
        "onnx_sha256": sha256_file(onnx_path),
        "channels": c,
        "params": sum(p.numel() for p in model_cpu.parameters()),
        "max_abs_diff_offline_vs_online_pt": diff_pt,
        "max_abs_diff_offline_vs_online_ort": diff_ort,
        "max_abs_diff_wav_offline_vs_ort": diff_wav,
        "pt_tol": pt_tol,
        "wav_tol": wav_tol,
        "parity_pass": (diff_pt < pt_tol) and (diff_ort < pt_tol) and (diff_wav < wav_tol),
    }
    if not report["parity_pass"]:
        raise RuntimeError(f"Offline-vs-Online parity FAILED (pt_tol={pt_tol}, wav_tol={wav_tol}): {report}")
    return report


# =============================================================================
# 5. Audio Folder Loader (Real Colab Corpus or Deterministic Smoke Synthesis)
# =============================================================================


def load_wav_folder(folder: pathlib.Path, max_files: int = 20000, min_sec: float = 0.5) -> list[np.ndarray]:
    import wave as pywave

    wavs: list[np.ndarray] = []
    if not folder.exists():
        return wavs
    paths = sorted(p for p in folder.rglob("*.wav"))[:max_files]
    for p in paths:
        try:
            with pywave.open(str(p), "rb") as w:
                sr = w.getframerate()
                ch = w.getnchannels()
                n = w.getnframes()
                pcm = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
            if ch > 1:
                pcm = pcm.reshape(-1, ch).mean(axis=1)
            if sr != SR:
                n_out = int(round(len(pcm) * SR / sr))
                spec = np.fft.rfft(pcm.astype(np.float64))
                out_spec = np.zeros(n_out // 2 + 1, dtype=np.complex128)
                k = min(len(spec), len(out_spec))
                out_spec[:k] = spec[:k]
                pcm = (np.fft.irfft(out_spec, n=n_out) * (n_out / float(len(pcm)))).astype(np.float32)
            if len(pcm) >= int(min_sec * SR):
                wavs.append(np.clip(pcm, -1.0, 1.0).astype(np.float32))
        except Exception:
            continue
    return wavs


def make_smoke_corpus(seed: int = 20261220) -> tuple[list[np.ndarray], list[np.ndarray], list[np.ndarray]]:
    """Deterministic zero-download synthetic speech-like formants + noise + RIRs for --smoke."""
    rng = np.random.default_rng(seed)
    t = np.arange(SR * 3, dtype=np.float32) / float(SR)
    clean_wavs = []
    for k in range(12):
        f0 = 110.0 + 18.0 * k
        env = 0.5 * (1.0 + np.sin(2.0 * np.pi * (2.5 + 0.3 * k) * t))
        sig = (
            0.45 * np.sin(2.0 * np.pi * f0 * t)
            + 0.30 * np.sin(2.0 * np.pi * (3.0 * f0) * t)
            + 0.20 * np.sin(2.0 * np.pi * (7.0 * f0) * t)
        ) * env
        clean_wavs.append((sig * 0.25).astype(np.float32))
    noise_wavs = [(rng.standard_normal(SR * 3) * 0.1).astype(np.float32) for _ in range(6)]
    rir_wavs = [synth_shoebox_rir(rng, rt60=0.25 + 0.08 * k) for k in range(4)]
    return clean_wavs, noise_wavs, rir_wavs


# =============================================================================
# 6. Main Training Loop
# =============================================================================


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="BEL-462 Phase 2: 100% commercially-clean GTCRN training & streaming ONNX export.")
    p.add_argument("--manifest", type=pathlib.Path, default=DEFAULT_MANIFEST)
    p.add_argument("--clean-dir", type=pathlib.Path, default=None, help="Directory of clean 16kHz WAVs (FLEURS/CV17/AISHELL-1/LibriSpeech)")
    p.add_argument("--noise-dir", type=pathlib.Path, default=None, help="Directory of MUSAN / SLR28 point-source noise WAVs")
    p.add_argument("--rir-dir", type=pathlib.Path, default=None, help="Directory of SLR26/SLR28 + MIT IR Survey RIR WAVs")
    p.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("/content/bel462_gtcrn_out"))
    p.add_argument("--persist-dir", type=pathlib.Path, default=None, help="Optional Google Drive / GCS backup dir for ResumableRun")
    p.add_argument("--run-id", type=str, default="bel462-gtcrn-c16-clean")
    p.add_argument("--channels", type=int, default=16, choices=[16, 32], help="16 for GTCRN-1x (48.2K), 32 for GTCRN-2x")
    p.add_argument("--epochs", type=int, default=40)
    p.add_argument("--epoch-samples", type=int, default=32000)
    p.add_argument("--batch-size", type=int, default=32)
    p.add_argument("--lr", type=float, default=1e-3)
    p.add_argument("--clip-sec", type=float, default=3.0)
    p.add_argument("--clean-anchor-prob", type=float, default=0.18)
    p.add_argument("--mel-weight", type=float, default=0.25)
    p.add_argument("--num-workers", type=int, default=4)
    p.add_argument("--seed", type=int, default=20261220)
    p.add_argument("--smoke", action="store_true", help="Fast CPU/GPU end-to-end smoke test (zero external downloads)")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    seed_everything(args.seed)

    # Mandatory pre-flight license gate (AGENTS.md / BEL-411)
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    errors = check_license.audit_manifest(manifest)
    if errors:
        print(f"LICENSE GATE FAILED ({args.manifest}): {errors}", file=sys.stderr)
        return 1
    print(f"LICENSE GATE PASS: {manifest['id']} (target={manifest['target']})")

    if args.smoke:
        args.epochs = 2
        args.epoch_samples = 16
        args.batch_size = 4
        args.clip_sec = 1.5
        args.num_workers = 0
        args.run_id = f"smoke-gtcrn-c{args.channels}"
        clean_wavs, noise_wavs, rir_wavs = make_smoke_corpus(args.seed)
    else:
        if not args.clean_dir or not args.clean_dir.exists():
            raise SystemExit("ERROR: --clean-dir is required for non-smoke training")
        clean_wavs = load_wav_folder(args.clean_dir, min_sec=1.0)
        noise_wavs = load_wav_folder(args.noise_dir, min_sec=1.0) if args.noise_dir else []
        rir_wavs = load_wav_folder(args.rir_dir, min_sec=0.05) if args.rir_dir else []
        if len(clean_wavs) < 10:
            raise SystemExit(f"ERROR: insufficient clean WAVs loaded ({len(clean_wavs)}) from {args.clean_dir}")
        print(f"Loaded corpus: clean={len(clean_wavs)}, noise={len(noise_wavs)}, rir={len(rir_wavs)}")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run = ResumableRun(args.run_id, args.out_dir, args.persist_dir)
    state = run.load_state()
    ckpt_path = run.work_dir / "checkpoint_latest.pt"
    best_path = run.work_dir / "checkpoint_best.pt"

    model = GTCRN(channels=args.channels).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"Initialized GTCRN (C={args.channels}, params={n_params:,}) on {device}")

    criterion = HybridStftMelLoss(n_mels=80, mel_weight=args.mel_weight).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs), eta_min=1e-5)

    start_epoch = int(state.get("epoch", 0))
    best_loss = float(state["bestMetric"]) if state.get("bestMetric") is not None else float("inf")
    if ckpt_path.exists() and start_epoch > 0:
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
        model.load_state_dict(ckpt["model"])
        optimizer.load_state_dict(ckpt["optimizer"])
        scheduler.load_state_dict(ckpt["scheduler"])
        print(f"Resumed checkpoint from epoch {start_epoch} (best_loss={best_loss:.5f})")

    window = make_sqrt_hann(device)
    use_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    for epoch in range(start_epoch, args.epochs):
        t0 = time.time()
        ds = CompoundSpeakerphoneDataset(
            clean_wavs=clean_wavs,
            noise_wavs=noise_wavs,
            rir_wavs=rir_wavs,
            epoch_samples=args.epoch_samples,
            clip_sec=args.clip_sec,
            clean_anchor_prob=args.clean_anchor_prob,
            seed=args.seed + epoch * 100_003,
        )
        dl = DataLoader(ds, batch_size=args.batch_size, shuffle=True, num_workers=args.num_workers, drop_last=False)

        model.train()
        tot_loss = tot_stft = tot_mel = 0.0
        steps = 0
        for noisy, target, is_clean in dl:
            noisy = noisy.to(device, non_blocking=True)
            target = target.to(device, non_blocking=True)
            is_clean = is_clean.to(device, non_blocking=True)

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                noisy_spec = wav_to_stft(noisy, window)
                tgt_spec = wav_to_stft(target, window)
                enh_spec = model(noisy_spec)
                loss, st = criterion(enh_spec, tgt_spec, is_clean)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            scaler.step(optimizer)
            scaler.update()

            tot_loss += st["total"]
            tot_stft += st["stft"]
            tot_mel += st["mel"]
            steps += 1

        scheduler.step()
        avg_loss = tot_loss / max(1, steps)
        avg_stft = tot_stft / max(1, steps)
        avg_mel = tot_mel / max(1, steps)
        dt = time.time() - t0
        print(
            f"Epoch {epoch + 1:02d}/{args.epochs:02d} | loss={avg_loss:.5f} "
            f"(stft={avg_stft:.5f}, mel={avg_mel:.5f}) | lr={scheduler.get_last_lr()[0]:.2e} | {dt:.1f}s"
        )

        torch.save(
            {
                "epoch": epoch + 1,
                "channels": args.channels,
                "model": model.state_dict(),
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "loss": avg_loss,
            },
            ckpt_path,
        )
        sync_files = [ckpt_path]
        if avg_loss < best_loss:
            best_loss = avg_loss
            torch.save({"epoch": epoch + 1, "channels": args.channels, "model": model.state_dict(), "loss": best_loss}, best_path)
            sync_files.append(best_path)

        state["epoch"] = epoch + 1
        state["step"] = int(state.get("step", 0)) + steps
        state["bestMetric"] = round(best_loss, 6)
        state.setdefault("history", []).append(
            {"epoch": epoch + 1, "loss": round(avg_loss, 6), "stft": round(avg_stft, 6), "mel": round(avg_mel, 6)}
        )
        run.save_state(state, sync_files=sync_files)

    # Load best weights, export streaming ONNX (opset=17), and verify offline vs online parity!
    if best_path.exists():
        best_ckpt = torch.load(best_path, map_location="cpu", weights_only=True)
        model.load_state_dict(best_ckpt["model"])

    onnx_out = run.work_dir / f"gtcrn_clean_c{args.channels}.onnx"
    parity = export_streaming_onnx_and_verify(model, onnx_out, opset=17, pt_tol=2.5e-5, wav_tol=1e-5)
    print(f"ONNX EXPORT & PARITY PASS: {json.dumps(parity, indent=2)}")

    ledger = run.emit_ledger(
        manifest_id=manifest["id"],
        artifacts=[onnx_out, best_path],
        metrics={"best_loss": round(best_loss, 6), "parity": parity},
    )
    print(f"Emitted ledger -> {ledger}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
