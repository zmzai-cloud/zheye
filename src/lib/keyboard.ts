interface KeyEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * True while an IME composition is active. Browsers report this through
 * `isComposing` (KeyboardEvent) and/or the legacy keyCode 229; WebKit may
 * only expose one of them, so check both the synthetic and native event.
 */
export function isImeComposing(event: KeyEventLike): boolean {
  return Boolean(
    event.isComposing ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229,
  );
}
