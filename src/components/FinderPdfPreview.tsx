import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FilePlus2, FileText, FolderOpen, X } from "lucide-react";
import { finderPdf, isIpcError, pickFolder, type FinderPdf } from "../lib/ipc";
import { useT } from "../lib/i18n";
import { dirname } from "../lib/markdown";
import { useAppStore } from "../store/app";
import "./FinderPdfPreview.css";

export function FinderPdfPreview() {
  const t = useT();
  const ready = useAppStore((s) => s.ready);
  const [files, setFiles] = useState<FinderPdf[]>([]);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const pending = await finderPdf.list();
      if (request === generation.current) setFiles(pending);
    } catch {
      if (request === generation.current) useAppStore.getState().toast(t("无法获取访达打开的 PDF"), "error");
    }
  }, [t]);

  useEffect(() => {
    if (!ready) return;
    // Subscribe before checking the queue so launches during bootstrap are covered too.
    let disposed = false;
    const subscription = finderPdf.listen(refresh).catch(() => null);
    void subscription.then(() => {
      if (!disposed) void refresh();
    });
    return () => {
      disposed = true;
      generation.current++;
      void subscription.then((off) => off?.());
    };
  }, [ready, refresh]);

  const first = files[0];
  if (!first) return null;
  return <Preview key={first.id} file={first} remaining={files.length - 1} done={() => {
    generation.current++;
    setFiles((current) => current.filter((item) => item.id !== first.id));
    void refresh();
  }} />;
}

function Preview({ file, remaining, done }: {
  file: FinderPdf;
  remaining: number;
  done: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState("");
  const [view, setView] = useState<"loading" | "pdf" | "away">("loading");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const space = useAppStore((s) => s.spaces.find((item) => item.id === s.activeSpaceId));
  const folder = useAppStore((s) => dirname(s.page?.path ?? ""));
  const destination = [space?.name, folder].filter(Boolean).join(" / ");

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | undefined;
    void finderPdf.read(file.id).then((bytes) => {
      if (disposed) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setUrl(objectUrl);
    }).catch(async (err) => {
      const payload = await isIpcError(err);
      if (!disposed) setError(payload?.message || t("无法预览 PDF"));
    });
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.id, t]);

  const close = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await finderPdf.close(file.id);
      done();
    } catch (err) {
      setError((await isIpcError(err))?.message || t("无法关闭预览"));
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (busy || view !== "pdf") return;
    setError("");
    setBusy(true);
    try {
      const store = useAppStore.getState();
      if (!space) {
        const path = await pickFolder(t("选择已有笔记文件夹"));
        if (path) await store.addExistingSpaceFromFolder(path);
        return;
      }
      await store.flushSave();
      const current = useAppStore.getState();
      if (current.activeSpaceId !== space.id || current.page?.dirty ||
          dirname(current.page?.path ?? "") !== folder) {
        setError(t("请先保存当前页面，确认导入位置后重试"));
        return;
      }
      const page = await finderPdf.importPage(file.id, space.id, folder || null);
      done();
      if (useAppStore.getState().activeSpaceId === space.id) {
        await store.refreshTree();
        await store.openPage(page.path, { ifCurrent: () => useAppStore.getState().activeSpaceId === space.id });
      }
      store.toast(page.warning ? t("已保留 PDF 原件，未能提取正文") : t("已导入为页面：{title}", { title: page.title }),
        page.warning ? "info" : "success");
    } catch (err) {
      setError((await isIpcError(err))?.message || t("导入失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="finder-pdf" aria-labelledby="finder-pdf-name"
      onCancel={(event) => { event.preventDefault(); void close(); }}>
      <header data-tauri-drag-region>
        <FileText size={18} aria-hidden />
        <strong id="finder-pdf-name" title={file.name}>{file.name}</strong>
        <span>{t("只读预览")}</span>
        {remaining > 0 && <span>{t("还有 {n} 份", { n: remaining })}</span>}
        <button ref={dismiss} className="icon-btn" disabled={busy} aria-label={t("关闭")} onClick={close}><X size={17} /></button>
      </header>
      <div className="finder-pdf-view">
        {view === "loading" && <span role="status">{error || t("正在打开…")}</span>}
        {view === "away" && <button className="btn" onClick={() => setView("loading")}>{t("返回 PDF 原件")}</button>}
        {/* WebKit renders PDFs in a child frame. An embed would navigate the app on a link click. */}
        {url && view !== "away" && <iframe src={url} title={file.name} referrerPolicy="no-referrer"
          onLoad={({ currentTarget }) => {
            const doc = currentTarget.contentDocument;
            if (doc?.URL === "about:blank") return;
            if (doc?.contentType !== "application/pdf" || doc.URL.split("#")[0] !== url) {
              setView("away");
              return;
            }
            doc.addEventListener("keydown", (event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                dismiss.current?.click();
              }
            });
            setView("pdf");
          }} />}
      </div>
      <footer>
        {error && url ? <span role="alert">{error}</span> : url && (
          <span title={destination}><FolderOpen size={15} aria-hidden />
            {space ? t("导入到 {destination}", { destination }) : t("选择空间后即可导入")}
          </span>
        )}
        <button className="btn btn-ghost" disabled={busy} onClick={close}>
          {remaining ? t("跳过此文件") : t("关闭")}
        </button>
        {url && <button className="btn btn-primary" disabled={busy || view !== "pdf"} onClick={confirm}>
          <FilePlus2 size={15} aria-hidden />
          {space ? t(busy ? "正在导入…" : "导入为页面") : t("选用已有文件夹")}
        </button>}
      </footer>
    </dialog>
  );
}
