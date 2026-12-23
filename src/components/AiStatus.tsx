import { useEffect, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { useAppStore } from "../store/app";

export function AiChannel() {
  const local = useAppStore((s) => s.localAi);
  const loggedIn = useAppStore((s) => s.auth?.loggedIn);
  const refresh = useAppStore((s) => s.refreshLocalAi);
  if (!local) return <div className="ai-channel">正在检测 ZMZAI Code…</div>;
  return (
    <div className="ai-channel">
      <span className="ai-route" title={local.provider ?? undefined}>
        {local.available ? "本地 Code" : loggedIn ? "远程 Memory" : "AI 未连接"}
      </span>
      <span className="ai-model">
        {local.available ? local.model || "默认模型" : local.reason || "本地 ZMZAI Code 不可用"}
      </span>
      {!local.available && (
        <button type="button" className="icon-btn" onClick={() => void refresh()} title="重新检测本地 ZMZAI Code">
          <RotateCcw size={13} />
        </button>
      )}
    </div>
  );
}

export function AiProgress({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="ai-thinking" role="status">
      <Loader2 size={14} className="spin" aria-hidden />
      {label}…
      {seconds >= 2 && <span aria-hidden>{seconds} 秒</span>}
    </div>
  );
}
