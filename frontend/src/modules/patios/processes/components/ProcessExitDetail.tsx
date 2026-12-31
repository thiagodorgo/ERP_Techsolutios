import { CheckCircle2, Printer } from "lucide-react";

import { Button } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import type { ProcessExitAct } from "../processes.types";

// B-LEG-M01-01 (fatia 01c) — o ato de saída que o servidor acabou de devolver (201), mostrado na ficha logo depois de
// registrar. Não há GET do ato (pendência registrada): fora da sessão, a fila (Outros destinos / Ordens judiciais) é que
// mostra a saída. O débito é o texto que o SERVIDOR devolveu em `debtOpenAmount`, só formatado (E-01C-06): a tela não soma,
// não recalcula e não quita.

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ProcessExitDetail({ act, currency = "BRL", onClose, onOpenTerm }: { readonly act: ProcessExitAct; readonly currency?: string; readonly onClose?: () => void; readonly onOpenTerm?: () => void }) {
  const judicial = act.kind === "JUDICIAL";
  const documentText = act.document
    ? `${act.document.fileName ?? "Arquivo sem nome"} · ${act.document.documentType === "mandado" ? "Mandado" : "Ofício"} · Guardado em ${formatDateTime(act.document.uploadedAt)}${act.document.uploadedByName ? ` · por ${act.document.uploadedByName}` : ""}`
    : null;
  const debtRow: [string, string][] = act.debtHidden ? [] : [["Débito na saída", act.debtOpenAmount === null ? "—" : `${formatMoney(act.debtOpenAmount, currency)} · em aberto`]];
  const rows: [string, string][] = judicial
    ? [
        ["Tipo", "Saída por ordem judicial"],
        ["Processo judicial", act.courtCaseNumber ?? "—"],
        ["Vara", act.courtName ?? "—"],
        ["Oficial de justiça", act.officerName ?? "—"],
        ["Documento da ordem", act.orderReference ?? "—"],
        ["Mandado", documentText ?? (act.orderDocumentId ? "Anexado" : "Sem mandado anexado (antes da regra)")],
        ["Saída", formatDateTime(act.exitAt)],
        ...debtRow,
      ]
    : [
        ["Tipo", "Saída para outro destino"],
        ["Destino", act.destinationLabel],
        ["Saída", formatDateTime(act.exitAt)],
        ["Motivo", act.reason ?? "—"],
        ...(documentText ? ([["Documento", documentText]] as [string, string][]) : []),
        ...(act.debtOpenAmount === null ? [] : debtRow),
      ];
  return (
    <section className="pat-banner" role="status" aria-label="Saída registrada" data-saida-registrada={act.kind}>
      <CheckCircle2 size={16} aria-hidden="true" />
      <div style={{ display: "grid", gap: 6, flex: 1 }}>
        <b>Saída registrada.</b>
        <dl style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "4px 14px", margin: 0 }}>
          {rows.map(([label, value]) => (
            <div key={label} style={{ display: "contents" }}>
              <dt>{label}</dt>
              <dd style={{ margin: 0 }} data-campo-saida={label}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {judicial && onOpenTerm ? (
          <div>
            <Button type="button" size="sm" onClick={onOpenTerm}>
              <Printer size={14} aria-hidden /> Imprimir termo de liberação
            </Button>
          </div>
        ) : null}
      </div>
      {onClose ? (
        <button type="button" className="ui-button ui-button--ghost" onClick={onClose} aria-label="Fechar o aviso da saída">
          Fechar
        </button>
      ) : null}
    </section>
  );
}
