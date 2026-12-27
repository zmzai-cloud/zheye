import { ArrowRight, Check, Compass, FolderOpen, X } from "lucide-react";
import { ipc } from "../lib/ipc";
import { useT } from "../lib/i18n";
import { canUseAi, useAppStore } from "../store/app";

export function TravelGuide() {
  const t = useT();
  const guide = useAppStore((s) => s.prefs.guide);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const page = useAppStore((s) => s.page);
  const hasList = useAppStore((s) => s.tree.some((item) => item.path === "出行清单.md"));
  const aiOpen = useAppStore((s) => s.aiOpen);
  const canAsk = useAppStore(canUseAi);
  const focus = useAppStore((s) => s.focusMode);
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  const openPage = useAppStore((s) => s.openPage);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const toast = useAppStore((s) => s.toast);
  if (!guide?.step || guide.spaceId !== spaceId || !page || focus) return null;

  const onList = page.path === "出行清单.md";
  const checked = onList && /^\s*[-*+] \[x\]/im.test(page.content);
  const step = guide.step;
  const go = (next: number) => updatePrefs({ guide: { ...guide, step: next } });
  const finish = () => {
    go(0);
    toast(t("随时可在「外观与设置」中重新开始新手引导"), "info");
  };
  const showFile = () => {
    void ipc.vaultReveal(spaceId, page.path).catch(() => toast(t("暂时无法显示文件"), "error"));
  };
  const showList = async () => {
    if (hasList && !onList) await openPage("出行清单.md");
    const current = useAppStore.getState();
    if (current.activeSpaceId !== spaceId || current.prefs.guide?.step !== step) return;
    if (hasList && current.page?.path !== "出行清单.md") return;
    go(hasList ? 2 : 3);
  };

  let title = "从西湖开始，认识折页";
  let hint = "这些示例笔记保存在本机。直接编辑即可自动保存，无需登录或配置 AI。";
  let action = hasList ? "打开出行清单" : "试试 AI";
  let advance: () => void = showList;
  if (step === 2) {
    title = checked ? "清单已更新" : "试着勾选一件行李";
    hint = checked ? "折页会自动保存。再点一次复选框，就能取消勾选。" : "点击清单里的方框，或按回车添加自己的物品。";
    if (!hasList) {
      title = "写下自己的旅行计划";
      hint = "在正文中输入 / 可以插入待办清单。";
    }
    action = onList || !hasList ? "下一步" : "回到清单";
    advance = onList || !hasList ? () => go(3) : showList;
  } else if (step === 3) {
    title = "把几篇手记串成一条路线";
    hint = aiOpen ? "选择杭州半日游问题试一试，点回答中的编号回到原文。" : "打开「问这个空间」，可以根据手记规划半日游。";
    if (!canAsk) hint = aiOpen ? "可以免登录连接本地模型，也可以先完成引导，继续写笔记。" : "想试试 AI？打开问答，连接本地模型就能根据手记规划路线。";
    action = aiOpen ? "完成引导" : "打开问答";
    advance = aiOpen ? finish : () => toggleAi(true);
  }

  return (
    <section className="travel-guide" aria-label={t("新手引导")}>
      <span className="guide-progress"><Compass size={16} aria-hidden />{step} / 3</span>
      <div className="guide-copy" aria-live="polite">
        <strong>{t(title)}</strong>
        <span>{t(hint)}</span>
      </div>
      {step === 1 && (
        <button type="button" className="guide-folder" onClick={showFile} title={t("显示当前文件的位置")} aria-label={t("显示当前文件的位置")}>
          <FolderOpen size={15} />
        </button>
      )}
      <button type="button" className="guide-next" onClick={advance}>
        {t(action)}{step === 3 && aiOpen ? <Check size={14} aria-hidden /> : <ArrowRight size={14} aria-hidden />}
      </button>
      <button type="button" className="guide-close" aria-label={t("跳过引导")} title={t("跳过引导")} onClick={finish}><X size={15} /></button>
    </section>
  );
}
