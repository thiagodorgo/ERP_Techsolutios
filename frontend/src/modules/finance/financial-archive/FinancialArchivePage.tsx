import { Archive, CreditCard, FileText, Landmark, ListChecks, Receipt } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, TablePager } from "../../../components/patterns";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatErpInstant, formatLegacyCivilDate, legacyPeriodStateLabel, legacyRecordClassLabel, legacySourceLabel } from "../../legacy-archive/legacy-archive.labels";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { FilterChips } from "../pages/views/FinanceiroViewA";
import { useServerRead } from "../useServerRead";
import { PeriodFields, periodProblem } from "../yard-stamps/YardStampsFilters";
import { EmptyRows, LoadFailed, LoadingRows } from "../yard-stamps/YardStampsParts";
import { FINANCIAL_ARCHIVE_SOURCES, type ArchiveLine } from "./financial-archive.fields";
import { countFinancialArchive, FINANCIAL_ARCHIVE_PERMISSIONS, listFinancialArchive, type ArchiveFilters } from "./financial-archive.service";

// B-LEG-M04-07 (07g) — Financeiro antigo (`/finance?aba=arquivo`): consulta do que veio do sistema anterior. Só leitura:
// nada aqui edita, importa ou soma. Tela-modelo: `yard-stamps/YardStampsPage.tsx`.

const HIGHLIGHTS = [
  { key: "conta_corrente", icon: CreditCard },
  { key: "contas", icon: Receipt },
  { key: "documentos_fiscais", icon: FileText },
  { key: "itens_planilha_setor", icon: ListChecks },
] as const;
const PAGE_SIZE = 20;

export function FinancialArchivePage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { context } = useFinanceApiContext();
  if (!FINANCIAL_ARCHIVE_PERMISSIONS.every((permission) => can(permission))) return <Forbidden />;
  return <ArchiveContent key={`${context.tenantId}|${session?.user.id}`} />;
}

function Header() {
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title="Financeiro antigo"
      subtitle="Registros do sistema anterior, só para consulta. Eles não entram nos saldos nem nos relatórios de hoje."
      actions={
        <Link className="pat-btn" to="/finance">
          <Landmark size={15} aria-hidden="true" />
          Ir ao Financeiro
        </Link>
      }
    />
  );
}

function Forbidden() {
  return (
    <div className="sem-patio">
      <Header />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui o financeiro do sistema anterior. Fale com o administrador." />
    </div>
  );
}

const FIRST_PAGE: readonly (string | null)[] = [null];

function ArchiveContent() {
  const { context } = useFinanceApiContext();
  const [sourceKey, setSourceKey] = useState<string>(HIGHLIGHTS[0].key);
  const [filters, setFilters] = useState<ArchiveFilters>({});
  const [size, setSize] = useState(PAGE_SIZE);
  // O servidor pagina por cursor: a pilha guarda o de cada página já aberta, para o "Anterior".
  const [cursors, setCursors] = useState(FIRST_PAGE);
  const [open, setOpen] = useState<string | null>(null);

  const source = FINANCIAL_ARCHIVE_SOURCES.find((item) => item.key === sourceKey)!;
  const cursor = cursors[cursors.length - 1] ?? null;
  const problem = periodProblem({ from: filters.from ?? "", to: filters.to ?? "" });
  const list = useServerRead(JSON.stringify([sourceKey, filters, size, cursor]), () => listFinancialArchive(context, source, filters, { limit: size, cursor }), problem === null);
  const counts = useServerRead("contagens", () => countFinancialArchive(context));
  const refreshAll = () => void Promise.all([list.refresh(), counts.refresh()]);

  if (list.status === "forbidden" || counts.status === "forbidden") return <Forbidden />;

  const restart = () => {
    setCursors(FIRST_PAGE);
    setOpen(null);
  };
  const choose = (key: string) => {
    setSourceKey(key);
    restart();
  };
  const filter = (next: ArchiveFilters) => {
    setFilters(next);
    restart();
  };
  const countText = (key: string) => {
    const count = counts.data?.get(key);
    if (count !== undefined) return count.toLocaleString("pt-BR");
    return counts.status === "loading" ? "…" : counts.data ? "—" : "Indisponível";
  };
  const others = FINANCIAL_ARCHIVE_SOURCES.filter((item) => counts.data?.has(item.key) && !HIGHLIGHTS.some((main) => main.key === item.key));

  const civil = (value: string) => value.split("-").reverse().join("/");
  const periodLabel = [filters.from && `de ${civil(filters.from)}`, filters.to && `até ${civil(filters.to)}`].filter(Boolean).join(" ");
  const hasAmount = source.amount !== undefined;
  const columns: readonly DenseColumn<ArchiveLine>[] = [
    { key: "date", header: "DATA", width: "14%", tabular: true, render: (row) => dateText(row) },
    { key: "title", header: "REGISTRO", render: (row) => <b>{row.title}</b> },
    { key: "period", header: "PERÍODO", width: "20%", render: (row) => legacyPeriodStateLabel(row.periodState) },
    ...(hasAmount ? [{ key: "amount", header: "VALOR", width: "18%", align: "right", tabular: true, render: (row: ArchiveLine) => <b>{row.amount ?? "—"}</b> } as const] : []),
  ];
  const data = problem ? null : list.data;
  const first = (cursors.length - 1) * size + 1;
  const range = data ? `${first}–${first + data.lines.length - 1}${data.total === null ? "" : ` de ${data.total.toLocaleString("pt-BR")}`}` : "";

  return (
    <div className="sem-patio">
      <Header />
      {list.stale || counts.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={refreshAll} /> : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={counts.status === "loading" ? true : undefined}>
        {HIGHLIGHTS.map(({ key, icon }) => (
          <KpiStatCard
            key={key}
            icon={icon}
            iconColor="var(--color-status-info)"
            iconBg="var(--color-neutral-50)"
            value={countText(key)}
            label={legacySourceLabel(key)}
            hint="registros guardados"
            pressed={sourceKey === key}
            onClick={() => choose(key)}
            ariaLabel={`${legacySourceLabel(key)}: ${countText(key)} — ver a lista`}
          />
        ))}
      </div>
      <section className="financeiro-bc__panel" aria-label={legacySourceLabel(sourceKey)}>
        {others.length > 0 ? (
          <div className="financeiro-bc__blocks" role="group" aria-label="Outros registros — clique para ver a lista">
            {others.map((item) => (
              <button key={item.key} type="button" className="financeiro-bc__block" aria-pressed={sourceKey === item.key} onClick={() => choose(item.key)}>
                {legacySourceLabel(item.key)}
                <b>{countText(item.key)}</b>
              </button>
            ))}
          </div>
        ) : null}
        <div className="financeiro-bc__toolbar">
          <span className="sem-patio__note">
            <Archive size={14} aria-hidden="true" /> {legacySourceLabel(sourceKey)}
          </span>
          <PeriodFields value={{ from: filters.from ?? "", to: filters.to ?? "" }} onChange={(value) => filter({ from: value.from || undefined, to: value.to || undefined })} hint="Pela data do registro no sistema anterior. Registro sem data não aparece com o período preenchido." />
        </div>
        {periodLabel ? <FilterChips items={[{ key: "periodo", label: periodLabel, clearLabel: "Limpar o período", onClear: () => filter({}) }]} /> : null}
        {problem ? (
          <p className="pat-banner pat-banner--error" role="alert">
            {problem}
          </p>
        ) : list.status === "loading" ? (
          <LoadingRows />
        ) : list.status === "error" || !data ? (
          <LoadFailed what="os registros antigos" onRetry={refreshAll} />
        ) : data.lines.length === 0 ? (
          <EmptyRows>{periodLabel ? "Nenhum registro neste período." : "Nenhum registro deste tipo no seu acesso."}</EmptyRows>
        ) : (
          <>
            <div className="sem-patio__scroll">
              <DenseTable
                columns={columns}
                rows={data.lines}
                keyForRow={(row) => row.id}
                sort={null}
                onSort={() => undefined}
                onRowClick={(row) => setOpen((current) => (current === row.id ? null : row.id))}
                expandedKey={open}
                renderDetail={(row) => <ArchiveDetail line={row} />}
                cellTitle={(row, key) => (key === "title" ? row.title : undefined)}
              />
            </div>
            <TablePager
              pageSize={size}
              onPageSize={(next) => {
                setSize(next);
                restart();
              }}
              rangeLabel={range}
              onPrev={() => {
                setOpen(null);
                setCursors((current) => current.slice(0, -1));
              }}
              onNext={() => {
                setOpen(null);
                setCursors((current) => [...current, data.nextCursor]);
              }}
              canPrev={cursors.length > 1}
              canNext={data.nextCursor !== null}
            />
          </>
        )}
      </section>
    </div>
  );
}

const dateText = (line: ArchiveLine) => (line.date ? formatLegacyCivilDate(line.date) : "Sem data");

function ArchiveDetail({ line }: { readonly line: ArchiveLine }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          {line.fields.map((field) => (
            <DetailProp key={field.label} label={field.label}>
              {field.value}
            </DetailProp>
          ))}
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Data do registro">{dateText(line)}</DetailProp>
          <DetailProp label="Período">{legacyPeriodStateLabel(line.periodState)}</DetailProp>
          <DetailProp label="Classificação">{legacyRecordClassLabel(line.recordClass)}</DetailProp>
          <DetailProp label="Trazido para cá em">{formatErpInstant(line.importedAt)}</DetailProp>
        </div>
      </div>
    </div>
  );
}
