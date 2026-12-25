import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock, Copy, Download, Eye, FileDown, Globe, Link2, RefreshCw, Share, X } from "lucide-react";
import {
  capture,
  endpoint,
  newSecret,
  reader,
  previewReader,
  send,
  shares,
  type Share as ShareRecord,
  type Snapshot,
} from "../lib/share";
import { ipc, isTauri, pickSavePath } from "../lib/ipc";
import { Select } from "./Select";
import "./share.css";

type Props = { space: string; path: string; title: string };

export function ShareButton(props: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="toolbar-tools-btn share-trigger"
        title="分享文档"
        aria-expanded={open}
        ref={button}
        onClick={() => setOpen(!open)}
      >
        <Share size={15} />
        <span>分享</span>
      </button>
      {open &&
        createPortal(
          <Panel
            {...props}
            top={button.current!.getBoundingClientRect().bottom + 6}
            close={() => {
              setOpen(false);
              button.current?.focus();
            }}
          />,
          document.body,
        )}
    </>
  );
}

function Panel({ space, path, title, top, close }: Props & { top: number; close: () => void }) {
  const [file, setFile] = useState(false);
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState<ShareRecord>();
  const [all, setAll] = useState<ShareRecord[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const active = all.find((s) => s.space === space && s.path === path);
  const others = all.filter((s) => s !== active);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    try {
      setAll(shares());
      const root = document.querySelector<HTMLElement>(
        "#editor-scroll .editor-root:not(.is-source-mode) .tome-prose",
      );
      if (!root) throw Error("请在正文编辑模式下分享。");
      setSnapshot(capture(root, title));
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法读取文档");
    }
    return () => modal.close();
  }, [title]);
  function cancel() {
    if (busy) return;
    if (preview) setPreview(false);
    else if (confirm) setConfirm(undefined);
    else close();
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally {
      setAll(shares());
      setBusy(false);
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
    <button className="sh-secondary" disabled={!snapshot || busy} onClick={() => setPreview(true)}>
      <Eye size={15} />
      预览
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
      style={preview ? {} : { top, maxHeight: "calc(100dvh - " + (top + 12) + "px)" }}
    >
      <div>
        <div className="sh-row">
          <strong>{preview ? "读者预览" : "分享文档"}</strong>
          <button aria-label={preview ? "返回" : "关闭"} disabled={busy} onClick={cancel}>
            {preview ? "返回" : <X size={16} />}
          </button>
        </div>
        {preview && snapshot ? (
          <iframe title="读者预览" sandbox="" srcDoc={previewReader(snapshot)} />
        ) : confirm ? (
          <>
            <p>停止分享《{confirm.title}》？链接会立即失效，已保存的副本无法收回。</p>
            <div className="sh-row">
              <button onClick={cancel}>取消</button>
              <button
                className="share-danger"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await send(confirm);
                    setConfirm(undefined);
                    setNote("已停止分享");
                  })
                }
              >
                确认停止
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
              <p>保存独立 HTML，图片随正文一起打包。对方可离线阅读，文件发出后无法撤回。</p>
            ) : (
              <>
                <div className="sh-row">
                  <span>
                    <Globe size={16} />
                    持有链接的任何人
                  </span>
                  可查看
                </div>
                <small>无需登录，可转发。请勿分享敏感内容。</small>
                <div className="sh-row">
                  <span>
                    <Clock size={16} />
                    有效期
                  </span>
                  {active ? (
                    active.expires ? (
                      new Date(active.expires * 1000).toLocaleString() + " 到期"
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
                    <div className="sh-row">
                      <input
                        readOnly
                        aria-label="分享链接"
                        value={endpoint + active.id}
                        onClick={(e) => e.currentTarget.select()}
                      />
                      <button
                        onClick={() =>
                          run(async () => {
                            try {
                              await navigator.clipboard.writeText(endpoint + active.id);
                              setNote("链接已复制");
                            } catch {
                              throw Error("请点击链接，手动复制。");
                            }
                          })
                        }
                      >
                        <Copy size={14} />
                        复制
                      </button>
                    </div>
                  ) : (
                    <p>上次创建结果未知，请先停止分享。</p>
                  ))}
              </>
            )}
            {snapshot && (
              <div className="sh-scope">
                《{snapshot.title}》 · 正文及 {snapshot.images} 张图片
                <small>
                  {!file && "确认后上传至折页服务器，后续修改需手动更新。"}
                  不含其他页面、原始附件和版本历史。
                </small>
                {snapshot.skipped > 0 && (
                  <small>已跳过 {snapshot.skipped} 项嵌入、折叠或未加载内容，请预览核对。</small>
                )}
              </div>
            )}
            <div className="sh-row">
              {previewButton}
              <button
                className="sh-primary"
                disabled={!snapshot || busy || (!file && active?.id === "")}
                onClick={() =>
                  run(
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
                {busy ? (
                  "处理中…"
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
        {note && <small role="status">{note}</small>}
        {error && (
          <p role="alert" className="share-danger">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}
