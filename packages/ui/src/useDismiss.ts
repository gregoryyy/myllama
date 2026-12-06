// Closes a popover on outside pointerdown (and optionally Escape) while it is open.
import { useEffect, useRef, type RefObject } from "react";

export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
  opts: { escape?: boolean; ignoreSelector?: string } = {},
) {
  const close = useRef(onClose);
  close.current = onClose;
  const { escape: closeOnEscape = false, ignoreSelector } = opts;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t)) return;
      if (ignoreSelector && t.closest(ignoreSelector)) return;
      close.current();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("pointerdown", onDown);
    if (closeOnEscape) document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      if (closeOnEscape) document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, closeOnEscape, ignoreSelector]);
}
