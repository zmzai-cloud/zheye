<p align="center">
  <img src="app-icon.png" width="72" height="72" alt="Zheye">
</p>

<h1 align="center">Zheye · 折页</h1>

<p align="center">
  <strong>Open-source, local-first Markdown knowledge base where every AI answer links straight back to the exact source paragraph.</strong>
</p>

<p align="center">
  <a href="https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check"><strong>Try 1-Min Live Demo (No Sign-Up)</strong></a> ·
  <a href="https://zheye.zmzai.cloud/en/#desktop">Download Desktop App</a> ·
  <a href="https://zheye.zmzai.cloud/zheye.mp4?v=031-45">45s Product Walkthrough</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="CODE_SIGNING.md">Code signing policy</a> · <a href="PRIVACY.md">Privacy policy</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a.svg" alt="MIT License"></a>
  <a href="https://github.com/zmzai-cloud/zheye/releases/latest"><img src="https://img.shields.io/github/v/release/zmzai-cloud/zheye?label=release" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/Local--First-Pure%20Markdown-18181b.svg" alt="Local-First Pure Markdown">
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

AI note tools often sound confident while quietly misquoting your own files — or lock your notes inside proprietary cloud databases. **Zheye** keeps every note as plain local `.md` files on your computer and turns every AI answer into a verifiable trail: click `[1]` to jump directly to the highlighted source paragraph before saving a single claim.

| Feature | Zheye (Open Source) | Obsidian | NotebookLM | Logseq |
| :--- | :--- | :--- | :--- | :--- |
| **Open Source (MIT)** | **Yes (MIT)** | Closed-source | Closed-source | Yes (AGPL) |
| **Plain Local Markdown Files** | **Yes — 100% local disk by default** | Yes | No (cloud upload required) | Yes (outliner-first) |
| **Click-to-Verify AI Citations** | **Built-in `[1]` jump-to-source paragraph highlight** | Requires 3rd-party plugins | Cloud-only citations | Requires plugins |
| **Multi-Doc Comparison (2–6 docs)** | **Native diff & conflict Q&A across notes** | Manual / plugin | Multi-source cloud Q&A | Manual |
| **Local AI (Ollama / LM Studio)** | **Native, no account required** | Via plugins | No | Via plugins |
| **Built-in Whiteboard & Mermaid** | **Native `/whiteboard` & Mermaid import** | Canvas / plugins | No | Built-in whiteboard |

## Try It in 60 Seconds (In Browser)

Open the **[one-minute source check](https://zheye.zmzai.cloud/en/?utm_source=github&utm_medium=readme&utm_campaign=source_check)**:
1. Click citation `[1]` in the draft answer.
2. Compare the unit in the draft against the highlighted line in the source note.
3. Choose the supported claim and download the corrected Markdown.

*The browser exercise uses fictional, scripted data — no account, model call, or file upload required.*

## Try It on Your Desktop

1. Download the [Windows x64 installer (.exe)](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Windows-x64-Setup.exe), [macOS Apple Silicon disk image (.dmg)](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-macOS-arm64.dmg) or [Linux x86_64 AppImage](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/Zheye-0.5.1-Linux-x86_64.AppImage). Verify it against [SHA256SUMS.txt](https://github.com/zmzai-cloud/zheye/releases/download/v0.5.1/SHA256SUMS.txt). On Windows, run the unsigned `Setup.exe` directly. GitHub’s `Source code (zip)` contains the source files. The Mac build is unnotarized. On Linux, make the AppImage executable before opening it. The accompanying `.zsync` file supports incremental updates via AppImageUpdate.
2. Open **Language settings (`语言`)** to switch to English (parts of onboarding and the Hangzhou travel sample are currently in Chinese).
3. Open a fresh test workspace, add [field-notes.md](https://zheye.zmzai.cloud/en/field-notes.md), and create a draft. Markdown editing, `[[wiki]]` backlinks, search, and local related pages work completely offline.
4. Open **Appearance & Settings → AI & models** (`v0.4.0+`): connect **Ollama** (`http://127.0.0.1:11434/v1`), **LM Studio** (`http://127.0.0.1:1234/v1`), or any **OpenAI-compatible endpoint** without signing in — or sign in with a ZMZAI account.
5. Click **Save and use**, then ask the workspace: *"What does the pilot tell us about wait times?"* Follow citation `[1]` back to the source paragraph: twelve out of twenty stores reported shorter waits, while no minute counts were logged — catching unsupported percentage claims before they enter your draft.

> **Recommended for international users (no sign-up required):** Connect **Ollama**, **LM Studio**, or your own **OpenAI-compatible API key** (OpenAI, OpenRouter, DeepSeek, etc.) directly in **AI & models** for unlimited local-first usage.  
> **Optional ZMZAI hosted account:** Currently uses a Chinese login UI and has no self-serve top-up page yet. New accounts include a small starter credit (¥1) for quick testing; if you'd like extra hosted test credits (¥5–¥20 for active testers or bug/feedback contributors), email `mifindxuan@gmail.com` with your account email and use case.

## Key Capabilities

- **Block + Source Markdown Editor**: Slash menu (`/`), split preview, templates, version history, backlinks, and local-only Related Pages (zero model calls).
- **Cited Q&A & Document Comparison**: Query the whole workspace, current note, or `@`-mention 2 to 6 Markdown documents to compare overlaps, differences, and conflicts.
- **Topic Reports & Safe Exports**: Expand verified local answers into structured Markdown reports with source backlinks, or export clean offline HTML snapshots.
- **Whiteboard & Diagrams**: Embed `/whiteboard` sketches and Mermaid flowcharts/sequence diagrams directly inside notes.
- **Optional Self-Hosted Memory Sync**: Notes stay strictly local by default; opt in per page to sync with [ZMZAI Memory](https://github.com/zmzai-cloud/memory) (see [docs/MEMORY.md](docs/MEMORY.md)).

## Roadmap

- Complete English localization across onboarding, sample vault, and UI menus.
- Signed & notarized macOS/Windows desktop installers.
- Expanded citation verification for imported PDF & DOCX documents.
- Broader local model presets and faster multi-document comparison workflows.

## Build from Source & Contributing

Built with **Tauri 2 + Rust + React + TypeScript**. See [README.md](README.md#开发) for local dev commands and [CONTRIBUTING.md](CONTRIBUTING.md) to report bugs or open PRs.

[Open an issue](https://github.com/zmzai-cloud/zheye/issues/new) with your OS, the step where you got stuck, and what you expected (omit private notes and credentials).

## License

[MIT](LICENSE)
