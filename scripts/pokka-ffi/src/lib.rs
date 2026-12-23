// scripts/pokka-ffi/src/lib.rs — Pure-Rust C-FFI wrapper for Apache-2.0 pokka-core (BEL-505 / §2.4 Rule 17)
//
// Invariants:
//   - Pure CPU + Apple Accelerate AMX BLAS only (zero Metal, zero wgpu, zero PyTorch).
//   - Zero arbitrary voice cloning: resolve_voice always receives None for custom reference audio.

use pokka_core::{GenParams, PokkaFrontend, PokkaModel};
use std::ffi::{c_char, c_void, CStr};
use std::path::Path;

pub struct PokkaHandle {
    model: PokkaModel,
    frontend: PokkaFrontend,
}

#[repr(C)]
pub struct PokkaStats {
    pub steps: u32,
    pub total_samples: u64,
    pub prefill_ms: f64,
    pub ttfa_ms: f64,
    pub total_ms: f64,
}

pub type PokkaChunkCb = extern "C" fn(samples: *const f32, len: usize, user_data: *mut c_void);
pub type PokkaJaReadCb = extern "C" fn(
    span: *const c_char,
    out_buf: *mut c_char,
    out_cap: usize,
    user_data: *mut c_void,
) -> i32;

#[no_mangle]
pub extern "C" fn pokka_load_bundle(bundle_dir: *const c_char, q8_flow: bool) -> *mut PokkaHandle {
    if bundle_dir.is_null() {
        return std::ptr::null_mut();
    }
    let dir_str = match unsafe { CStr::from_ptr(bundle_dir) }.to_str() {
        Ok(s) => s,
        Err(_) => return std::ptr::null_mut(),
    };
    let dir = Path::new(dir_str);
    let model = match PokkaModel::from_dir(dir, q8_flow) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("pokka_load_bundle model err: {e}");
            return std::ptr::null_mut();
        }
    };
    let frontend = match PokkaFrontend::from_bundle_dir(dir) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("pokka_load_bundle frontend err: {e}");
            return std::ptr::null_mut();
        }
    };
    Box::into_raw(Box::new(PokkaHandle { model, frontend }))
}

#[no_mangle]
pub extern "C" fn pokka_free_bundle(handle: *mut PokkaHandle) {
    if !handle.is_null() {
        unsafe { drop(Box::from_raw(handle)) };
    }
}

#[no_mangle]
pub extern "C" fn pokka_synth_stream(
    handle: *mut PokkaHandle,
    lang: *const c_char,
    variety: *const c_char,
    voice: *const c_char,
    text: *const c_char,
    chunk_frames: usize,
    cb: Option<PokkaChunkCb>,
    user_data: *mut c_void,
    out_stats: *mut PokkaStats,
) -> i32 {
    if handle.is_null() || lang.is_null() || voice.is_null() || text.is_null() {
        return -1;
    }
    let h = unsafe { &*handle };
    let lang_s = match unsafe { CStr::from_ptr(lang) }.to_str() {
        Ok(s) => s,
        Err(_) => return -2,
    };
    let var_opt = if variety.is_null() {
        None
    } else {
        match unsafe { CStr::from_ptr(variety) }.to_str() {
            Ok(s) if !s.is_empty() => Some(s),
            _ => None,
        }
    };
    let voice_s = match unsafe { CStr::from_ptr(voice) }.to_str() {
        Ok(s) => s,
        Err(_) => return -3,
    };
    let text_s = match unsafe { CStr::from_ptr(text) }.to_str() {
        Ok(s) => s,
        Err(_) => return -4,
    };

    // Hard security invariant (Rule 17(a)): curated presets only, zero reference-audio cloning.
    let (v_frames, v_lat) = match h.model.resolve_voice(voice_s, None) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("pokka resolve_voice err: {e}");
            return -5;
        }
    };
    let tokens = h.frontend.encode(lang_s, text_s, var_opt);
    if tokens.is_empty() {
        return -6;
    }
    let params = GenParams {
        chunk_frames: if chunk_frames == 0 { 4 } else { chunk_frames },
        temp: 0.25,
        ..GenParams::default()
    };
    let mut total_samples: u64 = 0;
    let mut emit = |pcm: &[f32]| {
        total_samples += pcm.len() as u64;
        if let Some(f) = cb {
            f(pcm.as_ptr(), pcm.len(), user_data);
        }
    };
    let st = h.model.stream_tokens(&tokens, v_lat, v_frames, &params, None, &mut emit);
    if !out_stats.is_null() {
        unsafe {
            *out_stats = PokkaStats {
                steps: st.steps as u32,
                total_samples,
                prefill_ms: st.prefill_ms,
                ttfa_ms: st.ttfa_ms,
                total_ms: st.total_ms,
            };
        }
    }
    0
}

#[no_mangle]
pub extern "C" fn pokka_synth_stream_ja(
    handle: *mut PokkaHandle,
    voice: *const c_char,
    text: *const c_char,
    chunk_frames: usize,
    ja_cb: Option<PokkaJaReadCb>,
    ja_user_data: *mut c_void,
    cb: Option<PokkaChunkCb>,
    user_data: *mut c_void,
    out_stats: *mut PokkaStats,
) -> i32 {
    if handle.is_null() || voice.is_null() || text.is_null() {
        return -1;
    }
    let Some(ja_provider) = ja_cb else {
        return -7;
    };
    let h = unsafe { &*handle };
    let voice_s = match unsafe { CStr::from_ptr(voice) }.to_str() {
        Ok(s) => s,
        Err(_) => return -3,
    };
    let text_s = match unsafe { CStr::from_ptr(text) }.to_str() {
        Ok(s) => s,
        Err(_) => return -4,
    };
    let (v_frames, v_lat) = match h.model.resolve_voice(voice_s, None) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("pokka resolve_voice err: {e}");
            return -5;
        }
    };
    let tokens = match h.frontend.encode_japanese(text_s, |span| -> Result<Vec<String>, i32> {
        let Ok(c_span) = std::ffi::CString::new(span) else {
            return Err(-8);
        };
        let cap = (span.len() * 16).max(4096);
        let mut buf: Vec<u8> = vec![0u8; cap];
        let written = ja_provider(
            c_span.as_ptr(),
            buf.as_mut_ptr() as *mut c_char,
            cap,
            ja_user_data,
        );
        if written <= 0 {
            return Ok(Vec::new());
        }
        let used = (written as usize).min(cap - 1);
        let s = std::str::from_utf8(&buf[..used]).unwrap_or("");
        Ok(s.split_whitespace().map(|u| u.to_string()).collect())
    }) {
        Ok(t) if !t.is_empty() => t,
        _ => return -6,
    };
    let params = GenParams {
        chunk_frames: if chunk_frames == 0 { 4 } else { chunk_frames },
        temp: 0.25,
        ..GenParams::default()
    };
    let mut total_samples: u64 = 0;
    let mut emit = |pcm: &[f32]| {
        total_samples += pcm.len() as u64;
        if let Some(f) = cb {
            f(pcm.as_ptr(), pcm.len(), user_data);
        }
    };
    let st = h.model.stream_tokens(&tokens, v_lat, v_frames, &params, None, &mut emit);
    if !out_stats.is_null() {
        unsafe {
            *out_stats = PokkaStats {
                steps: st.steps as u32,
                total_samples,
                prefill_ms: st.prefill_ms,
                ttfa_ms: st.ttfa_ms,
                total_ms: st.total_ms,
            };
        }
    }
    0
}
