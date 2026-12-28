import { CheckCircle2, FileQuestion, History, Building2, Landmark, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list/types";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatusPill } from "../../../components/patterns";
import { Modal } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import type { YardItem } from "../../patios/yards/yards.types";
import { getProcess } from "../../patios/processes/processes.service";
import { useFinancialAccounts } from "../accounts/useFinancialAccounts";
import {
  byDestination,
  COMPANY_LABEL,
  countRecords,
  EmptyRows,
  familiesOf,
  formatDay,
  formatMoment,
  KEPT_LABELS,
  LinkedRecords,
  LoadFailed,
  LoadingRows,
  mainRecord,
  moneyText,
  ORIGIN_LABELS,
  ORIGIN_PROOFS,
  PagedList,
  plural,
  RecordName,
  recordsText,
  TYPE_LABELS,
} from "./YardStampsParts";
import { useYardStampsAccess } from "./YardStampsAccess";
import {
  applyBatch,
  excludeFamilies,
  getPendingTotals,
  getStampBatch,
  getStampRecord,
  listPendingRecords,
  readKnownBatches,
  recordKey,
  rememberBatch,
  simulateCertain,
  simulateManual,
  stampErrorMessage,
  stampErrorReason,
  undoBatch,
} from "./yard-stamps.service";
import type { PendingCursor, PendingTotal, StampBatch, StampBatchItem, StampDraft, StampFamily, StampRecord, StampRecordRef, StampRecordType, YardStampsApiContext } from "./yard-stamps.types";

// B-SEG-FINANCEIRO-CARIMBO (F2) — a tela "Sem pátio" do Financeiro (`/finance?aba=sem-patio`). Tela-modelo:
// `modules/finance/cheques/ChequesPage.tsx` (blocos que filtram, linha de uma altura que abre o detalhe, estados §7).
// Uma aparência só. A pessoa simula, confere e aplica o que tem origem certa; o resto ela decide à mão. Nada é gravado
// sem confirmação, nenhum pátio vem marcado e todo dinheiro mostrado vem do servidor.

const REASON_MIN = 10;
const REASON_MAX = 1000;
const validReason = (value: string) => value.trim().length >= REASON_MIN && value.trim().length <= REASON_MAX;

type View = "certain" | "decide" | "company" | "batches";
type Message = { readonly tone: "error" | "info"; readonly text: string };

const VIEW_LABELS: Readonly<Record<View, string>> = {
  certain: "Origem certa",
  decide: "Para decidir",
  company: COMPANY_LABEL,
  batches: "Lotes aplicados",
};

const START: PendingCursor = { receivable: 0, payable: 0, entries: 0 };
const RECORD_TYPES: readonly StampRecordType[] = ["title", "entry", "cheque"];

export function YardStampsPage() {
  const access = useYardStampsAccess();
  if (access === "loading") {
    return (
      <div className="sem-patio">
        <Header />
        <LoadingRows />
      </div>
    );
  }
  if (access === "denied") return <Forbidden />;
  return <YardStampsContent />;
}

function Header({ actions }: { readonly actions?: ReactNode }) {
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title="Sem pátio"
      subtitle="Diga de qual pátio é o dinheiro antigo. Você confere a lista antes, e nada é gravado sem a sua confirmação."
      actions={
        <>
          {actions}
          <Link className="pat-btn" to="/finance">
            <Landmark size={15} aria-hidden="true" />
            Ir ao Financeiro
          </Link>
        </>
      }
    />
  );
}

function Forbidden() {
  return (
    <div className="sem-patio">
      <Header />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Só quem vê a organização inteira e pode alterar títulos e lançamentos usa esta tela. Fale com o administrador da sua organização." />
    </div>
  );
}

/** Todos os pátios da organização, inclusive os desativados (o dinheiro antigo pode ser de um deles). */
async function listAllYards(context: YardStampsApiContext): Promise<readonly YardItem[]> {
  const yards: YardItem[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await listYardsFromApi(context, { limit: 100, offset, isActive: "all" });
    if (page.source === "fallback") throw new Error("yards_unavailable");
    yards.push(...page.items);
    if (page.items.length < 100) return yards;
  }
}

function YardStampsContent() {
  const { session } = useAuth();
  const { can } = usePermissions();
  const accounts = useFinancialAccounts({ enabled: can("financial_accounts:read") });
  const context: YardStampsApiContext = accounts.context;
  const scope = `${context.tenantId ?? ""}.${session?.user?.id ?? ""}`;

  const [view, setView] = useState<View>("certain");
  const [type, setType] = useState<StampRecordType | null>(null);
  const [totals, setTotals] = useState<{ readonly items: readonly PendingTotal[] | null; readonly failed: boolean; readonly at: string | null }>({ items: null, failed: false, at: null });
  const [forbidden, setForbidden] = useState(false);
  const [pending, setPending] = useState<{ readonly records: readonly StampRecord[]; readonly next: PendingCursor; readonly loading: boolean; readonly failed: boolean }>({ records: [], next: START, loading: true, failed: false });
  const [yards, setYards] = useState<{ readonly items: readonly YardItem[]; readonly loading: boolean; readonly failed: boolean }>({ items: [], loading: true, failed: false });
  const [batches, setBatches] = useState<{ readonly items: readonly StampBatch[]; readonly loading: boolean; readonly failed: boolean }>({ items: [], loading: true, failed: false });
  const [records, setRecords] = useState<Readonly<Record<string, StampRecord | null>>>({});
  const [draft, setDraft] = useState<StampDraft | null>(null);
  const [formerOnly, setFormerOnly] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deciding, setDeciding] = useState<readonly StampRecord[] | null>(null);
  const [undoing, setUndoing] = useState<StampBatch | null>(null);

  const noteForbidden = useCallback((error: unknown) => {
    if (stampErrorReason(error) === "organization_scope_required") setForbidden(true);
  }, []);

  const loadTotals = useCallback(async () => {
    try {
      const items = await getPendingTotals(context);
      setTotals({ items, failed: false, at: new Date().toISOString() });
    } catch (error) {
      noteForbidden(error);
      setTotals((current) => ({ ...current, failed: true }));
    }
  }, [context, noteForbidden]);

  const loadPending = useCallback(
    async (cursor: PendingCursor) => {
      const first = cursor === START;
      setPending((current) => ({ ...current, loading: true, failed: false }));
      try {
        const page = await listPendingRecords(context, cursor);
        setPending((current) => ({ records: first ? page.records : [...current.records, ...page.records], next: page.next, loading: false, failed: false }));
        setRecords((current) => ({ ...current, ...Object.fromEntries(page.records.map((record) => [recordKey(record), record])) }));
      } catch {
        setPending((current) => ({ ...current, loading: false, failed: true }));
      }
    },
    [context],
  );

  const loadYards = useCallback(async () => {
    setYards((current) => ({ ...current, loading: true, failed: false }));
    try {
      setYards({ items: await listAllYards(context), loading: false, failed: false });
    } catch {
      setYards({ items: [], loading: false, failed: true });
    }
  }, [context]);

  const loadBatches = useCallback(async () => {
    const results = await Promise.allSettled(readKnownBatches(scope).map(({ id }) => getStampBatch(context, id)));
    const items = results.flatMap((result) => (result.status === "fulfilled" && result.value.status !== "draft" ? [result.value] : []));
    const failed = results.some((result) => result.status === "rejected" && stampErrorReason(result.reason) !== "batch_not_found");
    setBatches({ items: items.sort((a, b) => (b.appliedAt ?? "").localeCompare(a.appliedAt ?? "")), loading: false, failed });
  }, [context, scope]);

  const refreshAll = useCallback(async () => {
    setSelected([]);
    await Promise.all([loadTotals(), loadPending(START), loadBatches()]);
  }, [loadTotals, loadPending, loadBatches]);

  useEffect(() => {
    void refreshAll();
    void loadYards();
  }, [refreshAll, loadYards]);

  // O lote só traz a referência de cada registro: pessoa, valor e data são lidos quando a linha ou o detalhe aparece.
  const asked = useRef(new Set<string>());
  const need = useCallback(
    (refs: readonly StampRecordRef[]) => {
      for (const ref of refs) {
        const key = recordKey(ref);
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        void getStampRecord(context, ref)
          .catch(() => null)
          .then((record) => setRecords((current) => (current[key] ? current : { ...current, [key]: record })));
      }
    },
    [context],
  );

  const yardName = useCallback(
    (id: string | null) => (id === null ? COMPANY_LABEL : (yards.items.find((yard) => yard.id === id)?.name ?? (yards.loading ? "Carregando…" : "Pátio não listado"))),
    [yards],
  );
  const accountName = (id: string | null) => (id === null ? "—" : (accounts.items.find((account) => account.id === id)?.name ?? (accounts.loading ? "Carregando…" : "Conta não listada")));

  const companyItems = useMemo(
    () => batches.items.flatMap((batch) => batch.items.filter((item) => item.yardId === null && (item.status === "applied" || item.status === "kept"))),
    [batches.items],
  );
  const toDecide = useMemo(() => {
    const elsewhere = new Set([...companyItems, ...(draft?.families.flatMap((family) => family.items) ?? [])].map(recordKey));
    return pending.records.filter((record) => !elsewhere.has(recordKey(record)));
  }, [pending.records, companyItems, draft]);

  if (forbidden) return <Forbidden />;

  const totalOf = (wanted: StampRecordType) => totals.items?.find((item) => item.type === wanted) ?? null;
  const hasMore = Object.keys(pending.next).length > 0;
  const choose = (next: View) => {
    setMessage(null);
    setView(next);
    setType(null);
    setFormerOnly(false);
  };

  async function simulate() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setFormerOnly(false);
    setView("certain");
    try {
      setDraft(await simulateCertain(context));
    } catch (error) {
      noteForbidden(error);
      setMessage({ tone: "error", text: stampErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function takeOut(families: readonly StampFamily[]) {
    if (!draft || busy) return;
    setBusy(true);
    const ids = families.map((family) => family.familyId);
    try {
      await excludeFamilies(context, draft.batchId, ids);
      setDraft({ ...draft, families: draft.families.filter((family) => !ids.includes(family.familyId)) });
      setMessage({ tone: "info", text: `${recordsText(countRecords(families))} fora do lote. Nada foi gravado.` });
    } catch (error) {
      setMessage({ tone: "error", text: stampErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  /** Depois de aplicar ou desfazer: fecha as janelas, avisa e relê tudo do servidor. */
  function afterWrite(text: string) {
    setConfirming(false);
    setDeciding(null);
    setUndoing(null);
    setDraft(null);
    setType(null);
    setView("batches");
    setMessage({ tone: "info", text });
    void refreshAll();
  }

  /** Grava o lote. A referência é guardada ANTES: se a resposta se perder, o lote ainda aparece e pode ser desfeito. */
  async function apply(batch: StampDraft, formerAccountReason: string | null, choiceReason: string | null) {
    rememberBatch(scope, batch.batchId, choiceReason);
    const result = await applyBatch(context, batch.batchId, formerAccountReason);
    const yardCount = byDestination(batch.families).filter((item) => item.yardId !== null).length;
    afterWrite(result.kept > 0 ? "Lote aplicado em parte. Abra o lote para ver o que ficou de fora." : `Lote aplicado: ${recordsText(countRecords(batch.families))}${yardCount > 0 ? ` em ${plural(yardCount, "pátio", "pátios")}` : ` em ${COMPANY_LABEL}`}.`);
  }

  function openDecision(chosen: readonly StampRecord[]) {
    // O título e os pagamentos já lidos dele vão juntos, para o mesmo lugar.
    const titleOf = (record: StampRecord) => (record.type === "title" ? record.recordId : record.titleId);
    const titles = new Set(chosen.map(titleOf).filter(Boolean));
    const linked = toDecide.filter((record) => titles.has(titleOf(record)));
    setDeciding([...new Set([...chosen, ...linked])]);
  }

  const certainCount = draft ? countRecords(draft.families) : null;
  const former = draft?.families.filter((family) => family.formerAccount) ?? [];
  const certainRows = (formerOnly ? former : (draft?.families ?? [])).filter((family) => type === null || family.items.some((item) => item.type === type));
  const decideRows = toDecide.filter((record) => type === null || record.type === type);
  const companyRows = companyItems.filter((item) => type === null || item.type === type);

  const familyColumns: DenseColumn<StampFamily>[] = [
    { key: "person", header: "PESSOA", width: "24%", render: (family) => <NeededName item={mainRecord(family.items)} records={records} need={need} /> },
    { key: "origin", header: "ORIGEM", width: "22%", render: (family) => ORIGIN_LABELS[family.origin] },
    { key: "yard", header: "PÁTIO", width: "20%", render: (family) => <b>{yardName(family.yardId)}</b> },
    { key: "date", header: "DATA", width: "11%", tabular: true, render: (family) => formatDay(family.occurredAt ?? records[recordKey(mainRecord(family.items))]?.date ?? null) },
    { key: "amount", header: "VALOR", width: "13%", align: "right", tabular: true, render: (family) => <b>{moneyText(family.amount ?? records[recordKey(mainRecord(family.items))]?.amount)}</b> },
    { key: "status", header: "CONTA", width: "12%", render: (family) => (family.formerAccount ? <StatusPill sm label="Conta antiga" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" /> : <span className="pat-cell-muted">Atual</span>) },
  ];

  const recordColumns: DenseColumn<StampRecord>[] = [
    {
      key: "pick",
      header: "",
      width: 48,
      render: (record) => (
        // O clique e as teclas da caixa não podem abrir a linha.
        <label className="sem-patio__pick" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <input
            type="checkbox"
            checked={selected.includes(recordKey(record))}
            aria-label={`Selecionar ${TYPE_LABELS[record.type].one.toLocaleLowerCase("pt-BR")} de ${record.person ?? "pessoa não informada"}`}
            onChange={() => setSelected((current) => (current.includes(recordKey(record)) ? current.filter((key) => key !== recordKey(record)) : [...current, recordKey(record)]))}
          />
        </label>
      ),
    },
    { key: "person", header: "PESSOA OU DESCRIÇÃO", render: (record) => <RecordName item={record} record={record} /> },
    { key: "type", header: "TIPO", width: "13%", render: (record) => TYPE_LABELS[record.type].one },
    { key: "account", header: "CONTA", width: "19%", render: (record) => accountName(record.accountId) },
    { key: "date", header: "DATA", width: "12%", tabular: true, render: (record) => formatDay(record.date) },
    { key: "amount", header: "VALOR", width: "14%", align: "right", tabular: true, render: (record) => <b>{moneyText(record.amount)}</b> },
  ];

  const companyColumns: DenseColumn<StampBatchItem>[] = [
    { key: "person", header: "PESSOA OU DESCRIÇÃO", render: (item) => <NeededName item={item} records={records} need={need} /> },
    { key: "type", header: "TIPO", width: "16%", render: (item) => TYPE_LABELS[item.type].one },
    { key: "date", header: "DATA", width: "14%", tabular: true, render: (item) => formatDay(records[recordKey(item)]?.date ?? null) },
    { key: "amount", header: "VALOR", width: "16%", align: "right", tabular: true, render: (item) => <b>{moneyText(records[recordKey(item)]?.amount)}</b> },
  ];

  const destinations = (batch: StampBatch) => [...new Set(batch.items.filter((item) => item.status !== "excluded").map((item) => yardName(item.yardId)))];
  const batchColumns: DenseColumn<StampBatch>[] = [
    { key: "at", header: "APLICADO EM", width: "18%", tabular: true, render: (batch) => <b>{formatMoment(batch.appliedAt)}</b> },
    { key: "mode", header: "COMO", width: "16%", render: (batch) => (batch.mode === "manual" ? "À mão" : "Origem certa") },
    { key: "yards", header: "PARA", render: (batch) => destinations(batch).join(", ") },
    { key: "count", header: "REGISTROS", width: "13%", align: "right", tabular: true, render: (batch) => batch.items.filter((item) => item.status !== "excluded").length },
    { key: "status", header: "SITUAÇÃO", width: "16%", render: (batch) => <BatchStatus batch={batch} /> },
  ];

  const chosen = toDecide.filter((record) => selected.includes(recordKey(record)));
  const filterText = [formerOnly ? "conta antiga" : null, type ? TYPE_LABELS[type].many.toLocaleLowerCase("pt-BR") : null].filter(Boolean).join(" · ");

  return (
    <div className="sem-patio">
      <Header
        actions={
          <button type="button" className="pat-btn pat-btn--primary" disabled={busy} onClick={() => void simulate()}>
            <Play size={15} aria-hidden="true" />
            {busy && view === "certain" ? "Simulando…" : draft ? "Simular de novo" : "Simular lote"}
          </button>
        }
      />

      {message ? (
        <div role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "pat-banner pat-banner--error" : "pat-banner pat-banner--info"}>
          <span>{message.text}</span>
          <button type="button" className="pat-link" onClick={() => setMessage(null)}>
            Fechar
          </button>
        </div>
      ) : null}
      {totals.failed && totals.items ? <StaleDataBanner lastUpdatedAt={totals.at} onRetry={() => void refreshAll()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard
          icon={CheckCircle2}
          iconColor="var(--ps-ok)"
          iconBg="var(--ps-ok-fundo)"
          value={certainCount ?? "—"}
          label={VIEW_LABELS.certain}
          hint={draft ? "registros na simulação" : "simule para ver a lista"}
          pressed={view === "certain"}
          onClick={() => choose("certain")}
          ariaLabel={`Origem certa: ${certainCount === null ? "ainda não simulada" : recordsText(certainCount)} — filtrar a lista`}
        />
        <KpiStatCard
          icon={FileQuestion}
          iconColor="var(--ps-aviso)"
          iconBg="var(--ps-aviso-fundo)"
          value={pending.loading && toDecide.length === 0 ? "…" : pending.failed ? "—" : `${toDecide.length}${hasMore ? "+" : ""}`}
          label={VIEW_LABELS.decide}
          hint={hasMore ? "lidos até agora" : certainCount === null ? "simule para separar os de origem certa" : "títulos e lançamentos"}
          pressed={view === "decide"}
          onClick={() => choose("decide")}
          ariaLabel={`Para decidir: ${recordsText(toDecide.length)}${hasMore ? " lidos até agora" : ""} — filtrar a lista`}
        />
        <KpiStatCard
          icon={Building2}
          iconColor="var(--color-status-info)"
          iconBg="color-mix(in srgb, var(--color-status-info) 12%, transparent)"
          value={batches.loading ? "…" : companyItems.length}
          label={COMPANY_LABEL}
          hint="nos lotes feitos neste navegador"
          pressed={view === "company"}
          onClick={() => choose("company")}
          ariaLabel={`${COMPANY_LABEL}: ${recordsText(companyItems.length)} — filtrar a lista`}
        />
        <KpiStatCard
          icon={History}
          iconColor="var(--color-status-info)"
          iconBg="color-mix(in srgb, var(--color-status-info) 12%, transparent)"
          value={batches.loading ? "…" : batches.items.length}
          label={VIEW_LABELS.batches}
          hint="feitos neste navegador"
          pressed={view === "batches"}
          onClick={() => choose("batches")}
          ariaLabel={`Lotes aplicados: ${batches.items.length} — ver a lista`}
        />
      </div>

      <section className="financeiro-bc__panel" aria-label={VIEW_LABELS[view]}>
        <div className="financeiro-bc__toolbar">
          <b className="sem-patio__title">{VIEW_LABELS[view]}</b>
          {view === "certain" && draft && draft.families.length > 0 ? (
            <button type="button" className="pat-btn pat-btn--primary sem-patio__main" disabled={busy} onClick={() => setConfirming(true)}>
              Conferir e aplicar
            </button>
          ) : null}
          {view === "decide" ? (
            <button type="button" className="pat-btn pat-btn--primary sem-patio__main" disabled={chosen.length === 0} onClick={() => openDecision(chosen)}>
              {chosen.length === 0 ? "Selecione para decidir" : `Decidir ${recordsText(chosen.length)}`}
            </button>
          ) : null}
        </div>

        {view !== "batches" ? (
          <div className="financeiro-bc__blocks" role="group" aria-label="Sem pátio hoje, por tipo">
            {RECORD_TYPES.map((item) => {
              const total = totalOf(item);
              return (
                <button key={item} type="button" className="financeiro-bc__block" aria-pressed={type === item} aria-label={`${TYPE_LABELS[item].many} sem pátio: ${total ? `${total.count}, ${moneyText(total.amount)}` : "indisponível"} — filtrar a lista`} onClick={() => setType(type === item ? null : item)}>
                  {TYPE_LABELS[item].many}
                  <b>{total ? total.count.toLocaleString("pt-BR") : totals.failed ? "—" : "…"}</b>
                  {total ? <span className="pat-cell-muted">{moneyText(total.amount)}</span> : null}
                </button>
              );
            })}
            {view === "certain" && former.length > 0 ? (
              <button type="button" className="financeiro-bc__block" aria-pressed={formerOnly} onClick={() => setFormerOnly(!formerOnly)}>
                Conta antiga
                <b>{countRecords(former)}</b>
              </button>
            ) : null}
            <span className="sem-patio__blocks-note">{totals.items ? "Tudo o que está sem pátio hoje." : totals.failed ? "O total sem pátio não respondeu." : "Carregando o total…"}</span>
          </div>
        ) : null}
        <FilterChip
          label={filterText || null}
          onClear={() => {
            setType(null);
            setFormerOnly(false);
          }}
        />

        {view === "certain" ? (
          busy && !draft ? (
            <LoadingRows />
          ) : !draft ? (
            <EmptyRows>Toque em “Simular lote” para o sistema mostrar os registros com origem certa. Simular não grava nada.</EmptyRows>
          ) : certainRows.length === 0 ? (
            <EmptyRows>{filterText ? "Nenhum registro da simulação com este filtro." : "Nenhum registro com origem certa agora. O que falta está em “Para decidir”."}</EmptyRows>
          ) : (
            <PagedList
              key={`${draft.batchId}:${filterText}`}
              rows={certainRows}
              columns={familyColumns}
              keyForRow={(family) => family.familyId}
              noun={["conjunto", "conjuntos"]}
              cellTitle={(family, key) => (key === "yard" ? yardName(family.yardId) : key === "origin" ? ORIGIN_LABELS[family.origin] : key === "person" ? (records[recordKey(mainRecord(family.items))]?.person ?? undefined) : undefined)}
              renderDetail={(family) => (
                <FamilyDetail family={family} records={records} need={need} context={context} canSeeProcess={can("impound:read")} yard={yardName(family.yardId)} account={accountName(family.accountId)} busy={busy} onTakeOut={() => void takeOut([family])} />
              )}
            />
          )
        ) : null}

        {view === "decide" ? (
          pending.failed ? (
            <LoadFailed what="os registros sem pátio" onRetry={() => void loadPending(pending.next)} />
          ) : type === "cheque" ? (
            <EmptyRows>A lista de cheques ainda não diz quais estão sem pátio. O cheque ligado a um título segue o pátio do título; os compensados com origem certa aparecem na simulação.</EmptyRows>
          ) : decideRows.length === 0 && pending.loading ? (
            <LoadingRows />
          ) : (
            <>
              {decideRows.length === 0 ? (
                <EmptyRows>{hasMore ? "Nenhum registro sem pátio no que foi lido até agora." : "Nenhum título ou lançamento para decidir."}</EmptyRows>
              ) : (
                <PagedList
                  key={filterText}
                  rows={decideRows}
                  columns={recordColumns}
                  keyForRow={recordKey}
                  noun={["registro", "registros"]}
                  cellTitle={(record, key) => (key === "person" ? (record.person ?? undefined) : key === "account" ? accountName(record.accountId) : undefined)}
                  renderDetail={(record) => <RecordDetail record={record} account={accountName(record.accountId)} onDecide={() => openDecision([record])} />}
                />
              )}
              {hasMore ? (
                <div className="sem-patio__more">
                  <button type="button" className="pat-btn" disabled={pending.loading} onClick={() => void loadPending(pending.next)}>
                    {pending.loading ? "Lendo…" : "Ler mais registros"}
                  </button>
                </div>
              ) : null}
            </>
          )
        ) : null}

        {view === "company" ? (
          batches.loading ? (
            <LoadingRows />
          ) : batches.failed && companyRows.length === 0 ? (
            <LoadFailed what="os lotes" onRetry={() => void loadBatches()} />
          ) : companyRows.length === 0 ? (
            <EmptyRows>Nenhum registro marcado como geral da empresa neste navegador.</EmptyRows>
          ) : (
            <PagedList
              key={filterText}
              rows={companyRows}
              columns={companyColumns}
              keyForRow={recordKey}
              noun={["registro", "registros"]}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <LinkedRecords items={[item]} records={records} />
                  <p className="sem-patio__note">Fica sem pátio porque é despesa ou receita da empresa toda. Quem só vê um pátio não enxerga este registro.</p>
                </div>
              )}
            />
          )
        ) : null}

        {view === "batches" ? (
          batches.loading ? (
            <LoadingRows />
          ) : batches.failed && batches.items.length === 0 ? (
            <LoadFailed what="os lotes" onRetry={() => void loadBatches()} />
          ) : (
            <>
              <p className="financeiro-bc__note">Aparecem aqui os lotes que você aplicou neste navegador. Os de outra pessoa ou de outro computador ainda não são listados.</p>
              {batches.items.length === 0 ? (
                <EmptyRows>Nenhum lote aplicado neste navegador.</EmptyRows>
              ) : (
                <PagedList
                  rows={batches.items}
                  columns={batchColumns}
                  keyForRow={(batch) => batch.id}
                  noun={["lote", "lotes"]}
                  cellTitle={(batch, key) => (key === "yards" ? destinations(batch).join(", ") : undefined)}
                  renderDetail={(batch) => <BatchDetail batch={batch} records={records} need={need} reason={readKnownBatches(scope).find((known) => known.id === batch.id)?.reason ?? null} yardName={yardName} onUndo={() => setUndoing(batch)} />}
                />
              )}
            </>
          )
        ) : null}
      </section>

      {confirming && draft ? <ApplyDialog key={draft.batchId} draft={draft} yardName={yardName} onApply={(reason) => apply(draft, reason, null)} onTakeOutFormer={() => takeOut(former)} onClose={() => setConfirming(false)} onOutdated={(text) => { setConfirming(false); setDraft(null); setMessage({ tone: "error", text }); void refreshAll(); }} /> : null}
      {deciding ? (
        <ManualDialog
          key={deciding.map(recordKey).join("|")}
          records={deciding}
          hint={deciding.length <= 3 ? [...new Set(deciding.map((record) => record.hint))].join(" ") : null}
          yards={yards}
          yardName={yardName}
          onRetryYards={() => void loadYards()}
          onSimulate={(yardId) => simulateManual(context, deciding, yardId)}
          onApply={(batch, reason) => apply(batch, null, reason)}
          onClose={() => setDeciding(null)}
        />
      ) : null}
      {undoing ? (
        <UndoDialog
          key={undoing.id}
          batch={undoing}
          onClose={() => setUndoing(null)}
          onUndo={async (reason) => {
            const result = await undoBatch(context, undoing.id, reason);
            const why = [...new Set(result.kept.flatMap((item) => (item.reason ? [KEPT_LABELS[item.reason]] : [])))].join("; ");
            const some = result.kept.length > 0;
            afterWrite(some ? `Lote desfeito em parte: ${plural(result.kept.length, "conjunto continuou marcado", "conjuntos continuaram marcados")}${why ? ` (${why})` : ""}.` : "Lote desfeito. Os registros voltaram a ficar sem pátio.");
          }}
        />
      ) : null}
    </div>
  );
}

function BatchStatus({ batch }: { readonly batch: StampBatch }) {
  if (batch.status === "applied") return <StatusPill sm label="Aplicado" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" />;
  const partial = batch.items.some((item) => item.status === "kept");
  return <StatusPill sm label={partial ? "Desfeito em parte" : "Desfeito"} bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" />;
}

type Records = Readonly<Record<string, StampRecord | null>>;
type Need = (refs: readonly StampRecordRef[]) => void;

/** O nome de um registro que o lote só cita: pede a leitura quando a linha aparece. */
function NeededName({ item, records, need }: { readonly item: StampRecordRef; readonly records: Records; readonly need: Need }) {
  const record = records[recordKey(item)];
  useEffect(() => {
    if (record === undefined) need([item]);
  }, [item, need, record]);
  return <RecordName item={item} record={record} />;
}

function useNeeded(items: readonly StampRecordRef[], records: Records, need: Need) {
  useEffect(() => {
    need(items.filter((item) => records[recordKey(item)] === undefined));
  }, [items, records, need]);
}

function FamilyDetail({ family, records, need, context, canSeeProcess, yard, account, busy, onTakeOut }: { readonly family: StampFamily; readonly records: Records; readonly need: Need; readonly context: YardStampsApiContext; readonly canSeeProcess: boolean; readonly yard: string; readonly account: string; readonly busy: boolean; readonly onTakeOut: () => void }) {
  useNeeded(family.items, records, need);
  const [vehicle, setVehicle] = useState<string | null>(null);
  const processId = canSeeProcess ? family.processId : null;
  useEffect(() => {
    if (!processId) return undefined;
    let alive = true;
    getProcess(context, processId).then(
      (process) => {
        if (alive) setVehicle([process?.vehiclePlate, process?.vehicleBrand, process?.vehicleModel].filter(Boolean).join(" · ") || "Veículo sem placa informada");
      },
      () => {
        if (alive) setVehicle("Não foi possível ler o veículo");
      },
    );
    return () => {
      alive = false;
    };
  }, [context, processId]);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Pátio">{yard}</DetailProp>
          <DetailProp label="Prova da origem">{ORIGIN_PROOFS[family.origin]}</DetailProp>
          {processId ? (
            <DetailProp label="Veículo">
              {vehicle ?? "Carregando…"}{" "}
              <Link className="pat-link" to={`/patios/processos/${processId}`}>
                Ver o processo
              </Link>
            </DetailProp>
          ) : null}
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Conta">{account}</DetailProp>
          <DetailProp label="Data">{formatDay(family.occurredAt)}</DetailProp>
          {family.formerAccount ? <DetailProp label="Atenção">A conta não recebe mais deste pátio. Para marcar, é preciso confirmar com justificativa.</DetailProp> : null}
        </div>
      </div>
      <LinkedRecords items={family.items} records={records} />
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn" disabled={busy} onClick={onTakeOut}>
          Tirar do lote
        </button>
      </div>
    </div>
  );
}

function RecordDetail({ record, account, onDecide }: { readonly record: StampRecord; readonly account: string; readonly onDecide: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo">{TYPE_LABELS[record.type].one}</DetailProp>
          <DetailProp label="Documento">{record.document ?? "Não informado"}</DetailProp>
          <DetailProp label="Conta">{account}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Prova da origem">Sem prova: decida.</DetailProp>
          <DetailProp label="Indício">{record.hint}</DetailProp>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--primary" onClick={onDecide}>
          Decidir este registro
        </button>
      </div>
    </div>
  );
}

function BatchDetail({ batch, reason, records, need, yardName, onUndo }: { readonly batch: StampBatch; readonly reason: string | null; readonly records: Records; readonly need: Need; readonly yardName: (id: string | null) => string; readonly onUndo: () => void }) {
  const [all, setAll] = useState(false);
  const families = useMemo(() => familiesOf(batch.items), [batch.items]);
  const shown = useMemo(() => (all ? families : families.slice(0, 10)), [all, families]);
  const items = useMemo(() => shown.flat(), [shown]);
  useNeeded(items, records, need);
  return (
    <div className="pat-ab-detail-content">
      {reason ? <DetailProp label="Motivo da escolha">{`${reason} (guardado só neste navegador)`}</DetailProp> : null}
      {shown.map((family, index) => (
        <div key={family[0].familyId}>
          {index === 0 || shown[index - 1][0].yardId !== family[0].yardId ? <b className="sem-patio__group">{yardName(family[0].yardId)}</b> : null}
          <LinkedRecords items={family} records={records} />
        </div>
      ))}
      <div className="pat-ab-detail-actions">
        {batch.status === "applied" ? (
          <button type="button" className="pat-btn" onClick={onUndo}>
            Desfazer lote
          </button>
        ) : null}
        {families.length > shown.length ? (
          <button type="button" className="pat-btn" onClick={() => setAll(true)}>
            {`Mostrar os outros ${families.length - shown.length}`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Destinations({ families, yardName }: { readonly families: readonly StampFamily[]; readonly yardName: (id: string | null) => string }) {
  return (
    <ul className="sem-patio__linked">
      {byDestination(families).map((item) => (
        <li key={item.yardId ?? "company"}>
          <b>{yardName(item.yardId)}</b>
          <span className="sem-patio__money">{recordsText(item.count)}</span>
        </li>
      ))}
    </ul>
  );
}

function ReasonField({ label, help, value, onChange }: { readonly label: string; readonly help: string; readonly value: string; readonly onChange: (value: string) => void }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      <textarea className="ui-input sem-patio__reason" rows={3} maxLength={REASON_MAX} value={value} onChange={(event) => onChange(event.currentTarget.value)} />
      <small>{help}</small>
    </label>
  );
}

/** Envio com trava contra clique duplo e a recusa do servidor em texto de negócio. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const submit = async (work: () => Promise<void>, onError?: (reason: string | null, text: string) => boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      const text = stampErrorMessage(cause);
      if (!onError?.(stampErrorReason(cause), text)) setError(text);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function DialogFooter({ error, onClose, children }: { readonly error: string | null; readonly onClose: () => void; readonly children: ReactNode }) {
  return (
    <div className="sem-patio__footer">
      {error ? (
        <p role="alert" className="pat-banner pat-banner--error">
          {error}
        </p>
      ) : null}
      <button type="button" className="pat-btn" onClick={onClose}>
        Voltar
      </button>
      {children}
    </div>
  );
}

function ApplyDialog({ draft, yardName, onApply, onTakeOutFormer, onClose, onOutdated }: { readonly draft: StampDraft; readonly yardName: (id: string | null) => string; readonly onApply: (formerAccountReason: string | null) => Promise<void>; readonly onTakeOutFormer: () => Promise<void>; readonly onClose: () => void; readonly onOutdated: (text: string) => void }) {
  const former = draft.families.filter((family) => family.formerAccount);
  const [refusedAccount, setRefusedAccount] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit();
  const needsReason = former.length > 0 || refusedAccount;
  const yardCount = byDestination(draft.families).length;
  return (
    <Modal title="Aplicar o lote" size="lg" open onClose={onClose}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{`${recordsText(countRecords(draft.families))} para ${plural(yardCount, "pátio", "pátios")}.`}</p>
          <Destinations families={draft.families} yardName={yardName} />
          <p className="sem-patio__note">Só o pátio muda. Valor, data, conta e situação continuam iguais, e o lote pode ser desfeito depois.</p>
        </div>
        {needsReason ? (
          <div>
            <p className="pat-banner pat-banner--warning">
              {former.length > 0 ? `Conta antiga: ${recordsText(countRecords(former))} em conta que não recebe mais do pátio.` : "Há registros em conta que não recebe mais do pátio."}
            </p>
            <label className="sem-patio__check">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} />
              Confirmo que a conta era deste pátio na época
            </label>
            <ReasonField label="Justificativa (obrigatória)" help="Pelo menos 10 letras. Vale para todos os registros de conta antiga do lote." value={reason} onChange={setReason} />
            {former.length > 0 && former.length < draft.families.length ? (
              <button type="button" className="pat-link" disabled={busy} onClick={() => void onTakeOutFormer()}>
                Tirar os de conta antiga e seguir com o resto
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <DialogFooter error={error} onClose={onClose}>
        <button
          type="button"
          className="pat-btn pat-btn--primary"
          disabled={busy || (needsReason && !(confirmed && validReason(reason)))}
          onClick={() =>
            void submit(
              () => onApply(needsReason ? reason.trim() : null),
              (code, text) => {
                if (code === "account_not_linked_to_yard") setRefusedAccount(true);
                if (code !== "batch_outdated" && code !== "stamp_conflict" && code !== "batch_already_applied") return false;
                onOutdated(text);
                return true;
              },
            )
          }
        >
          {busy ? "Aplicando…" : "Aplicar lote"}
        </button>
      </DialogFooter>
    </Modal>
  );
}

const COMPANY_VALUE = "company";

function ManualDialog({ records, hint, yards, yardName, onRetryYards, onSimulate, onApply, onClose }: { readonly records: readonly StampRecord[]; readonly hint: string | null; readonly yards: { readonly items: readonly YardItem[]; readonly loading: boolean; readonly failed: boolean }; readonly yardName: (id: string | null) => string; readonly onRetryYards: () => void; readonly onSimulate: (yardId: string | null) => Promise<StampDraft>; readonly onApply: (batch: StampDraft, reason: string) => Promise<void>; readonly onClose: () => void }) {
  const [yardId, setYardId] = useState(""); // sem patio marcado
  const [reason, setReason] = useState("");
  const [batch, setBatch] = useState<StampDraft | null>(null);
  const { busy, error, submit } = useSubmit();
  return (
    <Modal title={batch ? "Confira antes de marcar" : "Decidir o pátio"} size="lg" open onClose={onClose}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{recordsText(records.length)}</p>
          <LinkedRecords items={records} records={Object.fromEntries(records.map((record) => [recordKey(record), record]))} />
          <p className="sem-patio__note">{hint ? `Indício: ${hint}` : "Abra cada linha da lista para ver o indício. O sistema não sugere o pátio."}</p>
        </div>
        {batch ? (
          <div>
            <p className="sem-patio__lead">Vai ficar em</p>
            <Destinations families={batch.families} yardName={yardName} />
            <p className="sem-patio__note">{`Motivo: ${reason.trim()}`}</p>
            <p className="sem-patio__note">Só o pátio muda. O lote pode ser desfeito depois.</p>
          </div>
        ) : (
          <div>
            <label className="ui-field">
              <span>De qual pátio é este dinheiro?</span>
              <select className="ui-input" value={yardId} disabled={yards.loading || yards.failed} onChange={(event) => setYardId(event.currentTarget.value)}>
                <option value="">{yards.loading ? "Carregando os pátios…" : "Escolha"}</option>
                <option value={COMPANY_VALUE}>{`${COMPANY_LABEL} (de nenhum pátio)`}</option>
                {yards.items.map((yard) => (
                  <option key={yard.id} value={yard.id}>
                    {yard.active ? yard.name : `${yard.name} (desativado)`}
                  </option>
                ))}
              </select>
            </label>
            {yards.failed ? (
              <p role="alert" className="pat-banner pat-banner--error">
                Não foi possível carregar os pátios.
                <button type="button" className="pat-link" onClick={onRetryYards}>
                  Tentar novamente
                </button>
              </p>
            ) : null}
            <ReasonField label="Motivo da escolha (obrigatório)" help="Pelo menos 10 letras. Por enquanto, fica guardado só neste navegador, junto do lote." value={reason} onChange={setReason} />
          </div>
        )}
      </div>
      <DialogFooter error={error} onClose={batch ? () => setBatch(null) : onClose}>
        {batch ? (
          <button
            type="button"
            className="pat-btn pat-btn--primary"
            disabled={busy}
            onClick={() =>
              void submit(
                () => onApply(batch, reason.trim()),
                (code) => {
                  // Mudou no meio do caminho: volta à escolha, que simula de novo.
                  if (code === "batch_outdated" || code === "stamp_conflict" || code === "account_not_linked_to_yard" || code === "family_yard_mismatch") setBatch(null);
                  return false;
                },
              )
            }
          >
            {busy ? "Marcando…" : "Marcar"}
          </button>
        ) : (
          <button type="button" className="pat-btn pat-btn--primary" disabled={busy || yardId === "" || !validReason(reason)} onClick={() => void submit(async () => setBatch(await onSimulate(yardId === COMPANY_VALUE ? null : yardId)))}>
            {busy ? "Conferindo…" : "Conferir"}
          </button>
        )}
      </DialogFooter>
    </Modal>
  );
}

function UndoDialog({ batch, onUndo, onClose }: { readonly batch: StampBatch; readonly onUndo: (reason: string) => Promise<void>; readonly onClose: () => void }) {
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit();
  const count = batch.items.filter((item) => item.status === "applied").length;
  return (
    <Modal title="Desfazer o lote" size="lg" open onClose={onClose}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{`${recordsText(count)} do lote de ${formatMoment(batch.appliedAt)}`}</p>
          <p className="sem-patio__note">Os registros voltam a ficar sem pátio. O que foi usado depois de marcado (pago, conciliado ou alterado) continua como está, e a tela diz por quê.</p>
        </div>
        <ReasonField label="Motivo (obrigatório)" help="Pelo menos 10 letras. O motivo fica guardado no histórico do lote." value={reason} onChange={setReason} />
      </div>
      <DialogFooter error={error} onClose={onClose}>
        <button type="button" className="pat-btn pat-btn--primary" disabled={busy || !validReason(reason)} onClick={() => void submit(() => onUndo(reason.trim()))}>
          {busy ? "Desfazendo…" : "Desfazer lote"}
        </button>
      </DialogFooter>
    </Modal>
  );
}
