import { AlertTriangle, Ban, CheckCircle2, FileSpreadsheet, FileText, Hourglass, Printer, ReceiptText, Search, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { DetailProp, KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../../components/patterns";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { PeriodFields } from "../../yard-stamps/YardStampsFilters";
import { FISCAL_SITUATION, LISTED_STATUSES, RECIPIENT_LABEL, formatBrl, formatCents, formatDateTime, formatDay, situationOf, type FiscalSituation } from "../fiscal-documents.labels";
import type { FiscalDocument, FiscalDocumentDetail, FiscalDocumentDetailWithCapabilities, FiscalDocumentStatus, FiscalSort } from "../fiscal-documents.types";
import { appliedPeriod, EMPTY_FISCAL_FILTER, FISCAL_SEARCH_MAX, fiscalPeriodProblem, UUID, type FiscalFilter } from "../fiscal-filter";
import { periodText } from "../fiscal-report";
import type { useFiscalDaily } from "../useFiscalDaily";
import type { FiscalDocumentsState } from "../useFiscalDocuments";
import type { FiscalReportActions } from "../useFiscalReport";
import type { NfsePrint } from "../useNfsePrint";
import { FiscalDocumentActions, type FiscalActionsHost, type FiscalNotice } from "./FiscalDocumentActions";
import { NfsePrintAction } from "./NfsePrintAction";

// B-NFSE-TELA (F2) — peças das 3 aparências da tela "Documentos fiscais" (`/finance/documentos-fiscais`), no padrão
// `D-PADRAO-BLOCOS-CLICAVEIS` (referências `nfse-3opcoes.reference.html` e `financeiro-ab.reference.html`; tela-modelo
// `WorkOrdersPage` e a irmã `ChequesPage`): indicadores e blocos que FILTRAM a lista (o filtro aparece no chip e sai
// com um clique), linha de UMA altura sem botão, clique/Enter/Espaço abre o detalhe logo abaixo (um por vez). Só
// composição: os números vêm do resumo do SERVIDOR (nunca somados aqui) e "Parada na prefeitura" é o `isStuck` dele.

export type FiscalDetailState = { readonly loading: boolean; readonly detail: FiscalDocumentDetail | null; readonly failed: boolean };

export type FiscalDocumentsViewModel = FiscalActionsHost & {
  readonly list: FiscalDocumentsState;
  readonly filter: FiscalFilter;
  readonly onFilter: (next: FiscalFilter) => void;
  readonly page: number;
  readonly pageSize: number;
  readonly onPage: (page: number) => void;
  readonly yards: readonly { readonly id: string; readonly name: string }[];
  readonly details: Readonly<Record<string, FiscalDetailState>>;
  readonly onOpen: (document: FiscalDocument) => void;
  readonly onRetry: () => void;
  // F5 — o aviso da página: leva o resultado de uma ação quando a linha já saiu da lista. As ações vêm de `FiscalActionsHost`.
  readonly notice: FiscalNotice | null;
  /** `null` = o perfil não imprime nem exporta relatório: os botões não aparecem. */
  readonly report: FiscalReportActions | null;
  readonly daily: ReturnType<typeof useFiscalDaily>;
  readonly print: NfsePrint;
  /** O servidor só procura pelo nome para quem lê dado pessoal. */
  readonly searchesNames: boolean;
  readonly canOpenProcess: boolean;
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function yardNameOf(model: FiscalDocumentsViewModel, yardId: string): string {
  return model.yards.find((yard) => yard.id === yardId)?.name ?? "—";
}

export function SituationPill({ situation }: { readonly situation: FiscalSituation }) {
  const tone = FISCAL_SITUATION[situation];
  return <StatusPill sm label={tone.label} bg={tone.bg} fg={tone.fg} />;
}

export function FiscalHeader({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const { report } = model;
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title="Documentos fiscais"
      subtitle="As notas fiscais de serviço dos pátios: o que está emitido, o que espera a prefeitura e o que voltou com recusa. A nota é emitida na ficha do processo."
      actions={
        <>
          <Link className="pat-btn" to="/patios/processos?aba=liberados">
            <FileText size={15} aria-hidden="true" />
            Ir aos processos liberados
          </Link>
          {report ? (
            <>
              <button type="button" className="pat-btn" disabled={report.locked} aria-label="Exportar a lista em planilha" onClick={() => void report.start("export")}>
                <FileSpreadsheet size={15} aria-hidden="true" />
                {report.busy === "export" ? "Exportando…" : "Exportar"}
              </button>
              <button type="button" className="pat-btn pat-btn--primary" disabled={report.locked} aria-label="Imprimir o relatório da lista" onClick={() => void report.start("print")}>
                <Printer size={15} aria-hidden="true" />
                {report.busy === "print" ? "Preparando…" : "Imprimir"}
              </button>
            </>
          ) : null}
        </>
      }
    />
  );
}

/** Faixa de desatualizado (§7): o dado anterior fica na tela. */
export function FiscalStates({ model }: { readonly model: FiscalDocumentsViewModel }) {
  return (
    <>
      {model.notice ? (
        <div className={model.notice.tone === "warning" ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--info"} role="status" data-aviso-fiscal="">
          <span style={{ flex: 1 }}>{model.notice.text}</span>
          <button type="button" className="pat-link" onClick={() => model.onNotice(null)}>
            Dispensar
          </button>
        </div>
      ) : null}
      {model.report?.busy === "print" ? (
        <div className="pat-banner pat-banner--info" role="status">
          Preparando impressão…
        </div>
      ) : null}
      {model.report?.error ? (
        <div className="pat-banner pat-banner--error" role="alert" data-relatorio-erro="">
          {model.report.error}
        </div>
      ) : null}
      {model.list.stale ? <StaleDataBanner lastUpdatedAt={model.list.lastUpdatedAt} onRetry={model.onRetry} /> : null}
    </>
  );
}

/** Erro sem dado e acesso não permitido (§7): substituem o corpo da tela. */
export function FiscalBlocking({ model }: { readonly model: FiscalDocumentsViewModel }) {
  if (model.list.forbidden) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não consulta as notas fiscais desta organização. Fale com o administrador da sua organização." />;
  }
  if (model.list.failed) {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar as notas fiscais"
        detail="A consulta ao servidor falhou. Nenhuma nota foi enviada ou alterada. Tente de novo em instantes."
        actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
      />
    );
  }
  return null;
}

export function isBlocking(model: FiscalDocumentsViewModel): boolean {
  return model.list.forbidden || (model.list.failed && !model.list.stale);
}

function KpiSkeleton() {
  return (
    <div className="pat-kpi" aria-hidden="true" data-state="loading">
      <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
      <div className="pat-skel" style={{ width: "70%", height: 22, marginTop: 12 }} />
      <div className="pat-skel" style={{ width: "50%", height: 10, marginTop: 8 }} />
    </div>
  );
}

export function CountSkeleton({ width = 18 }: { readonly width?: number }) {
  return <span className="pat-skel" aria-hidden="true" data-state="loading" style={{ display: "inline-block", width, height: 11, verticalAlign: "middle" }} />;
}

/** Indicadores do SERVIDOR (resumo do recorte da lista). Cada um filtra a lista. */
export function FiscalKpis({ model, columns = 4 }: { readonly model: FiscalDocumentsViewModel; readonly columns?: 4 | 5 }) {
  const currentPage = model.list.loading ? null : model.list.data;
  const summary = currentPage?.filteredSummary ?? null;
  const loading = model.list.loading && summary === null;
  if (loading) {
    return (
      <div className={`pat-kpi-row pat-kpi-row--${columns}`} aria-busy="true">
        {Array.from({ length: columns }).map((_, index) => (
          <KpiSkeleton key={index} />
        ))}
      </div>
    );
  }
  const go = (status: FiscalDocumentStatus | null) => model.onFilter({ ...model.filter, status: model.filter.status === status ? null : status });
  const totalNotes = currentPage?.pagination.totalItems;
  const totalAmount = formatCents(currentPage?.totalAmountCents);
  const count = (status: FiscalDocumentStatus) => summary?.byStatus[status].count;
  const amount = (status: FiscalDocumentStatus) => summary
    ? formatBrl(summary.byStatus[status].totalAmount)
    : "Valor indisponível";
  return (
    <div className={`pat-kpi-row pat-kpi-row--${columns} fiscal-kpis`}>
      <KpiStatCard
        icon={ReceiptText}
        iconColor="var(--color-status-info)"
        iconBg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))"
        value={totalNotes ?? "Indisponível"}
        label="Notas fiscais"
        hint={totalAmount && totalAmount !== "—" ? `${totalAmount} em notas` : "Valor indisponível"}
        pressed={model.filter.status === null}
        onClick={() => model.onFilter({ ...model.filter, status: null })}
        ariaLabel={`Notas fiscais: ${totalNotes ?? "indisponível"} — mostrar todas`}
      />
      <KpiStatCard
        icon={CheckCircle2}
        iconColor="var(--color-status-success)"
        iconBg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))"
        value={count("CONFIRMED") ?? "Indisponível"}
        label="Emitidas"
        hint={`${amount("CONFIRMED")} · confirmadas pela prefeitura`}
        pressed={model.filter.status === "CONFIRMED"}
        onClick={() => go("CONFIRMED")}
        ariaLabel={`Emitidas: ${count("CONFIRMED") ?? "indisponível"} — filtrar a lista`}
      />
      <KpiStatCard
        icon={Hourglass}
        iconColor="var(--color-status-service)"
        iconBg="color-mix(in srgb, var(--color-status-service) 12%, var(--surface-panel))"
        value={count("PROCESSING") ?? "Indisponível"}
        label="Em processamento"
        hint={summary ? `${amount("PROCESSING")} · ${plural(summary.stuck, "parada", "paradas")} na prefeitura há 2 dias ou mais` : "Não foi possível carregar"}
        tag={summary && summary.stuck > 0 ? { label: "trava o cálculo do pátio", bg: "color-mix(in srgb, var(--color-status-service) 12%, var(--surface-panel))", fg: "var(--color-status-service)" } : undefined}
        border={summary && summary.stuck > 0 ? "color-mix(in srgb, var(--color-status-service) 40%, var(--surface-panel))" : undefined}
        pressed={model.filter.status === "PROCESSING"}
        onClick={() => go("PROCESSING")}
        ariaLabel={`Em processamento: ${count("PROCESSING") ?? "indisponível"}, ${summary?.stuck ?? "quantidade indisponível"} paradas — filtrar a lista`}
      />
      {columns === 5 ? (
        <KpiStatCard
          icon={Ban}
          iconColor="var(--color-status-audit)"
          iconBg="var(--color-neutral-50)"
          value={count("CANCELLED") ?? "Indisponível"}
          label="Canceladas"
          hint={`${amount("CANCELLED")} · cancelamento confirmado`}
          pressed={model.filter.status === "CANCELLED"}
          onClick={() => go("CANCELLED")}
          ariaLabel={`Canceladas: ${count("CANCELLED") ?? "indisponível"} — filtrar a lista`}
        />
      ) : null}
      <KpiStatCard
        icon={XCircle}
        iconColor="var(--color-status-danger)"
        iconBg="color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))"
        value={count("REJECTED") ?? "Indisponível"}
        label="Rejeitadas"
        hint={`${amount("REJECTED")} · a prefeitura recusou`}
        border={(count("REJECTED") ?? 0) > 0 ? "color-mix(in srgb, var(--color-status-danger) 40%, var(--surface-panel))" : undefined}
        pressed={model.filter.status === "REJECTED"}
        onClick={() => go("REJECTED")}
        ariaLabel={`Rejeitadas: ${count("REJECTED") ?? "indisponível"} — filtrar a lista`}
      />
    </div>
  );
}

/** Blocos por situação (contagem do servidor), que filtram a lista. */
export function StatusBlocks({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const summary = model.list.loading ? null : model.list.data?.filteredSummary;
  return (
    <div className="financeiro-bc__blocks" role="group" aria-label="Situação da nota">
      {LISTED_STATUSES.map((status) => {
        const pressed = model.filter.status === status;
        const count = summary?.byStatus[status].count;
        return (
          <button
            key={status}
            type="button"
            className="financeiro-bc__block"
            aria-pressed={pressed}
            aria-label={`${FISCAL_SITUATION[status].label}: ${count ?? "carregando"} — filtrar a lista`}
            onClick={() => model.onFilter({ ...model.filter, status: pressed ? null : status })}
          >
            {FISCAL_SITUATION[status].label}
            {count === undefined ? <CountSkeleton /> : <b>{count}</b>}
          </button>
        );
      })}
    </div>
  );
}

export function YardSelect({ model }: { readonly model: FiscalDocumentsViewModel }) {
  if (model.yards.length === 0) return null;
  return (
    <label style={{ display: "inline-flex", alignItems: "center" }}>
      <span className="sr-only">Pátio</span>
      <select className="pat-select" value={model.filter.yardId ?? ""} onChange={(event) => model.onFilter({ ...model.filter, yardId: event.currentTarget.value || null })}>
        <option value="">Todos os pátios</option>
        {model.yards.map((yard) => (
          <option key={yard.id} value={yard.id}>
            {yard.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Busca por número (e por nome, para quem lê dado pessoal). Vai ao servidor quando a pessoa para de digitar, ou no Enter. */
function FiscalSearch({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const applied = model.filter.q;
  const [text, setText] = useState(applied);
  const sent = useRef(applied);
  const latest = useRef(model);
  latest.current = model;
  // O filtro mudou por fora (chip, voltar): o campo acompanha. A própria digitação nunca é reescrita.
  useEffect(() => {
    if (applied === sent.current) return;
    sent.current = applied;
    setText(applied);
  }, [applied]);
  const send = () => {
    const q = text.trim();
    if (q === sent.current) return;
    sent.current = q;
    latest.current.onFilter({ ...latest.current.filter, q });
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const timer = window.setTimeout(() => sendRef.current(), 400);
    return () => window.clearTimeout(timer);
  }, [text]);
  const label = model.searchesNames ? "Filtrar por número ou nome" : "Filtrar por número";
  return (
    <form
      aria-label="Filtrar documentos fiscais"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label className="pat-os-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label={label} placeholder={label} maxLength={FISCAL_SEARCH_MAX} value={text} onChange={(event) => setText(event.currentTarget.value)} />
      </label>
    </form>
  );
}

/** F5 — "Arquivadas": só as notas arquivadas (o servidor as tira da lista normal). Ao lado do pátio; o chip sai num clique. */
export function ArchivedToggle({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const pressed = model.filter.archived;
  return (
    <button
      type="button"
      className="financeiro-bc__block"
      aria-pressed={pressed}
      aria-label={pressed ? "Arquivadas — mostrar as notas da lista normal" : "Arquivadas — mostrar só as notas arquivadas"}
      onClick={() => model.onFilter({ ...model.filter, archived: !pressed })}
    >
      Arquivadas
    </button>
  );
}

export function filterLabel(model: FiscalDocumentsViewModel): string | null {
  const parts: string[] = [];
  if (model.filter.archived) parts.push("arquivadas");
  if (model.filter.status) parts.push(FISCAL_SITUATION[model.filter.status].label.toLocaleLowerCase("pt-BR"));
  if (model.filter.yardId) parts.push(yardNameOf(model, model.filter.yardId));
  if (appliedPeriod(model.filter)) parts.push(periodText(model.filter));
  if (model.filter.q) parts.push(`busca "${model.filter.q}"`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function FilterChipBar({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const label = filterLabel(model);
  if (!label) return null;
  return (
    <div className="pat-filtro-chip-bar" style={{ padding: "10px 18px 0" }}>
      <span className="pat-filtro-chip">
        {`Filtro: ${label}`}
        <button type="button" onClick={() => model.onFilter({ ...EMPTY_FISCAL_FILTER, sort: model.filter.sort })} aria-label="Limpar o filtro da lista">
          ✕
        </button>
      </span>
    </div>
  );
}

/** O detalhe de uma nota: as propriedades e o caminho para a ficha do processo (onde a nota é emitida). */
export function FiscalDetail({ model, document, withProgress }: { readonly model: FiscalDocumentsViewModel; readonly document: FiscalDocument; readonly withProgress: boolean }) {
  const state = model.details[document.id];
  const detail = state?.detail ?? null;
  const situation = situationOf(document);
  const pending = state?.loading ? "carregando…" : "—";
  // A situação do detalhe (relida do servidor) vale mais que a da linha, que pode estar uma leitura atrás.
  const shownStatus = detail?.status ?? document.status;
  // F5 — os botões de ação só nascem com as `capabilities` do SERVIDOR, lidas do detalhe (sem o campo, nenhum aparece).
  const actionsDetail: FiscalDocumentDetailWithCapabilities | null = detail && detail.capabilities ? { ...detail, capabilities: detail.capabilities } : null;
  const origin = detail?.id === document.id ? detail.origin : undefined;
  const processId = origin?.processId;
  const ficha = model.canOpenProcess && processId && UUID.test(processId) ? (
    <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(processId)}`}>
      Abrir a ficha do processo
    </Link>
  ) : null;
  const actions = (
    <>
      <NfsePrintAction document={{ ...document, status: shownStatus }} print={model.print} />
      {ficha}
    </>
  );
  return (
    <div className="pat-ab-detail-content" data-detalhe-de={document.id}>
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Número">{document.number ? `nº ${document.number}` : "ainda sem número"}</DetailProp>
          <DetailProp label="Valor">{formatBrl(document.totalAmount)}</DetailProp>
          <DetailProp label="Placa">{document.plate ?? "—"}</DetailProp>
          <DetailProp label="Nome">{document.partyName ?? "—"}</DetailProp>
          <DetailProp label="Emitida para">{document.recipientRole ? RECIPIENT_LABEL[document.recipientRole] : "—"}</DetailProp>
          <DetailProp label="Pátio">{yardNameOf(model, origin?.yardId ?? document.yardId)}</DetailProp>
          <DetailProp label="Origem">{origin?.serviceDescription ?? "Origem indisponível"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <SituationPill situation={situation} />
          </DetailProp>
          <DetailProp label="Emissão">{formatDateTime(document.issuedAt)}</DetailProp>
          {withProgress || document.status === "CONFIRMED" ? <DetailProp label="Confirmada em">{detail ? formatDateTime(detail.confirmedAt) : pending}</DetailProp> : null}
          {document.status === "CANCELLED" ? <DetailProp label="Cancelada em">{detail ? formatDateTime(detail.cancelledAt) : pending}</DetailProp> : null}
          {document.status === "REJECTED" ? <DetailProp label="Motivo da recusa">{detail ? (detail.rejectionMessage ?? "a prefeitura não informou") : pending}</DetailProp> : null}
          {(shownStatus === "CANCELLED" || shownStatus === "CANCELLING") && detail?.cancelReason ? <DetailProp label="Motivo do cancelamento">{detail.cancelReason}</DetailProp> : null}
          {detail?.archivedAt ? <DetailProp label="Arquivada em">{formatDateTime(detail.archivedAt)}</DetailProp> : null}
        </div>
      </div>
      {situation === "STUCK" ? (
        <p role="note" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--color-status-service)", margin: "8px 0 0" }}>
          <AlertTriangle size={13} aria-hidden="true" />
          Em processamento há 2 dias ou mais: o cálculo de débitos do pátio fica travado até a prefeitura responder.
        </p>
      ) : null}
      {document.status === "UNKNOWN" ? (
        <p role="note" style={{ fontSize: 12, color: "var(--color-neutral-700)", margin: "8px 0 0" }}>
          O envio saiu, mas a prefeitura não confirmou. O sistema consulta a prefeitura antes de qualquer novo envio: a nota não sai duas vezes.
        </p>
      ) : null}
      {shownStatus === "CONFIRMED" && detail?.cancelReason ? (
        <p role="note" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--color-status-warning)", margin: "8px 0 0" }}>
          <AlertTriangle size={13} aria-hidden="true" />
          Há um pedido de cancelamento sem confirmação da prefeitura. Confira antes de usar esta nota.
        </p>
      ) : null}
      {state?.failed ? (
        <p role="alert" style={{ fontSize: 12, color: "var(--color-status-danger)", margin: "8px 0 0" }}>
          Não foi possível carregar o detalhe desta nota. Os dados da linha seguem valendo.
        </p>
      ) : null}
      {actionsDetail ? (
        <FiscalDocumentActions host={model} document={document} detail={actionsDetail}>
          {actions}
        </FiscalDocumentActions>
      ) : (
        <div className="pat-ab-detail-actions">{actions}</div>
      )}
    </div>
  );
}

const SORT_FIELD: Readonly<Record<string, string>> = { number: "number", issued: "issued_at", amount: "amount_cents", status: "status" };

/** A lista de uma linha por nota; clicar (ou Enter/Espaço) abre o detalhe logo abaixo, um por vez. */
export function FiscalTable({ model, withProgress = false }: { readonly model: FiscalDocumentsViewModel; readonly withProgress?: boolean }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Janela estreita: só o que identifica a nota; o resto está no detalhe.
  const narrow = useNarrowScreen();
  const rows = model.list.data?.items ?? [];
  const toggle = (document: FiscalDocument) => {
    setOpenKey((current) => (current === document.id ? null : document.id));
    if (openKey !== document.id) model.onOpen(document);
  };
  const columns: DenseColumn<FiscalDocument>[] = [
    {
      key: "number",
      header: "NÚMERO",
      width: "15%",
      sortable: true,
      render: (d) => (d.number ? <b style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}>{`nº ${d.number}`}</b> : <span className="pat-cell-muted">sem número</span>),
    },
    { key: "issued", header: "EMISSÃO", width: "13%", tabular: true, sortable: true, render: (d) => formatDay(d.issuedAt) },
    { key: "plate", header: "PLACA", width: "11%", render: (d) => d.plate ?? "—" },
    { key: "name", header: "NOME", render: (d) => d.partyName ?? "—" },
    { key: "yard", header: "PÁTIO", width: "15%", render: (d) => yardNameOf(model, d.yardId) },
    { key: "amount", header: "VALOR", width: "13%", align: "right", tabular: true, sortable: true, render: (d) => <b>{formatBrl(d.totalAmount)}</b> },
    { key: "status", header: "SITUAÇÃO", width: "18%", sortable: true, render: (d) => <SituationPill situation={situationOf(d)} /> },
  ];
  const visibleColumns = narrow ? columns.filter((column) => ["number", "name", "amount", "status"].includes(column.key)).map((column) => ({ ...column, width: "25%" })) : columns;
  const [field, dir] = model.filter.sort.split(":") as [string, "asc" | "desc"];
  const sortKey = Object.keys(SORT_FIELD).find((key) => SORT_FIELD[key] === field)!;
  const onSort = (key: string) => model.onFilter({ ...model.filter, sort: `${SORT_FIELD[key]}:${key === sortKey && dir === "desc" ? "asc" : "desc"}` as FiscalSort });
  return (
    <DenseTable
      columns={visibleColumns}
      rows={rows}
      keyForRow={(d) => d.id}
      sort={{ key: sortKey, dir }}
      onSort={onSort}
      onRowClick={toggle}
      expandedKey={openKey}
      renderDetail={(d) => <FiscalDetail model={model} document={d} withProgress={withProgress} />}
      rowTitle={(document) => document.number ? `Nota nº ${document.number}` : undefined}
      cellTitle={(d, key) => (key === "yard" ? yardNameOf(model, d.yardId) : key === "name" ? (d.partyName ?? undefined) : key === "status" ? FISCAL_SITUATION[situationOf(d)].label : undefined)}
    />
  );
}

export function FiscalListStates({ model, children }: { readonly model: FiscalDocumentsViewModel; readonly children: ReactNode }) {
  if (model.list.loading) {
    return (
      <div aria-busy="true" aria-label="Carregando as notas fiscais">
        {Array.from({ length: 6 }).map((_, row) => (
          <div key={row} style={{ display: "flex", gap: 14, padding: "12px 18px", borderBottom: "1px solid var(--color-neutral-50)" }}>
            {Array.from({ length: 6 }).map((__, col) => (
              <span key={col} className="pat-skel" style={{ width: col === 1 ? "30%" : "12%", height: 12 }} />
            ))}
          </div>
        ))}
      </div>
    );
  }
  if ((model.list.data?.items.length ?? 0) === 0) {
    return filterLabel(model) ? (
      <StatePanel embedded tone="empty" title="Nenhuma nota com este filtro" detail="Tire o filtro acima para ver todas as notas." />
    ) : (
      <StatePanel embedded tone="empty" title="Nenhuma nota fiscal ainda" detail="As notas saem da ficha de cada processo, depois da liberação." />
    );
  }
  return <>{children}</>;
}

/** Paginação do SERVIDOR (`page`/`pageSize`), com a biblioteca (`TablePager`). */
export function FiscalPager({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const pagination = model.list.data?.pagination;
  if (!pagination || model.list.loading || pagination.totalItems === 0) return null;
  const start = (pagination.page - 1) * model.pageSize + 1;
  const end = start + (model.list.data?.items.length ?? 0) - 1;
  return (
    <TablePager
      pageSize={model.pageSize}
      onPageSize={() => model.onPage(1)}
      pageSizeOptions={[12]}
      rangeLabel={`${start}–${end} de ${plural(pagination.totalItems, "nota", "notas")}`}
      onPrev={() => model.onPage(Math.max(1, pagination.page - 1))}
      onNext={() => model.onPage(pagination.page + 1)}
      canPrev={pagination.page > 1}
      canNext={pagination.page < pagination.totalPages}
    />
  );
}

const FORA_DAS_CONFIRMADAS = ["CANCELLED", "REJECTED", "PROCESSING"] as const;

export function mostraAvisoForaDasConfirmadas(resumo: Readonly<Partial<Record<FiscalDocumentStatus, { readonly count: number }>>> | null): boolean {
  if (resumo === null) return true;
  return FORA_DAS_CONFIRMADAS.some((situacao) => (resumo[situacao]?.count ?? 0) > 0);
}

export function FiscalListPanel({ model, title, withBlocks = true, withProgress = false }: { readonly model: FiscalDocumentsViewModel; readonly title?: string; readonly withBlocks?: boolean; readonly withProgress?: boolean }) {
  const total = model.list.data?.pagination.totalItems;
  const summary = model.list.loading ? null : model.list.data?.filteredSummary;
  const problem = fiscalPeriodProblem(model.filter);
  const beyondIssued = model.filter.status === null && mostraAvisoForaDasConfirmadas(summary?.byStatus ?? null);
  return (
    <section className="financeiro-bc__panel" aria-label={title ?? "Lista de notas fiscais"}>
      <div className="financeiro-bc__toolbar">
        {title ? <b style={{ fontSize: 14 }}>{title}</b> : null}
        <FiscalSearch model={model} />
        <YardSelect model={model} />
        <PeriodFields value={model.filter} onChange={({ from, to }) => model.onFilter({ ...model.filter, from, to })} hint="Pela data de emissão da nota." />
        <ArchivedToggle model={model} />
        <span className="pat-os-count" style={{ marginLeft: "auto" }} aria-busy={model.list.loading ? true : undefined}>
          {model.list.loading || total === undefined ? <CountSkeleton width={64} /> : <>{plural(total, "nota", "notas")} · Total <b data-total-filtrado="">{formatCents(model.list.data?.totalAmountCents)}</b></>}
        </span>
      </div>
      {problem ? <p role="alert" className="fiscal-dias__note" style={{ padding: "8px 18px 0", color: "var(--color-status-danger)" }}>{problem}</p> : null}
      {withBlocks ? <StatusBlocks model={model} /> : null}
      <FilterChipBar model={model} />
      {beyondIssued ? (
        <p className="fiscal-dias__note" data-aviso-total="" style={{ padding: "8px 18px 0" }}>
          O total inclui canceladas, rejeitadas e em processamento, como no sistema anterior.{" "}
          <button type="button" className="pat-link" onClick={() => model.onFilter({ ...model.filter, status: "CONFIRMED" })}>
            Ver só as emitidas
          </button>
        </p>
      ) : null}
      <div style={{ marginTop: 10 }}>
        <FiscalListStates model={model}>
          <FiscalTable model={model} withProgress={withProgress} />
        </FiscalListStates>
      </div>
      <FiscalPager model={model} />
    </section>
  );
}
