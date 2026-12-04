# md-viewer 升级设计：阅读优先的源文编辑

| 项 | 值 |
| --- | --- |
| 作者 | （待填） |
| 日期 | 2026-10-29 |
| 状态 | Draft |
| 适用范围 | `E:\Coding\md-viewer`，Windows 10 / 11 x64，C++20，Win32，WebView2，md4c 0.5.2 |
| 不在本文 | 不改代码。不把产品做成 Obsidian 或 Typora |

## Overview

md-viewer 今天是单窗口、单 WebView 的本地 Markdown 阅读器。进程读文件、识别编码、用 md4c 生成 HTML、改写同卷相对链接，再由 `compose_page` 套上固定的阅读壳，导航到 `page.local`。页面脚本只做大纲、查找、阅读偏好、高亮和批注。用户现在要的是一条还能继续阅读的升级路径，并且允许加编辑，但编辑必须诚实：编辑的是加载时的 UTF-8 缓冲，按原编码写回，保存不得伪装成外部修改，磁盘若已变必须冲突，超过阅读上限的文件不得假装能改。

本文把产品保持为「一次只排一份本地文档的阅读器」，源文编辑是后加的、默认关闭的整篇模式。不建库、不加标签页、不分栏、不做插件、不做所见即所得。数学用 md4c 已有的 `MD_FLAG_LATEXMATHSPANS` 和离线 MathML，不靠正则扫 `$`。Mermaid 单独做一次可失败的试验，过不了现有 CSP 就删除。每个阶段都能单独合并、单独退回，阅读路径在每一阶段仍是默认路径。

## Background & Motivation

### 现在实际在做什么

入口是 `src/main.cpp` 的 `wWinMain`。命名互斥量 `Local\MdViewer.SingleInstance.v1` 保证只有一个主窗口（窗口类 `MdViewerWindow`）。第二个进程用 `WM_COPYDATA`（`dwData == 1`，以 NUL 结尾的宽字符路径）把文件交给已有窗口，然后自己退出。

一条文档的路径：

```text
.md
  read_markdown_file          src/platform/encoding.cpp
  render_markdown             src/document/render.cpp
  rewrite_local_urls          src/document/rewrite.cpp
  compose_page                src/document/compose.cpp
  %LOCALAPPDATA%\MdViewer\cache\page-<generation>.html
  https://page.local/page-N.html
  page/viewer.js + page/viewer.css
```

`Loader`（`src/app/loader.cpp`）在工作线程里做完上述步骤，`PostMessageW(WM_APP_PARSED)` 把 `LoadResult*` 送回界面线程。`generation` 丢掉过期结果。界面线程不保留读到的 UTF-8：`build()` 用完 `FileText` 就丢。这是编辑设计必须补上的缺口，不是页面层能猜出来的。

三个虚拟主机在 `App::on_webview_ready`（`src/app/window.cpp`）里映射，实现是 `WebViewHost::map_folder` → `ICoreWebView2_3::SetVirtualHostNameToFolderMapping`：

| 主机 | 目录 | 访问 |
| --- | --- | --- |
| `asset.local` | exe 旁 `assets/`（构建时从 `page/` 拷来） | `ALLOW` |
| `page.local` | `%LOCALAPPDATA%\MdViewer\cache` | `DENY_CORS` |
| `doc.local` | `rewrite_local_urls` 算出的根，同卷，可上溯到相对目标的公共父目录 | `DENY_CORS` |

没有把任意目录映射成 `file://`。`App::on_navigate` 取消用户发起的导航：`doc.local` 上的 Markdown 走 `open_link`，`http(s)` 走 `ShellExecuteW`。页面不能 `fetch` `doc.local`（DENY_CORS）。因此目录列举不能做在页面里。

CSP 由 `compose_page` 写死：

```text
default-src 'none';
script-src https://asset.local;
style-src https://asset.local;
font-src https://asset.local;
img-src https: http: data:;
media-src https: http: data:;
connect-src 'none';
base-uri 'none';
form-action 'none';
frame-src 'none'
```

资源带 `?v=`，宏 `MDV_ASSET_VERSION` 当前是 `"7"`（`CMakeLists.txt`）。WebView2 按完整 URL 缓存脚本和样式，改页面资源的 PR 必须把这个宏加一。

IPC 是页面 `chrome.webview.postMessage({kind, ...})`。`App::on_message` 只认 `scroll`、`theme`、`open`、`open-path`、`reload`。`viewer.js` 还会发 `ready`，宿主现在直接丢掉。反向调用是 `WebViewHost::execute` → `ExecuteScript`：`mdvFind`、`mdvPalette`、`mdvOutline`、`mdvSystemTheme`、`mdvFileChanged`、`mdvFileMissing`。JSON 不是库。`window.cpp` 的 `json_string` / `json_number` 是第一次子串匹配，反斜杠只跳过一个字符，不解码 `\n` 或 `\u`。`settings.cpp` 里另有一个只够读 `session.json` 的解析器。文档正文不能走 `json_string`。

编码（`read_markdown_file`）：拒绝大于 32 MiB（`kMaxBytes`）和含 NUL 的文件。顺序是 UTF-16 LE BOM、UTF-16 BE BOM、去掉 UTF-8 BOM 后试 UTF-8，再 GB18030（代码页 54936），再系统 ANSI（`CP_ACP`）。`FileText` 只有 `utf8`、`error`、`ok`。BOM 被剥掉，原始编码和换行没有记录。这就是「不要默默把 GB18030 存成 UTF-8」所针对的现状。

监视：`FileWatcher` 用 `ReadDirectoryChangesW` 盯父目录，文件名匹配就 `PostMessageW(WM_APP_FILECHANGED)`。窗口把 120 ms 定时器 `kTimerReload` 当作去抖，然后调用 `mdvFileChanged` 或 `mdvFileMissing`。用户点刷新或按 F5 才重载，并带 `force_scroll`。没有「这是我自己写的」这一档。`kTimerSave`（800 ms）只负责把 `session.json` 落盘，不是文档保存。

标题栏是 GDI 自绘。`extend_frame` 使用 `MARGINS{0,0,0,1}`，因为负边距会在 Windows 10 上把客户区变成玻璃，标题栏填充消失。主题色走 `DWMWA_CAPTION_COLOR` / `TEXT` / `BORDER`。纸 `#F4F1EA`、墨 `#1B1A18`、雾灰 `#F2F3F5` 与 `page/viewer.css` 的 `--bg` 一致。

已经 shipped、本文不当作缺失功能来重做的有：大纲、最近 8 个文件、Ctrl+K 调色板（标题加正文）、Ctrl+F、主题 paper/ink/mist/system、版心 600/720/860、行距、衬线/无衬线、字号 15–21、`[!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`、脚注弹出、图片灯箱、不写回文件的高亮和旁注、`@media print` 藏掉 chrome、顶栏 2 px 进度、面包屑、Alt+Left/Right 内存历史、F5、上面的编码探测、32 MiB 与 NUL 拒绝、外部修改只出横幅。`page/viewer.js` 1653 行、约 64 KiB；`page/viewer.css` 1072 行、约 26 KiB。标题下的 `.doc-meta` 已经用 `countUnits` 写「字」和「约 N 分钟」，但不知道编码。Ctrl+P 在 `App::on_key` 里调用 `WebViewHost::print_page`（`ICoreWebView2_16::ShowPrintUI`，失败再 `window.print()`）。Ctrl+O 没有绑定。

测试是 `tests/render_test.cpp` 和 `tests/platform_test.cpp`，手写 `expect`，没有 gtest。构建是 CMake + Ninja + MSVC x64 C++20。没有运行时 Node。`scripts/bundle-prism.js` 只在开发机上把 Prism 收成 `page/prism.min.js`（约 53 KiB）。字体已在仓库里：Source Serif 4 的六份 woff2 合计约 109 KiB；子集化思源宋体 Regular / SemiBold 两份 woff2 约 3.15 MiB 和 3.23 MiB。`docs/语言与实现.md` 有一处仍把思源写成 otf，以 `page/fonts` 为准。

WebView2 SDK 由 `scripts/setup-deps.ps1` 固定在 1.0.4258.31。头文件里已经有本文要用的接口：`ICoreWebView2_7::PrintToPdf`、`ICoreWebView2Environment12::CreateSharedBuffer`、`ICoreWebView2_17::PostSharedBufferToScript`、`ICoreWebView2WebMessageReceivedEventArgs2::get_AdditionalObjects`。运行时仍要 `QueryInterface`，失败就关掉对应能力，阅读不受影响。

### 痛点

1. 只能看。高亮和批注在 localStorage，不进文件。README 已写明。
2. 数学和 Mermaid 没有。md4c 的 `MD_FLAG_LATEXMATHSPANS`（`0x1000`）和 `<x-equation>` 已经在 `third_party/md4c` 里，应用没打开。
3. 文首 `---` 前置信息会被 md4c 当成分隔线加段落，读起来吵。
4. 编码在读完之后就丢了，以后一保存就会把 GB18030 / UTF-16 改掉。
5. 统计和编码不在顶栏。另起一条 Win32 状态栏会和现有 40 DIP 标题栏、44 px 顶栏抢垂直空间，也解决不了编码其实没传出 C++ 的问题。
6. 打印要对话框。直接 PDF 可以走已有的打印 CSS，不必换渲染器。

被否掉的那份方案把 Mica、底栏、标签页、库、Ctrl+P 快速打开、正则数学、任意 CSS 主题、长图和 JSON-RPC 捆成一次「变身」。那些选择和现有窗口、CSP、单 WebView 相撞。本文不重复它们。

## Goals & Non-Goals

### Goals

- 阅读仍是启动后的默认状态。编辑要用户按 Ctrl+E 或顶栏「编辑」才进入。
- 每一阶段可单独发布：测试通过、阅读路径不回退、资源版本号按需递增。
- 源文模式编辑整份 UTF-8 缓冲，并用原子替换写回原编码。
- 自己的保存不弹出「文件已更新」。磁盘字节若与缓冲所基于的 `loaded_hash` 不同，保存前冲突，不覆盖。恢复草稿不把这个哈希改成当前文件。
- 数学在不放宽 CSP 的前提下渲染。做不到就保持 `<x-equation>` 里的原文可见。
- Mermaid 只在独立试验通过后出现，并且只在存在对应围栏时加载。
- 阅读统计（字符、现有「字」、编码）放进现有顶栏。
- 直接 PDF 使用 `PrintToPdf` 和现有 `@media print`。Ctrl+P 仍是打印对话框。
- Windows 10 与 11 同一条代码。标题栏继续 GDI，`extend_frame` 的边距不变。
- 新语法和保存行为都有具名测试。

### Non-Goals

- Obsidian 式库、反向链接、标签页、分栏、插件、图谱。
- Typora 式 WYSIWYG、光标离开就折叠标记、双击段落换成 textarea 再转回 Markdown。md4c 的 HTML 渲染器不提供源映射。
- 打字机模式。没有插入符之前不做；即便源文模式有了插入符，本文也不做。
- 用正则把 `$...$` 换成公式。
- Mica、Acrylic、`DWMWA_SYSTEMBACKDROP_TYPE`、负的 `DwmExtendFrameIntoClientArea` 边距。
- 新的 Win32 底栏。
- 任意 CSS 文件主题。`img-src https:` 会让样式里的 `url()` 变成外带通道。
- 把 Ctrl+P 改成快速打开或命令面板。Ctrl+K 继续是现有调色板。
- 引入 simdjson、nlohmann、JSON-RPC、Vite，或运行时 Node。
- 长图、Canvas `html-to-image`、选区卡片。WebView2 没有一条可靠的、能保住 CJK 衬线分页的「整页光栅」路径值得在本文承诺。
- 把高亮和批注写回 Markdown。
- Wiki 链接（`MD_FLAG_WIKILINKS`）、下划线扩展（`MD_FLAG_UNDERLINE`）。
- 新建空文档的产品流程。另存为只出现在「当前文件不能按原编码保存」或冲突之后。
- 多根 `doc.local`、跨卷目录树、递归文件树。

## Proposed Design

### 阶段怎么切

| 阶段 | 用户能看见什么 | 阅读默认是否改变 |
| --- | --- | --- |
| A | 顶栏有编码和字数；文首扁平前置信息变成安静的定义列表 | 否，只是少一块误排 |
| B | `$` / `$$` 公式变成 MathML | 是，仅当文中真有公式；脚本懒加载 |
| C | 专注模式、有限的自定义主题色、当前目录的 Markdown 兄弟列表、Ctrl+O | 否 |
| D | 可选源文编辑与保存 | 否，不按不出现 |
| E | 导出 PDF | 否 |
| F | 任务列表勾选写回一个字节 | 否；写盘走阶段 D 的保存管线 |
| G | Mermaid，或明确的「不做」结论 | 试验失败则没有任何用户可见变化 |
| H | 单文件 HTML | 否 |

阶段 D 依赖 A 的编码元数据。阶段 F 依赖 D。阶段 E 在 D 之后做，是为了脏缓冲时知道该拒绝导出。阶段 B、C 与 A 之后的顺序只为减少同一文件冲突，技术上 B 不依赖 C。阶段 G、H 放在最后。

### 预算

这些是工程上限，不是已测量的现状。仓库里没有冷启动计时。冷启动今天主要耗在创建 WebView2 环境。默认脚本列表可以多一个 `math.js`。`katex.min.js`、`editor.js`、Mermaid 不得进入默认列表，没有公式的文档不得下载 KaTeX，没有进入编辑就不得下载 `editor.js`，没有 mermaid 围栏就不得下载 Mermaid。不新增字体。

| 项 | 预算 |
| --- | --- |
| 默认脚本列表 | 在现有 `prism.min.js` 与 `viewer.js` 之外，只允许再加 `page/math.js` |
| `page/math.js` | ≤ 6 KiB，写进 `compose_page`，每页都加载；它只查找 `x-equation`，有才插入 KaTeX |
| `katex.min.js` | ≤ 300 KiB，磁盘原样，不 gzip。虚拟主机不压缩 |
| KaTeX 字体 | 0。用 MathML，不用 KaTeX 的 HTML 排版，因此不带那套 woff2 |
| `page/math.css` | ≤ 4 KiB，只有类选择器，没有 `url()` |
| `page/editor.js` | ≤ 20 KiB，第一次 Ctrl+E 才插入 |
| Mermaid 试验包 | ≤ 1.5 MiB，否则失败。默认安装包在失败时不含它 |
| 阅读打开上限 | 维持 32 MiB（`kMaxBytes`） |
| 可编辑上限 | UTF-8 码元 2 MiB。更大仍可阅读，顶栏「编辑」禁用 |
| 写回编码后的字节 | ≤ 32 MiB，超过就拒绝保存，避免写出自己打不开的文件 |
| 保存延迟 | 只计量 `write_markdown_file` 本体：2 MiB、本地 SSD、`REPLACEFILE_WRITE_THROUGH`，目标 &lt; 300 ms。不含排在 `Loader::build` 后面的等待，也不含已经开始的身份哈希。界面线程不写文件。保存用单独的 `Writer` 线程，不进 `Loader` 那条单槽 |
| 进入编辑 | 创建共享缓冲、拷贝、`TextDecoder`：目标 &lt; 50 ms |
| 额外常驻内存 | 可编辑文档最多两份 ≤ 2 MiB（C++ 缓冲 + 共享缓冲）。超过 2 MiB 的阅读不保留缓冲 |
| 兄弟列表 | 仅当前文件的父目录，最多 200 个 Markdown，注入脚本 ≤ 64 KiB |
| 草稿 | 每文档最多 2 MiB，只在 `%LOCALAPPDATA%\MdViewer\drafts` |
| PDF | 显式操作。不承诺取消；`#save-status` 在完成回调前保持「正在导出」 |

2 MiB 是硬常量，不进 `session.json`，也不做成设置。32 MiB 的 textarea 会卡住 WebView，也超过共享缓冲一次分配的合理值。UTF-16 写回大约把 2 MiB 的 UTF-8 变成不超过约 4 MiB，仍低于 32 MiB；编码阶段再查一次。超过 2 MiB 的文件在本程序里只读，继续用外部编辑器修改。

### 总体结构

不新增进程，不新增 WebView，不把 `Loader` 拆成服务。`Loader` 仍只有一条线程、一个 `pending` 槽，只做 `build()`。保存、草稿和身份哈希走另一条 `Writer` 线程，避免 32 MiB 的排版挡住 Ctrl+S，也避免哈希插进正在进行的 `ReplaceFileW`。编辑缓冲放在 `App` 里，页面只是它的一个视图。

```mermaid
flowchart LR
  subgraph win [界面线程 App]
    Keys[on_key]
    Msg[on_message]
    Dirty[dirty 与 pending_open]
    Snap[SourceSnapshot 最多 2 MiB]
  end
  subgraph loader [Loader 线程]
    Read[read_markdown_file]
    Render[render_markdown]
  end
  subgraph writer [Writer 线程]
    Save[write_markdown_file]
    Draft[草稿]
    Ident[哈希当前文件]
  end
  subgraph page [同一个 WebView]
    Reader["article#doc"]
    Editor[textarea 源文]
    Store[(localStorage 偏好 高亮 批注)]
  end
  Disk[(用户的 .md)]
  Disk --> Read --> Render --> Reader
  Read --> Snap
  Snap -->|PostSharedBufferToScript| Editor
  Editor -->|kind save 加字节长度| Msg --> Save --> Disk
  Save --> Draft
  Save --> Ident
  Ident -->|哈希未变| win
  Keys --> Reader
  Keys --> Editor
  Store --- Reader
```

### 阶段 A：编码元数据、顶栏、前置信息

#### 编码元数据

扩展 `src/platform/encoding.hpp`，不改变「能不能打开」的判定。

```cpp
enum class TextEncoding {
    utf8,
    utf8_bom,
    utf16_le_bom,
    utf16_be_bom,
    gb18030,
    acp
};

enum class NewlineStyle {
    lf,
    crlf,
    cr,      // 仅 CR。阅读可以，源文编辑拒绝
    mixed
};

struct FileText {
    std::string utf8;          // 不含 BOM，不含 NUL
    TextEncoding encoding = TextEncoding::utf8;
    NewlineStyle newlines = NewlineStyle::lf;
    std::uint64_t file_bytes = 0;
    std::array<unsigned char, 32> sha256{}; // 原始文件字节，不是转码后的 UTF-8
    std::wstring error;
    bool ok = false;
};
```

`sha256` 用 BCrypt（`bcrypt.lib`），不要为 32 字节摘要再引一个库。哈希的是读入的原始字节，这样外部编辑器只改了一个 GB18030 字节也能被发现。空文件走现有的 UTF-8 成功路径，哈希是空串的 SHA-256。

换行在转码后的 UTF-8 上统计：出现 `\r\n` 记 CRLF，单独的 `\n` 记 LF，单独的 `\r` 记 CR。三种里多于一种就是 `mixed`。`MultiByteToWideChar` 不会吃掉 CR/LF，所以统计是忠实的。

`LoadResult` 增加这些字段，外加 `bool editable`（`utf8.size() <= 2 MiB` 且 `newlines != cr` 且不是欢迎页、不是错误页）。不可编辑时把 `utf8` 在 `build()` 返回前清掉，避免 32 MiB 文档在界面线程再留一份。

`compose_page` 在 `<body>` 上增加可选属性，沿用 `append_attr`：

- `data-encoding`：`UTF-8`、`UTF-8 BOM`、`UTF-16 LE`、`UTF-16 BE`、`GB18030`、`ANSI`
- `data-newlines`：`LF`、`CRLF`、`CR`、`MIXED`
- `data-chars`：源文 Unicode 标量个数（对 `utf8` 数码点，不是字节，也不是 UTF-16 码元）

错误页和欢迎页不写这些属性。

#### 顶栏统计

`compose.cpp` 的 `<header class="topbar">` 里、进度条之前，加：

```html
<p class="doc-stat" id="doc-stat"></p>
```

`.progress` 继续是那条 2 px 的线，`aria-hidden` 保持。`doc-stat` 才是可读的统计，不新建 Win32 控件，不增加 `caption_px()`。

`viewer.js` 在已有的 `countUnits` 之外填充 `#doc-stat`：

```text
UTF-8 · 12480 字符 · 3420 字
```

「字符」来自 `data-chars`。「字」继续是现在的定义：渲染后文本里的 CJK 统一表意文字加上拉丁/数字词，见 `countUnits`。标题下的 `.doc-meta` 去掉重复的「字」，只留修改日期和「约 N 分钟」，避免两个「字」对不上（一个是源文码点，一个是排版后的阅读单位）。窄于 900 px 时统计可以隐藏「字符」段，编码保留。

C++ 标题栏不显示这些。GDI 标题继续是文档标题。

#### 前置信息

只识别扁平的 Jekyll/GitHub 式文首，不引入 YAML 库，不做标签库。

规则，全部满足才切：

- 缓冲以 `---` 加 LF 或 CRLF 开头，没有 BOM（BOM 已经剥掉）。
- 闭合行是单独的 `---` 或 `...`。
- 中间 1 到 32 行，整段 ≤ 4096 字节。
- 每一行匹配 `^[A-Za-z_][A-Za-z0-9_-]*:[ \t]*[^\r\n]*$`。
- 值里没有进一步的结构。出现空行、缩进、`- `、`|` 或多行引号，整段判定失败，一个字节都不切。

失败时保持今天的排版，包括「分隔线 + 段落」。这样一份以分隔线开头、下一行就是标题的笔记不会被吃掉。

成功时只把这段从交给 `md_html` 的视图里去掉。`SourceSnapshot.utf8` 仍是全文，编辑器里看得到 `---`。阅读页在 `<article>` 最前面放：

```html
<aside class="frontmatter" aria-label="前置信息">
  <dl>
    <div><dt>title</dt><dd>已转义的值</dd></div>
  </dl>
</aside>
```

值是文本，不做成链接，不能点击过滤。CSS 用现有的 `--text-2` 和较小字号，不要卡片阴影。打印时这段保留，它是文档内容。

新函数放在 `src/document/frontmatter.hpp`，由 `render_markdown` 调用。不要在 `viewer.js` 里猜前置信息。

### 阶段 B：数学

`render_markdown` 的标志改为：

```cpp
const unsigned parser_flags =
    MD_DIALECT_GITHUB | MD_FLAG_NOHTML | MD_FLAG_LATEXMATHSPANS;
```

`md4c-html.c` 已对 `MD_SPAN_LATEXMATH` 输出 `<x-equation>`，对 `MD_SPAN_LATEXMATH_DISPLAY` 输出 `<x-equation type="display">`。不要再包一层。代码跨度里的 `$` 由 md4c 先当成代码，不会进公式；用测试锁住，而不是再写一个扫描器。

不使用 KaTeX 的 HTML 输出。那条路径给每个字形写 `style=""`。当前 CSP 的 `style-src` 没有 `'unsafe-inline'`，在 Chromium 里会落到 `style-src-attr`，HTML 属性里的样式会被丢掉。本文禁止为了 KaTeX 加上 `'unsafe-inline'`、`'unsafe-eval'` 或放宽 `script-src`。页面自己的 `element.style`（例如进度条宽度）是 CSSOM，由已允许的 `asset.local` 脚本执行，不受这条限制。两者不要混为一谈。

采用 KaTeX 的 `output: "mathml"`。WebView2 的 MathML 用系统数学字体（Windows 10/11 上的 Cambria Math），中文仍走已分包的思源宋体。因此字体预算是 0。若 MathML 外包一层带 `style` 属性的 span，`page/math.js` 在插入前去掉 `style` 属性，只留类名和 `<math>`。

加载：

1. `compose_page` 的默认脚本是 `prism.min.js`、`math.js`、`viewer.js`。不引用 `katex.min.js`。
2. `math.js` 若发现 `x-equation`，再插入 `<script src="https://asset.local/katex.min.js">`。没有公式的文档，包括欢迎页，不发这个请求。
3. 脚本的 `load` 之后才排公式。失败或 404：方程元素保持原文，顶栏不报错打断阅读，最多一条一次性的「公式未能排版」。
4. `page/math.css` 只写 `x-equation[type="display"] { display: block; text-align: center; }` 和 `.katex` 的字号。不引用外部字体文件。`math.css` 可以由 `math.js` 在发现公式时再插入 `link`，欢迎页不必下载它。

KaTeX 文件由新的 `scripts/vendor-katex.ps1` 在开发机下载固定版本，拷进 `page/`，和 `bundle-prism.js` 一样不进运行时。版本写在脚本里。许可声明随文件放进 `page/`，README 的致谢补一行。

已知限制，写进 README，不在运行时「修」：md4c 的 `$` 规则会把成对的美元符号当成公式，货币写法可能中招。这是打开该标志的代价。不要再加一个美元正则去补。

### 阶段 C：专注、主题变量、兄弟文件、Ctrl+O

#### 专注

`body.zen` 隐藏 `.topbar`、`#outline`、`#rail`、`.find`、`.palette`、`.selection-bar`，保留 `#doc` 或编辑器。退出用 Esc，且 Esc 时若灯箱开着仍先关灯箱（现有 `viewer.js` 顺序）。再加顶栏一个「专注」按钮，避免只能靠记忆。不占用 F11，免得和系统全屏预期打架。不隐藏 Windows 标题栏：那是 `caption_px()` 下面的 WebView，藏掉 GDI 标题会破坏命中测试。专注是页面 chrome 的 CSS，不是无边框。

打字机模式不在本阶段，也不在阶段 D。

#### 自定义主题

只允许覆盖已有变量：`--bg`、`--surface`、`--text`、`--text-2`、`--line`、`--code-bg`、`--accent`。每个值必须是 `#` 加 6 位十六进制。页面用 `documentElement.style.setProperty` 应用。非法值丢弃，回到纸/墨/雾。

这些颜色只活在页面的 `mdv-reading.custom` 里，不进 `session.json`，C++ 也不保存它们。换机或清掉 WebView 配置就会回到纸/墨/雾。字段名写死：

| 键 | 作用 |
| --- | --- |
| `bg` `surface` `text` `text2` `line` `codeBg` `accent` | 只在页面。分别对应 `--bg`、`--surface`、`--text`、`--text-2`、`--line`、`--code-bg`、`--accent` |
| `frame` | 不对应任何 CSS 变量。只和 `bg`、`text` 一起送给标题栏 |

`text2` 映射 `--text-2`，`codeBg` 映射 `--code-bg`。不要把 CSS 变量名里的连字符直接当 JSON 键。

启动后页面照旧把解析结果发给 C++。扩展 `theme` 消息，而不是新开一条通道。送给 `DwmSetWindowAttribute` 的只有三键，而且 `ink` 必须等于 `custom.text`，不是第三套颜色：

```json
{"kind":"theme","name":"custom","bg":"#F4F1EA","ink":"#1C1B19","frame":"#E4DFD4"}
```

`bg` → `DWMWA_CAPTION_COLOR`，`ink` → `DWMWA_TEXT_COLOR`，`frame` → `DWMWA_BORDER_COLOR`。`name` 仍是 `paper` / `ink` / `mist` 时忽略颜色键，走今天的 `bg_color` / `ink_color` / `frame_color`。`custom` 时这三个键都必须通过 `^[0-9A-Fa-f]{6}$`，并且 `ink` 与页面正在应用的 `--text` 相同；C++ 再查一遍十六进制，不信任字符串拼接。第一帧仍可能是纸或墨，和今天「系统主题先画、页面再纠正」一样，不另做同步协议。

不支持把 `--accent-soft` 和 `--tok-*` 做成自定义字段。`--accent-soft` 由 `--accent` 推导：同一 RGB，背景相对亮度 ≥ 0.4 时 alpha 用 `0x14`，否则用 `0x22`（与今天纸/雾的 `#a23b2a14`、墨的 `#e08a7222` 同一档）。相对亮度按 sRGB：`0.2126 R + 0.7152 G + 0.0722 B`，通道先除以 255。亮度 &lt; 0.4 时 `color-scheme` 为 `dark`，代码高亮继续用墨那套 `--tok-*`；否则 `color-scheme` 为 `light`，`--tok-*` 继续用纸那一套。自定义主题不单独调语法色。

不提供「打开一个 CSS 文件」。样式表里的 `url(https://...)` 会被 `img-src https:` 发出去。

#### 兄弟文件

侧栏「文件」页今天是「打开」加 `mdv-recent` 最多 8 条（`renderFiles`）。在这之下加「此目录」，只列 `current_` 的父目录里的其他 Markdown（`.md`、`.markdown`、`.mdown`、`.mkd`，规则与 `is_markdown` 相同）。

约束：

- 不递归，不跟随目录联接去另一卷，不列 `doc_root_` 整棵树。`doc_root_` 可能因为一张 `../img/a.png` 而高于文档目录；列它会把虚拟主机的上溯变成文件浏览器。
- 页面不能 `fetch` 目录。C++ 用 `std::filesystem::directory_iterator` 的 `std::error_code` 重载枚举，与 `paths.cpp`、`encoding.cpp` 一样不靠抛异常。权限不够或目录已经消失时，调用 `mdvSiblings([])` 或不调用，阅读页照常打开。异常不得逃出 `on_navigated`。这条回调不在 `Loader::build` 的 try/catch 里。
- 跳过以 `.` 开头的名字。上限 200，按文件名不区分大小写排序。超出则页面显示「只列出前 200 个」。
- 注入时机是 `on_navigated`，不是 `on_parsed`。`on_parsed` 时新文档的脚本还不在。模式与 `apply_chrome` 里调用 `mdvSystemTheme` 相同。
- 调用形式：`window.mdvSiblings&&window.mdvSiblings([...])`。字符串用与 `settings.cpp` 的 `json_escape` 同等的转义。脚本超过 64 KiB 就截断条数。
- 点击走已有的 `{kind:"open-path", path}`。阶段 D 之后这条路径先过脏缓冲门闩。

这没有放宽虚拟主机，也没有给 Markdown 内容任何新权限。带原始 HTML 的文档在 `MD_FLAG_NOHTML` 下跑不了脚本，发不出 `open-path`。

#### Ctrl+O

`App::on_key` 增加 Ctrl+O（无 Shift、无 Alt），`put_Handled(TRUE)`，调用 `window.mdvQuickOpen`。Ctrl+P 不动。Ctrl+K 不动。

快速打开是页面里的一个对话框：过滤最近文件和已注入的兄弟列表，Enter 发 `open-path`，另有一行「浏览…」发 `{kind:"open"}` 走现有的 `GetOpenFileNameW`。不扫描磁盘。不建命令面板第二套。

### 阶段 D：源文编辑

这是最小的诚实编辑器：一篇 `<textarea>`，对应 C++ 里的那份 UTF-8。没有块级源映射，没有「点一段就编辑一段」。

#### 为什么不是双击段落

`md_html` 不输出字节偏移。低层 `md_parse` 的文本回调虽然指向源缓冲，但把它做成完整源映射等于另写一个渲染器。阶段 D 明确不做。任务勾选是唯一的结构化写回，放在阶段 F，并且只用 `MD_BLOCK_LI_DETAIL::task_mark_offset`（`third_party/md4c/md4c.h` 已有：方括号中间那个字符的偏移）。那不是从 HTML 反推 Markdown。

#### 谁持有缓冲

`App` 持有 `SourceSnapshot`：

```cpp
struct SourceSnapshot {
    std::filesystem::path path;          // normalize_path 之后
    std::string utf8;
    TextEncoding encoding = TextEncoding::utf8;
    NewlineStyle newlines = NewlineStyle::lf;
    std::array<unsigned char, 32> loaded_hash{};
    std::uint64_t loaded_bytes = 0;
    bool editable = false;
};

struct EditSession {
    bool active = false;
    bool dirty = false;
    std::filesystem::path pending_open;  // WM_COPYDATA / 链接 / 拖放被挡住时
    bool pending_close = false;
};
```

工作线程 `build()` 把快照放进 `LoadResult`，界面线程在 `generation` 匹配时移走。路径在移动之后再与 `current_` 对一次，对不上就丢掉，防止过期加载把缓冲安到新文件上。

localStorage 不放正文。`session.json` 不放正文，也不放 dirty。崩溃恢复用下面的草稿文件。

#### 页面怎么拿到正文

控制消息继续是扁平 JSON，但加硬限制：整个 `WebMessageAsJson` 超过 8 KiB 直接忽略。`kind` 用 C++ 枚举解析，未知 kind 忽略。文档字节不进这个 JSON。

正文通道使用已经在 SDK 里的共享缓冲：

1. 进入编辑时，若 `ICoreWebView2Environment12` 或 `ICoreWebView2_17` 失败，`mdvEditDenied("runtime")`，留在阅读。不回退到把正文塞进 `ExecuteScript` 或 `json_string`。
2. `CreateSharedBuffer(2 * 1024 * 1024)`。访问 `COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE`。
3. 拷贝 `snapshot.utf8` 到缓冲起始。`PostSharedBufferToScript` 的附加 JSON 只有 `{"kind":"source","bytes":N,"encoding":"UTF-8 BOM","newlines":"CRLF"}`。
4. 页面监听 `chrome.webview` 的 `sharedbufferreceived`，`TextDecoder` 解码 `subarray(0, N)` 放进 textarea。
5. 保存时页面 `TextEncoder.encodeInto` 写回同一缓冲。放不下就发 `{"kind":"save-rejected","reason":"cap"}`，不写盘。放得下则发 `{"kind":"save","bytes":N}`，N ≤ 2 MiB 且 N ≤ 缓冲大小。宿主只读前 N 字节。
6. 离开文档或 `LoadResult` 换代时 `ICoreWebView2SharedBuffer::Close`。

`TextEncoder` 会把孤立代理项换成 U+FFFD。这是极少数情况，在编辑器说明里写一句即可，不另做 UTF-16 通道。

textarea 会把值里的 CRLF 规范成 LF。因此换行策略在写盘前处理，而不是指望 DOM 保留 CR：

| `NewlineStyle` | 行为 |
| --- | --- |
| `lf` | 按缓冲里的 LF 写 |
| `crlf` | 把「前面不是 CR 的 LF」换成 CRLF，再编码 |
| `mixed` | 默认拒绝保存。页面说明原文件换行混用。用户点「仍以 LF 保存」后，消息带 `"mixed":true`，宿主才按 LF 写 |
| `cr` | `editable == false`。阅读不受影响 |

#### 写回

新文件 `src/platform/save.hpp`：

```cpp
enum class NewlinePolicy {
    from_editor, // 源文模式：按 NewlineStyle 恢复或拒绝
    preserve     // 任务勾选：不重排换行
};

enum class SaveFollowup {
    none,
    reload_reader,
    open_pending,
    destroy_window
};

struct SaveRequest {
    std::filesystem::path path;
    std::string utf8;
    TextEncoding encoding;
    NewlineStyle newlines = NewlineStyle::lf;
    NewlinePolicy newline_policy = NewlinePolicy::from_editor;
    bool allow_mixed_as_lf = false;
    bool allow_overwrite_foreign = false;
    bool allow_create = false; // 目标不存在时走创建，而不是失败
    std::array<unsigned char, 32> loaded_hash{};
    SaveFollowup followup = SaveFollowup::none;
    std::uint64_t save_generation = 0;
};

struct SaveResult {
    bool ok = false;
    bool conflict = false;
    bool encoding_blocked = false; // ANSI 表示不了
    bool io_failed = false;        // 只读、占用、磁盘满、临时文件失败
    std::wstring message;          // 给用户的短句，见下面的失败界面
    std::array<unsigned char, 32> new_hash{};
    std::uint64_t new_bytes = 0;
    SaveFollowup followup = SaveFollowup::none;
    std::uint64_t save_generation = 0;
};

SaveResult write_markdown_file(const SaveRequest& request);
```

原地保存和另存为都进这一个函数。另存为不是页面传来的路径：页面只发 `{kind:"save-as"}`，宿主弹出 `GetSaveFileNameW`（`OFN_OVERWRITEPROMPT | OFN_EXPLORER | OFN_NOCHANGEDIR`，不要 `OFN_FILEMUSTEXIST`）。对话框返回的路径才写入 `SaveRequest::path`，并设 `allow_create = true`。编码沿用当前快照。只有 `encoding_blocked`（ANSI 表示不了）时，用户再确认「另存为 UTF-8」才把这一次的编码改成无 BOM 的 UTF-8，而且仍走对话框给出的路径，不在原地偷偷换编码。选中已存在的另一文件并在对话框里确认覆盖时，不做与当前 `loaded_hash` 的冲突比较（那是另一份文件）；选中的就是 `current_` 时按普通保存。

顺序：

1. 原地保存的路径必须与 `current_` 的 `normalize_path` 相同。另存为用上一段的对话框路径。
2. 扫描 UTF-8，有 NUL 则失败，文件不动。
3. `newline_policy == from_editor` 时按上表处理换行。`preserve` 时跳过这一步，一个换行字节都不改。任务勾选只用 `preserve`。
4. 编码：
   - `utf8`：原字节。`utf8_bom`：前面加 `EF BB BF`。
   - `utf16_le_bom` / `utf16_be_bom`：`MultiByteToWideChar(CP_UTF8)` 再写 BOM 和码元。BE 交换字节。
   - `gb18030`：`WideCharToMultiByte(54936)`。GB18030 能覆盖 Unicode，失败只可能是系统转换失败，这时不改用 UTF-8。
   - `acp`：`WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, ...)`。若使用了默认字符，`encoding_blocked = true`，不写。
5. 编码后字节 &gt; 32 MiB 则失败，`message` 为「编码之后超过 32 MB，没有写入。」
6. 若目标已存在且这次不是「另存为到另一路径」，读原始字节做 SHA-256。与 `loaded_hash` 不同则 `conflict = true`，除非 `allow_overwrite_foreign`。`loaded_hash` 只表示这份缓冲所基于的原始字节：打开时的文件、上次成功保存写入的 `new_hash`，或草稿的 `base_hash`。恢复草稿时不得改成当前磁盘的哈希；改了的话，这里会把外部修改看成「没有变化」并直接覆盖。冲突时不写。哈希和替换之间的窗口对本地单用户可以接受，不加文件锁。
7. 只读属性：失败，不清属性。`message` 为「文件是只读的，没有写入。」共享冲突：「文件正被占用，没有写入。」磁盘满：「磁盘空间不足，没有写入。」这三句都是 `io_failed`，不要和 `encoding_blocked` 混用。
8. 落盘两条，都禁止抄 `Settings::save`。那边在 `rename` 失败时会先 `remove` 目标再改名（`src/platform/settings.cpp` 约 377–380 行），中间会把用户文件删掉。
   - 临时文件与目标同一目录、同一卷：`.<文件名>.mdv-tmp`。`CreateFileW` + `WriteFile` + `FlushFileBuffers`。
   - 目标已存在：`ReplaceFileW(目标, 临时, nullptr, REPLACEFILE_WRITE_THROUGH | REPLACEFILE_IGNORE_MERGE_ERRORS, ...)`。`ReplaceFileW` 不会创建新文件，目标不在时不要叫它。
   - 目标不存在且 `allow_create`：`MoveFileExW(临时, 目标, MOVEFILE_WRITE_THROUGH)`。不要 `MOVEFILE_DELAY_UNTIL_REBOOT`。文件在编辑期间被删掉、用户仍要保存，也走这条，不算冲突。
   - 目标本来存在、`ReplaceFileW` 因为竞态发现它没了：允许再走一次创建。不要先 `DeleteFileW` 目标。
   - 任何失败只删除临时文件。创建失败时目录里不得留下 `.mdv-tmp`，也不得留下半份 `.md`。
9. 成功后，仍在 `Writer` 线程里先删掉草稿（见下节的顺序），再 `PostMessage` `WM_APP_SAVED`。界面线程把 `loaded_hash` 更新为 `new_hash`，`dirty = false`。不要把删草稿留到 2 秒去抖之后。

保存、草稿和身份哈希都在 `Writer` 线程，不进 `Loader`。`Loader` 继续只排版，单槽 `pending` 的语义不变。新消息 `WM_APP_SAVED`（`WM_APP + 3`）把 `SaveResult*` 送回，所有权与 `LoadResult` 相同。`messages.hpp` 里加常量，不要复用 `kTimerSave`。`Writer` 队列里保存优先于身份哈希；正在进行的 `ReplaceFileW` 不被哈希打断，哈希也不和写盘并行打同一文件。已经开始的哈希可以跑完，但它的采样内容不因排队而变成写完之后的字节。300 ms 只指 `write_markdown_file` 本体。

成功且 `followup == reload_reader` 时，界面线程在 `dirty` 已清之后调用现有的 `reload_current()`（`force_scroll`），回到排版，不留在 textarea。这是阅读优先。用户要再改就再按 Ctrl+E。v1 不提供「保存并继续」，也不让 textarea 和排版同时留着。`followup` 为 `open_pending` 或 `destroy_window` 时不要先做这次重载，直接做续行（见门闩）。

非冲突的失败（`ok == false` 且不是 `conflict`）必须留在编辑器里：

- `dirty` 保持 true。不要重载，不要 `DestroyWindow`。
- 顶栏新增 `#save-status`（见编辑器界面）显示 `message`。非模态。短句用上面写死的中文；允许在句末加一个 `HRESULT` 的 `0xXXXXXXXX`，不要把调试器和调用栈倒给用户。`compose.cpp` 的顶栏今天没有 `aria-live`，不要去找一块已经存在的区域。
- 在途时同一节点的文案是「正在保存」，忽略第二次 Ctrl+S。失败后按钮回到「保存」。
- 日志照 Observability 记一行，但不能代替这块文字。只写日志会让用户以为 Ctrl+S 已经成功，因为成功路径会离开编辑器，失败路径若毫无变化就像没按到。

#### 监视自己的写入

不在 `FileWatcher` 里加忽略名单。去抖仍是现有的 120 ms `kTimerReload`。定时器触发后，若磁盘大小 ≤ 32 MiB，把「读原始字节并 SHA-256」丢给 `Writer`（不是 `Loader`）。结果用 `WM_APP_FILEIDENTITY`（`WM_APP + 4`）回来。阈值是写回上限，不是 2 MiB 的磁盘大小：一份 1.5 MiB 的 UTF-8 存成 UTF-16 后磁盘大约 3 MiB，仍然可编辑，`ReplaceFileW` 一定会改写时间。按 2 MiB 退回 mtime 会让自己的保存再次弹出「文件已更新」。磁盘 &gt; 32 MiB 的文件我们拒绝写出，也不可编辑，才只比较大小和 `GetFileAttributesEx` 的写时间。

身份请求在发出时带上当时的 `expected_hash` 和 `save_generation`。`expected_hash` 等于发出那一刻的 `loaded_hash`，不是即将写完的 `new_hash`。`save_generation` 也取发出那一刻的值。成功的 `WM_APP_SAVED` 才把代数加一；失败和冲突都不加。`watcher.cpp` 的 `ReadDirectoryChangesW` 只按文件名匹配（`same_name`，约 44 行与 131 行），通知本身发生在替换之后，但替换前已经开始的那次读取不在这条保护里。排队改变不了它读到的字节。

`PostMessage` 的先后没有保证。结果若在 `WM_APP_SAVED` 之前回到界面线程，先排队，不要立刻比。成功回调的顺序固定为：`loaded_hash = new_hash`，代数加一，然后处理排队结果。丢弃条件是或：请求的 `save_generation` 小于这次已经成功的代数，或者读到的哈希等于该请求的 `expected_hash` 且这次保存已经成功。满足任一条就丢掉，不和 `new_hash` 比，也不弹「文件已更新」。旧采样等于 `expected_hash` 只说明读取时文件还是旧的。

写完之后的下一次目录通知才重新哈希。那一次请求的代数已经等于加一之后的值，`expected_hash` 等于 `new_hash`。只有这一次才允许和 `loaded_hash` 比。若上一次通知已经被旧采样消费，不要用旧字节补比；在新通知到来之前保持沉默。这避免把自己的保存报成外部修改。同一瞬间外部又改了一次、且没有新通知的窗口，与步骤 6 已经接受的单用户竞态相同，不加文件锁。保存失败时代数不变，排队结果仍和旧的 `loaded_hash` 比：相等则忽略，不等才是外部修改。

```cpp
enum class IdentityDecision { discard_stale, ignore, changed, conflict, missing };

struct IdentitySample {
    std::uint64_t request_generation = 0;
    std::array<unsigned char, 32> hash{};
    std::array<unsigned char, 32> expected_hash{};
    bool file_missing = false;
};

struct IdentityContext {
    std::uint64_t committed_generation = 0;
    std::array<unsigned char, 32> loaded_hash{};
    bool dirty = false;
    bool save_succeeded_after_request = false;
};

IdentityDecision decide_identity(const IdentitySample& sample, const IdentityContext& ctx);
```

`decide_identity` 放在 `src/app/identity.hpp`，不创建窗口。先判丢弃：`request_generation < committed_generation`，或 `hash == expected_hash` 且 `save_succeeded_after_request`，都返回 `discard_stale`，文件不在也一样。然后才看文件：不在为 `missing`。最后才用 `hash` 对 `loaded_hash`：相等为 `ignore`，不等且脏为 `conflict`，不等且不脏为 `changed`。测试要覆盖「旧采样的 `hash` 不等于 `new_hash` 时仍然是 `discard_stale`，不是 `changed`」。

| 条件 | 行为 |
| --- | --- |
| 请求的 `save_generation` 小于已成功保存的代数 | 丢弃。不和 `new_hash` 比，不弹横幅。已经在跑的哈希可以跑完，结果同样丢 |
| 读到的哈希等于该请求的 `expected_hash`，且该请求发出之后保存已成功 | 丢弃。只说明读取开始时还是旧文件 |
| 代数不旧，且哈希等于当前 `loaded_hash` | 忽略。成功之后的新请求里，这个 `loaded_hash` 就是 `new_hash` |
| 代数不旧，哈希不同且不脏 | 现有横幅「文件已更新」 |
| 代数不旧，哈希不同且脏 | 横幅改为冲突：保留磁盘 / 覆盖保存 / 另存为。不自动重载 |
| 保存失败，代数未加，哈希等于旧 `loaded_hash` | 忽略 |
| 保存失败，代数未加，哈希不同 | 不脏则「文件已更新」，脏则冲突横幅。比较对象是失败前的 `loaded_hash`，不是没写上的 `new_hash` |
| 文件不存在且不脏 | 现有「文件已移动或删除」。若该请求代数已旧，仍先丢弃 |
| 文件不存在且脏 | 代数已旧则先丢弃。否则允许稍后以 `allow_create` 重建，横幅说明文件已不在 |
| 磁盘 &gt; 32 MiB | 不哈希。只比较大小和写时间，沿用今天的横幅 |

#### 脏缓冲与单实例

门闩放在会调用 `begin_load` 的那一层，而不是只改几个外围调用点。今天走到 `begin_load` 的路径包括 `open_initial`、`open_link`、`go`、`reload_current`，以及它们的调用方：`WM_COPYDATA`、`pick_file`、`open-path`、`on_navigate` 里的 `file:`（`src/app/window.cpp` 约 862–866 行）、`doc.local` 的 Markdown 链接、`WM_DROPFILES` 和 `WebViewHost::enable_file_drop` 两条都进 `open_dropped`。只改其中一条拖放会漏掉另一条。

除了「保存已经成功并且 `dirty` 已清」之后的那一次 `begin_load`（`followup` 为 `reload_reader` 或 `open_pending`），所有 `begin_load` 都先经 `request_open`。`file:` 导航算在内。

```cpp
enum class OpenKind { replace_history, push_link, history_move, reload };

struct GateInput {
    bool dirty = false;
    bool save_inflight = false;
    bool dialog_open = false;
    OpenKind kind = OpenKind::replace_history;
};

enum class GateDecision { load_now, ask, remember_only };

GateDecision decide_open(const GateInput& in);
```

`decide_open` 不创建窗口，放在 `src/app/open_gate.hpp`，由 `tests/gate_test.cpp` 覆盖。`load_now` 只在不脏且没有在途保存时出现，行为与今天的 `open_initial` / `open_link` / `go` / `reload_current` 逐字相同。`ask` 是弹出对话框。`remember_only` 只替换 `pending_open` 或 `pending_close`，不叠第二个对话框，也不在在途保存上再开一个。

对话框是 `TaskDialogIndirect`（`comctl32` 已经链接）：保存、不保存、取消。归宿主，不归页面。`TaskDialogIndirect` 会嵌套派发消息；第二个进程的 `WM_COPYDATA` 是 `SendMessageW`，对话框开着时它会重入窗口过程。重入只允许把路径写进 `pending_open`，不得再开一个 TaskDialog，也不得在对话框返回前 `begin_load`。

点「保存」只是结束对话框并投递异步 `SaveRequest`，`followup` 为 `open_pending` 或 `destroy_window`。界面线程不在对话框里面同步写盘。`WM_APP_SAVED` 之后：

- 成功且 `open_pending`：`dirty` 已由成功路径清掉，再 `begin_load` 那个路径。
- 成功且 `destroy_window`：先 `settings_.save()`，再 `DestroyWindow`。这是今天 `WM_CLOSE`（约 692–696 行）里唯一保留的部分。
- 失败或冲突：留在当前文档，`dirty` 保持，不 `DestroyWindow`。冲突改走冲突横幅，`pending_open` 留着。
- 点「不保存」：丢掉缓冲和草稿，清 `dirty`，然后打开或销毁。
- 点「取消」：清掉这次的 `pending_open` 或 `pending_close`。取消关闭时不得 `DestroyWindow`。窗口保持前台（现有 `SetForegroundWindow` 仍做）。

编辑中 `reportScroll` 必须停止。textarea 的 `scrollTop` 不得写成 `session.json` 里的阅读比例。现有 `quiet` 标志在编辑期间保持不向宿主发 `scroll`。F5 和「刷新」在脏的时候走同一对话框。

`tests/gate_test.cpp` 至少断言：脏加每一种 `OpenKind` 都不是 `load_now`；`save_inflight` 或 `dialog_open` 时是 `remember_only`；一份失败的 `SaveResult` 不会把 `dirty` 从 true 改成 false。不创建 HWND。

#### 编辑器的界面与键盘

- 顶栏按钮「编辑」。快捷键 Ctrl+E。再次按下且不脏：隐藏 textarea，去掉 `article#doc` 上的隐藏，焦点回到 `#doc`（已有 `tabindex="-1"`）。脏则先问。壳里没有 `id="article"`，只有 `compose.cpp` 里的 `<article id="doc">`。不要新增第二个 id。
- textarea 的 `id="source"`，`aria-label="Markdown 源文"`，`spellcheck=false`，`wrap=soft`。字体只写 `font-family: var(--font-code)`。`page/viewer.css` 里这个变量已经是 `"JetBrains Mono", "Cascadia Mono", ui-monospace, "PingFang SC", "Microsoft YaHei UI", monospace`。不要另写一份名单，以免丢掉 JetBrains Mono。不要用思源宋体假装这是排版。宽度仍受 `--measure` 约束。
- 编辑期间隐藏的是 `#doc`，不是销毁。放弃编辑且不脏时去掉隐藏并聚焦 `#doc`。保存成功后的重载会整页导航，这是另一条路径。专注模式和 `@media print` 说的也是 `#doc` 与 `.source-editor`，不要出现 `#article`。
- 大纲点击在编辑期间禁用。没有源行映射，滚隐藏的 `#doc` 是错的。侧栏留一句「返回阅读后可使用大纲」。
- Ctrl+S 仅在 `edit_session.active` 时由 `on_key` 吃掉并保存。不脏则保存按钮无效果，不写盘。
- 编辑期间不要吃 Ctrl+F、Ctrl+K、Ctrl+\\。查找交给 textarea 的系统行为。Ctrl+P 与 Ctrl+Shift+P 在编辑会话开着时一律不打印、不导出 PDF，不论脏不脏。原因在阶段 E：`#doc` 的隐藏压过打印 CSS，而 `ShowPrintUI` 没有完成回调。不脏时先 Ctrl+E 回到阅读再打印。Ctrl+O、Alt+Left、Alt+Right、F5 走 `request_open`。
- `compose_page` 的 `<header class="topbar">` 里新增 `<span id="save-status" aria-live="polite"></span>`，放在主题按钮和 `.progress` 之间。今天的顶栏没有这个节点。脏时读「未保存」，在途读「正在保存」，失败短句、草稿失败、打印被拒绝，都只写这一处。干净且不在编辑时清空。
- 焦点：打开编辑后焦点在 textarea。返回阅读后焦点在 `#doc`，与灯箱把焦点还给图片是同一习惯。
- 不在编辑器里做语法高亮。Prism 继续只服务阅读视图。高亮 textarea 会把 2 MiB 文档的输入延迟打穿，也不是本阶段的目标。

超过 2 MiB：按钮禁用，`title` 写「超过 2 MB，只能阅读」。不创建共享缓冲。

#### 草稿

杀死进程不会走 `WM_CLOSE`。编辑期间每 2 秒，若脏，把当前 textarea 的 UTF-8（仍通过共享缓冲，消息 `{"kind":"draft","bytes":N}`）交给 `Writer` 写到：

```text
%LOCALAPPDATA%\MdViewer\drafts\<path_key 的 SHA-256 十六进制>.utf8
%LOCALAPPDATA%\MdViewer\drafts\<同一十六进制>.meta
```

界面线程不写这两个文件。`.meta` 五个字段，手写对象，不要塞进 `session.json`：

| 字段 | 含义 |
| --- | --- |
| `encoding` | 编码名 |
| `newlines` | 换行名 |
| `base_hash` | 打开时或上次成功保存时的原始文件字节 SHA-256，等于当时的 `loaded_hash`。不是草稿正文 |
| `draft_hash` | 草稿 UTF-8 正文的 SHA-256。不是磁盘上的 GB18030 或 UTF-16 |
| `draft_bytes` | 草稿 UTF-8 的字节数 |

文件名是哈希，避免把用户路径拼进文件名造成穿越。草稿不进 Roaming。

恢复时先按 `.meta` 里的编码把当前文件解成 UTF-8（走与 `read_markdown_file` 相同的规则）。先比正文，再看 `base_hash`。禁止拿 `base_hash` 和 `draft_hash` 互比，也禁止拿 GB18030 / UTF-16 磁盘字节和草稿 UTF-8 直接比。

1. 解出来的 UTF-8 与草稿正文逐字节相同：静默删除。没有未保存的差异，即使 `base_hash` 也匹配。这覆盖「保存已经落盘，草稿还没删掉」。
2. 否则文件仍在，且原始字节哈希仍等于 `base_hash`：文件没有被这次编辑覆盖。这是崩溃时最常见、也最需要恢复的情况，必须提示「有未保存的草稿」。禁止因为 `base_hash` 还对得上就静默删除。
3. 否则文件哈希已经不是 `base_hash`：提示恢复，并说明磁盘上也变了。用户确认后进入编辑并装入草稿，`dirty` 为真，`loaded_hash` 保持 `base_hash`，不要改成当前文件的哈希。步骤 6 在「磁盘哈希与 `loaded_hash` 不同」时冲突且不写。保持 `base_hash` 时二者不同，原地保存因此冲突；覆盖只能走已有的 `allow_overwrite_foreign`（横幅上的「覆盖保存」）。若把 `loaded_hash` 改成当前文件哈希，步骤 6 会认为没有外部修改，直接 `ReplaceFileW`。以「保持 `base_hash`」为准。
4. 文件不在：提示恢复。之后的保存用 `allow_create`。

保存作业在 `Writer` 上的顺序，用来堵上 2 秒去抖的空洞：

1. 先把即将落盘的那份 UTF-8 写成草稿，`draft_hash` 是这份正文，`base_hash` 仍是旧的 `loaded_hash`。
2. 再编码并 `ReplaceFileW` 或 `MoveFileExW`。
3. 成功：删掉两个草稿文件，然后才 `WM_APP_SAVED`。
4. 失败：留下第 1 步的草稿，`dirty` 保持。

因此崩溃窗口只有「替换已经成功、删除草稿还没做完」。这时磁盘解码后的 UTF-8 等于草稿，按第一条静默删除，不会提示用户用旧缓冲盖住刚写好的文件。死在替换之前则 `base_hash` 仍等于文件，必须提示恢复。

草稿写失败时 `Writer` 发 `WM_APP_DRAFT`（`WM_APP + 5`），界面用 `#save-status` 说一次「草稿没有写上」，编辑可以继续。不要只写日志。用户丢弃草稿时也删这两个文件。

### 阶段 E：直接 PDF

`WebViewHost` 增加 `print_to_pdf(path, callback)`，`QueryInterface` 到 `ICoreWebView2_7`。设置：

- 背景开启，否则纸色会变成白（打印 CSS 已经把背景设成白，阅读屏的米色不进 PDF，这是对的，与 `@media print` 一致）
- 页眉页脚关闭。否则页眉会印出 `https://page.local/page-N.html`
- 纸张 A4（宽 8.27 英寸，高 11.69 英寸），边距 0.6 英寸，缩放 1，纵向
- 不弹 `ShowPrintUI`

调用入口是阅读菜单里的「导出 PDF」和 Ctrl+Shift+P。Ctrl+P 仍是 `print_page()`。今天的 `App::on_key` 是 `if (ctrl && key == 'P')` 就打印并返回（约 949–951 行），`shift` 被丢掉。必须先写 Ctrl 且 Shift 且无 Alt 的 P，再写 Ctrl 且无 Shift 且无 Alt 的 P。反了的话 Ctrl+Shift+P 永远到不了。

编辑会话开着时，Ctrl+P 和「导出 PDF」都拒绝，不论脏不脏。`#save-status` 写「先返回阅读再打印」。不在 `PrintToPdf` 或 `print_page` 之前临时去掉 `#doc` 的隐藏。`page/viewer.css` 第 171 行是 `[hidden] { display: none !important; }`，压过 `@media print` 里没有 `!important` 的 `article { display: block }`（约 1118 行）。现有 `print_page` 走 `ICoreWebView2_16::ShowPrintUI`（`host.cpp` 约 443–449 行），这个方法没有完成回调；对话框关掉之后没有可靠的恢复点。不脏的会话先 Ctrl+E 回到阅读，排版页就是当时的正文，然后再打印。

`.source-editor` 仍加入 `@media print` 的 `display: none` 列表（约 1100 行起，与顶栏、大纲、旁注、查找、调色板、横幅、灯箱一起）。这只避免会话外残留的 textarea 被印出来，不能把带 `hidden` 的 `#doc` 露出来。不要写 `#article`。HTML 导出克隆 DOM，不受 `hidden` 影响，仍只在脏时拒绝，见阶段 H。

保存对话框用 `GetSaveFileNameW`，过滤器 `*.pdf`，标志包含 `OFN_OVERWRITEPROMPT`。不要把 `PrintToPdf` 直接写到用户选中的路径：先写同目录的 `.<文件名>.pdf.mdv-tmp`。成功再用「目标已存在则 `ReplaceFileW`，否则 `MoveFileExW`」。失败只删除这个临时文件。HRESULT 在创建临时文件之前失败时，不要 `DeleteFileW` 用户原来的 PDF。文件长度为 0 也只删临时文件。成功无模态庆祝，`#save-status` 短暂写「已导出」。阶段 H 用同一条「失败只删本次临时文件」的规则。

不在此阶段做「选择打印机纸张」。直接 PDF 只有 A4。Letter 不在本计划内；若以后另做，放在已有的「阅读」弹出层，不放进 Win32 对话框。

### 阶段 F：任务勾选

只在阶段 D 的写盘函数可用之后做。阅读视图里的复选框可以点，但不打开 textarea。

`md_html` 仍负责 HTML，并且继续输出 `disabled`。另一次 `md_parse` 只收集列表项。标志必须和 `render_markdown` 相同：`MD_DIALECT_GITHUB | MD_FLAG_NOHTML | MD_FLAG_LATEXMATHSPANS`。标志不一致时数量对不上，勾选会整页禁用；这是失败闭合，但调用点要把这组标志写死，不能另选一套。

```cpp
struct TaskMark {
    std::size_t offset = 0; // 相对交给 md_parse 的 UTF-8
    char mark = ' ';        // ' ', 'x', 'X'
};
std::vector<TaskMark> collect_task_marks(std::string_view utf8);
```

输入是未剥离前置信息的全文，这样偏移和 `SourceSnapshot.utf8` 一致。前置信息里若偶然有任务列表，HTML 里不会有对应复选框。两边数量不一致就一个 `data-offset` 都不写，勾选整体禁用。不要按顺序猜。

数量一致时，按文档顺序给每个 `input.task-list-item-checkbox` 加上 `data-offset`，并去掉 `disabled`。点击发：

```json
{"kind":"toggle-task","offset":128}
```

`offset` 用现有的 `json_number`。先检查 `offset < utf8.size()`，再读那个字节。不是空格、`x` 或 `X` 就不写。翻转规则：空格变成 `x`，`x` 或 `X` 变成空格。

这次写盘不走 textarea 的换行策略。`SaveRequest::newline_policy` 为 `preserve`，因此混合换行也不会被拒绝，更不会整份收成 LF。在快照 UTF-8 里只改这一个字节，再按原编码输出。写之前用同一套 `preserve` 把未翻转的快照编码一次：结果必须等于读入时的原始文件字节，否则放弃并提示「无法只改这一个标记，没有写入。」均匀 CRLF 不能靠「前面不是 CR 的 LF 才替换」去碰运气。测试要求混合换行的文件在勾选之后，磁盘上只有那一个标记字节变化（UTF-16 则是该码元的两个字节，BOM 和其他字节不动）。

阅读视图里的复选框可以立刻写盘，只改那一个字节。不可编辑（&gt; 2 MiB）、欢迎页、错误页、或编辑会话正脏：不去掉 `disabled`。不把勾选收成「仅编辑会话打开」。内存里留一次撤销：只记住上一偏移和旧字节，Ctrl+Z 在阅读视图且没有编辑会话时写回。不做撤销栈。

这次 `md_parse` 对 1 MiB 文件的额外成本目标 &lt; 20 ms，在 `Loader` 线程，不在界面线程。不可编辑的大文件跳过收集。

### 阶段 G：Mermaid 试验

默认不进安装包。单独的 PR，结果要么留下懒加载，要么把包和调用删掉并在 PR 说明里写失败原因。

通过标准，全部满足才算通过：

1. 用开发机上的 esbuild 把固定版本打成 `page/mermaid.bundle.js`。脚本仿 `scripts/bundle-prism.js`，运行时没有 Node。
2. 打包后文件 ≤ 1.5 MiB。
3. 在生产 CSP（上面那串，一个指令都不改）下打开试验页。控制台没有 CSP 违规。不需要 `'unsafe-eval'`、`blob:`、`data:` 脚本、Worker。`worker-src` 未设置时会退回 `script-src`，而 `script-src` 只有 `asset.local`，因此 blob worker 失败即整项失败。不要为了过关去加 `worker-src`。
4. 一幅流程图和一幅时序图出现 SVG。首次执行 ≤ 1.5 s，之后单图 ≤ 500 ms。这是在开发机上的人工记录，写进 PR，不做成性能监控。
5. 图中标签含 `<img onerror>`、`javascript:` 链接和 HTML 点击时，没有脚本执行，`on_navigate` 也不会去 `ShellExecute` 一个非 http(s) URL。Mermaid 历史上会把标签当 HTML，而 `frame-src 'none'` 意味着不能把它关进 iframe。CSP 若挡不住，就算失败。
6. 没有 mermaid 围栏的文档不得出现该脚本的请求。判定必须发生在 `renderProse` / `renderCode` 之前。`rawLanguage`（`page/viewer.js` 约 560 行）能从 `language-mermaid` 取出名字；今天 `cjkRatio > 0.3`（约 728 行）会把中文流程图送进 `renderProse`，空行变成 `span.gap`，原文只留在闭包 `sources` 里，外面拿不到。中文标签超过 30% 是这份阅读器的常见输入。因此：`rawLanguage` 去掉大小写后是 `mermaid` 时，不要当散文，也不要折叠进 `figure.block-text` 之后再丢空行；把原始 `textContent` 写在该 `pre` 的 `data-source` 上，然后再按「存在这种围栏才插入脚本」。`sources` 这个闭包不是公共 API。其他语言仍按今天的 30% 规则。
7. 默认 `compose_page` 脚本列表仍只有 `prism.min.js`、`math.js`、`viewer.js`。Mermaid 不在其中。

失败则产品里没有 Mermaid。不留「半个开关」。

### 阶段 H：单文件 HTML

晚于数学，这样公式已经是 MathML。不导出 `page-N.html`：那份缓存含有壳、CSP 和 `doc.local`。也不导出 `#doc` 的现场 `innerHTML`。`viewer.js` 会把围栏包进带复制、换行、行号、折叠的 `figure`（约 723–789 行），表格外面包滚动框，高亮和批注用 `mark.user-mark` / `mark.user-note`（约 1655–1680 行），提示块会插入标题。这些不能冻进一份没有脚本的文件里。

`WebViewHost::execute` 今天把完成回调传成 `nullptr`（`src/webview/host.cpp` 约 437–440 行）。导出使用新的 `execute_with_result`。页面函数 `window.mdvExportHtml()` 克隆 `#doc` 再返回字符串，宿主不自己拼选择器：

- 去掉 `.block-bar`、`.block-more`、`.table-fade`、`.anchor`。
- 解开 `mark.user-mark` 和 `mark.user-note`，留下里面的文字。高亮和批注不进导出文件。
- 解开 `figure.block`，只留里面的 `pre`。`viewer.js` 在 `renderProse` / `renderCode` 之前给每个围栏写 `data-source`（原始 `textContent`）。导出用这个属性恢复正文，避免散文路径把空行变成 `span.gap`。
- 解开表格外的滚动框，只留 `table`。去掉 `is-folded`。
- 保留已经排好的 MathML、扁平前置信息、提示块的正文。不保留查找、灯箱、侧栏、顶栏。

返回值超过 2 MiB 就失败，界面用 `#save-status`：「导出内容超过 2 MB，没有写出。」这是用户能看见的限制，不是只写在日志里。

解码这个回调的是新的 `decode_json_string`（`src/platform/json_scan.hpp`）。WebView2 的 `ExecuteScript` 结果是 JSON。`settings.cpp` 的 `parse_string` 碰到 `\u` 会跳过四位十六进制然后写入 `?`（约 186–191 行），不能用来解 HTML。新解码器必须把 `\uXXXX` 收成码点，包括代理项对。`session.json` 那个解析器保持原样，两套不要混。这仍不是引进 JSON 库的理由。

图片和样式：

1. 脏则拒绝。门闩在阶段 D，不依赖 PDF 那一笔。编辑会话开着但不脏时仍可导出：克隆的是 `#doc` 的 DOM，`hidden` 不会把正文变成空。打印和 PDF 在会话开着时拒绝，那是绘制问题，不要抄到这里。
2. 宿主处理 `https://doc.local/...` 时不得只用 `link_from_doc_url`。那个函数（`window.cpp` 约 223–243 行）是 `(root / percent_decode(rest)).lexically_normal()`，没有 `rewrite.cpp` 里 `is_within` 对 `..` 的拒绝（约 158–169 行，现在在匿名命名空间）。`https://doc.local/../../secret` 和 `%2e%2e%2f` 会跑出 `doc_root_`。GitHub 方言的宽松自动链接能把这种 URL 带进正文。虚拟主机映射有目录边界，这条新的读文件路径必须自己再查一次。
3. 解码后 `lexically_normal`，再 `weakly_canonical`，然后必须通过提到头文件里的 `is_within(doc_root, canonical)`。`is_within` 从 `rewrite.cpp` 的匿名命名空间挪到 `src/document/rewrite.hpp`。不通过的 URL 留成纯文本文件名，不读盘。
4. 通过的本地文件 ≤ 512 KiB 才改成 `data:`。更大的不读进文件，同样留成文件名。总输出 &gt; 8 MiB 则失败，`#save-status` 写「导出内容超过 8 MB，没有写出。」
5. 写出路径用阶段 E 的临时文件规则：先写 `.mdv-tmp`，成功再替换；失败只删临时文件，不删用户已经选中的 HTML。
6. 内联的 CSS 只有：当前 `data-theme` 已经解析出来的 `--bg`、`--surface`、`--text`、`--text-2`、`--line`、`--code-bg`、`--accent`、推导出的 `--accent-soft`，以及正文、标题、列表、引用、代码、表格、前置信息、提示块、`x-equation` 的规则。不要内联查找、灯箱、侧栏、顶栏，也不要为了导出去内联 `@media print`。不内联 `viewer.js`。
7. 不内联思源宋体。两份 woff2 已约 6.4 MiB，Base64 后约 8.5 MiB，超出上面的上限。`font-family` 栈保留。字体子集不在本计划内。

长图仍然不做。测试 `export_doc_local_parent_is_not_read` 用 `doc.local/..%2F..%2F` 断言没有打开根外路径。`json_string_decodes_unicode_escape` 覆盖 `\uXXXX`。

### 前端文件怎么放

允许多个 `https://asset.local/*.js`。默认列表是 `prism.min.js`、`math.js`、`viewer.js`。`editor.js` 和 KaTeX、Mermaid 都动态插入。不要为了这个上 Vite，也不要在数学落地时就上 esbuild。`viewer.js` 已有 1653 行，新行为放进新文件，而不是再往里堆。

esbuild 只在阶段 G 的打包脚本里出现，并且只在试验通过时把产物留在 `page/`。失败的 PR 不把 esbuild 配置留成半套工具链。

每次改 `page/` 都把 `MDV_ASSET_VERSION` 加一。

### IPC 一览

现有 kind 保持字符串，宿主侧改成枚举，避免再散落 `*kind == "scroll"` 时打错一个字。

| kind | 方向 | 阶段 | 载荷 |
| --- | --- | --- | --- |
| `scroll` `theme` `open` `open-path` `reload` | 页 → 宿主 | 已有 | 不变。`theme` 在阶段 C 可带三个颜色 |
| `ready` | 页 → 宿主 | 已有 | 继续忽略 |
| `save` | 页 → 宿主 | D | `bytes` 数字。正文在共享缓冲 |
| `save-as` | 页 → 宿主 | D | 无路径 |
| `save-overwrite` | 页 → 宿主 | D | 冲突后的明确覆盖 |
| `save-rejected` | 页 → 宿主 | D | `reason` |
| `draft` | 页 → 宿主 | D | `bytes` |
| `toggle-task` | 页 → 宿主 | F | `offset` |
| `export-pdf` | 页 → 宿主 | E | 无 |
| `export-html` | 页 → 宿主 | H | 无 |

宿主 → 页仍是 `window.mdvXxx&&window.mdvXxx(...)`。新增 `mdvSiblings`、`mdvEditDenied`、`mdvConflict`、`mdvQuickOpen`。参数只有数字、枚举式短字符串和已转义的文件名列表。

什么时候才该上真正的 JSON 库：控制消息种类超过大约 25 种，或者必须解析嵌套的用户文档，或者这个 8 KiB 扁平解析器再出一次转义缺陷。在那之前，一个枚举加现有解析器，再加 `decode_json_string`，是够的。这个解码器给 `ExecuteScript` 回调用，必须处理 `\uXXXX`。不要复用 `settings.cpp` 里把 `\u` 写成 `?` 的分支。阶段 D 的正文不参与这个判断，它走共享缓冲。`.meta` 只有五个扁平字段，用保存设置那种小对象即可。

### 数据流：保存

```mermaid
sequenceDiagram
  participant User
  participant Page as textarea
  participant UI as App 界面线程
  participant Writer as Writer 线程
  participant Disk as 用户文件
  participant Watch as FileWatcher

  User->>Page: Ctrl+S
  Page->>Page: TextEncoder 写入共享缓冲
  Page->>UI: kind save, bytes N
  UI->>UI: 核对 path 与 current_
  UI->>Writer: SaveRequest
  Writer->>Disk: 哈希原始字节
  alt 哈希与 loaded_hash 不同
    Writer->>UI: conflict
    UI->>Page: 冲突横幅，dirty 保持
  else 可写
    Writer->>Writer: 先把即将落盘的 UTF-8 写成草稿
    Writer->>Disk: 临时文件，已存在则 ReplaceFileW，否则 MoveFileExW
    Writer->>Writer: 成功后删除草稿
    Writer->>UI: WM_APP_SAVED ok, new_hash
    UI->>UI: loaded_hash = new_hash, dirty = false
    UI->>UI: followup 才 begin_load
    Watch->>UI: 替换前可能已经开始的读取
    UI->>UI: 代数小于这次成功，或哈希等于 expected_hash，丢弃
    Note over UI: 不和 new_hash 比
    Watch->>UI: 成功之后的新目录通知
    UI->>Writer: 新的 save_generation，expected_hash 等于 new_hash
    Writer->>UI: 哈希等于 loaded_hash
    UI->>UI: 忽略，不显示横幅
  end
```

## API / Interface Changes

### C++

`FileText`、`SaveRequest`、`SaveResult`、`SourceSnapshot`、`TaskMark`、`decide_open`、`decide_identity` 见上。`render_markdown` 的签名可以不变；前置信息的剥离放在它内部，另外导出：

```cpp
struct Frontmatter {
    std::vector<std::pair<std::string, std::string>> fields;
    std::size_t prefix_bytes = 0;
};

std::optional<Frontmatter> split_frontmatter(std::string_view utf8);
std::vector<TaskMark> collect_task_marks(std::string_view utf8);
bool is_within(const std::filesystem::path& root, const std::filesystem::path& target);
std::optional<std::string> decode_json_string(std::string_view json_literal);
```

`is_within` 从 `rewrite.cpp` 的匿名命名空间提升到 `rewrite.hpp`，行为保持：相对路径里出现 `..` 就拒绝。`decode_json_string` 不放进 `settings.cpp`。

`ComposeOptions` 增加 `encoding_label`、`newline_label`、`char_count`。空字符串时不输出属性，与现有 `append_attr` 一致。

`WebViewHost`：

```cpp
void post_shared_buffer(std::wstring additional_json,
                        std::function<void(bool ok)> done);
void execute_with_result(const std::wstring& script,
                         std::function<void(HRESULT hr, std::string json)> done);
void print_to_pdf(const std::filesystem::path& path,
                  std::function<void(bool ok, HRESULT hr)> done);
```

现有 `execute` 继续把完成回调传 `nullptr`，给不需要结果的 `mdvFind` 一类调用。导出 HTML 必须走 `execute_with_result`。`print_to_pdf` 的路径是临时文件，不是用户对话框里的最终路径。

`post_shared_buffer` 内部持有唯一的 `ICoreWebView2SharedBuffer`。第二次调用先 `Close` 前一份。`on_message` 的回调签名不变（仍是 `string_view` JSON）。共享缓冲的字节不经过这个回调；保存时宿主从自己持有的缓冲读。页面约定「先写入再 postMessage」。不要两份副本。

`Loader` 不加保存槽。现有单槽 `pending` 只服务 `build()`。`Writer` 是另一条线程：保存和草稿优先，身份哈希不与 `ReplaceFileW` 并行。已经开始的哈希可以跑完；请求代数小于成功保存的结果由 `decide_identity` 丢掉，不和 `new_hash` 比。加载结果的 `generation` 对不上就丢弃，这与今天一样；丢弃加载不得清掉 `dirty`。

`App::on_key` 的新键：Ctrl+E、Ctrl+S、Ctrl+O、Ctrl+Shift+P。Ctrl+Shift+P 的判断写在无 Shift 的 Ctrl+P 之前。编辑会话开着时这两个打印键都不调用 `print_page` 或 `print_to_pdf`。吃键规则见阶段 D 和阶段 E。

### 页面

`window.mdvSiblings`、`window.mdvQuickOpen`、`window.mdvEditDenied`、`window.mdvConflict` 挂到 `window`，与现有 `mdvFind` 一样由宿主调用。编辑逻辑在 `page/editor.js`，阅读逻辑留在 `page/viewer.js`。

`body.zen`、`.doc-stat`、`.frontmatter`、`.source-editor` 加在 `page/viewer.css`。打印选择器补上 `.source-editor` 和 `.doc-stat`（统计不必印进 PDF）。

### 行为不变的合同

- `MD_FLAG_NOHTML` 继续开。
- CSP 字符串继续与 `compose.cpp` 里现在的那条一致。`tests/render_test.cpp` 已检查存在 CSP；阶段 B 的测试改成检查不包含 `unsafe-inline` 和 `unsafe-eval`。
- 虚拟主机集合仍是三个名字。
- `extend_frame` 的边距不变。
- Ctrl+P 仍调用 `print_page`。
- 高亮键 `mdv-marks:`、批注键 `mdv-notes:`、`mdv-reading`、`mdv-recent` 的含义不变。

## Data Model Changes

三处存储的分工保持，只加草稿目录。

| 存储 | 路径或键 | 内容 | 本文 |
| --- | --- | --- | --- |
| `session.json` | `%APPDATA%\MdViewer\session.json` | 缩放、窗口矩形、`scroll` 映射（`path_key` → 0–1） | 架构不变。编辑期间不写 scroll。不要把编码或 dirty 放进来 |
| WebView2 localStorage | `%LOCALAPPDATA%\MdViewer\WebView2` | `mdv-reading`、`mdv-recent`、`mdv-marks:`、`mdv-notes:` | `mdv-reading.custom` 的字段是 `bg`、`surface`、`text`、`text2`、`line`、`codeBg`、`accent`、`frame`，值仅 `#RRGGBB`。前七个只在页面，`frame` 连同 `bg` 和 `text`（消息里叫 `ink`）送给标题栏。C++ 不落盘这些颜色。高亮和批注仍不写回文件。另存为新路径后，旧键不跟随 |
| 页面缓存 | `%LOCALAPPDATA%\MdViewer\cache\page-N.html` | 可丢弃的排版 | 不变。不是用户的源文 |
| 进程内 `SourceSnapshot` | `App` | 当前可编辑 UTF-8、编码、换行、`loaded_hash` | 新的。换文件即释放 |
| 草稿 | `%LOCALAPPDATA%\MdViewer\drafts\*.utf8` 与 `.meta` | 崩溃前的未保存 UTF-8 | 新的。`.meta` 有 `base_hash` 与 `draft_hash`。成功落盘后由 `Writer` 在 `WM_APP_SAVED` 之前删除 |

`session.json` 的写入仍用现有 800 ms `kTimerSave`。文档保存不用这个定时器，也不要用那种「删掉目标再改名」的替换。

迁移：没有。旧的 `session.json` 缺新字段也能读，因为不新增字段。旧 localStorage 没有 `custom` 就继续三套主题。草稿目录不存在就创建（`local_directory()` 的模式已在 `paths.cpp`）。

崩溃：

- 死在替换之前：原文件在，`base_hash` 仍等于文件。下次打开必须提示恢复，不得静默删除。
- 死在替换成功、草稿删除之前：磁盘按记录的编码解成 UTF-8 后与草稿正文相同，静默删除。不拿磁盘编码字节和草稿 UTF-8 直接比。
- 打开时磁盘已变（文件哈希不是 `base_hash`，解码后的 UTF-8 也不同于草稿）：提示恢复。确认后 `loaded_hash` 仍是 `base_hash`，不是当前文件哈希。紧接着的原地保存走步骤 6 的冲突，不写入。
- 死在加载中：与今天一样，没有半份源文。缓存里的 `page-N.html` 可丢。

`WM_COPYDATA` 不携带文档内容，只携带路径。脏缓冲时路径进 `pending_open`，不进磁盘。

## Alternatives Considered

### 1. Typora 式就地排版编辑

双击段落，换成 textarea，再把 Markdown 拼回去。被否。`md_html` 没有源映射，段落往返会改动空白、表格和任务列表。阶段 F 表明：只有 md4c 明确给出偏移的那一个字节才允许结构化写回。代价是源文模式不像「写作应用」。这是阅读器加一个编辑器，不是反过来。

### 2. Obsidian 式库、标签、分栏，以及把 Ctrl+P 做成快速打开

被否。单 WebView、单 `FileWatcher`、单份内存历史、一个 `doc.local` 根，是这个程序的形状。标签页会把 `current_`、`loaded_hash`、脏位和 `WM_COPYDATA` 变成一组，而第二个进程的协议只有一条路径。Ctrl+P 已经是打印。快速打开用空着的 Ctrl+O，范围只限最近文件和当前目录，不扫描库。

### 3. 用正则或 Markdown-it 替换 md4c 来获得源映射

被否。渲染测试、`MD_FLAG_NOHTML`、标题 id、`rewrite_local_urls` 都绑在 md4c 的 HTML 上。换解析器是另一次产品，不是升级。数学标志和 `task_mark_offset` 已经在 0.5.2 里。

### 4. 把正文放进 `postMessage` 的 JSON

被否。`json_string` 会在正文里第一次出现 `"text"` 时切错，也不解码转义。32 MiB 量级的转义还会把界面线程打满。共享缓冲是 SDK 1.0.4258.31 已有的接口，失败就禁用编辑。8 KiB 是控制消息的天花板。

### 5. 为公式放宽 CSP，或用 KaTeX 的 HTML 字体栈

被否。`'unsafe-inline'` 会让以后任何一次 HTML 注入变成样式外带；`'unsafe-eval'` 是 Mermaid 一类库常用的缺口。MathML 加系统数学字体满足「离线、无新字体、CSP 不动」。公式外观不如 KaTeX 的 HTML 细，这是明确代价。

### 6. 底栏、Mica、任意主题 CSS、长图

被否。统计放进已有顶栏是因为编码必须从 C++ 来到页面，而顶栏已经在 `compose_page` 里。Mica 与 `extend_frame` 的注释相矛盾：负边距在 Windows 10 上会丢标题填充。任意 CSS 与 `img-src https:` 冲突。长图没有可靠的 WebView2 捕获路径；Canvas 光栅化会丢掉现在这套 CJK 衬线。PDF 走打印介质，已经是产品里的纸面。

### 7. 保存时一律转成 UTF-8

被否。阅读器今天承诺能打开 GB18030 和带 BOM 的 UTF-16。原地保存若换编码，用户的其他编辑器和下一次 diff 都会坏。ANSI 表示不了的字符是硬错误，另存为 UTF-8 必须单独确认。

## Security & Privacy Considerations

威胁模型不变：用户打开本地文件，文件不是程序，程序不上传。新增的是「这个程序会改用户的文件」。

| 威胁 | 严重性 | 处理 |
| --- | --- | --- |
| Markdown 里的原始 HTML / 脚本 | 高 | 保持 `MD_FLAG_NOHTML`。阶段 B 的测试同时断言 `<script>` 仍被转义 |
| 为库放宽 CSP | 高 | 不放宽。Mermaid 过不了就删除 |
| Mermaid 把标签当 HTML，又不能用 iframe（`frame-src 'none'`） | 高 | 阶段 G 的攻击样本。失败则功能不存在 |
| 页面指定任意路径写盘 | 高 | `{kind:"save"}` 只写 `current_`。另存为的路径只来自系统对话框 |
| 过期 `LoadResult` 把缓冲绑到别的文件 | 高 | `generation` 加上路径再比较一次 |
| `settings.cpp` 那种先删后改名 | 高 | 目标已存在用 `ReplaceFileW`，不存在用 `MoveFileExW`。失败只删临时文件。设置文件不在本文里顺手重写 |
| ANSI 转换用了「最接近字符」悄悄改字 | 高 | `WC_NO_BEST_FIT_CHARS`，失败不写 |
| 共享缓冲被页面写满垃圾 | 中 | 页面是 `asset.local` 上的自己的脚本。文档内容跑不了脚本。仍检查 NUL、长度、编码 |
| 打开文档导致的远程图片请求 | 中 | 今天已存在（`img-src https: http:`）。本文不扩大，主题也不新开 `url()` |
| 草稿把正文写在本地 | 中 | 只写 LOCALAPPDATA，不写 Roaming，日志不写正文。与用户自己的文件同一信任级别 |
| 勾选任务写错字节或重排换行 | 中 | 偏移先做范围检查，字节必须是 ` ` / `x` / `X`。数量不一致则整页禁用。`newline_policy` 为 `preserve`，回编码与原文件不一致就放弃 |
| 导出 HTML 时读出 `doc_root_` 之外的文件 | 高 | `link_from_doc_url` 不够。解码、`weakly_canonical` 之后必须 `is_within`。不通过则不读盘 |
| 高亮和批注被同步或写进仓库 | 低 | 不改变 localStorage 方案，不写回 |
| `WM_COPYDATA` 被同桌面其他进程用来切换打开的文件 | 低 | 今天已经如此。协议不扩展为携带正文。脏缓冲时至少不会丢编辑 |
| 自定义颜色字符串注入标题栏绘制 | 低 | 只接受 6 位十六进制，再转 `COLORREF` |

日志里不写文档内容、高亮、批注、共享缓冲。路径可以写进本地日志（见下节），因为那是用户自己的机器。

编辑器不增加网络权限。`connect-src 'none'` 维持。KaTeX 与 Mermaid 都是打包进 `assets/` 的文件。

## Observability

没有遥测，也不要加。这是离线阅读器。

本地日志，默认开，只记失败：

- 路径：`%LOCALAPPDATA%\MdViewer\logs\md-viewer.log`
- 滚动两个文件，各 256 KiB
- 行内容：时间、阶段标签（`save`、`pdf`、`webview`、`edit-channel`）、HRESULT 或 `SaveResult.message`、文件名
- 不记正文、不记哈希原文以外的字节、不记 localStorage
- 启动时不弹控制台。`--debug-log` 今天会被 `initial_path` 当成「以 `-` 开头的参数跳过」，可以继续跳过；详细日志用环境变量 `MDV_DEBUG=1` 额外记下共享缓冲 QI 失败和 Mermaid 不会有的加载。不要新占命令行位置，以免和「第一个非选项参数是文件」冲突

没有指标后端，没有告警。保存超过 300 ms 时在调试日志里记毫秒数，方便以后看要不要再挪线程，不对用户显示。

测试是主要的观察手段。下面每个名字都是 `expect` 风格的用例，加进现有或新的 exe，并在 `CMakeLists.txt` 里 `add_test`。

`tests/platform_test.cpp`：

- `read_reports_utf8`
- `read_reports_utf8_bom`（现有用例只检查 BOM 被剥掉，补上 `encoding == utf8_bom`）
- `read_reports_utf16_le_bom`
- `read_reports_utf16_be_bom`
- `read_reports_gb18030`
- `newline_lf_detected`
- `newline_crlf_detected`
- `newline_mixed_detected`
- `newline_cr_only_detected`

新的 `tests/save_test.cpp`（链接 `encoding.cpp`、`save.cpp`、`bcrypt`）：

- `roundtrip_utf8_bom_keeps_bom`
- `roundtrip_utf16_le_bytes_stable`
- `roundtrip_gb18030_bytes_stable`
- `acp_unrepresentable_does_not_write`
- `crlf_restored_from_lf_textarea_buffer`
- `mixed_newlines_refused_without_flag`
- `mixed_newlines_lf_when_flag_set`
- `nul_in_utf8_does_not_write`
- `encoded_over_32mib_refused`
- `conflict_when_hash_differs`
- `same_hash_is_not_external_change`
- `failed_replace_leaves_original`（返回失败且目标字节未变）
- `create_missing_target`
- `create_failure_leaves_no_tmp`
- `draft_prompts_when_base_hash_matches`
- `draft_silent_delete_only_when_decoded_utf8_matches`
- `draft_restore_foreign_disk_keeps_base_hash`（文件哈希不是 `base_hash` 时，恢复后的 `loaded_hash` 仍是 `base_hash`；紧接着的原地保存不写，与 `conflict_when_hash_differs` 同一条件）
- `stale_identity_sample_is_discarded`（`request_generation` 小于已成功的代数，或哈希等于 `expected_hash` 且保存已成功：`discard_stale`。旧字节不等于 `new_hash` 时不得返回 `changed`）
- `fresh_identity_matching_new_hash_is_ignored`
- `failed_save_identity_uses_old_loaded_hash`
- `task_toggle_mixed_newlines_changes_one_byte`（阶段 F，可与渲染测试对标志，写盘断言在这里）
- `json_string_decodes_unicode_escape`（`\uXXXX` 不得变成 `?`）
- `export_doc_local_parent_is_not_read`
- `cr_only_marked_not_editable` 可以留在平台测试

新的 `tests/gate_test.cpp`：

- `dirty_blocks_every_open_kind`
- `inflight_save_only_remembers_pending`
- `failed_save_keeps_dirty`

`tests/render_test.cpp`：

- `latex_emits_x_equation`
- `latex_display_type_attribute`
- `dollar_inside_code_span_not_equation`
- `nohtml_still_escaped_when_latex_on`
- `csp_rejects_unsafe_inline_and_unsafe_eval`（锁住整段策略文本）
- `frontmatter_flat_becomes_card_and_skips_body`
- `thematic_break_before_heading_not_stripped`
- `frontmatter_nested_yaml_not_stripped`
- `task_offsets_match_marks`（阶段 F，标志与 `render_markdown` 相同）
- `task_count_mismatch_yields_no_offsets`（阶段 F）
- `task_flags_mismatch_emits_no_offsets`（阶段 F）

数学的视觉效果和 Mermaid 试验不做成 ctest。它们依赖 WebView，仓库的测试故意不开窗口（`docs/语言与实现.md` 已说明）。

## Rollout Plan

没有服务端开关。能力在运行时探测，失败则该按钮不出现或禁用。

| 能力 | 探测 | 失败时 |
| --- | --- | --- |
| 编辑 | `ICoreWebView2Environment12` 与 `ICoreWebView2_17` | 阅读正常，「编辑」禁用，文案说明运行时过旧 |
| PDF | `ICoreWebView2_7` | 「导出 PDF」禁用。Ctrl+P 仍在 |
| 数学 | `katex.min.js` 的 `load` / `error` | `<x-equation>` 保持原文 |
| Mermaid | 阶段 G 没通过则代码里没有调用 | 围栏保持现在的代码块样式 |
| 草稿 | 目录可写 | 编辑仍可用。写失败由 `WM_APP_DRAFT` 走到 `#save-status`「草稿没有写上」，不能只写日志 |

发布顺序就是阶段 A → H。每一阶段合并前：`ctest --test-dir build --output-on-failure` 通过；若动了 `page/`，`MDV_ASSET_VERSION` 增加。安装方式仍是替换 zip 里的 exe 和 `assets/`。回滚是发上一份 zip，或 revert 该阶段的 PR。不要用长期的编译宏把半成品留在默认构建里。阶段 G 是唯一允许以「删除功能」作为成功合并的阶段。

Windows 10 与 11 都要手动点一次：打开 GB18030 文件、进入编辑、保存、确认外部编辑器看到的仍是 GB18030；再在 Windows 10 上看标题栏填充是否还在（防止有人顺手改了 `MARGINS`）。没有自动 UI 测试。

脏数据回滚：目标已存在时 `ReplaceFileW` 失败，原文件还在；目标不存在时失败只删临时文件。不写 `.bak` 长期堆积。用户要的上一份内容在冲突路径里由「不要覆盖」保证，而不是靠备份文件。PDF 和 HTML 同样先写临时文件，失败不删除用户选中的已有文件。

## Open Questions

五项都已决定（2026-10-29）。没有仍开着的问题。

1. **已决定（2026-10-29）：** 保存成功后回到排版阅读。v1 不保留 textarea，也不提供「保存并继续」。
2. **已决定（2026-10-29）：** 2 MiB 编辑上限不暴露成设置。超过 2 MiB 的文件在本程序里只读。
3. **已决定（2026-10-29）：** 直接 PDF 只有 A4。Letter 不在本计划内；若以后另做，放在已有的「阅读」弹出层，不放进 Win32 对话框。
4. **已决定（2026-10-29）：** 阅读视图可以勾选任务并立刻写下那一个字节。一次 Ctrl+Z 撤销。超过 2 MiB，或编辑会话正脏时，复选框保持 `disabled`。
5. **已决定（2026-10-29）：** 单文件 HTML 不嵌入思源宋体 woff2。以后的字体子集不在本计划内。

## 风险

| 风险 | 严重性 | 缓解 |
| --- | --- | --- |
| textarea 吃掉 CRLF，保存把整文件改成 LF | 高 | 按 `NewlineStyle` 在编码前恢复；混合换行必须显式确认 |
| `json_string` 被用来传正文 | 高 | 8 KiB 上限；正文只在共享缓冲 |
| 保存触发「文件已更新」，用户一点刷新盖掉刚刚的内容 | 高 | 磁盘 ≤ 32 MiB 都哈希。替换前读到的旧采样在成功后丢弃，不和 `new_hash` 比。只有成功之后的新通知才和 `new_hash` 比 |
| `WM_COPYDATA`、`file:` 或另一条拖放在脏时直接 `begin_load` | 高 | 除保存成功后的那一次，所有 `begin_load` 走 `decide_open`。两条拖放都进 `open_dropped` |
| 设置文件那种删除后改名被复制到用户文档 | 高 | 已存在用 `ReplaceFileW`，不存在用 `MoveFileExW`。失败只删临时文件 |
| 草稿因为 `base_hash` 仍匹配被静默删掉 | 高 | 先比解码后的 UTF-8 与草稿正文，相同才静默删除。否则 `base_hash` 仍匹配必须提示 |
| 磁盘已变时恢复草稿，下一步保存盖掉外部修改 | 高 | 恢复后 `loaded_hash` 保持 `base_hash`，不改成当前文件哈希。步骤 6 因此冲突且不写 |
| 前置信息剥离使 `task_mark_offset` 错位，或勾选重排换行 | 中 | 任务解析用未剥离的缓冲和同一组 parser flags。`preserve` 写回；回编码不一致则放弃 |
| KaTeX HTML 样式被 CSP 丢掉后公式重叠，有人提议放宽 CSP | 中 | 只走 MathML；测试锁住 CSP 文本 |
| 编辑期间滚动上报把阅读位置写成 0 或 textarea 比例 | 中 | 编辑时不发 `scroll` |
| `on_parsed` 里 `ExecuteScript` 打到旧页面 | 中 | 兄弟列表和源文缓冲都在导航完成之后 |
| 草稿与刚写好的文件不一致，提示用户恢复旧缓冲 | 低 | 替换前先把草稿写成即将落盘的 UTF-8；成功后、`WM_APP_SAVED` 前删除。残窗靠解码后字节相同来静默删除 |
| 第二次 `md_parse` 拖慢大文件 | 低 | 仅 ≤ 2 MiB，且在 `Loader` 线程；目标 &lt; 20 ms / 1 MiB |

## Key Decisions

1. **产品仍是单文档阅读器。** 编辑是可选的整篇源文模式。不做库、标签、分栏、WYSIWYG。单 WebView、单监视器、一条 `WM_COPYDATA` 路径都保持。
2. **编辑的是 `FileText` 那份 UTF-8，不是 DOM。** 加载线程今天会丢掉缓冲；`LoadResult` 在 ≤ 2 MiB 时把它交给 `App`。超过 2 MiB 只阅读。
3. **原地保存不改编码、不改均匀换行。** GB18030 和 UTF-16 BOM 按原样写回。ANSI 无法表示就失败。混合换行要用户确认才收成 LF。仅 CR 不可编辑。
4. **目标已存在才用 `ReplaceFileW`；不存在用 `MoveFileExW`。** 两者都不准先删除目标。失败只删同目录临时文件。冲突用原始字节的 SHA-256。哈希和替换之间的窗口对本地单用户接受，不加文件锁。另存为的路径只来自 `GetSaveFileNameW`，编码沿用快照，只有 ANSI 表示不了且用户确认后才改成 UTF-8。
5. **自己的保存不把替换前的采样拿去和新哈希比。** 磁盘 ≤ 32 MiB 都哈希。请求发出时记下当时的 `save_generation` 和 `expected_hash`（当时的 `loaded_hash`）。成功的 `WM_APP_SAVED` 把代数加一。代数更旧，或读到的哈希等于 `expected_hash` 且保存已成功，都丢弃。只有成功之后的新目录通知才和 `new_hash` 比。
6. **正文不进手写 JSON。** 控制消息 ≤ 8 KiB；正文用 `CreateSharedBuffer`。运行时没有该接口就没有编辑。JSON 库继续不引入。`ExecuteScript` 的字符串解码是单独的 `decode_json_string`，不复用 `settings.cpp` 里把 `\u` 写成 `?` 的分支。
7. **除了保存成功且 `dirty` 已清之后的那一次 `begin_load`，所有加载都走 `decide_open`。** 包括 `file:` 导航和两条拖放。对话框不嵌套；在途保存只更新 `pending_open`。失败不清 `dirty`，取消关闭不 `DestroyWindow`。
8. **数学用 `MD_FLAG_LATEXMATHSPANS` 加 MathML。** 不放宽 CSP，不带 KaTeX 字体。默认脚本可以包含 `math.js`，但不得包含 `katex.min.js`。Mermaid 是可失败试验，失败就从产品里消失。中文 mermaid 围栏在 `renderProse` 之前留下 `data-source`。
9. **结构化编辑只有任务标记那一个字节，而且不重排换行。** 偏移来自 `task_mark_offset`，parser flags 与 HTML 相同。数量对不上就不写。回编码与原文件不一致就放弃。不做段落往返。
10. **统计在现有顶栏，主题只覆盖列明的 CSS 变量，专注只是 CSS 类。** `--accent-soft` 由亮度推导，`--tok-*` 仍用纸或墨。不改 GDI 标题栏的玻璃边距，不加 Win32 底栏。Ctrl+P 仍是打印；Ctrl+Shift+P 必须写在它前面。编辑会话开着时这两个键都不打印，因为 `[hidden]` 压过打印 CSS，而 `ShowPrintUI` 没有完成回调。
11. **兄弟列表只是当前父目录的最多 200 个 Markdown 名，由 C++ 在导航完成后注入。** 枚举用 `error_code` 重载。不扩大 `doc.local`。Ctrl+O 打开这个列表，不占用 Ctrl+P 或 Ctrl+K。
12. **高亮、批注、阅读偏好留在 localStorage。** 源文和崩溃草稿不进 `session.json`。草稿有两个哈希。先比按记录编码解出的 UTF-8 与草稿正文，相同才静默删除；否则 `base_hash` 仍等于文件时必须提示恢复。磁盘哈希已经不是 `base_hash` 时也可以恢复，但 `loaded_hash` 保持 `base_hash`，下一步原地保存因此冲突，不得改成当前文件哈希。`Writer` 在替换前更新草稿，成功后、通知界面前删除。
13. **非冲突的保存失败留在编辑器里。** 顶栏新增的 `#save-status`（`aria-live="polite"`）显示短句，`dirty` 保持。日志不能代替这句话。PDF 和 HTML 先写临时文件，失败不删除用户已经选中的文件。导出 HTML 在 `is_within` 之外不读盘。

## References

- 仓库说明：`E:\Coding\md-viewer\README.md`、`E:\Coding\md-viewer\docs\语言与实现.md`。后者若与代码冲突，以代码为准（思源字体实际是 `page/fonts/*.woff2`）。
- 渲染与 CSP：`src/document/render.cpp`、`src/document/compose.cpp`、`src/document/rewrite.cpp`。
- 窗口、键、IPC、标题栏边距：`src/app/window.cpp`（`extend_frame`、`on_message`、`on_key`、`WM_COPYDATA`）。
- 加载与编码：`src/app/loader.cpp`、`src/platform/encoding.cpp`、`src/platform/encoding.hpp`。
- 监视与设置定时器：`src/platform/watcher.cpp`、`src/app/messages.hpp` 的 `kTimerReload` / `kTimerSave`、`src/platform/settings.cpp`。
- WebView2 宿主：`src/webview/host.cpp`。SDK 头文件 `third_party/webview2/build/native/include/WebView2.h` 中的 `ICoreWebView2_7::PrintToPdf`、`ICoreWebView2Environment12::CreateSharedBuffer`、`ICoreWebView2_17::PostSharedBufferToScript`。SDK 版本见 `scripts/setup-deps.ps1`（1.0.4258.31）。
- md4c 0.5.2：`third_party/md4c/md4c.h` 的 `MD_FLAG_LATEXMATHSPANS`、`MD_BLOCK_LI_DETAIL::task_mark_offset`；`third_party/md4c/md4c-html.c` 的 `<x-equation>` 与禁用的任务复选框。
- 页面：`page/viewer.js`（`countUnits`、`.doc-meta`、`mdvFileChanged`）、`page/viewer.css` 的 `@media print`。
- 测试：`tests/render_test.cpp`、`tests/platform_test.cpp`。
- 明确不沿用的方向：把阅读器改成带 Mica、底栏、标签页、Ctrl+P 快速切换、正则公式和长图的方案。那些选择与本仓库的 CSP、单 WebView 和 Windows 10 标题栏约束冲突。

## PR Plan

### PR 1 — 记录编码、换行和原始哈希

- 标题：`platform: keep encoding, newlines, and source hash on read`
- 文件：`src/platform/encoding.hpp`、`src/platform/encoding.cpp`、`tests/platform_test.cpp`、`CMakeLists.txt`（链接 `bcrypt`）
- 依赖：无
- 说明：`FileText` 增加 `TextEncoding`、`NewlineStyle`、原始字节 SHA-256。打开结果与现在一致（BOM 仍剥掉，32 MiB 与 NUL 仍拒绝）。补上本文点名的 `read_reports_*` 与 `newline_*` 测试。没有界面变化。

### PR 2 — 顶栏显示编码和字数

- 标题：`reader: show encoding and counts in the top bar`
- 文件：`src/app/loader.cpp`、`src/document/compose.hpp`、`src/document/compose.cpp`、`page/viewer.js`、`page/viewer.css`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`、`tests/render_test.cpp`
- 依赖：PR 1
- 说明：`LoadResult` 携带标签；`<body>` 增加 `data-encoding`、`data-chars`；顶栏 `#doc-stat` 显示编码、字符和现有「字」。`.doc-meta` 去掉重复的「字」，保留日期和分钟。不新增 Win32 控件。

### PR 3 — 扁平前置信息

- 标题：`reader: render flat frontmatter as a quiet list`
- 文件：`src/document/frontmatter.hpp`、`src/document/frontmatter.cpp`、`src/document/render.cpp`、`page/viewer.css`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`、`tests/render_test.cpp`、`docs/语言与实现.md`
- 依赖：无（与 PR 2 都碰 `render` / `compose` 时，后合并的一个要重放冲突）
- 说明：`split_frontmatter` 只接受本文的扁平规则。失败则一个字节都不切。卡片无链接、无标签过滤。测试覆盖标题前的分隔线不被吃掉，以及嵌套 YAML 不剥离。

### PR 4 — 离线 MathML 公式

- 标题：`reader: render md4c equation spans with offline MathML`
- 文件：`src/document/render.cpp`、`page/math.js`、`page/math.css`、`page/katex.min.js`（由脚本放入）、`scripts/vendor-katex.ps1`、`src/document/compose.cpp`、`page/viewer.css`、`tests/render_test.cpp`、`README.md`、许可声明、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：无硬依赖。建议在 PR 3 之后，以免前置信息与公式同时改 `render_markdown`
- 说明：打开 `MD_FLAG_LATEXMATHSPANS`，保持 `MD_FLAG_NOHTML`。KaTeX 仅 `output:"mathml"`，懒加载，字体增量为 0。CSP 测试断言没有 `unsafe-inline` / `unsafe-eval`。代码跨度中的 `$` 不是公式。加载失败则留下原文。`MDV_ASSET_VERSION` 递增。

### PR 5 — 专注模式

- 标题：`reader: add a zen class that hides page chrome`
- 文件：`page/viewer.css`、`page/viewer.js`、`src/document/compose.cpp`（顶栏按钮）、`tests/render_test.cpp`（按钮存在即可）、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 2 若已改顶栏标记，否则无
- 说明：`body.zen` 只藏页面 chrome。Esc 退出，且不抢灯箱的 Esc。不改 GDI 标题栏，不做打字机模式。

### PR 6 — 仅变量的自定义主题

- 标题：`reader: custom themes are CSS variables only`
- 文件：`page/viewer.js`、`src/app/window.cpp`、`page/viewer.css`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：无
- 说明：`mdv-reading.custom` 使用本文的字段表。`theme` 消息只把 `bg`、`ink`（等于 `text`）、`frame` 送给已有的 `DwmSetWindowAttribute`。`--accent-soft` 按亮度推导，`--tok-*` 仍是纸或墨。拒绝任何样式表路径和 `url()`。

### PR 7 — 当前目录列表与 Ctrl+O

- 标题：`reader: list sibling markdown files and bind Ctrl+O`
- 文件：`src/app/window.cpp`、`src/app/window.hpp`（若需要）、`page/viewer.js`、`page/viewer.css`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 6 不必须。若 PR 5/6 也在改 `viewer.js`，按编号顺序合并
- 说明：只枚举 `current_` 的父目录，最多 200 个，使用 `directory_iterator` 的 `error_code` 重载，失败则空列表。`on_navigated` 时 `mdvSiblings`。不映射新的虚拟主机，不递归 `doc_root_`。Ctrl+O 打开过滤对话框；Ctrl+P 与 Ctrl+K 不变。点击仍是 `open-path`。

### PR 8 — 原子保存与冲突检测

- 标题：`platform: atomic markdown save that preserves encoding`
- 文件：`src/platform/save.hpp`、`src/platform/save.cpp`、`tests/save_test.cpp`、`CMakeLists.txt`、`src/app/messages.hpp`
- 依赖：PR 1
- 说明：实现 `write_markdown_file`：换行策略、BOM、GB18030、UTF-16、ANSI 拒绝、NUL、32 MiB、哈希冲突。目标已存在走 `ReplaceFileW`，不存在且 `allow_create` 走 `MoveFileExW`。失败不留 `.mdv-tmp`。没有 UI。测试包含 `create_missing_target`、`create_failure_leaves_no_tmp`、`failed_replace_leaves_original`。此 PR 不从窗口调用保存。

### PR 9 — 本地失败日志

- 标题：`platform: log save and webview failures locally`
- 文件：`src/platform/log.hpp`、`src/platform/log.cpp`、`tests/platform_test.cpp` 或 `tests/save_test.cpp` 里对滚动和「不写正文」的纯函数测试、`CMakeLists.txt`
- 依赖：无。必须在 PR 11 之前合并，可以和 PR 8 并行
- 说明：`%LOCALAPPDATA%\MdViewer\logs\md-viewer.log`，两个 256 KiB 文件。`MDV_DEBUG` 才加详细行。不记正文。这是 Observability 的落地，不代替后来的 `#save-status` 失败界面。

### PR 10 — 共享缓冲里的源文视图

- 标题：`editor: show the source buffer without writing`
- 文件：`src/app/loader.cpp`、`src/app/loader.hpp`、`src/webview/host.cpp`、`src/webview/host.hpp`、`src/app/window.cpp`、`page/editor.js`、`page/viewer.css`、`src/document/compose.cpp`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 1
- 说明：≤ 2 MiB 的 `SourceSnapshot` 经 `PostSharedBufferToScript` 进 textarea。隐藏的是 `#doc`。字体用 `var(--font-code)`。Ctrl+E 切换。QI 失败则禁用编辑。控制消息超过 8 KiB 丢弃，`kind` 收成枚举。不调用 `write_markdown_file`，没有草稿，没有脏门闩。编辑期间不发 `scroll`。`compose.cpp` 的顶栏加入 `<span id="save-status" aria-live="polite">`。脏时它读「未保存」。今天没有这块区域。

### PR 11 — 把源文交给保存函数

- 标题：`editor: save the source buffer and ignore our own write`
- 文件：`src/app/window.cpp`、`src/app/identity.hpp`、`src/platform/writer.cpp`（`Writer` 线程）、`page/editor.js`、`page/viewer.js`、`tests/save_test.cpp`、`README.md`、`docs/语言与实现.md`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 8、PR 9、PR 10
- 说明：Ctrl+S 异步保存。非冲突失败留在编辑器，写进 PR 10 的 `#save-status`，`dirty` 保持。成功且 `followup == reload_reader` 才重载回阅读。身份请求发出时记下 `save_generation` 与 `expected_hash`。成功把代数加一。`decide_identity` 丢掉代数更旧的结果，以及哈希等于 `expected_hash` 且保存已成功的结果，不得拿旧字节和 `new_hash` 比。测试 `stale_identity_sample_is_discarded`、`fresh_identity_matching_new_hash_is_ignored`、`failed_save_identity_uses_old_loaded_hash`。另存为只接受对话框路径。

### PR 12 — 脏缓冲门闩

- 标题：`editor: gate every begin_load while the buffer is dirty`
- 文件：`src/app/open_gate.hpp`、`src/app/window.cpp`、`tests/gate_test.cpp`、`CMakeLists.txt`
- 依赖：PR 11
- 说明：`decide_open` 包住全部 `begin_load`，包括 `file:` 和 `open_dropped` 的两条来源。TaskDialog 不嵌套。`SaveResult.followup` 才能打开或 `DestroyWindow`。失败不清 `dirty`。测试不创建窗口：`dirty_blocks_every_open_kind`、`inflight_save_only_remembers_pending`、`failed_save_keeps_dirty`。

### PR 13 — 崩溃草稿

- 标题：`editor: recover unsaved text from a local draft`
- 文件：`src/platform/draft.cpp`、`src/app/window.cpp`、`page/editor.js`、`tests/save_test.cpp`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 11。与 PR 12 无代码依赖，但都改 `window.cpp`，后合并的一个重放冲突
- 说明：`base_hash` 与 `draft_hash` 分开。先比解码后的 UTF-8 与草稿正文，相同才静默删除；否则 `base_hash` 仍匹配必须提示恢复。磁盘哈希已经不是 `base_hash` 时，恢复后 `loaded_hash` 仍保持 `base_hash`，紧接着的原地保存不得写入。测试 `draft_restore_foreign_disk_keeps_base_hash`。保存作业先重写草稿，成功后再删除，然后才 `WM_APP_SAVED`。写失败发 `WM_APP_DRAFT`，`#save-status` 说「草稿没有写上」。I/O 在 `Writer` 线程。

### PR 14 — 直接 PDF

- 标题：`export: PrintToPdf with the existing print CSS`
- 文件：`src/webview/host.cpp`、`src/webview/host.hpp`、`src/app/window.cpp`、`page/viewer.js`、`page/viewer.css`、`README.md`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 12（脏缓冲时要能拒绝）。不依赖草稿 PR
- 说明：先判断 Ctrl+Shift+P，再把现有的 Ctrl+P 收成无 Shift。编辑会话开着时两个键都拒绝，不临时摘掉 `#doc` 的 `hidden`。A4，无页眉。`PrintToPdf` 写临时文件，成功才替换；失败不删除用户已有的 PDF。`.source-editor` 列入 `@media print`，但不靠它对抗 `[hidden]` 的 `!important`。对话框带 `OFN_OVERWRITEPROMPT`。

### PR 15 — 按偏移勾选任务

- 标题：`editor: toggle task marks at md4c byte offsets`
- 文件：`src/document/render.cpp`、`src/document/render.hpp`、`page/viewer.js`、`src/app/window.cpp`、`tests/render_test.cpp`、`tests/save_test.cpp`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 8、PR 11
- 说明：`collect_task_marks` 与 HTML 使用同一组 flags，输入是未剥离的缓冲。只翻一个字节，`newline_policy` 为 `preserve`。混合换行测试断言磁盘上只有该标记变化。回编码与原文件不一致则不写。一次 Ctrl+Z。大于 2 MiB 或编辑会话正脏时保持 `disabled`。

### PR 16 — Mermaid 试验

- 标题：`spike: mermaid under the current CSP, or remove it`
- 文件：`scripts/bundle-mermaid.js`、`page/viewer.js`（只加 mermaid 在 `renderProse` 之前的 `data-source` 分支）、试验笔记写在 PR 正文、可能的 `page/mermaid.bundle.js`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`（仅当留下页面文件时）
- 依赖：无硬性代码依赖。中文围栏的 `data-source` 若 PR 17 已先写上「所有围栏」，本 PR 只加「不要当散文」
- 说明：按阶段 G 的七条标准。通过才懒加载，并递增版本宏。失败则默认构建里没有包，也没有 `worker-src`。

### PR 17 — 单文件 HTML

- 标题：`export: single-file HTML without remote assets or bundled CJK fonts`
- 文件：`src/app/window.cpp`、`src/webview/host.cpp`、`src/webview/host.hpp`、`src/document/export_html.cpp`、`src/document/rewrite.hpp`（公开 `is_within`）、`src/platform/json_scan.hpp`、`page/viewer.js`（每个围栏在改写前写 `data-source`）、`tests/save_test.cpp`、`README.md`、`CMakeLists.txt` 的 `MDV_ASSET_VERSION`
- 依赖：PR 4、PR 12。不依赖 PR 14；脏拒绝来自门闩，不来自 PDF
- 说明：`execute_with_result` 取 `mdvExportHtml()` 剥离阅读器 chrome 之后的片段，不取现场 `innerHTML`。`decode_json_string` 覆盖 `\uXXXX`。`doc.local/..%2F..%2F` 不读盘。图片与总体积上限用 `#save-status` 说明。不脏的编辑会话仍可导出，因为克隆不受 `hidden` 影响。临时文件规则与 PR 14 相同。不内联 `viewer.js`，不内联思源 woff2。不做长图。
