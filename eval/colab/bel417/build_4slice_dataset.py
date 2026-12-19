#!/usr/bin/env python3
"""Build the frozen 120-item 4-slice benchmark dataset for BEL-417.

Slices (30 items each = 120 total):
  1. zh_th            (15 zh-CN->th + 15 th->zh-CN): Thai travel, dishes, honorifics, space-less clauses, numbers
  2. en_zhtw          (30 en->zh-TW): 4 frozen M5a items + 26 CC0 Taiwan lexical/script traps
  3. ux09_subtitle    (30 en->zh-CN): 15 real cues from web-quality-v2.json + 15 long spoken cues for UX-09 1-line fit
  4. tech_code_entity (20 en->zh-CN + 10 zh-CN->en): 10 frozen M2 items (incl. William I trap) + 20 CC0 code/CLI/URL/LaTeX items

100% open/CC0/CC-BY-SA-4.0 read-only eval; zero Gemini outputs, zero user private data.
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT_PATH = ROOT / "eval" / "bench" / "datasets" / "bel417-4slice-v1.json"


def sha256_str(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def make_item(
    item_id: str,
    sl: str,
    src_lang: str,
    tgt_lang: str,
    text: str,
    license_name: str = "CC0-1.0",
    provenance: dict | None = None,
    meta: dict | None = None,
) -> dict:
    rec = {
        "id": item_id,
        "slice": sl,
        "direction": f"{src_lang}->{tgt_lang}",
        "sourceLang": src_lang,
        "targetLang": tgt_lang,
        "inputText": text,
        "authoritativeSource": text,
        "sourceSha256": sha256_str(text),
        "provenance": provenance or {"dataset": "belliedmonkey-cc0-bel417", "license": license_name},
    }
    if meta:
        rec["meta"] = meta
    return rec


def build_slice1_zh_th() -> list[dict]:
    zh_to_th = [
        ("zh-th-01", "请问去素万那普机场的快线列车在几号站台发车？", {"bucket": "transit-place"}),
        ("zh-th-02", "我要一份冬阴功汤、一份泰式炒河粉，还有一份芒果糯米饭，微辣，不要放香菜。", {"bucket": "cuisine-order"}),
        ("zh-th-03", "这份账单总共是 3,500 泰铢，已经包含 7% 的增值税和 10% 的服务费了。", {"bucket": "numbers-currency"}),
        ("zh-th-04", "不好意思，请问附近有可以刷信用卡或者扫码支付的药店吗？", {"bucket": "polite-colloquial"}),
        ("zh-th-05", "明天早上 8 点半我们在清迈古城塔佩门集合，请提前 15 分钟到达。", {"bucket": "place-time"}),
        ("zh-th-06", "这杯泰式奶茶请帮我做半糖、少冰，谢谢您。", {"bucket": "cuisine-polite"}),
        ("zh-th-07", "因为曼谷下午 5 点到 7 点非常堵车，我们最好坐轻轨 BTS 去暹罗广场。", {"bucket": "transit-colloquial"}),
        ("zh-th-08", "请问这件棉质衬衫有 L 码吗？如果买两件可以打九折吗？", {"bucket": "shopping-numbers"}),
        ("zh-th-09", "我们对合同第 4 条的交付期限有疑问，希望能把上线时间顺延两周。", {"bucket": "business-formal"}),
        ("zh-th-10", "我在酒店前台寄存了两件行李，退房后下午 4 点回来取，行李牌号码是 208。", {"bucket": "hotel-numbers"}),
        ("zh-th-11", "我对花生和海鲜严重过敏，请务必确认这道菜里没有放虾酱或花生碎。", {"bucket": "safety-allergy"}),
        ("zh-th-12", "下载完离线语音包后，就算手机没有网络信号，也可以继续进行双语实时字幕翻译。", {"bucket": "product-tech"}),
        ("zh-th-13", "昨天晚上的雷阵雨导致航班延误了 2 小时 40 分钟，所以我们凌晨才到芭提雅。", {"bucket": "travel-time"}),
        ("zh-th-14", "请问从大皇宫坐渡轮到郑王庙需要多久？单程船票多少钱？", {"bucket": "landmark-transit"}),
        ("zh-th-15", "别急，你先把问题从头到尾慢慢讲一遍，我听完再给你出主意。", {"bucket": "colloquial-spoken"}),
    ]
    th_to_zh = [
        ("th-zh-01", "รถไฟด่วนไปสนามบินสุวรรณภูมิอยู่ที่ชานชาลาหมายเลขสองครับ ออกทุกสิบห้านาที", {"bucket": "transit-polite"}),
        ("th-zh-02", "ขอต้มยำกุ้งน้ำข้นหนึ่งชาม ผัดไทยกุ้งสดหนึ่งจาน แล้วก็ชาไทยหวานน้อยไม่ใส่น้ำแข็งเยอะค่ะ", {"bucket": "cuisine-order"}),
        ("th-zh-03", "ราคาทั้งหมด 4,280 บาท รวมภาษีมูลค่าเพิ่ม 7% เรียบร้อยแล้วครับ รับเงินสดหรือสแกนคิวอาร์โค้ดก็ได้", {"bucket": "numbers-currency"}),
        ("th-zh-04", "ช่วงเย็นแถวอโศกกับสยามรถติดหนักมาก แนะนำให้นั่งรถไฟฟ้าบีทีเอสจะเร็วกว่าขับรถเองเยอะเลยครับ", {"bucket": "spaceless-long-colloquial"}),
        ("th-zh-05", "พรุ่งนี้ตอน 09:30 น. เรามีนัดประชุมกับทีมวิศวกรที่เชียงใหม่เพื่อสรุปแผนเปิดตัวรุ่นใหม่ค่ะ", {"bucket": "business-time"}),
        ("th-zh-06", "ขอโทษนะคะ ห้องน้ำอยู่ตรงไหนคะ แล้วตรงชั้นสามมีร้านขายยาที่เปิดถึงสี่ทุ่มไหมคะ", {"bucket": "polite-question"}),
        ("th-zh-07", "ผมแพ้ถั่วลิสงกับอาหารทะเลอย่างรุนแรง รบกวนเช็กให้หน่อยนะครับว่าเมนูนี้ใส่น้ำปลาหรือกุ้งแห้งไหม", {"bucket": "safety-allergy"}),
        ("th-zh-08", "หลังจากอัปเดตแอปเป็นเวอร์ชัน 1.24 แล้ว ระบบแปลภาษาแบบออฟไลน์ทำงานได้เร็วขึ้นและใช้หน่วยความจำน้อยลง", {"bucket": "product-tech"}),
        ("th-zh-09", "ถ้าซื้อครบ 2,000 บาทขึ้นไป สามารถขอทำเอกสารคืนภาษีสำหรับนักท่องเที่ยวที่เคาน์เตอร์ชั้นหนึ่งได้เลยค่ะ", {"bucket": "shopping-tax"}),
        ("th-zh-10", "เที่ยวบินจากกรุงเทพฯ ไปภูเก็ตล่าช้าไปประมาณ 45 นาทีเนื่องจากสภาพอากาศแปรปรวนบริเวณรันเวย์", {"bucket": "travel-formal"}),
        ("th-zh-11", "ไม่ต้องรีบนะครับ ค่อยๆ อธิบายทีละขั้นตอนได้เลย เดี๋ยวผมช่วยจดประเด็นสำคัญไว้ให้เอง", {"bucket": "colloquial-spoken"}),
        ("th-zh-12", "ข้าวเหนียวมะม่วงร้านนี้กะทิหอมมันมากแต่มะม่วงวันนี้ยังไม่ค่อยสุกเท่าไรเลยเปรี้ยวนิดหน่อย", {"bucket": "spaceless-colloquial"}),
        ("th-zh-13", "กรุณาเช็กเอาต์ก่อนเที่ยงวันนะครับ หากต้องการฝากกระเป๋าไว้ที่ล็อบบี้สามารถฝากได้ฟรีจนถึงหกโมงเย็น", {"bucket": "hotel-polite"}),
        ("th-zh-14", "สัญญาฉบับนี้มีผลบังคับใช้ตั้งแต่วันที่ 1 มกราคม 2027 เป็นต้นไป โดยมีระยะเวลาทั้งหมด 18 เดือน", {"bucket": "legal-dates"}),
        ("th-zh-15", "เรือข้ามฟากจากท่าเตียนไปวัดอรุณใช้เวลาไม่ถึงห้านาที ค่าโดยสารแค่คนละ 5 บาทเท่านั้นเองครับ", {"bucket": "landmark-numbers"}),
    ]
    out = [make_item(i, "zh_th", "zh-CN", "th", t, meta=m) for i, t, m in zh_to_th]
    out += [make_item(i, "zh_th", "th", "zh-CN", t, meta=m) for i, t, m in th_to_zh]
    return out


def build_slice2_en_zhtw() -> list[dict]:
    ms = json.loads((ROOT / "eval" / "bench" / "datasets" / "model-simul-v1.json").read_text(encoding="utf-8"))
    out: list[dict] = []
    for it in ms["items"]:
        if it.get("targetLang") == "zh-TW":
            out.append(
                make_item(
                    f"zhtw-{it['id']}",
                    "en_zhtw",
                    "en",
                    "zh-TW",
                    it["authoritativeSource"],
                    license_name=it["provenance"]["license"],
                    provenance={"dataset": "model-simul-v1.json", "sourceId": it["id"], "license": it["provenance"]["license"]},
                    meta={"bucket": "m5a-anchor", "expectedTwTerms": it.get("expectedTwTerms", [])},
                )
            )

    extra = [
        ("zhtw-05", "Please select Traditional Chinese in the software settings so the database cache refreshes automatically.", ["繁體中文", "軟體", "資料庫", "快取"]),
        ("zhtw-06", "The production server dropped 12% of packets because the firmware update reset the default network interface.", ["伺服器", "韌體", "預設", "網路"]),
        ("zhtw-07", "Before installing the browser plugin, verify that your operating system is compatible with the new audio driver.", ["外掛", "作業系統", "相容", "音訊"]),
        ("zhtw-08", "Click the right button on your wireless mouse to copy the video file onto the external hard drive.", ["滑鼠", "影片", "檔案", "硬碟"]),
        ("zhtw-09", "Lowering the screen resolution from 4K to 1080p cut GPU memory usage by 38% during live streaming.", ["螢幕", "解析度", "記憶體"]),
        ("zhtw-10", "Users can take the Taipei MRT or hail a taxi to reach the conference venue within 20 minutes.", ["捷運", "計程車"]),
        ("zhtw-11", "The cloud backup service encrypts your personal information locally before uploading each 16 MB chunk.", ["資訊", "備份"]),
        ("zhtw-12", "A faulty memory module caused the workstation to freeze whenever the compiler linked large binary files.", ["記憶體", "檔案"]),
        ("zhtw-13", "Enable hardware acceleration to improve video playback quality and reduce frame drops on older laptops.", ["硬體", "影片", "品質"]),
        ("zhtw-14", "The IT administrator revoked the expired security certificate and restarted the proxy server at 03:00.", ["伺服器", "憑證"]),
        ("zhtw-15", "Our mobile app supports offline speech recognition without sending any microphone audio to remote servers.", ["音訊", "伺服器"]),
        ("zhtw-16", "Clearing the browser cache fixed the login loop, though saved form preferences remained intact.", ["快取", "登入"]),
        ("zhtw-17", "High network latency degraded the voice call quality even when download bandwidth exceeded 500 Mbps.", ["網路", "延遲", "品質", "頻寬"]),
        ("zhtw-18", "The office color laser printer jammed on page 42 while printing the quarterly financial spreadsheet.", ["印表機"]),
        ("zhtw-19", "Developers should test keyboard shortcuts and touch targets on both narrow phones and wide desktop screens.", ["鍵盤", "螢幕"]),
        ("zhtw-20", "When the solid-state hard drive reaches 95% capacity, database write throughput drops sharply.", ["硬碟", "資料庫"]),
        ("zhtw-21", "Open the default terminal application and check whether the local software package is up to date.", ["預設", "軟體"]),
        ("zhtw-22", "We migrated 1.4 million user accounts to a replicated database cluster with zero scheduled downtime.", ["資料庫", "帳號"]),
        ("zhtw-23", "The camera firmware introduces 10-bit video recording and faster autofocus tracking in low light.", ["韌體", "影片"]),
        ("zhtw-24", "Do not unplug the USB flash drive until the operating system confirms that all cached writes have finished.", ["作業系統", "快取"]),
        ("zhtw-25", "Third-party browser extensions must declare every network permission explicitly in the manifest file.", ["網路", "檔案"]),
        ("zhtw-26", "Audio quality improved noticeably after we switched from Bluetooth hands-free mode to a wired headset.", ["音訊", "品質"]),
        ("zhtw-27", "The engineering team released a hotfix for the login crash affecting devices with 6 GB of memory.", ["登入", "記憶體"]),
        ("zhtw-28", "Please export the bilingual transcript as an HTML document so colleagues can review it on any screen.", ["螢幕"]),
        ("zhtw-29", "Because the old accounting software is not compatible with arm64 chips, the branch still runs an x86 server.", ["軟體", "相容", "伺服器"]),
        ("zhtw-30", "Activate two-factor authentication using an authenticator app instead of SMS verification codes for stronger security.", ["驗證"]),
    ]
    for iid, text, terms in extra:
        out.append(make_item(iid, "en_zhtw", "en", "zh-TW", text, meta={"bucket": "tw-lexical-trap", "expectedTwTerms": terms}))
    return out


def build_slice3_ux09_subtitle() -> list[dict]:
    wq = json.loads((ROOT / "eval" / "bench" / "datasets" / "web-quality-v2.json").read_text(encoding="utf-8"))
    out: list[dict] = []
    idx = 1

    # Pull real English subtitle cues from media-01 (YouTube json3) and media-02 (Podcast WebVTT)
    for m in wq["mediaStreams"]:
        p = m.get("payload", {})
        if m["id"] == "media-01-youtube-tech-talk" and "json3" in p:
            j = json.loads(p["json3"])
            for ev in j.get("events", []):
                txt = "".join(s.get("utf8", "") for s in ev.get("segs", [])).strip()
                if len(txt.split()) >= 7 and idx <= 10:
                    out.append(
                        make_item(
                            f"ux09-{idx:02d}",
                            "ux09_subtitle",
                            "en",
                            "zh-CN",
                            txt,
                            license_name="CC0-1.0",
                            provenance={"dataset": "web-quality-v2.json", "stream": m["id"], "license": "CC0-1.0"},
                            meta={"durationMs": ev.get("dDurationMs", 3000), "bucket": "youtube-tech-talk"},
                        )
                    )
                    idx += 1
        elif m["id"] == "media-02-podcast-webvtt-transcript" and "vtt" in p:
            lines = [ln.strip() for ln in p["vtt"].splitlines()]
            for ln in lines:
                if not ln or ln.startswith("WEBVTT") or "-->" in ln:
                    continue
                clean = re.sub(r"<[^>]+>", "", ln).replace("&nbsp;", " ").strip()
                # Skip Chinese native control line
                if re.search(r"[\u4e00-\u9fff]", clean):
                    continue
                if len(clean.split()) >= 8 and idx <= 15:
                    out.append(
                        make_item(
                            f"ux09-{idx:02d}",
                            "ux09_subtitle",
                            "en",
                            "zh-CN",
                            clean,
                            license_name="CC0-1.0",
                            provenance={"dataset": "web-quality-v2.json", "stream": m["id"], "license": "CC0-1.0"},
                            meta={"durationMs": 4500, "bucket": "podcast-vtt"},
                        )
                    )
                    idx += 1

    # Add 15 realistic long spoken YouTube/conference cues that bloat into 2 pages when translated verbosely
    spoken_extra = [
        ("If you look closely at the latency flamegraph right here, you can see that almost half the time is spent waiting for DNS.", 4200),
        ("What most people forget when tuning a small language model is that bad training data hurts way more than fewer parameters.", 4600),
        ("So instead of sending every single keystroke over the network, we buffer locally and only flush once the speaker pauses.", 4400),
        ("And by the way, if your battery drops below twenty percent, the app automatically falls back to lightweight CPU inference.", 4500),
        ("Let me pause right here and show you why naive punctuation splitting completely breaks on abbreviations like Dr. and p.m.", 4800),
        ("The whole point of keeping audio on your own phone is that private conversations never leave the device in the first place.", 4500),
        ("When we tested this on a noisy street corner at 5 dB SNR, the old energy threshold chopped every sentence in half.", 4700),
        ("You don't need a massive data center GPU to run real-time voice activity detection; a 2 MB ONNX model handles it easily.", 4900),
        ("Notice how the overlay stays pinned above the progress bar so it never jumps around when you move your mouse cursor.", 4400),
        ("Before we wrap up today's walkthrough, remember to back up your local vocabulary deck before wiping browser storage.", 4600),
        ("Actually, the tricky part wasn't training the neural network itself—it was matching the exact mel spectrogram layout in Swift.", 4800),
        ("Whenever two speakers talk over each other in different languages, a two-second detection window feels noticeably sluggish.", 4600),
        ("That single off-by-one bug in the subtitle timer caused seventy-nine blank flashes during a fifteen-minute live stream.", 4500),
        ("If you're traveling in Bangkok and have no roaming data, offline Thai speech synthesis still reads every translated line aloud.", 4700),
        ("To keep subtitles readable in a single line, drop filler words while preserving every number, name, and core takeaway.", 4500),
    ]
    for txt, dur in spoken_extra:
        out.append(
            make_item(
                f"ux09-{idx:02d}",
                "ux09_subtitle",
                "en",
                "zh-CN",
                txt,
                meta={"durationMs": dur, "bucket": "spoken-concise-stress"},
            )
        )
        idx += 1
    assert len(out) == 30, f"Expected 30 ux09 items, got {len(out)}"
    return out


def build_slice4_tech_code_entity() -> list[dict]:
    m2 = json.loads((ROOT / "eval" / "bench" / "datasets" / "model-mt-public-v1.json").read_text(encoding="utf-8"))
    by_id = {it["id"]: it for it in m2["items"]}
    # 10 frozen M2 P_PAGE anchors (6 en->zh-CN + 4 zh-CN->en including page-zh-06 William I trap)
    m2_ids = [
        "page-en-02", "page-en-04", "page-en-06", "page-en-07", "page-en-08", "page-en-09",
        "page-zh-01", "page-zh-03", "page-zh-05", "page-zh-06",
    ]
    out: list[dict] = []
    for mid in m2_ids:
        it = by_id[mid]
        meta = {"bucket": it.get("bucket", "m2-anchor"), "requiredSpans": []}
        if mid == "page-zh-06":
            meta["williamITrap"] = True
        out.append(
            make_item(
                f"tech-{mid}",
                "tech_code_entity",
                it["sourceLang"],
                it["targetLang"],
                it["authoritativeSource"],
                license_name=it["provenance"]["license"],
                provenance={"dataset": "model-mt-public-v1.json", "sourceId": mid, "license": it["provenance"]["license"]},
                meta=meta,
            )
        )

    # 14 en->zh-CN technical/code/CLI/URL/LaTeX/JSON preservation items
    en_tech = [
        (
            "tech-en-11",
            "Run `node build.js --flavor china --verify` before archiving so `dist-china/` fails immediately on forbidden vendor strings.",
            ["node build.js --flavor china --verify", "dist-china/"],
        ),
        (
            "tech-en-12",
            "When `parseSegReply(raw, { buffer, last })` detects `ratio < 0.55 || ratio > 1.8`, it returns `{ ok: false, reason: 'drift' }`.",
            ["parseSegReply(raw, { buffer, last })", "ratio < 0.55 || ratio > 1.8", "{ ok: false, reason: 'drift' }"],
        ),
        (
            "tech-en-13",
            "Set `MAX_OUT_TRANSLATION = 2000` and `budget: 1536` to avoid `finish_reason: \"length\"` truncation on reasoning models.",
            ["MAX_OUT_TRANSLATION = 2000", "budget: 1536"],
        ),
        (
            "tech-en-14",
            "Fetch manifests from https://api.example.org/v2/models?flavor=global&sha256=1f2c5874 without sending browser cookies (`credentials: 'omit'`).",
            ["https://api.example.org/v2/models?flavor=global&sha256=1f2c5874", "credentials: 'omit'"],
        ),
        (
            "tech-en-15",
            "The time complexity drops from $O(n^2)$ to $O(n \\log n)$ once we sort token intervals by `t0` and sweep linearly.",
            ["$O(n^2)$", "$O(n \\log n)$", "t0"],
        ),
        (
            "tech-en-16",
            "Thermal noise density stays below 10⁻¹² W/Hz across the 16 kHz band when the bandpass filter cuts frequencies under 80 Hz.",
            ["16 kHz", "80 Hz"],
        ),
        (
            "tech-en-17",
            "Configure `curl --noproxy '*' -sS http://192.168.1.42:8787/healthz` so local VM probes bypass corporate HTTP proxies.",
            ["curl --noproxy '*' -sS http://192.168.1.42:8787/healthz"],
        ),
        (
            "tech-en-18",
            "The release tag `v1.24.0-rc.2` requires Node.js >= 22.0.0 for layout gates while `npm test` remains compatible with Node.js >= 20.",
            ["v1.24.0-rc.2", "npm test"],
        ),
        (
            "tech-en-19",
            "Never call `innerHTML` or `insertAdjacentHTML` on YouTube pages; Trusted Types enforces `document.createElement` and `textContent`.",
            ["innerHTML", "insertAdjacentHTML", "document.createElement", "textContent"],
        ),
        (
            "tech-en-20",
            "Keep the JSON keys `{\"words\":[{\"w\":\"...\",\"g\":\"...\"}],\"phrases\":[],\"grammar\":\"...\"}` unchanged and write only values in Chinese.",
            ["\"words\"", "\"phrases\"", "\"grammar\""],
        ),
        (
            "tech-en-21",
            "Export CoreML weights with fixed input shapes `[1, 51, 60]`, `[1, 101, 60]`, and `[1, 201, 60]` to prevent 40–70 ms ANE replanning spikes.",
            ["[1, 51, 60]", "[1, 101, 60]", "[1, 201, 60]"],
        ),
        (
            "tech-en-22",
            "In `supabase/schema.sql`, the `bt_chunks` trigger raises SQLSTATE `P0001` once `SUM(octet_length(payload))` exceeds `52428800` bytes.",
            ["supabase/schema.sql", "bt_chunks", "P0001", "52428800"],
        ),
        (
            "tech-en-23",
            "Quantizing `MatMul` and `Gather` ops to `QUInt8` shrank `small-decoder.int8.onnx` from 294 MiB to 174 MiB with `avgRTF = 0.1829`.",
            ["MatMul", "Gather", "QUInt8", "small-decoder.int8.onnx"],
        ),
        (
            "tech-en-24",
            "Apply `chmod 600 ~/.config/colab-cli/token.json` and pass `colab --auth=adc stop -s bel416-pseg` immediately after downloading artifacts.",
            ["chmod 600 ~/.config/colab-cli/token.json", "colab --auth=adc stop -s bel416-pseg"],
        ),
    ]
    for iid, text, spans in en_tech:
        out.append(make_item(iid, "tech_code_entity", "en", "zh-CN", text, meta={"bucket": "code-cli-math", "requiredSpans": spans}))

    # 6 zh-CN->en technical/code/entity items
    zh_tech = [
        (
            "tech-zh-25",
            "执行 `python3 eval/colab/check_license.py eval/colab/manifests/bel416.json` 时，若检测到 `CC-BY-NC-4.0` 或 `gemini_api_output` 必须返回非零退出码。",
            ["python3 eval/colab/check_license.py eval/colab/manifests/bel416.json", "CC-BY-NC-4.0", "gemini_api_output"],
        ),
        (
            "tech-zh-26",
            "当窗口宽度满足 `@media (min-width: 720px)` 时界面切换为宽屏布局，但所有可点击按钮的命中区仍须不小于 44×44 pt。",
            ["@media (min-width: 720px)"],
        ),
        (
            "tech-zh-27",
            "实测表明该传感器的暗电流约为 3.2 × 10⁻¹² A，在 -20 °C 下连续运行 72 小时的零点漂移不超过 0.05%。",
            ["3.2", "72", "0.05%"],
        ),
        (
            "tech-zh-28",
            "请把配置文件里的 `enable_thinking` 设为 `false`，并保持 `temperature = 0.3`，否则推理 token 会吃光 512 字节输出配额。",
            ["enable_thinking", "false", "temperature = 0.3"],
        ),
        (
            "tech-zh-29",
            "访问 https://docs.example.com/api/v3/webhooks#retry-policy 查看指数退避策略，单次请求超时上限固定为 12,000 ms。",
            ["https://docs.example.com/api/v3/webhooks#retry-policy"],
        ),
        (
            "tech-zh-30",
            "根据 2026 年 12 月的测试台账，`smart-turn-v3.2-bm12.int8.onnx` 体积为 9.80 MB，在 250 ms 静音处完成一次前向推理仅需 41.7 ms。",
            ["smart-turn-v3.2-bm12.int8.onnx", "9.80 MB", "250 ms", "41.7 ms"],
        ),
    ]
    for iid, text, spans in zh_tech:
        out.append(make_item(iid, "tech_code_entity", "zh-CN", "en", text, meta={"bucket": "code-cli-math", "requiredSpans": spans}))

    assert len(out) == 30, f"Expected 30 tech items, got {len(out)}"
    return out


def main() -> None:
    items = (
        build_slice1_zh_th()
        + build_slice2_en_zhtw()
        + build_slice3_ux09_subtitle()
        + build_slice4_tech_code_entity()
    )
    assert len(items) == 120, f"Expected 120 items, got {len(items)}"
    ids = [x["id"] for x in items]
    assert len(ids) == len(set(ids)), "Duplicate item IDs!"

    payload = {
        "schema": "belliedmonkey.bm-bench-dataset.v1",
        "id": "bel417-4slice-v1",
        "version": "1.0.0",
        "frozenOn": "2026-12-19",
        "linear": "BEL-417",
        "track": "Track-P",
        "status": "frozen-research-eval",
        "license": "CC0-1.0 (slices 1-3 & new tech items) + CC-BY-SA-4.0 (10 M2 Wikipedia anchors)",
        "itemCount": len(items),
        "sliceCounts": {
            "zh_th": 30,
            "en_zhtw": 30,
            "ux09_subtitle": 30,
            "tech_code_entity": 30,
        },
        "itemsSha256": sha256_str(json.dumps(items, ensure_ascii=False)),
        "items": items,
    }
    OUT_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {OUT_PATH} ({len(items)} items, itemsSha256={payload['itemsSha256'][:16]}...)")


if __name__ == "__main__":
    main()
