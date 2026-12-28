import React, { useCallback, useEffect, useRef, useState } from "react";
import { Printer, UserRoundSearch } from "lucide-react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp } from "../../../components/patterns";
import { ApiError } from "../../../services/api/client";
import type { AuditEventsApiContext } from "../audit-events.types";
import {
  collectFinancialAdjustments,
  countLabel,
  financialPageFetcher,
  formatAdjustmentDate,
  formatAdjustmentTime,
  type FinancialAdjustment,
  type FinancialAdjustmentFilters,
} from "../financial-adjustments";
import { FinancialAdjustmentsPrintPortal, type FinancialAdjustmentsDocument } from "./FinancialAdjustmentsPrint";

const SCREEN_STEP = 50;

const COLUMNS: readonly DenseColumn<FinancialAdjustment>[] = [
  { key: "date", header: "Data", width: "120px", tabular: true, render: (row) => formatAdjustmentDate(row.occurredAt) },
  { key: "time", header: "Hora", width: "80px", tabular: true, render: (row) => formatAdjustmentTime(row.occurredAt) },
  { key: "actor", header: "Colaborador", width: "28%", render: (row) => row.actorLabel },
  { key: "description", header: "O que aconteceu", render: (row) => row.description },
];

export type FinancialAdjustmentsViewProps = {
  readonly status: "loading" | "ready" | "error" | "forbidden";
  readonly rows: readonly FinancialAdjustment[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly canPrint: boolean;
  readonly printBusy: boolean;
  readonly printError: string | null;
  readonly filtered: boolean;
  readonly onPrint: () => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onFilterActor: (actorId: string) => void;
};

export function FinancialAdjustmentsView(props: FinancialAdjustmentsViewProps) {
  const { status, rows, total } = props;
  const [openId, setOpenId] = useState<string | null>(null); // um detalhe aberto por vez
  const printable = props.canPrint && status === "ready" && total > 0;
  return (
    <>
      {status === "error" ? (
        <div role="alert" className="pat-banner pat-banner--warning">
          <span>Não foi possível carregar as exclusões, os estornos e os cancelamentos.</span>
          <button type="button" className="pat-link" onClick={props.onRetry}>Tentar novamente</button>
        </div>
      ) : null}
      {props.printError ? (
        <div role="alert" className="pat-banner pat-banner--warning"><span>{props.printError}</span></div>
      ) : null}

      <div className="pat-table">
        <div className="pat-table__topbar">
          <div>
            <div className="pat-table__title">Exclusões, estornos e cancelamentos</div>
            <div className="pat-table__subtitle">Ordenados do mais recente para o mais antigo</div>
          </div>
          <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {status === "ready" ? <span className="pat-table__count">{countLabel(total)}</span> : null}
            {props.canPrint && status !== "forbidden" ? (
              <button type="button" className="pat-btn pat-btn--primary" disabled={!printable || props.printBusy} onClick={props.onPrint}>
                <Printer size={15} aria-hidden="true" />
                {props.printBusy ? "Buscando todos os registros…" : "Imprimir"}
              </button>
            ) : null}
          </span>
        </div>

        {status === "forbidden" ? (
          <div className="pat-table__empty">
            <div className="pat-table__empty-title">Acesso não permitido</div>
          </div>
        ) : status === "loading" && rows.length === 0 ? (
          [0, 1, 2].map((index) => (
            <div key={index} className="pat-table__row pat-audit-grid" aria-hidden="true">
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
            </div>
          ))
        ) : status === "ready" && rows.length === 0 ? (
          <div className="pat-table__empty">
            <div className="pat-table__empty-title">Nenhum registro</div>
            <div className="pat-table__empty-detail">
              {props.filtered
                ? "Não há exclusões, estornos nem cancelamentos para o período e o colaborador escolhidos."
                : "Ainda não há exclusões, estornos nem cancelamentos nesta organização."}
            </div>
          </div>
        ) : rows.length > 0 ? (
          <DenseTable
            columns={COLUMNS}
            rows={rows}
            keyForRow={(row) => row.id}
            sort={null}
            onSort={() => undefined}
            expandedKey={openId}
            onRowClick={(row) => setOpenId((current) => (current === row.id ? null : row.id))}
            cellTitle={(row, key) => (key === "description" ? row.description : key === "actor" ? row.actorLabel : undefined)}
            renderDetail={(row) => (
              <div className="pat-ab-detail-content">
                <DetailProp label="Data e hora">{`${formatAdjustmentDate(row.occurredAt)} às ${formatAdjustmentTime(row.occurredAt)}`}</DetailProp>
                <DetailProp label="Colaborador">{row.actorLabel}</DetailProp>
                <DetailProp label="O que aconteceu">{row.description}</DetailProp>
                {row.actorId !== "system" ? (
                  <div className="pat-ab-detail-actions">
                    <button type="button" className="pat-btn" onClick={() => props.onFilterActor(row.actorId)}>
                      <UserRoundSearch size={14} aria-hidden="true" />
                      Ver só os registros deste colaborador
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          />
        ) : null}

        {status === "ready" && props.hasMore ? (
          <div style={{ display: "flex", justifyContent: "center", padding: 14 }}>
            <button type="button" className="pat-btn" onClick={props.onLoadMore}>Carregar mais registros</button>
          </div>
        ) : null}
      </div>
    </>
  );
}

type ScreenState = {
  readonly status: FinancialAdjustmentsViewProps["status"];
  readonly rows: readonly FinancialAdjustment[];
  readonly total: number;
  readonly nextOffset: number | null;
};

const LOADING: ScreenState = { status: "loading", rows: [], total: 0, nextOffset: null };

/** O chamador troca a `key` quando o filtro ou a organização mudam: nada de um filtro sobra no outro. */
export function FinancialAdjustmentsPanel(props: {
  readonly context: AuditEventsApiContext;
  readonly filters: FinancialAdjustmentFilters;
  readonly organizationName: string;
  readonly canPrint: boolean;
  readonly onFilterActor: (actorId: string) => void;
  readonly onActors: (actors: ReadonlyArray<readonly [string, string]>) => void;
}) {
  const { context, filters, onActors } = props;
  const [screen, setScreen] = useState<ScreenState>(LOADING);
  const [printBusy, setPrintBusy] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [document_, setDocument] = useState<FinancialAdjustmentsDocument | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(
    async (offset: number) => {
      try {
        const page = await financialPageFetcher(context, filters)(offset, SCREEN_STEP);
        if (!alive.current) return;
        setScreen((current) => ({
          status: "ready",
          rows: offset === 0 ? page.rows : [...current.rows, ...page.rows.filter((row) => !current.rows.some((old) => old.id === row.id))],
          total: page.total ?? page.rows.length,
          nextOffset: page.nextOffset,
        }));
        onActors(page.rows.map((row) => [row.actorId, row.actorLabel] as const));
      } catch (error) {
        if (!alive.current) return;
        setScreen({ ...LOADING, status: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" });
      }
    },
    [context, filters, onActors],
  );

  useEffect(() => { void load(0); }, [load]);

  async function print() {
    setPrintBusy(true);
    setPrintError(null);
    const result = await collectFinancialAdjustments(financialPageFetcher(context, filters));
    if (!alive.current) return;
    setPrintBusy(false);
    if (!result.ok) {
      setPrintError(result.reason);
      return;
    }
    setDocument({
      organizationName: props.organizationName,
      from: filters.from,
      to: filters.to,
      collaborator: filters.actorId ? result.rows[0].actorLabel : null,
      rows: result.rows,
    });
  }

  const closeDocument = useCallback(() => setDocument(null), []);

  return (
    <>
      <FinancialAdjustmentsView
        status={screen.status}
        rows={screen.rows}
        total={screen.total}
        hasMore={screen.nextOffset !== null}
        canPrint={props.canPrint}
        printBusy={printBusy}
        printError={printError}
        filtered={Boolean(filters.actorId || filters.from || filters.to)}
        onPrint={() => void print()}
        onLoadMore={() => void load(screen.nextOffset ?? 0)}
        onRetry={() => { setScreen(LOADING); void load(0); }}
        onFilterActor={props.onFilterActor}
      />
      {document_ ? <FinancialAdjustmentsPrintPortal key={`${document_.from}|${document_.to}|${document_.collaborator}`} {...document_} onDone={closeDocument} /> : null}
    </>
  );
}
