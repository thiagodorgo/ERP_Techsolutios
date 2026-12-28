import { CheckCircle2, FileQuestion, History, Building2, Landmark, Play, UserRound } from "lucide-react";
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
  AmountsByType,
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
import { PeriodFields, PersonDialog, periodProblem, type PeopleAccess } from "./YardStampsFilters";
import {
  applyBatch,
  excludeFamilies,
  getPendingTotals,
  getStampBatch,
  getStampRecord,
  hasFilters,
  isStampConflict,
  listPendingRefs,
  listStampBatches,
  MAX_FAMILIES,
  NO_FILTERS,
  recordKey,
  reconcileStampDraft,
  simulateCertain,
  simulateManual,
  stampErrorMessage,
  stampErrorReason,
  undoBatch,
  type PersonOption,
} from "./yard-stamps.service";
import type { PendingFilters, PendingTotal, StampBatch, StampBatchItem, StampBatchSummary, StampDraft, StampFamily, StampRecord, StampRecordRef, StampRecordType, YardStampsApiContext } from "./yard-stamps.types";

// B-SEG-FINANCEIRO-CARIMBO (F2) — a tela "Sem pátio" do Financeiro (`/finance?aba=sem-patio`). Tela-modelo:
// `modules/finance/cheques/ChequesPage.tsx` (blocos que filtram, linha de uma altura que abre o detalhe, estados §7).
// Uma aparência só. A pessoa simula, confere e aplica o que tem origem certa; o resto ela decide à mão. Nada é gravado
// sem confirmação, nenhum pátio vem marcado e todo dinheiro mostrado vem do servidor.

const REASON_MIN = 10;
const REASON_MAX = 1000;
const validReason = (value: string) => value.trim().length >= REASON_MIN && value.trim().length <= REASON_MAX;
/** A mesma regra do servidor para o motivo da escolha à mão: sem caracteres de controle (nem quebra de linha). */
const validChoiceReason = (value: string) => validReason(value) && !/\p{Cc}/u.test(value.trim());

type View = "certain" | "decide" | "company" | "batches";
type Message = { readonly tone: "error" | "info"; readonly text: string };

function uncertainWrite(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status === 408 || status >= 500;
}

const VIEW_LABELS: Readonly<Record<View, string>> = {
  certain: "Origem certa",
  decide: "Para decidir",
  company: COMPANY_LABEL,
  batches: "Lotes aplicados",
};

const RECORD_TYPES: readonly StampRecordType[] = ["title", "entry", "cheque"];
/** Quantas leituras de registro andam ao mesmo tempo. */
const READS_AT_ONCE = 6;

type Totals = { readonly items: readonly PendingTotal[] | null; readonly failed: boolean; readonly at: string | null };
const NO_TOTALS: Totals = { items: null, failed: false, at: null };
const companyCount = (batch: StampBatchSummary) => batch.countsByYard.find((item) => item.yardId === null)?.count ?? 0;

/** Junta a página nova sem repetir: a fila pode andar entre uma leitura e outra. */
function append<T>(current: readonly T[], added: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const known = new Set(current.map(keyOf));
  return [...current, ...added.filter((item) => !known.has(keyOf(item)))];
}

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
  const userId = session?.user?.id ?? "";

  const [view, setView] = useState<View>("certain");
  const [type, setType] = useState<StampRecordType | null>(null);
  const [filters, setFilters] = useState<PendingFilters>(NO_FILTERS);
  const [period, setPeriod] = useState<{ readonly from: string; readonly to: string }>({ from: "", to: "" });
  const [person, setPerson] = useState<PersonOption | null>(null);
  const [peopleAccessAtOpen, setPeopleAccessAtOpen] = useState<PeopleAccess | null>(null);
  const canSearchPeople = { customers: can("customers:read"), suppliers: can("suppliers:read") };
  const lostPeopleAccess = peopleAccessAtOpen !== null && (
    (peopleAccessAtOpen.customers && !canSearchPeople.customers) ||
    (peopleAccessAtOpen.suppliers && !canSearchPeople.suppliers)
  );
  const personAllowed = person === null || (person.kind === "Cliente" ? canSearchPeople.customers : canSearchPeople.suppliers);
  const [totals, setTotals] = useState<Totals>(NO_TOTALS);
  const [filteredTotals, setFilteredTotals] = useState<Totals>(NO_TOTALS);
  const [forbidden, setForbidden] = useState(false);
  const [pending, setPending] = useState<{ readonly refs: readonly StampRecordRef[]; readonly nextOffset: number | null; readonly loading: boolean; readonly failed: boolean }>({ refs: [], nextOffset: 0, loading: true, failed: false });
  const [yards, setYards] = useState<{ readonly items: readonly YardItem[]; readonly loading: boolean; readonly failed: boolean }>({ items: [], loading: true, failed: false });
  const [batches, setBatches] = useState<{ readonly items: readonly StampBatchSummary[]; readonly total: number; readonly loading: boolean; readonly failed: boolean }>({ items: [], total: 0, loading: true, failed: false });
  const [details, setDetails] = useState<Readonly<Record<string, StampBatch | null>>>({});
  const [records, setRecords] = useState<Readonly<Record<string, StampRecord | null>>>({});
  const [draft, setDraft] = useState<StampDraft | null>(null);
  const [formerOnly, setFormerOnly] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [writing, setWriting] = useState(false);
  const [retryRead, setRetryRead] = useState<(() => Promise<void>) | null>(null);
  const writeInProgress = useRef(false);
  const busy = writing || retryRead !== null;
  const [message, setMessage] = useState<Message | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deciding, setDeciding] = useState<readonly StampRecordRef[] | null>(null);
  const [manualReview, setManualReview] = useState<{ readonly batch: StampDraft; readonly reason: string } | null>(null);
  const [undoing, setUndoing] = useState<StampBatch | null>(null);

  useEffect(() => {
    if (lostPeopleAccess) setPeopleAccessAtOpen(null);
    if (!personAllowed) {
      setPerson(null);
      setSelected([]);
      setFilters((current) => ({ ...current, partyId: null }));
    }
  }, [lostPeopleAccess, personAllowed]);

  // Qualquer 403 quer dizer que a permissão ou o alcance mudou: a tela inteira (e a janela aberta) sai.
  const noteForbidden = useCallback((error: unknown) => {
    if ((error as { status?: unknown } | null)?.status === 403) setForbidden(true);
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

  // Só vale a resposta do último pedido: trocar de filtro ou de tipo depressa não mistura números nem listas.
  const filterAsk = useRef(0);
  const loadFilteredTotals = useCallback(async () => {
    const ask = ++filterAsk.current;
    setFilteredTotals(NO_TOTALS);
    if (!hasFilters(filters)) return;
    const result = await getPendingTotals(context, filters).then(
      (items): Totals => ({ items, failed: false, at: null }),
      (error): Totals => {
        noteForbidden(error);
        return { ...NO_TOTALS, failed: true };
      },
    );
    if (ask === filterAsk.current) setFilteredTotals(result);
  }, [context, filters, noteForbidden]);

  // Na fila o tipo é filtro do servidor; nas outras listas ele filtra o que já foi lido.
  const pendingType = view === "decide" ? type : null;
  const pendingAsk = useRef(0);
  const loadPending = useCallback(
    async (offset: number) => {
      const ask = ++pendingAsk.current;
      setPending((current) => ({ refs: offset === 0 ? [] : current.refs, nextOffset: offset, loading: true, failed: false }));
      try {
        const page = await listPendingRefs(context, pendingType, offset, filters);
        if (ask === pendingAsk.current) setPending((current) => ({ refs: append(current.refs, page.refs, recordKey), nextOffset: page.nextOffset, loading: false, failed: false }));
      } catch (error) {
        noteForbidden(error);
        if (ask === pendingAsk.current) setPending((current) => ({ ...current, loading: false, failed: true }));
      }
    },
    [context, pendingType, filters, noteForbidden],
  );

  const loadYards = useCallback(async () => {
    setYards((current) => ({ ...current, loading: true, failed: false }));
    try {
      setYards({ items: await listAllYards(context), loading: false, failed: false });
    } catch {
      setYards({ items: [], loading: false, failed: true });
    }
  }, [context]);

  const batchAsk = useRef(0);
  const loadBatches = useCallback(
    async (offset: number) => {
      const ask = ++batchAsk.current;
      setBatches((current) => ({ ...current, loading: true, failed: false }));
      try {
        const page = await listStampBatches(context, offset);
        if (ask === batchAsk.current) setBatches((current) => ({ items: offset === 0 ? page.items : append(current.items, page.items, (batch) => batch.id), total: page.total, loading: false, failed: false }));
      } catch {
        if (ask === batchAsk.current) setBatches((current) => ({ ...current, loading: false, failed: true }));
      }
    },
    [context],
  );

  useEffect(() => void loadTotals(), [loadTotals]);
  useEffect(() => void loadYards(), [loadYards]);
  useEffect(() => void loadBatches(0), [loadBatches]);
  useEffect(() => void loadPending(0), [loadPending]);
  useEffect(() => void loadFilteredTotals(), [loadFilteredTotals]);

  /** Relê tudo do servidor e esquece o que estava na tela. */
  const refreshAll = () => {
    setSelected([]);
    setRecords({});
    setDetails({});
    return Promise.all([loadTotals(), loadFilteredTotals(), loadPending(0), loadBatches(0)]);
  };

  // A fila e os lotes só trazem a referência de cada registro: pessoa, valor e data são lidos quando a linha ou o
  // detalhe aparece, poucos por vez.
  const reads = useRef({ asked: new Set<string>(), queue: [] as (() => Promise<void>)[], running: 0 });
  const readSoon = useCallback((key: string, work: () => Promise<void>) => {
    const state = reads.current;
    if (state.asked.has(key)) return;
    state.asked.add(key);
    state.queue.push(() => work().finally(() => state.asked.delete(key)));
    const next = () => {
      const job = state.running < READS_AT_ONCE ? state.queue.shift() : undefined;
      if (!job) return;
      state.running += 1;
      void job().finally(() => {
        state.running -= 1;
        next();
      });
    };
    next();
  }, []);
  const need = useCallback(
    (refs: readonly StampRecordRef[]) => {
      for (const ref of refs) {
        const key = recordKey(ref);
        readSoon(key, async () => {
          const record = await getStampRecord(context, ref).catch(() => null);
          setRecords((current) => ({ ...current, [key]: record }));
        });
      }
    },
    [context, readSoon],
  );
  const needBatch = useCallback(
    (id: string) =>
      readSoon(`batch:${id}`, async () => {
        const batch = await getStampBatch(context, id).catch((error: unknown) => {
          noteForbidden(error);
          return null;
        });
        setDetails((current) => ({ ...current, [id]: batch }));
      }),
    [context, noteForbidden, readSoon],
  );

  // O que ficou marcado como geral da empresa sai dos lotes por inteiro: os desfeitos também, porque parte pode ter continuado.
  const companyBatches = useMemo(() => batches.items.filter((batch) => companyCount(batch) > 0), [batches.items]);
  useEffect(() => {
    for (const batch of companyBatches) if (details[batch.id] === undefined) needBatch(batch.id);
  }, [companyBatches, details, needBatch]);

  const yardName = useCallback(
    (id: string | null) => (id === null ? COMPANY_LABEL : (yards.items.find((yard) => yard.id === id)?.name ?? (yards.loading ? "Carregando…" : "Pátio não listado"))),
    [yards],
  );
  const accountName = (id: string | null) => (id === null ? "—" : (accounts.items.find((account) => account.id === id)?.name ?? (accounts.loading ? "Carregando…" : "Conta não listada")));

  const companyItems = companyBatches.flatMap((batch) => (details[batch.id]?.items ?? []).filter((item) => item.yardId === null && (item.status === "applied" || item.status === "kept")));
  const companyPending = companyBatches.some((batch) => details[batch.id] === undefined);
  const companyFailed = companyBatches.some((batch) => details[batch.id] === null);
  const moreBatches = batches.items.length < batches.total;

  const inDraft = useMemo(() => new Set((draft?.families ?? []).flatMap((family) => family.items).map(recordKey)), [draft]);
  const toDecide = useMemo(() => pending.refs.filter((ref) => !inDraft.has(recordKey(ref))), [pending.refs, inDraft]);

  if (forbidden) return <Forbidden />;

  const filtered = hasFilters(filters);
  const shownTotals = filtered ? filteredTotals : totals;
  const totalOf = (wanted: StampRecordType) => shownTotals.items?.find((item) => item.type === wanted) ?? null;
  const countOfType = (wanted: StampRecordType) => totals.items?.find((item) => item.type === wanted)?.count ?? 0;
  const pendingCount = totals.items ? countOfType("title") + countOfType("entry") + countOfType("cheque") : null;
  const hasMore = pending.nextOffset !== null;
  const applyFilters = (patch: Partial<PendingFilters>) => {
    setSelected([]);
    setFilters((current) => ({ ...current, ...patch }));
  };
  const clearFilters = () => {
    setSelected([]);
    setFilters((current) => (hasFilters(current) ? NO_FILTERS : current));
    setPeriod({ from: "", to: "" });
    setPerson(null);
  };
  const changePeriod = (next: { readonly from: string; readonly to: string }) => {
    setPeriod(next);
    // Período invertido não vai ao servidor: a tela avisa e mantém o último válido.
    if (!periodProblem(next)) applyFilters({ from: next.from || null, to: next.to || null });
  };
  const choose = (next: View) => {
    setMessage(null);
    setView(next);
    setType(null);
    clearFilters();
    setFormerOnly(false);
  };

  async function runWrite(work: () => Promise<void>) {
    if (writeInProgress.current) return;
    writeInProgress.current = true;
    setWriting(true);
    try {
      await work();
    } finally {
      writeInProgress.current = false;
      setWriting(false);
    }
  }

  async function simulate() {
    if (busy) return;
    await runWrite(async () => {
      setMessage(null);
      setFormerOnly(false);
      setView("certain");
      try {
        await prepareDraft((actionId) => simulateCertain(context, actionId), (batch) => {
          setView("certain");
          setDraft(batch);
        });
      } catch (error) {
        noteForbidden(error);
        setMessage({ tone: "error", text: stampErrorMessage(error) });
      }
    });
  }

  async function prepareDraft(send: (actionId: string) => Promise<StampDraft>, finish: (draft: StampDraft) => void) {
    const actionId = crypto.randomUUID();
    let receipt: StampDraft | undefined;
    try {
      receipt = await send(actionId);
    } catch (error) {
      if (!uncertainWrite(error) && (error as { status?: unknown } | null)?.status !== 429) throw error;
      // Sem o ID do lote, só a repetição com a mesma chave recupera o recibo.
      await confirmRead(async () => {
        receipt ??= await send(actionId);
        const current = await getStampBatch(context, receipt.batchId);
        return { current, receipt };
      }, async ({ current, receipt: saved }) => {
        if (current.status === "draft") finish(reconcileStampDraft(saved, current));
        else await afterWrite("O lote mudou. Confira a situação em “Lotes aplicados”.");
      });
      return;
    }
    finish(receipt);
  }

  async function takeOut(families: readonly StampFamily[]) {
    if (!draft || busy) return;
    const ids = families.map((family) => family.familyId);
    await runWrite(async () => {
      try {
        await excludeFamilies(context, draft.batchId, ids);
      } catch (error) {
        if (!uncertainWrite(error)) {
          noteForbidden(error);
          if (isStampConflict(error)) return dropAndReread(stampErrorMessage(error));
          setMessage({ tone: "error", text: stampErrorMessage(error) });
          return;
        }
      }
      await confirmRead(() => getStampBatch(context, draft.batchId), async (batch) => {
        if (batch.status !== "draft") {
          await afterWrite("O lote mudou. Confira a situação em “Lotes aplicados”.");
          return;
        }
        const next = reconcileStampDraft(draft, batch);
        const excluded = batch.items.filter((item) => item.status === "excluded" && ids.includes(item.familyId));
        setDraft(next);
        setView("certain");
        if (next.families.length === 0) setConfirming(false);
        setMessage({ tone: "info", text: excluded.length > 0 ? `${recordsText(new Set(excluded.map(recordKey)).size)} fora do lote. Nada foi gravado.` : "A exclusão não consta no lote. Confira a lista antes de continuar." });
      });
    });
  }

  function closeAll() {
    setConfirming(false);
    setDeciding(null);
    setManualReview(null);
    setUndoing(null);
    setDraft(null);
  }

  /** Depois de aplicar ou desfazer: fecha as janelas, avisa e relê tudo do servidor. */
  async function afterWrite(text: string) {
    closeAll();
    choose("batches");
    setMessage({ tone: "info", text });
    await refreshAll();
  }

  /** Os dados mudaram no servidor: larga o rascunho, avisa e relê tudo. */
  function dropAndReread(text: string) {
    closeAll();
    setMessage({ tone: "error", text });
    void refreshAll();
  }

  /** Mantém as escritas bloqueadas até uma leitura conclusiva. */
  async function confirmRead<T>(load: () => Promise<T>, finish: (result: T) => Promise<void>) {
    const read = async () => {
      try {
        await finish(await load());
        setRetryRead(null);
      } catch (error) {
        noteForbidden(error);
        closeAll();
        setMessage(null);
        setRetryRead(() => read);
      }
    };
    await read();
  }

  async function apply(batch: StampDraft, formerAccountReason: string | null, updateDraft?: (next: StampDraft) => void) {
    if (busy) return;
    await runWrite(async () => {
      let writeError: unknown;
      try {
        await applyBatch(context, batch.batchId, formerAccountReason);
      } catch (error) {
        if (!uncertainWrite(error)) throw error;
        writeError = error;
      }
      let stillDraft = false;
      await confirmRead(() => getStampBatch(context, batch.batchId), async (current) => {
        if (current.status === "draft") {
          const next = reconcileStampDraft(batch, current);
          if (updateDraft) updateDraft(next);
          else setDraft(next);
          stillDraft = true;
          setMessage({ tone: "info", text: "O lote continua em conferência. Confira a lista antes de aplicar." });
          return;
        }
        if (current.status === "undone") {
          await afterWrite("O lote já foi desfeito. Confira a situação em “Lotes aplicados”.");
          return;
        }
        const applied = current.items.filter((item) => item.status === "applied");
        const yardCount = new Set(applied.flatMap((item) => item.yardId === null ? [] : [item.yardId])).size;
        const destination = yardCount > 0 ? plural(yardCount, "pátio", "pátios") : COMPANY_LABEL;
        const partial = current.items.some((item) => item.status === "changed" || item.status === "kept");
        const count = new Set(applied.map(recordKey)).size;
        await afterWrite(partial ? "Lote aplicado em parte. Abra o lote para ver o que ficou de fora." : `Lote aplicado: ${recordsText(count)} em ${destination}.`);
      });
      if (stillDraft && writeError) throw writeError;
    });
  }

  async function undo(batch: StampBatch, reason: string) {
    if (busy) return;
    await runWrite(async () => {
      const showUndo = (kept: number, why = "") => afterWrite(kept > 0
        ? `Lote desfeito em parte: ${plural(kept, "conjunto continuou marcado", "conjuntos continuaram marcados")}${why ? ` (${why})` : ""}.`
        : "Lote desfeito. Os registros voltaram a ficar sem pátio.");
      let result;
      try {
        result = await undoBatch(context, batch.id, reason);
      } catch (error) {
        if (!uncertainWrite(error)) throw error;
        await confirmRead(() => getStampBatch(context, batch.id), async (current) => {
          if (current.status === "undone") {
            await showUndo(new Set(current.items.filter((item) => item.status === "kept").map((item) => item.familyId)).size);
          } else {
            closeAll();
            await refreshAll();
            setMessage({ tone: "info", text: "O desfazimento não consta no lote. Confira a situação antes de continuar." });
          }
        });
        return;
      }
      const why = [...new Set(result.kept.flatMap((item) => (item.reason ? [KEPT_LABELS[item.reason]] : [])))].join("; ");
      await showUndo(result.kept.length, why);
    });
  }

  const certainCount = draft ? countRecords(draft.families) : null;
  const former = draft?.families.filter((family) => family.formerAccount) ?? [];
  const certainRows = (formerOnly ? former : (draft?.families ?? [])).filter((family) => type === null || family.items.some((item) => item.type === type));
  const decideRows = toDecide;
  const companyRows = companyItems.filter((item) => type === null || item.type === type);

  const familyColumns: DenseColumn<StampFamily>[] = [
    { key: "person", header: "PESSOA", width: "24%", render: (family) => <NeededName item={mainRecord(family.items)} records={records} need={need} /> },
    { key: "origin", header: "ORIGEM", width: "22%", render: (family) => ORIGIN_LABELS[family.origin] },
    { key: "yard", header: "PÁTIO", width: "20%", render: (family) => <b>{yardName(family.yardId)}</b> },
    { key: "date", header: "DATA", width: "11%", tabular: true, render: (family) => formatDay(family.occurredAt ?? records[recordKey(mainRecord(family.items))]?.date ?? null) },
    { key: "amount", header: "VALOR", width: "13%", align: "right", tabular: true, render: (family) => <b>{moneyText(family.amount)}</b> },
    { key: "status", header: "CONTA", width: "12%", render: (family) => (family.formerAccount ? <StatusPill sm label="Conta antiga" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" /> : <span className="pat-cell-muted">Atual</span>) },
  ];

  const accountOf = (ref: StampRecordRef) => accountName(records[recordKey(ref)]?.accountId ?? null);
  const recordColumns: DenseColumn<StampRecordRef>[] = [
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
            aria-label={`Selecionar ${TYPE_LABELS[record.type].one.toLocaleLowerCase("pt-BR")} de ${records[recordKey(record)]?.person ?? "pessoa não informada"}`}
            onChange={() => setSelected((current) => (current.includes(recordKey(record)) ? current.filter((key) => key !== recordKey(record)) : [...current, recordKey(record)]))}
          />
        </label>
      ),
    },
    { key: "person", header: "PESSOA OU DESCRIÇÃO", render: (record) => <NeededName item={record} records={records} need={need} /> },
    { key: "type", header: "TIPO", width: "13%", render: (record) => TYPE_LABELS[record.type].one },
    { key: "account", header: "CONTA", width: "19%", render: (record) => accountOf(record) },
    { key: "date", header: "DATA", width: "12%", tabular: true, render: (record) => formatDay(records[recordKey(record)]?.date ?? null) },
    { key: "amount", header: "VALOR", width: "14%", align: "right", tabular: true, render: (record) => <b>{moneyText(records[recordKey(record)]?.amount)}</b> },
  ];

  const companyColumns: DenseColumn<StampBatchItem>[] = [
    { key: "person", header: "PESSOA OU DESCRIÇÃO", render: (item) => <NeededName item={item} records={records} need={need} /> },
    { key: "type", header: "TIPO", width: "16%", render: (item) => TYPE_LABELS[item.type].one },
    { key: "date", header: "DATA", width: "14%", tabular: true, render: (item) => formatDay(records[recordKey(item)]?.date ?? null) },
    { key: "amount", header: "VALOR", width: "16%", align: "right", tabular: true, render: (item) => <b>{moneyText(records[recordKey(item)]?.amount)}</b> },
  ];

  const destinations = (batch: StampBatchSummary) => batch.countsByYard.map((item) => `${yardName(item.yardId)}: ${recordsText(item.count)}`).join(", ");
  const batchColumns: DenseColumn<StampBatchSummary>[] = [
    { key: "at", header: "APLICADO EM", width: "17%", tabular: true, render: (batch) => <b>{formatMoment(batch.appliedAt)}</b> },
    { key: "by", header: "QUEM APLICOU", width: "14%", render: (batch) => (batch.appliedBy === userId ? "Você" : "Outra pessoa") },
    { key: "mode", header: "COMO", width: "11%", render: (batch) => (batch.mode === "manual" ? "À mão" : "Origem certa") },
    { key: "yards", header: "PARA", render: destinations },
    { key: "reason", header: "MOTIVO", width: "22%", render: (batch) => batch.manualReason ?? <span className="pat-cell-muted">—</span> },
    { key: "status", header: "SITUAÇÃO", width: "15%", render: (batch) => <BatchStatus batch={batch} detail={details[batch.id]} needBatch={needBatch} /> },
  ];

  const chosen = decideRows.filter((record) => selected.includes(recordKey(record)));
  const periodText = filters.from && filters.to ? `de ${formatDay(filters.from)} a ${formatDay(filters.to)}` : filters.from ? `desde ${formatDay(filters.from)}` : filters.to ? `até ${formatDay(filters.to)}` : null;
  const filterText = [
    formerOnly ? "conta antiga" : null,
    filters.accountId === null ? null : `conta ${accountName(filters.accountId)}`,
    filters.partyId === null || !personAllowed ? null : `pessoa ${person?.name ?? ""}`,
    periodText,
    type ? TYPE_LABELS[type].many.toLocaleLowerCase("pt-BR") : null,
  ].filter(Boolean).join(" · ");

  const batchesText = batches.items.length > 0 || !(batches.loading || batches.failed) ? batches.total.toLocaleString("pt-BR") : batches.failed ? "—" : "…";
  const companyText = batchesText === "—" || batchesText === "…" ? batchesText : companyPending ? "…" : companyFailed ? "—" : `${companyItems.length.toLocaleString("pt-BR")}${moreBatches ? "+" : ""}`;

  return (
    <div className="sem-patio">
      <Header
        actions={
          <button type="button" className="pat-btn pat-btn--primary" disabled={busy} onClick={() => void simulate()}>
            <Play size={15} aria-hidden="true" />
            {writing && view === "certain" ? "Simulando…" : draft ? "Simular de novo" : "Simular lote"}
          </button>
        }
      />

      {retryRead ? (
        <div role="alert" className="pat-banner pat-banner--error">
          <span>O resultado ainda não foi confirmado. Releia o lote para continuar.</span>
          <button type="button" className="pat-link" disabled={writing} onClick={() => void runWrite(retryRead)}>
            Reler lote
          </button>
        </div>
      ) : null}
      {message ? (
        <div role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "pat-banner pat-banner--error" : "pat-banner pat-banner--info"}>
          <span>{message.text}</span>
          <button type="button" className="pat-link" onClick={() => setMessage(null)}>
            Fechar
          </button>
        </div>
      ) : null}
      {totals.failed && totals.items ? <StaleDataBanner lastUpdatedAt={totals.at} onRetry={refreshAll} /> : null}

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
          value={pendingCount === null ? (totals.failed ? "—" : "…") : pendingCount.toLocaleString("pt-BR")}
          label={VIEW_LABELS.decide}
          hint={certainCount ? "inclui a simulação até aplicar" : "títulos, lançamentos e cheques"}
          pressed={view === "decide"}
          onClick={() => choose("decide")}
          ariaLabel={`Para decidir: ${pendingCount === null ? "total indisponível" : recordsText(pendingCount)} — filtrar a lista`}
        />
        <KpiStatCard
          icon={Building2}
          iconColor="var(--color-status-info)"
          iconBg="color-mix(in srgb, var(--color-status-info) 12%, transparent)"
          value={companyText}
          label={COMPANY_LABEL}
          hint={moreBatches ? "nos lotes já lidos" : "sem pátio por decisão"}
          pressed={view === "company"}
          onClick={() => choose("company")}
          ariaLabel={`${COMPANY_LABEL}: ${companyText} — filtrar a lista`}
        />
        <KpiStatCard
          icon={History}
          iconColor="var(--color-status-info)"
          iconBg="color-mix(in srgb, var(--color-status-info) 12%, transparent)"
          value={batchesText}
          label={VIEW_LABELS.batches}
          hint="de toda a organização"
          pressed={view === "batches"}
          onClick={() => choose("batches")}
          ariaLabel={`Lotes aplicados: ${batchesText} — ver a lista`}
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
          {view === "decide" && accounts.items.length > 0 ? (
            <select
              className="ui-input sem-patio__account"
              aria-label="Conta"
              value={filters.accountId ?? ""}
              onChange={(event) => applyFilters({ accountId: event.currentTarget.value || null })}
            >
              <option value="">Todas as contas</option>
              {accounts.items.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          ) : null}
          {view === "decide" ? <PeriodFields value={period} onChange={changePeriod} /> : null}
          {view === "decide" && (canSearchPeople.customers || canSearchPeople.suppliers) ? (
            <button type="button" className="pat-btn" aria-haspopup="dialog" onClick={() => setPeopleAccessAtOpen(canSearchPeople)}>
              <UserRound size={15} aria-hidden="true" />
              {person && personAllowed ? "Trocar pessoa" : "Filtrar por pessoa"}
            </button>
          ) : null}
          {view === "decide" ? (
            <button type="button" className="pat-btn pat-btn--primary sem-patio__main" disabled={busy || chosen.length === 0} onClick={() => setDeciding(chosen)}>
              {chosen.length === 0 ? "Selecione para decidir" : `Decidir ${recordsText(chosen.length)}`}
            </button>
          ) : null}
        </div>

        {view !== "batches" ? (
          <div className="financeiro-bc__blocks" role="group" aria-label={view === "company" ? "Geral da empresa, por tipo" : "Sem pátio hoje, por tipo"}>
            {RECORD_TYPES.map((item) => {
              // No geral da empresa o cartão conta o que está na lista; soma em dinheiro só existe quando o servidor manda.
              const total = view === "company" ? null : totalOf(item);
              const companyOfType = view === "company" ? companyItems.filter((row) => row.type === item).length : null;
              const summary = companyOfType !== null ? recordsText(companyOfType) : total ? `${total.count}, ${moneyText(total.amount)}` : "indisponível";
              return (
                <button key={item} type="button" className="financeiro-bc__block" aria-pressed={type === item} aria-label={`${TYPE_LABELS[item].many} ${companyOfType === null ? "sem pátio" : "da empresa"}: ${summary} — filtrar a lista`} onClick={() => { setSelected([]); setType(type === item ? null : item); }}>
                  {TYPE_LABELS[item].many}
                  <b>{companyOfType !== null ? (companyPending || batches.loading ? "…" : companyOfType.toLocaleString("pt-BR")) : total ? total.count.toLocaleString("pt-BR") : shownTotals.failed ? "—" : "…"}</b>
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
            <span className="sem-patio__blocks-note">{view === "company" ? "O que foi marcado como geral da empresa." : shownTotals.items ? (filtered ? "O que falta decidir com os filtros escolhidos." : "Tudo o que falta decidir hoje.") : shownTotals.failed ? "O total sem pátio não respondeu." : "Carregando o total…"}</span>
          </div>
        ) : null}
        <FilterChip
          label={filterText || null}
          onClear={() => {
            clearFilters();
            setType(null);
            setFormerOnly(false);
          }}
        />
        {view === "decide" && periodProblem(period) ? (
          <p role="alert" className="pat-banner pat-banner--warning">
            {periodProblem(period)}
          </p>
        ) : null}

        {view === "certain" ? (
          busy && !draft ? (
            <LoadingRows />
          ) : !draft ? (
            <EmptyRows>Toque em “Simular lote” para o sistema mostrar os registros com origem certa. Simular não grava nada.</EmptyRows>
          ) : certainRows.length === 0 ? (
            <EmptyRows>{filterText ? "Nenhum registro da simulação com este filtro." : "Nenhum registro com origem certa agora. O que falta está em “Para decidir”."}</EmptyRows>
          ) : (
            <>
              {draft.families.length >= MAX_FAMILIES ? (
                <p role="status" className="financeiro-bc__note">{`Cada simulação traz até ${MAX_FAMILIES} conjuntos. Depois de aplicar, simule de novo para ver os próximos.`}</p>
              ) : null}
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
            </>
          )
        ) : null}

        {view === "decide" ? (
          pending.failed && pending.refs.length === 0 ? (
            <LoadFailed what="os registros sem pátio" onRetry={() => void loadPending(0)} />
          ) : (
            <>
              {chosen.length > MAX_FAMILIES ? (
                <p role="status" className="pat-banner pat-banner--warning">{`Cada lote aceita até ${MAX_FAMILIES} conjuntos de registros ligados. Com ${recordsText(chosen.length)}, o servidor pode recusar: prefira dividir a escolha.`}</p>
              ) : null}
              {decideRows.length > 0 ? (
                <PagedList
                  key={filterText}
                  rows={decideRows}
                  columns={recordColumns}
                  keyForRow={recordKey}
                  noun={["registro", "registros"]}
                  cellTitle={(ref, key) => (key === "person" ? (records[recordKey(ref)]?.person ?? undefined) : key === "account" ? accountOf(ref) : undefined)}
                  renderDetail={(ref) => <RecordDetail item={ref} record={records[recordKey(ref)]} account={accountOf(ref)} busy={busy} onDecide={() => setDeciding([ref])} />}
                />
              ) : pending.loading ? (
                <LoadingRows />
              ) : (
                <EmptyRows>
                  {hasMore ? "Nenhum registro com este filtro no que foi lido até agora." : inDraft.size > 0 && pending.refs.length > 0 && !filtered ? "O que falta está na simulação: confira em “Origem certa”." : filterText ? "Nenhum registro para decidir com este filtro." : "Nenhum registro para decidir."}
                </EmptyRows>
              )}
              {pending.failed ? <LoadFailed what="mais registros" onRetry={() => void loadPending(pending.nextOffset ?? 0)} /> : null}
              {hasMore && !pending.failed ? (
                <MoreButton label="Ler mais registros" loading={pending.loading} onClick={() => void loadPending(pending.nextOffset ?? 0)} />
              ) : null}
            </>
          )
        ) : null}

        {view === "company" ? (
          batches.failed && batches.items.length === 0 ? (
            <LoadFailed what="os lotes" onRetry={() => void loadBatches(0)} />
          ) : (
            <>
              {companyFailed ? <LoadFailed what="parte dos lotes" onRetry={() => setDetails((current) => Object.fromEntries(Object.entries(current).filter(([, batch]) => batch !== null)))} /> : null}
              {companyRows.length > 0 ? (
                <PagedList
                  key={filterText}
                  rows={companyRows}
                  columns={companyColumns}
                  keyForRow={recordKey}
                  noun={["registro", "registros"]}
                  renderDetail={(item) => (
                    <div className="pat-ab-detail-content">
                      <LinkedRecords items={[item]} records={records} />
                      <p className="sem-patio__note">Fica sem pátio porque é despesa ou receita da empresa toda. Quem só vê um pátio não enxerga este registro. Para rever, desfaça o lote em “Lotes aplicados”.</p>
                    </div>
                  )}
                />
              ) : batches.loading || companyPending ? (
                <LoadingRows />
              ) : companyFailed ? null : (
                <EmptyRows>{moreBatches ? "Nenhum registro geral da empresa nos lotes já lidos." : filterText ? "Nenhum registro geral da empresa com este filtro." : "Nenhum registro marcado como geral da empresa."}</EmptyRows>
              )}
              {moreBatches ? <MoreButton label="Ler mais lotes" loading={batches.loading} onClick={() => void loadBatches(batches.items.length)} /> : null}
            </>
          )
        ) : null}

        {view === "batches" ? (
          <>
            {batches.items.length > 0 ? (
              <PagedList
                key={batches.items[0].id}
                rows={batches.items}
                columns={batchColumns}
                keyForRow={(batch) => batch.id}
                noun={["lote", "lotes"]}
                cellTitle={(batch, key) => (key === "yards" ? destinations(batch) : undefined)}
                renderDetail={(batch) => (
                  <BatchDetail
                    id={batch.id}
                    batch={details[batch.id]}
                    records={records}
                    need={need}
                    needBatch={needBatch}
                    yardName={yardName}
                    onRetry={() => setDetails(({ [batch.id]: _failed, ...rest }) => rest)}
                    busy={busy}
                    onUndo={setUndoing}
                  />
                )}
              />
            ) : batches.loading ? (
              <LoadingRows />
            ) : batches.failed ? null : (
              <EmptyRows>Nenhum lote aplicado na organização.</EmptyRows>
            )}
            {batches.failed ? <LoadFailed what="os lotes" onRetry={() => void loadBatches(batches.items.length)} /> : null}
            {moreBatches && !batches.failed ? <MoreButton label="Ler mais lotes" loading={batches.loading} onClick={() => void loadBatches(batches.items.length)} /> : null}
          </>
        ) : null}
      </section>

      {confirming && draft ? <ApplyDialog key={draft.batchId} draft={draft} writing={writing} yardName={yardName} onApply={(reason) => apply(draft, reason)} onTakeOutFormer={() => takeOut(former)} onClose={() => setConfirming(false)} onConflict={dropAndReread} onForbidden={noteForbidden} /> : null}
      {deciding ? (
        <ManualDialog
          key={deciding.map(recordKey).join("|")}
          items={deciding}
          records={records}
          need={need}
          yards={yards}
          yardName={yardName}
          batch={manualReview?.batch ?? null}
          reviewedReason={manualReview?.reason}
          onRetryYards={() => void loadYards()}
          onSimulate={(yardId, reason) => runWrite(() => prepareDraft(
            (actionId) => simulateManual(context, deciding, yardId, reason, actionId),
            (batch) => {
              setDeciding(deciding);
              setManualReview({ batch, reason });
            },
          ))}
          onApply={(batch) => apply(batch, null, (next) => {
            if (manualReview) {
              setDeciding(deciding);
              setManualReview({ ...manualReview, batch: next });
            }
          })}
          onBack={() => setManualReview(null)}
          onConflict={dropAndReread}
          onForbidden={noteForbidden}
          onClose={() => {
            setDeciding(null);
            setManualReview(null);
          }}
        />
      ) : null}
      {undoing ? (
        <UndoDialog
          key={undoing.id}
          batch={undoing}
          onClose={() => setUndoing(null)}
          onConflict={dropAndReread}
          onForbidden={noteForbidden}
          onUndo={(reason) => undo(undoing, reason)}
        />
      ) : null}
      {peopleAccessAtOpen && !lostPeopleAccess ? (
        <PersonDialog
          context={context}
          allowed={peopleAccessAtOpen}
          current={personAllowed ? person : null}
          onChoose={(next) => {
            setPerson(next);
            applyFilters({ partyId: next?.id ?? null });
            setPeopleAccessAtOpen(null);
          }}
          onClose={() => setPeopleAccessAtOpen(null)}
        />
      ) : null}
    </div>
  );
}

function MoreButton({ label, loading, onClick }: { readonly label: string; readonly loading: boolean; readonly onClick: () => void }) {
  return (
    <div className="sem-patio__more">
      <button type="button" className="pat-btn" disabled={loading} onClick={onClick}>
        {loading ? "Lendo…" : label}
      </button>
    </div>
  );
}

/** A lista do servidor diz só "desfeito"; o lote por inteiro diz se parte continuou marcada. */
function BatchStatus({ batch, detail, needBatch }: { readonly batch: StampBatchSummary; readonly detail: StampBatch | null | undefined; readonly needBatch: (id: string) => void }) {
  const unread = batch.status === "undone" && detail === undefined;
  useEffect(() => {
    if (unread) needBatch(batch.id);
  }, [unread, batch.id, needBatch]);
  if (batch.status === "applied") return <StatusPill sm label="Aplicado" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" />;
  const partial = detail?.items.some((item) => item.status === "kept");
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

function RecordDetail({ item, record, account, busy, onDecide }: { readonly item: StampRecordRef; readonly record: StampRecord | null | undefined; readonly account: string; readonly busy: boolean; readonly onDecide: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo">{TYPE_LABELS[item.type].one}</DetailProp>
          <DetailProp label="Documento">{record === undefined ? "Carregando…" : record === null ? "Não foi possível ler" : (record.document ?? "Não informado")}</DetailProp>
          <DetailProp label="Conta">{account}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Prova da origem">Sem prova: decida.</DetailProp>
          <DetailProp label="Indício">{record === undefined ? "Carregando…" : (record?.hint ?? "Não foi possível ler o registro.")}</DetailProp>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--primary" disabled={busy || !record} onClick={onDecide}>
          Decidir este registro
        </button>
      </div>
    </div>
  );
}

const NO_ITEMS: readonly StampBatchItem[] = [];

function BatchDetail({ id, batch, records, need, needBatch, yardName, onRetry, busy, onUndo }: { readonly id: string; readonly batch: StampBatch | null | undefined; readonly records: Records; readonly need: Need; readonly needBatch: (id: string) => void; readonly yardName: (id: string | null) => string; readonly onRetry: () => void; readonly busy: boolean; readonly onUndo: (batch: StampBatch) => void }) {
  useEffect(() => {
    if (batch === undefined) needBatch(id);
  }, [batch, id, needBatch]);
  const batchItems = batch?.items ?? NO_ITEMS;
  const [all, setAll] = useState(false);
  const families = useMemo(() => familiesOf(batchItems), [batchItems]);
  const shown = useMemo(() => (all ? families : families.slice(0, 10)), [all, families]);
  const items = useMemo(() => shown.flat(), [shown]);
  useNeeded(items, records, need);
  if (batch === undefined) return <LoadingRows />;
  if (batch === null) return <LoadFailed what="o lote" onRetry={onRetry} />;
  return (
    <div className="pat-ab-detail-content">
      {batch.mode === "manual" ? <DetailProp label="Motivo da escolha">{batch.manualReason ?? "Não registrado neste lote."}</DetailProp> : null}
      <AmountsByType amounts={batch.amounts} />
      {shown.map((family, index) => (
        <div key={family[0].familyId}>
          {index === 0 || shown[index - 1][0].yardId !== family[0].yardId ? <b className="sem-patio__group">{yardName(family[0].yardId)}</b> : null}
          <LinkedRecords items={family} records={records} />
        </div>
      ))}
      <div className="pat-ab-detail-actions">
        {batch.status === "applied" ? (
          <button type="button" className="pat-btn" disabled={busy} onClick={() => onUndo(batch)}>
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

function ReasonField({ label, help, value, onChange, oneLine }: { readonly label: string; readonly help: string; readonly value: string; readonly onChange: (value: string) => void; readonly oneLine?: boolean }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      <textarea className="ui-input sem-patio__reason" rows={3} maxLength={REASON_MAX} value={value} onChange={(event) => onChange(oneLine ? event.currentTarget.value.replace(/\p{Cc}+/gu, " ") : event.currentTarget.value)} />
      <small>{help}</small>
    </label>
  );
}

/** Envio com trava contra clique duplo e a recusa do servidor em texto de negócio. O conflito sai da janela: relê tudo. */
function useSubmit(onConflict: (text: string) => void, onForbidden: (error: unknown) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const submit = async (work: () => Promise<void>, onError?: (reason: string | null) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      const text = stampErrorMessage(cause);
      onForbidden(cause);
      if (isStampConflict(cause)) return onConflict(text);
      onError?.(stampErrorReason(cause));
      setError(text);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function DialogFooter({ error, busy, onClose, children }: { readonly error: string | null; readonly busy: boolean; readonly onClose: () => void; readonly children: ReactNode }) {
  return (
    <div className="sem-patio__footer">
      {error ? (
        <p role="alert" className="pat-banner pat-banner--error">
          {error}
        </p>
      ) : null}
      <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>
        Voltar
      </button>
      {children}
    </div>
  );
}

function ApplyDialog({ draft, writing, yardName, onApply, onTakeOutFormer, onClose, onConflict, onForbidden }: { readonly onForbidden: (error: unknown) => void; readonly draft: StampDraft; readonly writing: boolean; readonly yardName: (id: string | null) => string; readonly onApply: (formerAccountReason: string | null) => Promise<void>; readonly onTakeOutFormer: () => Promise<void>; readonly onClose: () => void; readonly onConflict: (text: string) => void }) {
  const former = draft.families.filter((family) => family.formerAccount);
  const [refusedAccount, setRefusedAccount] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit(onConflict, onForbidden);
  const needsReason = former.length > 0 || refusedAccount;
  const yardCount = byDestination(draft.families).length;
  return (
    <Modal title="Aplicar o lote" size="lg" open onClose={() => (busy || writing ? undefined : onClose())}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{`${recordsText(countRecords(draft.families))} para ${plural(yardCount, "pátio", "pátios")}.`}</p>
          <Destinations families={draft.families} yardName={yardName} />
          <AmountsByType amounts={draft.amounts} />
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
              <button type="button" className="pat-link" disabled={busy || writing} onClick={() => void onTakeOutFormer()}>
                Tirar os de conta antiga e seguir com o resto
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <DialogFooter error={error} busy={busy || writing} onClose={onClose}>
        <button
          type="button"
          className="pat-btn pat-btn--primary"
          disabled={busy || writing || (needsReason && !(confirmed && validReason(reason)))}
          onClick={() =>
            void submit(
              () => onApply(needsReason ? reason.trim() : null),
              (code) => {
                if (code === "account_not_linked_to_yard") setRefusedAccount(true);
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

function ManualDialog({ items, records, need, yards, yardName, batch, reviewedReason, onRetryYards, onSimulate, onApply, onConflict, onForbidden, onClose, onBack }: { readonly onForbidden: (error: unknown) => void; readonly items: readonly StampRecordRef[]; readonly records: Records; readonly need: Need; readonly yards: { readonly items: readonly YardItem[]; readonly loading: boolean; readonly failed: boolean }; readonly yardName: (id: string | null) => string; readonly batch: StampDraft | null; readonly reviewedReason?: string; readonly onRetryYards: () => void; readonly onSimulate: (yardId: string | null, reason: string) => Promise<void>; readonly onApply: (batch: StampDraft) => Promise<void>; readonly onConflict: (text: string) => void; readonly onClose: () => void; readonly onBack: () => void }) {
  const [yardId, setYardId] = useState(""); // sem patio marcado
  const [reason, setReason] = useState(reviewedReason ?? "");
  const { busy, error, submit } = useSubmit(onConflict, onForbidden);
  // Na conferência vale o que o servidor montou: ele junta o título, os pagamentos e os cheques ligados.
  const shown = useMemo(() => (batch ? batch.families.flatMap((family) => family.items) : items), [batch, items]);
  useNeeded(shown, records, need);
  const joined = shown.length - items.length;
  const hint = items.length <= 3 ? [...new Set(items.flatMap((item) => records[recordKey(item)]?.hint ?? []))].join(" ") : "";
  return (
    <Modal title={batch ? "Confira antes de marcar" : "Decidir o pátio"} size="lg" open onClose={() => (busy ? undefined : onClose())}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{recordsText(shown.length)}</p>
          <LinkedRecords items={shown} records={records} />
          {batch && joined > 0 ? <p className="sem-patio__note">{`${plural(joined, "registro ligado entrou junto", "registros ligados entraram junto")}, porque o título, os pagamentos e os cheques dele ficam no mesmo lugar.`}</p> : null}
          <p className="sem-patio__note">{hint ? `Indício: ${hint}` : "Abra cada linha da lista para ver o indício. O sistema não sugere o pátio."}</p>
        </div>
        {batch ? (
          <div>
            <p className="sem-patio__lead">Vai ficar em</p>
            <Destinations families={batch.families} yardName={yardName} />
            <AmountsByType amounts={batch.amounts} />
            <p className="sem-patio__note">{`Motivo: ${reviewedReason}`}</p>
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
            <ReasonField oneLine label="Motivo da escolha (obrigatório)" help="Pelo menos 10 letras, em uma linha só. O motivo fica guardado no histórico do lote." value={reason} onChange={setReason} />
          </div>
        )}
      </div>
      <DialogFooter error={error} busy={busy} onClose={batch ? onBack : onClose}>
        {batch ? (
          <button
            type="button"
            className="pat-btn pat-btn--primary"
            disabled={busy || batch.families.length === 0}
            onClick={() =>
              void submit(
                () => onApply(batch),
                (code) => {
                  // O destino não serve: volta à escolha, que confere de novo.
                  if (code === "account_not_linked_to_yard" || code === "family_yard_mismatch") onBack();
                },
              )
            }
          >
            {busy ? "Marcando…" : "Marcar"}
          </button>
        ) : (
          <button type="button" className="pat-btn pat-btn--primary" disabled={busy || yardId === "" || !validChoiceReason(reason)} onClick={() => void submit(() => onSimulate(yardId === COMPANY_VALUE ? null : yardId, reason.trim()))}>
            {busy ? "Conferindo…" : "Conferir"}
          </button>
        )}
      </DialogFooter>
    </Modal>
  );
}

function UndoDialog({ batch, onUndo, onConflict, onForbidden, onClose }: { readonly onForbidden: (error: unknown) => void; readonly batch: StampBatch; readonly onUndo: (reason: string) => Promise<void>; readonly onConflict: (text: string) => void; readonly onClose: () => void }) {
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit(onConflict, onForbidden);
  const count = batch.items.filter((item) => item.status === "applied").length;
  return (
    <Modal title="Desfazer o lote" size="lg" open onClose={() => (busy ? undefined : onClose())}>
      <div className="sem-patio__dialog">
        <div>
          <p className="sem-patio__lead">{`${recordsText(count)} do lote de ${formatMoment(batch.appliedAt)}`}</p>
          <p className="sem-patio__note">Os registros voltam a ficar sem pátio. O que foi usado depois de marcado (pago, conciliado ou alterado) continua como está, e a tela diz por quê.</p>
        </div>
        <ReasonField label="Motivo (obrigatório)" help="Pelo menos 10 letras. O motivo fica guardado no histórico do lote." value={reason} onChange={setReason} />
      </div>
      <DialogFooter error={error} busy={busy} onClose={onClose}>
        <button type="button" className="pat-btn pat-btn--primary" disabled={busy || !validReason(reason)} onClick={() => void submit(() => onUndo(reason.trim()))}>
          {busy ? "Desfazendo…" : "Desfazer lote"}
        </button>
      </DialogFooter>
    </Modal>
  );
}
