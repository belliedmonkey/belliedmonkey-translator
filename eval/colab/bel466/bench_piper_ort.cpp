// bench_piper_ort.cpp — Standalone native macOS ORT 1.28 benchmark for INT8 Piper VITS models (BEL-466 Phase 1).
// Uses espeak-ng symbols exported by vendored SherpaOnnxC.framework for exact Piper G2P,
// and direct onnxruntime.framework C++ API with DisableMemPattern + DisableCpuMemArena + ORT_ENABLE_BASIC
// (or optional arena_shrinkage) to measure true Peak RSS / Peak Footprint via `/usr/bin/time -l`.
//
// Build (from repo root):
//   clang++ -O2 -std=c++17 \
//     -Iapp/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64/onnxruntime.framework/Headers \
//     -Fapp/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -Fapp/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     -framework onnxruntime -framework SherpaOnnxC \
//     -Wl,-rpath,@executable_path/../../app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
//     -Wl,-rpath,@executable_path/../../app/native/vendor/sherpa-onnx/macos/sherpa-onnx.xcframework/macos-arm64_x86_64 \
//     eval/colab/bel466/bench_piper_ort.cpp -o .local/w3t6-work/bench_piper_ort
//
// Usage:
//   bench_piper_ort <model.onnx> <espeak_data_dir> <espeak_voice> <phoneme_map.tsv> <sample_rate> <noise_scale> <length_scale> <noise_w> <sid_or_-1> <mode:noarena|shrink|default> <jobs.tsv> <out_dir>
// Where phoneme_map.tsv has lines: <hex_utf8_key>\t<id>
// Where jobs.tsv has lines: <id>\t<text>

#include <onnxruntime_cxx_api.h>
#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach.h>
#include <mach/task_info.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

extern "C" {
int espeak_Initialize(int output, int buflength, const char* path, int options);
int espeak_SetVoiceByName(const char* name);
const char* espeak_TextToPhonemes(const void** textptr, int textmode, int phonememode);
const char* espeak_TextToPhonemesWithTerminator(const void** textptr, int textmode, int phonememode, int* terminator);
int espeak_Terminate(void);
}

static void sample_mem(double& foot_mb, double& rss_mb) {
    task_vm_info_data_t info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count) == KERN_SUCCESS) {
        foot_mb = static_cast<double>(info.phys_footprint) / 1048576.0;
        rss_mb = static_cast<double>(info.resident_size) / 1048576.0;
    } else {
        foot_mb = -1.0;
        rss_mb = -1.0;
    }
}

static void write_wav(const std::string& path, const float* samples, size_t n, int sr) {
    uint32_t data_size = static_cast<uint32_t>(n * 2);
    uint32_t chunk_size = 36 + data_size;
    uint32_t sub1 = 16, byte_rate = sr * 2, sr32 = sr;
    uint16_t audio_fmt = 1, num_ch = 1, block_align = 2, bps = 16;
    std::ofstream f(path, std::ios::binary);
    f.write("RIFF", 4); f.write(reinterpret_cast<char*>(&chunk_size), 4); f.write("WAVE", 4);
    f.write("fmt ", 4); f.write(reinterpret_cast<char*>(&sub1), 4); f.write(reinterpret_cast<char*>(&audio_fmt), 2);
    f.write(reinterpret_cast<char*>(&num_ch), 2); f.write(reinterpret_cast<char*>(&sr32), 4); f.write(reinterpret_cast<char*>(&byte_rate), 4);
    f.write(reinterpret_cast<char*>(&block_align), 2); f.write(reinterpret_cast<char*>(&bps), 2);
    f.write("data", 4); f.write(reinterpret_cast<char*>(&data_size), 4);
    std::vector<int16_t> pcm(n);
    for (size_t i = 0; i < n; ++i) {
        float v = std::max(-1.0f, std::min(1.0f, samples[i]));
        pcm[i] = static_cast<int16_t>(v * 32767.0f);
    }
    f.write(reinterpret_cast<char*>(pcm.data()), data_size);
}

static std::string hex_decode(const std::string& hex) {
    std::string out;
    out.reserve(hex.size() / 2);
    for (size_t i = 0; i + 1 < hex.size(); i += 2) {
        int hi = std::stoi(hex.substr(i, 2), nullptr, 16);
        out.push_back(static_cast<char>(hi));
    }
    return out;
}

// Split UTF-8 string into individual Unicode scalar UTF-8 strings
static std::vector<std::string> utf8_codepoints(const std::string& s) {
    std::vector<std::string> out;
    size_t i = 0, n = s.size();
    while (i < n) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t len = 1;
        if ((c & 0x80) == 0) len = 1;
        else if ((c & 0xE0) == 0xC0) len = 2;
        else if ((c & 0xF0) == 0xE0) len = 3;
        else if ((c & 0xF8) == 0xF0) len = 4;
        if (i + len > n) len = n - i;
        out.push_back(s.substr(i, len));
        i += len;
    }
    return out;
}

static std::string normalize_nfd(const std::string& utf8) {
    CFStringRef s = CFStringCreateWithBytes(
        kCFAllocatorDefault,
        reinterpret_cast<const UInt8*>(utf8.data()),
        static_cast<CFIndex>(utf8.size()),
        kCFStringEncodingUTF8,
        false);
    if (!s) return utf8;
    CFMutableStringRef ms = CFStringCreateMutableCopy(kCFAllocatorDefault, 0, s);
    CFRelease(s);
    if (!ms) return utf8;
    CFStringNormalize(ms, kCFStringNormalizationFormD);
    CFIndex maxSize = CFStringGetMaximumSizeForEncoding(CFStringGetLength(ms), kCFStringEncodingUTF8) + 1;
    std::string out(static_cast<size_t>(maxSize), '\0');
    if (CFStringGetCString(ms, out.data(), maxSize, kCFStringEncodingUTF8)) {
        out.resize(std::strlen(out.c_str()));
    } else {
        out = utf8;
    }
    CFRelease(ms);
    return out;
}

static std::string phonemize_espeak(const std::string& text) {
    std::string ipa;
    const void* ptr = text.c_str();
    while (ptr != nullptr) {
        const char* p = static_cast<const char*>(ptr);
        if (*p == '\0') break;
        int terminator = 0;
        // textmode=1 (UTF-8), phonememode=0x02 (IPA, no tie)
        const char* ph = espeak_TextToPhonemesWithTerminator(&ptr, 1, 0x02, &terminator);
        if (ph && *ph) {
            if (!ipa.empty() && ipa.back() != ' ') ipa.push_back(' ');
            // Strip espeak language switch markers like "(en)" / "(de)" (matching piper-phonemize)
            const char* q = ph;
            while (*q) {
                if (*q == '(') {
                    const char* close = std::strchr(q, ')');
                    if (close && (close - q) <= 12) {
                        q = close + 1;
                        continue;
                    }
                }
                ipa.push_back(*q++);
            }
        }
        // Append clause/sentence terminator punctuation matching piper-phonemize
        int punc = terminator & 0x000FFFFF;
        if ((punc & 0x00008000) != 0) { /* clause pause */ }
        int ttype = punc & 0x0000F000;
        if (ttype == 0x00001000) ipa += ".";
        else if (ttype == 0x00002000) ipa += "?";
        else if (ttype == 0x00003000) ipa += "!";
        else if (ttype == 0x00004000) ipa += ",";
        else if (ttype == 0x00005000) ipa += ":";
        else if (ttype == 0x00006000) ipa += ";";
    }
    return normalize_nfd(ipa);
}

int main(int argc, char** argv) {
    if (argc < 13) {
        std::cerr << "Usage: bench_piper_ort <model.onnx> <espeak_data_dir> <espeak_voice> <phoneme_map.tsv> "
                     "<sr> <noise_scale> <length_scale> <noise_w> <sid_or_-1> <mode:noarena|shrink|default> <jobs.tsv> <out_dir>\n";
        return 2;
    }
    std::string model_path = argv[1];
    std::string espeak_dir = argv[2];
    std::string espeak_voice = argv[3];
    std::string pmap_path = argv[4];
    int sr = std::stoi(argv[5]);
    float noise_scale = std::stof(argv[6]);
    float length_scale = std::stof(argv[7]);
    float noise_w = std::stof(argv[8]);
    int64_t sid = std::stoll(argv[9]);
    std::string mode = argv[10];
    std::string jobs_path = argv[11];
    std::string out_dir = argv[12];

    double start_foot = 0, start_rss = 0;
    sample_mem(start_foot, start_rss);

    // Load phoneme_id_map
    std::unordered_map<std::string, int64_t> pmap;
    {
        std::ifstream pf(pmap_path);
        std::string line;
        while (std::getline(pf, line)) {
            if (line.empty()) continue;
            size_t tab = line.find('\t');
            if (tab == std::string::npos) continue;
            std::string k = hex_decode(line.substr(0, tab));
            int64_t id = std::stoll(line.substr(tab + 1));
            pmap[k] = id;
        }
    }
    int64_t bos_id = pmap.count("^") ? pmap["^"] : 1;
    int64_t eos_id = pmap.count("$") ? pmap["$"] : 2;
    int64_t pad_id = pmap.count("_") ? pmap["_"] : 0;

    // Initialize espeak-ng (AUDIO_OUTPUT_SYNCHRONOUS = 2)
    int es_sr = espeak_Initialize(2, 0, espeak_dir.c_str(), 0);
    if (es_sr <= 0) {
        std::cerr << "ERROR: espeak_Initialize failed for " << espeak_dir << "\n";
        return 1;
    }
    if (espeak_SetVoiceByName(espeak_voice.c_str()) != 0) {
        std::cerr << "ERROR: espeak_SetVoiceByName failed for " << espeak_voice << "\n";
        return 1;
    }

    auto t_load0 = std::chrono::steady_clock::now();
    Ort::Env env(ORT_LOGGING_LEVEL_WARNING, "piper_ort");
    Ort::SessionOptions opts;
    opts.SetIntraOpNumThreads(2);
    opts.SetInterOpNumThreads(1);
    if (mode == "noarena") {
        opts.DisableMemPattern();
        opts.DisableCpuMemArena();
        opts.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_BASIC);
    } else if (mode == "shrink") {
        opts.DisableMemPattern();
        opts.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_BASIC);
    } else {
        opts.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_ALL);
    }
    Ort::Session sess(env, model_path.c_str(), opts);
    double load_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_load0).count();

    Ort::RunOptions run_opts;
    if (mode == "shrink") {
        run_opts.AddConfigEntry("memory.enable_memory_arena_shrinkage", "cpu:0");
    }

    Ort::AllocatorWithDefaultOptions alloc;
    size_t n_in = sess.GetInputCount();
    std::vector<std::string> in_names_s;
    std::vector<const char*> in_names;
    bool has_sid = false;
    for (size_t i = 0; i < n_in; ++i) {
        auto nm = sess.GetInputNameAllocated(i, alloc);
        in_names_s.push_back(nm.get());
        if (in_names_s.back() == "sid") has_sid = true;
    }
    for (auto& s : in_names_s) in_names.push_back(s.c_str());
    auto out_nm_a = sess.GetOutputNameAllocated(0, alloc);
    std::string out_name_s = out_nm_a.get();
    const char* out_names[1] = {out_name_s.c_str()};

    Ort::MemoryInfo mem = Ort::MemoryInfo::CreateCpu(
        mode == "noarena" ? OrtDeviceAllocator : OrtArenaAllocator, OrtMemTypeDefault);

    double load_foot = 0, load_rss = 0;
    sample_mem(load_foot, load_rss);
    std::cout << "LOADED voice=" << espeak_voice << " mode=" << mode << " hasSid=" << has_sid
              << " loadMs=" << load_ms << " startFoot=" << start_foot << "MB loadFoot=" << load_foot
              << "MB loadRss=" << load_rss << "MB\n";

    std::ifstream jf(jobs_path);
    std::string line;
    double tot_ms = 0.0, tot_dur = 0.0;
    int count = 0;
    while (std::getline(jf, line)) {
        if (line.empty()) continue;
        size_t tab = line.find('\t');
        if (tab == std::string::npos) continue;
        std::string uid = line.substr(0, tab);
        std::string text = line.substr(tab + 1);

        std::string ipa = phonemize_espeak(text);
        auto cps = utf8_codepoints(ipa);
        std::vector<int64_t> ids;
        ids.reserve(cps.size() * 2 + 4);
        ids.push_back(bos_id);
        ids.push_back(pad_id);
        for (size_t ci = 0; ci < cps.size(); ) {
            // Greedy 2-codepoint match first for Piper 1.5 diphthongs (aɪ, aʊ, ɔɪ, eɪ, oʊ)
            if (ci + 1 < cps.size()) {
                std::string pair = cps[ci] + cps[ci + 1];
                auto it2 = pmap.find(pair);
                if (it2 != pmap.end()) {
                    ids.push_back(it2->second);
                    ids.push_back(pad_id);
                    ci += 2;
                    continue;
                }
            }
            auto it = pmap.find(cps[ci]);
            if (it != pmap.end()) {
                ids.push_back(it->second);
                ids.push_back(pad_id);
            }
            ci += 1;
        }
        ids.push_back(eos_id);

        int64_t in_len = static_cast<int64_t>(ids.size());
        int64_t in_shape[2] = {1, in_len};
        int64_t len_shape[1] = {1};
        float scales[3] = {noise_scale, length_scale, noise_w};
        int64_t sc_shape[1] = {3};
        int64_t sid_val = sid >= 0 ? sid : 0;
        int64_t sid_shape[1] = {1};

        std::vector<Ort::Value> ins;
        for (const auto& nm : in_names_s) {
            if (nm == "input") {
                ins.push_back(Ort::Value::CreateTensor<int64_t>(mem, ids.data(), ids.size(), in_shape, 2));
            } else if (nm == "input_lengths") {
                ins.push_back(Ort::Value::CreateTensor<int64_t>(mem, &in_len, 1, len_shape, 1));
            } else if (nm == "scales") {
                ins.push_back(Ort::Value::CreateTensor<float>(mem, scales, 3, sc_shape, 1));
            } else if (nm == "sid") {
                ins.push_back(Ort::Value::CreateTensor<int64_t>(mem, &sid_val, 1, sid_shape, 1));
            }
        }

        auto t0 = std::chrono::steady_clock::now();
        auto outs = sess.Run(run_opts, in_names.data(), ins.data(), ins.size(), out_names, 1);
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

        auto info = outs[0].GetTensorTypeAndShapeInfo();
        size_t n_samp = info.GetElementCount();
        const float* audio = outs[0].GetTensorData<float>();
        double dur = static_cast<double>(n_samp) / static_cast<double>(sr);
        tot_ms += ms;
        tot_dur += dur;
        count += 1;

        write_wav(out_dir + "/" + uid + ".wav", audio, n_samp, sr);
        double f_mb = 0, r_mb = 0;
        sample_mem(f_mb, r_mb);
        std::cout << "ITEM " << uid << " ids=" << ids.size() << " genMs=" << ms
                  << " dur=" << dur << "s rtf=" << ((ms / 1000.0) / std::max(dur, 0.001))
                  << " foot=" << f_mb << "MB rss=" << r_mb << "MB\n";
    }
    std::cout << "SUMMARY n=" << count << " totalGenMs=" << tot_ms << " totalDur=" << tot_dur
              << "s avgRTF=" << ((tot_ms / 1000.0) / std::max(tot_dur, 0.001)) << "\n";
    espeak_Terminate();
    return 0;
}
