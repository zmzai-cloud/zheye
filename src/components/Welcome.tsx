import { useState } from "react";
import { FolderOpen, Plus } from "lucide-react";

import { pickFolder } from "../lib/ipc";
import { useT } from "../lib/i18n";
import { useAppStore } from "../store/app";
import "./Welcome.css";

export function Welcome() {
  const t = useT();
  const createSpaceFromFolder = useAppStore((s) => s.createSpaceFromFolder);
  const addExistingSpaceFromFolder = useAppStore((s) => s.addExistingSpaceFromFolder);
  const [busy, setBusy] = useState<"new" | "existing" | null>(null);

  const choose = async (mode: "new" | "existing") => {
    setBusy(mode);
    try {
      const folder = await pickFolder(
        t(mode === "new" ? "选择一个空文件夹作为新空间" : "选择已有笔记文件夹"),
      );
      if (!folder) return;
      if (mode === "new") await createSpaceFromFolder(folder);
      else await addExistingSpaceFromFolder(folder);
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark" aria-hidden="true" />
        <h1>折页</h1>
        <p className="welcome-tagline">{t("本地 Markdown · 个人知识库")}</p>
        <p className="welcome-desc">{t("选择一个空文件夹新建空间，或打开已有的笔记文件夹。无需登录或设置 AI，就能开始写作。")}</p>
        <div className="welcome-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null}
            onClick={() => void choose("new")}
          >
            <Plus size={16} aria-hidden />
            {t(busy === "new" ? "正在创建…" : "新建空间")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => void choose("existing")}
          >
            <FolderOpen size={16} aria-hidden />
            {t(busy === "existing" ? "正在打开…" : "选用已有文件夹")}
          </button>
        </div>
        <button type="button" className="settings-switch" disabled={busy !== null}
          onClick={() => void useAppStore.getState().replayGuide()}>
          {t("用杭州旅行示例开始新手引导")}
        </button>
        <p className="welcome-hint">
          {t("打开空间后，可在「AI 与模型」中免登录连接本地模型。")}
        </p>
      </div>
    </main>
  );
}
