# 1.24.0 发布说明（国际版 15 语种 + 中国版 zh-Hans）

> 来源：`BEL-412` + `BEL-413` + `BEL-414` + `BEL-415` + `BEL-433` + `BEL-434` + `BEL-435` + `BEL-439` + `BEL-440` + `BEL-441` + `BEL-442` + `BEL-443` + `BEL-444` + `BEL-406` + `BEL-379` + `BEL-380`。
> 遵守 `docs/release-checklist.md` §3：凡提「对话 · 实时听译 / 实时字幕」紧跟「需要 iOS 26 / macOS 26」；国际版与中国版文案严格区分；零禁用品牌词；不宣称「听译已完全完成」。

---

## 中国版 · zh-Hans

```
· 端侧语音栈全面升级（对话 · 实时听译与实时字幕需要 iOS 26 / macOS 26）：上线新一代 12 语抗噪语种识别、低音量外放识别增强与 8 语端侧识别补齐、新一代抗噪语音检测（Silero VAD v5）及 12 语语义轮次检测（减少句中停顿被误切并加快定稿）；听译仍在持续打磨。
· 离线朗读升级：新增商用合规 24 kHz 离线泰语朗读包（7.5 MB），并升级中英离线朗读引擎直推路径，改善开头塌缩、中英混读停顿以及年份、百分比、货币、时刻与科学计数法读法。
· 文档阅读纯本地双语导出：支持直接将已译文档导出为 Word（.docx）与独立网页（.html），全程本机生成不上传文件；同步打磨窄屏导出抽屉排版、宽表与列表渲染。
· App 与 Safari 扩展共享引擎配置：在 App 内配好引擎与密钥后，Safari 扩展可一键读取，无需重复填写；离线语音包下载支持独立重试解封与更清晰的错误诊断；学习同步触及 50 MB 配额上限时仍继续同步复习进度。
· 修复首页冷启预渲染闪烁、iPhone 画中画语种切换时半句提交与排序、以及多处网页与文档排版问题。中国版仍只带境内引擎。
```

---

## 国际版 · zh-Hans

```
· 端侧离线语音栈全面升级（对话 · 实时听译与实时字幕需要 iOS 26 / macOS 26）：升级 12 语抗噪语种识别、低音量外放语音识别与 8 语端侧识别补齐、新一代抗噪语音检测（Silero VAD v5）与 12 语语义轮次检测（减少句中思考停顿被误切并加快收口）；听译仍在持续改进。
· 离线朗读升级：上线商用合规 24 kHz 离线泰语语音包（7.5 MB），升级中英离线朗读直推路径，修复开头塌缩、中英混读截断及年份、货币、百分比、时刻（含 a.m./p.m.）与科学计数法发音。
· 文档阅读纯本地双语导出：支持本机生成并导出双语对照或纯译文 Word（.docx）与独立网页（.html），文件不离开设备；并打磨文档排版与窄屏抽屉细节。
· App 与 Safari 扩展联动及国际版体验：支持 App 与 Safari 扩展一键同步引擎与密钥配置；国际版免费额度解锁确认后视觉识图/截图翻译（经中继转发、不保存内容）；修复非中文系统默认目标语与语言包选择、OpenRouter 推理开关在扩展/划词中的持久化、离线包下载中继分流与 24 小时重试解封，以及学习同步 50 MB 上限时保持复习进度同步。
```

---

## 国际版 · zh-Hant

```
· 端側離線語音棧全面升級（對話・即時聽譯與即時字幕需要 iOS 26 / macOS 26）：升級 12 語抗噪語種辨識、低音量外放語音辨識與 8 語端側辨識補齊、新一代抗噪語音偵測（Silero VAD v5）與 12 語語義輪次偵測（減少句中停頓誤切並加快定稿）；聽譯仍在持續改進。
· 離線朗讀升級：推出商用合規 24 kHz 離線泰語語音包（7.5 MB），升級中英離線朗讀直推路徑，修正開頭塌縮、中英混讀截斷以及年份、貨幣、百分比、時刻與科學記號發音。
· 文件閱讀純本機雙語匯出：支援本機產生並匯出雙語對照或譯文 Word（.docx）與獨立網頁（.html），檔案全程不離開裝置；並最佳化窄螢幕抽屜與排版細節。
· App 與 Safari 擴充功能聯動及國際版體驗：支援 App 與 Safari 擴充功能一鍵共享引擎與金鑰設定；國際版免費額度開放確認後視覺識圖／截圖翻譯（經中繼轉發、不儲存內容）；修正非中文系統預設目標語、OpenRouter 推理開關同步、離線包下載分流與 24 小時重試解封，以及學習同步達 50 MB 上限時維持複習進度同步。
```

---

## 国际版 · en-US

```
· Full on-device speech stack upgrade (Conversation and Live captions require iOS 26 / macOS 26): upgraded 12-language noise-robust language ID, low-volume speaker ASR plus 8-language on-device Whisper coverage, Silero VAD v5, and 12-language semantic end-of-turn detection to hold through mid-sentence pauses and finalize faster. Live interpretation continues to be refined.
· On-device neural TTS upgrade: added a 7.5 MB commercial-clean 24 kHz offline Thai voice (Paradee) and upgraded direct ONNX Kokoro Chinese/English synthesis for cleaner openings, smooth ZH/EN code-switching, and accurate numbers, currency, percentages, clock times, and scientific notation.
· Pure-local bilingual document export: export translated documents directly to Word (.docx) and standalone HTML (.html) entirely on device with zero file uploads, plus layout and narrow-screen drawer polish.
· App-to-Safari sharing & international polish: pull configured engines and keys from the App into Safari with one tap; enabled confirmed Vision/screenshot translation on international free credit (relayed without storing content); fixed international default target language, OpenRouter reasoning persistence across extensions, offline pack relay fallback & 24h retry unblock, and review-progress sync at the 50 MB quota cap.
```

---

## 国际版 · ja

```
· オンデバイス音声スタックを全面強化（同時通訳・ライブ字幕は iOS 26 / macOS 26 が必要）：12言語対応の耐雑音言語判定、低音量スピーカー音声認識と8言語オンデバイスWhisper補完、Silero VAD v5、12言語の意味的発話終了判定を搭載し、文中の間での誤分割を抑えつつ確定を高速化しました（同時通訳は継続改善中です）。
· オフライン音声読み上げを強化：商用利用可能な7.5 MB・24 kHzオフラインタイ語音声（Paradee）を追加し、中英Kokoro直推論パスを刷新して冒頭欠け・中英混在の途切れ・数値や時刻・指数表記の読みを改善しました。
· ローカル完結の二言語ドキュメント書き出し：翻訳済みドキュメントを端末内のみでWord（.docx）と単体HTML（.html）へ書き出し可能に（ファイル送信なし）。
· AppとSafari拡張の連携・国際版改善：Appのエンジン／キー設定をSafari拡張へワンタップ共有、国際版無料クレジットでの確認付き画像・スクショ翻訳対応（内容は非保存）、非中国語環境の既定翻訳先言語、OpenRouter推論設定の永続化、オフラインパック取得フォールバックと24時間リトライ解除、50 MB上限時の復習進捗同期を改善しました。
```

---

## 国际版 · ko

```
· 온디바이스 음성 스택 전면 업그레이드(실시간 통역 및 실시간 자막은 iOS 26 / macOS 26 필요): 12개 언어 노이즈 강인 언어 감지, 저음량 스피커 음성 인식 및 8개 언어 온디바이스 Whisper 보강, Silero VAD v5, 12개 언어 의미 기반 발화 종료 감지를 적용해 문장 중간 멈춤 오분할을 줄이고 확정 속도를 높였습니다(실시간 통역은 계속 개선 중입니다).
· 오프라인 신경망 TTS 개선: 상업용 클린 7.5 MB 24 kHz 오프라인 태국어 음성(Paradee)을 추가하고, 중영 Kokoro 직접 ONNX 추론 경로로 첫 음절 뭉개짐·한영/중영 혼용 끊김·숫자/통화/시각/과학 표기 발음을 개선했습니다.
· 완전 로컬 이중언어 문서 내보내기: 번역한 문서를 서버 업로드 없이 기기 내에서 바로 Word(.docx)와 독립 HTML(.html)로 내보낼 수 있습니다.
· 앱-Safari 설정 공유 및 글로벌 개선: 앱에서 설정한 엔진/키를 Safari 확장으로 원탭 공유, 글로벌 무료 크레딧의 확인 후 이미지/스크린샷 번역 지원(내용 미저장), 비중국어 환경 기본 대상 언어·OpenRouter 추론 설정 유지·오프라인 팩 다운로드 우회 및 24시간 재시도 해제·50 MB 한도 도달 시 복습 진행 동기화를 개선했습니다.
```

---

## 国际版 · fr-FR

```
· Mise à niveau complète de la pile vocale locale (Conversation et Sous-titres en direct nécessitent iOS 26 / macOS 26) : identification de langue robuste au bruit sur 12 langues, reconnaissance optimisée pour faible volume et 8 langues Whisper locales, Silero VAD v5 et détection sémantique de fin de tour sur 12 langues pour éviter les coupures en milieu de phrase. L’interprétation en direct continue d’évoluer.
· Synthèse vocale hors ligne améliorée : nouvelle voix thaïlandaise 24 kHz de 7,5 Mo (Paradee, licence commerciale propre) et synthèse ONNX directe Kokoro chinois/anglais plus fluide pour les mélanges de langues, nombres, devises, heures et notations scientifiques.
· Export bilingue 100 % local : exportez vos documents traduits en Word (.docx) et HTML autonome (.html) directement sur l’appareil sans envoi de fichier.
· Partage App-Safari et améliorations internationales : import en un clic des moteurs et clés depuis l’app vers Safari, traduction d’image/capture confirmée via le crédit gratuit international (relayée sans conservation), correction de la langue cible par défaut hors chinois, persistance du raisonnement OpenRouter, relais de téléchargement hors ligne avec déblocage 24 h et maintien de la synchronisation des révisions à la limite de 50 Mo.
```

---

## 国际版 · de-DE

```
· Umfassendes Upgrade des On-Device-Sprachstacks (Konversation & Live-Untertitel erfordern iOS 26 / macOS 26): rauschrobuste 12-Sprachen-Erkennung, verbesserte Erkennung bei leiser Lautsprecherwiedergabe plus 8-Sprachen-Whisper lokal, Silero VAD v5 und semantische Sprechpausen-Erkennung für 12 Sprachen gegen vorzeitige Satzabbrüche. Die Live-Übersetzung wird weiter verfeinert.
· Offline-TTS-Upgrade: Neue kommerziell saubere 7,5 MB 24-kHz-Thai-Stimme (Paradee) sowie direkter ONNX-Kokoro-Pfad für Chinesisch/Englisch mit sauberem Sprachwechsel und präziser Aussprache von Zahlen, Währungen, Uhrzeiten und Zehnerpotenzen.
· Rein lokaler zweisprachiger Dokumentexport: Übersetzte Dokumente direkt auf dem Gerät als Word (.docx) oder eigenständiges HTML (.html) exportieren — ganz ohne Datei-Upload.
· App-Safari-Kopplung & Verbesserungen: Engine- und Schlüsselkonfiguration mit einem Tipp aus der App in Safari übernehmen, bestätigte Bild-/Screenshot-Übersetzung im internationalen Gratisguthaben (ohne Speicherung), korrigierte Standard-Zielsprache außerhalb Chinas, OpenRouter-Reasoning-Persistenz, Offline-Paket-Fallback mit 24-Stunden-Entsperrung sowie Fortschrittssync beim 50-MB-Kontingent.
```

---

## 国际版 · es-ES

```
· Renovación completa de la pila de voz local (Conversación y Subtítulos en vivo requieren iOS 26 / macOS 26): detección de idioma resistente al ruido en 12 idiomas, reconocimiento mejorado a bajo volumen con cobertura Whisper local de 8 idiomas, Silero VAD v5 y detección semántica de fin de turno en 12 idiomas para no cortar pausas a mitad de frase. La interpretación en vivo sigue perfeccionándose.
· Mejora de voz sin conexión: nueva voz tailandesa offline de 7,5 MB a 24 kHz (Paradee, licencia comercial limpia) y síntesis Kokoro ONNX directa para chino/inglés con mejor cambio de idioma y lectura precisa de cifras, divisas, horas y notación científica.
· Exportación bilingüe 100 % local: exporta documentos traducidos a Word (.docx) y HTML independiente (.html) directamente en tu dispositivo sin subir archivos.
· Conexión App-Safari y mejoras globales: comparte motores y claves de la app a Safari con un toque, traducción de imágenes/capturas confirmada con el crédito gratuito internacional (sin almacenar contenido), idioma destino predeterminado corregido fuera de chino, persistencia del razonamiento de OpenRouter, descarga de paquetes con desbloqueo de 24 h y sincronización de progreso al alcanzar el límite de 50 MB.
```

---

## 国际版 · pt-BR

```
· Atualização completa da pilha de voz local (Conversa e Legendas ao vivo exigem iOS 26 / macOS 26): detecção de idioma resistente a ruído em 12 idiomas, reconhecimento aprimorado em volume baixo com Whisper local em 8 idiomas, Silero VAD v5 e detecção semântica de fim de fala em 12 idiomas para evitar cortes em pausas no meio da frase. A interpretação ao vivo segue em aprimoramento.
· TTS offline aprimorado: nova voz tailandesa offline de 7,5 MB a 24 kHz (Paradee, licença comercial limpa) e síntese ONNX direta Kokoro chinês/inglês com alternância suave entre idiomas e leitura precisa de números, moedas, horários e notação científica.
· Exportação bilíngue 100% local: exporte documentos traduzidos para Word (.docx) e HTML independente (.html) direto no dispositivo, sem envio de arquivos.
· Integração App-Safari e ajustes internacionais: importe motores e chaves do App para o Safari com um toque, tradução de imagens/capturas confirmada no crédito gratuito internacional (sem armazenar conteúdo), idioma de destino padrão corrigido fora do chinês, persistência do raciocínio OpenRouter, fallback de pacotes offline com desbloqueio de 24 h e sincronização de revisões no limite de 50 MB.
```

---

## 国际版 · it

```
· Aggiornamento completo dello stack vocale sul dispositivo (Conversazione e Sottotitoli in diretta richiedono iOS 26 / macOS 26): riconoscimento lingua resistente al rumore in 12 lingue, trascrizione migliorata a basso volume con Whisper locale a 8 lingue, Silero VAD v5 e rilevamento semantico di fine turno in 12 lingue per non spezzare le pause a metà frase. L’interpretazione dal vivo continua a migliorare.
· Sintesi vocale offline aggiornata: aggiunta una voce thailandese offline da 7,5 MB a 24 kHz (Paradee, licenza commerciale pulita) e sintesi ONNX diretta Kokoro cinese/inglese con cambi lingua fluidi e lettura accurata di numeri, valute, orari e notazione scientifica.
· Esportazione bilingue interamente locale: esporta i documenti tradotti in Word (.docx) e HTML autonomo (.html) direttamente sul dispositivo senza caricare file.
· Condivisione App-Safari e miglioramenti globali: importa motori e chiavi dall’app a Safari con un tocco, traduzione di immagini/screenshot confermata con il credito gratuito internazionale (senza salvare contenuti), lingua di destinazione predefinita corretta, persistenza del ragionamento OpenRouter, fallback pacchetti offline con sblocco 24 ore e sincronizzazione dei progressi di ripasso al limite di 50 MB.
```

---

## 国际版 · ru

```
· Полное обновление локального голосового стека (Диалог и Живые субтитры требуют iOS 26 / macOS 26): шумоустойчивое определение 12 языков, улучшенное распознавание тихой речи с локальным Whisper для 8 языков, Silero VAD v5 и семантическое определение конца фразы для 12 языков без обрыва пауз в середине предложения. Синхронный перевод продолжает совершенствоваться.
· Улучшение офлайн-озвучки: добавлен коммерчески чистый офлайн-голос тайского языка 24 кГц (Paradee, 7,5 МБ) и прямой ONNX-путь Kokoro для китайского/английского с плавным переключением языков и точным чтением чисел, валют, времени и степеней.
· Полностью локальный двуязычный экспорт документов: сохраняйте переведённые документы в Word (.docx) и автономный HTML (.html) прямо на устройстве без отправки файлов.
· Связка App и Safari и исправления: перенос движков и ключей из приложения в Safari в одно касание, перевод изображений/скриншотов с подтверждением по международному бесплатному кредиту (без хранения контента), исправлен язык перевода по умолчанию, сохранение режима рассуждений OpenRouter, резерв загрузки пакетов с разблокировкой 24 ч и синхронизация прогресса повторений при лимите 50 МБ.
```

---

## 国际版 · ar-SA

```
· ترقية شاملة لحزمة الصوت المحلية (تتطلب المحادثة والترجمة الفورية iOS 26 / macOS 26): تعرّف لغة مقاوم للضوضاء لـ 12 لغة، وتحسين التعرّف على الصوت المنخفض مع تغطية Whisper محلية لـ 8 لغات، وSilero VAD v5، واكتشاف دلالي لنهاية الجملة لـ 12 لغة لتفادي القطع أثناء التوقف المؤقت. ما زالت الترجمة الفورية قيد التطوير المستمر.
· ترقية القراءة الصوتية دون اتصال: إضافة صوت تايلاندي محلي بجودة 24 kHz وحجم 7.5 MB (Paradee بترخيص تجاري نظيف)، وتحسين مسار Kokoro المباشر للصينية والإنجليزية لقراءة أدق للأرقام والعملات والأوقات والتدوين العلمي.
· تصدير مستندات ثنائي اللغة محلياً بالكامل: صدّر المستندات المترجمة مباشرة إلى Word (.docx) وHTML مستقل (.html) على جهازك دون رفع أي ملفات.
· مشاركة الإعدادات مع Safari وتحسينات دولية: نقل المحركات والمفاتيح من التطبيق إلى إضافة Safari بنقرة واحدة، وتفعيل ترجمة الصور ولقطات الشاشة بعد التأكيد ضمن الرصيد المجاني الدولي (دون حفظ المحتوى)، وإصلاح اللغة الهدف الافتراضية، وحفظ خيار تفكير OpenRouter، وتحسين تنزيل الحزم وفك حظر إعادة المحاولة، ومواصلة مزامنة تقدم المراجعة عند حد 50 MB.
```

---

## 国际版 · pl

```
· Pełna modernizacja lokalnego stosu mowy (Rozmowa i Napisy na żywo wymagają iOS 26 / macOS 26): odporne na szum rozpoznawanie 12 języków, lepsza transkrypcja cichej mowy oraz lokalny Whisper dla 8 języków, Silero VAD v5 i semantyczne wykrywanie końca wypowiedzi w 12 językach bez przerywania pauz w środku zdania. Tłumaczenie na żywo jest stale ulepszane.
· Ulepszone czytanie offline: dodano komercyjnie czysty głos tajski offline 24 kHz (Paradee, 7,5 MB) oraz bezpośrednią ścieżkę ONNX Kokoro dla chińskiego i angielskiego z płynnym przełączaniem języków oraz dokładnym czytaniem liczb, walut, godzin i notacji naukowej.
· W pełni lokalny dwujęzyczny eksport dokumentów: eksportuj przetłumaczone dokumenty do Worda (.docx) i samodzielnego HTML (.html) bezpośrednio na urządzeniu bez wysyłania plików.
· Współdzielenie ustawień z Safari i poprawki: jedno kliknięcie pobiera silniki i klucze z aplikacji do Safari, potwierdzane tłumaczenie obrazów/zrzutów w międzynarodowym darmowym kredycie (bez przechowywania treści), poprawiony domyślny język docelowy, trwałość przełącznika rozumowania OpenRouter, zapasowy serwer pakietów offline z odblokowaniem 24 h oraz synchronizacja postępów powtórek przy limicie 50 MB.
```

---

## 国际版 · tr

```
· Cihaz içi konuşma yığını baştan sona yenilendi (Konuşma ve Canlı Altyazı için iOS 26 / macOS 26 gerekir): 12 dilde gürültüye dayanıklı dil tanıma, düşük ses seviyesi iyileştirmesi ve 8 dilli yerel Whisper desteği, Silero VAD v5 ile cümle içi duraklamaları bölmeden algılayan 12 dilli anlamsal söz sonu tespiti eklendi. Canlı sözlü çeviri geliştirilmeye devam ediyor.
· Çevrimdışı seslendirme yükseltmesi: Ticari kullanıma uygun 7,5 MB 24 kHz çevrimdışı Tayca ses (Paradee) eklendi; Çince/İngilizce doğrudan ONNX Kokoro yolu ile dil geçişleri, sayılar, para birimleri, saatler ve bilimsel gösterimler daha doğru okunur.
· Tamamen yerel çift dilli belge dışa aktarımı: Çevrilen belgeleri dosya yüklemeden doğrudan cihazda Word (.docx) ve tekil HTML (.html) olarak dışa aktarın.
· Uygulama-Safari paylaşımı ve iyileştirmeler: Uygulamadaki motor ve anahtar ayarlarını tek dokunuşla Safari’ye aktarın; uluslararası ücretsiz kredide onaylı görsel/ekran görüntüsü çevirisi (içerik saklanmaz); varsayılan hedef dil, OpenRouter akıl yürütme kalıcılığı, çevrimdışı paket yedekleme ile 24 saat engel kaldırma ve 50 MB kotasında tekrar ilerlemesi eşitlemesi iyileştirildi.
```

---

## 国际版 · vi

```
· Nâng cấp toàn diện ngăn xếp giọng nói trên thiết bị (Hội thoại & Phụ đề trực tiếp yêu cầu iOS 26 / macOS 26): nhận diện 12 ngôn ngữ chống ồn, tăng cường nhận dạng âm lượng nhỏ cùng Whisper cục bộ 8 ngôn ngữ, Silero VAD v5 và phát hiện kết thúc câu theo ngữ nghĩa cho 12 ngôn ngữ giúp không cắt ngang khi ngập ngừng giữa câu. Phiên dịch trực tiếp vẫn đang được hoàn thiện.
· Nâng cấp đọc ngoại tuyến: bổ sung giọng tiếng Thái ngoại tuyến 24 kHz sạch bản quyền thương mại (Paradee 7,5 MB) và nâng cấp đường dẫn Kokoro ONNX trực tiếp cho Trung/Anh giúp chuyển ngôn ngữ mượt hơn, đọc chuẩn số, tiền tệ, giờ và ký hiệu khoa học.
· Xuất tài liệu song ngữ thuần cục bộ: xuất tài liệu đã dịch ra Word (.docx) và HTML độc lập (.html) ngay trên thiết bị, không tải tệp lên máy chủ.
· Đồng bộ cấu hình App-Safari & cải tiến quốc tế: lấy cấu hình động cơ và khóa từ App sang Safari chỉ bằng một chạm; mở dịch hình ảnh/ảnh chụp màn hình có xác nhận bằng tín dụng miễn phí quốc tế (không lưu nội dung); sửa ngôn ngữ đích mặc định, lưu bền công tắc suy luận OpenRouter, dự phòng tải gói ngoại tuyến kèm mở khóa 24 giờ và duy trì đồng bộ tiến độ ôn tập khi chạm ngưỡng 50 MB.
```
