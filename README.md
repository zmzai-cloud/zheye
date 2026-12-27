# 折页 · Zheye

[English guide](README.en.md) · [Try the one-minute citation demo](https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check)

折页是 ZMZAI 推出的开源个人知识库，采用本地优先的设计。你的笔记以普通 Markdown 文件保存在电脑上。用双向链接整理资料，向 AI 提问，再点击回答中的引用核对原文。

[官网](https://zheye.zmzai.cloud) · [下载桌面应用](https://github.com/zmzai-cloud/zheye/releases/latest)

[观看 45 秒产品演示](https://zheye.zmzai.cloud/zheye.mp4?v=031-45) · 从西湖手记到路线白板，再用 AI 整理旅行资料、点击引用回到原文。片中 AI 内容为预设示例。

第一次打开即可体验杭州旅行示例。勾选出行清单，在西湖手记里跟随双向链接，或打开「问这个空间」规划半日路线。

想再看一次？在任意空间打开「外观与设置」或账号菜单，选择「重新开始新手引导」，也可在命令栏搜索「用户指引」。引导会保留示例中的编辑和勾选记录。

- **写作**　支持块编辑、源码、分屏、模板、版本历史和导出。基础编辑离线可用。在正文段落开头输入 `/` 打开插入菜单，输入 `/网页` 嵌入白板、`/wiki` 插入双链或 `/html` 编写可预览的 HTML。
- **图表与白板**　在正文输入 `/白板` 开始绘制，双击白板继续编辑，修改自动保存。通过「图表与白板」选择图表模板，也可以在白板中导入 Mermaid 流程图或时序图。
- **只读分享**　在文档右上角预览快照，创建 1/7/30 天或永久的只读链接，或导出离线 HTML。分享只提交确认时的正文与内嵌图片，白板转静态图；外部嵌入、关联页和编辑历史不随文档上传。
- **问答**　优先通过本机 ZMZAI Code 调用已配置的模型。问题和检索到的片段会发送给该模型，模型可能运行在远端。回答中的编号可以定位原文。
- **AI 写作**　选中文字后改写、翻译或总结，预览后再替换或插入。
- **导入与 AI 整理**　把 Markdown / TXT / PDF / DOCX 或链接导入为当前空间的普通页面，并保留原件与来源；选中页面或当前页后，用一句话让 AI 整理成新页面或导出 HTML，不覆盖已有笔记。
- **同步**　默认只保存在本机。登录后进入「同步管理」，手动选择要发往 ZMZAI Memory 的页面。云端移除需主动勾选。远程问答需要已同步的记忆库。

## 开发

准备 Node.js 22、pnpm 10、稳定版 Rust 和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

使用 `ZHEYE_HOME` 指定隔离的本地配置目录。全新安装默认使用用户目录下的 `.zheye`。页面保存在各自的空间文件夹中。保留空间内的隐藏元数据目录可延续版本和链接。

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

macOS 运行 `pnpm tauri build --bundles app`，Windows x64 运行 `pnpm tauri build --bundles nsis`。Windows 版的外部编辑器桥接暂限文件模式，采用 Unix 套接字的桌面 Agent 通道适用于 macOS。

## 许可

[MIT](LICENSE)。编辑交互参考 [ArcMD](https://github.com/Ciao1019/ArcMD)。第三方软件和服务遵循其各自的许可及条款。
