import { AlertTriangle, ClipboardCheck, Files } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Badge, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatErpInstant } from "../legacy-archive.labels";
import {
  LEGACY_RECONCILIATION_PERMISSIONS, type LegacyReconciliationReport, type MoneyComparison,
} from "../legacy-reconciliation.service";
import { useLegacyReconciliation } from "../useLegacyReconciliation";

const REASONS: Readonly<Record<string, string>> = {
  par_incompleto: "Faltam vínculos comprovados no sistema antigo",
  par_disputado: "Há mais de um vínculo possível para o mesmo registro",
  par_recombinado: "As duas partes da cobrança não correspondem",
  referencia_de_outra_organizacao: "O vínculo informado pertence a outra organização",
  status_desconhecido: "A situação financeira do registro antigo precisa ser confirmada",
  destino_previo_sem_claim: "O destino existente não tem comprovação de origem",
  revisao_obsoleta: "A versão enviada já foi superada",
  predecessor_superado: "A correção foi apresentada sobre uma versão superada",
  ajuste_sem_predecessor: "Falta comprovar o valor anterior à correção",
  sobrepagamento: "O valor da baixa supera o valor do título",
  periodo_fechado: "O período financeiro está fechado",
  caixa_ja_efetivado: "O valor já consta no caixa e precisa ser conferido",
  valor_invalido: "O valor informado precisa ser corrigido",
  estorno_ou_cancelamento_de_origem_promovida: "O registro já entrou no financeiro e agora consta como estornado ou cancelado",
  encerrado_reaparece_aberto: "O registro antes encerrado reapareceu em aberto",
  autor_baixa_ausente: "Falta comprovar quem registrou a baixa",
  autor_baixa_ambiguo: "Há mais de uma pessoa possível para a baixa",
  campo_desconhecido: "Um campo do sistema antigo precisa ser identificado",
  chave_reservada: "Já existe um registro com a mesma referência",
  campo_estrutural_preenchido: "Um campo que deveria estar vazio veio preenchido",
  documento_invalido: "O documento informado é inválido",
  conta_bancaria_a_confirmar: "A conta bancária precisa ser confirmada",
  conflito_de_cadastro: "O cadastro encontrado tem dados conflitantes",
  linha_de_teste: "O registro foi marcado como teste no sistema antigo",
  credencial_de_gateway: "Foram retirados dados de acesso ao provedor de cobrança",
};

type ReportRow = {
  readonly id: string;
  readonly label: string;
  readonly category: "comparison" | "retention";
  readonly pending: number;
  readonly detail: string;
};

function compareSection(id: string, label: string, items: readonly { missingEvidence: boolean; differences: number }[]): ReportRow {
  const missing = items.filter(({ missingEvidence }) => missingEvidence).length;
  const different = items.filter(({ missingEvidence, differences }) => !missingEvidence && differences > 0).length;
  return {
    id, label, category: "comparison", pending: missing + different,
    detail: `${items.length} no inventário · ${missing} sem evidência suficiente · ${different} com diferenças`,
  };
}

const COLUMNS: DenseColumn<ReportRow>[] = [
  { key: "label", header: "O que foi conferido", render: (row) => <strong>{row.label}</strong> },
  {
    key: "status", header: "Situação", width: 115, render: (row) => (
      <Badge tone={row.pending > 0 ? "warning" : "success"}>
        {row.category === "retention" ? "Retido" : row.pending > 0 ? "A conferir" : "Conferido"}
      </Badge>
    ),
  },
  { key: "count", header: "Pendências", width: 104, align: "right", tabular: true, render: (row) => row.pending.toLocaleString("pt-BR") },
];

function formatCents(text: string): string {
  if (!/^-?\d+$/.test(text)) return "—";
  const cents = BigInt(text);
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "−" : ""}${(absolute / 100n).toLocaleString("pt-BR")},${(absolute % 100n).toString().padStart(2, "0")}`;
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Em aberto", partially_paid: "Pago em parte", paid: "Pago", scheduled: "Agendado",
  in_dispute: "Em disputa", cancelled: "Cancelado",
};

function moneyGroup(group: string) {
  try {
    const parts: unknown = JSON.parse(group);
    if (!Array.isArray(parts) || parts.length !== 5) return "Valores a conferir";
    const [, month, status, currency, effect] = parts;
    const period = typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? month.slice(5) + "/" + month.slice(0, 4) : "Período a conferir";
    const state = typeof status === "string" && Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : "Situação a conferir";
    return [period, effect === "settlement" ? "Baixa" : "Título", state, currency === "BRL" ? "R$" : "Outra moeda"].join(" · ");
  } catch {
    return "Valores a conferir";
  }
}

const MONEY_COLUMNS: DenseColumn<MoneyComparison>[] = [
  { key: "group", header: "Período e situação", render: ({ group }) => moneyGroup(group) },
  { key: "source", header: "Sistema antigo", align: "right", tabular: true, render: ({ sourceCents }) => formatCents(sourceCents) },
  { key: "target", header: "Neste sistema", align: "right", tabular: true, render: ({ targetCents }) => formatCents(targetCents) },
  { key: "difference", header: "Diferença", align: "right", tabular: true, render: ({ differenceCents }) => formatCents(differenceCents) },
];

function ReportDetails({ report, canReadFinancial, canSeeHolds }: {
  readonly report: LegacyReconciliationReport;
  readonly canReadFinancial: boolean;
  readonly canSeeHolds: boolean;
}) {
  const [filter, setFilter] = useState<ReportRow["category"] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const parity = canReadFinancial ? report.dimensions.parity?.data : undefined;
  const money = canReadFinancial ? report.dimensions.money?.data : undefined;
  const retentionRows: ReportRow[] = (report.retentions ?? []).map(({ reason, count }) => ({
    id: reason, label: Object.hasOwn(REASONS, reason) ? REASONS[reason]! : "Motivo pendente de confirmação",
    category: "retention", pending: count, detail: "Registros retidos na área de espera para conferência.",
  }));
  const comparisonRows = parity ? [
    compareSection("fields", "Campos do sistema antigo", parity.fields),
    compareSection("entries", "Entradas e saídas", parity.entries),
  ] : [];
  const rows = [...retentionRows, ...comparisonRows].filter((row) => !filter || row.category === filter);
  const select = (category: ReportRow["category"] | null) => {
    setFilter(category === filter ? null : category);
    setExpanded(null);
  };
  const ready = report.status === "ready";

  return (
    <>
      <div className="pat-page-header__actions">
        <Badge tone={ready ? "success" : "warning"}>{ready ? "Conciliada" : "Conciliação bloqueada"}</Badge>
        <span>Conferida em {formatErpInstant(report.generatedAt)}</span>
      </div>
      <div className="pat-kpi-row pat-kpi-row--3">
        <KpiStatCard icon={AlertTriangle} label="Motivos de retenção" value={retentionRows.length.toLocaleString("pt-BR")}
          onClick={retentionRows.length ? () => select("retention") : undefined} pressed={filter === "retention"} />
        {parity ? <KpiStatCard icon={Files} label="Itens do inventário" value={(parity.fields.length + parity.entries.length).toLocaleString("pt-BR")}
          onClick={() => select("comparison")} pressed={filter === "comparison"} /> : null}
        {money ? <KpiStatCard icon={ClipboardCheck} label="Efeitos financeiros apurados" value={money.sourceEffects.toLocaleString("pt-BR")} /> : null}
      </div>
      {rows.length > 0 ? (
        <section className="aparos-card" aria-label="Conferência da carga">
          {filter ? <FilterChip label={filter === "retention" ? "Retenções" : "Inventário"} onClear={() => select(null)} /> : null}
          <div>
            <DenseTable columns={COLUMNS} rows={rows} keyForRow={({ id }) => id} sort={null} onSort={() => {}}
              expandedKey={expanded} onRowClick={({ id }) => setExpanded(expanded === id ? null : id)}
              cellTitle={(row, column) => column === "label" ? row.label : undefined}
              renderDetail={(row) => <div className="pat-ab-detail-content">
                {row.category === "retention" ? <DetailProp label="Motivo">{row.label}</DetailProp> : null}
                <DetailProp label="Conferência">{row.detail}</DetailProp>
                {row.category === "retention" && canSeeHolds ? <Link to="/legacy-import/holds">Abrir área de espera</Link> : null}
              </div>} />
          </div>
        </section>
      ) : <StatePanel tone="empty" title="Nenhum item disponível" detail="O relatório não tem itens de conferência disponíveis para o seu acesso." />}
      {money?.totals.length ? (
        <section className="aparos-card" aria-label="Valores comparados">
          <h2>Valores comparados</h2>
          <DenseTable columns={MONEY_COLUMNS} rows={money.totals} keyForRow={({ group }) => group} sort={null} onSort={() => {}} />
        </section>
      ) : null}
    </>
  );
}

export function LegacyReconciliationPage() {
  const { batchId = "" } = useParams();
  const { permissions } = usePermissions();
  const allowed = LEGACY_RECONCILIATION_PERMISSIONS.every((permission) => permissions.includes(permission));
  const { state, refresh } = useLegacyReconciliation(batchId, allowed);

  return (
    <section className="page-stack aparos aparos--a" data-aparencia="A">
      <PageHeader kicker="MIGRAÇÃO" title="Conciliação da carga" />
      {state.status === "loading" ? <div aria-busy="true" aria-label="Carregando relatório"><Skeleton lines={5} /></div> : null}
      {state.status === "not-found" ? <StatePanel tone="not-found" title="Relatório não encontrado" detail="Nenhuma conciliação disponível para esta carga." /> : null}
      {state.status === "empty" ? <StatePanel tone="empty" title="Nenhuma carga selecionada" detail="Abra a conciliação a partir de uma carga na área de espera." /> : null}
      {state.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não autorizado" detail="Seu acesso não inclui o relatório de conciliação." /> : null}
      {state.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente carregar novamente."
        actions={<StatePanelAction label="Tentar novamente" onClick={refresh} />} /> : null}
      {state.status === "success" ? <ReportDetails key={batchId} report={state.report}
        canReadFinancial={permissions.includes("legacy_archive:read_financial")} canSeeHolds={permissions.includes("legacy_import:read_holds")} /> : null}
    </section>
  );
}
