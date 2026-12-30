import { AlertTriangle, CheckCircle2, ClipboardCheck, Hourglass, ListChecks } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBars, type ProportionBarItem } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, KpiStatCard, StatusPill, TablePager } from "../../../components/patterns";
import { StaleDataBanner } from "../../../components/patterns/StaleDataBanner";
import { StatePanel } from "../../../components/patterns/StatePanel";
import { Alert, Button, Card, SearchBar, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { isPlatformAdmin } from "../../../navigation/types";
import { usePermissions } from "../../../providers/PermissionProvider";
import { IndicatorCard } from "../processes/components/aparencias/processos.shared";
import { formatMoney } from "../charges/charges.adapter";
import { useDebouncedValue } from "../notifications/useDebouncedValue";
import { ConferenciaLoteModal } from "./ConferenciaLoteModal";
import { ConferenciaPeriodoModal, describeEvidence, describeOther, describePaidOn, describeRecord, EffectSummary, formatDay, plural, recordSignature } from "./ConferenciaPeriodoModal";
import { legacyBillingErrorMessage } from "./legacy-billing.service";
import type { LegacyBatchCandidate, LegacyBillingApiContext, LegacyCheckStatus, LegacyQueueQuery, LegacyQueueRow, LegacyQueueYard } from "./legacy-billing.types";
import { useLegacyBillingContext, useLegacyGate, useLegacyQueue, useLegacyReview } from "./useLegacyBilling";

// B-LEG-M03-CONFERENCIA-PERIODO (F3) — aba "Conferência do sistema antigo" em Liberações e o aviso do dossiê.
// Tela-modelo: inspection-review/pages/ConferenciaVistoriasPage.tsx (cartões que filtram, barras por pátio que filtram,
// filtro visível, linha de uma altura que abre o detalhe). UMA aparência; cor só por token. O servidor é a autoridade:
// contagens, recorte e valores vêm prontos.

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
// A busca espera a pessoa parar de digitar (o mesmo tempo da tela de notificações).
const SEARCH_DEBOUNCE_MS = 350;
const OK = { fg: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" } as const;
const WARN = { fg: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" } as const;
const DANGER = { fg: "var(--ps-perigo)", bg: "var(--ps-perigo-fundo)" } as const;
const INFO = { fg: "var(--color-status-info)", bg: "var(--surface-panel-muted)" } as const;

const BATCH_LABEL = "Batem exatamente";
const FILTER_LABEL: Readonly<Record<LegacyCheckStatus | "exact", string>> = {
  exact: BATCH_LABEL,
  pending: "Aguardando conferência",
  divergent: "Divergentes",
  confirmed: "Conferidos",
  promoted: "Do arquivo antigo",
};

const toolbar: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-12)" };
const muted: CSSProperties = { margin: 0, color: "var(--text-secondary)", fontSize: "var(--text-sm)", lineHeight: 1.45 };
const detailTitle: CSSProperties = { margin: 0, fontSize: "var(--text-md)", color: "var(--text-strong)" };
const historyList: CSSProperties = { margin: 0, padding: 0, listStyle: "none", display: "grid", gap: "var(--space-4)", fontSize: "var(--text-sm)", color: "var(--text-primary)" };

/** Quem confere: as duas chaves do servidor (libera e recebe), que recusa sempre o administrador de plataforma. A tela só esconde. */
export function useCanCheckLegacyBilling(): boolean {
  const { can, roles, permissions } = usePermissions();
  const canCheck = can("charging:settle") && can("release:process"); // LEGACY_CHECK_TAB
  return canCheck && !isPlatformAdmin({ roles, permissions }); // LEGACY_CHECK_PLATFORM
}

function vehicleLine(row: LegacyQueueRow): string {
  return [row.vehiclePlate ?? "Sem placa", row.vehicleModel].filter(Boolean).join(" · ");
}

function entryDay(iso: string | null): string {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("pt-BR") : "Sem data";
}

const yardKey = (slice: Pick<LegacyQueueYard, "yardId">) => slice.yardId ?? "sem-patio";

function statusPill(row: LegacyQueueRow) {
  if (row.status === "confirmed") return <StatusPill label={row.billedThrough ? `Até ${formatDay(row.billedThrough)}` : "Nada cobrado"} bg={OK.bg} fg={OK.fg} sm />;
  if (row.status === "divergent") return <StatusPill label="Divergente" bg={DANGER.bg} fg={DANGER.fg} sm />;
  if (row.status === "promoted") return <StatusPill label="Arquivo antigo" bg={INFO.bg} fg={INFO.fg} sm />;
  return <StatusPill label="Aguardando" bg={WARN.bg} fg={WARN.fg} sm />;
}

const COLUMNS: readonly DenseColumn<LegacyQueueRow>[] = [
  { key: "vehicle", header: "Veículo", width: "25%", render: (row) => <strong>{vehicleLine(row)}</strong> },
  { key: "yard", header: "Pátio", width: "17%", render: (row) => row.yardName ?? "Sem pátio" },
  { key: "enteredAt", header: "Entrada", tabular: true, width: "17%", render: (row) => entryDay(row.enteredAt) },
  { key: "paidOn", header: "Pago no antigo", tabular: true, width: "22%", render: (row) => (row.paidOn ? formatDay(row.paidOn) : "Não consta") },
  { key: "status", header: "Situação", width: "19%", render: statusPill },
];

export function ConferenciaPeriodoAba() {
  const canCheck = useCanCheckLegacyBilling();
  const { tenantId } = useLegacyBillingContext();
  // Trocar de organização começa do zero: nenhum veículo nem janela da anterior continua aberto.
  return canCheck ? <ConferenciaPeriodoFila key={tenantId} /> : null;
}

function ConferenciaPeriodoFila() {
  const [search, setSearch] = useState("");
  const settledSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS); // LEGACY_QUEUE_DEBOUNCE
  // Abre no que falta fazer: a pessoa do balcão chega com o papel na mão.
  const [filter, setFilter] = useState<LegacyCheckStatus | "all" | "exact">("pending");
  const [yard, setYard] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  // A página vale para a busca em que foi escolhida: busca nova começa na primeira, num pedido só.
  const [position, setPosition] = useState({ search: "", page: 0 });
  const page = position.search === settledSearch ? position.page : 0;
  if (position.search !== settledSearch) setPosition({ search: settledSearch, page: 0 });
  const setPage = useCallback((next: number) => setPosition({ search: settledSearch, page: Math.max(0, next) }), [settledSearch]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [checking, setChecking] = useState<LegacyQueueRow | null>(null);
  const [batch, setBatch] = useState<readonly LegacyBatchCandidate[] | null>(null);
  const [version, setVersion] = useState(0);

  const query = useMemo<LegacyQueueQuery>(
    () => ({
      status: filter === "exact" ? "all" : filter,
      batchPreview: true,
      batchOnly: filter === "exact",
      yardId: yard?.id ?? null, search: settledSearch, limit: pageSize, offset: page * pageSize,
    }),
    [settledSearch, filter, page, pageSize, yard],
  );
  const { context, data, hasData, rows, stale, forbidden, lastUpdatedAt, refresh } = useLegacyQueue(query, true);
  useAutoRefresh(() => refresh(), { enabled: hasData });

  // A última linha da página saiu da lista (foi conferida): volta uma página em vez de mostrar vazio.
  useEffect(() => {
    if (rows === "ready" && page > 0 && data.items.length === 0) setPage(page - 1);
  }, [data.items.length, page, rows, setPage]);

  function restart() {
    setPage(0);
    setOpenId(null);
  }
  function chooseFilter(next: LegacyCheckStatus | "exact") {
    setFilter((current) => (current === next ? "all" : next));
    restart();
  }
  function chooseYard(key: string) {
    const slice = data.byYard.find((candidate) => yardKey(candidate) === key);
    if (!slice?.yardId) return;
    if (yard?.id === slice.yardId) {
      setYard(null);
    } else {
      setYard({ id: slice.yardId, name: slice.yardName ?? "Pátio" });
      // A barra conta só quem aguarda: a lista mostra os mesmos veículos que ela contou.
      setFilter("pending");
    }
    restart();
  }

  const onSaved = useCallback(() => {
    setVersion((value) => value + 1);
    void refresh();
  }, [refresh]);

  if (forbidden) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não confere o que o sistema antigo cobrou. Peça a conferência a quem cuida da liberação, ao supervisor do pátio ou ao gestor." />;
  }
  if (!hasData && rows === "error") {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar a conferência"
        detail="A lista de veículos do sistema antigo não respondeu. Verifique a conexão e tente de novo."
        actions={
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => void refresh()}>
            Tentar novamente
          </button>
        }
      />
    );
  }

  const { summary } = data;
  const yardItems: ProportionBarItem[] = data.byYard
    .filter((slice) => slice.pending > 0)
    .map((slice) => ({
      key: yardKey(slice),
      label: slice.yardName ?? "Sem pátio",
      value: slice.pending,
      displayValue: plural(slice.pending, "veículo", "veículos"),
      color: WARN.fg,
      ariaLabel: `${slice.yardName ?? "Sem pátio"}: ${plural(slice.pending, "veículo aguardando", "veículos aguardando")}. Filtrar a lista`,
    }));
  const cards = ([
    { key: "pending", icon: Hourglass, tone: WARN, hint: "a saída está bloqueada" },
    { key: "divergent", icon: AlertTriangle, tone: DANGER, hint: "falta acertar com o financeiro" },
    { key: "confirmed", icon: CheckCircle2, tone: OK, hint: "a conferência não bloqueia a saída" },
    { key: "promoted", icon: ClipboardCheck, tone: INFO, hint: "vieram do arquivo antigo" },
  ] as const).filter((card) => card.key !== "promoted" || summary.promoted > 0);
  const showBatchCard = data.batchCount !== null;
  const listed = rows === "ready" ? data.items : [];
  const start = data.total === 0 ? 0 : data.offset + 1;
  const end = Math.min(data.offset + listed.length, data.total);
  const filtered = filter !== "all" || yard !== null || settledSearch.trim() !== "";

  return (
    <div className="page-stack" data-screen="conferencia-periodo">
      <div style={toolbar}>
        <p style={{ ...muted, flex: "1 1 320px" }}>Compare o recibo antigo com o ERP e registre até que dia já foi pago. Sem isso, o veículo que veio do sistema antigo não sai do pátio.</p>
        <SearchBar
          value={search}
          onChange={(value) => {
            setSearch(value);
            setOpenId(null);
          }}
          placeholder="Placa ou modelo…"
        />
      </div>

      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      <div className={`pat-kpi-row pat-kpi-row--${cards.length + Number(showBatchCard)}`} aria-busy={hasData ? undefined : true}>
        {hasData
          ? cards.map((card) => (
              <KpiStatCard
                key={card.key}
                icon={card.icon}
                iconBg={card.tone.bg}
                iconColor={card.tone.fg}
                value={summary[card.key]}
                label={FILTER_LABEL[card.key]}
                hint={card.hint}
                onClick={() => chooseFilter(card.key)}
                pressed={filter === card.key}
              />
            ))
          : cards.map((card) => (
              <div key={card.key} className="pat-kpi" aria-hidden="true">
                <div className="pat-skel" style={{ width: 30, height: 30 }} />
                <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
                <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
              </div>
            ))}
        {showBatchCard ? (
          <IndicatorCard
            focusKey="exact"
            label={BATCH_LABEL}
            hint="veículos disponíveis para conferência em lote"
            icon={ListChecks}
            tone="blue"
            value={data.batchCount}
            filters={{}}
            focus={filter === "exact" ? { key: "exact", label: BATCH_LABEL, filters: {} } : null}
            onFocus={() => chooseFilter("exact")}
          />
        ) : null}
      </div>

      {!hasData || yardItems.length > 0 ? (
        <Card title="Aguardando por pátio">
          {hasData ? <ProportionBars items={yardItems} ariaLabel="Veículos aguardando conferência por pátio" pressedKey={yard?.id ?? null} onSelect={chooseYard} /> : <Skeleton lines={2} />}
        </Card>
      ) : null}

      {filter !== "all" || yard ? (
        <div className="pat-filtro-chip-bar" style={{ gap: "var(--space-8)", flexWrap: "wrap" }}>
          {filter !== "all" ? (
            <span className="pat-filtro-chip">
              Filtro: {FILTER_LABEL[filter]}
              <button type="button" aria-label={`Tirar o filtro ${FILTER_LABEL[filter]}`} onClick={() => chooseFilter(filter)}>
                ×
              </button>
            </span>
          ) : null}
          {yard ? (
            <span className="pat-filtro-chip">
              Pátio: {yard.name}
              <button
                type="button"
                aria-label={`Tirar o filtro do pátio ${yard.name}`}
                onClick={() => {
                  setYard(null);
                  restart();
                }}
              >
                ×
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      <Card title="Veículos do sistema antigo" action={rows === "ready" ? (
        <div className="conferencia-lote-acoes">
          <span style={muted}>{plural(data.total, "veículo", "veículos")}</span>
          {filter === "exact" && !stale && data.batchCandidates.length > 0 ? (
            <Button type="button" onClick={() => setBatch(data.batchCandidates)}>Conferir em lote</Button>
          ) : null}
        </div>
      ) : undefined}>
        {rows === "loading" ? <Skeleton lines={6} /> : null}
        {rows === "error" ? (
          <StatePanel
            tone="error"
            embedded
            title={filter === "exact" ? "Não foi possível carregar os veículos para o lote" : "Não foi possível carregar esta lista"}
            detail="Verifique a conexão e tente de novo."
            actions={
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => void refresh()}>
                Tentar novamente
              </button>
            }
          />
        ) : null}
        {rows === "ready" && listed.length === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={filter === "exact" ? "Nenhum veículo bate exatamente neste filtro" : filter === "pending" && !yard && !settledSearch.trim() ? "Nada aguardando conferência" : filtered ? "Nenhum veículo neste filtro" : "Nenhum veículo do sistema antigo"}
            detail={
              filter === "pending" && !yard && !settledSearch.trim()
                ? "Todos os veículos do sistema antigo já foram conferidos ou estão nos outros cartões."
                : filtered
                  ? "Tire o filtro ou ajuste a busca para ver os demais."
                  : "Quando um veículo vier do sistema antigo, ele aparece aqui para conferir."
            }
          />
        ) : null}
        {listed.length > 0 ? (
          <>
            <DenseTable
              rows={listed}
              keyForRow={(row) => row.processId}
              columns={COLUMNS}
              sort={null}
              onSort={() => undefined}
              expandedKey={openId}
              onRowClick={(row) => setOpenId((current) => (current === row.processId ? null : row.processId))}
              cellTitle={(row, key) => (key === "vehicle" ? vehicleLine(row) : key === "yard" ? row.yardName ?? undefined : undefined)}
              renderDetail={(row) => <ConferenciaDetalhe row={row} context={context} version={version} onCheck={() => setChecking(row)} />}
            />
            <TablePager
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              onPageSize={(size) => {
                setPageSize(size);
                restart();
              }}
              rangeLabel={`${start}–${end} de ${data.total}`}
              onPrev={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
              canPrev={page > 0}
              canNext={end < data.total}
            />
          </>
        ) : null}
      </Card>

      {batch ? (
        <ConferenciaLoteModal items={batch} context={context} onSaved={onSaved} onClose={() => setBatch(null)} />
      ) : null}
      {checking ? (
        <ConferenciaPeriodoModal
          key={checking.processId}
          processId={checking.processId}
          vehicleLabel={vehicleLine(checking)}
          yardName={checking.yardName}
          enteredAt={checking.enteredAt}
          context={context}
          dossierPath={`/patios/processos/${checking.processId}`}
          onSaved={onSaved}
          onClose={() => setChecking(null)}
        />
      ) : null}
    </div>
  );
}

function ConferenciaDetalhe({
  row,
  context,
  version,
  onCheck,
}: {
  readonly row: LegacyQueueRow;
  readonly context: LegacyBillingApiContext;
  readonly version: number;
  readonly onCheck: () => void;
}) {
  // O efeito mostrado é o do dia já registrado; o veículo parado não tem conta a mostrar.
  const { state, retry } = useLegacyReview(context, row.processId, row.status === "confirmed" ? row.billedThrough : null, version);
  const promoted = row.status === "promoted";
  const review = state.status === "ready" ? state.review : null;

  return (
    <div className="pat-ab-detail-content" data-detail={row.processId}>
      {state.status === "loading" ? <Skeleton lines={4} /> : null}
      {state.status === "error" ? (
        <Alert title="Não foi possível carregar este veículo" tone="warning">
          {state.message}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={retry}>
            Tentar novamente
          </Button>
        </Alert>
      ) : null}
      {review ? (
        <>
          <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
            <div className="pat-ab-detail-col">
              <h3 style={detailTitle}>O que o sistema antigo cobrou</h3>
              <DetailProp label="Data do pagamento">{describePaidOn(review, "Não consta")}</DetailProp>
              {review.evidence ? (
                <>
                  <p style={muted}>{describeEvidence(review.evidence)}</p>
                  {review.evidence.items.map((item, index) => (
                    <DetailProp key={index} label={item.description}>
                      {item.amount === null ? "sem valor comprovado" : formatMoney(item.amount)}
                    </DetailProp>
                  ))}
                </>
              ) : (
                <p style={muted}>Os itens do sistema antigo ainda não foram carregados. Confira no recibo antigo.</p>
              )}
            </div>
            <div className="pat-ab-detail-col">
              <h3 style={detailTitle}>O que o ERP vai cobrar</h3>
              {promoted ? (
                <p style={muted}>As diárias seguem como estão. Este veículo veio do arquivo antigo e a conferência dele ainda não está liberada.</p>
              ) : row.status === "confirmed" ? (
                <div style={{ fontSize: "var(--text-sm)" }}>
                  {/* A parada é a do registro atual, não a de uma resposta em edição. */}
                  <EffectSummary effect={review.effect && { ...review.effect, ...review.currentPaidStop }} paidOn={review.paidOn} />
                </div>
              ) : (
                <p style={muted}>As diárias estão paradas até a conferência. Nenhum dia se perde: o que faltar é lançado depois.</p>
              )}
              {review.charges.map((charge) => (
                <DetailProp key={charge.id} label={charge.description}>
                  {formatMoney(charge.netAmount)}
                  {charge.settled ? " (quitada)" : " (em aberto)"}
                </DetailProp>
              ))}
            </div>
          </div>
          {review.history.length > 0 ? (
            <div className="pat-ab-detail-col">
              <h3 style={detailTitle}>Registros</h3>
              <ul style={historyList}>
                {review.history.map((record) => (
                  <li key={record.id}>
                    <strong>{describeRecord(record)}</strong>
                    {describeOther(record) ? `, ${describeOther(record)}` : ""}
                    {recordSignature(record) ? `, ${recordSignature(record)}` : ""}.{record.note ? ` Motivo: ${record.note}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="pat-ab-detail-actions">
        {promoted ? (
          <span style={muted}>Ainda não dá para registrar a conferência deste veículo. A saída continua bloqueada.</span>
        ) : review?.blockedReason ? (
          <span style={muted}>{legacyBillingErrorMessage(review.blockedReason, 409)}</span>
        ) : (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onCheck}>
            {review?.current ? "Corrigir conferência" : "Registrar conferência"}
          </button>
        )}
        <Link className="pat-btn" to={`/patios/processos/${row.processId}`}>
          Abrir o dossiê
        </Link>
      </div>
    </div>
  );
}

/** Dossiê: por que a saída está bloqueada e, para quem pode, o botão que resolve ali mesmo. */
type AvisoProps = {
  readonly processId: string;
  readonly vehicleLabel: string;
  readonly enteredAt: string | null;
  readonly onDone: () => void;
};

export function ConferenciaPeriodoAviso(props: AvisoProps) {
  const { tenantId } = useLegacyBillingContext();
  // Um aviso por veículo: ao trocar de veículo com a janela aberta, ela fecha e nada do anterior sobra.
  return <AvisoDoVeiculo key={`${tenantId ?? ""}|${props.processId}`} {...props} />; // LEGACY_CHECK_PROCESS_KEY
}

function AvisoDoVeiculo({
  processId,
  vehicleLabel,
  enteredAt,
  onDone,
}: AvisoProps) {
  const canCheck = useCanCheckLegacyBilling();
  const { context, gate, failed, refresh } = useLegacyGate(processId);
  const [open, setOpen] = useState(false);
  const blocked = gate !== null && gate.applies && gate.status !== "confirmed" && gate.status !== "not_applicable";

  const onSaved = useCallback(() => {
    void refresh();
    onDone();
  }, [onDone, refresh]);

  if (!failed && !blocked && !open) return null;
  return (
    <div style={{ marginBottom: "var(--space-12)" }}>
      {failed ? (
        <Alert title="Não foi possível verificar a conferência do sistema antigo" tone="warning">
          Se este veículo veio do sistema antigo, a saída depende dela.{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            Tentar novamente
          </Button>
        </Alert>
      ) : null}
      {blocked ? (
        <Alert title={gate.status === "divergent" ? "Saída bloqueada: a conferência do sistema antigo está divergente" : "Saída bloqueada: falta conferir o que o sistema antigo já cobrou"} tone="warning">
          {canCheck ? (
            <>
              Tenha o recibo antigo em mãos.{" "}
              <Button type="button" size="sm" onClick={() => setOpen(true)}>
                Conferir período
              </Button>
            </>
          ) : (
            "Peça a conferência a quem cuida da liberação, ao supervisor do pátio ou ao gestor."
          )}
        </Alert>
      ) : null}
      {open ? (
        <ConferenciaPeriodoModal processId={processId} vehicleLabel={vehicleLabel} enteredAt={enteredAt} context={context} onSaved={onSaved} onClose={() => setOpen(false)} />
      ) : null}
    </div>
  );
}

export default ConferenciaPeriodoAba;
