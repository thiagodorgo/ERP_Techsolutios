import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/** Janela em paisagem da volta: foco preso na janela e devolvido a quem a abriu. */
export function RollbackDialog({ title, busy = false, onClose, footer, children }: {
  title: string; busy?: boolean; onClose: () => void; footer: ReactNode; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLElement>("[data-foco-inicial]")?.focus();
    return () => {
      element?.close();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} className="legacy-rollback__dialog" aria-labelledby="rollback-window-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <header>
        <h2 id="rollback-window-title">{title}</h2>
        <button type="button" className="pat-btn" aria-label="Fechar janela" disabled={busy} onClick={onClose}><X size={16} /></button>
      </header>
      <div className="legacy-rollback__dialog-body">{children}</div>
      <footer>{footer}</footer>
    </dialog>
  );
}
