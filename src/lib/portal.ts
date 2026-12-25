/**
 * Mount floating controls inside the nearest modal so the dialog's focus trap,
 * keyboard order and stacking stay together. Native dialogs are included too.
 */
export function overlayHost(element: Element | null): HTMLElement {
  return (
    element?.closest<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]') ??
    document.body
  );
}
