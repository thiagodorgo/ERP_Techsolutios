import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { StatePanel } from "../../../../components/patterns";
import { Alert, Button, EmptyState, ErrorState, Modal, SearchBar, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatDateTime } from "../processes.adapter";
import type { ProcessesApiContext } from "../processes.types";
import {
  describeServiceOrderLinkFailure,
  linkServiceOrder,
  listServiceOrderLinkOptions,
  type ServiceOrderLinkFailure,
  type ServiceOrderLinkOption,
  type ServiceOrderLinkOptionsPage,
} from "../service-order-link.service";

// B-LEG-M10-03 (03c) — "Vincular OS": a lista paginada do servidor (só as OS que ele aceitaria), busca por código ou placa,
// linha de uma altura que abre o detalhe e escolhe a OS, e o botão sempre à vista no rodapé. Recusa por lista envelhecida
// (outra pessoa usou a OS) relê a lista e diz o que houve; recusa por processo mudado encerra a escolha.
const PAGE_SIZES = [10, 25, 50] as const;
const SEARCH_WAIT_MS = 300;
const footerStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: "var(--space-8)", marginTop: "var(--space-12)" };
const footerNote: CSSProperties = { marginRight: "auto", fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const muted: CSSProperties = { color: "var(--text-secondary)" };

const COLUMNS: readonly DenseColumn<ServiceOrderLinkOption>[] = [
  { key: "code", header: "OS", render: (item) => <strong>{item.code}</strong> },
  { key: "vehicle", header: "Veículo", render: (item) => item.vehicleLabel ?? <span style={muted}>Não informado</span> },
  { key: "completedAt", header: "Concluída em", tabular: true, render: (item) => (item.completedAt ? formatDateTime(item.completedAt) : <span style={muted}>Não informado</span>) },
];

type Reading = { readonly status: "loading" | "ready" | "error" | "denied" };

export function VincularOsModal({
  processId,
  vehicleLabel,
  context,
  canOpenServiceOrder,
  onClose,
  onLinked,
  onProcessChanged,
}: {
  readonly processId: string;
  readonly vehicleLabel: string;
  readonly context: ProcessesApiContext;
  readonly canOpenServiceOrder: boolean;
  readonly onClose: () => void;
  readonly onLinked: (option: ServiceOrderLinkOption) => void;
  /** O processo mudou por outra pessoa: a ficha precisa ser relida. */
  readonly onProcessChanged: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState<{ readonly search: string; readonly page: number; readonly pageSize: number }>({ search: "", page: 1, pageSize: PAGE_SIZES[0] });
  const [nonce, setNonce] = useState(0);
  const [data, setData] = useState<ServiceOrderLinkOptionsPage | null>(null);
  const [reading, setReading] = useState<Reading>({ status: "loading" });
  const [chosen, setChosen] = useState<ServiceOrderLinkOption | null>(null);
  const [failure, setFailure] = useState<ServiceOrderLinkFailure | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // A busca espera a pessoa parar de digitar e volta para a primeira página.
  useEffect(() => {
    if (typed.trim() === query.search) return undefined;
    const timer = setTimeout(() => {
      setChosen(null);
      setQuery((current) => ({ ...current, search: typed.trim(), page: 1 }));
    }, SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [typed, query.search]);

  useEffect(() => {
    let active = true;
    setReading({ status: "loading" });
    listServiceOrderLinkOptions(context, processId, { search: query.search, limit: query.pageSize, offset: (query.page - 1) * query.pageSize })
      .then((page) => {
        if (!active) return;
        const lastPage = Math.max(1, Math.ceil(page.total / query.pageSize));
        // A lista encolheu e esta página deixou de existir: vai para a última.
        if (query.page > lastPage) {
          setQuery((current) => ({ ...current, page: lastPage }));
          return;
        }
        setData(page);
        setReading({ status: "ready" });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setData(null);
        setChosen(null);
        setReading({ status: error instanceof ApiError && error.status === 403 ? "denied" : "error" });
      });
    return () => {
      active = false;
    };
  }, [context, processId, query, nonce]);

  const reread = useCallback(() => setNonce((value) => value + 1), []);

  async function link() {
    if (!chosen || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setFailure(null);
    try {
      await linkServiceOrder(context, processId, chosen.id);
      onLinked(chosen);
    } catch (error) {
      const next = describeServiceOrderLinkFailure(error);
      setFailure(next);
      if (next.kind === "list") {
        setChosen(null);
        reread();
      } else if (next.kind === "process") {
        setChosen(null);
        onProcessChanged();
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const closed = failure?.kind === "process";
  const denied = reading.status === "denied" || failure?.kind === "denied";
  const total = data?.total ?? 0;
  const rows = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const loading = reading.status === "loading";
  const renderDetail = useMemo(
    () => (item: ServiceOrderLinkOption) => (
      <div className="pat-ab-detail-content" data-detalhe-da-os={item.id}>
        <div className="pat-ab-detail-grid vincular-os__detalhe">
          <Property label="OS" value={item.code} />
          <Property label="Veículo" value={item.vehicleLabel ?? "Não informado"} />
          <Property label="Concluída em" value={item.completedAt ? formatDateTime(item.completedAt) : "Não informado"} />
        </div>
        {canOpenServiceOrder ? (
          <div className="pat-ab-detail-actions">
            <a className="pat-btn" href={`/work-orders/${encodeURIComponent(item.id)}`} target="_blank" rel="noreferrer">Abrir a OS em outra aba</a>
          </div>
        ) : null}
      </div>
    ),
    [canOpenServiceOrder],
  );

  return (
    <Modal title="Vincular OS" open onClose={saving ? undefined : onClose} size="lg">
      <div className="vincular-os">
        {failure && !denied ? (
          <div role="alert">
            <Alert title={failure.title} tone={failure.kind === "retry" ? "danger" : "warning"}>{failure.detail}</Alert>
          </div>
        ) : null}
        {denied ? (
          <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não permite vincular uma OS a este processo." embedded />
        ) : closed ? null : (
          <>
            <p className="vincular-os__nota">Veículo do processo: <strong>{vehicleLabel}</strong>. A lista mostra as remoções concluídas que podem ser ligadas a ele. O vínculo não pode ser desfeito.</p>
            <SearchBar value={typed} onChange={setTyped} placeholder="Buscar pelo código da OS ou pela placa" />
            {loading && !data ? <Skeleton lines={5} /> : null}
            {reading.status === "error" ? (
              <div role="alert" className="vincular-os__erro">
                <ErrorState title="Não foi possível carregar as OS" detail="Confira a conexão e tente de novo." />
                <Button type="button" variant="secondary" onClick={reread}>Tentar novamente</Button>
              </div>
            ) : null}
            {data && total === 0 ? (
              query.search ? (
                <EmptyState title="Nenhuma OS encontrada" detail={`Nada encontrado para “${query.search}”. Confira o código ou a placa.`} />
              ) : (
                <EmptyState title="Nenhuma OS para vincular" detail="Não há remoção concluída disponível para este processo. Ele pode seguir para a recepção sem OS." />
              )
            ) : null}
            {data && total > 0 ? (
              <div aria-busy={loading} className="vincular-os__lista">
                <DenseTable
                  rows={rows}
                  keyForRow={(item) => item.id}
                  columns={COLUMNS}
                  sort={null}
                  onSort={() => undefined}
                  onRowClick={(item) => {
                    if (savingRef.current) return;
                    setFailure(null);
                    setChosen((current) => (current?.id === item.id ? null : item));
                  }}
                  expandedKey={chosen?.id ?? null}
                  renderDetail={renderDetail}
                />
                <DenseListPagination
                  page={query.page}
                  pageSize={query.pageSize}
                  pageSizeOptions={PAGE_SIZES}
                  total={total}
                  totalPages={totalPages}
                  pageStart={(query.page - 1) * query.pageSize + 1}
                  pageEnd={Math.min(query.page * query.pageSize, total)}
                  onPageChange={(page) => {
                    setChosen(null);
                    setQuery((current) => ({ ...current, page }));
                  }}
                  onPageSizeChange={(pageSize) => {
                    setChosen(null);
                    setQuery((current) => ({ ...current, page: 1, pageSize }));
                  }}
                />
              </div>
            ) : null}
          </>
        )}
        <footer className="exit-process-footer" style={footerStyle}>
          {!denied && !closed && total > 0 ? <span style={footerNote} aria-live="polite">{chosen ? `OS escolhida: ${chosen.code}` : "Clique numa linha para escolher a OS."}</span> : null}
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Fechar</Button>
          {denied || closed ? null : (
            <Button type="button" onClick={() => void link()} disabled={!chosen || saving || loading}>{saving ? "Vinculando…" : "Vincular OS"}</Button>
          )}
        </footer>
      </div>
    </Modal>
  );
}

function Property({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
}

export default VincularOsModal;
