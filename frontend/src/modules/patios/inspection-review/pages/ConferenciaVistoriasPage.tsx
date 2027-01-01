import { Camera, CheckCircle2, Download, FileWarning, ImageOff, Upload } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBar, ProportionBars, type ProportionBarItem } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn, DenseListSort } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { ApiError } from "../../../../services/api/client";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel } from "../../../../components/patterns/StatePanel";
import {
  completionPercent,
  exportInspectionReviewCsv,
  FILTER_LABEL,
  filterStorageKey,
  formatEntryDate,
  readRememberedFilter,
  rememberFilter,
  vehicleLine,
} from "../inspection-review.logic";
import { useDefaultYardFilter } from "../../../account/default-yard";
import { listInspectionReview, listInspectionReviewForExport, sendMissingEntryPhoto } from "../inspection-review.service";
import type {
  InspectionReviewApiContext,
  InspectionReviewFilter,
  InspectionReviewQuery,
  InspectionReviewRow,
  InspectionReviewSort,
  InspectionReviewYardSlice,
} from "../inspection-review.types";
import { useInspectionReview } from "../useInspectionReview";

// B-LEG-M02-09 — Conferência de vistorias e fotos (Análise de Veículos em Pátio, modo F do sistema anterior).
// Tela-modelo: frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx (indicadores clicáveis que filtram a lista,
// filtro visível que sai com um clique, linha de uma altura que abre o detalhe embaixo, TablePager da OS, estados §7
// com o StatePanel e o StaleDataBanner da OS). UMA aparência (padrão de telas de 04/12). Cor só por token.
// O servidor é a autoridade: contagens, vistoria completa (predicado I3) e recorte do usuário vêm da API; a tela não
// soma nada. O envio da foto que falta usa a rota do dossiê e exige impound:inspect.

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

const SORT_BY_COLUMN: Readonly<Record<string, InspectionReviewSort>> = {
  vehicle: "plate",
  enteredAt: "entered_at",
  entryPhotos: "entry_photos",
  exitPhotos: "exit_photos",
};

const OK = { fg: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" } as const;
const WARN = { fg: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" } as const;
const DANGER = { fg: "var(--ps-perigo)", bg: "var(--ps-perigo-fundo)" } as const;
const INFO = { fg: "var(--color-status-info)", bg: "var(--surface-panel-muted)" } as const;
const tabular: CSSProperties = { fontVariantNumeric: "tabular-nums" };

function bandColor(percent: number): string {
  if (percent >= 90) return OK.fg;
  if (percent >= 60) return WARN.fg;
  return DANGER.fg;
}

function yardKey(slice: Pick<InspectionReviewYardSlice, "yardId">): string {
  return slice.yardId ?? "sem-patio";
}

export function ConferenciaVistoriasPage() {
  const { can } = usePermissions();
  const compact = useCompactOperationalTable();
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState<InspectionReviewFilter>("all");
  const [yard, setYard] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [sort, setSort] = useState<DenseListSort | null>(null);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const query = useMemo<InspectionReviewQuery>(
    () => ({
      filter,
      yardId: yard?.id ?? null,
      search: deferredSearch,
      sort: sort ? SORT_BY_COLUMN[sort.key] ?? "pending" : "pending",
      sortDir: sort?.dir ?? "asc",
      limit: pageSize,
      offset: page * pageSize,
    }),
    [deferredSearch, filter, page, pageSize, sort, yard],
  );
  const { data, status, stale, lastUpdatedAt, refresh, context, userId, tenantId } = useInspectionReview(query);
  useAutoRefresh(refresh, { enabled: status === "ready" });

  // Último filtro lembrado por organização e usuário.
  const storageKey = filterStorageKey(tenantId, userId);
  useEffect(() => {
    setFilter(readRememberedFilter(storageKey));
  }, [storageKey]);

  // Pátio padrão da pessoa: vale quando ele tem veículo para conferir. Qualquer clique num pátio vence.
  const yardIds = useMemo(() => data.byYard.flatMap((slice) => (slice.yardId ? [slice.yardId] : [])), [data.byYard]);
  const { markChosen } = useDefaultYardFilter({
    yardIds,
    apply: (yardId) => {
      const slice = data.byYard.find((candidate) => candidate.yardId === yardId);
      setYard(yardId && slice ? { id: yardId, name: slice.yardName ?? "Pátio" } : null);
      setPage(0);
    },
  });

  function chooseFilter(next: InspectionReviewFilter) {
    const value = filter === next ? "all" : next;
    setFilter(value);
    setPage(0);
    setOpenId(null);
    rememberFilter(storageKey, value);
  }

  function chooseYard(key: string) {
    markChosen();
    const slice = data.byYard.find((candidate) => yardKey(candidate) === key);
    if (!slice?.yardId || yard?.id === slice.yardId) {
      setYard(null);
    } else {
      setYard({ id: slice.yardId, name: slice.yardName ?? "Pátio" });
    }
    setPage(0);
    setOpenId(null);
  }

  const paletteSource = useCallback(async (term: string) => {
    const found = await listInspectionReview(context, { ...query, search: term, filter: "all", yardId: null, offset: 0 });
    return found.items.slice(0, 8).map((row) => ({
      id: row.id,
      label: vehicleLine(row),
      open: () => {
        setFilter("all");
        rememberFilter(storageKey, "all");
        markChosen();
        setYard(null);
        setPage(0);
        setSearch(term);
        setOpenId(row.id);
      },
    }));
  }, [context, markChosen, query, storageKey]);
  usePaletteSource(status === "ready" ? paletteSource : null);

  function onSort(key: string) {
    if (!SORT_BY_COLUMN[key]) return;
    setSort((current) => (current && current.key === key && current.dir === "asc" ? { key, dir: "desc" } : { key, dir: "asc" }));
    setPage(0);
  }

  async function exportList() {
    setExporting(true);
    setExportError(null);
    try {
      const full = await listInspectionReviewForExport(context, query);
      exportInspectionReviewCsv(full.items);
    } catch {
      setExportError("Não foi possível exportar a lista. Tente de novo em instantes.");
    } finally {
      setExporting(false);
    }
  }

  const summary = data.summary;
  const totalInYard = summary.total;
  const yardItems: ProportionBarItem[] = data.byYard.map((slice) => {
    const percent = completionPercent(slice.complete, slice.total);
    const name = slice.yardName ?? "Sem pátio";
    return {
      key: yardKey(slice),
      label: name,
      value: percent,
      displayValue: `${slice.complete} de ${slice.total} (${percent}%)`,
      color: bandColor(percent),
      ariaLabel: `${name}: ${slice.complete} de ${slice.total} veículos completos — filtrar a lista`,
    };
  });

  const columns: readonly DenseColumn<InspectionReviewRow>[] = [
    { key: "vehicle", header: "Veículo", sortable: true, width: "20%", render: (row) => <strong>{vehicleLine(row)}</strong> },
    { key: "type", header: "Tipo", width: "8%", render: (row) => row.vehicleTypeName ?? "—" },
    { key: "yard", header: "Pátio", width: "12%", render: (row) => row.yardName ?? "Sem pátio" },
    { key: "enteredAt", header: "Entrada", sortable: true, tabular: true, width: "10%", render: (row) => formatEntryDate(row.enteredAt) },
    {
      key: "entryPhotos",
      header: "Fotos de entrada",
      sortable: true,
      width: "15%",
      render: (row) => (
        <span className="ondas-conferenciavistoriaspage-1">
          <ProportionBar
            value={row.entryPhotos.present}
            max={row.entryPhotos.required}
            color={row.entryPhotos.present >= row.entryPhotos.required ? OK.fg : row.entryPhotos.present === 0 ? DANGER.fg : WARN.fg}
            label={`${row.entryPhotos.present} de ${row.entryPhotos.required} conjuntos obrigatórios com foto`}
          />
          <span className="ondas-conferenciavistoriaspage-2">{row.entryPhotos.present}/{row.entryPhotos.required}</span>
        </span>
      ),
    },
    { key: "exitPhotos", header: "Fotos de saída", sortable: true, tabular: true, width: "12%", render: (row) => String(row.exitPhotos.stored) },
    {
      key: "removalDocument",
      header: "Documento",
      width: "11%",
      render: (row) =>
        row.hasRemovalDocument ? <StatusPill label="Anexado" bg={OK.bg} fg={OK.fg} sm /> : <StatusPill label="Falta" bg={WARN.bg} fg={WARN.fg} sm />,
    },
    {
      key: "seal",
      header: "Conferência",
      width: "12%",
      render: (row) =>
        row.complete ? <StatusPill label="Completo" bg={OK.bg} fg={OK.fg} sm /> : <StatusPill label="Incompleto" bg={DANGER.bg} fg={DANGER.fg} sm />,
    },
  ];

  const rows = data.items;
  const visibleColumns = compact
    ? columns.filter((column) => !["type", "enteredAt", "removalDocument", "exitPhotos"].includes(column.key)).map((column) => ({ ...column, width: ({ vehicle: "36%", yard: "20%", entryPhotos: "22%", seal: "22%" } as Record<string, string>)[column.key] }))
    : columns;
  const start = data.total === 0 ? 0 : data.offset + 1;
  const end = Math.min(data.offset + rows.length, data.total);
  const hasFilter = filter !== "all" || yard !== null;
  const exportDisabled = status !== "ready" || data.total === 0 || exporting;

  return (
    <section className="page-stack work-orders-page" data-screen="conferencia-vistorias">
      <PageHeader
        kicker="PÁTIOS"
        title="Conferência de vistorias"
        subtitle="Fotos de entrada e de saída, vistoria e documento de remoção de cada veículo em pátio."
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void exportList()}
              disabled={exportDisabled}
              title={data.total === 0 ? "Nenhum veículo na lista para exportar." : `Baixar os ${data.total} veículos da lista em planilha (CSV).`}
            >
              <Download size={15} aria-hidden /> {exporting ? "Exportando…" : "Exportar"}
            </Button>
          </>
        }
      />

      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}
      {exportError ? <Alert title="Exportação não concluída" tone="warning">{exportError}</Alert> : null}

      {status === "forbidden" ? (
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem acesso à conferência de vistorias. Fale com o administrador da organização."
        />
      ) : status === "error" ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar a conferência"
          detail="A lista de veículos em pátio não respondeu. Verifique a conexão e tente de novo."
          actions={
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => void refresh()}>
              Tentar novamente
            </button>
          }
        />
      ) : (
        <>
          {data.truncated ? (
            <Alert title="Lista parcial" tone="info">
              O pátio tem mais veículos do que a conferência lê de uma vez. Use a busca ou escolha um pátio para ver todos.
            </Alert>
          ) : null}

          <div className="pat-kpi-row pat-kpi-row--4" aria-busy={status === "loading" ? true : undefined}>
            {status === "loading" ? (
              Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="pat-kpi" aria-hidden="true">
                  <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
                  <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
                  <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
                </div>
              ))
            ) : (
              <>
                {/* Conta os veículos com NENHUMA foto de entrada (servidor: entryPhotos.stored === 0); o incompleto fica em Vistoria incompleta. */}
                <KpiStatCard
                  icon={ImageOff}
                  iconBg={DANGER.bg}
                  iconColor={DANGER.fg}
                  value={summary.withoutEntryPhotos}
                  label="Nenhuma foto de entrada"
                  hint={`de ${totalInYard} veículos em pátio`}
                  onClick={() => chooseFilter("without_entry_photos")}
                  pressed={filter === "without_entry_photos"}
                />
                <KpiStatCard
                  icon={Camera}
                  iconBg={WARN.bg}
                  iconColor={WARN.fg}
                  value={summary.inspectionIncomplete}
                  label="Vistoria incompleta"
                  hint="falta foto obrigatória ou conclusão"
                  onClick={() => chooseFilter("inspection_incomplete")}
                  pressed={filter === "inspection_incomplete"}
                />
                <KpiStatCard
                  icon={FileWarning}
                  iconBg={INFO.bg}
                  iconColor={INFO.fg}
                  value={summary.withoutRemovalDocument}
                  label="Sem documento de remoção"
                  hint="T.R.V. não anexado"
                  onClick={() => chooseFilter("without_removal_document")}
                  pressed={filter === "without_removal_document"}
                />
                <KpiStatCard
                  icon={CheckCircle2}
                  iconBg={OK.bg}
                  iconColor={OK.fg}
                  value={summary.complete}
                  label="Completos"
                  hint={`${completionPercent(summary.complete, totalInYard)}% dos veículos em pátio`}
                  onClick={() => chooseFilter("complete")}
                  pressed={filter === "complete"}
                />
              </>
            )}
          </div>

          <div className="ondas-conferenciavistoriaspage-3">
            <Card title="Veículos completos por pátio">
              {status === "loading" && data.byYard.length === 0 ? (
                <Skeleton lines={3} />
              ) : yardItems.length > 0 ? (
                <ProportionBars items={yardItems} ariaLabel="Veículos completos por pátio" pressedKey={yard ? yard.id : null} onSelect={chooseYard} />
              ) : (
                <p className="ondas-conferenciavistoriaspage-4">Nenhum veículo em pátio para comparar.</p>
              )}
            </Card>
          </div>

          {hasFilter ? (
            <div className="pat-filtro-chip-bar">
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
                      markChosen();
                      setYard(null);
                      setPage(0);
                    }}
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}

          <Card title="Veículos em pátio" action={<span className="ondas-conferenciavistoriaspage-4">{data.total} veículo(s)</span>}>
            {status === "loading" && rows.length === 0 ? <Skeleton lines={7} /> : null}
            {status === "ready" && rows.length === 0 ? (
              <StatePanel
                tone="empty"
                embedded
                title={hasFilter || search ? "Nenhum veículo neste recorte" : "Nenhum veículo em pátio"}
                detail={hasFilter || search ? "Tire o filtro ou ajuste a busca para ver os demais veículos." : "Quando um veículo entrar no pátio, ele aparece aqui com as fotos e a vistoria."}
              />
            ) : null}
            {rows.length > 0 ? (
              <>
                <DenseTable
                  rows={rows}
                  keyForRow={(row) => row.id}
                  columns={visibleColumns}
                  sort={sort}
                  onSort={onSort}
                  expandedKey={openId}
                  onRowClick={(row) => setOpenId((current) => (current === row.id ? null : row.id))}
                  cellTitle={(row, key) => (key === "vehicle" ? vehicleLine(row) : key === "yard" ? row.yardName ?? undefined : key === "type" ? row.vehicleTypeName ?? undefined : undefined)}
                  renderDetail={(row) => (
                    <InspectionReviewDetail
                      row={row}
                      context={context}
                      canSend={can("impound:inspect")}
                      onSent={() => void refresh(true)}
                    />
                  )}
                />
                <TablePager
                  pageSize={pageSize}
                  pageSizeOptions={PAGE_SIZE_OPTIONS}
                  onPageSize={(size) => {
                    setPageSize(size);
                    setPage(0);
                  }}
                  rangeLabel={`${start}–${end} de ${data.total}`}
                  onPrev={() => setPage((current) => Math.max(0, current - 1))}
                  onNext={() => setPage((current) => current + 1)}
                  canPrev={page > 0}
                  canNext={end < data.total}
                />
              </>
            ) : null}
          </Card>
        </>
      )}
    </section>
  );
}

function InspectionReviewDetail({
  row,
  context,
  canSend,
  onSent,
}: {
  readonly row: InspectionReviewRow;
  readonly context: InspectionReviewApiContext;
  readonly canSend: boolean;
  readonly onSent: () => void;
}) {
  const missing = row.entryPhotos.missingSets;
  return (
    <div className="ondas-conferenciavistoriaspage-5" data-detail={row.id}>
      <div className="ondas-conferenciavistoriaspage-6">
        <h3 className="ondas-conferenciavistoriaspage-7">Fotos de entrada</h3>
        <p className="ondas-conferenciavistoriaspage-8">{row.vehicleTypeName ?? "Tipo de veículo não informado"}</p>
        <p className="ondas-conferenciavistoriaspage-8">
          <strong>
            {row.entryPhotos.present} de {row.entryPhotos.required}
          </strong>{" "}
          conjuntos obrigatórios com foto · {row.entryPhotos.stored} foto(s) enviada(s)
        </p>
        {missing.length > 0 ? (
          <>
            <span className="ondas-conferenciavistoriaspage-4">Faltam:</span>
            <div className="ondas-conferenciavistoriaspage-9">
              {missing.map((set) => (
                <StatusPill key={set.code} label={set.label} bg={DANGER.bg} fg={DANGER.fg} sm />
              ))}
            </div>
          </>
        ) : (
          <StatusPill label="Todos os conjuntos obrigatórios com foto" bg={OK.bg} fg={OK.fg} sm />
        )}
        {row.entryPhotos.presentSets.length > 0 ? (
          <span className="ondas-conferenciavistoriaspage-4">Com foto:</span>
        ) : null}
        {row.entryPhotos.presentSets.length > 0 ? (
          <div className="ondas-conferenciavistoriaspage-9" aria-label="Conjuntos com foto">
            {row.entryPhotos.presentSets.map((set) => (
              <StatusPill key={set.code} label={set.label} bg={OK.bg} fg={OK.fg} sm />
            ))}
          </div>
        ) : null}
      </div>

      <div className="ondas-conferenciavistoriaspage-6">
        <h3 className="ondas-conferenciavistoriaspage-7">Vistoria e documentos</h3>
        <p className="ondas-conferenciavistoriaspage-8">
          Vistoria: <strong>{row.inspectionStateLabel}</strong>
        </p>
        <p className="ondas-conferenciavistoriaspage-8">
          Fotos de saída: <strong>{row.exitPhotos.stored}</strong>
        </p>
        <p className="ondas-conferenciavistoriaspage-8">
          Documento de remoção: <strong>{row.hasRemovalDocument ? "anexado" : "não anexado"}</strong>
          {row.removalDocumentNumber ? ` · nº ${row.removalDocumentNumber}` : ""}
        </p>
        <p className="ondas-conferenciavistoriaspage-4">
          {row.statusLabel} · entrada em {formatEntryDate(row.enteredAt)}
        </p>
        <Link className="pat-link" to={`/patios/processos/${row.id}`}>
          Abrir o dossiê do veículo
        </Link>
      </div>

      <div className="ondas-conferenciavistoriaspage-6">
        <h3 className="ondas-conferenciavistoriaspage-7">Enviar foto que falta</h3>
        <SendPhotoForm row={row} context={context} canSend={canSend} onSent={onSent} />
      </div>
    </div>
  );
}

type SendState = { readonly kind: "idle" } | { readonly kind: "sending" } | { readonly kind: "sent"; readonly label: string } | { readonly kind: "error"; readonly message: string };

function sendErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409 && error.reason === "inspection_required") {
      return "Este veículo ainda não tem vistoria de entrada. Registre a vistoria no dossiê antes de enviar as fotos.";
    }
    if (error.status === 403) return "Seu perfil não pode enviar fotos de vistoria.";
    if (error.status === 413) return "A foto passa do tamanho permitido. Envie uma foto menor.";
    if (error.status === 415 || error.status === 422) return "O arquivo não é uma foto aceita. Envie uma imagem JPEG ou PNG.";
  }
  return "Não foi possível enviar a foto. Tente de novo.";
}

function SendPhotoForm({
  row,
  context,
  canSend,
  onSent,
}: {
  readonly row: InspectionReviewRow;
  readonly context: InspectionReviewApiContext;
  readonly canSend: boolean;
  readonly onSent: () => void;
}) {
  const missing = row.entryPhotos.missingSets;
  const [setCode, setSetCode] = useState(missing[0]?.code ?? "");
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [state, setState] = useState<SendState>({ kind: "idle" });

  if (!canSend) {
    return <p className="ondas-conferenciavistoriaspage-4">Seu perfil só consulta a conferência. O envio de fotos fica com quem faz a vistoria.</p>;
  }
  if (row.inspectionState === "missing") {
    return <p className="ondas-conferenciavistoriaspage-4">Este veículo ainda não tem vistoria de entrada. Registre a vistoria no dossiê antes de enviar as fotos.</p>;
  }
  if (missing.length === 0) {
    return <p className="ondas-conferenciavistoriaspage-4">Nenhum conjunto obrigatório falta foto.</p>;
  }

  async function submit() {
    if (!file || !setCode) return;
    setState({ kind: "sending" });
    try {
      await sendMissingEntryPhoto(context, row.id, setCode, file);
      const label = missing.find((set) => set.code === setCode)?.label ?? "conjunto";
      setState({ kind: "sent", label });
      setFile(null);
      onSent();
    } catch (error) {
      setState({ kind: "error", message: sendErrorMessage(error) });
    }
  }

  const inputId = `foto-${row.id}`;
  return (
    <div className="ondas-conferenciavistoriaspage-6">
      <div className="ondas-conferenciavistoriaspage-10">
        <label className="ondas-conferenciavistoriaspage-11">
          Conjunto
          <select className="pat-select" value={setCode} onChange={(event) => setSetCode(event.target.value)}>
            {missing.map((set) => (
              <option key={set.code} value={set.code}>
                {set.label}
              </option>
            ))}
          </select>
        </label>
        <div className="ondas-conferenciavistoriaspage-11">
          Foto
          <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()} aria-describedby={inputId}>
            <Camera size={14} aria-hidden /> Escolher foto
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png"
            style={{ display: "none" }}
            aria-hidden
            tabIndex={-1}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </div>
        <Button type="button" size="sm" onClick={() => void submit()} disabled={!file || state.kind === "sending"}>
          <Upload size={14} aria-hidden /> {state.kind === "sending" ? "Enviando…" : "Enviar foto"}
        </Button>
      </div>
      <span id={inputId} className="ondas-conferenciavistoriaspage-4">
        {file ? `Foto escolhida: ${file.name}` : "Nenhuma foto escolhida."}
      </span>
      {state.kind === "sent" ? (
        <p role="status" style={{ color: OK.fg }}>
          Foto de {state.label} enviada. A conferência atualiza em seguida.
        </p>
      ) : null}
      {state.kind === "error" ? (
        <p role="alert" style={{ color: DANGER.fg }}>
          {state.message}
        </p>
      ) : null}
    </div>
  );
}

export default ConferenciaVistoriasPage;
