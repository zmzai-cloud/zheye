# 折页发布检查

用同一份源码和锁文件制作三端安装包，先完成本地检查，再由维护者决定是否对外发布。下列校验命令不会创建标签、上传文件或部署网站。

## 1. 源码与版本

- 核对将要公开的差异，排除个人配置、笔记、签名材料、内部文档和构建缓存。确认第三方素材与新增依赖的许可。
- 在 [更新日志](CHANGELOG.md) 中写明功能、升级与回退要求。版本号以 `package.json` 为准。同步 Rust 工作区、桌面包、锁文件、Tauri 配置与官网下载链接。
- 从干净目录执行下列命令。参见[贡献指南](CONTRIBUTING.md) 中的开发环境和浏览器回归步骤。

```sh
node scripts/release.mjs check
node scripts/check-website.mjs
node --test scripts/test-release.mjs
pnpm install --frozen-lockfile
pnpm audit
pnpm test
pnpm build
python3 -B -m unittest discover -s ops/share
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo audit
```

`cargo audit` 需要单独安装 cargo-audit。检查所有已知漏洞和维护状态告警，记录受影响的平台、更新或暂缓理由。检查过程中若改动了锁文件，重新构建并复测。

0.5.0 审计记录（2026-12-30）：Linux 实际使用的 `zbus` 已更新至 5.19.2，`zvariant` 更新至 5.15.2。GTK 引入的 `field-offset` 从已撤回的 0.3.7 更新至 0.3.8。锁文件审计仍报告可选依赖 `secret-service` 引入的 `zbus` 4.4.0 和 `zvariant` 4.2.0（RUSTSEC-2026-0724、0740、0741）。Linux 启用的是同步后端 `dbus-secret-service`。用 `cargo tree --workspace --locked --target <目标平台>` 核对三个发行目标，旧版均不在构建树中。锁文件另有两代 `zbus_names`、`zvariant`、`zvariant_derive` 的停止维护提醒。后续更新 opener、keyring 或更换密钥存储后端时重新审计，保留告警。

## 2. 用户路径

- 用临时配置和虚构笔记验收，避免覆盖已安装的应用。覆盖免登录首启、编辑并重启、连接本地模型、按页提问、跨页对比、引用回查和报告存页。检查断开模型后可继续写作。
- 使用上个正式版的测试空间升级，核对普通文件、隐藏元数据和历史会话。测试回退时使用备份副本。
- 检查浅色与深色、小窗和大屏、键盘操作、白板和源码切换。运行 `node scripts/perf-startup.mjs` 检查生产分包，保留浏览器与机器环境信息。
- 检查分享时，在临时目录启动 `STATE_DIRECTORY="$(mktemp -d)" python3 -B ops/share/server.py`，开发页面使用 `http://127.0.0.1:1420`，另开终端运行 `ZHEYE_SHARE_LIVE=0 node scripts/smoke-share.mjs`。测试结束关闭本机服务。

## 3. 平台安装包

**macOS arm64**　在 Apple Silicon 上运行 `pnpm exec tauri build --ci --bundles app,dmg -- --locked`。只做本机测试时可在构建命令前加 `APPLE_SIGNING_IDENTITY="-"` 为应用临时签名。发布说明应列明实际签名和公证状态。

在已登录的 macOS 图形会话中，对可信的本地构建执行以下命令。脚本只读挂载映像并复制到临时目录，校验版本、架构、签名和 Applications 链接。它使用 0.3.1 数据库结构创建隔离空间，启动候选应用两次，检查最近打开的中文笔记、文件内容、文档 ID 和数据库完整性。它不会覆盖已安装的应用。旧版可能主动查询系统钥匙串，脚本不会运行旧版程序。

```sh
python3 -B scripts/smoke-macos.py target/release/bundle/dmg/折页_0.5.1_aarch64.dmg
```

**Windows x64**　从相同候选提交手动运行 [Windows x64 installer](.github/workflows/windows.yml)。工作流在一次性 Windows 环境校验旧版安装包和程序的 SHA-256，安装 0.3.1、覆盖升级、卸载，检查两版打开中文笔记的时间、程序版本和笔记内容。安装或升级失败时查看 `Windows-x64-smoke` 工件中的阶段记录。新版安装包仅在全部检查成功后上传。

Windows 目前只提供 NSIS 安装包。构建时传入 `--no-binary-patching`，防止 Tauri 在打包时临时写入安装包类型，确保安装后的 `zheye.exe` 与构建目录中的文件逐字节一致。如果将来同时提供多种 Windows 安装包并按类型自动更新，需重新评估此选项和校验基准。

将成功的 `Windows-x64` 工件解压到 `artifacts/`，其中包含安装包、`.exe.sha256` 和 `zheye-windows-smoke.json`。在对应的候选提交上运行下列命令，核对报告中的提交、安装包和安装后的程序。签名状态、首次运行的系统提示和凭据操作仍需人工核对。

GitHub Actions 下载的工件可能是 ZIP。发布时只把其中已验证的 `Zheye-<版本>-Windows-x64-Setup.exe` 作为 Windows 安装包上传，不要再次压缩。发行说明应直接链接到该文件。GitHub 自动列出的 `Source code (zip)` 是源码。

```sh
node scripts/release.mjs windows artifacts "$(git rev-parse HEAD)"
```

更新测试基线时，同步更新 `scripts/smoke-windows.ps1` 中旧版版本号、官方安装包与包内程序的哈希，以及 `scripts/smoke-macos.py` 中的旧版数据格式。

**Linux x86_64**　从同一候选提交手动运行 [Linux x86_64 AppImage](.github/workflows/linux.yml)。等待构建和 Ubuntu 24.04 启动测试全部通过。下载 Linux 工件到 `artifacts/`，保留 `Zheye-<版本>-Linux-x86_64.AppImage` 及同名 `.sha256`、`.zsync`。在发布草稿中一次上传这三份文件，确保增量元数据与官网包对应。

## 4. 汇总与校验

将最终安装包放入新建的 `artifacts` 目录。macOS 文件名为 `Zheye-<版本>-macOS-arm64.dmg`，Windows 文件名为 `Zheye-<版本>-Windows-x64-Setup.exe`。请一起保留 Windows 工作流的校验文件，脚本会在存在时核对它。

```sh
node scripts/release.mjs checksums artifacts
node scripts/release.mjs verify artifacts
(cd artifacts && shasum -a 256 -c SHA256SUMS.txt)
```

缺少任一平台、文件格式标志不符或已有校验清单时，生成命令会停止。验证命令只读，要求清单恰好包含三份安装包和 Linux 的增量更新文件。哈希用于比对文件内容，仍需单独核实签名和来源。若重新打包或重新签名，使用新目录重新生成清单。

发布时将更新日志中的候选状态改为发布日期，确认 CI 和三端验收结果。将同一提交的标签、发行说明、三端安装包、Linux 校验与增量文件和 `SHA256SUMS.txt` 关联。发布后重新下载核对哈希，确认官网版本和历史下载可用。遇到问题时恢复上一版下载入口并保留已发布文件的校验记录。
