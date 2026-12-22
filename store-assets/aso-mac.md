> **生成的文件，不要手改。** 由 `node scripts/gen-aso-platforms.js` 从 `aso.md` + `aso-mac-section.json` 生成：
> 只比 `aso.md` 多一节「快速翻译（Mac App）」，别的逐字相同。**macOS 两线用这一份**（Gate J-1）；`aso.md` 是底稿，不直接上传。

# App Store 商店文案（ASO）

`scripts/asc.js` 的 `aso` 与 `appinfo` 两条命令都读这一份，各取自己那几个字段 ——
文案只有一处，不会漂移。标题格式沿用 `parseNotes` 已建立的约定，多一段字段名：

```
## <国际版|中国版> · <locale> · <name|subtitle|keywords|description|promotionalText>
```

## 哪个字段归哪条命令

| 字段 | 端点 | 命令 | 分平台？ |
|---|---|---|---|
| `name` `subtitle` | `appInfoLocalizations` | `appinfo` | **否** —— app 级，iOS/macOS 共用一条 |
| `keywords` `description` `promotionalText` | `appStoreVersionLocalizations` | `aso` | 是（但两个平台读同一份文案，所以描述要同时讲清 Mac 与 iPhone） |

## 四条不能忘的约束

1. **`keywords` 里逗号两侧不能有空格。** 空格计入那 100 个字符，而且会让 Apple 把
   `" 双语"` 当成一个**另外的**词。`test/aso-copy.test.js` 会拦。
2. **不放竞品名**（`沉浸式翻译` / `彩云小译` / `DeepL` / `Immersive Translate`）——
   Metadata Rejection 里最典型的一类，代价是排队位置清零。既有的引擎商标（`youtube` 国际版
   过审 10 次、四个中文引擎名中国版过审 4 次）**保留但不新增**。国际版的**描述**里不点名服务商。
3. **`keywords` 顶到 93–98 而不是 100。** 未用的字符是纯浪费（Apple 不因少写而加权），
   但顶满会让下次微调必须先删词 —— 而 keywords 随版本锁定，下次能改是下一版。
4. **口径红线**（2026-09-15 起由 `test/lib/copy-redlines.js` 拦）：不说「没有追踪 / 没有埋点」
   （我们发匿名用量事件，可关）；不说不加限定的「完全免费」；国际版不说「路径上没有我们的服务器」
   （App 内免费额度路径经我们的中继——2026-09-28 起商店文案不再提免费额度：国际 iOS 1.17.0
   被 Guideline 2.3.7 以「free 也算价格引用」拒审，用户裁定免费额度不当卖点、只做 App 内
   landing 用）。iPhone 的实时字幕写「任意 App」，不点名 Safari。中国版不提 YouTube。

> 2026-09-15（1.11.0）整份重写：主叙事从「扩展 + 复习卡」换成「实时字幕 · 对话听译 · 网页 · 视频 ·
> 文档 · 复习卡」。此前 1.8.0 的对话、1.9.0 的免费额度、1.10.0 的文档翻译在商店页上都一个字没有。
> it / tr / vi / pl 四个 locale 此前从没推上 ASC（线上只有 11 个），这一版一并建。

---

## 国际版 · en-US · name

```
BelliedMonkey Translator
```

## 国际版 · en-US · subtitle

```
Live subtitles & bilingual web
```

## 国际版 · en-US · keywords

```
interpreter,conversation,captions,youtube,transcribe,flashcards,language,learning,dual,speech,pdf
```

## 国际版 · en-US · description

```
Meetings, videos, documents — translated as you listen, processed only on your device; the sentences you actually read come back as review cards.

LIVE SUBTITLES (APP)
Bilingual subtitles for whatever your device is playing. On Mac, the app listens to system audio and shows a floating subtitle bar that stays on top of any app, even full-screen video (macOS 26 or later). On iPhone, play a video or podcast out loud in any app, and a picture-in-picture window scrolls the original and the translation, sentence by sentence. Recognition happens on the device; Live Subtitles need iOS 26 / macOS 26.

CONVERSATION · LIVE INTERPRETER (APP)
Talk across a language gap. Both sides speak freely; each sentence is transcribed, translated and can be read aloud. Speech is recognised on the device, so the audio never leaves it. Requires iOS 26 / macOS 26.

QUICK TRANSLATE (MAC APP)
Select text in any app and press ⌃⌥T, use the right-click Services menu, or type; for text you can’t select, drag a box on screen (⌃⌥S). The translation appears in a small panel by the pointer without taking focus. On-screen text is recognised on your Mac and the screenshot is not saved. Shortcuts are configurable; it lives in the menu bar and can be turned off.

WEB PAGES, SIDE BY SIDE
The Safari extension (also on Chrome and Firefox) keeps every paragraph's original text with the translation right below it. No switching tabs, no losing your place.

VIDEO DUAL SUBTITLES
YouTube, podcasts and web video get sentence-matched dual subtitles. No captions? Turn on AI transcript subtitles.

DOCUMENT TRANSLATION
Open a PDF, Word file or image and read it page by page, original and translation side by side.

LEARN AS YOU READ
Sentences you actually read can become review cards on a forgetting curve — read, listen and write practice, sentence notes and read-aloud. Optional sync lets your phone review what you read on your computer.

YOUR ENGINE, YOUR CHOICE
Bring your own AI service key, or any compatible endpoint.

PRIVACY, SPELLED OUT
Your keys and settings stay on your device. With your own key, text goes straight to the provider you chose and is not stored. Live Subtitles and on-device transcription never record audio. We send anonymous usage events (which features are used, never page content), and you can turn them off in Settings. No ads. The whole app is open source and free to download.
```

## 国际版 · en-US · promotionalText

```
First launch redesigned: sign in, the two speech packs download to your device, then you're set. Live subtitles, interpreting, documents and review cards all still here.
```

---

## 国际版 · zh-Hans · name

```
大肚猴翻译 BelliedMonkey
```

## 国际版 · zh-Hans · subtitle

```
实时双语字幕、对话听译、网页对照
```

## 国际版 · zh-Hans · keywords

```
同声传译,口译,画中画,视频,英语,日语,韩语,学英语,背单词,生词本,遗忘曲线,记忆卡,语言学习,外刊,美剧,youtube,插件,扩展,开源,文档,pdf,论文,播客,会议,直播,语音,转写
```

## 国际版 · zh-Hans · description

```
开会、看视频、读文档 —— 边听边翻，声音只在你的设备上处理；你真正读过的句子，还会变成复习卡回来找你。

【实时字幕（App）】
给设备上正在播放的声音配双语字幕。Mac 上听系统声音，悬浮字幕条盖在任意 App 与全屏视频之上（需 macOS 26 或更新）；iPhone 上在任意 App 里外放视频或播客，画中画小窗逐句滚动原文与译文。声音在设备上识别；实时字幕需要 iOS 26 / macOS 26。

【对话 · 实时听译（App）】
跨语言面对面交流：双方自由说话，每句自动转写、翻译，还能朗读出来。声音只在你的设备上识别，不上传；需要 iOS 26 / macOS 26。

【快速翻译（Mac App）】
在任何 App 里选中文字按 ⌃⌥T，或用右键「服务」、直接输入；选不了、复制不了的字就在屏幕上框一块（截图翻译，⌃⌥S）。译文出现在鼠标旁的小面板里，不抢焦点；屏幕上的字在本机识别，截图不保存。快捷键可改，常驻菜单栏、可以关。

【网页双语对照】
Safari 扩展（也支持 Chrome、Firefox）在每段原文下方显示译文，不跳转、不丢阅读位置。

【视频双语字幕】
YouTube、播客与网页视频逐句对齐双语字幕；没有字幕的视频，可以开启 AI 转写字幕。

【文档翻译】
打开 PDF、Word 或图片，逐页原文译文对照阅读。

【读过的句子会变成复习卡】
真正读完的句子按遗忘曲线回来：读 / 听 / 写三档练习，配句子解析与朗读。可选同步，电脑上读、手机上复习。

【引擎你自己选】
填入你自己的 AI 服务密钥，或任何兼容的接口。

【隐私，说清楚】
密钥与设置只存在你的设备上。用自己的密钥时，文字直接发往你选的服务商，不保存。实时字幕与设备内置转写都不录音。我们会发送匿名用量事件（用了哪些功能，不含网页内容），可在设置里关闭。没有广告，完整开源，免费下载。
```

## 国际版 · zh-Hans · promotionalText

```
首次打开改版：先登录，两个语音包下到本机，之后直接用。实时字幕、对话听译、文档翻译、复习卡照旧。
```

---

## 中国版 · zh-Hans · name

```
大肚猴翻译
```

## 中国版 · zh-Hans · subtitle

```
实时字幕、对话听译、网页双语对照
```

## 中国版 · zh-Hans · keywords

```
同声传译,口译,画中画,外刊,阅读,英语,日语,记忆,间隔重复,遗忘曲线,背单词,生词本,语言学习,开源,文档,论文,会议,播客,语音,转写,美剧,DeepSeek,通义千问,Kimi,智谱
```

## 中国版 · zh-Hans · description

```
开会、看视频、读文档 —— 边听边翻，声音只在你的设备上处理；你真正读过的句子，还会变成复习卡回来找你。

【实时字幕（App）】
给设备上正在播放的声音配双语字幕。Mac 上听系统声音，悬浮字幕条盖在任意 App 与全屏视频之上（需 macOS 26 或更新）；iPhone 上在任意 App 里外放视频或播客，画中画小窗逐句滚动原文与译文。声音在设备上识别；实时字幕需要 iOS 26 / macOS 26。

【对话 · 实时听译（App）】
跨语言面对面交流：双方自由说话，每句自动转写、翻译，还能朗读出来。声音只在你的设备上识别，不上传；需要 iOS 26 / macOS 26。

【快速翻译（Mac App）】
在任何 App 里选中文字按 ⌃⌥T，或用右键「服务」、直接输入；选不了、复制不了的字就在屏幕上框一块（截图翻译，⌃⌥S）。译文出现在鼠标旁的小面板里，不抢焦点；屏幕上的字在本机识别，截图不保存。快捷键可改，常驻菜单栏、可以关。

【网页双语对照】
Safari 扩展在每段原文下方即时显示译文，边读边对照，不打断阅读节奏。

【文档翻译】
打开 PDF、Word 或图片，逐页原文译文对照阅读。

【用你自己的大模型 Key】
支持 DeepSeek、智谱 GLM、通义千问、Kimi，也可填写任何兼容 Chat Completions / Messages 格式的接口地址。填好后点「测试连接」，通不通当场就知道。

【读过的，才会变成复习卡】
真正停下来读完的句子会连同来源页面一起存进学习库，按记忆强度安排复习：读 / 听 / 写三档轮换，配句子解析与朗读。

【关于账号与数据】
翻译本身不需要账号：API Key 只保存在本机，翻译请求由你的设备直接发往你选择的服务商，不经过我们的服务器。实时字幕与设备内置转写都不录音；设备内置朗读（离线模型）首次使用时会下载一次模型文件（下载地址由我们的服务器给出，不含任何个人数据；模型目前托管在魔搭 ModelScope 的公开仓库）。App 内提供可选登录，仅用于在你自己的设备之间同步学习进度。无广告、无第三方统计、不收集你的浏览记录。

需自备一个大模型服务的 API Key。免费下载，完整开源，源码与常见问题见支持页面。
```

## 中国版 · zh-Hans · promotionalText

```
首次打开改版：先登录、把语音包下好，之后直接用。实时字幕、对话听译、文档翻译、复习卡照旧。
```

---

## 国际版 · ja · name

```
BelliedMonkey 翻訳
```

## 国际版 · ja · subtitle

```
ライブ字幕・会話通訳・対訳ウェブ
```

## 国际版 · ja · keywords

```
英語,韓国語,中国語,youtube,バイリンガル,二か国語,シャドーイング,リスニング,動画,英語学習,文字起こし,同時通訳,ポッドキャスト,ディクテーション,単語帳,発音,PDF,論文,語学
```

## 国际版 · ja · description

```
会議も動画も書類も —— 聞きながら翻訳。音声は端末の上だけで処理されます。本当に読んだ文は復習カードになって戻ってきます。

【ライブ字幕（アプリ）】
端末で再生中の音声に二言語字幕を付けます。Mac ではシステム音声を聞き取り、どのアプリや全画面動画の上にも字幕バーを表示します（macOS 26 以降）。iPhone では任意のアプリで動画やポッドキャストをスピーカー再生すると、ピクチャ・イン・ピクチャの小窓に原文と訳文が一文ずつ流れます。音声は端末内で認識します。ライブ字幕には iOS 26 / macOS 26 が必要です。

【会話 · リアルタイム通訳（アプリ）】
言葉の壁を越えて対面で話せます。双方が自由に話し、一文ごとに文字起こし・翻訳し、読み上げもできます。音声は端末の中だけで認識され、外に出ません。iOS 26 / macOS 26 が必要です。

【クイック翻訳（Mac App）】
どの App でもテキストを選択して ⌃⌥T を押すか、右クリックの「サービス」、または直接入力。選択できない文字は画面上で範囲を囲みます（⌃⌥S）。訳文はポインタのそばの小さなパネルに表示され、フォーカスを奪いません。画面の文字はこの Mac 上で認識し、スクリーンショットは保存しません。ショートカットは変更可能。メニューバーに常駐し、オフにもできます。

【対訳ウェブページ】
Safari 拡張機能（Chrome・Firefox にも対応）が段落ごとに原文を残し、すぐ下に訳文を表示します。

【動画の二言語字幕】
YouTube・ポッドキャスト・ウェブ動画に文単位の二言語字幕。字幕のない動画には AI 文字起こし字幕を使えます。

【文書翻訳】
PDF・Word・画像を開き、ページごとに原文と訳文を並べて読めます。

【読んだ文が身につく】
実際に読んだ文が忘却曲線に沿った復習カードになります。読む・聞く・書くの練習、文の解説、読み上げ。同期は任意で、パソコンで読んだ文をスマートフォンで復習できます。

【エンジンは自分で選ぶ】
お使いの AI サービスのキー、または互換性のある任意のエンドポイントを設定できます。

【プライバシーを明確に】
キーと設定は端末に保存されます。自分のキーを使うとテキストは選んだ提供元へ直接送られ、保存はしません。ライブ字幕と端末内蔵の文字起こしは録音しません。匿名の利用データ（使った機能のみ、ページ内容は含まず）を送信し、設定でオフにできます。広告なし。アプリ全体がオープンソースで、ダウンロードは無料です。
```

## 国际版 · ja · promotionalText

```
初回起動を刷新：サインインして音声パックを端末にダウンロード、すぐ使えます。リアルタイム字幕・会話の同時通訳・書類翻訳・復習カードはそのまま。
```

---

## 国际版 · ko · name

```
BelliedMonkey 번역
```

## 国际版 · ko · subtitle

```
실시간 자막·대화 통역·대역 웹
```

## 国际版 · ko · keywords

```
영어,일본어,중국어,어학,단어장,망각곡선,간격반복,원서,뉴스,논문,발음,독해,오픈소스,영어공부,외국어,암기,플래시카드,토익,듣기,받아쓰기,PIP,팟캐스트,회의,PDF,동시통역
```

## 国际版 · ko · description

```
회의도 영상도 문서도 — 들으면서 번역. 음성은 이 기기에서만 처리됩니다. 실제로 읽은 문장은 복습 카드로 다시 돌아옵니다.

【실시간 자막（앱）】
기기에서 재생 중인 소리에 이중 언어 자막을 붙입니다. Mac에서는 시스템 오디오를 듣고, 어떤 앱이나 전체 화면 영상 위에도 떠 있는 자막 바를 표시합니다(macOS 26 이상). iPhone에서는 아무 앱에서나 영상이나 팟캐스트를 스피커로 재생하면 PIP 창에 원문과 번역이 문장 단위로 흐릅니다. 음성은 기기 안에서 인식합니다. 실시간 자막은 iOS 26 / macOS 26이 필요합니다.

【대화 · 실시간 통역（앱）】
언어가 달라도 마주 보고 이야기하세요. 양쪽이 자유롭게 말하면 문장마다 받아쓰고 번역하며, 읽어주기도 합니다. 음성은 기기 안에서만 인식되며 밖으로 나가지 않습니다. iOS 26 / macOS 26이 필요합니다.

【빠른 번역(Mac 앱)】
어떤 앱에서든 텍스트를 선택하고 ⌃⌥T를 누르거나, 오른쪽 클릭 「서비스」, 또는 직접 입력하세요. 선택할 수 없는 글자는 화면에서 영역을 드래그합니다(⌃⌥S). 번역은 포인터 옆의 작은 패널에 표시되며 포커스를 빼앗지 않습니다. 화면의 글자는 이 Mac에서 인식하고 스크린샷은 저장하지 않습니다. 단축키는 변경할 수 있고, 메뉴 막대에 상주하며 끌 수 있습니다.

【대역 웹페이지】
Safari 확장 프로그램(Chrome·Firefox도 지원)이 문단마다 원문을 두고 바로 아래에 번역을 표시합니다.

【영상 이중 자막】
YouTube, 팟캐스트, 웹 영상에 문장 단위 이중 자막. 자막이 없는 영상에는 AI 받아쓰기 자막을 켤 수 있습니다.

【문서 번역】
PDF, Word, 이미지를 열어 페이지마다 원문과 번역을 나란히 읽습니다.

【읽은 문장이 남습니다】
실제로 읽은 문장이 망각 곡선에 맞춘 복습 카드가 됩니다. 읽기·듣기·쓰기 연습, 문장 해설, 읽어주기. 동기화는 선택이며, 컴퓨터에서 읽은 문장을 휴대폰에서 복습할 수 있습니다.

【엔진은 직접 고릅니다】
사용 중인 AI 서비스의 키나 호환되는 엔드포인트를 넣으세요.

【프라이버시, 분명하게】
키와 설정은 기기에 저장됩니다. 내 키를 쓰면 텍스트는 고른 제공자에게 곧바로 가고 저장하지 않습니다. 실시간 자막과 기기 내장 받아쓰기는 녹음하지 않습니다. 익명 사용 데이터(어떤 기능을 썼는지만, 페이지 내용 제외)를 보내며 설정에서 끌 수 있습니다. 광고 없음. 앱 전체가 오픈 소스이며 무료로 내려받을 수 있습니다.
```

## 国际版 · ko · promotionalText

```
첫 실행 화면을 새로 만들었습니다: 로그인하고 두 음성 팩을 내려받으면 바로 사용. 실시간 자막, 대화 통역, 문서 번역, 복습 카드는 그대로입니다.
```

---

## 国际版 · zh-Hant · name

```
大肚猴翻譯 BelliedMonkey
```

## 国际版 · zh-Hant · subtitle

```
即時雙語字幕、對話聽譯、網頁對照
```

## 国际版 · zh-Hant · keywords

```
同步口譯,口譯,子母畫面,影片,英文,日文,韓文,學英文,背單字,生字本,遺忘曲線,記憶卡,語言學習,外刊,美劇,youtube,擴充功能,開源,文件,pdf,論文,會議,直播,語音,轉寫
```

## 国际版 · zh-Hant · description

```
開會、看影片、讀文件 —— 邊聽邊翻，聲音只在你的裝置上處理；你真正讀過的句子，還會變成複習卡回來找你。

【即時字幕（App）】
為裝置上正在播放的聲音配上雙語字幕。Mac 上聽系統聲音，懸浮字幕列蓋在任何 App 與全螢幕影片之上（需 macOS 26 或更新版本）；iPhone 上在任何 App 裡外放影片或 Podcast，子母畫面小窗逐句捲動原文與譯文。聲音在裝置上辨識；即時字幕需要 iOS 26 / macOS 26。

【對話 · 即時聽譯（App）】
跨語言面對面溝通：雙方自由說話，每句自動轉寫、翻譯，還能朗讀出來。聲音只在你的裝置上辨識，不上傳；需要 iOS 26 / macOS 26。

【快速翻譯（Mac App）】
在任何 App 裡選取文字按 ⌃⌥T，或用右鍵「服務」、直接輸入；選不了、複製不了的字就在螢幕上框一塊（螢幕截圖翻譯，⌃⌥S）。譯文出現在游標旁的小面板裡，不搶焦點；螢幕上的字在本機辨識，截圖不保存。快速鍵可改，常駐選單列、可以關。

【網頁雙語對照】
Safari 擴充功能（也支援 Chrome、Firefox）在每段原文下方顯示譯文，不跳轉、不弄丟閱讀位置。

【影片雙語字幕】
YouTube、Podcast 與網頁影片逐句對齊雙語字幕；沒有字幕的影片，可以開啟 AI 轉寫字幕。

【文件翻譯】
打開 PDF、Word 或圖片，逐頁原文譯文對照閱讀。

【讀過的句子會變成複習卡】
真正讀完的句子依遺忘曲線回來：讀 / 聽 / 寫三檔練習，配句子解析與朗讀。可選用同步，電腦上讀、手機上複習。

【引擎你自己選】
填入你自己的 AI 服務金鑰，或任何相容的端點。

【隱私，說清楚】
金鑰與設定只存在你的裝置上。用自己的金鑰時，文字直接送往你選的服務商，不保存。即時字幕與裝置內建轉寫都不錄音。我們會傳送匿名使用資料（用了哪些功能，不含網頁內容），可在設定裡關閉。沒有廣告，完整開放原始碼，免費下載。
```

## 国际版 · zh-Hant · promotionalText

```
首次開啟改版：先登入，兩個語音包下到本機，之後直接用。即時字幕、對話聽譯、文件翻譯、複習卡照舊。
```

---

## 国际版 · de-DE · name

```
BelliedMonkey Übersetzer
```

## 国际版 · de-DE · subtitle

```
Live-Untertitel & Dolmetscher
```

## 国际版 · de-DE · keywords

```
vokabeln,karteikarten,englisch,wortschatz,sprachen,gespräch,transkription,pdf,podcast,video,lernen
```

## 国际版 · de-DE · description

```
Meetings, Videos, Dokumente — übersetzt, während du zuhörst, nur auf deinem Gerät verarbeitet; die Sätze, die du wirklich liest, kommen als Wiederholungskarten zurück.

LIVE-UNTERTITEL (APP)
Zweisprachige Untertitel für alles, was dein Gerät gerade abspielt. Auf dem Mac hört die App den Systemton und zeigt eine schwebende Untertitelleiste über jeder App, auch über Vollbildvideos (ab macOS 26). Auf dem iPhone spielst du ein Video oder einen Podcast in einer beliebigen App über den Lautsprecher ab, und ein Bild-in-Bild-Fenster zeigt Original und Übersetzung Satz für Satz. Die Erkennung läuft auf dem Gerät; Live-Untertitel benötigen iOS 26 / macOS 26.

GESPRÄCH · LIVE-DOLMETSCHER (APP)
Unterhalte dich über Sprachgrenzen hinweg. Beide Seiten sprechen frei; jeder Satz wird transkribiert, übersetzt und auf Wunsch vorgelesen. Die Sprache wird auf dem Gerät erkannt, der Ton verlässt es nicht. Benötigt iOS 26 / macOS 26.

SCHNELLÜBERSETZUNG (MAC-APP)
Text in einer beliebigen App auswählen und ⌃⌥T drücken, das Dienste-Menü per Rechtsklick nutzen oder tippen; für nicht auswählbaren Text einen Bereich auf dem Bildschirm aufziehen (⌃⌥S). Die Übersetzung erscheint in einem kleinen Fenster beim Zeiger, ohne den Fokus zu übernehmen. Bildschirmtext wird auf dem Mac erkannt, das Bildschirmfoto wird nicht gespeichert. Kurzbefehle sind anpassbar; die App sitzt in der Menüleiste und lässt sich dort abschalten.

ZWEISPRACHIGE WEBSEITEN
Die Safari-Erweiterung (auch für Chrome und Firefox) lässt jeden Absatz im Original stehen und zeigt die Übersetzung direkt darunter.

DOPPELTE UNTERTITEL BEI VIDEOS
YouTube, Podcasts und Webvideos bekommen satzweise zugeordnete zweisprachige Untertitel. Keine Untertitel vorhanden? Schalte KI-Transkript-Untertitel ein.

DOKUMENTÜBERSETZUNG
Öffne ein PDF, eine Word-Datei oder ein Bild und lies Seite für Seite Original und Übersetzung nebeneinander.

GELESENES BLEIBT
Sätze, die du wirklich gelesen hast, werden zu Wiederholungskarten nach der Vergessenskurve: Lese-, Hör- und Schreibübungen, Satzerklärungen und Vorlesen. Die Synchronisierung ist optional.

DEINE ENGINE, DEINE WAHL
Trage den Schlüssel deines eigenen KI-Dienstes oder einen kompatiblen Endpunkt ein.

DATENSCHUTZ, KLAR GESAGT
Schlüssel und Einstellungen bleiben auf deinem Gerät. Mit eigenem Schlüssel geht der Text direkt an den gewählten Anbieter und wird nicht gespeichert. Live-Untertitel und geräteinterne Transkription nehmen nichts auf. Wir senden anonyme Nutzungsdaten (welche Funktionen, nie Seiteninhalte), abschaltbar in den Einstellungen. Keine Werbung. Die gesamte App ist quelloffen und kostenlos herunterzuladen.
```

## 国际版 · de-DE · promotionalText

```
Neuer Erststart: anmelden, die zwei Sprachpakete laden, fertig. Live-Untertitel, Gesprächsdolmetscher, Dokumente und Wiederholungskarten bleiben.
```

---

## 国际版 · fr-FR · name

```
BelliedMonkey Traducteur
```

## 国际版 · fr-FR · subtitle

```
Sous-titres live et interprète
```

## 国际版 · fr-FR · keywords

```
traduction,vocabulaire,fiches,révision,langues,anglais,conversation,transcription,pdf,podcast
```

## 国际版 · fr-FR · description

```
Réunions, vidéos, documents — traduits pendant que vous écoutez, traités uniquement sur votre appareil ; les phrases que vous lisez vraiment reviennent en fiches de révision.

SOUS-TITRES EN DIRECT (APP)
Des sous-titres bilingues pour tout ce que votre appareil diffuse. Sur Mac, l'app écoute le son du système et affiche une barre de sous-titres flottante au-dessus de n'importe quelle app, même en vidéo plein écran (macOS 26 ou ultérieur). Sur iPhone, lancez une vidéo ou un podcast sur le haut-parleur dans n'importe quelle app : une fenêtre en image dans l'image fait défiler l'original et la traduction, phrase par phrase. La reconnaissance se fait sur l'appareil ; les sous-titres en direct nécessitent iOS 26 / macOS 26.

CONVERSATION · INTERPRÈTE EN DIRECT (APP)
Parlez par-delà la barrière de la langue. Chacun parle librement ; chaque phrase est transcrite, traduite et peut être lue à voix haute. La parole est reconnue sur l'appareil, le son ne le quitte jamais. Nécessite iOS 26 / macOS 26.

TRADUCTION RAPIDE (APP MAC)
Sélectionnez du texte dans n’importe quelle app et appuyez sur ⌃⌥T, utilisez le menu Services du clic droit, ou saisissez ; pour du texte non sélectionnable, tracez un cadre à l’écran (⌃⌥S). La traduction s’affiche dans un petit panneau près du pointeur, sans prendre le focus. Le texte à l’écran est reconnu sur votre Mac et la capture n’est pas enregistrée. Raccourcis personnalisables ; l’app reste dans la barre des menus et peut être désactivée.

PAGES WEB BILINGUES
L'extension Safari (aussi pour Chrome et Firefox) garde chaque paragraphe d'origine avec la traduction juste en dessous.

SOUS-TITRES DOUBLES POUR LES VIDÉOS
YouTube, podcasts et vidéos web reçoivent des sous-titres bilingues alignés phrase à phrase. Pas de sous-titres ? Activez les sous-titres par transcription IA.

TRADUCTION DE DOCUMENTS
Ouvrez un PDF, un fichier Word ou une image et lisez page par page l'original et la traduction côte à côte.

CE QUE VOUS LISEZ RESTE
Les phrases vraiment lues deviennent des cartes de révision selon la courbe de l'oubli : lecture, écoute, écriture, explications de phrase et lecture à voix haute. Synchronisation facultative.

VOTRE MOTEUR, VOTRE CHOIX
Renseignez la clé de votre propre service d'IA ou un endpoint compatible.

LA CONFIDENTIALITÉ, CLAIREMENT
Vos clés et réglages restent sur votre appareil. Avec votre clé, le texte va directement au fournisseur choisi et n'est pas conservé. Les sous-titres en direct et la transcription intégrée n'enregistrent rien. Nous envoyons des données d'usage anonymes (quelles fonctions, jamais le contenu des pages), désactivables dans les réglages. Aucune publicité. L'app est open source et gratuite à télécharger.
```

## 国际版 · fr-FR · promotionalText

```
Nouveau premier lancement : connexion, téléchargement des deux packs vocaux, c'est prêt. Sous-titres en direct, interprétation, documents et fiches restent.
```

---

## 国际版 · es-ES · name

```
BelliedMonkey Traductor
```

## 国际版 · es-ES · subtitle

```
Subtítulos en vivo y diálogos
```

## 国际版 · es-ES · keywords

```
traducción,vocabulario,tarjetas,repaso,idiomas,inglés,intérprete,transcripción,conversación,pdf
```

## 国际版 · es-ES · description

```
Reuniones, vídeos, documentos — traducidos mientras escuchas, procesados solo en tu dispositivo; las frases que de verdad lees vuelven como tarjetas de repaso.

SUBTÍTULOS EN VIVO (APP)
Subtítulos bilingües para todo lo que suena en tu dispositivo. En Mac, la app escucha el audio del sistema y muestra una barra de subtítulos flotante sobre cualquier app, incluso con vídeo a pantalla completa (macOS 26 o posterior). En iPhone, reproduce un vídeo o pódcast por el altavoz en cualquier app y una ventana de imagen en imagen muestra original y traducción, frase a frase. El reconocimiento se hace en el dispositivo; los subtítulos en directo requieren iOS 26 / macOS 26.

CONVERSACIÓN · INTÉRPRETE EN VIVO (APP)
Habla por encima de la barrera del idioma. Las dos partes hablan con libertad; cada frase se transcribe, se traduce y se puede leer en voz alta. La voz se reconoce en el dispositivo y el audio nunca sale de él. Requiere iOS 26 / macOS 26.

TRADUCCIÓN RÁPIDA (APP PARA MAC)
Selecciona texto en cualquier app y pulsa ⌃⌥T, usa el menú Servicios del clic derecho o escribe; para texto que no se puede seleccionar, dibuja un recuadro en la pantalla (⌃⌥S). La traducción aparece en un pequeño panel junto al puntero sin quitar el foco. El texto de la pantalla se reconoce en tu Mac y la captura no se guarda. Los atajos son configurables; la app vive en la barra de menús y se puede desactivar.

PÁGINAS WEB BILINGÜES
La extensión de Safari (también para Chrome y Firefox) conserva cada párrafo original con la traducción justo debajo.

SUBTÍTULOS DOBLES EN VÍDEO
YouTube, pódcast y vídeo web reciben subtítulos bilingües alineados frase a frase. ¿Sin subtítulos? Activa los subtítulos por transcripción con IA.

TRADUCCIÓN DE DOCUMENTOS
Abre un PDF, un archivo de Word o una imagen y lee página a página el original y la traducción lado a lado.

LO QUE LEES SE QUEDA
Las frases que lees de verdad se convierten en tarjetas de repaso según la curva del olvido: lectura, escucha, escritura, notas de frase y lectura en voz alta. Sincronización opcional.

TU MOTOR, TU ELECCIÓN
Introduce la clave de tu propio servicio de IA o un endpoint compatible.

PRIVACIDAD, SIN RODEOS
Tus claves y ajustes se quedan en tu dispositivo. Con tu clave, el texto va directo al proveedor que elegiste y no se guarda. Los subtítulos en vivo y la transcripción integrada no graban nada. Enviamos datos de uso anónimos (qué funciones, nunca el contenido de las páginas), desactivables en Ajustes. Sin anuncios. Toda la app es de código abierto y se descarga gratis.
```

## 国际版 · es-ES · promotionalText

```
Nuevo primer arranque: inicia sesión, se descargan los dos paquetes de voz y listo. Subtítulos en directo, interpretación, documentos y tarjetas siguen.
```

---

## 国际版 · es-MX · name

```
BelliedMonkey Traductor
```

## 国际版 · es-MX · subtitle

```
Subtítulos dobles y lectura
```

## 国际版 · es-MX · keywords

```
byok,api,keys,open,source,privacy,local,offline,parallel,side,webpage,browser,word,docx,ocr,text
```

## 国际版 · es-MX · description

```
Reuniones, videos, documentos — traducidos mientras escuchas, procesados solo en tu dispositivo; las frases que realmente lees regresan como tarjetas de repaso.

SUBTÍTULOS EN VIVO (APP)
Subtítulos bilingües para todo lo que suena en tu dispositivo. En Mac, la app escucha el audio del sistema y muestra una barra de subtítulos flotante sobre cualquier app, incluso en video a pantalla completa (macOS 26 o posterior). En iPhone, reproduce un video o podcast por el altavoz en cualquier app y una ventana de imagen en imagen muestra original y traducción, frase por frase. El reconocimiento se hace en el dispositivo; los subtítulos en vivo requieren iOS 26 / macOS 26.

CONVERSACIÓN · INTÉRPRETE EN VIVO (APP)
Conversa más allá de la barrera del idioma. Ambas partes hablan libremente; cada frase se transcribe, se traduce y se puede leer en voz alta. La voz se reconoce en el dispositivo y el audio nunca sale de él. Requiere iOS 26 / macOS 26.

TRADUCCIÓN RÁPIDA (APP PARA MAC)
Selecciona texto en cualquier app y presiona ⌃⌥T, usa el menú Servicios del clic derecho o escribe; para texto que no se puede seleccionar, dibuja un recuadro en la pantalla (⌃⌥S). La traducción aparece en un panel pequeño junto al puntero sin quitar el foco. El texto en pantalla se reconoce en tu Mac y la captura no se guarda. Los atajos se pueden cambiar; la app vive en la barra de menús y se puede desactivar.

PÁGINAS WEB BILINGÜES
La extensión de Safari (también para Chrome y Firefox) conserva cada párrafo original con la traducción justo debajo, sin cambiar de pestaña ni perder tu lugar.

SUBTÍTULOS DOBLES EN VIDEO
YouTube, podcasts y video web obtienen subtítulos bilingües alineados frase por frase. ¿Sin subtítulos? Activa los subtítulos por transcripción con IA.

TRADUCCIÓN DE DOCUMENTOS
Abre un PDF, un archivo de Word o una imagen y lee página por página el original y la traducción lado a lado.

LO QUE LEES SE QUEDA
Las frases que realmente lees se convierten en tarjetas de repaso según la curva del olvido: lectura, escucha, escritura, notas de frase y lectura en voz alta. Sincronización opcional para repasar en tu teléfono lo que leíste en tu computadora.

TU MOTOR, TU ELECCIÓN
Agrega la clave de tu propio servicio de IA o cualquier endpoint compatible.

PRIVACIDAD, CLARA
Tus claves y ajustes permanecen en tu dispositivo. Con tu propia clave, el texto va directo al proveedor que elegiste y no se guarda. Los subtítulos en vivo y la transcripción en el dispositivo no graban audio. Enviamos datos de uso anónimos (qué funciones se usan, nunca el contenido de las páginas), desactivables en Ajustes. Sin anuncios. Toda la app es de código abierto y gratuita para descargar.
```

## 国际版 · es-MX · promotionalText

```
Nuevo primer inicio: inicia sesión, se descargan los dos paquetes de voz y listo. Subtítulos en vivo, interpretación, documentos y tarjetas siguen aquí.
```

---

## 国际版 · ru · name

```
BelliedMonkey Переводчик
```

## 国际版 · ru · subtitle

```
Живые субтитры и разговор
```

## 国际版 · ru · keywords

```
словарь,карточки,повторение,языки,английский,память,запоминание,устный,транскрипция,pdf,подкаст
```

## 国际版 · ru · description

```
Совещания, видео, документы — перевод по ходу прослушивания, обработка только на вашем устройстве; прочитанные предложения возвращаются карточками для повторения.

ЖИВЫЕ СУБТИТРЫ (ПРИЛОЖЕНИЕ)
Двуязычные субтитры для всего, что звучит на вашем устройстве. На Mac приложение слушает системный звук и показывает плавающую строку субтитров поверх любого приложения, даже полноэкранного видео (macOS 26 или новее). На iPhone включите видео или подкаст через динамик в любом приложении — окно «картинка в картинке» покажет оригинал и перевод по фразам. Распознавание идёт на устройстве; живым субтитрам нужны iOS 26 / macOS 26.

РАЗГОВОР · ЖИВОЙ ПЕРЕВОДЧИК (ПРИЛОЖЕНИЕ)
Общайтесь, несмотря на языковой барьер. Обе стороны говорят свободно; каждая фраза расшифровывается, переводится и может быть озвучена. Речь распознаётся на устройстве, звук его не покидает. Требуются iOS 26 / macOS 26.

БЫСТРЫЙ ПЕРЕВОД (ПРИЛОЖЕНИЕ ДЛЯ MAC)
Выделите текст в любом приложении и нажмите ⌃⌥T, используйте меню «Службы» по правому клику или введите текст; если текст нельзя выделить, обведите область на экране (⌃⌥S). Перевод появляется в небольшой панели рядом с указателем и не забирает фокус. Текст с экрана распознаётся на вашем Mac, снимок не сохраняется. Сочетания клавиш настраиваются; приложение живёт в строке меню, его можно отключить.

ДВУЯЗЫЧНЫЕ СТРАНИЦЫ
Расширение Safari (а также для Chrome и Firefox) сохраняет каждый абзац оригинала и показывает перевод прямо под ним.

ДВОЙНЫЕ СУБТИТРЫ К ВИДЕО
YouTube, подкасты и веб-видео получают двуязычные субтитры с пофразовым соответствием. Нет субтитров — включите ИИ-расшифровку.

ПЕРЕВОД ДОКУМЕНТОВ
Откройте PDF, файл Word или изображение и читайте постранично оригинал и перевод рядом.

ПРОЧИТАННОЕ ОСТАЁТСЯ
Действительно прочитанные фразы становятся карточками по кривой забывания: чтение, аудирование, письмо, разборы предложений и озвучивание. Синхронизация — по желанию.

ВАШ ДВИЖОК, ВАШ ВЫБОР
Укажите ключ своего ИИ-сервиса или совместимую конечную точку.

ПРИВАТНОСТЬ БЕЗ НЕДОМОЛВОК
Ключи и настройки хранятся на устройстве. Со своим ключом текст идёт напрямую выбранному поставщику и не сохраняется. Живые субтитры и встроенная расшифровка ничего не записывают. Мы отправляем анонимные данные об использовании (какие функции, никогда не содержимое страниц), их можно отключить в настройках. Без рекламы. Всё приложение с открытым исходным кодом и скачивается бесплатно.
```

## 国际版 · ru · promotionalText

```
Новый первый запуск: вход, загрузка двух голосовых пакетов — и всё готово. Субтитры, перевод разговоров, документы и карточки на месте.
```

---

## 国际版 · pt-BR · name

```
BelliedMonkey Tradutor
```

## 国际版 · pt-BR · subtitle

```
Legendas ao vivo e intérprete
```

## 国际版 · pt-BR · keywords

```
tradução,vocabulário,flashcards,revisão,idiomas,inglês,memória,conversa,transcrição,pdf,podcast
```

## 国际版 · pt-BR · description

```
Reuniões, vídeos, documentos — traduzidos enquanto você ouve, processados apenas no seu aparelho; as frases que você realmente lê voltam como cartões de revisão.

LEGENDAS AO VIVO (APP)
Legendas bilíngues para tudo o que toca no seu aparelho. No Mac, o app ouve o áudio do sistema e mostra uma barra de legendas flutuante sobre qualquer app, até em vídeo em tela cheia (macOS 26 ou posterior). No iPhone, toque um vídeo ou podcast pelo alto-falante em qualquer app e uma janela picture-in-picture mostra original e tradução, frase a frase. O reconhecimento acontece no aparelho; as legendas ao vivo exigem iOS 26 / macOS 26.

CONVERSA · INTÉRPRETE AO VIVO (APP)
Converse apesar da barreira do idioma. Os dois lados falam livremente; cada frase é transcrita, traduzida e pode ser lida em voz alta. A fala é reconhecida no aparelho e o áudio nunca sai dele. Exige iOS 26 / macOS 26.

TRADUÇÃO RÁPIDA (APP PARA MAC)
Selecione um texto em qualquer app e pressione ⌃⌥T, use o menu Serviços do clique direito ou digite; para texto que não dá para selecionar, arraste um quadro na tela (⌃⌥S). A tradução aparece em um pequeno painel ao lado do ponteiro, sem tirar o foco. O texto da tela é reconhecido no seu Mac e a captura não é salva. Atalhos configuráveis; o app fica na barra de menus e pode ser desativado.

PÁGINAS WEB BILÍNGUES
A extensão do Safari (também para Chrome e Firefox) mantém cada parágrafo original com a tradução logo abaixo.

LEGENDAS DUPLAS EM VÍDEO
YouTube, podcasts e vídeos da web ganham legendas bilíngues alinhadas frase a frase. Sem legendas? Ative as legendas por transcrição com IA.

TRADUÇÃO DE DOCUMENTOS
Abra um PDF, um arquivo do Word ou uma imagem e leia página a página o original e a tradução lado a lado.

O QUE VOCÊ LÊ FICA
As frases que você realmente leu viram cartões de revisão pela curva do esquecimento: leitura, escuta, escrita, notas de frase e leitura em voz alta. Sincronização opcional.

SEU MOTOR, SUA ESCOLHA
Coloque a chave do seu próprio serviço de IA ou um endpoint compatível.

PRIVACIDADE, SEM RODEIOS
Suas chaves e ajustes ficam no aparelho. Com a sua chave, o texto vai direto para o provedor escolhido e não é armazenado. As legendas ao vivo e a transcrição integrada não gravam nada. Enviamos dados de uso anônimos (quais recursos, nunca o conteúdo das páginas), desligáveis nos Ajustes. Sem anúncios. O app inteiro é de código aberto e gratuito para baixar.
```

## 国际版 · pt-BR · promotionalText

```
Nova primeira abertura: entrar, baixar os dois pacotes de voz e pronto. Legendas ao vivo, interpretação, documentos e cartões continuam.
```

---

## 国际版 · ar-SA · name

```
BelliedMonkey مترجم
```

## 国际版 · ar-SA · subtitle

```
ترجمة مباشرة ومترجم فوري
```

## 国际版 · ar-SA · keywords

```
مفردات,بطاقات,مراجعة,لغات,إنجليزي,قراءة,ذاكرة,تكرار,مفتوح المصدر,أخبار,تعلم,محادثة,PDF,بودكاست
```

## 国际版 · ar-SA · description

```
اجتماعات وفيديو ومستندات — تُترجَم أثناء الاستماع، وتُعالَج على جهازك وحده؛ والجمل التي تقرأها فعلًا تعود إليك كبطاقات مراجعة.

ترجمة مباشرة (التطبيق)
ترجمة ثنائية اللغة لكل ما يُشغَّل على جهازك. على Mac يستمع التطبيق إلى صوت النظام ويعرض شريط ترجمة عائمًا فوق أي تطبيق، حتى فوق الفيديو بملء الشاشة (macOS 26 أو أحدث). وعلى iPhone شغّل فيديو أو بودكاست عبر مكبّر الصوت في أي تطبيق، فتعرض نافذة صورة داخل صورة النص الأصلي والترجمة جملةً بجملة. يتم التعرّف على الكلام داخل الجهاز؛ وتحتاج الترجمة المباشرة إلى iOS 26 / macOS 26.

محادثة · مترجم فوري (التطبيق)
تحدّث رغم اختلاف اللغة. يتكلم الطرفان بحرية، وتُفرَّغ كل جملة وتُترجَم ويمكن قراءتها بصوت مسموع. يُتعرَّف على الكلام داخل الجهاز فلا يخرج الصوت منه. يتطلب iOS 26 / macOS 26.

الترجمة السريعة (تطبيق Mac)
حدّد نصًا في أي تطبيق واضغط ⌃⌥T، أو استخدم قائمة «الخدمات» بالنقر بالزر الأيمن، أو اكتب؛ وللنص الذي لا يمكن تحديده ارسم إطارًا على الشاشة (⌃⌥S). تظهر الترجمة في لوحة صغيرة بجوار المؤشر دون أن تأخذ التركيز. يُتعرَّف على نص الشاشة على جهاز Mac ولا تُحفظ لقطة الشاشة. الاختصارات قابلة للتعديل، ويبقى التطبيق في شريط القوائم ويمكن إيقافه.

صفحات ويب بلغتين
تُبقي إضافة Safari (وكذلك Chrome وFirefox) كل فقرة بنصها الأصلي وتعرض الترجمة أسفلها مباشرةً.

ترجمة مزدوجة للفيديو
يحصل YouTube والبودكاست وفيديو الويب على ترجمة ثنائية مطابقة جملةً بجملة. لا توجد ترجمة؟ فعّل الترجمة المولَّدة بالتفريغ الصوتي بالذكاء الاصطناعي.

ترجمة المستندات
افتح ملف PDF أو Word أو صورة واقرأ صفحةً بصفحة النص الأصلي والترجمة جنبًا إلى جنب.

ما تقرأه يبقى معك
تتحول الجُمل التي قرأتها فعلاً إلى بطاقات مراجعة وفق منحنى النسيان: قراءة واستماع وكتابة، مع شرح الجُمل والقراءة الصوتية. المزامنة اختيارية.

محرّكك واختيارك
أدخل مفتاح خدمة الذكاء الاصطناعي الخاصة بك أو أي نقطة نهاية متوافقة.

الخصوصية بوضوح
تبقى مفاتيحك وإعداداتك على جهازك. مع مفتاحك يذهب النص مباشرةً إلى المزوّد الذي اخترته ولا يُحفَظ. الترجمة المباشرة والتفريغ المدمج لا يسجّلان شيئًا. نرسل بيانات استخدام مجهولة (أي الميزات فقط، لا محتوى الصفحات) ويمكن إيقافها من الإعدادات. بلا إعلانات. التطبيق كله مفتوح المصدر وتنزيله مجاني.
```

## 国际版 · ar-SA · promotionalText

```
تشغيل أول مُعاد تصميمه: سجّل الدخول، تُنزَّل حزمتا الصوت، ثم تبدأ. الترجمة الفورية والمحادثات والمستندات وبطاقات المراجعة كما هي.
```

---

## 国际版 · it · name

```
BelliedMonkey Traduttore
```

## 国际版 · it · subtitle

```
Sottotitoli live e interprete
```

## 国际版 · it · keywords

```
inglese,tradurre,vocaboli,ripasso,video,imparare,flashcard,podcast,conversazione,trascrizione,pdf
```

## 国际版 · it · description

```
Riunioni, video, documenti — tradotti mentre ascolti, elaborati solo sul tuo dispositivo; le frasi che leggi davvero tornano come schede di ripasso.

SOTTOTITOLI LIVE (APP)
Sottotitoli bilingui per tutto ciò che il tuo dispositivo sta riproducendo. Su Mac l'app ascolta l'audio di sistema e mostra una barra di sottotitoli fluttuante sopra qualsiasi app, anche sui video a schermo intero (macOS 26 o successivo). Su iPhone riproduci un video o un podcast dall'altoparlante in qualsiasi app e una finestra picture-in-picture mostra originale e traduzione, frase per frase. Il riconoscimento avviene sul dispositivo; i sottotitoli dal vivo richiedono iOS 26 / macOS 26.

CONVERSAZIONE · INTERPRETE LIVE (APP)
Parla oltre la barriera della lingua. Entrambi parlano liberamente; ogni frase viene trascritta, tradotta e può essere letta ad alta voce. La voce viene riconosciuta sul dispositivo e l'audio non lo lascia mai. Richiede iOS 26 / macOS 26.

TRADUZIONE RAPIDA (APP PER MAC)
Seleziona del testo in qualsiasi app e premi ⌃⌥T, usa il menu Servizi del clic destro oppure scrivi; per il testo non selezionabile, traccia un riquadro sullo schermo (⌃⌥S). La traduzione compare in un piccolo pannello accanto al puntatore senza togliere il focus. Il testo sullo schermo viene riconosciuto sul Mac e lo screenshot non viene salvato. Scorciatoie configurabili; l’app resta nella barra dei menu e si può disattivare.

PAGINE WEB BILINGUI
L'estensione per Safari (anche per Chrome e Firefox) mantiene ogni paragrafo originale con la traduzione subito sotto.

SOTTOTITOLI DOPPI PER I VIDEO
YouTube, podcast e video sul web ottengono sottotitoli bilingui allineati frase per frase. Niente sottotitoli? Attiva quelli trascritti dall'IA.

TRADUZIONE DI DOCUMENTI
Apri un PDF, un file Word o un'immagine e leggi pagina per pagina originale e traduzione affiancati.

LEGGI E TI RESTA
Le frasi che hai davvero letto diventano carte di ripasso sulla curva dell'oblio: lettura, ascolto, scrittura, note sulla frase e lettura ad alta voce. Sincronizzazione facoltativa.

IL TUO MOTORE, LA TUA SCELTA
Inserisci la chiave del tuo servizio di IA o un endpoint compatibile.

PRIVACY, DETTA CHIARA
Chiavi e impostazioni restano sul tuo dispositivo. Con la tua chiave il testo va direttamente al fornitore scelto e non viene conservato. I sottotitoli live e la trascrizione sul dispositivo non registrano nulla. Inviamo dati d'uso anonimi (quali funzioni, mai il contenuto delle pagine), disattivabili nelle impostazioni. Nessuna pubblicità. Tutta l'app è open source e si scarica gratis.
```

## 国际版 · it · promotionalText

```
Nuovo primo avvio: accedi, scarica i due pacchetti vocali e sei pronto. Sottotitoli in diretta, interpretariato, documenti e schede restano.
```

---

## 国际版 · tr · name

```
BelliedMonkey Çeviri
```

## 国际版 · tr · subtitle

```
Canlı altyazı ve tercüman
```

## 国际版 · tr · keywords

```
İngilizce,kelime,tekrar,okuma,ezber,sözlük,yabancı,video,podcast,öğrenme,sohbet,transkript,pdf
```

## 国际版 · tr · description

```
Toplantılar, videolar, belgeler — dinlerken çevrilir, yalnızca cihazında işlenir; gerçekten okuduğun cümleler tekrar kartı olarak geri gelir.

CANLI ALTYAZI (UYGULAMA)
Cihazında çalan her şey için iki dilli altyazı. Mac'te uygulama sistem sesini dinler ve her uygulamanın, hatta tam ekran videonun üstünde duran yüzen bir altyazı çubuğu gösterir (macOS 26 veya sonrası). iPhone'da herhangi bir uygulamada videoyu ya da podcast'i hoparlörden çal; resim içinde resim penceresi özgün metni ve çeviriyi cümle cümle gösterir. Tanıma cihazda yapılır; Canlı Altyazı iOS 26 / macOS 26 gerektirir.

SOHBET · CANLI TERCÜMAN (UYGULAMA)
Dil engelini aşarak yüz yüze konuş. İki taraf da serbestçe konuşur; her cümle yazıya dökülür, çevrilir ve sesli okunabilir. Konuşma cihazda tanınır, ses cihazından çıkmaz. iOS 26 / macOS 26 gerektirir.

HIZLI ÇEVİRİ (MAC UYGULAMASI)
Herhangi bir uygulamada metni seçip ⌃⌥T’ye basın, sağ tık Servisler menüsünü kullanın veya yazın; seçilemeyen metinler için ekranda bir alan çizin (⌃⌥S). Çeviri, odağı almadan imlecin yanındaki küçük bir panelde görünür. Ekrandaki metin Mac’inizde tanınır, ekran görüntüsü kaydedilmez. Kısayollar değiştirilebilir; uygulama menü çubuğunda durur ve kapatılabilir.

İKİ DİLLİ WEB SAYFALARI
Safari eklentisi (Chrome ve Firefox için de var) her paragrafın özgün metnini korur, çevirisini hemen altında gösterir.

VİDEOLARDA ÇİFT ALTYAZI
YouTube, podcast'ler ve web videoları cümle cümle eşleşen iki dilli altyazı alır. Altyazı yok mu? Yapay zekâ transkripsiyonlu altyazıyı aç.

BELGE ÇEVİRİSİ
Bir PDF, Word dosyası ya da görsel aç; özgün metni ve çeviriyi sayfa sayfa yan yana oku.

OKU, AKLINDA KALSIN
Gerçekten okuduğun cümleler unutma eğrisine göre tekrar kartlarına dönüşür: okuma, dinleme, yazma, cümle açıklamaları ve sesli okuma. Eşitleme isteğe bağlıdır.

MOTORU SEN SEÇ
Kendi yapay zekâ servisinin anahtarını ya da uyumlu bir uç noktayı gir.

GİZLİLİK, AÇIKÇA
Anahtarların ve ayarların cihazında kalır. Kendi anahtarınla metin doğrudan seçtiğin sağlayıcıya gider ve saklanmaz. Canlı altyazı ve cihaz içi transkripsiyon hiçbir şey kaydetmez. Anonim kullanım verisi (hangi özellikler, asla sayfa içeriği) göndeririz; ayarlardan kapatabilirsin. Reklam yok. Uygulamanın tamamı açık kaynaktır ve ücretsiz indirilir.
```

## 国际版 · tr · promotionalText

```
İlk açılış yenilendi: giriş yap, iki ses paketi indirilsin, hazırsın. Canlı altyazı, sohbet çevirisi, belgeler ve tekrar kartları yerinde.
```

---

## 国际版 · vi · name

```
BelliedMonkey Dịch
```

## 国际版 · vi · subtitle

```
Phụ đề trực tiếp và phiên dịch
```

## 国际版 · vi · keywords

```
tiếng Anh,ngoại ngữ,từ vựng,ôn tập,đọc,ghi nhớ,video,học,podcast,luyện nghe,hội thoại,chép lời,pdf
```

## 国际版 · vi · description

```
Cuộc họp, video, tài liệu — dịch ngay khi bạn nghe, chỉ xử lý trên thiết bị của bạn; những câu bạn thật sự đọc sẽ trở lại thành thẻ ôn tập.

PHỤ ĐỀ TRỰC TIẾP (ỨNG DỤNG)
Phụ đề song ngữ cho mọi thứ đang phát trên thiết bị. Trên Mac, ứng dụng nghe âm thanh hệ thống và hiện một thanh phụ đề nổi trên mọi ứng dụng, kể cả video toàn màn hình (macOS 26 trở lên). Trên iPhone, phát video hoặc podcast qua loa ngoài trong bất kỳ ứng dụng nào, cửa sổ hình trong hình sẽ chạy bản gốc và bản dịch theo từng câu. Nhận dạng diễn ra ngay trên thiết bị; Phụ đề trực tiếp cần iOS 26 / macOS 26.

HỘI THOẠI · PHIÊN DỊCH TRỰC TIẾP (ỨNG DỤNG)
Trò chuyện vượt rào cản ngôn ngữ. Hai bên nói tự do; mỗi câu được chép lời, dịch và có thể đọc thành tiếng. Giọng nói được nhận dạng ngay trên thiết bị, âm thanh không rời khỏi máy. Cần iOS 26 / macOS 26.

DỊCH NHANH (ỨNG DỤNG MAC)
Chọn văn bản trong bất kỳ ứng dụng nào rồi nhấn ⌃⌥T, dùng menu Dịch vụ khi nhấp chuột phải, hoặc gõ trực tiếp; với chữ không chọn được, hãy kéo một khung trên màn hình (⌃⌥S). Bản dịch hiện trong một bảng nhỏ cạnh con trỏ và không chiếm tiêu điểm. Chữ trên màn hình được nhận dạng ngay trên máy Mac, ảnh chụp không được lưu. Phím tắt có thể đổi; ứng dụng nằm trên thanh menu và có thể tắt.

TRANG WEB SONG NGỮ
Tiện ích Safari (có cả cho Chrome và Firefox) giữ nguyên từng đoạn gốc và hiện bản dịch ngay bên dưới.

PHỤ ĐỀ KÉP CHO VIDEO
YouTube, podcast và video trên web có phụ đề song ngữ khớp theo từng câu. Không có phụ đề? Bật phụ đề chép lời bằng AI.

DỊCH TÀI LIỆU
Mở PDF, tệp Word hoặc hình ảnh và đọc từng trang bản gốc cạnh bản dịch.

ĐỌC XONG LÀ NHỚ
Những câu bạn thực sự đã đọc thành thẻ ôn tập theo đường cong quên: đọc, nghe, viết, ghi chú câu và đọc thành tiếng. Đồng bộ là tùy chọn.

TỰ CHỌN CỖ MÁY DỊCH
Điền khóa dịch vụ AI của riêng bạn hoặc một điểm cuối tương thích.

QUYỀN RIÊNG TƯ, NÓI RÕ RÀNG
Khóa và cài đặt ở lại trên thiết bị. Dùng khóa của bạn thì văn bản đi thẳng tới nhà cung cấp bạn chọn và không được lưu. Phụ đề trực tiếp và chép lời trên thiết bị không ghi âm. Chúng tôi gửi dữ liệu sử dụng ẩn danh (tính năng nào được dùng, không bao giờ là nội dung trang), có thể tắt trong Cài đặt. Không quảng cáo. Toàn bộ ứng dụng là mã nguồn mở và tải về miễn phí.
```

## 国际版 · vi · promotionalText

```
Khởi động lại lần đầu: đăng nhập, hai gói giọng nói được tải về máy, thế là xong. Phụ đề trực tiếp, phiên dịch, tài liệu và thẻ ôn tập vẫn còn nguyên.
```

---

## 国际版 · pl · name

```
BelliedMonkey Tłumacz
```

## 国际版 · pl · subtitle

```
Napisy na żywo i tłumacz mowy
```

## 国际版 · pl · keywords

```
angielski,języki,słówka,powtórki,czytanie,pamięć,fiszki,nauka,podcast,rozmowa,transkrypcja,pdf
```

## 国际版 · pl · description

```
Spotkania, filmy, dokumenty — tłumaczone w trakcie słuchania, przetwarzane tylko na Twoim urządzeniu; zdania, które naprawdę czytasz, wracają jako fiszki do powtórek.

NAPISY NA ŻYWO (APLIKACJA)
Dwujęzyczne napisy do wszystkiego, co gra na Twoim urządzeniu. Na Macu aplikacja słucha dźwięku systemowego i pokazuje pływający pasek napisów nad każdą aplikacją, także nad filmem na pełnym ekranie (macOS 26 lub nowszy). Na iPhonie odtwórz film lub podcast przez głośnik w dowolnej aplikacji, a okno obraz w obrazie pokaże oryginał i tłumaczenie zdanie po zdaniu. Rozpoznawanie odbywa się na urządzeniu; napisy na żywo wymagają iOS 26 / macOS 26.

ROZMOWA · TŁUMACZ NA ŻYWO (APLIKACJA)
Rozmawiaj ponad barierą językową. Obie strony mówią swobodnie; każde zdanie jest spisywane, tłumaczone i może zostać odczytane na głos. Mowa jest rozpoznawana na urządzeniu, dźwięk go nie opuszcza. Wymaga iOS 26 / macOS 26.

SZYBKIE TŁUMACZENIE (APLIKACJA NA MACA)
Zaznacz tekst w dowolnej aplikacji i naciśnij ⌃⌥T, użyj menu Usługi pod prawym przyciskiem albo wpisz tekst; gdy tekstu nie da się zaznaczyć, zaznacz obszar na ekranie (⌃⌥S). Tłumaczenie pojawia się w małym panelu obok wskaźnika i nie przejmuje fokusu. Tekst z ekranu jest rozpoznawany na Macu, a zrzut nie jest zapisywany. Skróty można zmieniać; aplikacja działa w pasku menu i można ją wyłączyć.

DWUJĘZYCZNE STRONY
Rozszerzenie Safari (także dla Chrome i Firefox) zostawia każdy akapit w oryginale, a tłumaczenie pokazuje tuż pod nim.

PODWÓJNE NAPISY DO FILMÓW
YouTube, podcasty i filmy w sieci dostają dwujęzyczne napisy dopasowane zdanie po zdaniu. Brak napisów? Włącz napisy z transkrypcji AI.

TŁUMACZENIE DOKUMENTÓW
Otwórz PDF, plik Word lub obraz i czytaj strona po stronie oryginał obok tłumaczenia.

PRZECZYTANE ZOSTAJE
Zdania, które naprawdę przeczytasz, stają się fiszkami na krzywej zapominania: czytanie, słuchanie, pisanie, objaśnienia zdań i czytanie na głos. Synchronizacja jest opcjonalna.

SILNIK WYBIERASZ TY
Wpisz klucz własnej usługi AI albo zgodny endpoint.

PRYWATNOŚĆ, JASNO
Klucze i ustawienia zostają na urządzeniu. Z własnym kluczem tekst trafia prosto do wybranego dostawcy i nie jest zapisywany. Napisy na żywo i transkrypcja na urządzeniu niczego nie nagrywają. Wysyłamy anonimowe dane o użyciu (które funkcje, nigdy treść stron), do wyłączenia w ustawieniach. Bez reklam. Cała aplikacja jest open source i do pobrania za darmo.
```

## 国际版 · pl · promotionalText

```
Nowy pierwszy start: zaloguj się, dwa pakiety głosu pobiorą się na urządzenie i gotowe. Napisy na żywo, tłumaczenie rozmów, dokumenty i fiszki zostają.
```

---

## 国际版 · th · name

```
BelliedMonkey แปลภาษา
```

## 国际版 · th · subtitle

```
ซับสองภาษาสด ล่าม แปลเว็บ
```

## 国际版 · th · keywords

```
ซับไทย,แปลซับ,ซับไตเติ้ล,youtube,พอดแคสต์,เรียนภาษาอังกฤษ,ฝึกฟัง,ถอดเสียง,pdf,วิดีโอ,คำศัพท์,แปลสด
```

## 国际版 · th · description

```
ประชุม วิดีโอ เอกสาร — แปลไปพร้อมกับที่คุณฟัง ประมวลผลเสียงบนเครื่องของคุณเท่านั้น และประโยคที่คุณอ่านจริงจะกลับมาเป็นแฟลชการ์ดให้ทบทวน

ซับสองภาษาสด (แอป)
ขึ้นซับสองภาษาให้ทุกเสียงที่กำลังเล่นบนอุปกรณ์ บน Mac แอปจะฟังเสียงระบบและแสดงแถบซับลอยเหนือทุกแอป แม้ขณะดูวิดีโอเต็มหน้าจอ (ต้องใช้ macOS 26 ขึ้นไป) บน iPhone เพียงเปิดวิดีโอหรือพอดแคสต์ผ่านลำโพงในแอปใดก็ได้ หน้าต่าง Picture-in-Picture จะเลื่อนแสดงต้นฉบับพร้อมคำแปลทีละประโยค การรู้จำเสียงทำงานบนอุปกรณ์ ต้องใช้ iOS 26 / macOS 26

สนทนา · ล่ามแปลสด (แอป)
สื่อสารข้ามกำแพงภาษาได้ทันที ทั้งสองฝ่ายพูดได้อย่างอิสระ ทุกประโยคจะถูกถอดเสียง แปลภาษา และอ่านออกเสียงได้ การรู้จำเสียงเกิดขึ้นบนอุปกรณ์ เสียงไม่ถูกส่งออกนอกเครื่อง ต้องใช้ iOS 26 / macOS 26

แปลด่วน (แอป MAC)
เลือกข้อความในแอปใดก็ได้แล้วกด ⌃⌥T ใช้เมนูบริการจากการคลิกขวา หรือพิมพ์โดยตรง หากเป็นข้อความที่เลือกไม่ได้ ให้ลากกรอบบนหน้าจอเพื่อแปลภาพหน้าจอ (⌃⌥S) คำแปลจะปรากฏในแผงเล็กๆ ข้างเคอร์เซอร์โดยไม่แย่งโฟกัส ระบบรู้จำข้อความบนหน้าจอทำงานบนเครื่อง Mac และไม่บันทึกภาพหน้าจอ ปรับปุ่มลัดได้ ทำงานบนแถบเมนูและปิดได้ทุกเมื่อ

หน้าเว็บสองภาษาเคียงคู่
ส่วนขยาย Safari (รองรับ Chrome และ Firefox ด้วย) คงข้อความต้นฉบับไว้ทุกย่อหน้าและวางคำแปลไว้ด้านล่างทันที ไม่ต้องสลับแท็บ ไม่หลุดตำแหน่งที่อ่าน

ซับสองภาษาสำหรับวิดีโอ
YouTube พอดแคสต์ และวิดีโอบนเว็บได้ซับสองภาษาตรงจังหวะทีละประโยค ไม่มีซับในคลิป? เปิดซับถอดเสียง AI ได้ทันที

แปลเอกสาร
เปิดไฟล์ PDF, Word หรือรูปภาพ แล้วอ่านเทียบต้นฉบับกับคำแปลทีละหน้า

เรียนรู้จากสิ่งที่อ่านจริง
ประโยคที่คุณอ่านจริงจะกลายเป็นแฟลชการ์ดตามเส้นโค้งการลืม มีแบบฝึกอ่าน ฟัง เขียน โน้ตอธิบายประโยค และการอ่านออกเสียง ซิงก์ข้ามอุปกรณ์ได้ตามต้องการเพื่อทบทวนบนมือถือ

เลือกเอนจินเองได้
ใช้คีย์บริการ AI ของคุณเอง หรือปลายทางที่เข้ากันได้ตามต้องการ

ความเป็นส่วนตัวที่ชัดเจน
คีย์และการตั้งค่าทั้งหมดอยู่บนอุปกรณ์ เมื่อใช้คีย์ของคุณเอง ข้อความจะส่งตรงไปยังผู้ให้บริการที่คุณเลือกโดยไม่ถูกเก็บไว้ ซับสดและการถอดเสียงบนเครื่องไม่บันทึกไฟล์เสียง แอปส่งเฉพาะเหตุการณ์การใช้งานแบบไม่ระบุตัวตน (บอกว่าใช้ฟีเจอร์ใด ไม่ส่งเนื้อหาหน้าเว็บ) และปิดได้ในหน้าตั้งค่า ไม่มีโฆษณา โอเพนซอร์สทั้งแอป และดาวน์โหลดได้โดยไม่มีค่าใช้จ่าย
```

## 国际版 · th · promotionalText

```
โฉมใหม่เริ่มต้นไว: ลงชื่อเข้าใช้ ดาวน์โหลดชุดเสียงลงเครื่อง แล้วใช้งานได้ทันที ทั้งซับสด ล่ามสนทนา แปลเอกสาร และแฟลชการ์ด
```
