#ifndef POKKA_FFI_H
#define POKKA_FFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PokkaHandle PokkaHandle;

typedef struct PokkaStats {
    uint32_t steps;
    uint64_t total_samples;
    double prefill_ms;
    double ttfa_ms;
    double total_ms;
} PokkaStats;

typedef void (*PokkaChunkCb)(const float* samples, size_t len, void* user_data);

// Host contextual Japanese reading callback: writes space-separated `<ja:...>` tokens
// (UTF-8, NUL-terminated) for `span` into `out_buf`. Returns bytes written (>0), 0 if none,
// or negative on error / insufficient capacity.
typedef int32_t (*PokkaJaReadCb)(
    const char* span,
    char* out_buf,
    size_t out_cap,
    void* user_data
);

PokkaHandle* pokka_load_bundle(const char* bundle_dir, bool q8_flow);
void pokka_free_bundle(PokkaHandle* handle);
int32_t pokka_synth_stream(
    PokkaHandle* handle,
    const char* lang,
    const char* variety,
    const char* voice,
    const char* text,
    size_t chunk_frames,
    PokkaChunkCb cb,
    void* user_data,
    PokkaStats* out_stats
);
int32_t pokka_synth_stream_ja(
    PokkaHandle* handle,
    const char* voice,
    const char* text,
    size_t chunk_frames,
    PokkaJaReadCb ja_cb,
    void* ja_user_data,
    PokkaChunkCb cb,
    void* user_data,
    PokkaStats* out_stats
);

#ifdef __cplusplus
}
#endif

#endif
