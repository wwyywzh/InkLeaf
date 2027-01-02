# 墨笺 · InkLeaf 电子书阅读器

一款面向**本地服务器部署、单用户自用**的多格式电子书 Web 阅读器，采用极简黑白纸墨风格，支持 **EPUB / PDF / MOBI / AZW3 / PRC / TXT / Markdown** 阅读、手机与电脑跨设备进度同步、SQLite 单文件存储、OpenAI 兼容 AI 伴读、四引擎听书、OPDS 双向集成以及 KOReader `kosync` 进度互通。

## 核心特性

### 1. 多格式书库与书架管理
- **多格式支持**：拖拽/批量上传 **EPUB**、**PDF**（含密码加密 PDF）、**MOBI / AZW3 / PRC** 以及 **TXT**（UTF-8 / GB18030 自动解码与智能正则分章）与 **Markdown**（Frontmatter、表格、代码块与脚注保留），非 EPUB 文本格式由服务端自动转为标准 EPUB 3 阅读；支持从网页直接下载原书文件。
- **精细化组织**：自定义**书架/合集**、**标签**、**系列与卷号**；支持按阅读状态（未读 / 在读 / 已读完）、格式、书架、标签筛选，按最近阅读、标题、作者、语言、进度、导入时间排序。
- **批量管理**：支持多选批量删除、批量修改元数据（作者/语言/标签/系列）与批量移动书架；支持网格/列表视图切换与最近阅读快捷续读。

### 2. 双端阅读体验与排版细节
- **排版与字体**：内置 **15 款离线打包字体**（中文：霞鹜文楷、思源宋体、思源黑体、MiSans；英文衬线：Bitter、Literata、Merriweather、Noto Serif；英文无衬线：Roboto、Inter、Open Sans、Noto Sans；等宽：Fira Code、IBM Plex Mono、Roboto Mono），并支持上传自定义 `.ttf`/`.otf`/`.woff2` 字体；按桌面/移动分别记忆字号、行距、宽幅页边距与单/双栏，支持自定义页眉页脚样式与宽度。
- **中文与技术书增强**：支持**简繁显示即时切换**（原文 / 转为简体 / 转为繁体，基于 OpenCC 纯渲染层转换不改原书与划线位置）、**智能脚注浮层弹窗**（兼容 EPUB 3 / 多看 / Kindle / Markdown 脚注）、**代码块语法高亮**（随主题自动适配）、**自定义 CSS 注入**与**正则文字过滤隐藏规则**。
- **护眼与沉浸阅读**：日间 / 护眼 / 夜间主题、**真正全屏**、**屏幕常亮（Wake Lock）**、**软件亮度调节**与**夜间暖色滤镜**；EPUB 复杂宽表格自动横向滚动、图片点击全屏灯箱缩放。
- **桌面与移动交互**：
  - **电脑端**：左右分页 / 上下滚动、边缘点击翻页、键盘快捷键翻页与 `?` 快捷键帮助面板。
  - **手机端**：可自定义的点击热区（标准三区 / 双侧翻下一页 / 左右互换 / 仅呼出菜单）、可调灵敏度的滑动翻页、左边缘上下滑动调节亮度，支持 PWA「添加到主屏幕」。

### 3. PDF 深度阅读能力
- **自动 / 手动去白边裁切**：自动扫描多页纸面留白边界并支持四边 0%–35% 手动微调与呼吸边距调节，去除论文/扫描书宽白边后放大有效阅读面积，同时保持文字选中与划线像素级对齐。
- **单书独立纸面主题（保留彩图）**：支持为每本 PDF 独立保存主题（跟随全局 / 纸面原色 / 暖纸保彩 / 豆沙护眼绿保彩 / 智能夜间保彩 / 经典反色），智能识别彩图与图表区域，在夜间或护眼模式下保留自然色彩。
- **宽屏双页对开**：支持单页 / 宽屏自动双页 / 强制双页模式及「首页封面独立」选项，键盘、点击热区与滑动翻页自动按对开步进。
- **单页文字 / OCR 重排对照**：支持「原始版面 / 左右对照 / 纯文字重排」三种视图，自动重构 PDF 原文层或已保存 OCR 文本的段落与标题，支持调节重排字号、一键复制、划线批注与 AI 精读。
- **加密 PDF 导入**：自动识别密码保护 PDF，导入弹窗输入密码解锁并安全存储用于后续阅读与解析。
- **目录与缩略图侧栏**：支持 PDF 大纲目录与可视化页面缩略图导航，按需懒渲染并控制内存占用。
- **大 PDF 分片加载**：通过 HTTP `206 Partial Content` + `PDFDataRangeTransport` 流式按需拉取大体积 PDF，首屏更快。
- **本地 Tesseract OCR**：支持对扫描版 PDF 单页或批量调用本机 `tesseract`（配合 `pdftoppm` 或浏览器 Canvas 截图回退）识别文字并持久化至 SQLite，支持单线程模式防 OpenMP 阻塞，识别结果可供检索、重排对照、笔记与 AI 伴读使用。

### 4. 跨设备进度同步与 KOReader 互通
- **多端精准同步**：EPUB 基于标准 **CFI + 章节比例 + 文本片段冗余锚点**，PDF 基于页码与比例，支持 IndexedDB 离线缓存，断网续读、联网自动补同步。
- **KOReader `kosync` 同步服务**：内置兼容 KOReader 的进度同步服务端（`/api/koreader`），精确实现 LuaJIT `util.partialMD5` 与文件名回退匹配，实现 Kindle / KOReader 与 Web 端双向进度实时共享。

### 5. 全局笔记、摘录与书摘卡片
- **书签、高亮与批注**：四色划线、批注笔记、全书关键词检索。
- **全局笔记中心（`/notes`）**：跨书搜索与筛选所有划线与批注，支持直接在线编辑、改色、删除与复制。
- **多格式导出与书摘卡片**：支持单书或全库导出 **Markdown / JSON / CSV**；Markdown 导出支持按章节分组、合并相邻摘录、安全转义及可选附带 AI 问答记录；选中文字一键生成可定制样式的**书摘卡片 PNG 图片**。

### 6. AI 伴读助手（OpenAI 兼容协议）
- **原文出处与点击跳转**：AI 回答自动引用 `[S1]` 等原文片段，点击行内引用或下方来源卡片直接跳转并定位到对应章节段落。
- **句级防剧透全书检索与覆盖率提示**：基于 BM25 + CJK 词法检索，严格限制在**当前已读范围**内召回上下文，支持**句级（当前页末句）/ 整章**两档防剧透边界，并在回答中附带**检索覆盖率报告**（区分「未命中片段」与「书中未提及」）；划词触发的翻译/解释/精简等局部动作走轻量化请求，不加载无关历史与全书 RAG，响应更快且省 Token。
- **多模型配置与快速切换**：设置页与伴读侧栏均支持管理多组模型配置（兼容 OpenAI、DeepSeek、OpenRouter、Ollama / LM Studio 等）并一键切换。
- **会话管理与学习模式**：支持多会话新建/切换/归档、对话导出（Markdown / JSON）、精确 + 估算 Token 用量统计；内置**本章总结**、**防剧透前情提要**、**角色关系图谱**、**章节测验**、**术语表**等学习工具。

### 7. 听书（四引擎 TTS 朗读）
- **四引擎与 15 种神经音色**：**Edge 免费神经语音**（15 种精选中文/粤语/台湾/英文/日文神经音色，内置指数退避自动重试）、**OpenAI 兼容 `/v1/audio/speech`**（兼容云端及本地 Kokoro-FastAPI / CosyVoice）、**Deepgram TTS**（Aura-2 `/v1/speak` 与 Flux `/v2/speak`）以及**浏览器原生 TTS**，支持云端失败自动降级浏览器离线语音。
- **精细化朗读控制、锁屏防断流与进度同步**：EPUB 与 PDF 均支持**正文实时句子高亮跟随**、Edge 原生 **`WordBoundary` 逐词卡拉 OK 字幕跟随**与划词「**从此听书**」；云端按 `1.0x` 基准语速合成并缓存，前端实时**无损无缝变速**（0.5x–2.5x，变速不中断、不重复拉取音频）；使用纯前端静音 WAV 音频衔接句间停顿，**手机锁屏/后台连续播放不断流**，支持**语义分级停顿**（标题 > 段尾 > 句间）、**睡眠定时柔和渐弱淡出**（15/30/45/60 分、本章止、3 章止）、**暂停超 8 秒续播自动回退 1 句**以及锁屏 Media Session 上下句快退快进。
- **智能语种/角色配音、单书独立配置与持久化缓存**：支持**中/英/日语种自动匹配原生音色**、**小说旁白/引号对白双音色（轻量广播剧模式）**及**单书独立听书配置**（按书独立记忆音色/语速/音调/角色模式，支持一键恢复全局）；支持中英文混排断句（保护 `Dr.`/`e.g.`/`3.14` 缩写小数与闭合引号、英文不截断单词）、技术书代码块朗读策略（跳过/仅提示/原样朗读）、自定义**发音替换词典**与服务端内存 + 磁盘持久化 LRU 缓存（`${DATA_DIR}/tts-cache/` `INKTTS02` 格式同步缓存音频与逐词时间戳）。

### 8. OPDS 双向集成
- **OPDS 客户端（`/opds`）**：支持多个 OPDS 1.2 (Atom XML) / OPDS 2.0 (JSON) 书源（如 Calibre-Web、Komga、Standard Ebooks，支持 Basic Auth），兼容 URL 编码的 `%7BsearchTerms%7D` 搜索模板及 Calibre-Web 空搜索 404 返回，一键导入 EPUB / PDF / MOBI。
- **OPDS 服务端（`/api/opds`）**：将本地书库发布为标准 OPDS 1.2 Atom Feed（含 OpenSearch 与 Basic Auth），供 KOReader、静读天下等客户端直接订阅下载。

### 9. 阅读统计、查词生词本（SRS）、双语对照与全库备份
- **阅读统计与热力图（`/stats`）**：阅读器前台自动追踪真实阅读时长与翻页数（90 秒无操作自动暂停计时，听书播放期间保持计时）；提供总阅读时长、连续阅读天数（Current / Longest Streak）、365 天 GitHub 风格年度阅读热力图、近 14/30 天趋势柱状图与高频阅读书籍排行。
- **统一划词查词、生词本与间隔重复复习（`/vocab`）**：EPUB 与 PDF 划词工具栏提供「查词」浮层，支持「词典释义（英文免费在线词典 + AI 增强）」「精准翻译（简中 / 英文 / 日语）」「语境百科」，支持发音、存为划线笔记或一键加入**生词本（`/vocab`）**；生词本内置 **SM-2 间隔重复（SRS）** 复习卡片（生疏 / 困难 / 良好 / 轻松四档评分与到期调度）。
- **整章双语对照抽屉**：EPUB 与 PDF 顶栏新增「双语对照」模式，支持左右并排 / 逐段交错两种版式、分批 AI 并发翻译与 SQLite 持久化译文缓存（再次打开秒显不重复消耗 Token）。
- **设置 JSON 与全库 ZIP 备份恢复**：在「设置 → 安全与备份」中支持轻量 JSON 配置迁移与全库 ZIP 打包备份（含电子书原文件、封面、自定义字体、阅读进度、划线批注、书签、生词本、阅读统计、AI 会话与含 MCP 在内的全部配置），默认脱敏敏感凭据（可勾选包含），恢复时按书籍指纹安全合并且不覆盖已有书籍。

### 10. 内置 MCP 协议服务（AI Agent 直连书库）
- **Streamable HTTP MCP 服务端（`/api/mcp`）**：完整实现标准 MCP（`2025-03-26` / `2024-11-05`）JSON-RPC 2.0 协议，支持 Claude Code、Codex CLI、Cursor、Antigravity 等外部 AI 客户端直接接入个人书库。
- **独立 Bearer Token 与安全边界**：在「设置 → AI 伴读与 MCP → MCP 协议服务」中一键启用并生成高强度 Bearer Token（独立于网页登录密码，支持随时隐藏/复制/轮换，提供 JSON / Codex TOML 一键接入配置）；拦截跨站浏览器 `Origin`，流式限制请求体体积，永不暴露 API Key、PDF 密码或服务器磁盘路径。
- **丰富工具与 `inkleaf://` 资源**：内置书库检索、EPUB/PDF 目录与章节页码正文读取、全库全文搜索、**防剧透前情回顾**、阅读统计、划线/书签/生词本查询及 `inkleaf://books/{bookId}` 等标准 MCP 资源。
- **两阶段写入确认与审计日志**：所有写操作（元数据编辑、书架调整、添加/修改划线书签、更新进度、生词管理、删书）均强制经由「生成计划 → `confirm_write` → `apply_write`」两阶段确认并防重放，每次执行与取消均写入 SQLite 审计日志，且可在设置页一键切换为只读模式。

---

## 快速启动

### 方式一：Node.js 直接运行（推荐 Node 20/22）

```bash
npm install
npm run build
npm run start
```

启动后服务默认监听 `0.0.0.0:3000`：
- 本机访问：`http://localhost:3000`
- 同一局域网内的手机/平板访问：`http://<你的电脑局域网IP>:3000`

### 方式二：Docker Compose 一键部署

```bash
docker compose up -d --build
```

所有书籍、封面、自定义字体、阅读进度、笔记、生词本与 TTS 缓存均持久化在宿主机 `./data` 目录中（`reader.db`、`books/`、`covers/`、`fonts/`、`tts-cache/`）。

### 可选：启用扫描版 PDF 本地 OCR

如需在服务端使用本地 Tesseract OCR 识别扫描版 PDF，请在宿主机（或在 `Dockerfile` 中取消对应注释）安装：

- **Ubuntu / Debian**：
  ```bash
  sudo apt-get install -y tesseract-ocr tesseract-ocr-chi-sim poppler-utils
  ```
- **macOS**：
  ```bash
  brew install tesseract tesseract-lang poppler
  ```

### KOReader 进度同步配置

1. 在网页「设置 → 同步与书源」中开启 KOReader 同步服务并设置用户名与密码。
2. 在 KOReader 中进入 `进度同步（Progress sync） → 自定义同步服务器（Custom sync server）`，填入：
   ```text
   http://<你的服务器IP>:3000/api/koreader
   ```
3. 登录相同用户名与密码即可双向同步书籍阅读进度。

### MCP 客户端接入配置（Claude Code / Codex / Cursor）

1. 在网页「设置 → AI 伴读与 MCP → MCP 协议服务」中勾选 **启用 MCP** 并点击底部 **保存设置**，系统将自动生成高强度 Bearer Token（可点击「显示」或「复制配置」一键获取）。
2. 在外部 AI 客户端中粘贴配置（以 Streamable HTTP JSON 为例）：
   ```json
   {
     "mcpServers": {
       "inkleaf": {
         "type": "http",
         "url": "http://<你的服务器IP>:3000/api/mcp",
         "headers": {
           "Authorization": "Bearer <YOUR_INKLEAF_MCP_TOKEN>"
         }
       }
     }
   }
   ```
   若部署在 Nginx / Caddy 等反向代理之后且有浏览器客户端访问，可按需配置 `TRUST_PROXY=1` 或 `MCP_ALLOWED_ORIGINS`。

---

## 环境变量（可选）

参考 [`.env.example`](.env.example)：

- `DATA_DIR`：数据存储目录，默认 `./data`
- `ACCESS_PASSWORD`：访问密码（留空则免登录；也可在网页设置中随时开关）
- `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`：AI 接口默认配置（也可在网页「设置」中配置多模型）
- `DEEPGRAM_BASE_URL` / `DEEPGRAM_API_KEY`：Deepgram TTS 默认配置（也可在网页「设置」中配置）
- `TRUST_PROXY`：设为 `1` 时，MCP `Origin` 校验才会信任反向代理注入的 `X-Forwarded-Host` / `X-Forwarded-Proto`
- `MCP_ALLOWED_ORIGINS`：可选，逗号分隔的额外允许访问 `/api/mcp` 的浏览器 `Origin` 白名单

---

## 开发与自动化测试

项目内置端到端验证脚本，均使用独立临时 `DATA_DIR` 与随机本地端口启动真实服务进行回归测试（需先执行 `npm run build`）：

```bash
# 类型检查与生产构建
npm run typecheck
npm run build

# 运行全部 15 组回归测试
npm test
```

也可按模块单独运行：

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:upload` | PDF 上传文件完整性、损坏 EPUB 400 校验、`/favicon.ico` |
| `npm run test:phase4` | 书架/合集、标签、系列、阅读状态筛选、排序与批量操作 |
| `npm run test:phase5` | 全局笔记搜索/编辑/删改、MD/JSON/CSV 导出 |
| `npm run test:phase6` | 阅读显示偏好、亮度/暖色滤镜、移动端手势配置持久化 |
| `npm run test:phase7` | 加密 PDF 导入、HTTP 206 Range 流式读取、OCR API、多端同步 |
| `npm run test:phase8` | AI 出处跳转、防剧透全书检索、多模型切换、会话/导出/统计、学习模式 |
| `npm run test:phase9` | KOReader `kosync` 协议、`partialMD5` 与文件名匹配、Web 双向同步 |
| `npm run test:phase10` | TXT（UTF-8/GB18030）/ Markdown 转 EPUB 3、简繁转换、代码高亮、自定义 CSS 与正则过滤 |
| `npm run test:phase11` | PDF 自动/手动去白边、单书独立保彩底色、宽屏双页对开、文字/OCR 重排与配置持久化 |
| `npm run test:phase12` | 阅读统计与连续阅读热力图、统一查词/翻译/百科、整章双语对照缓存、设置 JSON 与全库 ZIP 跨实例恢复 |
| `npm run test:tts` | 中英文断句/代码块策略、对话与语义停顿、静音 WAV、`INKTTS02` 词级时间戳缓存、无损变速缓存复用、单书独立听书配置与权限校验 |
| `npm run test:fixes` | Tesseract `OMP_THREAD_LIMIT=1`、TTS 音频 MIME 嗅探、OPDS URL 编码搜索模板与 404 空结果处理 |
| `npm run test:phase13` | 句级防剧透边界、检索覆盖率报告、生词本 SRS 间隔重复调度、笔记导出增强 |
| `npm run test:mcp` | Streamable HTTP MCP 协议、Bearer Token 鉴权与轮换、Origin/限流拦截、30+ 工具与 `inkleaf://` 资源、防剧透回溯、两阶段写入确认/防重放/审计日志及 JSON+ZIP 跨实例备份恢复 |
| `npm run test:core` | 登录/登出认证全流程、书籍封面与书签 REST CRUD、自定义/内置字体与 PDF.js 静态资产及防目录穿越、OPDS 书源/Atom Feed/OpenSearch、全部 7 个页面 SSR 200 冒烟 |
