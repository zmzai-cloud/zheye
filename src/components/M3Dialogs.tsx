import { useEffect, useState } from "react";
import {
  ArchiveRestore,
  Check,
  Clock,
  Compass,
  FolderOpen,
  Image as ImageIcon,
  Keyboard,
  RotateCcw,
  Smile,
  X,
} from "lucide-react";

import { ipc, pickImageFiles } from "../lib/ipc";
import { openMemoryBrowser } from "./MemorySource";
import { isImeComposing } from "../lib/keyboard";
import { displayName, parseFrontmatter, splitFrontmatter } from "../lib/markdown";
import { DEFAULT_SPACE_THEME, normalizeSpaceTheme } from "../lib/theme";
import {
  SHORTCUT_ACTIONS,
  eventToBinding,
  findShortcutConflict,
  formatResolvedBindings,
  formatShortcut,
  shortcutDisplayGroups,
  type ShortcutActionId,
} from "../lib/shortcuts";
import { LANGUAGES, useT } from "../lib/i18n";
import type { CardInfo, DiffLine, PageWidth, SpaceTheme } from "../lib/types";
import { useAppStore } from "../store/app";
import { SpaceIcon } from "./Sidebar";
import { AiModelSettings } from "./AiModelSettings";
import { SyncManager } from "./SyncManager";
import { CardCover } from "./CardEmbed";
import { Select } from "./Select";
import { ColorPicker } from "./ColorPicker";

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatAge(ms: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function HistoryDialog() {
  const open = useAppStore((s) => s.historyOpen);
  const entries = useAppStore((s) => s.historyEntries);
  const snapshot = useAppStore((s) => s.historySnapshot);
  const loading = useAppStore((s) => s.historyLoading);
  const closeHistory = useAppStore((s) => s.closeHistory);
  const previewHistory = useAppStore((s) => s.previewHistory);
  const restoreHistoryVersion = useAppStore((s) => s.restoreHistoryVersion);
  const page = useAppStore((s) => s.page);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const [diffLines, setDiffLines] = useState<DiffLine[] | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffMode, setDiffMode] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeHistory();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeHistory]);

  useEffect(() => {
    setDiffLines(null);
    setDiffMode(false);
    setDiffLoading(false);
  }, [snapshot?.id]);

  const toggleDiff = async () => {
    if (!snapshot || !page || !activeSpaceId) return;
    if (diffMode) {
      setDiffMode(false);
      return;
    }
    setDiffLoading(true);
    try {
      const lines = await ipc.historyDiff(activeSpaceId, page.path, snapshot.id);
      setDiffLines(lines);
      setDiffMode(true);
    } catch {
      setDiffLines(null);
      setDiffMode(false);
    } finally {
      setDiffLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeHistory();
      }}
    >
      <div className="modal-card m3-modal history-modal" role="dialog" aria-modal="true" aria-label="版本历史">
        <header className="m3-modal-head">
          <div className="m3-modal-title">
            <Clock size={16} />
            <h3>版本历史</h3>
            {page && <span className="m3-modal-sub">{page.path}</span>}
          </div>
          <button type="button" className="icon-btn" title="关闭" onClick={closeHistory}>
            <X size={16} />
          </button>
        </header>
        <div className="history-body">
          <div className="history-list">
            {loading ? (
              <p className="m3-muted">载入中…</p>
            ) : entries.length === 0 ? (
              <p className="m3-muted">
                还没有历史快照。每次保存都会记录版本（10 分钟内合并，最多保留 100 份）。
              </p>
            ) : (
              entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`history-item${snapshot?.id === entry.id ? " is-active" : ""}`}
                  onClick={() => void previewHistory(entry.id)}
                >
                  <span className="history-time">{formatDateTime(entry.savedAtMs)}</span>
                  <span className="history-size">{formatBytes(entry.bytes)}</span>
                </button>
              ))
            )}
          </div>
          <div className="history-preview">
            {snapshot ? (
              <>
                <div className="history-preview-meta">
                  <span>
                    {formatDateTime(snapshot.savedAtMs)} · {snapshot.content.length} 字符
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost history-diff-toggle"
                    disabled={diffLoading}
                    onClick={() => void toggleDiff()}
                  >
                    {diffMode ? "隐藏差异" : diffLoading ? "比较中…" : "与当前版本比较"}
                  </button>
                </div>
                {diffMode && diffLines ? (
                  <div className="history-diff" role="list" aria-label="与当前版本的差异">
                    {diffLines.map((line, index) => (
                      <div
                        key={`${index}-${line.kind}`}
                        className={`history-diff-line is-${line.kind}`}
                        role="listitem"
                      >
                        <span className="history-diff-num">{line.oldLine ?? ""}</span>
                        <span className="history-diff-num">{line.newLine ?? ""}</span>
                        <span className="history-diff-text">
                          {line.segments.map((segment, segIndex) => (
                            <span
                              key={segIndex}
                              className={`diff-seg is-${segment.kind}`}
                            >
                              {segment.text || " "}
                            </span>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="history-preview-text">{snapshot.content}</pre>
                )}
                <div className="m3-modal-actions">
                  <button type="button" className="btn btn-ghost" onClick={closeHistory}>
                    关闭
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void restoreHistoryVersion(snapshot.id)}
                  >
                    <RotateCcw size={13} /> 恢复此版本
                  </button>
                </div>
              </>
            ) : (
              <p className="m3-muted">选择左侧一个版本预览内容。</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function LibraryDialog() {
  const open = useAppStore((s) => s.libraryOpen);
  const tab = useAppStore((s) => s.libraryTab);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const trashEntries = useAppStore((s) => s.trashEntries);
  const trashLoading = useAppStore((s) => s.trashLoading);
  const closeLibrary = useAppStore((s) => s.closeLibrary);
  const openLibrary = useAppStore((s) => s.openLibrary);
  const loadTrash = useAppStore((s) => s.loadTrash);
  const restoreTrash = useAppStore((s) => s.restoreTrash);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const openPage = useAppStore((s) => s.openPage);
  const importCard = useAppStore((s) => s.importCard);
  const createCard = useAppStore((s) => s.createCard);
  const askText = useAppStore((s) => s.askText);
  const vaultTick = useAppStore((s) => s.vaultTick);
  const [cards, setCards] = useState<CardInfo[]>([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [cardSpaceId, setCardSpaceId] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeLibrary();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeLibrary]);

  useEffect(() => {
    if (open && tab === "cards" && !cardSpaceId && activeSpaceId) {
      setCardSpaceId(activeSpaceId);
    }
  }, [open, tab, cardSpaceId, activeSpaceId]);

  useEffect(() => {
    if (!open || tab !== "cards" || !cardSpaceId) return;
    let cancelled = false;
    setCardsLoading(true);
    ipc
      .cardsList(cardSpaceId)
      .then((list) => {
        if (!cancelled) setCards(list);
      })
      .catch(() => {
        if (!cancelled) setCards([]);
      })
      .finally(() => {
        if (!cancelled) setCardsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, cardSpaceId, vaultTick]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeLibrary();
      }}
    >
      <div className="modal-card m3-modal library-modal" role="dialog" aria-modal="true" aria-label="资料库">
        <header className="m3-modal-head">
          <div className="m3-modal-title">
            <FolderOpen size={16} />
            <h3>资料库</h3>
          </div>
          <button type="button" className="memory-launch" onClick={() => {
            closeLibrary();
            openMemoryBrowser({ kind: "library" });
          }}>云端资料库</button>
          <button type="button" className="icon-btn" title="关闭" onClick={closeLibrary}>
            <X size={16} />
          </button>
        </header>
        <div className="m3-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "spaces"}
            className={`m3-tab${tab === "spaces" ? " is-active" : ""}`}
            onClick={() => openLibrary("spaces")}
          >
            空间
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "trash"}
            className={`m3-tab${tab === "trash" ? " is-active" : ""}`}
            onClick={() => openLibrary("trash")}
          >
            最近删除
            {trashEntries.length > 0 && tab === "trash" && (
              <span className="m3-tab-count">{trashEntries.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cards"}
            className={`m3-tab${tab === "cards" ? " is-active" : ""}`}
            onClick={() => openLibrary("cards")}
          >
            卡片
          </button>
        </div>
        {tab === "spaces" ? (
          <div className="library-spaces">
            {spaces.map((space) => (
              <div
                key={space.id}
                className={`library-space-row${space.id === activeSpaceId ? " is-active" : ""}`}
              >
                <SpaceIcon space={space} size={24} />
                <div className="library-space-info">
                  <span className="library-space-name">{space.name}</span>
                  <span className="library-space-path" title={space.path}>
                    {space.path}
                  </span>
                </div>
                {space.id === activeSpaceId ? (
                  <span className="library-current">
                    <Check size={12} /> 当前
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      closeLibrary();
                      void switchSpace(space.id);
                    }}
                  >
                    切换
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : tab === "cards" ? (
          <div className="library-cards">
            <div className="library-cards-toolbar">
              <label className="library-cards-source">
                <span>来源</span>
                <Select
                  ariaLabel="卡片来源 Space"
                  variant="library"
                  value={cardSpaceId}
                  options={spaces.map((space) => ({ value: space.id, label: space.name }))}
                  onChange={setCardSpaceId}
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  askText({
                    title: "新建卡片",
                    initial: "",
                    placeholder: "卡片标题",
                    confirmLabel: "创建",
                    onSubmit: (value) => {
                      closeLibrary();
                      void createCard(value.trim() || null);
                    },
                  })
                }
              >
                新建卡片
              </button>
            </div>
            {cardSpaceId !== activeSpaceId && (
              <p className="m3-muted">
                正在查看其他 Space 的卡片：点击卡片会连同引用附件复制到当前 Space 并打开。
              </p>
            )}
            {cardsLoading ? (
              <p className="m3-muted">载入中…</p>
            ) : cards.length === 0 ? (
              <div className="library-trash-empty">
                <FolderOpen size={22} />
                <p>还没有卡片。卡片保存在「卡片/」目录中，是可读的 Markdown。</p>
              </div>
            ) : (
              <div className="library-cards-grid">
                {cards.map((card) => (
                  <button
                    key={card.path}
                    type="button"
                    className="card-tile"
                    title={
                      cardSpaceId === activeSpaceId
                        ? card.path
                        : `复制 ${card.path} 到当前 Space`
                    }
                    onClick={() => {
                      if (cardSpaceId === activeSpaceId) {
                        closeLibrary();
                        void openPage(card.path);
                      } else {
                        closeLibrary();
                        void importCard(cardSpaceId, card.path);
                      }
                    }}
                  >
                    <CardCover spaceId={cardSpaceId} card={card} className="card-tile-cover" />
                    <span className="card-tile-body">
                      <span className="card-tile-title">{card.title}</span>
                      <span className="card-tile-excerpt">
                        {card.excerpt || card.path}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="library-trash">
            <p className="m3-muted">
              移入最近删除的页面保留 30 天；恢复时回到原位置，重名会自动编号不覆盖。
            </p>
            {trashLoading ? (
              <p className="m3-muted">载入中…</p>
            ) : trashEntries.length === 0 ? (
              <div className="library-trash-empty">
                <ArchiveRestore size={22} />
                <p>最近删除是空的。</p>
                <button type="button" className="btn btn-ghost" onClick={() => void loadTrash()}>
                  刷新
                </button>
              </div>
            ) : (
              trashEntries.map((entry) => (
                <div key={entry.id} className="library-trash-row">
                  <div className="library-trash-info">
                    <span className="library-trash-name">
                      {displayName(entry.originalPath)}
                      {entry.isFolder && <span className="library-folder-tag">文件夹</span>}
                    </span>
                    <span className="library-trash-path" title={entry.originalPath}>
                      {entry.originalPath} · {formatAge(entry.deletedAtMs)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void restoreTrash(entry.id)}
                  >
                    <ArchiveRestore size={13} /> 恢复
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const PAGE_WIDTHS: Array<{ value: PageWidth; label: string }> = [
  { value: "narrow", label: "窄" },
  { value: "standard", label: "标准" },
  { value: "wide", label: "宽" },
  { value: "full", label: "全宽" },
];

const PAPERS: Array<{ value: "snow" | "ivory" | "sepia" | "sage" | "slate"; label: string }> = [
  { value: "snow", label: "雪白" },
  { value: "ivory", label: "象牙" },
  { value: "sepia", label: "暖褐" },
  { value: "sage", label: "鼠尾草" },
  { value: "slate", label: "石板" },
];

export function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const page = useAppStore((s) => s.settingsPage);
  const prefs = useAppStore((s) => s.prefs);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const updateAppearance = useAppStore((s) => s.updateAppearance);
  const quietWriting = useAppStore((s) => s.quietWriting);
  const typewriterMode = useAppStore((s) => s.typewriterMode);
  const toggleTypewriter = useAppStore((s) => s.toggleTypewriter);
  const toggleFocusMode = useAppStore((s) => s.toggleFocusMode);
  const activeSpace = useAppStore(
    (s) => s.spaces.find((space) => space.id === s.activeSpaceId) ?? null,
  );
  const setSpaceTheme = useAppStore((s) => s.setSpaceTheme);
  const t = useT();
  const [capturingShortcut, setCapturingShortcut] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setSettingsOpen]);

  useEffect(() => {
    if (!open) {
      setCapturingShortcut(null);
      setShortcutError("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || !capturingShortcut) return;
    document.documentElement.dataset.capturingShortcut = "1";
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturingShortcut(null);
        setShortcutError("");
        return;
      }
      const binding = eventToBinding(event);
      if (!binding) {
        setShortcutError(t("请按下包含修饰键的快捷键（⌘/⌃/⌥/⇧）"));
        return;
      }
      const conflict = findShortcutConflict(
        prefs.shortcuts,
        capturingShortcut as ShortcutActionId,
        binding,
      );
      if (conflict) {
        setShortcutError(
          t("与「{label}」冲突：{binding}", {
            label: t(conflict.label),
            binding: formatShortcut(binding),
          }),
        );
        return;
      }
      updateAppearance({
        shortcuts: { ...(prefs.shortcuts ?? {}), [capturingShortcut]: binding },
      });
      setCapturingShortcut(null);
      setShortcutError("");
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      delete document.documentElement.dataset.capturingShortcut;
    };
  }, [open, capturingShortcut, prefs.shortcuts, updateAppearance, t]);

  if (!open) return null;

  const title = t(page === "ai" ? "AI 与模型" : page === "sync" ? "同步管理" : "外观与设置");
  const setPageWidth = (value: PageWidth) => {
    useAppStore.setState({ pageWidth: value });
    updateAppearance({ pageWidth: value });
  };
  const theme = normalizeSpaceTheme(activeSpace?.theme);
  const updateTheme = (patch: Partial<SpaceTheme>) => {
    if (!activeSpace) return;
    void setSpaceTheme(activeSpace.id, { ...theme, ...patch });
  };
  const setColorCount = (count: number) => {
    const fallbacks = ["#284ebc", "#5b7bd5", "#84a0e8"];
    const colors = Array.from(
      { length: count },
      (_, index) => theme.colors[index] ?? fallbacks[index] ?? "#284ebc",
    );
    updateTheme({ colors });
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setSettingsOpen(false);
      }}
    >
      <div className="modal-card m3-modal settings-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="m3-modal-head">
          <div className="m3-modal-title">
            <h3>{title}</h3>
            {page !== "appearance" && (
              <button type="button" className="settings-switch" onClick={() => setSettingsOpen(true)}>
                {t("外观与设置")}
              </button>
            )}
            {page !== "sync" && activeSpace && (
              <button type="button" className="settings-switch" onClick={() => setSettingsOpen(true, "sync")}>
                {t("同步管理")}
              </button>
            )}
            {page !== "ai" && (
              <button type="button" className="settings-switch" data-settings-page="ai" onClick={() => setSettingsOpen(true, "ai")}>
                {t("AI 与模型")}
              </button>
            )}
            {page === "appearance" && (
              <button type="button" className="settings-switch" onClick={() => void useAppStore.getState().replayGuide()}>
                <Compass size={14} />{t("重新开始新手引导")}
              </button>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (Esc)"
            onClick={() => setSettingsOpen(false)}
          >
            <X size={16} />
          </button>
        </header>
        {page === "ai" ? <AiModelSettings /> : page === "sync" && activeSpace ? <SyncManager key={activeSpace.id} space={activeSpace} /> : (
        <div className="settings-body">
          <section className="settings-section">
            <h4>{t("排版")}</h4>
            <label className="settings-row">
              <span className="settings-label">
                {t("正文字号")} <span className="settings-value">{prefs.fontSize.toFixed(1)} px</span>
              </span>
              <input
                type="range"
                min={13}
                max={22}
                step={0.5}
                value={prefs.fontSize}
                onChange={(event) => updateAppearance({ fontSize: Number(event.target.value) })}
              />
            </label>
            <label className="settings-row">
              <span className="settings-label">
                {t("行距")} <span className="settings-value">{prefs.lineHeight.toFixed(2)}</span>
              </span>
              <input
                type="range"
                min={1.3}
                max={2}
                step={0.02}
                value={prefs.lineHeight}
                onChange={(event) => updateAppearance({ lineHeight: Number(event.target.value) })}
              />
            </label>
            <label className="settings-row">
              <span className="settings-label">
                {t("AI 助手字号")} <span className="settings-value">{prefs.assistantFontSize.toFixed(1)} px</span>
              </span>
              <input
                type="range"
                min={11}
                max={17}
                step={0.2}
                value={prefs.assistantFontSize}
                onChange={(event) =>
                  updateAppearance({ assistantFontSize: Number(event.target.value) })
                }
              />
            </label>
            <div className="settings-row is-inline" data-settings-row="language">
              <span className="settings-label">{t("界面语言")}</span>
              <div className="segmented" role="group" aria-label={t("界面语言")}>
                {LANGUAGES.map((language) => (
                  <button
                    key={language.id}
                    type="button"
                    className={`segmented-item${prefs.language === language.id ? " is-active" : ""}`}
                    onClick={() => updateAppearance({ language: language.id })}
                  >
                    {t(language.label)}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="settings-section">
            <h4>{t("页面与侧栏")}</h4>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("页面宽度")}</span>
              <div className="segmented">
                {PAGE_WIDTHS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`segmented-item${prefs.pageWidth === item.value ? " is-active" : ""}`}
                    onClick={() => setPageWidth(item.value)}
                  >
                    {t(item.label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("侧栏密度")}</span>
              <div className="segmented">
                <button
                  type="button"
                  className={`segmented-item${prefs.sidebarDensity === "comfortable" ? " is-active" : ""}`}
                  onClick={() => updateAppearance({ sidebarDensity: "comfortable" })}
                >
                  {t("舒适")}
                </button>
                <button
                  type="button"
                  className={`segmented-item${prefs.sidebarDensity === "compact" ? " is-active" : ""}`}
                  onClick={() => updateAppearance({ sidebarDensity: "compact" })}
                >
                  {t("紧凑")}
                </button>
              </div>
            </div>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("文档小地图")}</span>
              <button
                type="button"
                className={`segmented-item${prefs.minimap ? " is-active" : ""}`}
                onClick={() => updateAppearance({ minimap: !prefs.minimap })}
              >
                {prefs.minimap ? t("已开启") : t("已关闭")}
              </button>
            </div>
          </section>

          <section className="settings-section">
            <h4>
              {t("空间主题")}
              {activeSpace && <span className="settings-theme-name">{activeSpace.name}</span>}
            </h4>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("配色数量")}</span>
              <div className="segmented">
                {[1, 2, 3].map((count) => (
                  <button
                    key={count}
                    type="button"
                    className={`segmented-item${theme.colors.length === count ? " is-active" : ""}`}
                    onClick={() => setColorCount(count)}
                  >
                    {t("{n} 色", { n: count })}
                  </button>
                ))}
              </div>
            </div>
            <div className="theme-color-row">
              {theme.colors.map((color, index) => (
                <ColorPicker
                  key={index}
                  value={color}
                  label={t("颜色 {n}", { n: index + 1 })}
                  onChange={(next) => {
                    const colors = [...theme.colors];
                    colors[index] = next;
                    updateTheme({ colors });
                  }}
                />
              ))}
            </div>
            <label className="settings-row">
              <span className="settings-label">
                {t("强度")} <span className="settings-value">{Math.round(theme.intensity * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={theme.intensity}
                onChange={(event) => updateTheme({ intensity: Number(event.target.value) })}
              />
            </label>
            <label className="settings-row">
              <span className="settings-label">
                {t("颗粒")} <span className="settings-value">{Math.round(theme.grain * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={theme.grain}
                onChange={(event) => updateTheme({ grain: Number(event.target.value) })}
              />
            </label>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("明暗")}</span>
              <div className="segmented">
                {(
                  [
                    { value: "auto", label: "自动" },
                    { value: "light", label: "亮" },
                    { value: "dark", label: "暗" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`segmented-item${theme.mode === item.value ? " is-active" : ""}`}
                    onClick={() => updateTheme({ mode: item.value })}
                  >
                    {t(item.label)}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost settings-reset"
              onClick={() => updateTheme({ ...DEFAULT_SPACE_THEME })}
            >
              {t("恢复默认主题")}
            </button>
          </section>

          <section className="settings-section">
            <h4>{t("纸面预设")}</h4>
            <div className="paper-swatches">
              {PAPERS.map((paper) => (
                <button
                  key={paper.value}
                  type="button"
                  className={`paper-swatch${prefs.paperPreset === paper.value ? " is-active" : ""}`}
                  data-paper-swatch={paper.value}
                  onClick={() => updateAppearance({ paperPreset: paper.value })}
                >
                  <span className="paper-swatch-chip" />
                  <span>{t(paper.label)}</span>
                </button>
              ))}
            </div>
          </section>
          <section className="settings-section">
            <h4>{t("专注与滚动")}</h4>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("写作时淡化界面")}</span>
              <button type="button" aria-label={t("写作时淡化界面")} aria-pressed={quietWriting}
                className={`segmented-item${quietWriting ? " is-active" : ""}`}
                onClick={() => useAppStore.setState({ quietWriting: !quietWriting })}>
                {quietWriting ? t("已开启") : t("已关闭")}
              </button>
            </div>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("打字机滚动")}</span>
              <button
                type="button"
                className={`segmented-item${typewriterMode ? " is-active" : ""}`}
                onClick={() => toggleTypewriter()}
              >
                {typewriterMode ? t("已开启") : t("已关闭")}
              </button>
            </div>
            <div className="settings-row is-inline">
              <span className="settings-label">{t("专注模式 · ⇧⌘F")}</span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setSettingsOpen(false);
                  toggleFocusMode();
                }}
              >
                {t("进入专注模式")}
              </button>
            </div>
          </section>
          <section className="settings-section">
            <h4>{t("快捷键")}</h4>
            <p className="settings-shortcut-hint">
              {t("点击「修改」后按下新的组合键（需包含 ⌘/⌃/⌥/⇧）；冲突会提示且不会保存。")}
            </p>
            {shortcutError && (
              <div className="settings-shortcut-error" role="alert">
                {shortcutError}
              </div>
            )}
            <div className="shortcut-editor-list">
              {SHORTCUT_ACTIONS.map((action) => {
                const custom = prefs.shortcuts?.[action.id];
                const capturing = capturingShortcut === action.id;
                return (
                  <div
                    key={action.id}
                    className={`shortcut-editor-row${capturing ? " is-capturing" : ""}`}
                  >
                    <span className="shortcut-editor-label">{action.label}</span>
                    <kbd className="shortcut-editor-keys">
                      {capturing ? t("按下新快捷键…") : formatResolvedBindings(action, prefs.shortcuts)}
                    </kbd>
                    <button
                      type="button"
                      className="btn btn-ghost shortcut-editor-btn"
                      onClick={() => {
                        setShortcutError("");
                        setCapturingShortcut(capturing ? null : action.id);
                      }}
                    >
                      {capturing ? t("取消") : t("修改")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost shortcut-editor-btn"
                      disabled={!custom}
                      onClick={() => {
                        const next = { ...(prefs.shortcuts ?? {}) };
                        delete next[action.id];
                        updateAppearance({ shortcuts: next });
                        setShortcutError("");
                      }}
                    >
                      {t("重置")}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
          <p className="settings-foot">
            {t("外观变更立即生效并保存到本机偏好设置；style.json 支持热重载。")}
          </p>
        </div>
        )}
      </div>
    </div>
  );
}

const PAGE_EMOJIS = [
  "📘", "📗", "📙", "📕", "📓", "📔", "📒", "📚", "📝", "📄",
  "🗒️", "📋", "📌", "📎", "🔖", "🏷️", "🗂️", "📁", "📂", "🗃️",
  "🧠", "💡", "🎯", "✅", "⭐", "🌱", "🌿", "🍀", "🌳", "🌸",
  "☀️", "🌙", "✨", "🔥", "⚡", "🌈", "☁️", "❄️", "🌊", "🏔️",
  "☕", "🍵", "🍎", "🍋", "🍇", "🎨", "🎵", "🎧", "📷", "🎬",
  "🧩", "🛠️", "🔬", "🔭", "🧭", "🗺️", "🏠", "💼", "🚀", "💎",
];

const PAGE_COVERS: Array<{ value: string; label: string }> = [
  { value: "dawn", label: "晨曦" },
  { value: "sage", label: "鼠尾草" },
  { value: "dusk", label: "暮色" },
  { value: "sand", label: "沙丘" },
  { value: "ocean", label: "海洋" },
  { value: "berry", label: "莓果" },
];

export function PageCustomizeDialog() {
  const open = useAppStore((s) => s.pageCustomizeOpen);
  const page = useAppStore((s) => s.page);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const setPageCustomizeOpen = useAppStore((s) => s.setPageCustomizeOpen);
  const setPageMeta = useAppStore((s) => s.setPageMeta);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPageCustomizeOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setPageCustomizeOpen]);

  if (!open || !page) return null;
  const meta = parseFrontmatter(splitFrontmatter(page.content).frontmatter);
  const currentIcon = meta.icon ?? "";
  const currentCover = meta.cover ?? "";

  const chooseCoverImage = async () => {
    const paths = await pickImageFiles();
    if (!paths[0] || !spaceId) {
      if (!paths[0]) useAppStore.getState().toast("桌面端可选取本地图片作为封面", "info");
      return;
    }
    try {
      const saved = await ipc.vaultImportImage(spaceId, page.path, paths[0]);
      await setPageMeta({ cover: saved.src });
    } catch {
      useAppStore.getState().toast("导入封面图片失败", "error");
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setPageCustomizeOpen(false);
      }}
    >
      <div
        className="modal-card m3-modal page-customize-modal"
        role="dialog"
        aria-modal="true"
        aria-label="页面图标与封面"
      >
        <header className="m3-modal-head">
          <div className="m3-modal-title">
            <Smile size={16} />
            <h3>页面图标与封面</h3>
            <span className="m3-modal-sub">{page.path}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (Esc)"
            onClick={() => setPageCustomizeOpen(false)}
          >
            <X size={16} />
          </button>
        </header>
        <div className="page-customize-body">
          <section className="settings-section">
            <h4>图标</h4>
            <div className="emoji-grid">
              {PAGE_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className={`emoji-cell${currentIcon === emoji ? " is-active" : ""}`}
                  onClick={() =>
                    void setPageMeta({ icon: currentIcon === emoji ? null : emoji })
                  }
                >
                  {emoji}
                </button>
              ))}
            </div>
            {currentIcon && (
              <button
                type="button"
                className="btn btn-ghost settings-reset"
                onClick={() => void setPageMeta({ icon: null })}
              >
                移除图标
              </button>
            )}
          </section>
          <section className="settings-section">
            <h4>封面</h4>
            <div className="cover-grid">
              {PAGE_COVERS.map((cover) => (
                <button
                  key={cover.value}
                  type="button"
                  className={`cover-option cover-${cover.value}${currentCover === cover.value ? " is-active" : ""}`}
                  title={cover.label}
                  onClick={() =>
                    void setPageMeta({
                      cover: currentCover === cover.value ? null : cover.value,
                    })
                  }
                >
                  <span>{cover.label}</span>
                </button>
              ))}
              <button
                type="button"
                className="cover-option cover-option-image"
                title="选取图片作为封面"
                onClick={() => void chooseCoverImage()}
              >
                <ImageIcon size={16} />
                <span>图片</span>
              </button>
            </div>
            <div className="page-customize-foot">
              {currentCover && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void setPageMeta({ cover: null })}
                >
                  移除封面
                </button>
              )}
              <span className="settings-foot">
                图标与封面保存在 Markdown frontmatter（icon / cover）中。
              </span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsDialog() {
  const open = useAppStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const shortcuts = useAppStore((s) => s.prefs.shortcuts);
  const t = useT();
  const groups = shortcutDisplayGroups(shortcuts);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setShortcutsOpen]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setShortcutsOpen(false);
      }}
    >
      <div
        className="modal-card shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键汇总"
      >
        <div className="shortcuts-head">
          <div className="shortcuts-title">
            <Keyboard size={17} />
            <h3>{t("快捷键汇总")}</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (Esc)"
            autoFocus
            onClick={() => setShortcutsOpen(false)}
          >
            <X size={16} />
          </button>
        </div>
        <div className="shortcuts-grid">
          {groups.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <h4>{t(group.title)}</h4>
              {group.items.map((item) => (
                <div key={`${group.title}-${item.keys}-${item.label}`} className="shortcuts-row">
                  <span>{t(item.label)}</span>
                  <kbd>{item.keys}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
        <div className="shortcuts-foot">
          {t("快捷键可在 Mac（⌘/⌥/⌃）与 Windows/Linux（Ctrl/Alt）上按对应修饰键使用；可在「外观与设置 → 快捷键」中自定义并检测冲突；分屏拖动、双击分隔条与侧栏拖拽同样支持鼠标操作。")}
        </div>
      </div>
    </div>
  );
}
