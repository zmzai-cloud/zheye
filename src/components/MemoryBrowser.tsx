import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, BookOpen, Cloud, FileText, LibraryBig, MessageCircle, Quote, Search, X } from "lucide-react";
import { cloudMemory, type CloudDirectory, type CloudLibrary, type CloudOriginal, type CloudPreview, type CloudScope } from "../lib/cloudMemory";
import { insertQuote } from "../lib/editorBridge";
import { pageWikiLink } from "../lib/markdown";
import type { AskSource } from "../lib/types";
import { useAppStore } from "../store/app";
import { openMemoryAsk } from "../store/memoryAsk";
import type { MemoryIntent } from "./MemorySource";

type Props = { intent: MemoryIntent; spaceId: string; path?: string; close: () => void };
type Detail = { source: AskSource; original: CloudOriginal };
type Result = { files: CloudLibrary; offset: number } | { hits: AskSource[] };
const angles = ["过往决定", "相关人物与项目", "事件经过", "不同观点与变化"];

function message(error: unknown) {
  const text = typeof error === "string" ? error : (error as { message?: string } | null)?.message;
  return text && !text.includes("<html") ? text : "暂时无法访问 Memory，请检查网络或登录状态。";
}

function pageLabel(page?: number | null) {
  return page == null ? "" : "第 " + page + " 页";
}

function visibility(shared: boolean | null) {
  return shared === false ? "当前未共享" : shared ? "共享库 · 成员可读" : "共享范围未知 · 可能对他人可见";
}

export default function MemoryBrowser({ intent, spaceId, path, close }: Props) {
  const [directory, setDirectory] = useState<CloudDirectory>();
  const [kind, setKind] = useState(intent.kind ?? "memory");
  const [bankId, setBankId] = useState("");
  const [query, setQuery] = useState(intent.query ?? "");
  const [result, setResult] = useState<Result>();
  const [detail, setDetail] = useState<Detail>();
  const [preview, setPreview] = useState<CloudPreview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const sequence = useRef(0);
  const focus = useRef<HTMLInputElement>(null);
  const canInsert = useAppStore(s => !!path && !s.sourceMode && !s.readonlyPaths[path] && !s.whiteboard && !path.endsWith(".db.md"));
  const bank = directory?.banks.find(b => b.bankId === bankId);
  const library = kind === "library";
  const scope: CloudScope | undefined = directory && bank ? {
    kind, bankIds: [bankId], accountKey: directory.accountKey,
    current: !library && directory.currentBankId === bankId,
  } : undefined;

  function reset() {
    sequence.current++;
    setLoading(false);
    setError("");
    setNotice("");
  }
  async function request<T>(action: () => Promise<T>, receive: (data: T) => void) {
    reset();
    const pending = sequence.current;
    setLoading(true);
    try {
      const data = await action();
      if (sequence.current === pending) receive(data);
    } catch (e) {
      if (sequence.current === pending) {
        setResult(undefined);
        setDetail(undefined);
        setPreview(undefined);
        setError(message(e));
      }
    } finally {
      if (sequence.current === pending) setLoading(false);
    }
  }
  function inspect(source: AskSource) {
    void request(() => cloudMemory.source(spaceId, source), original => {
      const only = original.passages?.length === 1 && original.passages[0];
      // File browsing has no search hit. Never treat the full document as an excerpt.
      const selected = !source.text && only && only.text
        ? { ...source, text: only.text, page: only.page, passageIndex: only.index }
        : source;
      setDetail({ source: selected, original });
    });
  }
  function loadDirectory() {
    void request(() => cloudMemory.directory(spaceId), dir => {
      setDirectory(dir);
      setBankId(dir.banks.find(b => b.bankId === dir.currentBankId)?.bankId ?? "");
    });
  }
  useEffect(() => {
    if (intent.source) inspect(intent.source);
    else loadDirectory();
    return () => { sequence.current++; };
  }, [intent, spaceId]);

  function list(offset = 0) {
    if (!directory || !bankId) return;
    void request(() => cloudMemory.library(spaceId, directory.accountKey, bankId, offset),
      files => setResult({ files, offset }));
  }
  useEffect(() => {
    if (!directory) return;
    reset();
    setResult(undefined);
    if (library && bankId) list();
  }, [library, bankId, directory]);

  function search() {
    if (!scope || !query.trim()) return;
    setResult(undefined);
    void request(() => cloudMemory.search(spaceId, scope, query.trim()), hits => setResult({ hits }));
  }
  function back() {
    if (committing) return;
    if (intent.source || (!detail && !preview)) { close(); return; }
    reset();
    setDetail(undefined);
    setPreview(undefined);
  }
  function showSync() {
    close();
    useAppStore.getState().setSettingsOpen(true, "sync");
  }
  function importPage() {
    if (!path || !directory || !bank?.canManage) return;
    void request(async () => {
      await useAppStore.getState().flushSave();
      return cloudMemory.preview(spaceId, directory.accountKey, bank.bankId, path);
    }, setPreview);
  }
  async function confirm() {
    if (!preview || committing) return;
    setCommitting(true);
    await request(() => cloudMemory.confirm(spaceId, preview.token), receipt => {
      setPreview(undefined);
      setNotice(receipt.unchangedDocumentIds.length ? "相同内容的副本已存在" : "资料库已接收，处理完成后可检索。");
    });
    setCommitting(false);
  }
  function actOnSource(quote: boolean) {
    if (!detail) return;
    const { source, original } = detail;
    void request(() => cloudMemory.source(spaceId, source), fresh => {
      const app = useAppStore.getState();
      if (app.activeSpaceId !== spaceId || app.page?.path !== path) return;
      if (!quote && fresh.path) {
        close();
        void app.openPage(fresh.path);
        return;
      }
      const passage = fresh.passages?.find(p => p.index === source.passageIndex);
      if (fresh.text !== original.text || fresh.title !== original.title ||
          (source.kind === "library" && (!passage || passage.text?.trim() !== source.text.trim() || passage.page !== source.page))) {
        setDetail(undefined);
        setError("来源已更新，请重新检索并核对原文。");
        return;
      }
      const excerpt = source.text.replace(/\s+/g, " ").trim();
      const label = [source.bankName, fresh.path ? pageWikiLink(fresh.path) || fresh.path : fresh.title,
        pageLabel(source.page), source.documentId].filter(Boolean).join(" · ");
      if (!quote || !canInsert || !insertQuote(excerpt, "—— " + label)) {
        setError("无法插入，请打开可编辑的笔记并退出源码模式。");
        return;
      }
      close();
      app.toast("引用已插入页末", "info");
    });
  }

  const original = detail?.original;
  const source = detail?.source;
  const showSearch = !intent.source && !preview && !detail;
  const title = preview ? "确认导入" : detail || intent.source ? "查看出处" : "记忆与资料";
  return <div className="modal-backdrop memory-overlay" onMouseDown={event => {
    if (event.target === event.currentTarget && !committing) close();
  }}>
    <section className="modal-card memory-browser" role="dialog" aria-label={title} aria-modal="true"
      onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); back(); } }}>
      <header>
        {!showSearch && !intent.source && <button className="icon-btn" aria-label="返回" disabled={committing} onClick={back}><ArrowLeft size={16}/></button>}
        {showSearch ? <div className="memory-switch">
          {(["memory", "library"] as const).map(type => <button key={type} aria-pressed={kind === type}
            onClick={() => setKind(type)}>
            {type === "memory" ? <><Cloud size={15}/>长期记忆</> : <><LibraryBig size={15}/>云端资料库</>}
          </button>)}
        </div> : <strong>{title}</strong>}
        <button type="button" className="icon-btn" disabled={committing} aria-label="关闭" onClick={close}><X size={16}/></button>
      </header>

      {showSearch && directory && <>
        <div className="memory-bank">
          <select aria-label="选择范围" value={bankId} onChange={e => setBankId(e.target.value)}>
            <option disabled value="">请选择库</option>
            {directory.banks.map(b => <option key={b.bankId} value={b.bankId}>
              {b.name}{directory.currentBankId === b.bankId ? " · 当前空间" : ""}{!b.canManage ? " · 只读" : ""}
            </option>)}
          </select>
          {bank && <span>{visibility(bank.shared)}</span>}
          {library && bank?.canManage && path && <button className="memory-launch" disabled={loading} onClick={importPage}>
            <ArrowUpRight size={14}/>导入当前页
          </button>}
        </div>
        <form onSubmit={e => { e.preventDefault(); search(); }}>
          <Search size={16}/>
          <input ref={focus} type="search" aria-label="检索词" maxLength={2000} value={query}
            onChange={e => { setQuery(e.target.value); reset(); setResult(undefined); }}
            placeholder={library ? "搜索 PDF、Office 和 Markdown 原文" : "搜索过去的决定、项目和观点"}/>
          <button type="submit" className="primary-btn" disabled={!scope || !query.trim() || loading}>检索</button>
        </form>
        {!library && intent.related && <div className="memory-angles">{angles.map(label =>
          <button key={label} onClick={() => {
            setQuery([intent.query, label].filter(Boolean).join(" · ")); reset(); setResult(undefined); focus.current?.focus();
          }}>{label}</button>)}</div>}
        <small>点击检索只会将上方检索词发送到 Memory。{library && <button onClick={() => { setQuery(""); list(); }} disabled={!bank}>浏览文件</button>}</small>
      </>}

      {error && <div role="alert">{error} {!directory && !intent.source && <button onClick={loadDirectory}>重试</button>}</div>}
      {notice && <div role="status">{notice}</div>}
      {loading && <div role="status">{committing ? "正在提交副本…" : "正在连接 Memory…"}</div>}
      {showSearch && directory && !bank && <div className="memory-empty">
        {directory.currentBankId ? "请选择可访问的库" : "当前空间尚未绑定记忆库。可先同步所选页面，或手动选择其他库。"}
        <button className="memory-launch" onClick={showSync}>同步管理</button>
      </div>}
      {showSearch && bank && result && <div className="memory-results">
        {"hits" in result ? <>
          {!result.hits.length && <p>这个范围内没有找到相关内容。试试不同的关键词。</p>}
          {result.hits.map(hit => <button key={hit.index} onClick={() => inspect(hit)}>
            <span><BookOpen size={14}/>{hit.filename || hit.title || hit.bankName}
              {hit.page != null && <em>{pageLabel(hit.page)}</em>}
            </span><span>{hit.text}</span>
          </button>)}
        </> : <>
          <small>共 {result.files.total} 份文件 · {result.files.summary.ready} 可检索 · {result.files.summary.pending} 处理中 · {result.files.summary.failed} 失败</small>
          {result.files.documents.map(file => <button key={file.documentId} disabled={file.status !== "ready"}
            onClick={() => inspect({ bankId, bankName: bank.name, accountKey: directory?.accountKey, kind: "library",
              filename: file.filename, documentId: file.documentId, index: 1, text: "", score: null, type: file.mediaType, link: "" })}>
            <span><FileText size={15}/>{file.filename}<em>{file.status === "ready" ? file.passageCount + " 个片段" : file.status === "failed" ? "失败" : "处理中"}</em></span>
          </button>)}
          <div className="memory-pager">
            {result.offset > 0 && <button onClick={() => list(Math.max(0, result.offset - 30))}>上一页</button>}
            {result.files.documents.length > 0 && result.offset + result.files.documents.length < result.files.total &&
              <button onClick={() => list(result.offset + result.files.documents.length)}>下一页</button>}
          </div>
        </>}
      </div>}

      {preview && <>
        <div className="memory-warning"><strong>{preview.targetName} · {visibility(preview.shared)}</strong>
          <p>将下列已同步原文导入为独立副本。之后修改或移除空间记忆不会改变副本。再次导入同一页会更新副本。</p>
        </div>
        <article><h3>{preview.filename}</h3><pre>{preview.text}</pre></article>
        <footer><button className="ghost-btn" onClick={back} disabled={committing}>取消</button>
          <button className="primary-btn" onClick={confirm} disabled={committing || !!error}>确认导入</button></footer>
      </>}

      {original && source && <>
        <article>
          <small>{source.bankName} · {source.kind === "library" ? "资料原文" : "记忆来源"}</small>
          <h3>{original.title}</h3>
          {source.text && !original.passages?.length && source.text !== original.text &&
            <blockquote>{source.text}</blockquote>}
          {original.passages?.length ? original.passages.map(p => <div key={p.index}
            className={p.index === source.passageIndex ? "is-passage" : ""}
            ref={el => { if (el && p.index === source.passageIndex) el.scrollIntoView({ block: "nearest" }); }}>
            <small>{pageLabel(p.page) || "片段 " + (p.index + 1)}
              {p.index === source.passageIndex && " · 引用位置"}</small>
            <pre>{p.text || "此片段不含可显示的文字"}</pre>
            {p.text && original.passages!.length > 1 && <button className="memory-launch" onClick={() => setDetail({
              original, source: { ...source, text: p.text!, page: p.page, passageIndex: p.index },
            })}>选用这段</button>}
          </div>) : <pre>{original.text}</pre>}
        </article>
        <footer>
          {original.path && <button className="ghost-btn" onClick={() => actOnSource(false)} disabled={loading}>打开原文</button>}
          {canInsert && source.text.trim() && <button className="primary-btn" disabled={loading || !!error}
            onClick={() => actOnSource(true)} title="在当前页末尾追加引用"><Quote size={14}/>插入引用</button>}
        </footer>
      </>}

      {showSearch && directory && <footer>
        <button className="memory-launch" onClick={showSync}>同步管理</button>
        {scope && <button className="ghost-btn" onClick={() => { close(); void openMemoryAsk(scope, query); }}>
          <MessageCircle size={14}/>在此范围提问</button>}
      </footer>}
    </section>
  </div>;
}
