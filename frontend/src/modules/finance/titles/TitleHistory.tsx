import { History } from "lucide-react";
import { useState } from "react";

import { DetailProp } from "../../../components/patterns";
import { SAO_PAULO_TIME_ZONE } from "../../../lib/sao-paulo-day";
import { useServerRead } from "../useServerRead";
import { formatBRL, getTitleStatusLabel } from "./financial-titles.adapter";
import { getFinancialTitle, getFinancialTitleHistory } from "./financial-titles.service";
import type { FinancialTitle, FinancialTitleHistoryItem, FinancialTitlesApiContext, FinancialTitleStatus } from "./financial-titles.types";

// B-LEG-M04-07 (07b) — o que a lista não traz do título (emissão e descrição) e o histórico de alterações, igual nas três
// aparências, dentro do detalhe. Só consulta o servidor quando a pessoa pede.

const KIND_LABEL: Readonly<Record<string, string>> = { launched: "Lançado", updated: "Alterado", status_changed: "Situação alterada", deleted: "Excluído" };
const FIELD_LABEL: Readonly<Record<string, string>> = {
  amount: "valor",
  dueDate: "vencimento",
  document: "documento",
  accountId: "conta",
  costCenterId: "centro de custo",
  financialCategoryId: "histórico bancário",
  originCategoryId: "origem",
  documentTypeId: "forma prevista",
  partyId: "cadastro da pessoa",
  partyName: "nome da pessoa",
  category: "categoria",
  status: "situação",
  description: "descrição",
};
const STATUSES: readonly string[] = ["open", "scheduled", "partially_paid", "paid", "in_dispute", "cancelled"];

const moment = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO_TIME_ZONE, dateStyle: "short", timeStyle: "short" });
const civilDay = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

function valueText(field: string, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return "vazio";
  if (field === "amount" && typeof value === "number") return formatBRL(value);
  if (field === "dueDate" && typeof value === "string") return civilDay(value);
  if (field === "status" && typeof value === "string" && STATUSES.includes(value)) return getTitleStatusLabel(value as FinancialTitleStatus);
  if ((field === "document" || field === "category") && typeof value === "string") return value;
  return null;
}

/** O que mudou, em linguagem de negócio: identificador nunca aparece, só o nome do campo. */
export function historyChangesText(item: Pick<FinancialTitleHistoryItem, "kind" | "changes">): string {
  if (item.kind !== "updated" && item.kind !== "status_changed") return "";
  const parts = Object.entries(item.changes).flatMap(([field, change]) => {
    const label = FIELD_LABEL[field];
    if (!label) return [];
    const pair = change as { from?: unknown; to?: unknown } | null;
    const from = pair && "from" in pair ? valueText(field, pair.from) : null;
    const to = pair && "to" in pair ? valueText(field, pair.to) : null;
    return [from !== null && to !== null ? `${label}: ${from} → ${to}` : label];
  });
  return parts.join("; ");
}

export function TitleHistory({ title, context, message }: { readonly title: FinancialTitle; readonly context: FinancialTitlesApiContext; readonly message?: string | null }) {
  const [open, setOpen] = useState(false);
  const read = useServerRead(
    `${context.tenantId}|${title.id}`,
    async () => {
      const [detail, history] = await Promise.all([getFinancialTitle(context, title.id), getFinancialTitleHistory(context, title.id)]);
      return { detail, history };
    },
    open,
  );
  return (
    <div className="pat-ab-detail-content">
      {message ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {message}
        </div>
      ) : null}
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
          <History size={14} aria-hidden="true" />
          {open ? "Fechar emissão e histórico" : "Emissão e histórico"}
        </button>
      </div>
      {!open ? null : read.status === "loading" ? (
        <span className="pat-skel" aria-busy="true" aria-label="Carregando o histórico" style={{ display: "block", height: 32 }} />
      ) : read.status === "forbidden" ? (
        <p className="financeiro-bc__unavailable">Seu perfil não inclui o histórico deste título.</p>
      ) : read.status === "error" || !read.data ? (
        <p className="financeiro-bc__unavailable" role="alert">
          Não foi possível carregar o histórico.{" "}
          <button type="button" className="pat-link" onClick={() => void read.refresh()}>
            Tentar novamente
          </button>
        </p>
      ) : (
        <>
          {read.data.detail.issueDate ? <DetailProp label="Emissão">{civilDay(read.data.detail.issueDate)}</DetailProp> : null}
          {read.data.detail.description ? <DetailProp label="Descrição">{read.data.detail.description}</DetailProp> : null}
          {read.data.history.length === 0 ? (
            <p className="financeiro-bc__unavailable">Nenhuma alteração registrada.</p>
          ) : (
            <ul className="sem-patio__linked" aria-label="Histórico do título">
              {read.data.history.map((item) => {
                const changes = historyChangesText(item);
                return (
                  <li key={item.id}>
                    <span>{moment.format(new Date(item.occurredAt))}</span>
                    <b>{`${KIND_LABEL[item.kind] ?? "Alterado"}${changes ? ` · ${changes}` : ""}`}</b>
                    <em>{item.actorName ?? "Sistema"}</em>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
