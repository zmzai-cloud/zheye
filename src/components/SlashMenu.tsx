import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import {
  Type, Heading1, Heading2, Heading3, List, ListOrdered, ListChecks, Quote, Minus,
  Image, Table2, PanelsTopLeft, Link2, Brackets, Columns2, PanelTopClose,
  CalendarDays, Clock3, Info, Lightbulb, CircleAlert, TriangleAlert, OctagonAlert,
  Code, FileCode2, Workflow, ChevronRight, Shapes, PenTool, Network, CalendarRange, ChartPie, Database, Milestone, Waypoints, ArrowLeftRight, Sigma, Radical, Superscript, type LucideIcon,
} from "lucide-react";

const groups: { label: string; icon?: LucideIcon; rows: [string, LucideIcon, string, string, string][] }[] = [
  { label: "基础文本", rows: [
    ["paragraph", Type, "正文", "普通段落", "text paragraph p"],
    ["h1", Heading1, "标题 1", "页面标题", "heading h1 title 页面标题"],
    ["h2", Heading2, "标题 2", "章节标题", "heading h2 小节"],
    ["h3", Heading3, "标题 3", "小节标题", "heading h3 子节"],
  ] },
  { label: "列表与布局", icon: List, rows: [
    ["bullet", List, "无序列表", "项目符号", "bullet list ul"],
    ["ordered", ListOrdered, "有序列表", "自动编号", "ordered list ol number"],
    ["task", ListChecks, "任务列表", "勾选清单", "task todo checkbox"],
    ["quote", Quote, "引用", "引述原文", "quote blockquote"],
    ["divider", Minus, "分隔线", "划分章节", "divider hr line"],
    ["table", Table2, "表格", "3 × 3 表格", "table grid"],
    ["columns", Columns2, "分栏", "两栏并排", "columns column 两栏 layout"],
    ["details", PanelTopClose, "折叠块", "展开或收起", "details collapse toggle"],
    ["date", CalendarDays, "今天日期", "年-月-日", "date today 今天"],
    ["time", Clock3, "当前时间", "时:分", "time now"],
  ] },
  { label: "媒体与文档", icon: Image, rows: [
    ["image", Image, "图片", "选择本地图片", "image img picture photo"],
    ["embed", PanelsTopLeft, "嵌入网页", "网页或白板", "embed iframe tldraw 网页"],
    ["link", Link2, "网页链接", "插入网址", "link url https"],
    ["wiki", Brackets, "页面双链", "引用空间页面", "wiki wikilink 内链 双向链接"],
    ["html", FileCode2, "HTML", "代码与预览", "html 源码"],
  ] },
  { label: "图表与白板", icon: Shapes, rows: [
    ["flowchart", Workflow, "流程图", "步骤与判断", "flow graph 流程"],
    ["sequence", ArrowLeftRight, "时序图", "消息与交互", "sequencediagram 时序"],
    ["state", Waypoints, "状态图", "状态转换", "statediagram 状态机"],
    ["timeline", Milestone, "时间线图", "按时间排列事件", "时间轴 时间线"],
    ["mindmap", Network, "思维导图", "分支与主题", "mind 脑图 导图"],
    ["gantt", CalendarRange, "甘特图", "项目排期", "项目计划"],
    ["pie", ChartPie, "饼图", "数据占比", "piechart 占比"],
    ["er", Database, "ER 关系图", "实体与关系", "erdiagram 实体关系图"],
    ["whiteboard", PenTool, "手绘白板", "自由绘制", "excalidraw draw 白板 画板"],
  ] },
  { label: "提示块", icon: Lightbulb, rows: [
    ["callout", Info, "高亮块", "补充说明", "callout alert note 提示 备注"],
    ["tip", Lightbulb, "技巧", "实用建议", "callout alert tip 提示"],
    ["important", CircleAlert, "重要", "强调要点", "callout alert important 提示"],
    ["warning", TriangleAlert, "警告", "风险提示", "callout alert warning"],
    ["caution", OctagonAlert, "注意", "谨慎操作", "callout alert caution 提示"],
  ] },
  { label: "代码与公式", icon: Code, rows: [
    ["code", Code, "代码块", "选择语言", "code block fence"],
    ["mermaid", Workflow, "Mermaid 图", "空白源码块", "mermaid diagram 图表"],
    ["formula", Sigma, "公式", "独立公式", "math formula katex latex block 块级"],
    ["inline-formula", Radical, "行内公式", "嵌入文字", "math inline formula inline-formula katex latex"],
    ["footnote", Superscript, "脚注", "引用与注释", "footnote"],
  ] },
];

export interface SlashCommand {
  id: string;
  icon: LucideIcon;
  label: string;
  hint: string;
  group: string;
  keywords: string[];
  children?: SlashCommand[];
}

const root: SlashCommand[] = [];
const leaves: SlashCommand[] = [];
for (const { label: group, icon, rows } of groups) {
  const children = rows.map(([id, icon, label, hint, keywords]) => ({
    id, icon, label, hint, group, keywords: keywords.split(" "),
  }));
  leaves.push(...children);
  if (icon) root.push({ id: group, label: group, group, icon, hint: "", keywords: [], children });
  else root.push(...children);
}

export function filteredCommands(query: string) {
  const q = query.toLowerCase();
  if (!q) return root;
  const rank = (cmd: SlashCommand) => {
    const terms = [cmd.id, cmd.label.toLowerCase(), ...cmd.keywords];
    if (terms.includes(q)) return 0;
    if (terms.some(term => term.startsWith(q))) return 1;
    return [...terms, cmd.hint, cmd.group].some(term => term.includes(q)) ? 2 : 3;
  };
  return leaves.filter(cmd => rank(cmd) < 3).sort((a, b) => rank(a) - rank(b));
}

export function SlashMenu({ editor, from, query, index, child, commands, onSelect, onPick }: {
  editor: Editor;
  from: number;
  query: string;
  index: number;
  child: number | null;
  commands: SlashCommand[];
  onSelect: (index: number, child: number | null) => void;
  onPick: (cmd: SlashCommand) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const pending = useRef<number | undefined>(undefined);
  const listId = useId();
  const children = child === null ? undefined : commands[index].children;
  const clearHover = () => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  };
  useLayoutEffect(() => {
    const dom = editor.view.dom;
    dom.setAttribute("aria-controls", children ? listId + " " + listId + "-sub" : listId);
    dom.setAttribute("aria-activedescendant", listId + (child === null ? "-" + index : "-sub-" + child));
    dom.addEventListener("keydown", clearHover, true);
    return () => {
      clearHover();
      dom.removeEventListener("keydown", clearHover, true);
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    };
  }, [editor, listId, index, child, children, query]);

  useLayoutEffect(() => {
    const el = menu.current!;
    const panel = sub.current;
    const scroller = editor.view.dom.closest(".editor-scroll");
    const reveal = (list: HTMLElement, i: number) => {
      const row = list.querySelectorAll<HTMLElement>(".slash-item")[i];
      if (i === 0) list.scrollTop = 0;
      else if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 5;
      else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 5;
    };
    const placeSub = () => {
      if (!panel) return;
      const row = el.querySelector<HTMLElement>(".is-active")!;
      const y = el.offsetTop + el.clientTop + row.offsetTop - el.scrollTop;
      panel.hidden = el.hidden || y + row.offsetHeight <= el.offsetTop || y >= el.offsetTop + el.offsetHeight;
      if (panel.hidden) return;
      const left = el.offsetLeft + el.offsetWidth + 4;
      const flip = left + panel.offsetWidth > window.innerWidth - 10;
      const x = flip ? el.offsetLeft - panel.offsetWidth - 4 : left;
      panel.style.left = Math.max(10, x) + "px";
      const inset = panel.clientTop + panel.querySelector<HTMLElement>(".slash-item")!.offsetTop;
      const top = Math.max(10, Math.min(y - inset, window.innerHeight - panel.offsetHeight - 10));
      panel.style.top = top + "px";
      panel.style.transformOrigin = (flip ? "right " : "left ") + (y - top + row.offsetHeight / 2) + "px";
    };
    const position = () => {
      if (editor.isDestroyed || from > editor.state.doc.content.size) return;
      const anchor = editor.view.coordsAtPos(from);
      const bounds = scroller?.getBoundingClientRect();
      el.hidden = !!bounds && (anchor.bottom < bounds.top || anchor.top > bounds.bottom);
      if (el.hidden) { if (panel) panel.hidden = true; return; }
      const below = window.innerHeight - anchor.bottom - 16;
      const above = anchor.top - 16;
      const flip = below < Math.min(414, el.scrollHeight + 2) && above > below;
      el.style.maxHeight = Math.min(414, flip ? above : below) + "px";
      el.style.left = Math.max(10, Math.min(anchor.left - 6, window.innerWidth - el.offsetWidth - 10)) + "px";
      el.style.top = (flip ? anchor.top - 6 - el.offsetHeight : anchor.bottom + 6) + "px";
      el.style.transformOrigin = flip ? "bottom left" : "top left";
      reveal(el, index);
      placeSub();
      if (panel && child !== null) reveal(panel, child);
    };
    position();
    el.addEventListener("scroll", placeSub);
    scroller?.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    return () => {
      el.removeEventListener("scroll", placeSub);
      scroller?.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [editor, from, query, index, child]);

  function list(rows: SlashCommand[], nested: boolean) {
    const id = nested ? listId + "-sub" : listId;
    return (
      <div key={nested ? commands[index].id : "root"} ref={nested ? sub : menu}
        className={nested ? "slash-menu slash-submenu" : "slash-menu" + (query ? " is-search" : "")}
        id={id} role="menu" aria-label={nested ? commands[index].label : "插入内容"}
        onMouseEnter={clearHover} onMouseLeave={clearHover}
        onMouseDown={event => event.preventDefault()}>
        {rows.map((cmd, i) => {
          const selected = i === (nested ? child : index);
          const open = Boolean(selected && cmd.children && children);
          const select = () => nested ? onSelect(index, i) : onSelect(i, cmd.children ? 0 : null);
          return (
            <button type="button" key={cmd.id} id={id + "-" + i} role="menuitem" tabIndex={-1}
              aria-haspopup={cmd.children ? "menu" : undefined}
              aria-expanded={cmd.children ? open : undefined} aria-controls={open ? listId + "-sub" : undefined}
              className={"slash-item" + (selected ? " is-active" : "")}
              data-command={cmd.id}
              onMouseMove={event => {
                // Delay switching branches only while travelling toward the open submenu.
                const panel = sub.current;
                if (!nested && panel && !selected &&
                  (panel.offsetLeft > menu.current!.offsetLeft ? event.movementX > 0 : event.movementX < 0))
                  clearHover();
                if (selected && (nested || !cmd.children || open)) { clearHover(); return; }
                if (pending.current !== undefined) return;
                if (!nested && (children || cmd.children))
                  pending.current = window.setTimeout(select, children ? 175 : 100);
                else select();
              }}
              onMouseLeave={clearHover}
              onClick={() => { clearHover(); if (cmd.children) select(); else onPick(cmd); }}>
              <cmd.icon size={16} strokeWidth={1.85} aria-hidden="true" />
              <span className="slash-label">{cmd.label}</span>
              {cmd.children ? <ChevronRight className="slash-arrow" size={14} aria-hidden="true" />
                : query && <span className="slash-hint">{cmd.hint}</span>}
            </button>
          );
        })}
      </div>
    );
  }
  return createPortal(<>{list(commands, false)}{children && list(children, true)}</>, document.body);
}
