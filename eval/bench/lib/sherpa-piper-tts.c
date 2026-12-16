// eval/bench/lib/sherpa-piper-tts.c — Standalone macOS on-device sherpa-onnx VITS (Piper) TTS benchmark helper.
// Links against app/native/vendor/sherpa-onnx & onnxruntime-libs static frameworks (zero network, $0).
//
// Usage:
//   sherpa-piper-tts <model.onnx> <tokens.txt> <espeak-ng-data-dir> <num_threads> <manifest.tsv>
// Where manifest.tsv has lines: <id>\t<out.wav>\t<text>
// Prints JSON lines to stdout:
//   {"event":"loaded","modelLoadMs":...,"sampleRate":...}
//   {"event":"item","id":"...","ok":true,"ttfaMs":...,"totalMs":...,"durationSec":...,"sampleRate":...,"samples":...}

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "sherpa-onnx/c-api/c-api.h"

static double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

typedef struct {
  double t0_ms;
  double ttfa_ms;
  int chunks;
} ProgressCtx;

static int32_t on_progress(const float *samples, int32_t n, float progress, void *arg) {
  (void)samples;
  (void)progress;
  ProgressCtx *ctx = (ProgressCtx *)arg;
  if (ctx && n > 0) {
    if (ctx->ttfa_ms < 0.0) {
      ctx->ttfa_ms = now_ms() - ctx->t0_ms;
    }
    ctx->chunks += 1;
  }
  return 1;
}

static void print_json_escaped(const char *s) {
  putchar('"');
  for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
    if (*p == '"' || *p == '\\') {
      putchar('\\');
      putchar(*p);
    } else if (*p == '\n') {
      fputs("\\n", stdout);
    } else if (*p == '\r') {
      fputs("\\r", stdout);
    } else if (*p == '\t') {
      fputs("\\t", stdout);
    } else if (*p < 0x20) {
      printf("\\u%04x", *p);
    } else {
      putchar(*p);
    }
  }
  putchar('"');
}

int main(int argc, char **argv) {
  if (argc < 6) {
    fprintf(stderr, "Usage: %s <model.onnx> <tokens.txt> <data_dir> <num_threads> <manifest.tsv>\n", argv[0]);
    return 2;
  }

  const char *model_path = argv[1];
  const char *tokens_path = argv[2];
  const char *data_dir = argv[3];
  int num_threads = atoi(argv[4]);
  if (num_threads <= 0) num_threads = 2;
  const char *manifest_path = argv[5];

  SherpaOnnxOfflineTtsConfig cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.model.vits.model = model_path;
  cfg.model.vits.tokens = tokens_path;
  cfg.model.vits.data_dir = data_dir;
  cfg.model.vits.noise_scale = 0.667f;
  cfg.model.vits.noise_scale_w = 0.8f;
  cfg.model.vits.length_scale = 1.0f;
  cfg.model.num_threads = num_threads;
  cfg.model.debug = 0;
  cfg.model.provider = "cpu";
  cfg.max_num_sentences = 1;
  cfg.silence_scale = 0.2f;

  double t_load0 = now_ms();
  const SherpaOnnxOfflineTts *tts = SherpaOnnxCreateOfflineTts(&cfg);
  double load_ms = now_ms() - t_load0;
  if (!tts) {
    fprintf(stderr, "Failed to create SherpaOnnxOfflineTts for %s\n", model_path);
    return 1;
  }

  int32_t sr = SherpaOnnxOfflineTtsSampleRate(tts);
  printf("{\"event\":\"loaded\",\"modelLoadMs\":%.1f,\"sampleRate\":%d}\n", load_ms, sr);
  fflush(stdout);

  FILE *fp = fopen(manifest_path, "r");
  if (!fp) {
    fprintf(stderr, "Failed to open manifest: %s\n", manifest_path);
    SherpaOnnxDestroyOfflineTts(tts);
    return 1;
  }

  char line[16384];
  while (fgets(line, sizeof(line), fp)) {
    size_t len = strlen(line);
    while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) {
      line[--len] = '\0';
    }
    if (len == 0) continue;

    char *tab1 = strchr(line, '\t');
    if (!tab1) continue;
    *tab1 = '\0';
    char *id = line;

    char *tab2 = strchr(tab1 + 1, '\t');
    if (!tab2) continue;
    *tab2 = '\0';
    char *out_wav = tab1 + 1;
    char *text = tab2 + 1;

    SherpaOnnxGenerationConfig gcfg;
    memset(&gcfg, 0, sizeof(gcfg));
    gcfg.silence_scale = 0.2f;
    gcfg.speed = 1.0f;
    gcfg.sid = 0;

    ProgressCtx pctx;
    pctx.t0_ms = now_ms();
    pctx.ttfa_ms = -1.0;
    pctx.chunks = 0;

    const SherpaOnnxGeneratedAudio *audio =
        SherpaOnnxOfflineTtsGenerateWithConfig(tts, text, &gcfg, on_progress, &pctx);
    double total_ms = now_ms() - pctx.t0_ms;

    if (!audio || !audio->samples || audio->n <= 0) {
      printf("{\"event\":\"item\",\"id\":");
      print_json_escaped(id);
      printf(",\"ok\":false,\"ttfaMs\":null,\"totalMs\":%.1f,\"error\":\"empty_audio\"}\n", total_ms);
      fflush(stdout);
      if (audio) SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
      continue;
    }

    int32_t wrote = SherpaOnnxWriteWave(audio->samples, audio->n, audio->sample_rate, out_wav);
    double dur_sec = audio->sample_rate > 0 ? ((double)audio->n / (double)audio->sample_rate) : 0.0;
    double ttfa = pctx.ttfa_ms >= 0.0 ? pctx.ttfa_ms : total_ms;

    printf("{\"event\":\"item\",\"id\":");
    print_json_escaped(id);
    printf(",\"ok\":%s,\"ttfaMs\":%.1f,\"totalMs\":%.1f,\"durationSec\":%.3f,\"sampleRate\":%d,\"samples\":%d,\"chunks\":%d}\n",
           wrote ? "true" : "false", ttfa, total_ms, dur_sec, audio->sample_rate, audio->n, pctx.chunks);
    fflush(stdout);

    SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
  }

  fclose(fp);
  SherpaOnnxDestroyOfflineTts(tts);
  return 0;
}
