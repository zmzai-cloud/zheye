import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Loader2, RefreshCw } from "lucide-react";

import { useT } from "../lib/i18n";
import { ipc, isIpcError } from "../lib/ipc";
import type { AiModelConfig, AiModelKind } from "../lib/types";
import { useAppStore } from "../store/app";
import { Select } from "./Select";
import "./AiModelSettings.css";

const SOURCES: Record<AiModelKind, string> = {
  account: "ZMZAI 账号",
  custom: "自定义模型",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  auto: "兼容模式",
};

type Action = "list" | "test" | "save";

// Start signed-out users on an editable profile. Do not change routing until Save.
function initialDraft(config: AiModelConfig): AiModelConfig {
  const { auth, localAi } = useAppStore.getState();
  if (auth?.loggedIn !== false || localAi?.available || (config.kind !== "auto" && config.kind !== "account")) {
    return config;
  }
  const profiles = ["ollama", "lmstudio", "custom"] as const;
  return { ...config, kind: profiles.find((kind) => config[kind].model) ?? "ollama" };
}

export function AiModelSettings() {
  const t = useT();
  const auth = useAppStore((s) => s.auth);
  const available = useAppStore((s) => s.localAi?.available);
  const authBusy = useAppStore((s) => s.authBusy);
  const login = useAppStore((s) => s.login);
  const [saved, setSaved] = useState<AiModelConfig | null>(null);
  const [draft, setDraft] = useState<AiModelConfig | null>(null);
  const [apiKey, setApiKey] = useState<string>();
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<Action | null>(null);
  const [notice, setNotice] = useState<{ error?: boolean; message: string }>();
  const request = useRef(0);
  const kind = draft?.kind;
  const accountReady = auth?.loggedIn && auth.modelSession;

  useEffect(() => {
    let closed = false;
    ipc.aiModelConfig().then((config) => {
      if (closed) return;
      setSaved(config);
      setDraft(initialDraft(config));
    }).catch(async (error) => {
      const payload = await isIpcError(error);
      if (!closed) setNotice({ error: true, message: payload?.message ?? String(error) });
    });
    return () => {
      closed = true;
      request.current++;
    };
  }, []);

  // Discard results from the previous endpoint, key or login when switching.
  function resetConnection() {
    request.current++;
    setNotice(undefined);
    setModels([]);
    setBusy(null);
  }

  async function run(action: Action) {
    if (!draft) return;
    const id = ++request.current;
    setNotice(undefined);
    setBusy(action);
    try {
      if (action === "list") {
        const list = await ipc.aiListModels(draft, apiKey);
        if (request.current !== id) return;
        setModels(list);
        if (!list.length) {
          setNotice({ error: true, message: t(draft.kind === "account" ? "没有找到可用模型" : "没有找到模型，请确认服务已加载模型或手动填写模型名称。") });
        } else if (draft.kind === "account" && !list.includes(draft.accountModel)) {
          setDraft({ ...draft, accountModel: list[0] });
        } else if (draft.kind !== "account" && draft.kind !== "auto" && !draft[draft.kind].model.trim()) {
          setNotice({ message: t("找到 {n} 个模型，请选择一个。", { n: list.length }) });
        }
      } else if (action === "test") {
        await ipc.aiTestModel(draft, apiKey);
        if (request.current === id) setNotice({ message: t("连接成功") });
      } else {
        await ipc.aiSaveModel(draft, apiKey);
        await useAppStore.getState().refreshLocalAi();
        if (request.current === id) useAppStore.getState().setSettingsOpen(false);
        useAppStore.getState().toast(t("已保存并启用"), "success");
      }
    } catch (error) {
      const payload = await isIpcError(error);
      if (request.current === id) setNotice({ error: true, message: payload?.message ?? String(error) });
    } finally {
      if (request.current === id) setBusy(null);
    }
  }

  const loadAccount = useEffectEvent(() => {
    resetConnection();
    if (accountReady) void run("list");
  });
  useEffect(() => {
    if (kind === "account") loadAccount();
  }, [kind, auth]);

  if (!saved || !draft || !kind) return (
    <p className="m3-muted" role={notice ? "alert" : "status"}>{notice?.message ?? t("正在读取配置…")}</p>
  );

  const account = kind === "account";
  const legacy = kind === "auto";
  const profile = account || legacy ? null : draft[kind];
  const stored = account || legacy ? null : saved[kind];
  const changedUrl = profile?.baseUrl.trim() !== stored?.baseUrl;
  const hasKey = stored?.hasKey && !changedUrl;
  const activeKind = available || (saved.kind === "auto" && auth?.loggedIn) ? saved.kind : null;
  const canConnect = account ? accountReady && !authBusy : Boolean(profile?.baseUrl.trim());
  const canRun = canConnect && (account ? models.includes(draft.accountModel) : profile?.model.trim());
  const options = models.map((value) => ({ value, label: value }));
  const saving = busy === "save";

  function chooseModel(model: string) {
    if (!draft || !kind) return;
    setNotice(undefined);
    setDraft(profile ? { ...draft, [kind]: { ...profile, model } } : { ...draft, accountModel: model });
  }

  return (
    <div className="settings-body ai-model-settings">
      <div role="group" aria-label={t("模型来源")} className="segmented ai-model-sources">
        {(Object.keys(SOURCES) as AiModelKind[]).map((source) => (
          <button
            type="button"
            key={source}
            className={`segmented-item${source === kind ? " is-active" : ""}`}
            data-ai-kind={source}
            aria-pressed={kind === source}
            disabled={saving}
            onClick={() => {
              if (kind === source) return;
              resetConnection();
              setApiKey(undefined);
              setDraft({ ...saved, kind: source });
            }}
          >
            {source === activeKind && <Check size={13} aria-label={t("当前使用")} />}
            {t(SOURCES[source])}
          </button>
        ))}
      </div>

      {account && (
        <div className="ai-model-row">
          <p className="m3-muted">
            {accountReady ? auth.displayName || t("已登录") : auth?.loggedIn
              ? t("请重新登录一次，获取账号可用的模型。")
              : t("登录后选择账号模型。自定义模型和本地模型无需登录。")}
          </p>
          <button type="button" className={accountReady ? "btn btn-ghost" : "btn btn-primary"}
            data-ai-action="login" disabled={authBusy || saving} onClick={() => void login()}>
            {authBusy ? t("等待浏览器登录…") : auth?.loggedIn ? t("重新登录") : t("登录 ZMZAI 账号")}
          </button>
        </div>
      )}
      {legacy && <p className="m3-muted">{t("优先使用本机的 ZMZAI Code 或 CLI。不可用时，使用已登录的远程 Memory。")}</p>}
      {profile && (
        <>
          <p className="m3-muted">
            {kind === "custom" ? t("填写兼容 OpenAI 的服务地址，包含版本路径（如 /v1）。无需登录。")
              : t("启动 {service} 的本地服务并加载模型，再点「获取列表」。无需登录，可离线使用。", { service: SOURCES[kind] })}
          </p>
          <label className="ai-model-row">
            <span className="settings-label">Base URL</span>
            <input className="modal-input" type="url" name="baseUrl" autoComplete="off" spellCheck={false}
              placeholder={kind === "custom" ? "https://api.example.com/v1" : stored?.baseUrl}
              value={profile.baseUrl} disabled={saving}
              onChange={(event) => {
                resetConnection();
                setApiKey(undefined);
                setDraft({ ...draft, [kind]: { ...profile, baseUrl: event.target.value } });
              }} />
          </label>
          <div className="ai-model-row">
            <label htmlFor="ai-api-key" className="settings-label">API Key</label>
            <input id="ai-api-key" className="modal-input" type="password" name="apiKey"
              autoComplete="new-password" spellCheck={false} value={apiKey ?? ""} disabled={saving}
              placeholder={hasKey ? apiKey === "" ? t("保存后移除密钥") : t("已保存，留空保留原密钥")
                : stored?.hasKey ? t("地址已更改，如需密钥请重新填写")
                : kind === "custom" ? t("可选，保存在系统钥匙串中") : t("本机服务通常可留空")}
              onChange={(event) => {
                resetConnection();
                setApiKey(event.target.value.trim() || undefined);
              }} />
            {hasKey && !apiKey && (
              <button className="btn btn-ghost" type="button" data-ai-action="clear-key" disabled={saving}
                onClick={() => {
                  resetConnection();
                  setApiKey(apiKey === "" ? undefined : "");
                }}>
                {apiKey === "" ? t("撤销") : t("移除密钥")}
              </button>
            )}
          </div>
        </>
      )}

      {!legacy && (!account || accountReady) && (
        <div className="ai-model-row">
          <span className="settings-label">{t("模型")}</span>
          {profile && (
            <input className="modal-input" type="text" name="model" aria-label={t("模型名称")}
              autoComplete="off" spellCheck={false} placeholder={t("手动填写或从列表选择")}
              value={profile.model} disabled={saving || busy === "test"}
              onChange={(event) => chooseModel(event.target.value)} />
          )}
          {(account || models.length > 0) && (
            <Select ariaLabel={t("选择模型")} name="aiModel" variant={account ? "field" : "compact"}
              options={options} value={profile?.model ?? draft.accountModel} onChange={chooseModel}
              align="end" keepPlaceholder={!account} placeholder={t("选择模型")}
              disabled={!!busy || !models.length} />
          )}
          <button className="btn" type="button" data-ai-action="list"
            aria-label={t("获取模型列表")} title={t("获取模型列表")}
            disabled={!!busy || !canConnect} onClick={() => void run("list")}>
            {busy === "list" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
            {profile && !models.length && t("获取列表")}
          </button>
        </div>
      )}

      {((account && accountReady) || kind === "custom") && (
        <p className="m3-muted">{t("使用时会向所选服务发送问答相关片段、写作选区及上下文，或整理所选页面。测试连接只发送一条短消息，可能计费。")}</p>
      )}
      {(!account || accountReady) && (
        <div className="ai-model-actions">
          <p className="m3-muted">{t("问答、写作和整理共用此设置。")}</p>
          {!legacy && (
            <button type="button" className="btn" data-ai-action="test" title={t("仅发送测试消息，不含文档内容")}
              disabled={!!busy || !canRun} onClick={() => void run("test")}>
              {busy === "test" && <Loader2 className="spin" size={14} />}
              {t("测试连接")}
            </button>
          )}
          <button type="button" className="btn btn-primary" data-ai-action="save"
            disabled={!!busy || (!legacy && !canRun)} onClick={() => void run("save")}>
            {saving ? t("保存中…") : t("保存并使用")}
          </button>
        </div>
      )}
      {notice && (
        <p className="ai-model-notice" role={notice.error ? "alert" : "status"}>{notice.message}</p>
      )}
    </div>
  );
}
