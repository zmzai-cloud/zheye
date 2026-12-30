export type ShortcutActionId =
  | "palette"
  | "newPage"
  | "newFolder"
  | "toggleSidebar"
  | "settings"
  | "shortcutsHelp"
  | "save"
  | "globalReplace"
  | "back"
  | "forward"
  | "pageWidth"
  | "outline"
  | "find"
  | "sourceMode"
  | "focusMode"
  | "bookmark"
  | "ai"
  | "prevSpace"
  | "nextSpace"
  | "todayNote";

export type ShortcutGroupId = "全局" | "导航与页面" | "分屏" | "编辑器";

export interface ShortcutAction {
  id: ShortcutActionId;
  label: string;
  group: ShortcutGroupId;
  defaultBinding: string;
  aliases?: string[];
}

/** Customizable keyboard shortcuts (defaults match the M1–M4 shortcut table). */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: "palette", label: "命令栏", group: "全局", defaultBinding: "Mod+K", aliases: ["Mod+P", "Mod+L"] },
  { id: "newPage", label: "新建页面", group: "全局", defaultBinding: "Mod+N" },
  { id: "newFolder", label: "新建文件夹", group: "全局", defaultBinding: "Mod+Shift+N" },
  { id: "toggleSidebar", label: "折叠 / 展开侧栏", group: "全局", defaultBinding: "Mod+\\" },
  { id: "settings", label: "外观与设置", group: "全局", defaultBinding: "Mod+," },
  { id: "shortcutsHelp", label: "快捷键汇总", group: "全局", defaultBinding: "Mod+/" },
  { id: "save", label: "立即保存", group: "全局", defaultBinding: "Mod+S" },
  { id: "globalReplace", label: "全局查找替换", group: "全局", defaultBinding: "Mod+Shift+R" },
  { id: "back", label: "后退", group: "导航与页面", defaultBinding: "Mod+[" },
  { id: "forward", label: "前进", group: "导航与页面", defaultBinding: "Mod+]" },
  { id: "pageWidth", label: "切换页面宽度", group: "导航与页面", defaultBinding: "Mod+Alt+P" },
  { id: "outline", label: "目录", group: "导航与页面", defaultBinding: "Mod+Shift+O" },
  { id: "find", label: "页内查找与替换", group: "导航与页面", defaultBinding: "Mod+F" },
  { id: "sourceMode", label: "源码模式", group: "导航与页面", defaultBinding: "Mod+Shift+M" },
  { id: "focusMode", label: "专注模式", group: "导航与页面", defaultBinding: "Mod+Shift+F" },
  { id: "bookmark", label: "添加 / 移除书签", group: "导航与页面", defaultBinding: "Mod+D" },
  { id: "ai", label: "AI 问答", group: "导航与页面", defaultBinding: "Mod+J" },
  { id: "prevSpace", label: "上一个 Space", group: "导航与页面", defaultBinding: "Mod+Alt+ArrowLeft" },
  { id: "nextSpace", label: "下一个 Space", group: "导航与页面", defaultBinding: "Mod+Alt+ArrowRight" },
  { id: "todayNote", label: "今日笔记", group: "导航与页面", defaultBinding: "Mod+Alt+T" },
];

export const SHORTCUT_ACTION_MAP = new Map<string, ShortcutAction>(
  SHORTCUT_ACTIONS.map((action) => [action.id, action]),
);

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform = navigator.platform || navigator.userAgent || "";
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

export function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const map: Record<string, string> = {
    Equal: "=",
    Minus: "-",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Backslash: "\\",
    BracketLeft: "[",
    BracketRight: "]",
    Backquote: "`",
    Semicolon: ";",
    Quote: "'",
    Space: "Space",
    Enter: "Enter",
    Tab: "Tab",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
  };
  if (map[code]) return map[code];
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return null;
}

export interface ParsedBinding {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function parseBinding(binding: string): ParsedBinding | null {
  const parts = binding
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const key = parts.pop();
  if (!key) return null;
  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  for (const raw of parts) {
    const token = raw.toLowerCase();
    if (token === "mod" || token === "cmd" || token === "meta") mod = true;
    else if (token === "ctrl" || token === "control") ctrl = true;
    else if (token === "alt" || token === "option") alt = true;
    else if (token === "shift") shift = true;
    else return null;
  }
  return { mod, ctrl, alt, shift, key };
}

export function normalizeBinding(binding: string): string | null {
  const parsed = parseBinding(binding);
  if (!parsed) return null;
  const parts: string[] = [];
  if (parsed.mod) parts.push("Mod");
  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  parts.push(parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key);
  return parts.join("+");
}

export function eventToBinding(event: KeyboardEvent): string | null {
  if (["Meta", "Control", "Alt", "Shift"].includes(event.key)) return null;
  const key = keyFromCode(event.code);
  if (!key) return null;
  const mac = isMacPlatform();
  const parts: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) parts.push("Mod");
  if (mac && event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;
  parts.push(key);
  return parts.join("+");
}

function reservedSelectAll(binding: string) {
  return binding === "Mod+A" || (binding === "Ctrl+A" && !isMacPlatform());
}

export function resolvedBindings(
  action: ShortcutAction,
  shortcuts: Record<string, string> | undefined,
): string[] {
  const override = shortcuts?.[action.id];
  if (typeof override === "string") {
    const normalized = normalizeBinding(override);
    // Existing overrides must not consume the editor or native field shortcut.
    if (normalized && !reservedSelectAll(normalized)) return [normalized];
  }
  return [action.defaultBinding, ...(action.aliases ?? [])]
    .map((binding) => normalizeBinding(binding))
    .filter((binding): binding is string => Boolean(binding));
}

export function matchesBinding(event: KeyboardEvent, binding: string): boolean {
  const parsed = parseBinding(binding);
  if (!parsed) return false;
  const key = keyFromCode(event.code);
  if (!key || key.toUpperCase() !== parsed.key.toUpperCase()) return false;
  const mac = isMacPlatform();
  const expectedMeta = mac ? parsed.mod : false;
  const expectedCtrl = mac ? parsed.ctrl : parsed.mod || parsed.ctrl;
  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedCtrl &&
    event.altKey === parsed.alt &&
    event.shiftKey === parsed.shift
  );
}

export function bindingEquals(a: string, b: string): boolean {
  const left = normalizeBinding(a);
  const right = normalizeBinding(b);
  return left !== null && left === right;
}

export function findShortcutConflict(
  shortcuts: Record<string, string> | undefined,
  actionId: ShortcutActionId,
  candidate: string,
): Pick<ShortcutAction, "label"> | null {
  if (reservedSelectAll(normalizeBinding(candidate) ?? "")) return { label: "全选" };
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    if (resolvedBindings(action, shortcuts).some((binding) => bindingEquals(binding, candidate))) {
      return action;
    }
  }
  return null;
}

export function formatShortcut(binding: string): string {
  const parsed = parseBinding(binding);
  if (!parsed) return binding;
  const mac = isMacPlatform();
  const keyLabel =
    parsed.key === "ArrowLeft"
      ? "←"
      : parsed.key === "ArrowRight"
        ? "→"
        : parsed.key === "ArrowUp"
          ? "↑"
          : parsed.key === "ArrowDown"
            ? "↓"
            : parsed.key === "Equal"
              ? "="
              : parsed.key;
  if (mac) {
    const symbols: string[] = [];
    if (parsed.ctrl) symbols.push("⌃");
    if (parsed.alt) symbols.push("⌥");
    if (parsed.shift) symbols.push("⇧");
    if (parsed.mod) symbols.push("⌘");
    return `${symbols.join("")}${keyLabel}`;
  }
  const tokens: string[] = [];
  if (parsed.mod || parsed.ctrl) tokens.push("Ctrl");
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  tokens.push(keyLabel);
  return tokens.join("+");
}

export function formatResolvedBindings(
  action: ShortcutAction,
  shortcuts: Record<string, string> | undefined,
): string {
  return resolvedBindings(action, shortcuts).map(formatShortcut).join(" / ");
}

export function displayShortcutFor(
  actionId: ShortcutActionId,
  shortcuts: Record<string, string> | undefined,
): string {
  const action = SHORTCUT_ACTION_MAP.get(actionId);
  return action ? formatResolvedBindings(action, shortcuts) : "";
}

export interface ShortcutDisplayGroup {
  title: ShortcutGroupId;
  items: Array<{ keys: string; label: string }>;
}

const FIXED_GROUPS: ShortcutDisplayGroup[] = [
  {
    title: "分屏",
    items: [
      { keys: "⌃⇧=", label: "添加分屏" },
      { keys: "⌃⇧−", label: "关闭当前分屏" },
      { keys: "⌃⇧1…4", label: "切换到第 N 个分屏" },
      { keys: "⌃⇧Tab", label: "切换到下一个分屏" },
    ],
  },
  {
    title: "编辑器",
    items: [
      { keys: "/", label: "在空段落打开块插入菜单" },
      { keys: formatShortcut("Mod+A"), label: "全选当前容器或正文" },
      { keys: "⌘Z / ⇧⌘Z", label: "撤销 / 重做" },
      { keys: "⌘1…9", label: "切换 Space" },
      { keys: "拖到侧栏文件夹", label: "移动页面 / 文件夹" },
      { keys: "拖到面板边缘", label: "新建分屏并打开页面" },
    ],
  },
];

/** Build the shortcut cheatsheet using current overrides. */
export function shortcutDisplayGroups(
  shortcuts: Record<string, string> | undefined,
): ShortcutDisplayGroup[] {
  const groups: ShortcutDisplayGroup[] = [];
  for (const title of ["全局", "导航与页面"] as ShortcutGroupId[]) {
    const items = SHORTCUT_ACTIONS.filter((action) => action.group === title).map((action) => ({
      keys: formatResolvedBindings(action, shortcuts),
      label: action.label,
    }));
    groups.push({ title, items });
  }
  groups.push(...FIXED_GROUPS);
  return groups;
}
