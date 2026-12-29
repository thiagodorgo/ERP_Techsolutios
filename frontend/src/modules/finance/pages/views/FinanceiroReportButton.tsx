import { FileSpreadsheet } from "lucide-react";

import type { ReportLink } from "../financeiro.report-link";

/** Ação de cabeçalho das três visões: abre o relatório com os filtros da aba; a exportação fica lá. */
export function FinanceiroReportButton({ link, onOpen }: { readonly link: ReportLink; readonly onOpen: (href: string) => void }) {
  const href = "href" in link ? link.href : null;
  return (
    <button type="button" className="pat-btn" disabled={!href} title={"blocked" in link ? link.blocked : "Abrir o relatório com os filtros desta aba, para exportar"} onClick={() => { if (href) onOpen(href); }}>
      <FileSpreadsheet size={15} aria-hidden="true" />
      Relatório e exportação
    </button>
  );
}
