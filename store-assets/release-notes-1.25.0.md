# 1.25.0 发布说明（国际版 17 语种 + 中国版 zh-Hans）

> 来源：`BEL-448` / `BEL-450` / `BEL-451` / `BEL-452` / `BEL-453` / `BEL-454` / `BEL-455` + `BEL-467` + `BEL-468` + `BEL-469` + `BEL-470` + `BEL-471 v2` + `BEL-472` + `BEL-473` + `BEL-474` + `BEL-475` + `BEL-477~481` + `BEL-482` + `BEL-485` + `BEL-457` + `BEL-458`。
> 遵守 `docs/release-checklist.md` §3 与 Guideline 2.3.7：零「免费额度 / free credit」价格引用、零禁用品牌词、国际版与中国版口径分明、不宣称听译已完全完成。

---

## 中国版 · zh-Hans

```
· 自托管端侧语音栈全面换代：彻底移除系统语音识别 5 语名额限制，全面切换为按硬件分档的自托管离线语音识别（覆盖 12 门主流语言，兼容 iOS 16.4 / macOS 13.3 及以上），新增端侧双分支降噪、12 语智能断句标点恢复，以及可选的端侧「过滤自声」声纹分离（声纹仅存于本机、不上传）；听译仍在持续打磨。
· 离线朗读分层升级：默认启用苹果系统原生音色并提供一键音质升级引导卡，同步推出轻量化中英离线神经朗读、德/法/西/意/葡/俄 6 门欧语离线语音包，以及 Apple 芯片 Mac（16 GB 内存、macOS 14+）可选旗舰离线神经语音插件。
· 端侧文档版面识别与语块学习：新增本地版面分析引擎，更好保留双栏、表格与页眉页脚排版；学习模块新增语块复习双视图、0.8 倍慢速跟读、单句循环、播客语料与本地微输出练习。
· 稳定性与引导修复：优化 Safari 扩展权限双路径引导与人机验证稳定性，新增老版本升级自带密钥自动自愈与前置诊断提示，修复首页内联回执遮挡与遥测并发去重。中国版仍仅内置境内合规引擎。
```

---

## 国际版 · zh-Hans

```
· 自托管端侧语音栈全面换代：移除 Apple SpeechAnalyzer 与 5 语名额限制，全面切换为按硬件分档的自托管离线识别（SenseVoice v5.1、Whisper-small 12 语 v3.1 及高内存旗舰档，支持 iOS 16.4 / macOS 13.3 及以上），新增端侧 GTCRN 降噪、12+1 语智能标点恢复，以及可选的端侧「过滤自声」说话人分离（声纹纯本地存放、不上传）；听译仍在持续打磨。
· 离线朗读分层升级：默认使用苹果系统原生音色并提供一键音质升级卡片，推出低内存 Kokoro K4b 中英离线神经语音、德/法/西/意/葡/俄 6 门欧语离线 Piper 语音包，以及 Apple 芯片 Mac（16 GB 内存、macOS 14+）可选隔离式 Qwen3-TTS 0.6B 旗舰插件。
· 端侧文档版面分析与 M-01 语块学习：上线端侧版面引擎，改善多栏 PDF、表格与页眉页脚的原文译文对齐；复习页新增语块双视图、0.8 倍慢速跟读、单句循环、播客来源及纯本地微输出练习。
· 引导与可靠性修复：重构 Safari 扩展双路径权限卡片并加固验证流程，补齐旧版升级自带密钥漂移自愈与前置诊断，改为非阻塞首页内联提示，并加固遥测队列串行去重。
```

---

## 国际版 · zh-Hant

```
· 自託管端側語音棧全面換代：移除 Apple SpeechAnalyzer 與 5 語名額限制，改用按硬體分檔的自託管離線辨識（SenseVoice v5.1、Whisper-small 12 語 v3.1 與高記憶體旗艦檔，支援 iOS 16.4 / macOS 13.3 以上），新增端側 GTCRN 降噪、12+1 語智慧標點恢復與可選的端側「過濾自聲」說話人分離（聲紋僅存本機不上傳）；聽譯仍在持續打磨。
· 離線朗讀分層升級：預設使用蘋果系統原生音色並提供一鍵音質升級卡，新增輕量 Kokoro K4b 中英離線神經語音、德／法／西／義／葡／俄 6 門歐語 Piper 語音包，以及 Apple 晶片 Mac（16 GB 記憶體、macOS 14+）可選隔離式 Qwen3-TTS 0.6B 旗艦外掛。
· 端側文件版面分析與語塊學習：新增本機版面分析引擎，改善多欄 PDF、表格與頁首頁尾排版；複習模組新增語塊雙視圖、0.8 倍慢速跟讀、單句循環、Podcast 語料與純本機微輸出練習。
· 引導與穩定性修正：重構 Safari 擴充功能雙路徑權限引導並強化驗證，補齊舊版升級自帶金鑰自動修復與前置診斷，並改為非阻塞內嵌提示與佇列鎖去重。
```

---

## 国际版 · en-US

```
· Pure self-hosted on-device speech stack: removed Apple SpeechAnalyzer and the 5-language cap, switching to hardware-tiered offline ASR (SenseVoice v5.1, 12-language Whisper-small v3.1, and high-RAM tiers down to iOS 16.4 / macOS 13.3), plus on-device GTCRN noise suppression, 12+1-language punctuation restoration, and opt-in local self-voice suppression (voiceprint stays strictly on device). Live interpretation continues to be refined.
· Layered offline voices: uses Apple native voices by default with a one-tap voice quality upgrade card; adds lightweight Kokoro K4b (ZH/EN), 6 European offline Piper voice packs (DE/FR/ES/IT/PT/RU), and an optional isolated Qwen3-TTS 0.6B flagship plugin for Apple Silicon Macs (16 GB+ RAM, macOS 14+).
· On-device document layout & Chunk learning: added local layout analysis for multi-column PDFs, tables, and headers/footers; introduced Chunk-based review with dual subviews, 0.8x slow shadowing, loop repeat, podcast sources, and local-first micro-output practice.
· Onboarding & reliability fixes: streamlined 2-path Safari permission setup and verification hardening, automatic BYOK self-heal and preflight diagnostics for upgrades, non-blocking inline status cards, and queue-locked telemetry deduplication.
```

---

## 国际版 · es-MX

```
· Pila de voz local 100 % autohospedada: eliminamos Apple SpeechAnalyzer y el límite de 5 idiomas, pasando a reconocimiento offline escalonado por hardware (SenseVoice v5.1, Whisper-small en 12 idiomas v3.1 y modelos para equipos con más RAM desde iOS 16.4 / macOS 13.3), con reducción de ruido GTCRN local, puntuación inteligente en 12+1 idiomas y filtrado opcional de voz propia en el dispositivo (la huella vocal nunca sale del equipo). La interpretación en vivo sigue perfeccionándose.
· Voces offline por niveles: usa voces nativas de Apple de forma predeterminada con tarjeta de mejora en un toque; añade Kokoro K4b ligero (ZH/EN), 6 paquetes europeos Piper offline (DE/FR/ES/IT/PT/RU) y el complemento aislado opcional Qwen3-TTS 0.6B para Mac con Apple Silicon (16 GB+ RAM, macOS 14+).
· Diseño de documentos local y aprendizaje por bloques: nuevo análisis de maquetación en el dispositivo para PDF multicolumna y tablas; repaso por bloques con doble vista, shadowing a 0.8x, repetición en bucle, podcasts y microprácticas locales.
· Mejoras de configuración y estabilidad: nueva guía de permisos de Safari en dos rutas, verificación reforzada, autorreparación de claves propias al actualizar, tarjetas en línea no bloqueantes y deduplicación segura de eventos.
```

---

## 国际版 · th

```
· ยกเครื่องระบบเสียงบนเครื่องแบบโฮสต์เองทั้งหมด: ปลดข้อจำกัด 5 ภาษาของ Apple SpeechAnalyzer เปลี่ยนเป็นระบบรู้จำเสียงออฟไลน์แบบปรับตามสเปกเครื่อง (SenseVoice v5.1, Whisper-small 12 ภาษา v3.1 และรุ่นแรมสูง รองรับตั้งแต่ iOS 16.4 / macOS 13.3) พร้อมลดเสียงรบกวน GTCRN ใส่เครื่องหมายวรรคตอนอัตโนมัติ 12+1 ภาษา และโหมดกรองเสียงตัวเองบนอุปกรณ์ (ลายเสียงเก็บในเครื่องเท่านั้น ไม่ส่งออก) ล่ามสดยังคงพัฒนาอย่างต่อเนื่อง
· อัปเกรดเสียงอ่านออฟไลน์หลายระดับ: ใช้เสียงระบบของ Apple เป็นค่าเริ่มต้นพร้อมการ์ดอัปเกรดคุณภาพในแตะเดียว เพิ่ม Kokoro K4b (จีน/อังกฤษ) แพ็กเสียงยุโรป Piper ออฟไลน์ 6 ภาษา (DE/FR/ES/IT/PT/RU) และปลั๊กอินเสริม Qwen3-TTS 0.6B สำหรับ Mac ชิป Apple Silicon (แรม 16 GB ขึ้นไป, macOS 14+)
· วิเคราะห์โครงสร้างเอกสารในเครื่องและการเรียนรู้แบบ Chunk: แปล PDF หลายคอลัมน์และตารางได้เป็นระเบียบขึ้น พร้อมหน้าทบทวนแบบ Chunk มุมมองคู่ ฝึกพูดตามความเร็ว 0.8x วนซ้ำประโยค แหล่งพอดแคสต์ และแบบฝึกหัดสร้างประโยคในเครื่อง
· ปรับปรุงการตั้งค่าและความเสถียร: หน้าขอสิทธิ์ส่วนขยาย Safari 2 เส้นทางที่ชัดเจนขึ้น ระบบซ่อมแซมการตั้งค่าคีย์อัตโนมัติเมื่ออัปเดต การ์ดแจ้งเตือนแบบไม่บังหน้าจอ และการป้องกันส่งข้อมูลซ้ำ
```

---

## 国际版 · ja

```
· 完全セルフホストのオンデバイス音声スタックへ刷新：Apple SpeechAnalyzer と 5 言語上限を撤廃し、端末スペックに応じたオフライン認識（SenseVoice v5.1、12 言語 Whisper-small v3.1、大容量 RAM 向けモデル、iOS 16.4 / macOS 13.3 以降対応）へ移行。端末内 GTCRN ノイズ抑制、12+1 言語の自動句読点復元、オプトインの自声フィルタ（声紋は端末内のみ保存・送信なし）を追加しました（同時通訳は継続改善中です）。
· オフライン読み上げの階層アップグレード：Apple 標準音声を既定にしつつワンタップ音質アップグレードカードを用意。軽量 Kokoro K4b（中英）、欧州 6 言語のオフライン Piper パック（独/仏/西/伊/葡/露）、Apple Silicon Mac（16 GB RAM・macOS 14+）向け隔離型 Qwen3-TTS 0.6B プラグインを追加しました。
· 端末内ドキュメントレイアウト解析＆チャンク学習：複数段組み PDF・表・ヘッダー／フッターの翻訳整列を改善。チャンク復習の二画面ビュー、0.8 倍速シャドーイング、ループ再生、ポッドキャスト教材、ローカル中心のミニ出力練習を実装しました。
· 導入ガイドと信頼性の改善：Safari 拡張権限の 2 経路ガイドと検証強化、アップデート時の自前キー設定自動修復と事前診断、非ブロッキング通知カード、キュー排他による重複送信防止を実装しました。
```

---

## 国际版 · ko

```
· 완전 자체 호스팅 온디바이스 음성 스택 전환: Apple SpeechAnalyzer와 5개 언어 제한을 제거하고 하드웨어 등급별 오프라인 음성 인식(SenseVoice v5.1, 12개 언어 Whisper-small v3.1 및 고용량 RAM 모델, iOS 16.4 / macOS 13.3 이상 지원)으로 전면 전환했습니다. 온디바이스 GTCRN 잡음 제거, 12+1개 언어 문장부호 복원, 선택형 기기 내 자기 음성 필터(성문은 기기 내만 저장)를 추가했습니다(실시간 통역은 계속 개선 중입니다).
· 오프라인 음성 계층형 업그레이드: Apple 기본 음성을 기본값으로 두고 원탭 음질 업그레이드 카드를 제공하며, 경량 Kokoro K4b(중/영), 유럽 6개 언어 오프라인 Piper 음성 팩(DE/FR/ES/IT/PT/RU), Apple Silicon Mac(16 GB+ RAM, macOS 14+)용 격리형 Qwen3-TTS 0.6B 플러그인을 추가했습니다.
· 온디바이스 문서 레이아웃 분석 및 청크(Chunk) 학습: 다단 PDF·표·머리글/바닥글 번역을 개선하고, 이중 보기 청크 복습, 0.8배속 섀도잉, 구간 반복, 팟캐스트 소스, 로컬 우선 짧은 출력 연습을 도입했습니다.
· 온보딩 및 안정성 개선: Safari 확장 권한 2경로 안내와 검증 강화, 구버전 업그레이드 시 개인 키 자동 복구 및 사전 진단, 비차단 인라인 카드, 텔레메트리 큐 중복 방지를 적용했습니다.
```

---

## 国际版 · fr-FR

```
· Pile vocale 100 % locale et auto-hébergée : suppression d’Apple SpeechAnalyzer et de la limite de 5 langues au profit d’une reconnaissance hors ligne adaptée au matériel (SenseVoice v5.1, Whisper-small 12 langues v3.1 et paliers haute mémoire dès iOS 16.4 / macOS 13.3), avec débruitage local GTCRN, ponctuation intelligente 12+1 langues et filtrage optionnel de votre propre voix sur l’appareil (empreinte vocale jamais envoyée). L’interprétation en direct continue d’évoluer.
· Voix hors ligne par paliers : voix natives Apple par défaut avec carte d’amélioration en un geste, ajout de Kokoro K4b léger (ZH/EN), de 6 packs européens Piper hors ligne (DE/FR/ES/IT/PT/RU) et du module isolé optionnel Qwen3-TTS 0.6B pour Mac Apple Silicon (16 Go+ RAM, macOS 14+).
· Mise en page locale de documents et apprentissage par blocs : analyse locale des PDF multicolonnes, tableaux et en-têtes ; révision par blocs à double vue, shadowing 0,8x, répétition en boucle, podcasts et micro-exercices locaux.
· Prise en main et fiabilité : guide d’autorisation Safari à deux voies, vérification renforcée, réparation automatique des clés personnelles lors des mises à jour, cartes intégrées non bloquantes et déduplication sécurisée des événements.
```

---

## 国际版 · de-DE

```
· Vollständig selbst gehosteter On-Device-Sprachstack: Apple SpeechAnalyzer und das 5-Sprachen-Limit wurden entfernt. Stattdessen laufen hardwaregestufte Offline-ASR-Modelle (SenseVoice v5.1, 12-Sprachen-Whisper-small v3.1 sowie High-RAM-Stufen ab iOS 16.4 / macOS 13.3) samt lokaler GTCRN-Rauschunterdrückung, 12+1-Sprachen-Zeichensetzung und optionaler lokaler Eigenstimm-Filterung (Stimmprofil bleibt ausschließlich auf dem Gerät). Die Live-Übersetzung wird weiter verfeinert.
· Gestufte Offline-Stimmen: Apple-Systemstimmen als Standard mit Ein-Tipp-Upgrade-Karte; neu sind schlankes Kokoro K4b (ZH/EN), 6 europäische Piper-Offline-Stimmen (DE/FR/ES/IT/PT/RU) sowie das optionale isolierte Qwen3-TTS-0.6B-Plugin für Apple-Silicon-Macs (16 GB+ RAM, macOS 14+).
· Lokale Dokument-Layoutanalyse & Chunk-Lernen: Bessere Ausrichtung bei mehrspaltigen PDFs, Tabellen und Kopf-/Fußzeilen; neue Chunk-Wiederholung mit Doppelansicht, 0,8x-Shadowing, Schleifenwiedergabe, Podcast-Quellen und lokalen Kurzübungen.
· Einrichtung & Zuverlässigkeit: Klarere 2-Wege-Safari-Berechtigungskarte, gehärtete Prüfung, automatische BYOK-Selbstheilung bei Upgrades, nicht blockierende Inline-Hinweise und geschützte Telemetrie-Deduplizierung.
```

---

## 国际版 · es-ES

```
· Pila de voz local totalmente autohospedada: eliminamos Apple SpeechAnalyzer y el límite de 5 idiomas, pasando a reconocimiento offline escalonado por hardware (SenseVoice v5.1, Whisper-small en 12 idiomas v3.1 y niveles de alta memoria desde iOS 16.4 / macOS 13.3), junto con reducción de ruido local GTCRN, puntuación automática en 12+1 idiomas y supresión opcional de voz propia en el dispositivo (la huella vocal no sale del equipo). La interpretación en vivo sigue perfeccionándose.
· Voces offline por niveles: voces nativas de Apple por defecto con tarjeta de mejora en un toque; incorpora Kokoro K4b ligero (ZH/EN), 6 paquetes europeos Piper sin conexión (DE/FR/ES/IT/PT/RU) y el complemento aislado opcional Qwen3-TTS 0.6B para Mac con Apple Silicon (16 GB+ RAM, macOS 14+).
· Maquetación local de documentos y aprendizaje por bloques: análisis local para PDF multicolumna, tablas y encabezados; repaso por bloques con doble vista, shadowing a 0,8x, repetición en bucle, pódcasts y microprácticas locales.
· Mejoras de inicio y fiabilidad: guía de permisos de Safari en dos rutas, verificación reforzada, autorreparación de claves propias al actualizar, tarjetas integradas no bloqueantes y deduplicación segura de eventos.
```

---

## 国际版 · pt-BR

```
· Pilha de voz local 100% auto-hospedada: removemos o Apple SpeechAnalyzer e o limite de 5 idiomas, adotando reconhecimento offline escalonado por hardware (SenseVoice v5.1, Whisper-small de 12 idiomas v3.1 e opções para alta RAM a partir do iOS 16.4 / macOS 13.3), além de redução de ruído GTCRN no dispositivo, pontuação inteligente em 12+1 idiomas e filtragem opcional da própria voz localmente (impressão vocal nunca sai do aparelho). A interpretação ao vivo segue em aprimoramento.
· Vozes offline em camadas: vozes nativas da Apple por padrão com cartão de upgrade em um toque; traz Kokoro K4b leve (ZH/EN), 6 pacotes europeus Piper offline (DE/FR/ES/IT/PT/RU) e plugin isolado opcional Qwen3-TTS 0.6B para Macs Apple Silicon (16 GB+ RAM, macOS 14+).
· Layout local de documentos e aprendizado por blocos: análise local de PDFs em múltiplas colunas, tabelas e cabeçalhos; revisão por blocos com visão dupla, shadowing 0,8x, repetição em loop, podcasts e micropráticas locais.
· Onboarding e confiabilidade: guia de permissões do Safari em dois caminhos, verificação reforçada, autorreparo de chaves próprias em atualizações, avisos em linha não bloqueantes e deduplicação segura de eventos.
```

---

## 国际版 · it

```
· Stack vocale sul dispositivo interamente self-hosted: rimossi Apple SpeechAnalyzer e il limite di 5 lingue, passando al riconoscimento offline scalato sull’hardware (SenseVoice v5.1, Whisper-small a 12 lingue v3.1 e livelli ad alta RAM da iOS 16.4 / macOS 13.3), con riduzione rumore locale GTCRN, punteggiatura intelligente in 12+1 lingue e filtro opzionale della propria voce sul dispositivo (impronta vocale mai inviata). L’interpretazione dal vivo continua a migliorare.
· Voci offline a livelli: voci native Apple predefinite con scheda di aggiornamento in un tocco; aggiunti Kokoro K4b leggero (ZH/EN), 6 pacchetti europei Piper offline (DE/FR/ES/IT/PT/RU) e il plugin isolato opzionale Qwen3-TTS 0.6B per Mac Apple Silicon (16 GB+ RAM, macOS 14+).
· Layout documenti locale e studio a blocchi: analisi locale per PDF multicolonna, tabelle e intestazioni; ripasso a blocchi con doppia vista, shadowing 0,8x, ripetizione in loop, podcast e micro-esercizi locali.
· Configurazione e affidabilità: guida permessi Safari a due percorsi, verifica rafforzata, autoriparazione delle chiavi personali dopo l’aggiornamento, schede inline non bloccanti e deduplicazione sicura degli eventi.
```

---

## 国际版 · ru

```
· Полностью автономный голосовой стек на устройстве: убраны Apple SpeechAnalyzer и лимит в 5 языков — теперь работает офлайн-распознавание с подбором по железу (SenseVoice v5.1, 12-язычный Whisper-small v3.1 и модели для большого объёма ОЗУ начиная с iOS 16.4 / macOS 13.3), локальное шумоподавление GTCRN, пунктуация для 12+1 языков и опциональная фильтрация собственного голоса на устройстве (голосовой слепок не покидает устройство). Синхронный перевод продолжает совершенствоваться.
· Многоуровневая офлайн-озвучка: по умолчанию используются системные голоса Apple с карточкой улучшения в одно касание; добавлены лёгкий Kokoro K4b (ZH/EN), 6 европейских офлайн-пакетов Piper (DE/FR/ES/IT/PT/RU) и изолированный плагин Qwen3-TTS 0.6B для Mac на Apple Silicon (16 ГБ+ ОЗУ, macOS 14+).
· Локальный анализ макета документов и обучение по чанкам: улучшен перевод многоколоночных PDF, таблиц и колонтитулов; добавлены повторение по чанкам с двумя режимами, шэдоуинг 0,8x, повтор по кругу, подкасты и локальные мини-упражнения.
· Настройка и стабильность: обновлённая 2-шаговая настройка разрешений Safari, усиленная проверка, автовосстановление собственных ключей при обновлении, неблокирующие встроенные карточки и защита очереди телеметрии от дублей.
```

---

## 国际版 · ar-SA

```
· حزمة صوت محلية بالكامل ومستضافة ذاتياً: أزلنا Apple SpeechAnalyzer وحد اللغات الخمس لصالح تعرّف صوتي دون اتصال متدرج حسب العتاد (SenseVoice v5.1 وWhisper-small لـ 12 لغة v3.1 وخيارات الذاكرة العالية بدءاً من iOS 16.4 / macOS 13.3)، مع تقليل الضوضاء المحلي GTCRN وترقيم ذكي لـ 12+1 لغة وعزل اختياري لصوتك محلياً (تبقى البصمة الصوتية على جهازك فقط). ما زالت الترجمة الفورية قيد التطوير المستمر.
· ترقية متدرجة للقراءة دون اتصال: أصوات Apple الأصلية افتراضياً مع بطاقة ترقية جودة بنقرة واحدة، إضافة Kokoro K4b الخفيف (الصينية/الإنجليزية)، و6 حزم Piper أوروبية دون اتصال (DE/FR/ES/IT/PT/RU)، وإضافة Qwen3-TTS 0.6B المعزولة الاختيارية لأجهزة Mac بشرائح Apple Silicon (ذاكرة 16 GB فأكثر وmacOS 14+).
· تحليل تخطيط المستندات محلياً والتعلم بالمقاطع: دقة أعلى لملفات PDF متعددة الأعمدة والجداول، ومراجعة بالمقاطع بعرض مزدوج وتقليد بطيء 0.8x وتكرار حلقي ومصادر بودكاست وتمارين محلية.
· تحسينات الإعداد والموثوقية: إرشاد أذونات Safari بمسارين وتقوية التحقق، وإصلاح ذاتي تلقائي لمفاتيحك عند الترقية، وبطاقات مدمجة غير معيقة، ومنع تكرار الأحداث بأمان.
```

---

## 国际版 · pl

```
· W pełni lokalny stos mowy bez limitu 5 języków: usunięto Apple SpeechAnalyzer i limit 5 języków na rzecz dopasowanego do sprzętu rozpoznawania offline (SenseVoice v5.1, 12-językowy Whisper-small v3.1 oraz warianty dla większej pamięci RAM od iOS 16.4 / macOS 13.3), wraz z lokalnym odszumianiem GTCRN, inteligentną interpunkcją dla 12+1 języków i opcjonalnym filtrowaniem własnego głosu na urządzeniu (próbka głosu nie opuszcza urządzenia). Tłumaczenie na żywo jest stale ulepszane.
· Warstwowe głosy offline: domyślne głosy systemowe Apple z kartą ulepszenia jednym stuknięciem; dodano lekki Kokoro K4b (ZH/EN), 6 europejskich pakietów Piper offline (DE/FR/ES/IT/PT/RU) oraz opcjonalną izolowaną wtyczkę Qwen3-TTS 0.6B dla Maców z Apple Silicon (16 GB+ RAM, macOS 14+).
· Lokalna analiza układu dokumentów i nauka chunkami: lepsze dopasowanie wielokolumnowych PDF-ów, tabel i nagłówków; powtórki chunków z podwójnym widokiem, shadowing 0,8x, zapętlanie, podcasty i lokalne mikroćwiczenia.
· Konfiguracja i niezawodność: dwuścieżkowa karta uprawnień Safari, wzmocniona weryfikacja, autonaprawa własnych kluczy przy aktualizacji, nieblokujące komunikaty wbudowane i bezpieczna deduplikacja kolejki zdarzeń.
```

---

## 国际版 · tr

```
· Tamamen yerel, 5 dil sınırı olmayan konuşma yığını: Apple SpeechAnalyzer ve 5 dil sınırı kaldırılarak donanıma göre ölçeklenen çevrimdışı ASR’ye geçildi (iOS 16.4 / macOS 13.3 ve üzeri için SenseVoice v5.1, 12 dilli Whisper-small v3.1 ve yüksek RAM katmanları); cihaz içi GTCRN gürültü azaltma, 12+1 dil akıllı noktalama ve isteğe bağlı yerel kendi sesini filtreleme (ses izi cihazdan çıkmaz) eklendi. Canlı sözlü çeviri geliştirilmeye devam ediyor.
· Katmanlı çevrimdışı sesler: Varsayılan Apple yerel sesleri ve tek dokunuşla kalite yükseltme kartı; hafif Kokoro K4b (ZH/EN), 6 Avrupa dili çevrimdışı Piper paketi (DE/FR/ES/IT/PT/RU) ve Apple Silicon Mac’ler (16 GB+ RAM, macOS 14+) için isteğe bağlı yalıtılmış Qwen3-TTS 0.6B eklentisi eklendi.
· Cihaz içi belge düzeni analizi ve öbek öğrenimi: Çok sütunlu PDF ve tablolar için yerel düzen analizi; çift görünümlü öbek tekrarı, 0,8x yavaş gölgeleme, döngülü tekrar, podcast kaynakları ve yerel mikro alıştırmalar eklendi.
· Kurulum ve kararlılık iyileştirmeleri: İki yollu Safari izin kartı, güçlendirilmiş doğrulama, yükseltmelerde otomatik kendi anahtarı onarımı, engelleyici olmayan satır içi kartlar ve güvenli telemetri tekilleştirme eklendi.
```

---

## 国际版 · vi

```
· Ngăn xếp giọng nói cục bộ hoàn toàn tự lưu trữ: gỡ bỏ Apple SpeechAnalyzer và giới hạn 5 ngôn ngữ, chuyển sang nhận dạng ngoại tuyến phân tầng theo phần cứng (SenseVoice v5.1, Whisper-small 12 ngôn ngữ v3.1 và các gói RAM cao từ iOS 16.4 / macOS 13.3), bổ sung khử ồn GTCRN tại chỗ, phục hồi dấu câu 12+1 ngôn ngữ và lọc giọng bản thân tùy chọn trên thiết bị (dấu giọng chỉ lưu cục bộ, không tải lên). Phiên dịch trực tiếp vẫn đang được hoàn thiện.
· Giọng đọc ngoại tuyến nhiều tầng: dùng giọng gốc Apple làm mặc định kèm thẻ nâng cấp chất lượng một chạm; bổ sung Kokoro K4b gọn nhẹ (Trung/Anh), 6 gói giọng châu Âu Piper ngoại tuyến (DE/FR/ES/IT/PT/RU) và plugin tách biệt tùy chọn Qwen3-TTS 0.6B cho Mac Apple Silicon (RAM 16 GB+, macOS 14+).
· Phân tích bố cục tài liệu tại chỗ & học theo cụm (Chunk): cải thiện căn chỉnh PDF nhiều cột, bảng biểu và đầu/chân trang; ra mắt ôn tập theo cụm hai chế độ xem, luyện nói chậm 0,8x, lặp đoạn, nguồn podcast và bài tập ngắn cục bộ.
· Cải thiện hướng dẫn & độ ổn định: thẻ cấp quyền Safari 2 lộ trình, tăng cường xác minh, tự sửa cấu hình khóa riêng khi nâng cấp, thẻ trạng thái không chặn màn hình và chống trùng lặp hàng đợi đo lường.
```
