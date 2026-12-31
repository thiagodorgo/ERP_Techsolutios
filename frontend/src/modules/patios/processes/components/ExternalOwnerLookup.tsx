import { useEffect, useState } from "react";

import { DenseTable, type DenseColumn, type DenseListSort } from "../../../../components/dense-list";
import { StatePanel, StaleDataBanner } from "../../../../components/patterns";
import { Alert, Button, Modal } from "../../../../components/ui";
import type { OwnerLookupApplication, OwnerLookupCall, OwnerLookupResult, ProcessesApiContext } from "../processes.types";
import { useExternalOwnerLookup, type OwnerLookupNotice, type OwnerQuotaLoad } from "../useExternalOwnerLookup";

// B-LEG-M08-10b (10b2) — "Buscar na base externa" no cartão Pessoas do processo (página e janela do veículo, o mesmo
// componente). Referência: lote "Consulta externa no dossiê" (uma opção). Regras: a ação só existe sem proprietário;
// consulta PAGA só sai com confirmação, mostrando saldo e teto; nada de custo, moeda nem documento completo.

type Props = {
  readonly context: ProcessesApiContext;
  readonly processId: string;
  readonly plate: string | null | undefined;
  readonly hasOwner: boolean;
  readonly peopleStale: boolean;
  readonly onApplied: () => void;
};

const SAO_PAULO = "America/Sao_Paulo";
const dateTime = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

const APPLICATION_LABELS: Record<OwnerLookupApplication, string> = {
  OWNER_CREATED: "Proprietário cadastrado e registrado",
  OWNER_LINKED: "Proprietário já cadastrado registrado",
  CONTACTS_MERGED: "Contatos acrescentados",
  SUGGESTION_MISMATCH: "Outra pessoa na base; nada foi alterado",
  SUGGESTION_UNCONFIRMED: "Identidade não confirmada; nada foi alterado",
  NOT_APPLIED: "Resultado não aplicado",
};

function resultLabel(call: Pick<OwnerLookupCall, "status" | "application">): string {
  if (call.status === "FAILED") return "Falhou";
  if (call.status === "NOT_FOUND") return "Não encontrado";
  return call.application ? APPLICATION_LABELS[call.application] : "Encontrado";
}

/** Por que o botão está desligado, quando está. `null` = pode pedir a confirmação. */
function blockReason(plate: string | null | undefined, quotaLoad: OwnerQuotaLoad, peopleStale: boolean): string | null {
  if (peopleStale) return "Os dados das pessoas estão desatualizados. Atualize antes de buscar.";
  if (!plate) return "Sem placa informada: não há o que consultar.";
  if (quotaLoad.status === "loading") return "Lendo seu saldo de consultas…";
  if (quotaLoad.status === "error") return "Não foi possível ler seu saldo de consultas.";
  const { availability, dailyLimit, resetsAt } = quotaLoad.quota;
  if (availability === "PROVIDER_UNAVAILABLE") return "Consulta indisponível: a base externa ainda não está ligada. Registre o proprietário à mão.";
  if (availability === "NO_DAILY_LIMIT") return "A consulta externa não está habilitada para você. Um administrador define o teto em Configurações.";
  if (availability === "LIMIT_REACHED") return `Você usou as ${dailyLimit ?? ""} consultas de hoje.${resetsAt ? ` O saldo renova em ${dateTime(resetsAt)}.` : ""}`;
  return null;
}

function quotaText(quotaLoad: OwnerQuotaLoad): string | null {
  if (quotaLoad.status !== "ready") return null;
  const { dailyLimit, remainingToday } = quotaLoad.quota;
  return dailyLimit === null || remainingToday === null ? null : `Restam ${remainingToday} de ${dailyLimit} consultas hoje.`;
}

export function ExternalOwnerLookup({ context, processId, plate, hasOwner, peopleStale, onApplied }: Props) {
  const lookup = useExternalOwnerLookup(context, processId, !hasOwner, onApplied);
  const [plateToConfirm, setPlateToConfirm] = useState<string | null>(null);
  useEffect(() => { setPlateToConfirm(null); }, [hasOwner, plate]);
  const block = blockReason(plate, lookup.quotaLoad, peopleStale);
  const quota = quotaText(lookup.quotaLoad);
  const denied = lookup.state === "sem_acesso";

  if (denied) return <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar a base externa para este processo." />;

  return <section className="page-stack" aria-label="Consulta externa do proprietário">
    {!hasOwner ? <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-8)", alignItems: "center" }}>
        <Button type="button" variant="secondary" disabled={block !== null || lookup.consulting} onClick={() => setPlateToConfirm(plate ?? null)}>{lookup.consulting ? "Consultando…" : "Buscar na base externa"}</Button>
        {quota && block === null ? <span>{quota}</span> : null}
        {lookup.quotaLoad.status === "error" ? <Button type="button" variant="ghost" onClick={lookup.reload}>Tentar novamente</Button> : null}
      </div>
      {block ? <p role="note">{block}</p> : null}
    </div> : null}

    {lookup.notice ? <Notice notice={lookup.notice} /> : null}

    <div>
      <h4>Consultas externas deste processo</h4>
      {lookup.stale ? <StaleDataBanner lastUpdatedAt={lookup.lastUpdatedAt} onRetry={lookup.reload} /> : null}
      {lookup.state === "carregando" ? <p role="status">Carregando consultas…</p> : null}
      {lookup.state === "erro" ? <Alert title="Não foi possível carregar as consultas" tone="warning"><Button type="button" variant="secondary" onClick={lookup.reload}>Tentar novamente</Button></Alert> : null}
      {lookup.state === "pronto" && lookup.items.length === 0 ? <p>Nenhuma consulta externa neste processo.</p> : null}
      {lookup.state === "pronto" && lookup.items.length > 0 ? <History items={lookup.items} hasMore={lookup.hasMore} /> : null}
    </div>

    {plateToConfirm !== null && plateToConfirm === plate && !hasOwner ? <Modal title="Confirmar consulta paga" open size="lg" onClose={() => setPlateToConfirm(null)}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-16)" }}>
        <div>
          <strong>O que acontece</strong>
          <p>O sistema pergunta à base externa quem é o proprietário da placa <strong>{plateToConfirm}</strong>. Se achar, cria ou completa a pessoa e a registra como proprietário, sem apagar nada que já está escrito. A consulta fica registrada com data e quem fez.</p>
        </div>
        <div>
          <strong>Seu saldo</strong>
          <p>Esta é uma consulta paga e gasta 1 das suas consultas de hoje.</p>
          <p>{quota ?? "Saldo indisponível."}</p>
        </div>
      </div>
      <div style={{ display: "flex", gap: "var(--space-8)", justifyContent: "flex-end" }}>
        <Button type="button" variant="secondary" onClick={() => setPlateToConfirm(null)}>Cancelar</Button>
        <Button type="button" disabled={block !== null || lookup.consulting} onClick={() => { setPlateToConfirm(null); void lookup.consult(); }}>Confirmar consulta</Button>
      </div>
    </Modal> : null}
  </section>;
}

function Notice({ notice }: { readonly notice: OwnerLookupNotice }) {
  if (notice.kind === "done") return <DoneNotice result={notice.result} />;
  const text: Record<Exclude<OwnerLookupNotice["kind"], "done">, string> = {
    provider_unavailable: "A base externa não respondeu. Sua consulta de hoje não foi gasta. Nada foi alterado.",
    daily_limit_reached: "Você atingiu o teto de consultas de hoje. Nada foi alterado.",
    daily_limit_not_configured: "A consulta externa não está habilitada para você. Nada foi alterado.",
    plate_required: "O processo não tem uma placa válida para consultar. Nada foi alterado.",
    not_applied: "A consulta foi feita e contada, mas o resultado não foi gravado na ficha. Nada foi alterado.",
    unconfirmed: "Não foi possível confirmar se a consulta foi feita. Confira o histórico antes de tentar de novo.",
    generic: "Não foi possível fazer a consulta. Nada foi alterado.",
  };
  return <div role="alert"><Alert title="Consulta externa" tone="warning">{text[notice.kind]}</Alert></div>;
}

function DoneNotice({ result }: { readonly result: OwnerLookupResult }) {
  const restantes = result.remainingToday === null ? "" : ` Restam ${result.remainingToday} consultas hoje.`;
  if (result.status === "NOT_FOUND") return <div role="status"><Alert title="Proprietário não encontrado" tone="info">A base externa não tem proprietário para esta placa. A consulta ficou registrada.{restantes}</Alert></div>;
  if (result.status === "FAILED") return <div role="alert"><Alert title="A consulta falhou" tone="warning">Nada foi alterado.{restantes}</Alert></div>;
  const applied = result.application === "OWNER_CREATED" || result.application === "OWNER_LINKED" || result.application === "CONTACTS_MERGED";
  return <div role="status"><Alert title={result.application ? APPLICATION_LABELS[result.application] : "Proprietário encontrado"} tone={applied ? "info" : "warning"}>
    {applied ? `Confira os dados antes de notificar.${result.contactsAdded > 0 ? ` Contatos acrescentados: ${result.contactsAdded}.` : ""}` : "A ficha não mudou."}
    {result.suggestion ? <span> A base externa indicou: {result.suggestion.nameMasked ?? "nome não informado"} · documento {result.suggestion.documentMasked ?? "não informado"}.</span> : null}
    {restantes}
  </Alert></div>;
}

const COLUMNS: DenseColumn<OwnerLookupCall>[] = [
  { key: "occurredAt", header: "Quando", sortable: true, sortValue: (item) => item.occurredAt, render: (item) => <span title={dateTime(item.occurredAt)}>{dateTime(item.occurredAt)}</span> },
  { key: "who", header: "Quem", sortable: true, sortValue: (item) => item.performedByName ?? "", render: (item) => <span title={item.performedByName ?? undefined}>{item.performedByName ?? "—"}</span> },
  { key: "result", header: "Resultado", sortable: true, sortValue: (item) => resultLabel(item), render: (item) => <span title={resultLabel(item)}>{resultLabel(item)}</span> },
];

function History({ items, hasMore }: { readonly items: readonly OwnerLookupCall[]; readonly hasMore: boolean }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sort, setSort] = useState<DenseListSort>({ key: "occurredAt", dir: "desc" });
  const rows = [...items].sort((left, right) => {
    const column = COLUMNS.find((entry) => entry.key === sort.key)!;
    const order = String(column.sortValue!(left)).localeCompare(String(column.sortValue!(right)), "pt-BR");
    return sort.dir === "asc" ? order : -order;
  });
  return <>
    <DenseTable
      columns={COLUMNS}
      rows={rows}
      keyForRow={(item) => item.id}
      sort={sort}
      onSort={(key) => setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }))}
      expandedKey={expanded}
      onRowClick={(item) => setExpanded((current) => (current === item.id ? null : item.id))}
      renderDetail={(item) => <div className="pat-ab-detail-content">
        <p>Resultado: {resultLabel(item)}</p>
        <p>Feita por: {item.performedByName ?? "—"} em {dateTime(item.occurredAt)}</p>
        <p>Contatos acrescentados: {item.contactsAdded}</p>
      </div>}
    />
    {hasMore ? <small>Mostrando as consultas mais recentes.</small> : null}
  </>;
}
