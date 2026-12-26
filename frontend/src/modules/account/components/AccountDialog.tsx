// B-CONFIGURACOES-USUARIO — a janela das ações de Minhas configurações: o `Modal` da biblioteca em paisagem, com o foco
// dentro ao abrir e Esc para fechar (quando a ação deixa fechar).
import { useEffect, useRef, type ReactNode } from "react";

import { Modal } from "../../../components/ui";

export function AccountDialog({ title, onClose, children }: { readonly title: string; readonly onClose: () => void; readonly children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A cada passo da janela, o foco vai ao primeiro campo marcado.
  useEffect(() => {
    body.current?.querySelector?.<HTMLElement>("[data-foco]")?.focus();
  }, [title]);

  return (
    <Modal title={title} open size="lg" onClose={onClose}>
      <div className="cfg-janela" ref={body}>
        {children}
      </div>
    </Modal>
  );
}
