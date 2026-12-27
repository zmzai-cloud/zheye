import { useCallback, useEffect, useRef, useState } from "react";
import { CloudUpload, RefreshCw } from "lucide-react";
import { ipc, isIpcError } from "../lib/ipc";
import type { SpaceEntry, SyncItem } from "../lib/types";
import { useAppStore } from "../store/app";
import { AccountButton } from "./AccountButton";
import "./SyncManager.css";

const states = {
  pending: "待同步", uploading: "上传中", processing: "处理中", synced: "已完成", failed: "失败",
};
const selectable = (row: SyncItem) =>
  row.action === "upsert" && (row.state === "pending" || row.state === "failed");
const keyOf = (row: SyncItem) => JSON.stringify([row.path, row.revision]);
const displayPath = (row: SyncItem) =>
  row.detached ? `${row.path}（旧页面 · ${row.documentId?.slice(-8)}）` : row.path;

export function SyncManager({ space }: { space: SpaceEntry }) {
  const auth = useAppStore((s) => s.auth);
  const login = useAppStore((s) => s.login);
  const authBusy = useAppStore((s) => s.authBusy);
  const [items, setItems] = useState<SyncItem[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [removal, setRemoval] = useState<SyncItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [expired, setExpired] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const stop = useRef(false);
  const sequence = useRef(0);
  const current = useCallback((seq: number) => sequence.current === seq &&
    useAppStore.getState().activeSpaceId === space.id && useAppStore.getState().auth === auth, [auth, space.id]);

  const preview = useCallback(async () => {
    const seq = ++sequence.current;
    setLoading(true);
    setError("");
    setMessage("");
    setPollError("");
    setSelected(new Set());
    setRemoval(null);
    try {
      await useAppStore.getState().flushSave();
      const plan = await ipc.syncPreview(space.id);
      if (current(seq)) setItems(plan);
    } catch {
      if (current(seq)) {
        setItems([]);
        setError("读取页面失败，请检查空间文件夹后刷新。");
      }
    } finally {
      if (current(seq)) setLoading(false);
    }
  }, [space.id, current]);

  useEffect(() => {
    setExpired(false);
    setRunning(false);
    setItems([]);
    void preview();
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      stop.current = true;
      sequence.current++;
    };
  }, [preview]);

  const waiting = items.some((row) => row.state === "processing" || row.state === "uploading");
  useEffect(() => {
    if (!auth?.loggedIn || !waiting || running || loading || expired || !online) return;
    const seq = sequence.current;
    let cancelled = false;
    let delay = 1500;
    let timer: number;
    const poll = async () => {
      try {
        const rows = await ipc.syncPoll(space.id);
        if (cancelled || !current(seq)) return;
        setItems(rows);
        setPollError("");
        delay = 2500;
      } catch (err) {
        const issue = await isIpcError(err);
        if (cancelled || !current(seq)) return;
        setPollError(issue?.message || "暂时无法查询处理进度。");
        if (issue?.code === "UNAUTHENTICATED") { setExpired(true); return; }
        if (issue?.code === "FORBIDDEN") return;
        delay = Math.min(60_000, delay * 2);
      }
      if (!cancelled) timer = window.setTimeout(poll, delay);
    };
    timer = window.setTimeout(poll, delay);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [space.id, auth, waiting, running, loading, expired, current, online]);

  const available = items.filter(selectable);
  const chosen = available.filter((row) => selected.has(keyOf(row)));
  const run = async (remove?: SyncItem) => {
    if (!auth?.loggedIn || running || (!remove && !chosen.length)) return;
    const seq = ++sequence.current;
    setRemoval(null);
    setRunning(true);
    setError("");
    setMessage("");
    stop.current = false;
    let accepted = 0;
    try {
      await useAppStore.getState().flushSave();
      if (!current(seq)) return;
      if (remove) {
        await ipc.syncRemove(space.id, remove);
        if (current(seq)) setMessage("已从云端移除，本地文件保持不变。");
      } else {
        for (const item of chosen) {
          if (stop.current || !current(seq)) break;
          setMessage(`正在上传 ${accepted + 1} / ${chosen.length} · ${item.path}`);
          setItems((rows) => rows.map((row) => row === item ? { ...row, state: "uploading" } : row));
          const bank = await ipc.syncPage(space.id, item);
          if (!current(seq)) return;
          useAppStore.setState((s) => ({ bankIds: { ...s.bankIds, [space.id]: bank } }));
          setItems((rows) => rows.map((row) => keyOf(row) === keyOf(item) ? { ...row, state: "processing" } : row));
          accepted++;
        }
        if (current(seq)) setMessage(`${stop.current ? "已停止。" : ""}服务器已接收 ${accepted} 项。`);
      }
    } catch (err) {
      const issue = await isIpcError(err);
      if (current(seq)) {
        setExpired(issue?.code === "UNAUTHENTICATED");
        setError(issue?.message || "暂时无法同步，请检查网络后重试。");
        setMessage(remove ? "未能确认移除。" : `已接收 ${accepted} 项，其余已暂停。请重新勾选后重试。`);
      }
    } finally {
      if (current(seq)) {
        try {
          const rows = await ipc.syncPreview(space.id);
          if (current(seq)) setItems(rows);
        } catch {
          if (current(seq)) setError("未能更新状态，请刷新。");
        } finally {
          if (current(seq)) {
            setSelected(new Set());
            setRunning(false);
          }
        }
      }
    }
  };

  const busy = running || loading;
  const completed = items.filter((item) => item.state === "synced").length;
  return (
    <section className="settings-body sync-manager">
      <div>
        <h4>{space.name}</h4>
        <p>默认仅保存在本机。勾选并同步后，空间名、所选页的标题、路径和 Markdown 正文会发送至 ZMZAI Memory。图片和附件文件留在本机。</p>
        <p>如果空间记忆库已共享，成员可查看同步的记忆。后续修改需重新勾选。</p>
      </div>
      <div className="sync-summary">
        <strong>{loading ? "检查本地变更…" : `已选 ${chosen.length} 页 · 已完成 ${completed} 页`}</strong>
        <div>
          {!!available.length && <button className="settings-switch" disabled={busy || !!removal}
            onClick={() => setSelected(new Set(chosen.length === available.length ? [] : available.map(keyOf)))}>
            {chosen.length === available.length ? "取消全选" : "全选待上传"}
          </button>}
          <button className="settings-switch" disabled={busy} onClick={preview}><RefreshCw size={13} />刷新</button>
        </div>
      </div>
      {items.length > 0 ? <ul className="sync-items">
        {items.map((item) => <li key={item.documentId ?? item.path} data-state={item.state}>
          <label>
            {selectable(item) && <input type="checkbox" checked={selected.has(keyOf(item))} disabled={busy || !!removal}
              onChange={() => {
                const next = new Set(selected);
                const key = keyOf(item);
                if (next.has(key)) next.delete(key); else next.add(key);
                setSelected(next);
                setError("");
                setMessage("");
              }} />}
            <span title={displayPath(item)}>{displayPath(item)}</span>
          </label>
          <small>{item.action === "delete" && item.state === "pending" ? "待移除" : states[item.state]}</small>
          {auth?.loggedIn && item.remote && item.state !== "processing" && item.state !== "uploading" &&
            <button className="settings-switch" aria-label={`从云端移除 ${displayPath(item)}`} disabled={busy || !!removal}
              onClick={() => setRemoval(item)}>云端移除</button>}
          {item.uncertain && item.state !== "uploading" && <small className="sync-reason">上次上传未收到确认，云端可能已有副本。</small>}
          {item.error && item.state === "failed" && <small className="sync-reason">{item.error}</small>}
        </li>)}
      </ul> : !loading && !error && <p>当前空间还没有可同步的 Markdown 页面。</p>}
      {removal && <div className="sync-confirm" role="alert">
        <p>从当前空间的记忆库移除「{displayPath(removal)}」？本地文件和已导入资料库的独立副本不受影响。移除后不会自动上传。</p>
        <button className="settings-switch" onClick={() => setRemoval(null)}>取消</button>
        <button className="settings-switch" onClick={() => void run(removal)}>确认云端移除</button>
      </div>}
      {!online ? <p role="status">当前离线。本地文件安全保留，联网后会继续查询已接收的任务。</p> :
        waiting && auth?.loggedIn && <p>处理中表示已接收，完成后才可供检索。重新打开同步管理会继续检查进度。</p>}
      {message && <p role="status">{message}</p>}
      {(error || pollError) && <p role="alert">{error || pollError}</p>}
      <footer className="sync-summary">
        <span>{auth?.loggedIn ? auth.displayName || "ZMZAI 账号" : "登录后可手动同步"}</span>
        {!auth?.loggedIn ? <AccountButton compact /> : expired ?
          <button className="primary-btn" disabled={authBusy} onClick={() => void login()}>重新登录</button> : running ?
          <button className="ghost-btn" onClick={() => { stop.current = true; setMessage("完成当前页后停止…"); }}>停止</button> :
          <button className="primary-btn" disabled={loading || !chosen.length || !!removal} onClick={() => void run()}>
            <CloudUpload size={15} />{chosen.some((item) => item.failed) ? "重试所选页面" : "同步所选页面"}
          </button>}
      </footer>
    </section>
  );
}
