import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Columns2, Command, CornerDownLeft, FileText, Search, SquareStack } from "lucide-react";

import { ipc, pickFolder } from "../lib/ipc";
import { getEditorSelection } from "../lib/editorBridge";
import { openMemoryBrowser } from "./MemorySource";
import { displayName } from "../lib/markdown";
import { useT } from "../lib/i18n";
import { isImeComposing } from "../lib/keyboard";
import { exportCurrentDocx, exportCurrentHtml, printCurrentPage } from "../lib/exportActions";
import { openBeside, useAppStore } from "../store/app";
import type { SearchHit, TreeNode } from "../lib/types";

interface PaletteItem {
  id: string;
  kind: "page" | "hit" | "command" | "space";
  title: string;
  subtitle?: string;
  snippet?: string;
  run: () => void;
}

function flattenPages(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "page") out.push(node);
    if (node.children) out.push(...flattenPages(node.children));
  }
  return out;
}

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

export function CommandPalette() {
  const open = useAppStore((s) => s.paletteOpen);
  const forSplit = useAppStore((s) => s.paletteForSplit);
  const panes = useAppStore((s) => s.panes);
  const setOpen = useAppStore((s) => s.setPaletteOpen);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const tree = useAppStore((s) => s.tree);
  const prefs = useAppStore((s) => s.prefs);
  const spaces = useAppStore((s) => s.spaces);
  const currentPath = useAppStore((s) => s.page?.path ?? null);
  const paletteSeed = useAppStore((s) => s.paletteSeed);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncedQuery = useDebounced(query.trim(), 90);
  const keyboardNav = useRef(false);
  const requestSeq = useRef(0);
  const t = useT();

  useLayoutEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    setHits([]);
    keyboardNav.current = false;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [open, forSplit]);

  useEffect(() => {
    if (!open || !paletteSeed) return;
    setQuery(paletteSeed);
    setSelected(0);
    useAppStore.setState({ paletteSeed: "" });
  }, [open, paletteSeed]);

  useEffect(() => {
    if (!open) return;
    const q = debouncedQuery;
    const seq = ++requestSeq.current;
    if (forSplit || !activeSpaceId || q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    ipc
      .searchQuery(activeSpaceId, q, 8)
      .then((result) => {
        if (seq !== requestSeq.current) return;
        setHits(result);
      })
      .catch(() => {
        if (seq === requestSeq.current) setHits([]);
      })
      .finally(() => {
        if (seq === requestSeq.current) setSearching(false);
      });
  }, [open, forSplit, debouncedQuery, activeSpaceId]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const store = useAppStore.getState();
    const q = query.trim().toLowerCase();
    if (forSplit) {
      const recent = prefs.recentPages.filter((entry) => entry.spaceId === activeSpaceId);
      const rank = new Map(recent.map((entry, i) => [entry.path, i]));
      const openPaths = new Set(panes.map((pane) => pane.path));
      // Offer a different note first, followed by already visible files.
      const order = (path: string) => openPaths.has(path)
        ? recent.length + (path === currentPath ? 2 : 1)
        : rank.get(path) ?? recent.length;
      return flattenPages(tree)
        .filter(({ path }) => path.toLowerCase().includes(q))
        .sort((a, b) => order(a.path) - order(b.path))
        .map<PaletteItem>(({ path, name }) => ({
          id: `split-${path}`,
          kind: "page",
          title: displayName(name),
          subtitle: path === currentPath ? "当前文件 · 并排查看" : openPaths.has(path) ? "切换到已打开的分屏" : path,
          run: () => void openBeside(path),
        }));
    }
    const commands: Array<{
      id: string;
      title: string;
      subtitle?: string;
      keywords: string;
      run: () => void;
    }> = [
      {
        id: "cmd-new-page",
        title: t("新建页面"),
        subtitle: "⌘N",
        keywords: "new page create 新建 页面",
        run: () => void store.newPage(),
      },
      {
        id: "cmd-new-database",
        title: "新建数据库",
        subtitle: ".db.md",
        keywords: "database db table board 数据库 表格 看板",
        run: () => void store.newDatabase(),
      },
      {
        id: "cmd-new-folder",
        title: t("新建文件夹"),
        subtitle: "⇧⌘N",
        keywords: "new folder 新建 文件夹",
        run: () => store.newFolder(),
      },
      {
        id: "cmd-import-files",
        title: "导入文件为页面…",
        subtitle: "MD / TXT / PDF / DOCX",
        keywords: "import file pdf docx txt markdown 导入 页面 文件",
        run: () => void store.importFiles(),
      },
      {
        id: "cmd-import-link",
        title: "保存链接为页面…",
        keywords: "import link url bookmark 链接 网页 保存 页面",
        run: () => store.importLink(),
      },
      {
        id: "cmd-ai-compare",
        title: "对比多篇文档…",
        subtitle: "2–6 篇页面",
        keywords: "compare selected ai 区别 对比 比较 差异 冲突 指定页面",
        run: () => store.openComparison(),
      },
      {
        id: "cmd-ai-organize",
        title: "AI 整理当前页 / 所选页面…",
        subtitle: store.selectedPaths.length
          ? `已选 ${store.selectedPaths.length} 项`
          : store.page
            ? "当前页"
            : "",
        keywords: "ai organize summarize document html 整理 思路 总结 文档 导出",
        run: () => store.openAiOrganize(),
      },
      {
        id: "cmd-sidebar",
        title: t("折叠 / 展开侧栏"),
        subtitle: "⌘\\",
        keywords: "sidebar collapse expand 侧栏",
        run: () => store.toggleSidebar(),
      },
      {
        id: "cmd-outline",
        title: store.outlineOpen ? t("收起目录") : t("展开目录"),
        subtitle: "⇧⌘O",
        keywords: "outline toc 目录",
        run: () => store.setOutlineOpen(!store.outlineOpen),
      },
      {
        id: "cmd-width",
        title: t("切换页面宽度"),
        subtitle: "⌥⌘P",
        keywords: "width page 宽度 页面",
        run: () => store.cyclePageWidth(),
      },
      {
        id: "cmd-ai",
        title: store.aiOpen ? t("关闭 AI 问答") : t("问这个空间（AI 问答）"),
        subtitle: "⌘J",
        keywords: "ai ask chat memory 记忆 问答 提问 助手",
        run: () => store.toggleAi(),
      },
      {
        id: "cmd-ai-models",
        title: t("AI 与模型"),
        keywords: "models ollama lm studio api key 自定义 模型 设置 本地 账号",
        run: () => store.setSettingsOpen(true, "ai"),
      },
      {
        id: "cmd-ai-write",
        title: "AI 写作（续写 / 改写 / 翻译 / 总结 / 扩写 / 自定义）",
        subtitle: "选区",
        keywords:
          "ai write continue rewrite translate summarize expand custom 写作 续写 改写 翻译 总结 扩写",
        run: () => {
          const selection = getEditorSelection();
          if (!selection || !selection.text.trim()) {
            store.toast("请先在编辑器中选中文本", "info");
            return;
          }
          store.openAiWrite(
            "rewrite",
            selection.text,
            { from: selection.from, to: selection.to },
            selection.context,
          );
        },
      },
      {
        id: "cmd-auth",
        title: store.auth?.loggedIn ? t("退出 ZMZAI 账号") : t("登录 ZMZAI 账号"),
        keywords: "account login logout auth 登录 退出 账号 钥匙串",
        run: () => {
          if (store.auth?.loggedIn) void store.logout();
          else void store.login();
        },
      },
      {
        id: "cmd-settings",
        title: t("外观与设置…"),
        subtitle: "⌘,",
        keywords: "settings appearance font paper theme 设置 外观 字号 纸面 行距",
        run: () => store.setSettingsOpen(true),
      },
      {
        id: "cmd-shortcuts",
        title: t("快捷键汇总"),
        subtitle: "⌘/",
        keywords: "keyboard shortcuts 快捷键 帮助",
        run: () => store.setShortcutsOpen(true),
      },
      {
        id: "cmd-global-replace",
        title: t("全局查找替换"),
        subtitle: "⇧⌘R",
        keywords: "global replace 全局 替换 查找 replace",
        run: () => store.setGlobalReplaceOpen(true),
      },
      {
        id: "cmd-today-note",
        title: t("今日笔记"),
        subtitle: "⌥⌘T",
        keywords: "today daily note 今日 日记 daily-note",
        run: () => void store.openTodayNote(),
      },
      {
        id: "cmd-templates",
        title: t("模板：从模板新建 / 存为模板"),
        subtitle: "空间模板",
        keywords: "template templates 模板 新建 保存",
        run: () => store.setTemplatesOpen(true),
      },
      {
        id: "cmd-toggle-minimap",
        title: t("切换文档小地图"),
        subtitle: t("外观"),
        keywords: "minimap 小地图 缩略图",
        run: () => store.updateAppearance({ minimap: !store.prefs.minimap }),
      },
      {
        id: "cmd-mindmap",
        title: "文档思维导图",
        subtitle: "在右侧展开",
        keywords: "mindmap mind map outline 思维导图 导图 脑图",
        run: () => store.setMindMapOpen(true),
      },
      {
        id: "cmd-new-whiteboard",
        title: "新建白板",
        subtitle: ".excalidraw.svg",
        keywords: "whiteboard excalidraw draw 白板 画板 绘图",
        run: () => void store.newWhiteboard(),
      },
      {
        id: "cmd-export-html",
        title: "导出 HTML",
        subtitle: ".html",
        keywords: "export html 导出 网页",
        run: () => void exportCurrentHtml(),
      },
      {
        id: "cmd-export-docx",
        title: "导出 DOCX",
        subtitle: ".docx",
        keywords: "export docx word 导出 文档",
        run: () => void exportCurrentDocx(),
      },
      {
        id: "cmd-print",
        title: "打印 / 导出 PDF",
        subtitle: "⌘P",
        keywords: "print pdf 打印 导出 pdf",
        run: () => void printCurrentPage(),
      },
      {
        id: "cmd-library",
        title: t("打开资料库（空间 / 最近删除）"),
        keywords: "library trash spaces restore 资料库 回收站 最近删除",
        run: () => store.openLibrary("spaces"),
      },
      {
        id: "cmd-trash",
        title: t("查看最近删除"),
        keywords: "trash restore recycle 最近删除 回收站 恢复",
        run: () => store.openLibrary("trash"),
      },
      {
        id: "cmd-bookmark",
        title: t("为当前块添加 / 移除书签"),
        subtitle: "⌘D",
        keywords: "bookmark 书签 收藏",
        run: () => void store.toggleBookmark(),
      },
      {
        id: "cmd-readonly",
        title:
          store.page && store.readonlyPaths[store.page.path] ? "解除只读" : "锁定为只读",
        keywords: "readonly lock 只读 锁定",
        run: () => void store.toggleReadonly(),
      },
      {
        id: "cmd-focus",
        title: store.focusMode ? "退出专注模式" : "进入专注模式",
        subtitle: "⇧⌘F",
        keywords: "focus zen 专注 模式 沉浸",
        run: () => store.toggleFocusMode(),
      },
      {
        id: "cmd-typewriter",
        title: store.typewriterMode ? "关闭打字机滚动" : "开启打字机滚动",
        keywords: "typewriter scroll 打字机 滚动",
        run: () => store.toggleTypewriter(),
      },
      {
        id: "cmd-source",
        title: store.sourceMode ? "切换回富文本模式" : "切换到源码模式",
        subtitle: "⇧⌘M",
        keywords: "source markdown code 源码 模式 markdown",
        run: () => store.toggleSourceMode(),
      },
      {
        id: "cmd-split-file",
        title: "文件分屏",
        subtitle: "选择另一篇笔记",
        keywords: "split file pane 分屏 并排 左右 打开文件",
        run: () => store.setPaletteOpen(true, true),
      },
      {
        id: "cmd-split-add",
        title: t("添加分屏"),
        subtitle: "⌃⇧=",
        keywords: "split pane new 分屏 面板 左右",
        run: () => void store.addPane(),
      },
      {
        id: "cmd-split-close",
        title: t("关闭当前分屏"),
        subtitle: "⌃⇧−",
        keywords: "split close pane 关闭分屏",
        run: () => {
          if (store.activePaneId) void store.closePane(store.activePaneId);
        },
      },
      {
        id: "cmd-split-next",
        title: t("切换到下一个分屏"),
        subtitle: "⌃⇧Tab",
        keywords: "split next pane 分屏 下一个",
        run: () => void store.focusNextPane(),
      },
      {
        id: "cmd-expand-all",
        title: t("展开 / 收起全部文件夹"),
        keywords: "expand collapse folders 文件夹",
        run: () => store.toggleExpandedAll(),
      },
      {
        id: "cmd-new-space",
        title: t("新建空间…"),
        keywords: "new space vault 新建 空间",
        run: () => {
          void pickFolder("选择一个空文件夹作为新空间").then((folder) => {
            if (folder) void store.createSpaceFromFolder(folder);
          });
        },
      },
    ];
    commands.push({
      id: "cmd-replay-guide",
      title: t("重新开始新手引导"),
      keywords: "重新运行 用户指引 新手指引 新手引导 教程 杭州 入门 示例 tour guide onboarding",
      run: () => void store.replayGuide(),
    });
    const commandItems: PaletteItem[] = commands
      .filter((c) => !q || c.title.toLowerCase().includes(q) || c.keywords.includes(q))
      .map((c) => ({
        id: c.id,
        kind: "command",
        title: c.title,
        subtitle: c.subtitle,
        run: c.run,
      }));
    const spaceItems: PaletteItem[] = spaces
      .filter(
        (s) =>
          s.id !== activeSpaceId &&
          (!q || s.name.toLowerCase().includes(q) || "切换空间 space".includes(q)),
      )
      .slice(0, 5)
      .map((s) => ({
        id: `space-${s.id}`,
        kind: "space",
        title: t("切换到「{name}」", { name: s.name }),
        subtitle: t("空间"),
        run: () => void store.switchSpace(s.id),
      }));

    const pages = flattenPages(tree);
    const nameMatches: PaletteItem[] = pages
      .filter((p) => {
        if (!q) return false;
        return (
          p.name.toLowerCase().includes(q) ||
          displayName(p.name).toLowerCase().includes(q) ||
          p.path.toLowerCase().includes(q)
        );
      })
      .slice(0, 6)
      .map((p) => ({
        id: `path-${p.path}`,
        kind: "page",
        title: displayName(p.name),
        subtitle: p.path,
        run: () => void store.openPage(p.path),
      }));
    const namedPaths = new Set(nameMatches.map((item) => item.subtitle));
    const hitItems: PaletteItem[] = q
      ? hits
          .filter((hit) => !namedPaths.has(hit.path))
          .map((hit) => ({
            id: `hit-${hit.path}`,
            kind: "hit",
            title: hit.title,
            subtitle: hit.path,
            snippet: hit.snippet,
            run: () => {
              useAppStore.setState({ findSeed: query.trim() });
              void store.openPage(hit.path).then(() => {
                store.setFindOpen(true);
              });
            },
          }))
      : [];

    if (!q) {
      const recent = prefs.recentPages
        .filter((r) => r.spaceId === activeSpaceId && r.path !== currentPath)
        .filter((r) => pages.some((p) => p.path === r.path))
        .slice(0, 4)
        .map<PaletteItem>((r) => ({
          id: `recent-${r.path}`,
          kind: "page",
          title: r.title || displayName(r.path),
          subtitle: r.path,
          run: () => void store.openPage(r.path),
        }));
      return [...recent, ...commandItems.slice(0, 6)];
    }
    return [...nameMatches, ...hitItems, ...commandItems, ...spaceItems];
  }, [open, forSplit, panes, query, tree, hits, spaces, activeSpaceId, prefs.recentPages, currentPath, t]);

  useEffect(() => {
    setSelected(0);
    inputRef.current?.closest(".palette")?.querySelector(".palette-results")?.scrollTo(0, 0);
  }, [query, hits.length]);

  useEffect(() => {
    if (!open || !keyboardNav.current) return;
    keyboardNav.current = false;
    inputRef.current?.closest(".palette")?.querySelector(".palette-item.is-active")
      ?.scrollIntoView({ block: "nearest" });
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.code === "KeyK") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        keyboardNav.current = true;
        setSelected((i) => (items.length === 0 ? 0 : (i + 1) % items.length));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        keyboardNav.current = true;
        setSelected((i) =>
          items.length === 0 ? 0 : (i - 1 + items.length) % items.length,
        );
      } else if (event.key === "Enter") {
        event.preventDefault();
        const item = items[selected] ?? items[0];
        if (item) {
          setOpen(false);
          item.run();
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [open, items, selected, setOpen]);

  if (!open) return null;

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={forSplit ? "文件分屏" : t("命令栏")}>
        <div className="palette-input-row">
          {forSplit ? (
            <span className="palette-split-label"><Columns2 size={16} />文件分屏</span>
          ) : <Search size={17} className="palette-search-icon" />}
          <input
            ref={inputRef}
            value={query}
            placeholder={forSplit ? "搜索当前空间的文件名或路径…" : t("搜索页面、内容或命令…")}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
          />
          {searching && <span className="palette-searching">{t("搜索中…")}</span>}
          <kbd>esc</kbd>
        </div>
        <div className="palette-results" role="listbox">
          {items.length === 0 ? (
            <div className="palette-empty">
              {forSplit ? "没有找到匹配的文件" : query.trim().length < 2
                ? t("没有找到匹配的页面或命令")
                : t("没有找到结果")}
            </div>
          ) : (
            items.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === selected}
                className={`palette-item${index === selected ? " is-active" : ""}`}
                onMouseMove={() => setSelected(index)}
                onClick={() => {
                  setOpen(false);
                  item.run();
                }}
              >
                <span className="palette-icon">
                  {item.kind === "command" ? (
                    <Command size={15} />
                  ) : item.kind === "space" ? (
                    <SquareStack size={15} />
                  ) : item.kind === "hit" ? (
                    <Search size={15} />
                  ) : (
                    <FileText size={15} />
                  )}
                </span>
                <span className="palette-text">
                  <span className="palette-title-row">
                    <span className="palette-title">{item.title}</span>
                    {item.subtitle && item.kind !== "hit" && (
                      <span className="palette-subtitle">{item.subtitle}</span>
                    )}
                  </span>
                  {item.snippet ? (
                    <span className="palette-snippet">{item.snippet}</span>
                  ) : item.kind === "hit" && item.subtitle ? (
                    <span className="palette-snippet">{item.subtitle}</span>
                  ) : null}
                </span>
                {index === selected && (
                  <span className="palette-enter">
                    <CornerDownLeft size={13} />
                  </span>
                )}
              </button>
            ))
          )}
        </div>
        <div className="palette-footer">
          {!forSplit && activeSpaceId && (
            <button type="button" className="memory-launch" onClick={() => {
              setOpen(false);
              openMemoryBrowser({ query: query.trim() });
            }}>搜索记忆与资料</button>
          )}
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>↵</kbd> {forSplit ? "在右侧打开" : "打开"}
          </span>
          <span>
            <kbd>esc</kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  );
}
