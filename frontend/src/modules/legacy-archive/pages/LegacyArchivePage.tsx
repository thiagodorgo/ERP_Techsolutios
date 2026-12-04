import { useMemo, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { Alert, Button, EmptyState, ErrorState, SearchBar, Select, Skeleton, Tabs } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { LegacyArchiveDetail } from "../components/LegacyArchiveDetail";
import {
  LEGACY_FINANCIAL_SOURCES,
  LEGACY_SCREEN_LABELS,
  LEGACY_SCREEN_SOURCES,
  LEGACY_ARCHIVE_SCREENS,
  type LegacyArchiveRecord,
  type LegacyArchiveScreen,
} from "../legacy-archive.types";
import { useLegacyArchive } from "../useLegacyArchive";

const SCREEN_PERMISSIONS: Readonly<Record<LegacyArchiveScreen, string>> = {
  yard: "legacy_archive:read_yard",
  people: "legacy_archive:read_people",
  access_log: "legacy_archive:read_access_log",
  media: "legacy_archive:read_media",
};

function formatBusinessDate(value: string | null): string {
  if (!value) return "sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { timeZone: "UTC" });
}

function recordTitle(record: LegacyArchiveRecord): string {
  return `Tabela ${record.sourceTable} · ${record.recordClass} · ${formatBusinessDate(record.businessDate)}`;
}

// B-LEG-M14-08 — lista do arquivo do sistema antigo (T1/T4/T8). Parte da tela-modelo
// `frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx` e usa a biblioteca (`DenseTable`, `Tabs`, `Select`).
// `fixedScreen` deixa a tela numa única chave de tela (T4=access_log, T8=media); sem fixar, a T1 oferece as abas
// permitidas. O backend continua sendo a autoridade: o 403 vira "acesso não permitido", nunca lista vazia.
export function LegacyArchivePage({ fixedScreen }: { readonly fixedScreen?: LegacyArchiveScreen }) {
  const { permissions } = usePermissions();
  const availableScreens = useMemo(
    () => (fixedScreen ? [fixedScreen] : LEGACY_ARCHIVE_SCREENS.filter((screen) => permissions.includes(SCREEN_PERMISSIONS[screen]))),
    [fixedScreen, permissions],
  );
  const [screen, setScreen] = useState<LegacyArchiveScreen>(fixedScreen ?? availableScreens[0] ?? "yard");
  const sources = useMemo(() => LEGACY_SCREEN_SOURCES[screen].filter((source) => !LEGACY_FINANCIAL_SOURCES.includes(source) || permissions.includes("legacy_archive:read_financial")), [screen, permissions]);
  const [sourceTable, setSourceTable] = useState(sources[0] ?? LEGACY_SCREEN_SOURCES[screen][0]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const archiveFilters = useMemo(() => ({ screen, sourceTable }), [screen, sourceTable]);
  const { data, loading, loadingMore, loadMore, refresh, context } = useLegacyArchive(archiveFilters);
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return data.records;
    return data.records.filter((record) => JSON.stringify(record.payload).toLowerCase().includes(query) || record.sourceTable.toLowerCase().includes(query));
  }, [data.records, search]);

  const columns: DenseColumn<LegacyArchiveRecord>[] = [
    {
      key: "sourceTable",
      header: "Tabela antiga",
      sortable: true,
      sortValue: (record) => record.sourceTable,
      render: (record) => <strong>{record.sourceTable}</strong>,
    },
    {
      key: "businessDate",
      header: "Data do fato",
      align: "left",
      tabular: true,
      sortable: true,
      sortValue: (record) => record.businessDate ?? "",
      render: (record) => formatBusinessDate(record.businessDate),
    },
    {
      key: "recordClass",
      header: "Classe",
      sortable: true,
      sortValue: (record) => record.recordClass,
      render: (record) => record.recordClass,
    },
    {
      key: "periodState",
      header: "Período",
      sortable: true,
      sortValue: (record) => record.periodState,
      render: (record) => record.periodState,
    },
  ];

  const onSelectScreen = (next: LegacyArchiveScreen) => {
    setScreen(next);
    setSourceTable(LEGACY_SCREEN_SOURCES[next][0]);
    setExpandedId(null);
  };
  const onSelectSource = (value: string) => {
    setSourceTable(value);
    setExpandedId(null);
  };

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading">
        <span>Arquivo</span>
        <h1>Arquivo do sistema velho</h1>
        <p>Consulta somente leitura dos registros do sistema antigo. Nada aqui é editável; a escrita segue a guarda do backend.</p>
      </header>

      <Alert title="Arquivo do sistema antigo" tone="info">
        Este é o arquivo histórico, não um cadastro vivo. As datas, códigos e rótulos vêm do sistema antigo e não são reinterpretados pelo ERP.
      </Alert>

      {!fixedScreen && availableScreens.length > 1 ? (
        <Tabs
          tabs={availableScreens.map((item) => ({ id: item, label: LEGACY_SCREEN_LABELS[item] }))}
          active={screen}
          onChange={(id) => onSelectScreen(id as LegacyArchiveScreen)}
        />
      ) : null}

      <div className="work-orders-actions">
        <Select aria-label="Tabela antiga" value={sourceTable} onChange={(event) => onSelectSource(event.target.value)}>
          {sources.map((source) => (
            <option key={source} value={source}>{source}</option>
          ))}
          {sources.length === 0 ? <option value={sourceTable}>{sourceTable}</option> : null}
        </Select>
        <SearchBar value={search} onChange={setSearch} placeholder="Buscar no recorte carregado" />
      </div>

      {loading ? <Skeleton lines={8} /> : null}

      {!loading && data.source === "forbidden" ? (
        <ErrorState
          title="Acesso não permitido"
          detail="Seu perfil não tem a permissão de tela para consultar este recorte do arquivo do sistema antigo."
        />
      ) : null}

      {!loading && data.source === "fallback" ? (
        <Alert title="Não foi possível carregar o arquivo" tone="warning">
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>
        </Alert>
      ) : null}

      {!loading && data.source !== "forbidden" && data.source !== "fallback" && visible.length === 0 ? (
        <EmptyState title="Nenhum registro neste recorte" detail="A consulta voltou vazia para a tabela e os filtros escolhidos — nenhum dado é inventado." />
      ) : null}

      {!loading && data.source !== "forbidden" && data.source !== "fallback" && visible.length > 0 ? (
        <>
          <DenseTable
            columns={columns}
            rows={visible}
            keyForRow={(record) => record.id}
            sort={null}
            onSort={() => {}}
            onRowClick={(record) => setExpandedId((current) => (current === record.id ? null : record.id))}
            expandedKey={expandedId}
            renderDetail={(record) => <LegacyArchiveDetail record={record} />}
            cellTitle={(record, columnKey) => (columnKey === "sourceTable" || columnKey === "businessDate" ? recordTitle(record) : undefined)}
          />
          {data.nextCursor ? (
            <div className="work-orders-actions">
              <Button type="button" variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? "Carregando…" : "Carregar mais"}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
