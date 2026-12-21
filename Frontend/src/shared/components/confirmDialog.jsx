import { createRoot } from "react-dom/client";

/**
 * In-app replacement for window.confirm: `if (await confirmDialog({ message })) …`. A native confirm/alert blocks the page
 * (the app, its sockets and timers stop until it is closed) and cannot be styled or translated consistently.
 * Callers pass already-translated text. Resolves true on confirm, false on cancel, Escape or a click outside.
 */
export const confirmDialog = ({ title = "", message = "", confirmLabel = "OK", cancelLabel = "Cancel", danger = false } = {}) =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const close = (answer) => {
      document.removeEventListener("keydown", onKey);
      root.unmount();
      host.remove();
      resolve(answer);
    };
    const onKey = (e) => { if (e.key === "Escape") close(false); };
    document.addEventListener("keydown", onKey);
    root.render(
      <div className="fixed inset-0 z-[1000] bg-black/40 flex items-center justify-center p-4" onClick={() => close(false)}>
        <div role="alertdialog" aria-modal="true" className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
          {title && <h3 className="text-base font-bold text-slate-900">{title}</h3>}
          {message && <p className="text-sm text-slate-600 leading-relaxed">{message}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => close(false)} className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              {cancelLabel}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => close(true)}
              className={`px-4 py-2 rounded-lg text-sm font-bold text-white ${danger ? "bg-red-600 hover:bg-red-700" : "bg-[#1F7A63] hover:bg-[#186350]"}`}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    );
  });

export default confirmDialog;
