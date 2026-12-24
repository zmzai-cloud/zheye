import { useEffect, useState } from "react";
import { AlertTriangle, Check, FileText, Replace, Save, X } from "lucide-react";

import { useT } from "../lib/i18n";
import { ipc } from "../lib/ipc";
import { isImeComposing } from "../lib/keyboard";
import type { ReplaceOutcome, ReplacePlan } from "../lib/types";
import { useAppStore } from "../store/app";

export function GlobalReplaceDialog() {
  const open = useAppStore((s) => s.globalReplaceOpen);
  const setOpen = useAppStore((s) => s.setGlobalReplaceOpen);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const globalReplace = useAppStore((s) => s.globalReplace);
  const t = useT();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [plan, setPlan] = useState<ReplacePlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<ReplaceOutcome | null>(null);
  const [previewTick, setPreviewTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || applying) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, applying, setOpen]);

  useEffect(() => {
    if (!open || !spaceId || !query.trim()) {
      setPlan(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      void ipc
        .searchReplacePreview(spaceId, query, caseSensitive)
        .then((result) => {
          if (!cancelled) setPlan(result);
        })
        .catch(() => {
          if (!cancelled) {
            setPlan(null);
            setError("搜索失败，请稍后重试");
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, spaceId, query, caseSensitive, previewTick]);

  if (!open) return null;

  const apply = async () => {
    if (!plan || plan.total === 0 || applying || !query) return;
    setApplying(true);
    setError("");
    const expectedHashes = Object.fromEntries(plan.matches.map((m) => [m.path, m.hash]));
    const result = await globalReplace(query, replacement, caseSensitive, expectedHashes);
    setApplying(false);
    if (!result) {
      setError("全局替换失败，请稍后重试");
      return;
    }
    setPlan(null);
    setOutcome(result);
    if (result.conflicts.length > 0) {
      setError(`${result.conflicts.length} 个页面在外部被修改，已跳过且未覆盖`);
    }
  };

  const retryPreview = () => {
    setOutcome(null);
    setError("");
    setPreviewTick((value) => value + 1);
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !applying) setOpen(false);
      }}
    >
      <div
        className="modal-card m4-replace-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("全局查找替换")}
      >
        <header className="m4-dialog-head">
          <div className="m4-dialog-title">
            <Replace size={16} />
            <h3>{t("全局查找替换")}</h3>
            <span className="m4-dialog-sub">{t("当前 Space 的全部页面")}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (Esc)"
            onClick={() => setOpen(false)}
          >
            <X size={16} />
          </button>
        </header>
        <div className="m4-replace-fields">
          <label className="m4-field">
            <span>{t("查找")}</span>
            <input
              autoFocus
              value={query}
              placeholder="在当前 Space 所有页面中查找…"
              spellCheck={false}
              onChange={(event) => {
                setQuery(event.target.value);
                setOutcome(null);
              }}
            />
          </label>
          <label className="m4-field">
            <span>{t("替换为")}</span>
            <input
              value={replacement}
              placeholder="留空表示删除匹配内容"
              spellCheck={false}
              onChange={(event) => setReplacement(event.target.value)}
            />
          </label>
          <label className="m4-checkbox">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(event) => {
                setCaseSensitive(event.target.checked);
                setOutcome(null);
              }}
            />
            <span>{t("区分大小写")}</span>
          </label>
        </div>

        {error && (
          <div className="m4-inline-error" role="alert">
            <AlertTriangle size={14} />
            <span>{error}</span>
          </div>
        )}

        <div className="m4-replace-results">
          {loading ? (
            <p className="m4-muted">{t("正在搜索…")}</p>
          ) : outcome ? (
            <div className="m4-outcome">
              <div className="m4-outcome-head">
                <Check size={15} />
                {t("已完成：替换 {files} 个页面，共 {count} 处", { files: outcome.replacedFiles, count: outcome.replacedCount })}
              </div>
              {outcome.conflicts.length > 0 && (
                <div className="m4-conflicts">
                  <div>跳过 {outcome.conflicts.length} 个被外部修改的页面：</div>
                  {outcome.conflicts.map((conflict) => (
                    <div key={conflict.path} className="m4-conflict-path">
                      {conflict.path}
                    </div>
                  ))}
                </div>
              )}
              <div className="m4-outcome-actions">
                <button type="button" className="btn btn-ghost" onClick={retryPreview}>
                  {t("重新搜索")}
                </button>
              </div>
            </div>
          ) : !query.trim() ? (
            <p className="m4-muted">{t("输入要查找的内容，将先预览匹配页面，再执行替换。")}</p>
          ) : plan && plan.total === 0 ? (
            <p className="m4-muted">{t("没有找到匹配内容。")}</p>
          ) : plan ? (
            <>
              <div className="m4-result-summary">
                {t("{pages} 个页面，共 {total} 处匹配", { pages: plan.matches.length, total: plan.total })}
              </div>
              <ul className="m4-match-list">
                {plan.matches.map((match) => (
                  <li key={match.path} className="m4-match-item">
                    <div className="m4-match-head">
                      <span className="m4-match-title">{match.title}</span>
                      <span className="m4-match-path">{match.path}</span>
                      <span className="m4-match-count">{t("{n} 处", { n: match.count })}</span>
                    </div>
                    <div className="m4-match-snippet">{match.snippet}</div>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>

        <footer className="m4-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
            {t("关闭")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!plan || plan.total === 0 || applying || loading}
            onClick={() => void apply()}
          >
            {applying
              ? t("正在替换…")
              : plan && plan.total > 0
                ? t("全部替换（{n} 处）", { n: plan.total })
                : t("全部替换")}
          </button>
        </footer>
      </div>
    </div>
  );
}

export function TemplatesDialog() {
  const open = useAppStore((s) => s.templatesOpen);
  const setOpen = useAppStore((s) => s.setTemplatesOpen);
  const templates = useAppStore((s) => s.templates);
  const loading = useAppStore((s) => s.templatesLoading);
  const page = useAppStore((s) => s.page);
  const createPageFromTemplate = useAppStore((s) => s.createPageFromTemplate);
  const saveCurrentAsTemplate = useAppStore((s) => s.saveCurrentAsTemplate);
  const t = useT();
  const [selected, setSelected] = useState("");
  const [title, setTitle] = useState("");
  const [saveName, setSaveName] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected("");
    setTitle("");
    setSaveName("");
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  useEffect(() => {
    if (templates.length === 0) {
      if (selected) setSelected("");
      return;
    }
    if (!templates.some((template) => template.name === selected)) {
      setSelected(templates[0].name);
    }
  }, [templates, selected]);

  if (!open) return null;
  const activeTemplate = templates.find((template) => template.name === selected) ?? null;

  const create = async () => {
    if (!selected || creating) return;
    setCreating(true);
    await createPageFromTemplate(selected, title.trim() || null);
    setCreating(false);
  };

  const save = async () => {
    const name = saveName.trim();
    if (!name || saving) return;
    setSaving(true);
    const ok = await saveCurrentAsTemplate(name);
    setSaving(false);
    if (ok) {
      setSaveName("");
      setSelected(name.replace(/\.md$/i, "").trim());
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div
        className="modal-card m4-replace-modal m4-templates-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("模板")}
      >
        <header className="m4-dialog-head">
          <div className="m4-dialog-title">
            <FileText size={16} />
            <h3>{t("模板")}</h3>
            <span className="m4-dialog-sub">{t("空间模板 · 支持 {{title}} {{date}} {{time}}")}</span>
          </div>
          <button type="button" className="icon-btn" title="关闭 (Esc)" onClick={() => setOpen(false)}>
            <X size={16} />
          </button>
        </header>

        <div className="m4-templates-body">
          <div className="m4-template-list">
            {loading ? (
              <p className="m4-muted">{t("载入中…")}</p>
            ) : templates.length === 0 ? (
              <p className="m4-muted">
                {t("还没有模板。可把当前页面保存为模板，或在空间模板文件夹中放入 .md 文件。")}
              </p>
            ) : (
              templates.map((template) => (
                <button
                  key={template.name}
                  type="button"
                  className={`m4-template-item${selected === template.name ? " is-active" : ""}`}
                  onClick={() => setSelected(template.name)}
                >
                  <span>{template.name}</span>
                  <small>{template.bytes} B</small>
                </button>
              ))
            )}
          </div>
          <div className="m4-template-detail">
            {activeTemplate ? (
              <>
                <pre className="m4-template-preview">{activeTemplate.preview}</pre>
                <label className="m4-field">
                  <span>{t("页面标题")}</span>
                  <input
                    value={title}
                    placeholder={t("留空则命名为「未命名」")}
                    onChange={(event) => setTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (isImeComposing(event)) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void create();
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={creating}
                  onClick={() => void create()}
                >
                  {creating ? t("正在新建…") : t("用「{name}」新建页面", { name: activeTemplate.name })}
                </button>
              </>
            ) : (
              <p className="m4-muted">{t("选择左侧模板预览内容。")}</p>
            )}
          </div>
        </div>

        <div className="m4-template-save">
          <div className="m4-template-save-head">
            <Save size={14} />
            <span>{t("把当前页面保存为模板")}{page ? `（${page.path}）` : ""}</span>
          </div>
          <div className="m4-template-save-row">
            <input
              className="m4-template-name-input"
              value={saveName}
              placeholder={t("模板名称，如 会议记录")}
              onChange={(event) => setSaveName(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void save();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!page || !saveName.trim() || saving}
              onClick={() => void save()}
            >
              {saving ? t("保存中…") : t("保存当前页")}
            </button>
          </div>
        </div>

        <footer className="m4-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
            {t("关闭")}
          </button>
        </footer>
      </div>
    </div>
  );
}
