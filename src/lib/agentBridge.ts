import { applyAgentWrite, getEditorMarkdown } from "./editorBridge";
import { sha256Hex } from "./hash";
import { ipc, isIpcError } from "./ipc";
import type { AgentRequestPayload } from "./types";
import { useAppStore } from "../store/app";

const RPC_UNAUTHORIZED = -32001;
const RPC_CONFLICT = -32010;
const RPC_NOT_FOUND = -32011;
const RPC_INVALID_PATH = -32012;
const RPC_VALIDATION = -32013;
const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INTERNAL = -32015;

function rpcErrorFromIpc(payload: { code?: string; message?: string; currentHash?: string } | null) {
  const map: Record<string, number> = {
    CONFLICT: RPC_CONFLICT,
    NOT_FOUND: RPC_NOT_FOUND,
    INVALID_PATH: RPC_INVALID_PATH,
    VALIDATION: RPC_VALIDATION,
    INVALID_NAME: RPC_VALIDATION,
    UNAUTHENTICATED: -32002,
  };
  return {
    code: map[payload?.code ?? ""] ?? RPC_INTERNAL,
    message: payload?.message ?? "agent IPC 请求失败",
    data: payload?.currentHash
      ? { kind: "CONFLICT", currentHash: payload.currentHash }
      : null,
  };
}

async function documentIdFor(spaceId: string, path: string): Promise<string | null> {
  try {
    const ids = await ipc.vaultPageIds(spaceId);
    return ids[path] ?? null;
  } catch {
    return null;
  }
}

async function liveOpenPage(spaceId: string, path: string) {
  const page = useAppStore.getState().page;
  if (!page || page.path !== path) return null;
  const content = getEditorMarkdown() ?? page.content;
  return {
    spaceId,
    path,
    content,
    hash: await sha256Hex(content),
    dirty: page.dirty,
    documentId: await documentIdFor(spaceId, path),
  };
}

/** Handle one request forwarded from the Rust agent IPC server. */
export async function handleAgentRequest(payload: AgentRequestPayload): Promise<void> {
  const { requestId, method } = payload;
  const params = (payload.params ?? {}) as Record<string, unknown>;
  const store = useAppStore.getState();
  const respond = (result: unknown, error: { code: number; message: string; data?: unknown } | null = null) =>
    ipc.agentRespond(requestId, result, error).catch(() => false);
  try {
    if (method === "getOpenPage") {
      const spaceId = store.activeSpaceId;
      const page = store.page;
      if (!spaceId || !page) {
        await respond(null);
        return;
      }
      await respond(await liveOpenPage(spaceId, page.path));
      return;
    }

    if (method === "readPage") {
      const spaceId =
        typeof params.spaceId === "string" && params.spaceId
          ? params.spaceId
          : store.activeSpaceId;
      const path = typeof params.path === "string" ? params.path : "";
      if (!spaceId || !path) {
        await respond(null, { code: RPC_VALIDATION, message: "缺少 spaceId 或 path" });
        return;
      }
      if (spaceId === store.activeSpaceId && store.page?.path === path) {
        await respond(await liveOpenPage(spaceId, path));
        return;
      }
      const disk = await ipc.vaultRead(spaceId, path);
      await respond({
        spaceId,
        path: disk.path,
        content: disk.content,
        hash: disk.hash,
        dirty: false,
        documentId: await documentIdFor(spaceId, disk.path),
      });
      return;
    }

    if (method === "writePage") {
      const spaceId =
        typeof params.spaceId === "string" && params.spaceId
          ? params.spaceId
          : store.activeSpaceId;
      const path = typeof params.path === "string" ? params.path : "";
      const content = typeof params.content === "string" ? params.content : "";
      const mode = params.mode === "append" ? "append" : "overwrite";
      const expectedHash =
        typeof params.expectedHash === "string" && params.expectedHash
          ? params.expectedHash
          : null;
      if (!spaceId || !path) {
        await respond(null, { code: RPC_VALIDATION, message: "缺少 spaceId 或 path" });
        return;
      }

      if (spaceId === store.activeSpaceId && store.page?.path === path) {
        const currentContent = getEditorMarkdown() ?? store.page.content;
        const currentHash = await sha256Hex(currentContent);
        if (expectedHash && expectedHash !== currentHash) {
          await respond(null, {
            code: RPC_CONFLICT,
            message: "页面已被修改（hash 不一致）",
            data: { kind: "CONFLICT", currentHash, path },
          });
          return;
        }
        if (!applyAgentWrite(content, mode)) {
          await respond(null, {
            code: RPC_INTERNAL,
            message: "无法应用到编辑器（请退出源码模式后重试）",
          });
          return;
        }
        const nextContent = getEditorMarkdown() ?? content;
        const hash = await sha256Hex(nextContent);
        await useAppStore.getState().flushSave();
        await respond({ spaceId, path, hash, undoable: true, dirty: false });
        return;
      }

      if (mode === "append") {
        const disk = await ipc.vaultRead(spaceId, path);
        if (expectedHash && expectedHash !== disk.hash) {
          await respond(null, {
            code: RPC_CONFLICT,
            message: "页面已被修改（hash 不一致）",
            data: { kind: "CONFLICT", currentHash: disk.hash, path },
          });
          return;
        }
        const separator = disk.content.endsWith("\n")
          ? disk.content.endsWith("\n\n")
            ? ""
            : "\n"
          : "\n\n";
        const written = await ipc.vaultWrite(
          spaceId,
          path,
          `${disk.content}${separator}${content}`,
          disk.hash,
        );
        void useAppStore.getState().refreshTree();
        await respond({
          spaceId,
          path: written.path,
          hash: written.hash,
          undoable: false,
          dirty: false,
        });
        return;
      }

      let existingHash: string | null = null;
      try {
        const disk = await ipc.vaultRead(spaceId, path);
        existingHash = disk.hash;
      } catch {
        existingHash = null;
      }
      if (expectedHash && existingHash !== expectedHash) {
        await respond(null, {
          code: RPC_CONFLICT,
          message: "页面已被修改（hash 不一致）",
          data: { kind: "CONFLICT", currentHash: existingHash, path },
        });
        return;
      }
      const written = await ipc.vaultWrite(spaceId, path, content, existingHash);
      void useAppStore.getState().refreshTree();
      await respond({
        spaceId,
        path: written.path,
        hash: written.hash,
        undoable: false,
        dirty: false,
      });
      return;
    }

    await respond(null, {
      code: RPC_METHOD_NOT_FOUND,
      message: `前端不处理的方法：${method}`,
    });
  } catch (error) {
    const payload = await isIpcError(error);
    await respond(null, rpcErrorFromIpc(payload));
  }
}

export const AGENT_RPC_CODES = {
  UNAUTHORIZED: RPC_UNAUTHORIZED,
  CONFLICT: RPC_CONFLICT,
  NOT_FOUND: RPC_NOT_FOUND,
  INVALID_PATH: RPC_INVALID_PATH,
  VALIDATION: RPC_VALIDATION,
  INTERNAL: RPC_INTERNAL,
};
