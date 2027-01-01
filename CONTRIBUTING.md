# 参与折页开发

欢迎提交问题、改进文档或发起 Pull Request。涉及凭据、笔记泄露或访问越权时，请先看[安全报告指引](SECURITY.md)。

## 用示例数据开始

在仓库根目录使用 Node.js 22.12 或更高的 22.x 版本及 pnpm 10。CI 使用 pnpm 10.34.5。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的地址。浏览器预览使用模拟空间和模拟 AI，可以直接检查界面与问答交互，无需账号、API Key、ZMZAI Code 或本地推理服务。

验证真实文件读写、系统钥匙串或桌面窗口时，先按 [中文 README](README.zh-CN.md#开发) 准备 Rust 和 Tauri 依赖。关闭单独启动的 Vite 服务后运行 `pnpm tauri dev`，该命令会自行启动 Vite。在 macOS 上可用下面的命令以未登录状态启动。

```sh
ZHEYE_HOME="$(mktemp -d)" TOME_PAT='' TOME_LOCAL_AI=off pnpm tauri dev
```

`ZHEYE_HOME` 只隔离应用配置。请另建临时空间，使用虚构笔记。自定义模型保存的 API Key 仍会写入系统钥匙串。

## 按改动选择验证

| 涉及范围 | 在仓库根目录运行 |
| --- | --- |
| 前端与状态管理 | `pnpm test` 和 `pnpm build`，构建包含类型检查 |
| 桌面、核心库与 CLI | `cargo test --workspace --locked` |
| Rust 格式与静态检查 | `cargo fmt --all -- --check` 和 `cargo clippy --workspace --all-targets --locked -- -D warnings` |
| 只读分享服务 | `python3 -B -m unittest discover -s ops/share`，使用临时数据库和回环服务 |
| 发布元数据与安装包校验 | `node scripts/release.mjs check` 和 `node --test scripts/test-release.mjs`，详见[发布检查](RELEASING.md) |

浏览器测试先运行一次 `pnpm exec playwright install chromium`。保持 `pnpm dev` 运行，在另一终端按需执行以下命令。修改前端代码后，请重新启动测试用的开发服务器，避免热更新使测试和页面各自加载一份状态。

| 检查内容 | 命令 |
| --- | --- |
| 免登录首启、首次编辑和跳过 AI | `node scripts/smoke-onboarding.mjs` |
| 模型切换和免登录使用 | `node scripts/smoke-models.mjs` |
| 范围、对比、核对原文及存页 | `node scripts/smoke-ask.mjs` |
| 旧对话迁移、切换、草稿、重命名与删除 | `node scripts/smoke-history.mjs` |
| 报告确认、来源复核、重试和导出 | `node scripts/smoke-report.mjs` |
| 本机关联、复制双链和快速切页 | `node scripts/smoke-related.mjs` |
| 完整交互回归 | `node scripts/smoke-ui.mjs` |
| 白板和图表 | `node scripts/smoke-whiteboard.mjs` |
| 生产首屏资源、源码和白板延迟加载 | 先 `pnpm build`，再 `node scripts/perf-startup.mjs`，该脚本会自行启动预览 |

## 可选的真实本地模型测试

启动本机免密的 OpenAI 兼容服务，确保模型已加载。将端口和模型名改为服务实际使用的值。

```sh
ZHEYE_TEST_MODEL_PORT=11434 ZHEYE_TEST_MODEL_NAME=qwen2.5:7b \
  cargo test --locked -p zheye --lib live_local_citations -- --ignored --nocapture
```

测试只请求 `127.0.0.1` 下的 `/v1/chat/completions`，在临时目录创建三篇虚构笔记并选取两篇，检查回答中的两个日期和对应段落引用。它不会读取个人空间或提供 API Key。生成结果可能随模型和采样变化。默认 CI 不下载模型，也不使用任何线上配额。

## 分享改动

- 报告问题时附上折页版本、系统版本、最短复现步骤和预期结果。截图或日志请先脱敏。
- 在 PR 中说明用户能感知的变化、验证过的平台和结果。修复缺陷时尽量附上回归测试。
- 如果改动影响 Markdown 文件、空间元数据或 IPC，请在 PR 中说明格式变化、旧数据如何读取及迁移方式。测试请保留一份旧格式的示例。
- 代码采用 [MIT 许可](LICENSE)。引入第三方代码或素材时，请注明来源和许可。
