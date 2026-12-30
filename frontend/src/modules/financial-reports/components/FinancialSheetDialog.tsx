// A folha na própria página (alternativa acessível à impressão): a mesma tabela que vai para o papel, numa janela em paisagem.
import { Printer } from "lucide-react";
import React, { useEffect, useRef, type KeyboardEvent } from "react";

import { Modal } from "../../../components/ui";
import type { FinancialSheet } from "../financial-report.print";
import { FinancialReportPrint } from "./FinancialReportPrint";

const STYLE = `.ui-modal--lg > .ui-modal__body:has(> .folha-janela) { display: flex; min-height: 0; overflow: hidden; }
.folha-janela { display: flex; flex: 1; flex-direction: column; gap: var(--space-12); min-width: 0; min-height: 0; padding-top: var(--space-12); }
.folha-janela__folha { flex: 0 1 auto; min-height: 90px; overflow: auto; }
.folha-janela__folha .financial-print { font-size: var(--text-xs); }
.folha-janela__acoes { display: flex; flex: none; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-8); }
.folha-janela__acoes .pat-btn { min-height: 44px; }`;

export function FinancialSheetDialog({ sheet, logoUrl, onPrint, onClose }: { readonly sheet: FinancialSheet; readonly logoUrl: string | null; readonly onPrint: () => void; readonly onClose: () => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);

  // O foco entra na janela ao abrir e volta para onde estava ao fechar.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    back.current?.focus?.();
    return () => previous?.focus?.();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !frame.current) return;
    const stops = [...frame.current.querySelectorAll<HTMLElement>("button:not([disabled]), [tabindex='0']")];
    const [first, last] = [stops[0], stops[stops.length - 1]];
    if (document.activeElement !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  return (
    <div ref={frame} onKeyDown={onKeyDown}>
      <style>{STYLE}</style>
      <Modal title="Folha da relação" size="lg" open onClose={onClose}>
        <div className="folha-janela">
          <div className="folha-janela__folha" tabIndex={0} role="region" aria-label={sheet.title}>
            <FinancialReportPrint sheet={sheet} logoUrl={logoUrl} />
          </div>
          <div className="folha-janela__acoes">
            <button ref={back} type="button" className="pat-btn" onClick={onClose}>Voltar</button>
            <button type="button" className="pat-btn pat-btn--primary" onClick={onPrint}><Printer size={14} aria-hidden="true" /> Imprimir folha</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
