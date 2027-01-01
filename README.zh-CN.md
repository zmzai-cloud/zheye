<p align="center">
  <img src="app-icon.png" width="72" height="72" alt="折页 Zheye">
</p>

<h1 align="center">折页 · Zheye</h1>

<p align="center">
  <strong>本地优先的开源 AI 知识库：纯 Markdown 存本机，AI 每句回答都能点击引用直跳原文段落核对。</strong>
</p>

<p align="center">
  <a href="https://zheye.zmzai.cloud">官网</a> ·
  <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check">1 分钟免登在线体验</a> ·
  <a href="#下载桌面端">下载 v0.5.1</a> ·
  <a href="https://zheye.zmzai.cloud/zheye.mp4?v=031-45">45 秒实机演示</a> ·
  <a href="README.md"><strong>English</strong></a>
</p>

<p align="center">
  <a href="https://github.com/zmzai-cloud/zheye/actions/workflows/ci.yml"><img src="https://github.com/zmzai-cloud/zheye/actions/workflows/ci.yml/badge.svg" alt="Zheye CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a.svg" alt="MIT 许可"></a>
  <a href="https://github.com/zmzai-cloud/zheye/releases/latest"><img src="https://img.shields.io/github/v/release/zmzai-cloud/zheye?label=release" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/三端支持-macOS%20%7C%20Windows%20%7C%20Linux-18181b.svg" alt="三端支持">
  <img src="https://img.shields.io/badge/模型免登录-Ollama%20%7C%20LM%20Studio%20%7C%20OpenAI-2563eb.svg" alt="模型免登录">
</p>

<p align="center">
  <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=hero_gif">
    <img src="docs/assets/zheye-hero.gif" width="100%" alt="折页 Zheye 3D 概念演示：点击 AI 回答中的 [1] 引用角标，直接高亮定位本地 Markdown 原文">
  </a>
  <br>
  <sub>3D 概念流程演示（点击 AI 回答角标核对原文）· <a href="https://zheye.zmzai.cloud/zheye.mp4?v=031-45">观看 45 秒真实桌面产品演示</a> · <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check">1 分钟在线免登录试玩</a></sub>
</p>

---

## 下载桌面端

最新版本：**[v0.5.1 发布说明](https://github.com/zmzai-cloud/zheye/releases/tag/v0.5.1)** · [更新日志](CHANGELOG.md) · [代码签名政策](CODE_SIGNING.md) · [隐私说明](PRIVACY.md) · [安全报告](SECURITY.md)

| 系统平台 | 安装包直链 | 说明 |
| --- | --- | --- |
| **macOS（Apple Silicon）** | [Zheye-0.5.1-macOS-arm64.dmg](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-macOS-arm64.dmg) | 当前版本尚未 Apple 公证，详见[代码签名政策](CODE_SIGNING.md)。 |
| **Windows x64** | [Zheye-0.5.1-Windows-x64-Setup.exe](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Windows-x64-Setup.exe) | 双击直接安装，无需解压（当前未签名）。 |
| **Linux x86_64** | [Zheye-0.5.1-Linux-x86_64.AppImage](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Linux-x86_64.AppImage) | 赋予可执行权限运行；配套 `.zsync` 支持 AppImageUpdate 增量更新。 |
| **校验文件** | [SHA256SUMS.txt](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/SHA256SUMS.txt) | 安装前请核对 SHA-256。GitHub 的 `Source code (zip)` 供开发者下载源码。 |

第一次打开即可体验杭州旅行示例。勾选出行清单，在西湖手记里跟随双向链接，或打开「问这个空间」规划半日路线。

想再看一次？在任意空间打开「外观与设置」或账号菜单，选择「重新开始新手引导」，也可在命令栏搜索「用户指引」。引导会保留示例中的编辑和勾选记录。

## 核心能力

- **写作**　支持块编辑、源码、分屏、模板、版本历史和导出。基础编辑离线可用。在正文段落开头输入 `/` 打开插入菜单，输入 `/网页` 嵌入白板、`/wiki` 插入双链或 `/html` 编写可预览的 HTML。
- **局部全选**　在 Mermaid、HTML 或普通代码块中按 ⌘A（Windows 和 Linux 用 Ctrl+A），只选中当前块的源码。表格单元格、引用和列表项同样可以单独全选。要选中整篇笔记，先点击普通正文或标题。
- **文件分屏**　点击顶部「文件分屏」搜索另一篇笔记，也可以按住 ⌥（Windows 和 Linux 用 Alt）点击侧栏文件，或将文件拖到正文左右边缘。点击哪一栏的文字，就从那里继续写。两栏可独立滚动和撤销，拖动分隔线调宽，双击恢复均分。点击栏顶的 × 只关闭这一栏。
- **文档思维导图**　点击顶部目录旁的导图图标，左边写笔记，右边查看随正文更新的分支。点击节点定位原文，双击标题折叠或展开。可切换单侧与双侧布局，拖动分隔线调整宽度，双击分隔线恢复均分。导图从当前文档在本机生成，无需 AI，也不改写 Markdown。
- **在 Mac 上预览 PDF**　在访达中右键点击 PDF，选择「打开方式 → 折页」。可直接翻阅原件，关闭预览不会导入。需要留存时，核对底部的空间和文件夹，点击「导入为页面」。一次打开多份时可逐份导入或跳过。折页保留系统原有的默认阅读器。
- **图表与白板**　在正文输入 `/白板` 开始绘制，双击白板继续编辑，修改自动保存。通过「图表与白板」选择图表模板，也可以在白板中导入 Mermaid 流程图或时序图。
- **只读分享**　在文档右上角预览快照，创建 1/7/30 天或永久的只读链接，或导出离线 HTML。分享只提交确认时的正文与内嵌图片，白板转静态图；外部嵌入、关联页和编辑历史不随文档上传。
- **问答与对比**　可以检索整个空间，也可以只问当前页或用 `@` 选定文档。点击回答中的编号核对原文，确认后将结果另存为 Markdown 页面。
- **多会话与专题报告**　按主题保留不同对话，把有本地来源的回答扩展成报告。可调整主题、章节和来源，核对后另存为新页或导出 HTML。
- **相关页面**　展开笔记页脚的「相关页面」，查看最多 3 篇尚未互相链接的笔记。推荐依据包括共同标签、链接到同一页和相近标题。全部计算在当前空间内完成，无需模型。点击标题打开笔记，或复制双链后自行插入。
- **AI 写作**　选中文字后改写、翻译或总结，预览后再替换或插入。
- **导入与 AI 整理**　把 Markdown / TXT / PDF / DOCX 或链接导入为普通页面，保留原件与来源。选中页面后，用一句话让 AI 整理。在文档或 HTML 预览中点击引用编号，可以回到来源页核对高亮段落。确认后另存新页面或导出 HTML。
- **同步**　默认只保存在本机。登录后进入「同步管理」，勾选要发往 ZMZAI Memory 的页面。移除云端记忆需要再次确认。详见[长期记忆与资料库指南](docs/MEMORY.md)。

## 与同类知识库工具的差异

| 维度 | 折页 Zheye（开源） | Obsidian | NotebookLM | Logseq |
| :--- | :--- | :--- | :--- | :--- |
| **开源协议** | **MIT 开源** | 闭源商业软件 | 闭源云端服务 | AGPL 开源 |
| **数据归属** | **默认 100% 本地纯 Markdown** | 本地 Markdown | 需上传云端 | 本地大纲文件 |
| **AI 引用核对** | **原生 `[1]` 点击直跳原文段落高亮** | 需第三方插件 | 仅云端引用 | 需插件 |
| **多文档对比** | **原生支持 2–6 篇文档差异与冲突对比** | 手动 / 插件 | 云端多源问答 | 手动 |
| **本地离线模型** | **原生支持 Ollama / LM Studio（免登录）** | 需插件配置 | 不支持 | 需插件 |

## 连接 AI

在「外观与设置 → AI 与模型」中选择来源，也可以直接点击问答、写作或整理窗口顶部的模型名称。点击「保存并使用」后，所有空间的这三个入口共用所选模型。以下方式都无需安装 ZMZAI Code、CLI 或同步笔记。

| 来源 | 如何连接 |
| --- | --- |
| Ollama / LM Studio | 免登录。先在本机启动服务并准备好模型，再获取列表或手填名称。默认地址分别是 `http://127.0.0.1:11434/v1`、`http://127.0.0.1:1234/v1`。模型已在本机运行时可离线使用。 |
| 自定义模型 | 免登录。填写 OpenAI 兼容服务的 Base URL（含版本路径，如 `https://example.com/v1`）和服务要求的 API Key。可获取列表或手填模型名。 |
| ZMZAI 账号 | 登录后从可用模型列表中选择。旧版登录只保存了同步凭据，首次使用账号模型需重新登录一次。 |

> **关于免登录与体验额度**：推荐直接使用本机 **Ollama / LM Studio** 或填写自己的 **OpenAI 兼容 API Key**（免登录、不限次数）。使用 ZMZAI 账号登录时默认附带 ¥1 新人体验额度（暂未开放自助充值）；如需更多测试额度，或愿意反馈使用建议与 Bug，可邮件联系 `mifindxuan@gmail.com`（附注册邮箱与使用场景），我会手动为你发放 ¥5–¥20 测试额度。

「测试连接」仅发送一条简短的测试消息，模型服务可能计费。写作发送选区和当前块上下文，整理发送所选页面的限长内容。连接失败会提示错误，折页不会自动改用其他服务。API Key 保存在系统钥匙串中，换地址后需重新填写。

已有 Code 或 `zmzai` CLI 配置的用户可以继续用「兼容模式」。未连接模型时仍可编辑和搜索本地笔记。云端记忆有独立入口，写作和页面问答不会自动转给 Memory。

## 使用长期记忆与资料库

1. 登录后选择「同步管理」。每个空间对应一个记忆库，默认不勾选。同步会发送空间名、选中页的相对路径、标题和 Markdown 正文。共享库成员可能看到这些记忆。上传后「处理中」表示服务器已接收，只有任务成功才显示「已完成」。关闭窗口或断网后，重新打开同步管理可继续查进度。失败可重试，后续修改需重新选择。
2. 在页脚打开「相关记忆」，检索词可从选区或页名开始。核对后点击「检索」才发送检索词。也可以从命令栏打开「搜索记忆与资料」。选择结果核对原文，点击「插入引用」才会在页末追加引文。
3. 在 AI 面板选择「记忆与资料」，明确选择空间记忆、其他记忆库或资料库。Memory 会用问题、同范围近期问答和检索片段生成回答，可能调用服务端配置的外部模型。周报、月报、项目回顾、决策变化和综合分析均可先预览再确认另存。旧版服务只支持单个记忆库问答。
4. 在「云端资料库」浏览文件或检索 PDF、Office 和 Markdown。要导入已完成同步的当前页，请选有管理权限的库，预览全文和共享范围，再确认导入。副本独立保留，重新导入会更新副本。从空间记忆移除不会删除本地文件或资料库副本。

详见[交互图、接口约定与回归测试](docs/MEMORY.md)。

## 对比两篇会议纪要

1. 打开「问这个空间」，在输入框键入 `@上周`，按回车选中《上周纪要》。再输入 `@本周` 选中《本周纪要》。也可以在文件树多选文档后点「对比」。
2. 打开「对比」，输入「上线时间变了吗？」并发送。留空发送会默认比较共同点、差异和冲突。普通指定页问答支持 1 至 6 篇 Markdown，文档对比需要 2 至 6 篇。
3. 点击回答中的 `[1]` 或 `[2]` 核对出处。模型标明段落且原文仍唯一匹配时，折页会高亮原段。只有页码、内容重复或原文已改动时，请在来源页核实。点击「返回问答」继续。
4. 点击「存为页面」生成新笔记，正文保留编号，文末列出来源链接。原始笔记保持不变。

**哪些资料会发给模型？** 使用上表的模型时，折页会发送问题、空间名、来源标题、相对路径和选取的内容。「整个空间」在本机检索后最多取 6 篇节选。「当前页」和「指定页」只读取选中的页面，较短的文档可能全文发送，长文会标记节选。所选页面不可用时会阻止发送。

追问最多带上当前对话里同一模型、同一范围和同一对比模式下最近三轮完整问答。直连模型的来源只保留定位所需的信息和引用段落。

## 继续研究

**另开话题**　点击问答侧栏顶部的加号，保留原对话并开始新话题。点击「历史对话」可搜索标题、切换、改名或确认删除。旧版单次对话会自动出现在历史中。切换会话时，各自未发送的草稿只保留在本次运行的内存中。

**生成报告**　在有可定位本地来源的回答下点「专题报告」。主题默认使用原问题，可修改为「上线时间变更与风险」，按需调整章节或取消勾选某篇纪要。点击「确认生成报告」后，折页会重新读取勾选页面，把主题、章节、空间名、来源标题、相对路径和限长正文交给当前模型。报告请求不附带旧回答和其他聊天记录。文档内容可能已经变化，请核对报告中的引用。旧版 Memory 和缺少可核对页面标识的来源暂不支持生成报告。

**保存结果**　报告可预览、修改标题并另存为带来源双链的 Markdown，或导出附来源文件名的 HTML。删除对话不会删除这些文件。聊天记录保存在本机应用数据中，退出账号仍可查看。清理应用数据前请先保存重要内容。如本机存储不可用，侧栏会提示哪些更改尚未保存。

## 路线图（Roadmap）

- 完善全界面、引导流程与英文样例空间的本地化体验。
- 推进 macOS 与 Windows 安装包的正式签名与公证。
- 新增已保存报告的过期引用复核（原文改动后自动标记待核对段落）。
- 强化导入 PDF / DOCX 文档的段落级引用核对能力。

## 开发

准备 Node.js 22、pnpm 10、Rust 1.94 或更高的稳定版和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

使用 `ZHEYE_HOME` 指定隔离的本地配置目录。全新安装默认使用用户目录下的 `.zheye`。页面保存在各自的空间文件夹中。保留空间内的隐藏元数据目录可延续版本和链接。

测试免登录流程时，可用 `TOME_PAT='' TOME_LOCAL_AI=off` 隔离登录凭据并关闭 Code 与 CLI 检测。自定义 API Key 仍使用系统钥匙串。在浏览器预览中运行 `node scripts/smoke-models.mjs` 检查模型选择与三个 AI 入口，运行 `node scripts/smoke-ask.mjs` 检查选页、对比、核对引用和结果存页。

```sh
pnpm typecheck
pnpm test
pnpm build
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

浏览器预览使用模拟数据。运行 `pnpm exec playwright install chromium`，启动 `pnpm dev` 后在另一个终端运行 `node scripts/smoke-ui.mjs`。冒烟会自动识别本机 `localhost` / `127.0.0.1` 与可用的 Playwright Chromium（`TOME_UI_URL`、`CHROME_PATH` 可覆盖）。插入菜单专项检查用 `node scripts/smoke-slash.mjs`，弹窗、菜单与动画细节用 `node scripts/smoke-interaction.mjs`，视觉检查用 `node scripts/visual-audit.mjs`，大文档与大量页面性能检查用 `node scripts/perf-ui.mjs`。

## 打包

macOS 运行 `pnpm tauri build --bundles app`，Windows x64 运行 `pnpm tauri build --bundles nsis --no-binary-patching`。Windows 版的外部编辑器桥接暂限文件模式，采用 Unix 套接字的桌面 Agent 通道适用于 macOS。

制作候选安装包、复核版本和校验下载文件时，请参阅[发布检查](RELEASING.md)。

## 许可

[MIT](LICENSE)。编辑交互参考 [ArcMD](https://github.com/Ciao1019/ArcMD)。第三方软件和服务遵循其各自的许可及条款。
