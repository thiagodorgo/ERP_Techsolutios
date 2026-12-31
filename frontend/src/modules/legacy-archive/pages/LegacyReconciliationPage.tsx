import { ArrowUpRight } from "lucide-react";
import { ProportionBars } from "../../../components/charts";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, KpiStatCard, PageHeader, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { useCompactOperationalTable } from "../../../hooks/useCompactOperationalTable";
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
  quitada_a_menor: "A conta consta como quitada, mas o valor pago é menor que o valor dela",
  periodo_fechado: "O período financeiro está fechado",
  caixa_ja_efetivado: "O valor já consta no caixa e precisa ser conferido",
  valor_invalido: "O valor informado precisa ser corrigido",
  estorno_ou_cancelamento_de_origem_promovida: "O registro já entrou no financeiro e agora consta como estornado ou cancelado",
  encerrado_reaparece_aberto: "O registro antes encerrado reapareceu em aberto",
  autor_baixa_ausente: "Falta comprovar quem registrou a baixa",
  forma_pagamento_a_confirmar: "Falta comprovar como a conta foi paga",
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

const REASON_TITLES: Readonly<Record<string, string>> = {
  par_incompleto: "Vínculo incompleto",
  par_disputado: "Mais de um vínculo possível",
  par_recombinado: "Partes da cobrança divergentes",
  referencia_de_outra_organizacao: "Vínculo de outra organização",
  status_desconhecido: "Situação antiga a confirmar",
  destino_previo_sem_claim: "Origem do lançamento a comprovar",
  revisao_obsoleta: "Versão já superada",
  predecessor_superado: "Versão anterior já superada",
  ajuste_sem_predecessor: "Valor anterior a comprovar",
  sobrepagamento: "Baixa acima do valor do título",
  quitada_a_menor: "Quitada com valor pago menor",
  periodo_fechado: "Período financeiro fechado",
  caixa_ja_efetivado: "Valor já registrado no caixa",
  valor_invalido: "Valor a corrigir",
  estorno_ou_cancelamento_de_origem_promovida: "Estorno ou cancelamento após a carga",
  encerrado_reaparece_aberto: "Registro encerrado reapareceu em aberto",
  autor_baixa_ausente: "Autor da baixa a confirmar",
  forma_pagamento_a_confirmar: "Forma de pagamento a confirmar",
  autor_baixa_ambiguo: "Mais de um autor possível",
  campo_desconhecido: "Campo antigo a identificar",
  chave_reservada: "Referência já em uso",
  campo_estrutural_preenchido: "Campo que deveria estar vazio",
  documento_invalido: "Documento inválido",
  conta_bancaria_a_confirmar: "Conta bancária a confirmar",
  conflito_de_cadastro: "Dados de cadastro divergentes",
  linha_de_teste: "Registro de teste",
  credencial_de_gateway: "Dados de acesso à cobrança retirados",
};

type ReportRow = {
  readonly id: string;
  readonly label: string;
  readonly category: "comparison" | "retention";
  readonly pending: number;
  readonly detail: string;
  readonly total?: number;
};

function compareSection(id: string, label: string, items: readonly { missingEvidence: boolean; differences: number }[]): ReportRow {
  const missing = items.filter(({ missingEvidence }) => missingEvidence).length;
  const different = items.filter(({ missingEvidence, differences }) => !missingEvidence && differences > 0).length;
  return {
    id, label, category: "comparison", pending: missing + different, total: items.length,
    detail: `${items.length} no inventário · ${missing} sem evidência suficiente · ${different} com diferenças`,
  };
}

const COLUMNS: DenseColumn<ReportRow>[] = [
  { key: "label", header: "O que foi conferido", render: (row) => row.label },
  {
    key: "status", header: "Situação", width: 115, render: (row) => (
      <StatusPill sm
        label={ROW_STATUS[rowStatus(row)]}
        bg={row.pending > 0 ? "var(--tela-aviso-fundo)" : "var(--tela-sucesso-fundo-2)"}
        fg={row.pending > 0 ? "var(--tela-aviso)" : "var(--color-status-success)"} />
    ),
  },
  { key: "count", header: "Pendências", width: 104, align: "right", tabular: true, render: (row) => row.pending.toLocaleString("pt-BR") },
];

function formatCents(text: string, currency: string): string {
  if (!currency || !/^-?\d+$/.test(text)) return "—";
  const cents = BigInt(text);
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "−" : ""}${currency === "BRL" ? "R$" : currency} ${(absolute / 100n).toLocaleString("pt-BR")},${(absolute % 100n).toString().padStart(2, "0")}`;
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Em aberto", partially_paid: "Pago em parte", paid: "Pago", scheduled: "Agendado",
  in_dispute: "Em disputa", cancelled: "Cancelado",
};

function moneyGroup(group: string): { label: string; currency: string } {
  const unknownGroup = { label: "Valores a conferir", currency: "" };
  try {
    const parts: unknown = JSON.parse(group);
    if (!Array.isArray(parts) || parts.length !== 5) return unknownGroup;
    const [, month, status, currency, effect] = parts;
    const period = typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? month.slice(5) + "/" + month.slice(0, 4) : "Período a conferir";
    const state = typeof status === "string" && Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : "Situação a conferir";
    return { label: [period, effect === "settlement" ? "Baixa" : "Título", state].join(" · "),
      currency: typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : "" };
  } catch {
    return unknownGroup;
  }
}

const MONEY_COLUMNS: DenseColumn<MoneyComparison>[] = [
  { key: "group", header: "Período e situação", render: ({ group }) => moneyGroup(group).label },
  {
    key: "source", header: "Qtd. e valor antigos", width: 132, align: "right", tabular: true,
    render: ({ sourceCount, sourceCents, group }) => formatMoneySide(sourceCount, sourceCents, group),
  },
  {
    key: "target", header: "Qtd. e valor atuais", width: 132, align: "right", tabular: true,
    render: ({ targetCount, targetCents, group }) => formatMoneySide(targetCount, targetCents, group),
  },
  { key: "difference", header: "Diferença", width: 112, align: "right", tabular: true, render: ({ differenceCents, group }) => formatCents(differenceCents, moneyGroup(group).currency) },
];

function formatCount(count: number | undefined): string {
  return count?.toLocaleString("pt-BR") ?? "—";
}

function formatMoneySide(count: number | undefined, cents: string, group: string): string {
  return `${formatCount(count)} · ${formatCents(cents, moneyGroup(group).currency)}`;
}

const NAMES = { retention: "Motivos de retenção", comparison: "Registros conferidos", money: "Valores comparados" } as const;
type ReportFilter = keyof typeof NAMES;
const ROW_STATUS = { retained: "Retido", pending: "A conferir", checked: "Conferido" } as const;

function rowStatus(row: ReportRow): keyof typeof ROW_STATUS {
  return row.category === "retention" ? "retained" : row.pending > 0 ? "pending" : "checked";
}

function ReportDetails({ report, canReadFinancial, canSeeHolds }: {
  readonly report: LegacyReconciliationReport;
  readonly canReadFinancial: boolean;
  readonly canSeeHolds: boolean;
}) {
  const compact = useCompactOperationalTable();
  const [filter, setFilter] = useState<ReportFilter | null>(null);
  const [status, setStatus] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const parity = canReadFinancial ? report.dimensions.parity?.data : undefined;
  const money = canReadFinancial ? report.dimensions.money?.data : undefined;
  const retentionRows: ReportRow[] = (report.retentions ?? []).map(({ reason, count }) => ({
    id: reason, label: Object.hasOwn(REASON_TITLES, reason) ? REASON_TITLES[reason]! : "Motivo a confirmar",
    category: "retention", pending: count,
    detail: Object.hasOwn(REASONS, reason) ? REASONS[reason]! : "Confira o registro na área de espera.",
  }));
  const comparisonRows = parity ? [
    compareSection("fields", "Campos do sistema antigo", parity.fields),
    compareSection("entries", "Entradas e saídas", parity.entries),
  ] : [];
  const rows = [...retentionRows, ...comparisonRows].filter((row) =>
    (!filter || row.category === filter) && (!status || rowStatus(row) === status));
  const indicators = [
    { key: "retention" as const, value: retentionRows.length, hint: "na área de espera" },
    ...(parity ? [{ key: "comparison" as const, value: parity.fields.length + parity.entries.length, hint: "campos e operações avaliados" }] : []),
    ...(money ? [{ key: "money" as const, value: money.totals.length, hint: "grupos de títulos e baixas" }] : []),
  ];
  const retained = retentionRows.reduce((sum, row) => sum + row.pending, 0);
  const charts = [
    { key: "retention", label: "Registros retidos", value: retained, color: "var(--tela-aviso-marca)" },
    ...(parity ? [{ key: "comparison", label: "Campos e operações a conferir",
      value: comparisonRows.reduce((sum, row) => sum + row.pending, 0), color: "var(--tela-info)" }] : []),
  ].map((item) => ({ ...item, displayValue: item.value.toLocaleString("pt-BR"), value: item.value || null }));
  const select = (next: ReportFilter | null) => {
    setFilter(next);
    setStatus("");
    setExpanded(null);
  };
  const toggle = (next: ReportFilter) => select(next === filter ? null : next);
  const toggleDetail = (id: string) => setExpanded(expanded === id ? null : id);
  const showMoney = money && !status && (!filter || filter === "money");

  return (
    <>
      <div className="pat-kpi-row pat-kpi-row--auto conciliacao-carga__indicadores">
        {indicators.map(({ key, value, hint }) => (
          <KpiStatCard key={key} label={NAMES[key]} value={value.toLocaleString("pt-BR")} hint={hint}
            onClick={() => toggle(key)} pressed={filter === key} />
        ))}
      </div>
      <section className="aparos-card conciliacao-carga__grafico" aria-labelledby="resumo-pendencias">
        <h2 id="resumo-pendencias">Pendências da carga</h2>
        <ProportionBars items={charts} ariaLabel="Pendências da carga" pressedKey={filter}
          onSelect={(key) => toggle(key === "retention" ? "retention" : "comparison")} />
      </section>
      <section className="aparos-card" aria-label="Conferência da carga">
        <div className="pat-os-toolbar conciliacao-carga__barra">
          <div className="pat-os-tabs" role="group" aria-label="O que mostrar">
            {[{ key: null, label: "Tudo" }, ...indicators.map(({ key }) => ({ key, label: NAMES[key] }))].map(({ key, label }) => (
              <button key={label} type="button" aria-pressed={filter === key}
                className={filter === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => select(key)}>{label}</button>
            ))}
          </div>
          {filter !== "money" ? (
            <label className="conciliacao-carga__situacao">
              Situação
              <select value={status} onChange={(event) => {
                setStatus(event.target.value);
                setExpanded(null);
              }}>
                <option value="">Todas</option>
                {Object.entries(ROW_STATUS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
          ) : null}
        </div>
        {rows.length > 0 ? (
          <div className="conciliacao-carga__tabela">
            <DenseTable columns={COLUMNS} rows={rows} keyForRow={({ id }) => id} sort={null} onSort={() => {}}
              detailColumnWidth={32} expandedKey={expanded} onRowClick={({ id }) => toggleDetail(id)}
              cellTitle={(row, column) => column === "label" ? row.label : undefined}
              renderDetail={(row) => <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                  <div className="pat-ab-detail-col">
                    <DetailProp label={row.category === "retention" ? "Motivo" : "Grupo"}>{row.label}</DetailProp>
                    <DetailProp label="Conferência">{row.detail}</DetailProp>
                  </div>
                  <div className="pat-ab-detail-col">
                    <DetailProp label={row.category === "retention" ? "Registros retidos" : "Pendências"}>
                      {row.pending.toLocaleString("pt-BR")}
                    </DetailProp>
                    {row.total !== undefined ? <DetailProp label="Total avaliado">{row.total.toLocaleString("pt-BR")}</DetailProp> : null}
                  </div>
                </div>
                {row.category === "retention" && canSeeHolds ? (
                  <div className="pat-ab-detail-actions">
                    <Link className="pat-btn" to="/legacy-import/holds"><ArrowUpRight size={14} aria-hidden />Abrir área de espera</Link>
                  </div>
                ) : null}
              </div>} />
          </div>
        ) : filter !== "money" ? <StatePanel embedded tone="empty" title="Nenhum registro nesta seleção" detail="Escolha outra opção na barra da lista." /> : null}
        {showMoney ? (
          <>
            <h2 className="conciliacao-carga__titulo-valores">Valores comparados</h2>
            {money.totals.length ? (
              <div className="conciliacao-carga__tabela">
                <DenseTable columns={compact ? MONEY_COLUMNS.filter(({ key }) => key === "group" || key === "difference") : MONEY_COLUMNS} rows={money.totals} keyForRow={({ group }) => group} sort={null} onSort={() => {}}
                  expandedKey={expanded} onRowClick={({ group }) => toggleDetail(group)}
                  cellTitle={({ group }, key) => key === "group" ? moneyGroup(group).label : undefined}
                  renderDetail={({ group, sourceCount, targetCount, sourceCents, targetCents, differenceCents }) => {
                    const { label, currency } = moneyGroup(group);
                    return (
                      <div className="pat-ab-detail-content">
                        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                          <div className="pat-ab-detail-col">
                            <DetailProp label="Grupo">{label}</DetailProp>
                            <DetailProp label="Diferença">{formatCents(differenceCents, currency)}</DetailProp>
                          </div>
                          <div className="pat-ab-detail-col">
                            <DetailProp label="Sistema antigo">{formatCents(sourceCents, currency)}</DetailProp>
                            <DetailProp label="Quantidade no sistema antigo">{formatCount(sourceCount)}</DetailProp>
                            <DetailProp label="Neste sistema">{formatCents(targetCents, currency)}</DetailProp>
                            <DetailProp label="Quantidade neste sistema">{formatCount(targetCount)}</DetailProp>
                          </div>
                        </div>
                      </div>
                    );
                  }} />
              </div>
            ) : <StatePanel embedded tone="empty" title="Nenhum valor disponível para comparar" detail="Selecione Tudo para voltar à lista de registros." />}
          </>
        ) : null}
      </section>
    </>
  );
}

export function LegacyReconciliationPage() {
  const { batchId = "" } = useParams();
  const { permissions } = usePermissions();
  const allowed = LEGACY_RECONCILIATION_PERMISSIONS.every((permission) => permissions.includes(permission));
  const { state, refresh } = useLegacyReconciliation(batchId, allowed);

  const report = state.status === "success" ? state.report : null;
  const ready = report?.status === "ready";
  const canSeeHolds = permissions.includes("legacy_import:read_holds");

  return (
    <section className="page-stack aparos aparos--a conciliacao-carga" data-aparencia="A">
      <PageHeader kicker="MIGRAÇÃO" title="Conciliação da carga"
        subtitle={report ? <>
          {ready ? "Conciliação concluída." : "Conciliação bloqueada. Confira as pendências antes de liberar a carga."}
          {" "}Conferida em {formatErpInstant(report.generatedAt)}.
        </> : "Confira os registros migrados do sistema antigo."}
        actions={report && canSeeHolds ? <Link className="pat-btn" to="/legacy-import/holds">Área de espera</Link> : undefined} />
      {state.status === "loading" ? <div aria-busy="true" aria-label="Carregando relatório"><Skeleton lines={5} /></div> : null}
      {state.status === "not-found" ? <StatePanel tone="not-found" title="Relatório não encontrado" detail="Nenhuma conciliação disponível para esta carga." /> : null}
      {state.status === "empty" ? <StatePanel tone="empty" title="Nenhuma carga selecionada" detail="Abra a conciliação a partir de uma carga na área de espera." /> : null}
      {state.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não autorizado" detail="Seu acesso não inclui o relatório de conciliação." /> : null}
      {state.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente carregar novamente."
        actions={<StatePanelAction label="Tentar novamente" onClick={refresh} />} /> : null}
      {state.status === "success" ? <ReportDetails key={batchId} report={state.report}
        canReadFinancial={permissions.includes("legacy_archive:read_financial")} canSeeHolds={canSeeHolds} /> : null}
    </section>
  );
}
