import { useEffect } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusable(root: HTMLElement | ShadowRoot): HTMLElement[] {
  const candidates = root.querySelectorAll<HTMLElement>(`${FOCUSABLE},[data-modal-shadow]`);
  return Array.from(candidates).flatMap((element) =>
    element.shadowRoot ? focusable(element.shadowRoot) : [element],
  ).filter((element) => {
    if (element.getAttribute("aria-hidden") === "true" || element.closest("[inert]")) return false;
    // Buttons/inputs can opt out of sequential focus; menus keep focus on their trigger.
    if (element.tabIndex < 0) return false;
    return element.getClientRects().length > 0;
  });
}

function activeModal(): HTMLElement | null {
  const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
  return modals.length ? modals[modals.length - 1] : null;
}

/**
 * Keeps keyboard focus inside the topmost custom dialog, returns it to the
 * control that opened the dialog, and lets Tab cycle inside the dialog.
 * Native <dialog> surfaces (share, image preview, whiteboard) are left to
 * the browser's own modal focus handling.
 */
export function useModalFocus() {
  useEffect(() => {
    let current: HTMLElement | null = null;
    let returnTo: HTMLElement | null =
      document.activeElement instanceof HTMLElement && !document.activeElement.closest('[aria-modal="true"]')
        ? document.activeElement
        : null;

    const trackFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target === document.body) return;
      if (target.closest('[aria-modal="true"], .glass-menu')) return;
      returnTo = target;
    };

    const focusModal = (modal: HTMLElement) => {
      if (!modal.hasAttribute("tabindex")) modal.setAttribute("tabindex", "-1");
      modal.focus({ preventScroll: true });
    };

    const sync = () => {
      const next = activeModal();
      if (next === current) return;
      const previous = current;
      current = next;
      if (!next) {
        if (returnTo?.isConnected && !returnTo.closest("[inert]")) {
          returnTo.focus({ preventScroll: true });
        }
        return;
      }
      // When one dialog hands over to another in the same commit, return to
      // the control from before the first dialog once the second closes.
      if (previous && !previous.isConnected && returnTo && !returnTo.isConnected) returnTo = null;
      if (!next.contains(document.activeElement)) focusModal(next);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !current?.isConnected || current.closest("[hidden]")) return;
      const items = focusable(current);
      if (items.length === 0) {
        event.preventDefault();
        focusModal(current);
        return;
      }
      const focused = event.composedPath()[0];
      const index = focused instanceof HTMLElement ? items.indexOf(focused) : -1;
      const next = event.shiftKey
        ? index <= 0 ? items.length - 1 : index - 1
        : index === -1 || index >= items.length - 1 ? 0 : index + 1;
      event.preventDefault();
      items[next].focus({ preventScroll: true });
    };

    const observer = new MutationObserver((records) => {
      // Editor typing mutates the DOM constantly; only react when a dialog
      // subtree itself is added or removed.
      const related = records.some((record) => {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof Element)) continue;
          if (node.matches('[aria-modal="true"]') || node.querySelector('[aria-modal="true"]')) {
            return true;
          }
        }
        return false;
      });
      if (related) queueMicrotask(sync);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("focusin", trackFocus, true);
    document.addEventListener("keydown", onKeyDown, true);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", trackFocus, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
}
