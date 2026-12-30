import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

const PAGE_STYLE =
  "@page { size: A4 portrait; margin: 12mm; } .account-statement-print tr { break-inside: avoid; } " +
  "@media print { html, body.dossie-printing { background: white !important; } }";

/** Imprime só a folha recebida: o resto do sistema fica escondido enquanto a janela de impressão está aberta. */
export function FinancePrintPortal({ name, onDone, children, orientation = "portrait" }: {
  readonly name: string;
  readonly onDone: () => void;
  readonly children: ReactNode;
  readonly orientation?: "portrait" | "landscape";
}) {
  useEffect(() => {
    const body = document.body;
    const done = () => {
      body.classList.remove("dossie-printing");
      onDone();
    };
    body.classList.add("dossie-printing");
    window.addEventListener("afterprint", done, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
      body.classList.remove("dossie-printing");
    };
  }, [onDone]);
  return createPortal(
    <div className="dossie-print account-statement-print" data-print={name}>
      <style>{PAGE_STYLE.replace("portrait", orientation)}</style>
      <div className="dossie-print__doc">{children}</div>
    </div>,
    document.body,
  );
}
