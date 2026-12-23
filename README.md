# 折页 · Zheye

折页是 ZMZAI 推出的开源个人知识库，采用本地优先的设计。你的笔记以普通 Markdown 文件保存在电脑上。用双向链接整理资料，向 AI 提问，再点击回答中的引用核对原文。

[官网](https://zheye.zmzai.cloud) · [下载桌面应用](https://github.com/zmzai-cloud/zheye/releases/latest)

第一次打开即可体验杭州旅行示例。勾选出行清单，在西湖手记里跟随双向链接，或打开「问这个空间」规划半日路线。

想再看一次？在任意空间打开「外观与设置」或账号菜单，选择「重新开始新手引导」，也可在命令栏搜索「用户指引」。引导会保留示例中的编辑和勾选记录。

- **写作**　支持块编辑、源码、分屏、模板、版本历史和导出。基础编辑离线可用。
- **问答**　优先通过本机 ZMZAI Code 调用已配置的模型。问题和检索到的片段会发送给该模型，模型可能运行在远端。回答中的编号可以定位原文。
- **AI 写作**　选中文字后改写、翻译或总结，预览后再替换或插入。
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

浏览器预览使用模拟数据。运行 `pnpm exec playwright install chromium`，启动 `pnpm dev` 后在另一个终端运行 `node scripts/smoke-ui.mjs`。

## 打包

macOS 运行 `pnpm tauri build --bundles app`，Windows x64 运行 `pnpm tauri build --bundles nsis`。Windows 版的外部编辑器桥接暂限文件模式，采用 Unix 套接字的桌面 Agent 通道适用于 macOS。

## 许可

[MIT](LICENSE)。编辑交互参考 [ArcMD](https://github.com/Ciao1019/ArcMD)。第三方软件和服务遵循其各自的许可及条款。
