<p align="center">
  <img src="app-icon.png" width="72" height="72" alt="Zheye">
</p>

<h1 align="center">Zheye · 折页</h1>

<p align="center">
  <strong>Open-source, local-first Markdown knowledge base where every AI answer links straight back to the exact source paragraph.</strong>
</p>

<p align="center">
  <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check"><strong>Try 1-Min Live Demo (No Sign-Up)</strong></a> ·
  <a href="#download-desktop-app">Download Desktop App</a> ·
  <a href="https://zheye.zmzai.cloud/zheye.mp4?v=031-45">45s Product Walkthrough</a> ·
  <a href="README.zh-CN.md"><strong>简体中文</strong></a>
</p>

<p align="center">
  <a href="https://github.com/zmzai-cloud/zheye/actions/workflows/ci.yml"><img src="https://github.com/zmzai-cloud/zheye/actions/workflows/ci.yml/badge.svg" alt="Zheye CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a.svg" alt="MIT License"></a>
  <a href="https://github.com/zmzai-cloud/zheye/releases/latest"><img src="https://img.shields.io/github/v/release/zmzai-cloud/zheye?label=release" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux-18181b.svg" alt="macOS Windows Linux">
  <img src="https://img.shields.io/badge/AI-Ollama%20%7C%20LM%20Studio%20%7C%20OpenAI-2563eb.svg" alt="Local and Custom AI">
</p>

<p align="center">
  <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=hero_gif">
    <img src="docs/assets/zheye-hero.gif" width="100%" alt="Zheye 3D concept preview: click citation [1] in AI answers to jump to the exact highlighted Markdown source line">
  </a>
  <br>
  <sub>3D concept walkthrough of citation-to-source verification · <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check">Try the interactive 1-min browser exercise</a> or <a href="https://zheye.zmzai.cloud/zheye.mp4?v=031-45">watch the 45s desktop recording</a>.</sub>
</p>

---

## Why Zheye?

AI note tools often sound confident while quietly misquoting your own files — or lock your notes inside proprietary cloud databases. **Zheye** keeps every note as plain local `.md` files on your machine and turns every AI answer into a verifiable trail: click `[1]` to jump directly to the highlighted source paragraph before saving a single claim.

| Feature | Zheye (Open Source) | Obsidian | NotebookLM | Logseq |
| :--- | :--- | :--- | :--- | :--- |
| **Open Source** | **Yes (MIT)** | Closed-source | Closed-source | Yes (AGPL) |
| **Plain Local Markdown Files** | **Yes — 100% local disk by default** | Yes | No (cloud upload required) | Yes (outliner-first) |
| **Click-to-Verify AI Citations** | **Built-in `[1]` jump-to-source paragraph highlight** | Requires 3rd-party plugins | Cloud-only citations | Requires plugins |
| **Multi-Doc Comparison (2–6 docs)** | **Native diff & conflict Q&A across notes** | Manual / plugin | Multi-source cloud Q&A | Manual |
| **Local AI (Ollama / LM Studio)** | **Native, no account required** | Via plugins | No | Via plugins |
| **Built-in Whiteboard & Mind Map** | **Native `/whiteboard`, Mermaid & live mind map** | Canvas / plugins | No | Built-in whiteboard |

---

## Try It in 60 Seconds (In Browser)

Open the **[one-minute source check](https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check)**:

1. Click citation `[1]` in the draft answer.
2. Compare the unit in the draft against the highlighted line in the source note.
3. Pick the supported claim and download the corrected Markdown.

*The browser exercise uses fictional, scripted data — no account, model call, or file upload required.*

---

## Download Desktop App

Latest release: **[v0.5.1](https://github.com/zmzai-cloud/zheye/releases/tag/v0.5.1)** · [Changelog](CHANGELOG.md) · [Code signing policy](CODE_SIGNING.md) · [Privacy policy](PRIVACY.md)

| Platform | Direct Download | Notes |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | [Zheye-0.5.1-macOS-arm64.dmg](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-macOS-arm64.dmg) | Currently unnotarized — see [Code signing policy](CODE_SIGNING.md). |
| **Windows x64** | [Zheye-0.5.1-Windows-x64-Setup.exe](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Windows-x64-Setup.exe) | Run the unsigned installer directly (no unzip needed). |
| **Linux x86_64** | [Zheye-0.5.1-Linux-x86_64.AppImage](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Linux-x86_64.AppImage) | `chmod +x` to run; supports `.zsync` delta updates via AppImageUpdate. |
| **Checksums** | [SHA256SUMS.txt](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/SHA256SUMS.txt) | Verify before installing (`Source code (zip)` is for developers). |

### First-Run Setup (5 Minutes, No Sign-Up Required)

1. Open **Language settings (`语言`)** to switch to English (parts of onboarding and the Hangzhou travel sample are currently in Chinese).
2. Create a fresh test workspace, drop in [field-notes.md](https://zheye.zmzai.cloud/en/field-notes.md), and start editing. Markdown editing, `[[wiki]]` backlinks, split panes, mind map, search, and local related pages work **100% offline**.
3. Open **Appearance & Settings → AI & models**:
   - **Ollama**: `http://127.0.0.1:11434/v1` (offline, zero sign-up)
   - **LM Studio**: `http://127.0.0.1:1234/v1` (offline, zero sign-up)
   - **Custom OpenAI-compatible API**: OpenAI, OpenRouter, DeepSeek, or any `/v1` endpoint (API key stored in your OS keychain)
4. Click **Save and use**, then ask the workspace: *"What does the pilot tell us about wait times?"* Follow citation `[1]` back to the source paragraph — twelve out of twenty stores reported shorter waits, with zero minute counts logged — catching unsupported claims before they enter your draft.

> **Optional ZMZAI hosted account:** Uses a Chinese login UI and has no self-serve top-up page yet. New accounts include a small starter credit (¥1) for quick testing; active testers or bug/feedback contributors can email `mifindxuan@gmail.com` for extra test credit.

---

## Key Capabilities

- **Block + Source Markdown Editor**: Slash menu (`/`), dual-pane split view, block-scoped select-all (`⌘A`/`Ctrl+A`), templates, version history, `[[wiki]]` backlinks, and local-only Related Pages (zero model calls).
- **Live Document Mind Map**: Instant side-by-side outline map generated locally from your Markdown without altering the file or calling an LLM.
- **Cited Q&A & Multi-Doc Comparison**: Ask the whole workspace, current note, or `@`-mention 2 to 6 Markdown documents to compare agreements, differences, and conflicts with clickable `[1]` source highlights.
- **Topic Reports & Safe Exports**: Turn verified answers into structured Markdown reports with source backlinks, or create clean read-only HTML snapshots.
- **Whiteboard & Diagrams**: Embed `/whiteboard` sketches and import Mermaid flowcharts or sequence diagrams right inside notes.
- **Optional Self-Hosted Memory Sync**: Notes stay strictly local by default; opt in per page to sync with [ZMZAI Memory](https://github.com/zmzai-cloud/memory) (see [docs/MEMORY.md](docs/MEMORY.md)).

---

## Roadmap

- Complete English localization across onboarding, sample workspace, and UI menus.
- Signed & notarized macOS/Windows desktop installers.
- Stale-citation detection (flagging when a cited source paragraph changes after a report is saved).
- Expanded paragraph-level citation verification for imported PDF & DOCX documents.

---

## Build from Source

Built with **Tauri 2 + Rust + React + TypeScript**. Requires Node.js 22+, pnpm 10+, Rust 1.94+, and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

Run checks:

```sh
pnpm typecheck && pnpm test && pnpm build
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

See [README.zh-CN.md](README.zh-CN.md#开发) for detailed smoke tests & packaging scripts, [RELEASING.md](RELEASING.md) for release verification, and [CONTRIBUTING.md](CONTRIBUTING.md) to report bugs or open PRs.

[Open an issue](https://github.com/zmzai-cloud/zheye/issues/new) with your OS, the step where you got stuck, and what you expected (omit private notes and credentials).

## License

[MIT](LICENSE). Editor interactions inspired by [ArcMD](https://github.com/Ciao1019/ArcMD).
