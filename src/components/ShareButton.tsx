import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, Clock, Copy, Download, Eye, FileDown, Globe, Link2, RefreshCw, Share, X } from "lucide-react";
import {
  capture,
  endpoint,
  newSecret,
  reader,
  previewReader,
  publishedReader,
  send,
  shares,
  type Share as ShareRecord,
  type Snapshot,
} from "../lib/share";
import { ipc, isTauri, pickSavePath } from "../lib/ipc";
import { useAppStore } from "../store/app";
import { Select } from "./Select";
import "./share.css";

type Props = { space: string; path: string; title: string };
type Preview = "local" | "published";

export function ShareButton(props: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="toolbar-tools-btn share-trigger"
        title="分享文档"
        aria-label="分享"
        aria-haspopup="dialog"
        aria-expanded={open}
        ref={button}
        onMouseDown={(event) => {
          if (document.activeElement?.matches("#editor-scroll .tome-prose")) event.preventDefault();
        }}
        onClick={() => {
          const active = document.activeElement;
          origin.current = active instanceof HTMLElement && active.matches("#editor-scroll .tome-prose")
            ? active : button.current;
          setOpen(true);
        }}
      >
        <Share size={15} />
        <span>分享</span>
      </button>
      {open &&
        createPortal(
          <Panel
            {...props}
            anchor={button.current!}
            close={() => {
              setOpen(false);
              requestAnimationFrame(() => {
                if (!button.current || (document.activeElement !== document.body && document.activeElement !== button.current)) return;
                const target = origin.current?.isConnected ? origin.current : button.current;
                target.focus({ preventScroll: true });
              });
            }}
          />,
          document.body,
        )}
    </>
  );
}

function PublishedPreview({ id }: { id: string }) {
  const [html, setHtml] = useState("");
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setMessage("读取超时，请检查网络后重试。");
    }, 12000);
    // Changing tabs or reopening a dialog can immediately cancel this mount.
    // Defer the read until the chosen preview is still visible at the next paint.
    const frame = requestAnimationFrame(async () => {
      try {
        const content = await publishedReader(id, controller.signal);
        if (!controller.signal.aborted) setHtml(content);
      } catch (e) {
        if (!controller.signal.aborted) {
          setMessage(e instanceof Error && e.name === "Error" ? e.message : "无法读取分享链接，请检查网络后重试。");
        }
      } finally {
        clearTimeout(timer);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, attempt]);
  if (html) return <iframe title="读者所见" sandbox="" srcDoc={html} />;
  return (
    <div className="sh-reader-status" role="status">
      {message || "正在读取已分享的版本…"}
      {message && (
        <button className="sh-secondary" onClick={() => { setMessage(""); setAttempt(n => n + 1); }}>
          <RefreshCw size={14} />重试
        </button>
      )}
    </div>
  );
}

function Panel({ space, path, title, anchor, close }: Props & { anchor: HTMLElement; close: () => void }) {
  const [position, setPosition] = useState(() => anchor.getBoundingClientRect());
  const top = position.bottom + 6;
  const [file, setFile] = useState(false);
  const [days, setDays] = useState(7);
  const [pending, setPending] = useState<"copy" | "write" | "stop">();
  const busy = !!pending;
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const editingBoard = useAppStore(s => !!s.whiteboard);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const linkTrigger = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<Preview>("local");
  const back = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState<ShareRecord>();
  const [all, setAll] = useState<ShareRecord[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const active = all.find((s) => s.space === space && s.path === path);
  const linked = !file && !!active?.id;
  const others = all.filter((s) => s !== active);
  const dialog = useRef<HTMLDialogElement>(null);
  function refreshShares() {
    try {
      setAll(shares());
    } catch {
      setError("无法读取本机分享记录，请检查存储权限。");
    }
  }
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    refreshShares();
    const resize = () => setPosition(anchor.getBoundingClientRect());
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      modal.close();
    };
  }, [anchor]);

  useEffect(() => {
    setSnapshot(undefined);
    if (editingBoard) return;
    // The board closes after its last write. Its replacement preview can still be
    // rendering. Don't capture the previous image, even when it has decoded.
    let frame = 0;
    const deadline = performance.now() + 10000;
    function prepare() {
      const root = document.querySelector<HTMLElement>(
        "#editor-scroll .editor-root:not(.is-source-mode) .tome-prose",
      );
      if (!root) {
        setError("请切回正文编辑模式后分享。");
        return;
      }
      if (root.querySelector('.tome-image-node[aria-busy="true"]') ||
          Array.from(root.querySelectorAll<HTMLImageElement>('img[src^="data:image/"]')).some(img => !img.complete)) {
        if (performance.now() < deadline) frame = requestAnimationFrame(prepare);
        else setError("插图还未加载完成，请稍后重新打开分享。");
        return;
      }
      try {
        setSnapshot(capture(root, title));
      } catch (e) {
        setError(e instanceof Error ? e.message : "无法读取文档");
      }
    }
    frame = requestAnimationFrame(prepare);
    return () => cancelAnimationFrame(frame);
  }, [title, editingBoard]);

  function view(mode: Preview) {
    returnTo.current = mode;
    setPreview(mode);
    requestAnimationFrame(() => back.current?.focus({ preventScroll: true }));
  }
  function cancel() {
    if (busy) return;
    if (preview) {
      setPreview(undefined);
      const trigger = returnTo.current === "published" ? linkTrigger : localTrigger;
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    } else if (confirm) setConfirm(undefined);
    else close();
  }
  async function run(action: NonNullable<typeof pending>, task: () => Promise<void>) {
    if (busy) return;
    setPending(action);
    setError("");
    setNote("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally {
      refreshShares();
      setPending(undefined);
    }
  }
  async function save() {
    if (!snapshot) return;
    const name = title.replace(/[\\/:*?"<>|]/g, "_") + ".html";
    const html = reader(snapshot);
    if (isTauri()) {
      const dest = await pickSavePath(name, "html");
      if (!dest) return;
      await ipc.exportHtml(dest, html);
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    }
    setNote("已导出离线文件");
  }
  const stop = (item: ShareRecord) => (
    <button
      className="share-danger"
      disabled={busy}
      onClick={() => {
        setConfirm(item);
        setNote("");
        setError("");
      }}
    >
      停止分享
    </button>
  );
  const previewButton = (
    <button className="sh-secondary" ref={localTrigger} disabled={!snapshot || busy} onClick={() => view("local")}>
      <Eye size={15} />
      {linked ? "预览本地稿" : "预览"}
    </button>
  );
  return (
    <dialog
      className={"share-panel" + (preview ? " reading" : "")}
      aria-label="分享文档"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) cancel();
      }}
      style={preview ? {} : {
        top, right: `clamp(12px, 100vw - ${position.right}px, 100vw - 394px)`,
        maxHeight: "calc(100dvh - " + (top + 12) + "px)",
      }}
    >
      <div>
        <div className="sh-row sh-heading">
          {preview && linked ? (
            <nav aria-label="预览版本">
              <button aria-pressed={preview === "published"} onClick={() => setPreview("published")}>读者所见</button>
              <button aria-pressed={preview === "local"} disabled={!snapshot} onClick={() => setPreview("local")}>本地稿</button>
            </nav>
          ) : <strong>{preview ? file ? "离线文件预览" : "本地预览" : "分享文档"}</strong>}
          {!confirm && <span className="sh-title" title={title}>{preview === "published" ? active?.title : title}</span>}
          <button ref={back} aria-label={preview ? "返回" : "关闭"} disabled={busy} onClick={cancel}>
            {preview ? <><ArrowLeft size={15} />返回</> : <X size={16} />}
          </button>
        </div>
        {preview === "published" && active?.id ? (
          <PublishedPreview id={active.id} />
        ) : preview && snapshot ? (
          <iframe title="本地预览" sandbox="" srcDoc={previewReader(snapshot)} />
        ) : confirm ? (
          <>
            <p>停止分享《{confirm.title}》？链接会立即失效，已保存的副本无法收回。</p>
            <div className="sh-row">
              <button disabled={busy} onClick={cancel}>取消</button>
              <button
                className="share-danger"
                disabled={busy}
                onClick={() =>
                  run("stop", async () => {
                    await send(confirm);
                    setConfirm(undefined);
                    setNote("已停止分享");
                  })
                }
              >
                {pending === "stop" ? "正在停止…" : "确认停止"}
              </button>
            </div>
          </>
        ) : (
          <>
            <nav>
              {[false, true].map((v) => (
                <button
                  key={String(v)}
                  disabled={busy}
                  aria-pressed={file === v}
                  onClick={() => {
                    setFile(v);
                    setNote("");
                    if (snapshot) setError("");
                  }}
                >
                  {v ? <FileDown size={15} /> : <Link2 size={15} />}
                  {v ? "离线文件" : "只读链接"}
                </button>
              ))}
            </nav>
            {file ? (
              <p>生成可离线阅读的 HTML 文件，无需上传。文件发出后无法撤回。</p>
            ) : (
              <>
                <div className="sh-row sh-access">
                  <span><Globe size={16} />获得链接的任何人</span>
                  仅可查看
                </div>
                <small className="sh-warning">无需登录即可阅读和转发，请勿分享敏感内容。</small>
                <div className="sh-row">
                  <span>
                    <Clock size={16} />
                    有效期
                  </span>
                  {active ? (
                    active.expires ? (
                      new Date(active.expires * 1000).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }) + " 到期"
                    ) : active.id ? (
                      "永久"
                    ) : (
                      "待确认"
                    )
                  ) : (
                    <Select
                      ariaLabel="有效期"
                      variant="share"
                      align="end"
                      disabled={busy}
                      value={String(days)}
                      options={[1, 7, 30, 0].map((n) => ({
                        value: String(n),
                        label: n ? n + " 天" : "永久",
                      }))}
                      onChange={(next) => setDays(Number(next))}
                    />
                  )}
                </div>
                {active &&
                  (active.id ? (
                    <>
                      <div className="sh-row sh-link">
                        <input
                          readOnly
                          aria-label="分享链接"
                          value={endpoint + active.id}
                          onClick={(e) => e.currentTarget.select()}
                        />
                        <button className="sh-copy" disabled={busy}
                          onClick={() =>
                            run("copy", async () => {
                              try {
                                await navigator.clipboard.writeText(endpoint + active.id);
                                setNote("链接已复制");
                              } catch {
                                throw Error("请点击链接，手动复制。");
                              }
                            })
                          }
                        >
                          {note === "链接已复制" ? <Check size={14} /> : <Copy size={14} />}
                          复制
                        </button>
                      </div>
                      <div className="sh-row sh-version">
                        <small>复制链接不会更新已分享的内容。</small>
                        <button ref={linkTrigger} disabled={busy} onClick={() => view("published")}>
                          <Eye size={14} />读者所见
                        </button>
                      </div>
                    </>
                  ) : (
                    <p>上次创建结果未知，请先停止分享。</p>
                  ))}
              </>
            )}
            {snapshot ? (
              <div className="sh-scope">
                <small>
                  {file ? "导出" : "确认后上传至折页服务器"} · 正文{snapshot.images > 0 && `和 ${snapshot.images} 张图片`}
                </small>
                <small>不含关联页面、原始附件和历史版本。{!file && !linked && "修改后需手动更新。"}</small>
                {snapshot.skipped > 0 && (
                  <small className="sh-skipped">已跳过 {snapshot.skipped} 项嵌入、折叠或未加载内容，请预览核对。</small>
                )}
              </div>
            ) : !error && (
              <small role="status" className="sh-scope">
                {editingBoard ? "正在等待白板保存。如保存失败，请关闭此窗口并在白板中重试。" : "正在准备正文和插图…"}
              </small>
            )}
            <div className="sh-row sh-actions">
              {previewButton}
              <button
                className="sh-primary"
                disabled={!snapshot || busy || (!file && active?.id === "")}
                onClick={() =>
                  run("write",
                    file
                      ? save
                      : async () => {
                          await send(
                            active ?? { id: "", secret: newSecret(), expires: 0, space, path, title },
                            snapshot,
                            days,
                          );
                          setNote(active ? "内容已更新，链接不变" : "已创建只读链接");
                        },
                  )
                }
              >
                {pending === "write" ? (
                  file ? "正在导出…" : active ? "正在更新…" : "正在创建…"
                ) : file ? (
                  <>
                    <Download size={15} />
                    保存 HTML 文件
                  </>
                ) : active ? (
                  <>
                    <RefreshCw size={15} />
                    更新分享内容
                  </>
                ) : (
                  "创建分享链接"
                )}
              </button>
            </div>
            {!file && (
              <>
                {active && (
                  <div className="sh-row">
                    <small>仅本机可管理，清除数据前请撤销</small>
                    {stop(active)}
                  </div>
                )}
                {others.length > 0 && (
                  <details>
                    <summary>本机其他分享 · {others.length}</summary>
                    {others.map((item) => (
                      <div className="sh-row" key={item.id || item.title}>
                        <span title={item.path}>{item.title}</span>
                        {stop(item)}
                      </div>
                    ))}
                  </details>
                )}
              </>
            )}
          </>
        )}
        {note && !preview && <small className="sh-note" role="status"><Check size={14} />{note}</small>}
        {error && !preview && (
          <p role="alert" className="share-danger">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}
