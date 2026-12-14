# 1.23.6 发布说明（国际版 15 语种 + 中国版 zh-Hans）

> 来源：`BEL-346` + `BEL-370` + `README.md` / `README.zh-CN.md`（合并已撤审的 Apple 1.23.5 内容与 PR #807–#811 交互/音画/扩展/文档修复）。
> 遵守 `docs/release-checklist.md` §3：凡提「实时听译 / 实时字幕」紧跟「需要 iOS 26 / macOS 26」；国际版与中国版文案严格区分；不宣称「听译已通」。

---

## 中国版 · zh-Hans

```
· App 页面切换与交互体验修复：首页、听译、实时字幕、文档、复习与设置严格互斥（从听译页额度提示进入设置不再叠在页面下方，关闭后干净返回）；修复深色模式背景截断、弹窗层级与朗读音色过滤。
· 听译与实时字幕（需要 iOS 26 / macOS 26）：新增原生静麦回声抑制与 PTT 换边隔离、实时字幕重复修订去重与同语种直出、macOS 悬浮条锁宽、iPhone 后台画中画语种识别稳定性及半句防塌陷保护；听译仍在持续改进，这一版不声称已经完成。
· 文档阅读升级：支持 Markdown 标题、引用与代码块横向滚动零溢出排版；含 4 列及以上宽表的页面自动跟随窗口宽度展开。
· 翻译高级参数：可自定义翻译最大输出上限（默认 2000，支持输入 16–32000 或 2048 / 4096 / 8192 预设）与自定义翻译提示词（例如保持人名专名不译或指定文风）。
· 网页与视频扩展：优化网页段落切分与重试体验，以及全屏字幕叠层显示。
· 中国版仍只带境内引擎。
```

---

## 国际版 · zh-Hans

```
· App 页面切换与交互修复：首页、听译、实时字幕、文档、复习与设置严格互斥（从听译页额度用尽提示进入设置不再叠在下方，关闭后干净返回）；修复深色背景截断、弹窗无障碍与画中画层级、系统朗读音色过滤。
· 听译与实时字幕（需要 iOS 26 / macOS 26）：新增原生静麦回声抑制与 PTT 换边隔离、实时字幕修订去重与同语种直出、macOS 悬浮条锁宽、iPhone 后台画中画语种识别稳定性、免费额度英文自然音色（Jennifer）与半句防塌陷保护；听译仍在持续改进，这一版不声称已经完成。
· 浏览器扩展与文档阅读：优化网页分段与单重试体验、桌面 YouTube 胶囊拆分与全屏双语叠层，以及文档阅读 Markdown 块级排版（标题、引用与代码块零溢出）与 4 列以上宽表展开。
· 免费额度与高级参数（含 1.23.5 合并内容）：首次静默领额提供「开始第一次听译 / 实时字幕」回执与一次性陪跑（不自动开麦）；用尽停机卡提供「去看额度」与「填自己的 Key」；引擎高级参数支持 OpenRouter 推理开关（默认关闭或最低档）、最大输出 Token（默认 2000，16–32000）与自定义翻译提示词。
```

---

## 国际版 · zh-Hant

```
· App 頁面切換與互動修復：首頁、聽譯、即時字幕、文件、複習與設定嚴格互斥（從聽譯頁額度用盡提示進入設定不再疊在下方，關閉後乾淨返回）；修復深色背景截斷、彈窗無障礙與子母畫面層級、系統朗讀音色過濾。
· 聽譯與即時字幕（需要 iOS 26 / macOS 26）：新增原生靜麥回聲抑制與 PTT 換邊隔離、即時字幕重複去重與同語種直出、macOS 懸浮條鎖寬、iPhone 背景子母畫面語種辨識穩定性、免費額度英文自然音色（Jennifer）與半句防塌陷保護；聽譯仍在持續改進，本版本不宣稱已經完成。
· 瀏覽器擴充功能與文件閱讀：最佳化網頁分段與重試體驗、桌面 YouTube 膠囊拆分與全螢幕雙語疊層，以及文件閱讀 Markdown 區塊排版（標題、引用與程式碼區塊零溢出）與 4 欄以上寬表展開。
· 免費額度與進階參數（含 1.23.5 合併內容）：首次自動領取免費額度顯示回執與一次性引導（不自動開麥）；額度用盡提供「查看額度」與「填入自己的 Key」；支援 OpenRouter 翻譯推理開關（預設關閉或最低檔）、最大輸出 Token（預設 2000，16–32000）與自訂翻譯提示詞。
```

---

## 国际版 · en-US

```
· App navigation & modal polish: Home, Listen, Live captions, Docs, Review, and Settings stay strictly exclusive (opening Settings from the exhausted-credit prompt in Listen no longer stacks underneath); fixed dark-mode canvas cutoff, modal accessibility/PiP layering, and novelty TTS voice filtering.
· Conversation & Live captions (requires iOS 26 / macOS 26): added native mic-mute echo suppression and push-to-talk side isolation, Live captions duplicate/revision dedup and same-language pass-through, macOS floating bar width stability, iPhone background PiP language detection reliability, natural English free-credit voice (Jennifer), and utterance collapse guards. Live interpretation is still being refined; this release does not claim it is finished.
· Extension & Document reader: improved webpage paragraph segmentation and single-owner retry, desktop YouTube split control pill and fullscreen bilingual overlay, structured Markdown formatting in Document reader (headings, quotes, horizontal-scroll code blocks), and wide-table expansion (4+ columns).
· Free credit & Engine parameters (folded from 1.23.5): first free-credit receipt & one-time companion (mic never starts automatically); exhausted-credit card with “View credit” and “Enter your own key”; OpenRouter translation reasoning switch (off/lowest by default), max output tokens (default 2000, 16–32000), and custom translation prompt.
```

---

## 国际版 · ja

```
· アプリ画面遷移とUI修正：ホーム・同時通訳・ライブ字幕・ドキュメント・復習・設定の画面排他を厳格化（クレジット終了案内から設定を開いた際に下へ重なる不具合を解消）。ダークモード背景切れ、モーダル重なり順、システム音声フィルタも修正しました。
· 同時通訳・ライブ字幕（iOS 26 / macOS 26 が必要）：マイクミュートによるエコー抑制とPTT切替分離、ライブ字幕の重複除去と同言語そのまま表示、macOSフローティングバー幅固定、iPhoneバックグラウンドPiP言語判定の安定化、無料クレジット英語音声（Jennifer）改善を追加。同時通訳は継続改善中であり、本バージョンでの完成を謳うものではありません。
· 拡張機能とドキュメント翻訳：ウェブ段落分割とリトライ改善、デスクトップYouTubeコントロール分離と全画面二言語字幕、ドキュメント翻訳のMarkdown整形（見出し・引用・コードブロック）および4列以上のワイド表対応を追加しました。
· 無料クレジットとエンジン詳細設定（1.23.5統合分）：初回クレジット受領レシートとガイド（マイク自動起動なし）、終了時の「クレジットを見る／自分のキーを入力」、OpenRouter推論スイッチ（既定オフ／最小）、最大出力トークン（既定2000、16–32000）、カスタム翻訳プロンプトを備えています。
```

---

## 国际版 · ko

```
· 앱 화면 전환 및 UI 수정: 홈·실시간 통역·실시간 자막·문서·복습·설정 화면이 항상 하나만 표시되도록 수정했으며(크레딧 소진 안내에서 설정 이동 시 겹침 해소), 다크 모드 배경 잘림·모달/PiP 레이어·TTS 음성 필터를 개선했습니다.
· 실시간 통역 및 실시간 자막(iOS 26 / macOS 26 필요): 네이티브 마이크 음소거 에코 억제 및 PTT 전환 격리, 실시간 자막 중복 제거 및 동일 언어 통과, macOS 플로팅 바 너비 고정, iPhone 백그라운드 PiP 언어 감지 안정화, 무료 크레딧 영어 자연 음성(Jennifer)을 적용했습니다. 실시간 통역은 계속 개선 중이며 이 버전에서 완료되었다고 주장하지 않습니다.
· 확장 프로그램 및 문서 번역: 웹페이지 문단 분할과 재시도 처리 개선, 데스크톱 YouTube 컨트롤 분리 및 전체 화면 이중 자막, 문서 리더 Markdown 블록 서식(제목·인용·코드 블록)과 4열 이상 넓은 표 확장을 지원합니다.
· 무료 크레딧 및 엔진 고급 설정(1.23.5 통합): 첫 무료 크레딧 수령 영수증 및 1회 안내(마이크 자동 켜짐 없음), 소진 시 ‘크레딧 보기’ 및 ‘내 API 키 입력’, OpenRouter 번역 추론 스위치(기본 해제/최소), 최대 출력 토큰(기본 2000, 16–32000), 사용자 지정 번역 프롬프트를 제공합니다.
```

---

## 国际版 · fr-FR

```
· Navigation et interface de l’app : séparation stricte entre Accueil, Écoute, Sous-titres en direct, Documents, Révision et Réglages (ouvrir les Réglages depuis la carte de crédit épuisé ne s’empile plus en dessous) ; correction du mode sombre, des modales/PiP et du filtrage des voix TTS.
· Conversation et sous-titres en direct (nécessitent iOS 26 / macOS 26) : suppression d’écho par coupure micro native et isolation PTT, déduplication des sous-titres en direct, largeur stable de la barre flottante macOS, détection de langue fiable en PiP sur iPhone et voix anglaise naturelle (Jennifer) sur le crédit gratuit. L’interprétation en direct continue d’être améliorée.
· Extension et lecteur de documents : meilleure segmentation des paragraphes web, bouton YouTube scindé et superposition plein écran sur ordinateur, mise en forme Markdown dans le lecteur de documents et tableaux larges (4+ colonnes).
· Crédit gratuit et paramètres avancés (intégrés depuis 1.23.5) : reçu et guide ponctuel (micro jamais activé automatiquement), carte d’arrêt « Voir le crédit » / « Saisir votre propre clé », interrupteur de raisonnement OpenRouter (désactivé/minimal par défaut), limite de tokens (2000 par défaut, 16–32000) et prompt personnalisé.
```

---

## 国际版 · de-DE

```
· App-Navigation & UI: Strenge Ansichtstrennung zwischen Startseite, Mithören, Live-Untertiteln, Dokumenten, Wiederholen und Einstellungen (kein Stapeln mehr beim Wechsel aus der Guthaben-Meldung); Verbesserungen bei Dark Mode, Modalen/PiP und TTS-Stimmenfilter.
· Konversation & Live-Untertitel (erfordern iOS 26 / macOS 26): Native Mikrofon-Stummschaltung gegen Echo und PTT-Trennung, Duplikatfilter für Live-Untertitel, stabile Breite der macOS-Untertitelleiste, zuverlässige Spracherkennung im iPhone-PiP-Hintergrund sowie natürliche englische Stimme (Jennifer) im Gratisguthaben. Die Live-Übersetzung wird weiter verbessert.
· Erweiterung & Dokument-Reader: Verbesserte Absatzsegmentierung und Wiederholungslogik, geteilte Desktop-YouTube-Steuerung mit Vollbild-Untertiteln, strukturierte Markdown-Darstellung im Dokument-Reader und breite Tabellen (ab 4 Spalten).
· Gratisguthaben & Engine-Parameter (aus 1.23.5): Guthaben-Beleg mit einmaligem Starthelfer (Mikrofon startet nie automatisch), Stopp-Karte mit „Guthaben ansehen“ und „Eigenen Schlüssel eingeben“, OpenRouter-Reasoning-Schalter (standardmäßig aus/minimal), maximale Ausgabetokens (Standard 2000, 16–32000) und eigener Prompt.
```

---

## 国际版 · es-ES

```
· Navegación e interfaz de la app: separación estricta entre Inicio, Escucha, Subtítulos en vivo, Documentos, Repaso y Ajustes (abrir Ajustes desde el aviso de crédito agotado ya no se apila debajo); correcciones de modo oscuro, modales/PiP y filtro de voces TTS.
· Conversación y subtítulos en vivo (requieren iOS 26 / macOS 26): supresión de eco con silencio nativo de micrófono y aislamiento PTT, eliminación de duplicados en subtítulos en vivo, ancho estable en la barra flotante de macOS, detección de idioma más fiable en PiP en iPhone y voz inglesa natural (Jennifer) con crédito gratuito. La interpretación en vivo sigue en mejora continua.
· Extensión y lector de documentos: mejor segmentación de párrafos web y reintentos, control dividido y subtítulos en pantalla completa en YouTube de escritorio, formato Markdown en el lector de documentos y tablas anchas (4+ columnas).
· Crédito gratuito y parámetros avanzados (integrados de 1.23.5): recibo y guía inicial (sin activar el micrófono automáticamente), tarjeta con «Ver crédito» e «Introducir tu propia clave», razonamiento OpenRouter (desactivado/mínimo por defecto), límite de tokens (2000, 16–32000) y prompt personalizado.
```

---

## 国际版 · pt-BR

```
· Navegação e interface do app: exclusividade estrita entre Início, Escuta, Legendas ao vivo, Documentos, Revisão e Ajustes (abrir Ajustes pelo aviso de crédito esgotado não empilha mais abaixo); correções de modo escuro, modais/PiP e filtro de vozes TTS.
· Conversa e legendas ao vivo (exigem iOS 26 / macOS 26): supressão de eco com silenciamento nativo de microfone e isolamento PTT, remoção de duplicatas em legendas ao vivo, largura estável da barra flutuante no macOS, detecção de idioma confiável no PiP em segundo plano no iPhone e voz inglesa natural (Jennifer) no crédito gratuito. A interpretação ao vivo continua em aprimoramento.
· Extensão e leitor de documentos: melhor segmentação de parágrafos na web e tentativas, botão dividido e legendas em tela cheia no YouTube desktop, formatação Markdown no leitor de documentos e tabelas largas (4+ colunas).
· Crédito gratuito e parâmetros do motor (integrados da 1.23.5): recibo e guia único (microfone nunca liga automaticamente), cartão com “Ver crédito” e “Inserir sua própria chave”, raciocínio OpenRouter (desativado/mínimo por padrão), limite de tokens (2000, 16–32000) e prompt personalizado.
```

---

## 国际版 · it

```
· Navigazione e interfaccia dell’app: separazione rigorosa tra Home, Ascolto, Sottotitoli in diretta, Documenti, Ripasso e Impostazioni (aprire Impostazioni dall’avviso di credito esaurito non sovrappone più le viste); correzioni a modalità scura, modali/PiP e filtro voci TTS.
· Conversazione e sottotitoli in diretta (richiedono iOS 26 / macOS 26): soppressione dell’eco con silenziamento microfono nativo e isolamento PTT, deduplicazione dei sottotitoli in diretta, larghezza stabile della barra mobile su macOS, rilevamento lingua affidabile in PiP su iPhone e voce inglese naturale (Jennifer) con credito gratuito. L’interpretazione dal vivo è in continuo miglioramento.
· Estensione e lettore documenti: migliore segmentazione dei paragrafi web e gestione tentativi, controllo separato e sottotitoli a schermo intero su YouTube desktop, formattazione Markdown nel lettore documenti e tabelle larghe (4+ colonne).
· Credito gratuito e parametri avanzati (inclusi dalla 1.23.5): ricevuta e guida iniziale (microfono mai attivato automaticamente), scheda con “Vedi credito” e “Inserisci la tua chiave”, ragionamento OpenRouter (disattivato/minimo per default), token massimi (2000, 16–32000) e prompt personalizzato.
```

---

## 国际版 · ru

```
· Навигация и интерфейс приложения: строгое разделение экранов (переход в Настройки из уведомления об исчерпанном кредите в режиме прослушивания больше не наслаивается снизу); исправлены тёмная тема, слои модальных окон/PiP и фильтр голосов TTS.
· Диалог и живые субтитры (требуют iOS 26 / macOS 26): добавлено нативное подавление эха с отключением микрофона и изоляция PTT, дедупликация живых субтитров, стабильная ширина панели на macOS, надёжное определение языка в фоне PiP на iPhone и естественный английский голос (Jennifer) для бесплатного кредита. Синхронный перевод продолжает совершенствоваться.
· Расширение и чтение документов: улучшена сегментация абзацев и повторы запросов, разделённая кнопка и полноэкранные субтитры YouTube на компьютере, форматирование Markdown и широкие таблицы (от 4 столбцов) в ридере документов.
· Бесплатный кредит и параметры движка (включая 1.23.5): квитанция и одноразовая подсказка (микрофон не включается сам), карточка с «Посмотреть кредит» и «Ввести свой ключ», переключатель рассуждения OpenRouter (выкл./минимум по умолчанию), лимит токенов (2000, 16–32000) и свой промпт.
```

---

## 国际版 · ar-SA

```
· تحسين تنقّل التطبيق والواجهات: فصل صارم بين الشاشات الرئيسية (فتح الإعدادات من تنبيه نفاد الرصيد في الاستماع لم يعد يتكدّس بالأسفل)، مع إصلاح الوضع الداكن وطبقات النوافذ وصورة داخل صورة وتصفية أصوات القراءة.
· المحادثة والترجمة الفورية (تتطلب iOS 26 / macOS 26): كتم ميكروفون أصلي لمنع الصدى وعزل التبديل، إزالة تكرار الترجمة الفورية، تثبيت عرض الشريط العائم على macOS، استقرار اكتشاف اللغة في وضع PiP على iPhone، وصوت إنجليزي طبيعي (Jennifer) للرصيد المجاني. ما زالت الترجمة الفورية قيد التحسين المستمر.
· الإضافة وقارئ المستندات: تحسين تقسيم فقرات الويب وإعادة المحاولة، أزرار YouTube المنفصلة والترجمة بملء الشاشة على سطح المكتب، تنسيق Markdown والجداول العريضة (4 أعمدة فأكثر) في قارئ المستندات.
· الرصيد المجاني والإعدادات المتقدمة (شاملة 1.23.5): إيصال الرصيد المجاني والدليل الأولي (دون تشغيل الميكروفون تلقائياً)، خيارا «عرض الرصيد» و«إدخال مفتاحك الخاص»، مفتاح تفكير OpenRouter (معطّل/أدنى مستوى افتراضياً)، حد رموز الإخراج (2000، 16–32000)، وموجه ترجمة مخصص.
```

---

## 国际版 · pl

```
· Nawigacja i interfejs aplikacji: ścisła wyłączność widoków głównych (otwarcie Ustawień z komunikatu o wyczerpanym kredycie w trybie słuchania nie nakłada już ekranów); poprawiono tryb ciemny, warstwy okien/PiP i filtr głosów TTS.
· Rozmowa i napisy na żywo (wymagają iOS 26 / macOS 26): dodano natywne tłumienie echa z wyciszeniem mikrofonu i izolację przełączania PTT, deduplikację napisów na żywo, stałą szerokość paska na macOS, niezawodne wykrywanie języka w tle PiP na iPhonie oraz naturalny głos angielski (Jennifer) w darmowym kredycie. Tłumaczenie na żywo jest stale ulepszane.
· Rozszerzenie i czytnik dokumentów: lepsza segmentacja akapitów stron i ponawianie prób, rozdzielony przycisk oraz pełnoekranowe napisy YouTube na komputerze, formatowanie Markdown i szerokie tabele (4+ kolumny) w czytniku dokumentów.
· Darmowy kredyt i parametry silnika (w tym 1.23.5): potwierdzenie kredytu i jednorazowy przewodnik (mikrofon nigdy nie włącza się sam), przyciski „Zobacz kredyt” i „Wpisz własny klucz”, przełącznik rozumowania OpenRouter (wyłączony/minimum domyślnie), limit tokenów (2000, 16–32000) oraz własny prompt.
```

---

## 国际版 · tr

```
· Uygulama gezinme ve arayüz iyileştirmeleri: Ana sayfa, Dinleme, Canlı Altyazı, Belgeler, Tekrar ve Ayarlar görünümleri kesin olarak ayrıldı (kredi uyarısından Ayarlar’a geçerken ekran üst üste binmez); koyu mod, pencere/PiP katmanları ve TTS ses filtresi düzeltildi.
· Konuşma ve Canlı Altyazı (iOS 26 / macOS 26 gerekir): Yerel mikrofon susturmalı yankı önleme ve PTT geçiş yalıtımı, canlı altyazı yineleme filtresi, macOS yüzen çubuk genişlik sabitleme, iPhone arka plan PiP dil algılama kararlılığı ve ücretsiz kredide doğal İngilizce ses (Jennifer) eklendi. Canlı sözlü çeviri geliştirilmeye devam ediyor.
· Uzantı ve Belge Okuyucu: Web paragraf bölme ve yeniden deneme iyileştirmeleri, masaüstü YouTube ayrılmış kontrol ve tam ekran altyazı, belge okuyucuda Markdown biçimlendirme ve 4+ sütunlu geniş tablolar desteklenir.
· Ücretsiz kredi ve motor ayarları (1.23.5 dahil): İlk kredi makbuzu ve tek seferlik rehber (mikrofon otomatik açılmaz), “Krediyi gör” ve “Kendi anahtarını gir”, OpenRouter akıl yürütme anahtarı (varsayılan kapalı/en düşük), maksimum çıktı belirteci (2000, 16–32000) ve özel çeviri istemi.
```

---

## 国际版 · vi

```
· Điều hướng & giao diện ứng dụng: tách biệt hoàn toàn giữa các màn hình chính (mở Cài đặt từ thông báo hết tín dụng trong Nghe dịch không còn bị chồng bên dưới); sửa cắt nền chế độ tối, lớp hộp thoại/PiP và bộ lọc giọng đọc TTS.
· Hội thoại & Phụ đề trực tiếp (yêu cầu iOS 26 / macOS 26): bổ sung triệt vọng tắt mic gốc và tách biệt chuyển PTT, lọc trùng lặp phụ đề trực tiếp, cố định bề rộng thanh nổi trên macOS, ổn định nhận diện ngôn ngữ trong PiP nền trên iPhone và giọng tiếng Anh tự nhiên (Jennifer) cho tín dụng miễn phí. Tính năng phiên dịch trực tiếp vẫn đang được cải thiện liên tục.
· Tiện ích & Trình đọc tài liệu: cải thiện tách đoạn trang web và thử lại, tách nút điều khiển YouTube cùng phụ đề toàn màn hình trên máy tính, hiển thị Markdown chuẩn khối và mở rộng bảng rộng (4+ cột) trong trình đọc tài liệu.
· Tín dụng miễn phí & Tham số nâng cao (gồm nội dung 1.23.5): biên nhận tín dụng và hướng dẫn một lần (không tự bật mic), hai nút “Xem tín dụng” và “Nhập khóa của riêng bạn”, công tắc suy luận OpenRouter (tắt/thấp nhất mặc định), giới hạn token (2000, 16–32000) và lời nhắc dịch tùy chỉnh.
```
