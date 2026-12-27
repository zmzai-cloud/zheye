import { useEffect, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { canUseAi, useAppStore } from "../store/app";
import { useT } from "../lib/i18n";

export function AiChannel({ compact = false, busy = false }: { compact?: boolean; busy?: boolean }) {
  const local = useAppStore((s) => s.localAi);
  const connected = useAppStore(canUseAi);
  const settings = useAppStore((s) => s.setSettingsOpen);
  const t = useT();
  const provider = local?.kind === "auto"
    ? local.available ? "ZMZAI Code" : "Memory"
    : local?.kind === "custom" ? t("自定义模型") : local?.provider || "";
  const model = connected && local?.available ? local.model : null;
  const label = connected ? [provider, model].filter(Boolean).join(" · ") : t("选择模型");
  return (
    <button type="button" className={`ai-channel${compact ? " is-compact" : ""}`}
      aria-haspopup="dialog" disabled={busy} title={`${t("AI 与模型")} · ${label}`}
      onClick={() => settings(true, "ai")}>
      <span className="ai-model">{label}</span>
      <ChevronDown size={13} aria-hidden />
    </button>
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
