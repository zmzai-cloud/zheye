import { useCallback, useEffect, useRef, useState } from "react";
import { CloudUpload, RefreshCw } from "lucide-react";
import { ipc, isIpcError } from "../lib/ipc";
import type { SpaceEntry, SyncItem } from "../lib/types";
import { useAppStore } from "../store/app";
import { AccountButton } from "./AccountButton";

export function SyncManager({ space }: { space: SpaceEntry }) {
  const auth = useAppStore((s) => s.auth);
  const login = useAppStore((s) => s.login);
  const authBusy = useAppStore((s) => s.authBusy);
  const [items, setItems] = useState<SyncItem[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const stop = useRef(false);
  const sequence = useRef(0);

  const preview = useCallback(async () => {
    const seq = ++sequence.current;
    setLoading(true);
    setError("");
    setMessage("");
    setItems([]);
    try {
      await useAppStore.getState().flushSave();
      const plan = await ipc.syncPreview(space.id);
      if (seq === sequence.current) {
        setItems(plan);
        setSelected(new Set(plan.filter(item => item.action === "upsert").map(item => item.path)));
      }
    } catch {
      if (seq === sequence.current) setError("读取页面失败，请检查空间文件夹后刷新。");
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }, [space.id]);

  useEffect(() => {
    setExpired(false);
    void preview();
    return () => {
      stop.current = true;
      sequence.current++;
    };
  }, [preview, auth]);

  const chosen = items.filter(item => selected.has(item.path));
  const run = async () => {
    if (!auth?.loggedIn || running || !chosen.length) return;
    stop.current = false;
    setRunning(true);
    setError("");
    let done = 0;
    try {
      for (const item of chosen) {
        if (stop.current || useAppStore.getState().activeSpaceId !== space.id) break;
        setMessage(`正在同步 ${done + 1} / ${chosen.length} · ${item.path}`);
        try {
          const bank = await ipc.syncPage(space.id, item);
          useAppStore.setState((s) => ({ bankIds: { ...s.bankIds, [space.id]: bank } }));
          done++;
          setItems(list => list.filter(row => row.path !== item.path));
        } catch (err) {
          const issue = await isIpcError(err);
          const unauthorized = issue?.code === "UNAUTHENTICATED";
          setExpired(unauthorized);
          const reason = unauthorized ? "登录已失效，请重新登录。" : issue?.message || "请检查网络后重试。";
          setError(`《${item.path}》未同步。${reason}`);
          setMessage(`已完成 ${done} 项，其余操作已暂停。本地文件已保留。`);
          return;
        }
      }
      setMessage(done === chosen.length ? `本次已同步 ${done} 项。后续修改仍需手动同步。` : `已停止，本次完成 ${done} 项。`);
    } finally {
      setRunning(false);
    }
  };

  const deletes = chosen.filter((item) => item.action === "delete").length;
  return (
    <section className="settings-body sync-manager">
      <div>
        <h4>{space.name}</h4>
        <p>笔记自动保存在本机。手动同步会把当前空间的 Markdown 正文、标题和路径发送到 ZMZAI Memory，供远程问答检索。图片和附件保留在本机。</p>
      </div>
      <div className="sync-summary">
        <strong>{loading ? "正在检查本地变更…" : items.length ? `上传 ${chosen.length - deletes} 页 · 云端移除 ${deletes} 页` : error ? "无法生成预览" : "没有待同步的变更"}</strong>
        <button className="settings-switch" disabled={running || loading} onClick={preview}><RefreshCw size={13} />刷新</button>
      </div>
      {items.some(item => item.action === "delete") && <p>勾选「云端移除」会删除记忆库中的对应页面。</p>}
      {items.length > 0 && <ul className="sync-items">
        {items.map(item => <li key={item.path}>
          <label>
            <input type="checkbox" checked={selected.has(item.path)} disabled={running}
              onChange={() => {
                const updated = new Set(selected);
                if (updated.has(item.path)) updated.delete(item.path);
                else updated.add(item.path);
                setSelected(updated);
                setError("");
                setMessage("");
              }} />
            <span title={item.path}>{item.path}</span>
          </label>
          <small>{item.failed ? "上次未完成 · " : ""}{item.action === "delete" ? "云端移除" : "上传"}</small>
        </li>)}
      </ul>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <footer className="sync-summary">
        <span>{auth?.loggedIn ? auth.displayName || "ZMZAI 账号" : "登录后可手动同步"}</span>
        {!auth?.loggedIn ? <AccountButton compact /> : expired ?
          <button className="primary-btn" disabled={authBusy} onClick={() => void login()}>重新登录</button> : running ?
          <button className="ghost-btn" onClick={() => { stop.current = true; setMessage("完成当前页后停止…"); }}>停止</button> :
          <button className="primary-btn" disabled={loading || !chosen.length} onClick={run}>
            <CloudUpload size={15} />{error ? "重试剩余项" : "同步所选页面"}
          </button>}
      </footer>
    </section>
  );
}
