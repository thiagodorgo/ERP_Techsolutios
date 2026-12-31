import React, { useMemo, type ReactNode } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";

import { FinancePrintPortal } from "../finance/accounts/FinancePrintPortal";
import { formatReportMoney } from "../financial-reports/financial-report.print";
import { formatDay } from "../process-reports/components/ProcessReportPrint";
import { useIssuingLogo } from "../registry/branches/useIssuingBranch";
import { formatInstantDay, integer, nameOf } from "./BillingReportPage";
import type { BillingFilters, BillingGroup, BillingItem, BillingReport, BillingScopes } from "./billing-report.types";

const PRINT_CSS = `
.billing-print { color: var(--impresso-texto); font: 10px Helvetica, Arial, sans-serif; }
.billing-print header { display: grid; grid-template-columns: 70px minmax(0, 1fr) auto; gap: 8px; margin-bottom: 12px; }
.billing-print header img { width: 70px; height: 70px; object-fit: contain; }
.billing-print header h1 { margin: 0 0 6px; font-size: 16px; }
.billing-print header p { margin: 2px 0; text-align: justify; }
.billing-print header time { white-space: nowrap; }
.billing-print table { width: 100%; border-collapse: collapse; print-color-adjust: exact; }
.billing-print th, .billing-print td { border: 1px solid var(--impresso-fio); padding: 3px 5px; text-align: left; vertical-align: top; }
.billing-print thead { display: table-header-group; color: white; background: var(--impresso-faturamento-cabecalho); }
.billing-print tbody tr { background: var(--impresso-faturamento-linha); }
.billing-print tbody tr:nth-child(even) { background: var(--impresso-faturamento-zebra); }
.billing-print__amount { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
.billing-print .billing-print__totals { width: auto; margin: 12px 0 0 auto; break-inside: avoid; }
`;

function issuingYard(rows: readonly BillingItem[]): string | undefined {
  const yardId = rows[0]?.yardId;
  return yardId && rows.every((row) => row.yardId === yardId) ? yardId : undefined;
}

export function BillingPrintSheet({ name, title, children, onDone, filters, yardId, rows }: {
  readonly name: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly onDone: () => void;
  readonly filters: readonly string[];
  readonly yardId?: string;
  readonly rows: readonly BillingItem[];
}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo(() => activeContext && session ? {
    token: session.accessToken,
    tenantId: activeContext.tenantId,
    branchId: activeContext.branchId,
    role: activeContext.role,
    permissions: activeContext.permissions,
  } : undefined, [activeContext, session]);
  const logo = useIssuingLogo(context, yardId ?? issuingYard(rows));
  const issued = new Date().toISOString();
  if (logo.status === "loading") return null;
  return (
    <FinancePrintPortal name={name} orientation="landscape" onDone={onDone}>
      <section className="billing-print" aria-label={title}>
        <style>{PRINT_CSS}</style>
        <header>
          {logo.status === "ready"
            ? <img src={logo.logoUrl} alt={activeContext?.tenantName || "Logo do emitente"} />
            : <p>{activeContext?.tenantName}</p>}
          <div>
            <h1>{title}</h1>
            {filters.map((label) => <p key={label}>{label}</p>)}
          </div>
          <time dateTime={issued}>Emitido em {formatInstantDay(issued)}</time>
        </header>
        {children}
      </section>
    </FinancePrintPortal>
  );
}

export function BillingPrintTotals({ report, amountLabel }: {
  readonly report: BillingReport;
  readonly amountLabel: string;
}) {
  return (
    <table className="billing-print__totals" aria-label="Totais">
      <thead><tr><th colSpan={2}>Totais</th></tr></thead>
      <tbody>
        <tr><th scope="row">Total de Veículos:</th><td className="billing-print__amount">{integer(report.totals.processCount)}</td></tr>
        <tr><th scope="row">{amountLabel}</th><td className="billing-print__amount">{formatReportMoney(report.totals.total, report.currency)}</td></tr>
      </tbody>
    </table>
  );
}

type PrintColumn = { readonly label: string; readonly value: (row: BillingItem) => string };
const amounts = (currency: string | null, label: string): PrintColumn => ({
  label, value: (row) => formatReportMoney(row.amount, currency),
});
const sector: PrintColumn = { label: "Setor", value: (row) => row.branchName ?? "" };
const yard: PrintColumn = { label: "Pátio", value: (row) => row.yardName ?? "" };
const day = (value: string | null) => value ? formatInstantDay(value) : "";

function revenueColumns(group: BillingGroup, payment: boolean, currency: string | null): readonly PrintColumn[] {
  switch (group) {
    case "item": return [{ label: "Descrição", value: (row) => row.description ?? "" }, amounts(currency, "Total")];
    case "yard": return [sector, yard, amounts(currency, "Total")];
    case "branch": return [sector, amounts(currency, "Total")];
    case "vehicle": return [
      { label: "Placa", value: (row) => row.plate ?? "" },
      { label: "Marca", value: (row) => row.brand ?? "" },
      { label: "Modelo", value: (row) => row.model ?? "" },
      { label: "DRV", value: (row) => row.removalDocumentNumber ?? "" },
      { label: "Proprietário", value: (row) => row.ownerName ?? "" },
      yard,
      { label: "Entrada", value: (row) => day(row.enteredAt) },
      payment ? {
        label: "Pagto.",
        value: (row) => [...new Set(row.lines.flatMap((line) => line.date ?? []))].sort().map(formatDay).join(", "),
      } : { label: "Saída", value: (row) => day(row.exitedAt) },
      amounts(currency, "Valor"),
    ];
  }
}

export function RevenuePrint({ report, filters, scopes, onDone }: {
  readonly report: BillingReport;
  readonly filters: BillingFilters;
  readonly scopes: BillingScopes;
  readonly onDone: () => void;
}) {
  const columns = revenueColumns(filters.groupBy, filters.orderBy === "payment", report.currency);
  const labels = [
    "Selecionado por",
    `Setor: ${filters.branchId ? nameOf(scopes.branches, filters.branchId) : "Todos"}`,
    `Pátio: ${filters.yardId ? nameOf(scopes.yards, filters.yardId) : "Todos"}`,
    "Origem: Todas",
    `Período selecionado: ${formatDay(filters.from)} até ${formatDay(filters.to)}`,
  ];
  return (
    <BillingPrintSheet name="billing-revenue" title="Relação de Faturamento" filters={labels} yardId={filters.yardId} rows={report.items} onDone={onDone}>
      <table>
        <thead><tr>{columns.map(({ label }) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>
          {report.items.map((row) => (
            <tr key={row.key}>
              {columns.map(({ label, value }, index) => (
                <td key={label} className={index === columns.length - 1 ? "billing-print__amount" : undefined}>{value(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <BillingPrintTotals report={report} amountLabel="Valor Total:" />
    </BillingPrintSheet>
  );
}
