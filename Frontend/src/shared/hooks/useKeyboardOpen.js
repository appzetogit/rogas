import { useEffect, useState } from "react";

const isTextField = (el) => {
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea") return true;
  if (tag !== "input") return false;
  const type = (el.getAttribute("type") || "text").toLowerCase();
  return !["checkbox", "radio", "button", "submit", "file", "range", "color", "image", "reset", "date", "time", "datetime-local", "month", "week"].includes(type);
};

const isTouchDevice = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(pointer: coarse)")?.matches || "ontouchstart" in window || navigator.maxTouchPoints > 0);

const viewportHeight = () => window.visualViewport?.height || window.innerHeight;

/**
 * True while the on-screen keyboard is (most likely) open. Used to hide fixed bottom navigation bars, which would
 * otherwise float above the keyboard and cover the form.
 *
 * Mobile browsers and app WebViews report the keyboard differently: Chrome shrinks only the visual viewport, while an
 * Android WebView (adjustResize) shrinks the whole window, so visualViewport.height and innerHeight drop together. The
 * height is therefore compared with the tallest height seen while no field was focused, and on touch devices a focused
 * text field counts as "keyboard open" until the screen grows back (keyboard dismissed with the system Back key).
 */
export default function useKeyboardOpen() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const touch = isTouchDevice();
    let baseline = viewportHeight();
    let shrankSinceFocus = false;
    let timer = null;

    const evaluate = () => {
      const h = viewportHeight();
      const focused = isTextField(document.activeElement);
      if (!focused && h > baseline * 0.9) baseline = h; // keyboard closed: remember the full height (also after rotation)
      if (!focused && Math.abs(h - baseline) > baseline * 0.5) baseline = h;
      const shrunk = h < baseline * 0.8;
      if (focused && shrunk) shrankSinceFocus = true;
      if (!focused) {
        shrankSinceFocus = false;
        setOpen(shrunk);
        return;
      }
      // Focused field: open, unless the keyboard was shown and then dismissed while the field kept focus.
      setOpen(shrunk || (touch && !shrankSinceFocus));
    };
    const schedule = (delay) => {
      clearTimeout(timer);
      timer = setTimeout(evaluate, delay);
    };
    const onFocusIn = (e) => {
      if (!isTextField(e.target)) return;
      shrankSinceFocus = false;
      if (touch) setOpen(true); // hide the bar before the keyboard animates in
      schedule(150);
    };
    const onFocusOut = () => schedule(150);
    const onResize = () => schedule(50);

    window.addEventListener("focusin", onFocusIn);
    window.addEventListener("focusout", onFocusOut);
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, []);

  return open;
}
