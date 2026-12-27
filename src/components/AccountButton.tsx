import { ChevronRight, ChevronsUpDown, Loader2, UserRound } from "lucide-react";
import { useT } from "../lib/i18n";
import { useAppStore } from "../store/app";

export function AccountButton({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const auth = useAppStore((s) => s.auth);
  const busy = useAppStore((s) => s.authBusy);
  const login = useAppStore((s) => s.login);
  const logout = useAppStore((s) => s.logout);
  const openMenu = useAppStore((s) => s.openMenu);
  const settings = useAppStore((s) => s.setSettingsOpen);
  if (!auth) return null;

  const signedIn = auth.loggedIn;
  const name = signedIn ? auth.displayName?.trim() : undefined;
  const identity = name || t("ZMZAI 账号");
  const label = busy ? t("等待浏览器登录…") : signedIn ? identity : t("登录 ZMZAI 账号");
  const Icon = busy ? Loader2 : UserRound;
  const Action = signedIn ? ChevronsUpDown : ChevronRight;

  return (
    <button
      type="button"
      className={compact ? "primary-btn account-login" : "account-row" + (signedIn ? "" : " is-out")}
      disabled={busy}
      aria-busy={busy}
      aria-haspopup={signedIn ? "menu" : undefined}
      title={label}
      onClick={(event) => {
        if (!signedIn) return void login();
        const rect = event.currentTarget.getBoundingClientRect();
        openMenu(rect.left, rect.top - 6, [
          { label: t("外观与设置…"), hint: "⌘,", onSelect: () => settings(true) },
          { label: t("AI 与模型"), onSelect: () => settings(true, "ai") },
          { label: t("同步管理"), onSelect: () => settings(true, "sync") },
          { label: t("重新开始新手引导"), onSelect: () => void useAppStore.getState().replayGuide() },
          ...(!name ? [{ label: t("重新登录"), onSelect: () => void login() }] : []),
          { label: "", separator: true },
          { label: t("退出登录"), danger: true, onSelect: () => void logout() },
        ], true);
      }}
    >
      <span className="account-avatar" aria-hidden="true">
        {name && !busy ? Array.from(name)[0].toUpperCase() : (
          <Icon size={compact ? 15 : 16} className={busy ? "spin" : undefined} />
        )}
      </span>
      <span className="account-copy">
        <span className="account-label">{label}</span>
        {!compact && !busy && signedIn && (
          <span className="account-status">
            {name ? t("ZMZAI 账号") : t("已登录")}
          </span>
        )}
      </span>
      {!compact && !busy && <Action size={14} aria-hidden="true" />}
    </button>
  );
}
