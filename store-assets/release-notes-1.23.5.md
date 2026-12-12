# 1.23.5 发布说明（国际版 15 语种 + 中国版 zh-Hans）

> 来源：`BEL-346` + `README.md` / `README.zh-CN.md`（PR #794）+ `1C`（`65fc29ab`，含 `#796` 宽表阅读页、`#800/#801` 听译修补）。
> 遵守 `docs/release-checklist.md` §3：凡提「实时听译 / 实时字幕」紧跟「需要 iOS 26 / macOS 26」；国际版与中国版文案严格区分；不宣称「听译已通」。

---

## 中国版 · zh-Hans

```
· 翻译最大输出 Token：在引擎「高级参数」中可自定义翻译最大输出上限（默认 2000，支持输入 16–32000，或选用 2048 / 4096 / 8192 预设）。
· 自定义翻译提示词：在引擎「高级参数」中可填写附加翻译指令，例如保持人名与专名不译，或指定阅读文风（默认留空）。
· 文档阅读宽表优化：文档翻译中包含 4 列及以上宽表的页面自动跟随窗口宽度展开，普通正文页保持 680px 阅读栏宽。
· 听译与实时字幕（需要 iOS 26 / macOS 26）持续优化稳定性与断句体验；听译仍在持续改进，这一版不声称已经完成。
· 中国版仍只带境内引擎。
```

---

## 国际版 · zh-Hans

```
· 免费额度回执与首次陪跑：App 第一次静默领取免费额度成功后，会出示一张回执，提供「开始第一次听译」与「开始第一次实时字幕」入口（实时听译与实时字幕需要 iOS 26 / macOS 26）；选一个进入一次性陪跑，首次翻译成功后结束。回执不会自动开麦，开麦前仍会照常确认设备和麦克风。
· OpenRouter 翻译推理开关：引擎「高级参数」中「翻译时使用推理」对 OpenRouter 默认关闭——可关闭的模型直接关闭，必须推理的模型降至最低档，需要时可手动打开。
· 翻译最大输出 Token：支持自定义最大输出上限（默认 2000，可填 16–32000，或选 2048 / 4096 / 8192）。
· 自定义翻译提示词：可填写附加指令（如保持人名、专名不译或指定文风），默认留空。
· 免费额度用完停机卡：保留「去看额度」主按钮（打开免费额度卡）与「填自己的 Key」次按钮。
· 文档阅读宽表优化：含 4 列及以上宽表的阅读页跟随窗口宽度展开，普通正文页保持 680px。
· 听译仍在持续改进，这一版不声称已经完成。
```

---

## 国际版 · zh-Hant

```
· 免費額度回執與首次陪跑：App 首次靜默領取免費額度成功後，會顯示回執並提供「開始第一次聽譯」與「開始第一次即時字幕」入口（即時聽譯與即時字幕需要 iOS 26 / macOS 26）；擇一進入一次性陪跑，首次翻譯成功後結束。回執不會自動開啟麥克風，仍會先確認裝置與麥克風權限。
· OpenRouter 翻譯推理開關：在引擎「進階參數」中，「翻譯時使用推理」對 OpenRouter 預設關閉——可關閉的模型直接關閉，必須推理的模型降至最低檔，需要時可手動開啟。
· 翻譯最大輸出 Token：支援自訂最大輸出上限（預設 2000，可輸入 16–32000，或選擇 2048 / 4096 / 8192）。
· 自訂翻譯提示詞：可加入附加指令（例如保留人名與專有名詞或指定閱讀文風），預設留空。
· 免費額度用盡停機卡：保留「查看額度」與「填入自己的 Key」兩個按鈕。
· 文件閱讀寬表最佳化：含 4 欄以上寬表的頁面自動隨視窗寬度展開，一般正文頁維持 680px。
· 聽譯仍在持續改進，本版本不宣稱已經完成。
```

---

## 国际版 · en-US

```
· Free-credit receipt & one-time companion: after the app silently claims your free credit for the first time, it shows a receipt with “Start first Listen” and “Start first Live captions” (Listen and Live captions require iOS 26 / macOS 26). Picking one starts a one-time companion that ends after your first successful translation; the microphone is never turned on automatically.
· OpenRouter reasoning for translation: in Engine › Advanced parameters, “Use reasoning when translating” is off by default — models that allow turning reasoning off have it turned off, and models that require reasoning use the lowest effort. You can turn it back on anytime.
· Max translation output tokens: set your own output limit (default 2000; enter 16–32000 or pick 2048 / 4096 / 8192).
· Custom translation prompt: add your own instructions (e.g. keep names and proper nouns unchanged, or set a reading style); blank by default.
· Free credit used up: the stop card provides “View credit” (opens the free-credit card) and “Enter your own key”.
· Document reader wide tables: pages with tables of 4+ columns now expand with the window width while ordinary text pages keep the 680px reading column.
· Live interpretation is still being refined; this release does not claim it is finished.
```

---

## 国际版 · ja

```
· 無料クレジット受領レシートと初回ガイド：アプリが初めて無料クレジットを自動取得すると、「最初の同時通訳を始める」「最初のライブ字幕を始める」の 2 つの入口を表示します（同時通訳とライブ字幕には iOS 26 / macOS 26 が必要です）。最初の翻訳が成功すると終了し、マイクを自動でオンにすることはありません。
· OpenRouter の翻訳時推論スイッチ：エンジンの詳細設定で「翻訳時に推論を使う」が既定でオフになりました（オフにできるモデルはオフ、推論必須モデルは最小レベル）。必要に応じてオンに戻せます。
· 翻訳の最大出力トークン：既定値 2000 から 16〜32000、または 2048 / 4096 / 8192 を選択できます。
· カスタム翻訳プロンプト：人名・固有名詞の保持や文体の指定など、独自の指示を追加できます（既定は空欄）。
· 無料クレジット終了時のカード：「クレジットを見る」と「自分のキーを入力」の両ボタンを備えています。
· ドキュメント翻訳のワイド表：4 列以上の表があるページはウィンドウ幅に合わせて広がり、通常本文は 680px を維持します。
· 同時通訳は継続改善中であり、本バージョンでの完成を謳うものではありません。
```

---

## 国际版 · ko

```
· 무료 크레딧 수령 영수증 및 1회 안내: 앱이 처음 무료 크레딧을 자동 수령하면 '첫 실시간 통역 시작'과 '첫 실시간 자막 시작' 버튼을 표시합니다(실시간 통역과 실시간 자막은 iOS 26 / macOS 26 필요). 첫 번역에 성공하면 안내가 종료되며 마이크는 자동으로 켜지지 않습니다.
· OpenRouter 번역 추론 스위치: 엔진 고급 설정에서 '번역 시 추론 사용'이 기본 해제됩니다(끌 수 있는 모델은 해제, 필수 모델은 최소 단계). 필요 시 다시 켤 수 있습니다.
· 번역 최대 출력 토큰: 기본값 2000 외에 16–32000 입력 또는 2048 / 4096 / 8192 프리셋 선택이 가능합니다.
· 사용자 지정 번역 프롬프트: 고유명사 유지나 문체 지침을 추가할 수 있습니다(기본 비어 있음).
· 무료 크레딧 소진 카드: '크레딧 보기'와 '내 API 키 입력' 두 버튼을 제공합니다.
· 문서 번역 넓은 표 지원: 4열 이상 표가 있는 페이지는 창 너비에 맞춰 넓어지며 일반 본문은 680px를 유지합니다.
· 실시간 통역은 계속 개선 중이며 이 버전에서 완료되었다고 주장하지 않습니다.
```

---

## 国际版 · fr-FR

```
· Reçu de crédit gratuit et guide ponctuel : après la première réclamation automatique du crédit gratuit, l’app affiche un reçu proposant « Démarrer la première écoute » et « Démarrer les premiers sous-titres en direct » (l’écoute et les sous-titres en direct nécessitent iOS 26 / macOS 26). Le guide s’arrête dès la première traduction réussie et n’active jamais le micro automatiquement.
· Raisonnement OpenRouter pour la traduction : dans Paramètres avancés du moteur, l’option est désactivée par défaut (désactivée lorsque possible, sinon niveau minimal) et réactivable à tout moment.
· Limite maximale de tokens en sortie : 2000 par défaut ; configurable de 16 à 32000 ou via les préréglages 2048 / 4096 / 8192.
· Prompt de traduction personnalisé : ajoutez vos consignes (noms propres, style de lecture) ; vide par défaut.
· Crédit gratuit épuisé : la carte d’arrêt propose « Voir le crédit » et « Saisir votre propre clé ».
· Tableaux larges dans le lecteur de documents : les pages comportant des tableaux de 4 colonnes ou plus s’adaptent à la largeur de la fenêtre.
· L’interprétation en direct continue d’être améliorée.
```

---

## 国际版 · de-DE

```
· Guthaben-Beleg & einmaliger Starthelfer: Nach dem ersten automatischen Abruf des kostenlosen Guthabens zeigt die App „Erstes Mithören starten“ und „Erste Live-Untertitel starten“ an (Mithören und Live-Untertitel erfordern iOS 26 / macOS 26). Das Mikrofon wird nie automatisch eingeschaltet.
· OpenRouter-Reasoning für Übersetzungen: In den erweiterten Engine-Einstellungen standardmäßig aus (oder niedrigste Stufe, falls erforderlich) und jederzeit wieder aktivierbar.
· Maximale Ausgabetokens: Standard 2000; frei wählbar von 16–32000 oder per Vorgabe 2048 / 4096 / 8192.
· Eigener Übersetzungs-Prompt: Ergänzen Sie eigene Hinweise (z. B. Eigennamen oder Stil); standardmäßig leer.
· Gratisguthaben aufgebraucht: Die Stopp-Karte bietet „Guthaben ansehen“ und „Eigenen Schlüssel eingeben“.
· Breite Tabellen im Dokument-Reader: Seiten mit Tabellen ab 4 Spalten nutzen die volle Fensterbreite.
· Die Live-Übersetzung wird weiter verbessert.
```

---

## 国际版 · es-ES

```
· Recibo de crédito gratuito y guía inicial: tras reclamar por primera vez el crédito gratuito, la app muestra «Iniciar primera escucha» e «Iniciar primeros subtítulos en vivo» (la escucha y los subtítulos en vivo requieren iOS 26 / macOS 26). Nunca activa el micrófono automáticamente.
· Razonamiento de OpenRouter en traducciones: desactivado por defecto en Parámetros avanzados del motor (o al nivel mínimo si es obligatorio) y reactivable cuando quieras.
· Límite máximo de tokens de salida: 2000 por defecto; configurable entre 16 y 32000 o con los valores 2048 / 4096 / 8192.
· Prompt de traducción personalizado: añade instrucciones propias (nombres propios, estilo); vacío por defecto.
· Crédito gratuito agotado: la tarjeta ofrece «Ver crédito» e «Introducir tu propia clave».
· Tablas anchas en lectura de documentos: las páginas con tablas de 4 o más columnas se ajustan al ancho de la ventana.
· La interpretación en vivo sigue en mejora continua.
```

---

## 国际版 · pt-BR

```
· Recibo de crédito gratuito e guia único: após o primeiro resgate automático do crédito gratuito, o app exibe “Iniciar primeira escuta” e “Iniciar primeiras legendas ao vivo” (escuta e legendas ao vivo exigem iOS 26 / macOS 26). O microfone nunca é ativado automaticamente.
· Raciocínio do OpenRouter na tradução: desativado por padrão nos Parâmetros avançados do motor (ou no nível mínimo quando obrigatório), podendo ser reativado.
· Limite máximo de tokens de saída: padrão 2000; ajuste entre 16 e 32000 ou escolha 2048 / 4096 / 8192.
· Prompt de tradução personalizado: adicione instruções próprias (nomes próprios, estilo); em branco por padrão.
· Crédito gratuito esgotado: o cartão exibe “Ver crédito” e “Inserir sua própria chave”.
· Tabelas largas no leitor de documentos: páginas com tabelas de 4 ou mais colunas acompanham a largura da janela.
· A interpretação ao vivo continua em aprimoramento.
```

---

## 国际版 · it

```
· Ricevuta credito gratuito e guida iniziale: dopo la prima richiesta automatica del credito gratuito, l’app mostra “Avvia primo ascolto” e “Avvia primi sottotitoli in diretta” (ascolto e sottotitoli in diretta richiedono iOS 26 / macOS 26). Il microfono non viene mai attivato automaticamente.
· Ragionamento OpenRouter per la traduzione: disattivato per impostazione predefinita nei Parametri avanzati del motore (o al livello minimo se obbligatorio), riattivabile in qualsiasi momento.
· Limite massimo di token in uscita: 2000 predefinito; impostabile da 16 a 32000 o tramite 2048 / 4096 / 8192.
· Prompt di traduzione personalizzato: aggiungi istruzioni personali (nomi propri, stile); vuoto per impostazione predefinita.
· Credito gratuito esaurito: la scheda mostra “Vedi credito” e “Inserisci la tua chiave”.
· Tabelle larghe nel lettore documenti: le pagine con tabelle da 4 o più colonne si estendono alla larghezza della finestra.
· L’interpretazione dal vivo è in continuo miglioramento.
```

---

## 国际版 · ru

```
· Квитанция бесплатного кредита и одноразовая подсказка: после первого автоматического получения бесплатного кредита приложение показывает кнопки «Начать первое прослушивание» и «Начать первые живые субтитры» (прослушивание и живые субтитры требуют iOS 26 / macOS 26). Микрофон никогда не включается автоматически.
· Режим рассуждения OpenRouter для перевода: в расширенных параметрах движка отключён по умолчанию (или установлен на минимум для обязательных моделей) и может быть включён обратно.
· Максимум выходных токенов перевода: по умолчанию 2000; можно задать 16–32000 или выбрать 2048 / 4096 / 8192.
· Свой промпт перевода: добавьте собственные инструкции (имена, термины, стиль); по умолчанию пусто.
· Бесплатный кредит исчерпан: на карточке доступны «Посмотреть кредит» и «Ввести свой ключ».
· Широкие таблицы в чтении документов: страницы с таблицами от 4 столбцов теперь расширяются по ширине окна.
· Синхронный перевод продолжает совершенствоваться.
```

---

## 国际版 · ar-SA

```
· إيصال الرصيد المجاني والدليل الأولي: بعد استلام الرصيد المجاني تلقائياً لأول مرة، يعرض التطبيق «بدء الاستماع الأول» و«بدء الترجمة الفورية الأولى» (تتطلب ميزتا الاستماع والترجمة الفورية iOS 26 / macOS 26). لا يتم تشغيل الميكروفون تلقائياً أبداً.
· خيار التفكير في OpenRouter للترجمة: معطّل افتراضياً في الإعدادات المتقدمة للمحرك (أو على أدنى مستوى للنماذج الإلزامية) ويمكن إعادة تفعيله.
· الحد الأقصى لرموز الإخراج للترجمة: الافتراضي 2000، ويمكن تعيينه بين 16 و32000 أو اختيار 2048 / 4096 / 8192.
· موجه ترجمة مخصص: أضف تعليماتك الخاصة (مثل إبقاء الأسماء كما هي أو تحديد الأسلوب)، وهو فارغ افتراضياً.
· عند نفاد الرصيد المجاني: تعرض بطاقة التوقف «عرض الرصيد» و«إدخال مفتاحك الخاص».
· الجداول العريضة في قارئ المستندات: تتسع الصفحات ذات الجداول من 4 أعمدة أو أكثر لتناسب عرض النافذة.
· ما زالت الترجمة الفورية قيد التحسين المستمر.
```

---

## 国际版 · pl

```
· Potwierdzenie darmowego kredytu i jednorazowy przewodnik: po pierwszym automatycznym odebraniu kredytu aplikacja pokazuje opcje „Rozpocznij pierwsze słuchanie” i „Rozpocznij pierwsze napisy na żywo” (słuchanie i napisy na żywo wymagają iOS 26 / macOS 26). Mikrofon nigdy nie włącza się automatycznie.
· Rozumowanie OpenRouter przy tłumaczeniu: domyślnie wyłączone w parametrach zaawansowanych silnika (lub ustawione na minimum tam, gdzie jest wymagane); można je włączyć z powrotem.
· Maksymalna liczba tokenów wyjściowych: domyślnie 2000; zakres 16–32000 lub presety 2048 / 4096 / 8192.
· Własny prompt tłumaczenia: dodaj własne instrukcje (np. nazwy własne lub styl); domyślnie pusty.
· Wykorzystany darmowy kredyt: karta zatrzymania zawiera przyciski „Zobacz kredyt” oraz „Wpisz własny klucz”.
· Szerokie tabele w czytniku dokumentów: strony z tabelami od 4 kolumn rozszerzają się do szerokości okna.
· Tłumaczenie na żywo jest stale ulepszane.
```

---

## 国际版 · tr

```
· Ücretsiz kredi makbuzu ve tek seferlik rehber: Uygulama ücretsiz kredinizi ilk kez otomatik aldığında “İlk Dinlemeyi Başlat” ve “İlk Canlı Altyazıyı Başlat” seçeneklerini gösterir (Dinleme ve Canlı Altyazı için iOS 26 / macOS 26 gerekir). Mikrofon asla otomatik açılmaz.
· Çeviri için OpenRouter akıl yürütme ayarı: Motor gelişmiş ayarlarında varsayılan olarak kapalıdır (zorunlu modellerde en düşük düzey) ve istenirse yeniden açılabilir.
· Maksimum çeviri çıktı belirteci: Varsayılan 2000; 16–32000 arası veya 2048 / 4096 / 8192 seçilebilir.
· Özel çeviri istemi: Özel isimleri koruma veya üslup belirleme gibi talimatlar ekleyebilirsiniz (varsayılan boş).
· Ücretsiz kredi bittiğinde: Durdurma kartında “Krediyi gör” ve “Kendi anahtarını gir” düğmeleri bulunur.
· Belge okuyucuda geniş tablolar: 4 veya daha fazla sütunlu tablolar içeren sayfalar pencere genişliğine uyar.
· Canlı sözlü çeviri geliştirilmeye devam ediyor.
```

---

## 国际版 · vi

```
· Biên nhận tín dụng miễn phí & hướng dẫn một lần: sau lần đầu tự động nhận tín dụng miễn phí, ứng dụng hiển thị “Bắt đầu nghe dịch lần đầu” và “Bắt đầu phụ đề trực tiếp lần đầu” (Nghe dịch và Phụ đề trực tiếp yêu cầu iOS 26 / macOS 26). Micrô không bao giờ tự bật.
· Công tắc suy luận OpenRouter khi dịch: mặc định tắt trong Tham số nâng cao của công cụ dịch (hoặc ở mức thấp nhất với mô hình bắt buộc) và có thể bật lại bất cứ lúc nào.
· Giới hạn token đầu ra khi dịch: mặc định 2000; có thể nhập 16–32000 hoặc chọn 2048 / 4096 / 8192.
· Lời nhắc dịch tùy chỉnh: thêm hướng dẫn riêng (như giữ nguyên tên riêng hoặc phong cách đọc); mặc định để trống.
· Khi hết tín dụng miễn phí: thẻ dừng có hai nút “Xem tín dụng” và “Nhập khóa của riêng bạn”.
· Bảng rộng trong trình đọc tài liệu: trang có bảng từ 4 cột trở lên mở rộng theo chiều rộng cửa sổ.
· Tính năng phiên dịch trực tiếp vẫn đang được cải thiện liên tục.
```
