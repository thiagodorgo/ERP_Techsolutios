import { Filter, Search } from "lucide-react";
import type { CSSProperties } from "react";

// Renderizador genérico de "tela de lista" — espelha o template do protótipo
// (ERP Web.dc.html · isTablePage). Usado por Relatórios, Usuários, Auditoria,
// Operadores de Campo, Faturas, Pagamentos.

// Paleta de chips (mesma do protótipo): [bg, cor de texto].
export const CH = {
  ok: { bg: "var(--tela-sucesso-fundo)", color: "var(--tela-ok-marca)" },
  warn: { bg: "var(--tela-aviso-fundo)", color: "var(--tela-aviso-marca)" },
  err: { bg: "var(--tela-perigo-fundo)", color: "var(--tela-perigo-marca)" },
  info: { bg: "var(--tela-info-fundo)", color: "var(--tela-info)" },
  purple: { bg: "var(--tela-violeta-fundo)", color: "var(--tela-violeta)" },
  gray: { bg: "var(--tela-neutro-fundo)", color: "var(--tela-texto-2)" },
} as const;

export type TableKpi = { label: string; value: string; color?: string };
export type TableCol = { label: string; flex?: number };

export type TableCell =
  | { kind: "strong"; text: string; flex?: number }
  | { kind: "text"; text: string; flex?: number }
  | { kind: "mono"; text: string; flex?: number }
  | { kind: "two"; text: string; sub: string; flex?: number }
  | { kind: "chip"; text: string; bg: string; color: string; flex?: number };

export type TableRow = { cells: TableCell[]; onClick?: () => void };

export type TablePageProps = {
  title: string;
  subtitle: string;
  actionLabel: string;
  onAction?: () => void;
  kpis: TableKpi[];
  columns: TableCol[];
  rows: TableRow[];
  searchPlaceholder?: string;
};

const RIGHT_ALIGNED = new Set(["STATUS", "SEVERIDADE", "RESULTADO", "AÇÃO"]);

const card: CSSProperties = { background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 14, overflow: "hidden" };
const colLabel: CSSProperties = { fontSize: 11, fontWeight: 700, color: "var(--tela-texto-4)", letterSpacing: ".03em" };

function Cell({ cell }: { cell: TableCell }) {
  switch (cell.kind) {
    case "strong":
      return <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text-strong)" }}>{cell.text}</span>;
    case "text":
      return <span style={{ fontSize: 13, color: "var(--tela-texto-2)" }}>{cell.text}</span>;
    case "mono":
      return <span style={{ fontSize: 13, fontWeight: 700, color: "var(--tela-info)", fontFamily: "'JetBrains Mono', monospace" }}>{cell.text}</span>;
    case "two":
      return (
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text-strong)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cell.text}</div>
          <div style={{ fontSize: 11.5, color: "var(--tela-texto-4)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cell.sub}</div>
        </div>
      );
    case "chip":
      return <span style={{ background: cell.bg, color: cell.color, fontSize: 11, fontWeight: 700, padding: "4px 11px", borderRadius: 99, whiteSpace: "nowrap" }}>{cell.text}</span>;
  }
}

export function TablePage({ title, subtitle, actionLabel, onAction, kpis, columns, rows, searchPlaceholder = "Buscar…" }: TablePageProps) {
  return (
    <div style={{ color: "var(--text-strong)" }}>
      {/* header */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "var(--text-strong)" }}>{title}</div>
          <div style={{ fontSize: 13, color: "var(--tela-texto-3)", marginTop: 2 }}>{subtitle}</div>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button type="button" style={{ padding: "9px 14px", background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 10, fontSize: 13, fontWeight: 700, color: "var(--tela-texto)", cursor: "pointer", fontFamily: "inherit" }}>
            Exportar
          </button>
          <button type="button" onClick={onAction} style={{ padding: "9px 14px", background: "var(--tela-acao)", border: "none", borderRadius: 10, fontSize: 13, fontWeight: 700, color: "var(--tela-sobre-cor)", cursor: "pointer", fontFamily: "inherit" }}>
            {actionLabel}
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14, marginBottom: 16 }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 12, padding: 15 }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: k.color ?? "var(--text-strong)", whiteSpace: "nowrap" }}>{k.value}</div>
            <div style={{ fontSize: 12, color: "var(--tela-texto-3)", marginTop: 1 }}>{k.label}</div>
          </div>
        ))}
      </div>

      {/* table */}
      <div style={card}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "13px 18px", borderBottom: "1px solid var(--tela-neutro-fundo)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9, width: 300, padding: "8px 12px", background: "var(--tela-neutro-fundo)", borderRadius: 9 }}>
            <Search size={15} style={{ color: "var(--tela-texto-4)" }} />
            <span style={{ fontSize: 13, color: "var(--tela-texto-4)" }}>{searchPlaceholder}</span>
          </div>
          <button type="button" style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 13px", background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 9, fontSize: 12.5, fontWeight: 600, color: "var(--tela-texto-2)", cursor: "pointer", fontFamily: "inherit" }}>
            <Filter size={14} />Filtros
          </button>
        </div>

        <div style={{ display: "flex", padding: "11px 18px", background: "var(--surface-panel-muted)", borderBottom: "1px solid var(--tela-neutro-fundo)" }}>
          {columns.map((c) => (
            <span key={c.label} style={{ ...colLabel, flex: c.flex ?? 1, textAlign: RIGHT_ALIGNED.has(c.label) ? "right" : "left" }}>{c.label}</span>
          ))}
        </div>

        {rows.map((r, i) => (
          <div
            key={i}
            onClick={r.onClick}
            className="rowh"
            style={{ display: "flex", alignItems: "center", padding: "13px 18px", borderBottom: "1px solid var(--tela-neutro-fundo)", cursor: r.onClick ? "pointer" : "default" }}
          >
            {r.cells.map((cell, j) => (
              <div key={j} style={{ flex: cell.flex ?? 1, display: "flex", justifyContent: cell.kind === "chip" ? "flex-end" : "flex-start", minWidth: 0 }}>
                <Cell cell={cell} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export default TablePage;
