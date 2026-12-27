import { lazy, Suspense, useEffect, useState } from "react";
import { Cloud, LibraryBig } from "lucide-react";
import { getEditorSelection } from "../lib/editorBridge";
import { displayName } from "../lib/markdown";
import type { AskSource } from "../lib/types";
import { useAppStore } from "../store/app";
import "./MemorySource.css";

const Browser = lazy(() => import("./MemoryBrowser"));
export type MemoryIntent = {
  kind?: "memory" | "library";
  query?: string;
  source?: AskSource;
  related?: boolean;
};
const events = new EventTarget();
export function openMemoryBrowser(intent: MemoryIntent) {
  events.dispatchEvent(new CustomEvent("open", { detail: intent }));
}

export function openMemorySource(source: AskSource) {
  openMemoryBrowser({ source, kind: source.kind });
}

export function MemoryEntry({ standalone = false }: { standalone?: boolean }) {
  const loggedIn = useAppStore(s => s.auth?.loggedIn);
  const path = useAppStore(s => s.page?.path);
  if (!loggedIn || !path) return null;
  const entry = <div className="memory-entry">
    <button type="button" className="memory-launch" onClick={() => {
      const selection = getEditorSelection()?.text.trim();
      openMemoryBrowser({ related: true, query: selection?.slice(0, 500) || displayName(path) });
    }}><Cloud size={14} />相关记忆</button>
    <button type="button" className="memory-launch" onClick={() => openMemoryBrowser({ kind: "library" })}>
      <LibraryBig size={13} />云端资料库
    </button>
  </div>;
  return standalone ? <footer className="page-footer">{entry}</footer> : entry;
}

export function MemoryLayer() {
  const spaceId = useAppStore(s => s.activeSpaceId);
  const path = useAppStore(s => s.page?.path);
  const auth = useAppStore(s => s.auth);
  const [session, setSession] = useState<{
    intent: MemoryIntent; auth: typeof auth; spaceId: typeof spaceId; path: typeof path;
  } | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const app = useAppStore.getState();
      if (!app.auth?.loggedIn) {
        app.setSettingsOpen(true, "sync");
        return;
      }
      setSession({ intent: (event as CustomEvent<MemoryIntent>).detail,
        auth: app.auth, spaceId: app.activeSpaceId, path: app.page?.path });
    };
    events.addEventListener("open", show);
    return () => events.removeEventListener("open", show);
  }, []);
  useEffect(() => { setSession(null); }, [spaceId, path, auth]);
  if (!spaceId || !auth?.loggedIn || !session || session.auth !== auth ||
      session.spaceId !== spaceId || session.path !== path) return null;
  return <Suspense fallback={null}>
    <Browser intent={session.intent} spaceId={spaceId} path={path} close={() => setSession(null)} />
  </Suspense>;
}
