import { useState } from "react";
import { FolderOpen, Plus } from "lucide-react";

import { pickFolder } from "../lib/ipc";
import { useAppStore } from "../store/app";

export function Welcome() {
  const createSpaceFromFolder = useAppStore((s) => s.createSpaceFromFolder);
  const addExistingSpaceFromFolder = useAppStore((s) => s.addExistingSpaceFromFolder);
  const [busy, setBusy] = useState<"new" | "existing" | null>(null);

  const choose = async (mode: "new" | "existing") => {
    setBusy(mode);
    try {
      const folder = await pickFolder(
        mode === "new" ? "选择一个空文件夹作为新空间" : "选择已有笔记文件夹",
      );
      if (!folder) return;
      if (mode === "new") await createSpaceFromFolder(folder);
      else await addExistingSpaceFromFolder(folder);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark" aria-hidden="true" />
        <h1>折页</h1>
        <p className="welcome-tagline">本地 Markdown · 个人知识库</p>
        <p className="welcome-desc">
          选一个文件夹作为你的第一个空间。页面就是磁盘上的 <code>.md</code> 文件，
          无需登录即可编辑。配置 ZMZAI Code 后，还能直接向这个空间提问。
        </p>
        <div className="welcome-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null}
            onClick={() => void choose("new")}
          >
            <Plus size={16} />
            {busy === "new" ? "正在创建…" : "新建空间"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => void choose("existing")}
          >
            <FolderOpen size={16} />
            {busy === "existing" ? "正在打开…" : "选用已有文件夹"}
          </button>
        </div>
        <button type="button" className="settings-switch" disabled={busy !== null}
          onClick={() => void useAppStore.getState().replayGuide()}>
          用杭州旅行示例开始新手引导
        </button>
        <p className="welcome-hint">
          「新建空间」请选择一个空文件夹（可在系统对话框里新建文件夹）。
        </p>
      </div>
    </div>
  );
}
