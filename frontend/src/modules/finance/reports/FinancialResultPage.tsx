import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { StepBridge } from "../../../components/charts";
import type { StepBridgeStep } from "../../../components/charts/StepBridge";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { FinancePrintPortal } from "../accounts/FinancePrintPortal";
import type { ServerRead } from "../useServerRead";
import { FINANCIAL_RESULT_PERMISSIONS, financialResultAmount } from "./financial-result.service";
import type { FinancialResult } from "./financial-result.types";
import { useFinancialResult, useFinancialResultScopes } from "./useFinancialResult";
import { LoadingRows, PagedList } from "../yard-stamps/YardStampsParts";

// Tela-modelo: ProjectedCashFlowPage, no shell existente. O relatório depende das fontes aprovadas no servidor.
export function FinancialResultPage() {
  const { can, screenAccessLoading } = usePermissions();
  const { context } = useFinanceApiContext();
  const { session } = useAuth();
  if (screenAccessLoading) return <LoadingRows />;
  if (!FINANCIAL_RESULT_PERMISSIONS.every((permission) => can(permission))) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui os relatórios com valores." />;
  return <FinancialResultContent key={`${context.tenantId}|${session?.user.id}`} canPrint={can("reports:export")} />;
}

function FinancialResultContent({ canPrint }: { readonly canPrint: boolean }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const { activeContext } = useTenantContext();
  const params = new URLSearchParams(search);
  const raw = params.get("competencia");
  const competence = raw ?? saoPauloDay(new Date().toISOString())!.slice(0, 7);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(competence);
  // Entrada inválida não vira outro período silenciosamente e não dispara uma leitura.
  if (!valid) return <StatePanel tone="error" title="Competência inválida" detail="Escolha o mês do Resultado." actions={<StatePanelAction label="Escolher mês atual" onClick={() => { params.delete("competencia"); navigate({ search: params.toString() }); }} />} />;
  return <FinancialResultLoaded key={`${competence}|${params.get("yard_id") ?? ""}|${params.get("branch_id") ?? ""}`} competence={competence} canPrint={canPrint} organizationName={activeContext?.tenantName ?? ""} />;
}

function FinancialResultLoaded({ competence, canPrint, organizationName }: { readonly competence: string; readonly canPrint: boolean; readonly organizationName: string }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const yardId = params.get("yard_id") ?? undefined;
  const branchId = params.get("branch_id") ?? undefined;
  const read = useFinancialResult({ competence, ...(yardId ? { yardId } : {}), ...(branchId ? { branchId } : {}) });
  const scopes = useFinancialResultScopes();
  const yardLabel = scopes.data?.yards.find(({ id }) => id === yardId)?.label;
  const branchLabel = scopes.data?.branches.find(({ id }) => id === branchId)?.label;
  const scopeDescription = [branchLabel ? `Filial: ${branchLabel}` : null, yardLabel ? `Pátio: ${yardLabel}` : null].filter(Boolean).join(" · ");
  const select = (key: string, value: string) => { if (value) params.set(key, value); else params.delete(key); navigate({ search: params.toString() }); };
  const filterFields = <>
    <label>Filial <select className="ui-input" aria-label="Filial" value={branchId ?? ""} onChange={(event) => select("branch_id", event.currentTarget.value)}><option value="">Todas as filiais permitidas</option>{scopes.data?.branches.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    <label>Pátio <select className="ui-input" aria-label="Pátio" value={yardId ?? ""} onChange={(event) => select("yard_id", event.currentTarget.value)}><option value="">Todos os pátios permitidos</option>{scopes.data?.yards.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    {scopes.status === "error" || scopes.status === "forbidden" ? <p role="alert">Não foi possível carregar as opções de filial e pátio. <button type="button" className="pat-link" onClick={() => void scopes.refresh()}>Tentar novamente</button></p> : null}
  </>;
  return <FinancialResultView read={read} canPrint={canPrint && (!yardId || Boolean(yardLabel)) && (!branchId || Boolean(branchLabel))} competence={competence} organizationName={organizationName} scopeDescription={scopeDescription} filterFields={filterFields}
    onCompetence={(value) => { params.set("competencia", value); navigate({ search: params.toString() }); }}
    filtered={Boolean(yardId || branchId)} onClear={() => { params.delete("yard_id"); params.delete("branch_id"); navigate({ search: params.toString() }); }} />;
}

export function FinancialResultView({ read, canPrint, competence, organizationName, onCompetence, filtered = false, onClear, scopeDescription = "", filterFields }: {
  readonly read: ServerRead<FinancialResult>;
  readonly canPrint: boolean;
  readonly competence: string;
  readonly organizationName: string;
  readonly onCompetence: (value: string) => void;
  readonly filtered?: boolean;
  readonly onClear?: () => void;
  readonly scopeDescription?: string;
  readonly filterFields?: ReactNode;
}) {
  const [printing, setPrinting] = useState(false);
  const [group, setGroup] = useState<FinancialResult["rows"][number]["group"] | null>(null);
  const data = read.data;
  const printable = data !== null && data.status === "complete" && !read.stale && read.status === "ready";
  useEffect(() => { if (!printable || !canPrint) setPrinting(false); }, [printable, canPrint]);
  const retry = () => void read.refresh();
  const printed = useCallback(() => setPrinting(false), []);
  return <div className="sem-patio">
    <PageHeader kicker="FINANCEIRO" title="Resultado" subtitle="Receitas, custos e resultado da competência selecionada."
      actions={<><Link className="pat-btn" to="/finance">Ir ao Financeiro</Link>{read.status !== "forbidden" ? <button className="pat-btn" type="button" onClick={retry}>Atualizar</button> : null}{canPrint && printable ? <button className="pat-btn" type="button" onClick={() => setPrinting(true)}>Imprimir</button> : null}</>} />
    {read.status !== "forbidden" ? <div className="sem-patio__period"><label>Competência <input className="ui-input" type="month" aria-label="Competência" value={competence} onChange={(event) => onCompetence(event.target.value)} /></label>{filterFields}</div> : null}
    {filtered && read.status !== "forbidden" ? <p>{scopeDescription || "Recorte por filial ou pátio ativo."} <button type="button" className="pat-link" onClick={onClear}>Remover filtro</button></p> : null}
    {read.stale ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={retry} /> : null}
    {read.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui os relatórios com valores." />
      : read.status === "loading" ? <div role="status">Carregando Resultado<LoadingRows /></div>
      : read.status === "error" ? <StatePanel tone="error" title="Resultado indisponível" detail="Não foi possível consultar o Resultado. Tente novamente; se o problema continuar, fale com o administrador." actions={<StatePanelAction label="Tentar novamente" onClick={retry} />} />
      : data ? <>
        {data.status !== "complete" ? <StatePanel tone="error" title="Resultado em conferência" detail={data.status === "classification_pending" ? `${data.held.count} ${data.held.count === 1 ? "item fora" : "itens fora"} do total, no valor de ${financialResultAmount(data.held.amount, data.currency)}. Aguarde a conferência desses itens.` : "O Resultado não confere com o fechamento da competência."} /> : null}
        {data.lineage.liveRows === 0 && data.lineage.historicalRows === 0 && data.held.count === 0 ? <StatePanel tone="empty" title="Sem movimento" detail="Não há movimento financeiro nesta competência e neste recorte." /> : null}
        <StepBridge steps={financialResultBridgeSteps(data)} ariaLabel="Composição do Resultado" pressedKey={group} onSelect={(key) => setGroup((current) => current === key ? null : key as NonNullable<typeof group>)} />
        {group ? <p>Linhas do grupo selecionado. A impressão inclui o Resultado completo. <button type="button" className="pat-link" onClick={() => setGroup(null)}>Mostrar todas as linhas</button></p> : null}
        <PagedList key={group ?? "all"} rows={group ? data.rows.filter((row) => row.group === group) : data.rows} keyForRow={(row) => row.code} noun={["linha", "linhas"]}
          columns={[{ key: "label", header: "Descrição", render: (row) => row.label }, { key: "amount", header: "Valor", align: "right", tabular: true, render: (row) => financialResultAmount(row.amount, data.currency) }]}
          renderDetail={(row) => <div className="pat-ab-detail"><strong>{row.label}</strong><p>{RESULT_EXPLANATIONS[row.group]}</p><p>Competência: {data.competence}. Valor apurado: {financialResultAmount(row.amount, data.currency)}.</p></div>} />
        <p>Fechamento: {data.close.status === "open" ? "competência aberta" : data.close.matches ? "conferido" : "divergente"}.</p>
        {data.close.status === "closed" ? <p>Fechamento esperado: {financialResultAmount(data.close.expectedNet!, data.currency)} · Resultado: {financialResultAmount(data.close.reportNet, data.currency)} · Diferença: {financialResultAmount(data.close.difference!, data.currency)}</p> : null}
      </> : null}
    {printing && canPrint && printable ? <FinancePrintPortal name="financial-result" orientation="landscape" onDone={printed}><FinancialResultPrint data={data} organizationName={organizationName} filtered={filtered} scopeDescription={scopeDescription} /></FinancePrintPortal> : null}
  </div>;
}

/** Só a geometria recebe uma razão inteira limitada a 10 000. Nenhum Number representa dinheiro:
 * rótulos, totais, fechamento e impressão continuam os textos originais do servidor.
 */
export function financialResultBridgeSteps(data: FinancialResult): readonly StepBridgeStep[] {
  const definitions = [
    { key: "revenue", label: "Receitas", field: "revenue", kind: "start" },
    { key: "variable_cost", label: "Custos variáveis", field: "variableCosts", kind: "minus" },
    { key: "gross_result", label: "Lucro bruto", field: "grossResult", kind: "end" },
    { key: "fixed_cost", label: "Custos fixos", field: "fixedCosts", kind: "minus" },
    { key: "net_result", label: "Lucro líquido", field: "netResult", kind: "end" },
  ] as const;
  const values = definitions.map(({ field }) => BigInt(data.totals[field].replace(".", "")));
  const absolute = (value: bigint) => value < 0n ? -value : value;
  // Só a escala do desenho: o maior valor da ponte. Nenhum dinheiro é somado na tela.
  let maximum = 1n;
  for (const value of values) {
    if (absolute(value) > maximum) maximum = absolute(value);
  }
  return definitions.map(({ key, label, field, kind }, index) => {
    const scaled = values[index] * 10_000n / maximum;
    // A ponte usa o sinal geométrico para exibir créditos: um negativo pequeno não pode virar zero.
    return {
      key, label, kind, value: Number(scaled === 0n && values[index] < 0n ? -1n : scaled),
      displayValue: financialResultAmount(data.totals[field], data.currency).replace(`${data.currency} -`, `-${data.currency} `),
    };
  });
}

const RESULT_EXPLANATIONS = {
  revenue: "Receita da origem indicada, reconhecida no livro financeiro.",
  variable_cost: "Custos classificados como variáveis na fonte financeira aprovada.",
  gross_result: "Receitas menos custos variáveis.",
  fixed_cost: "Custos classificados como fixos na fonte financeira aprovada.",
  net_result: "Receitas menos custos variáveis e custos fixos.",
} as const;

function FinancialResultTable({ data }: { readonly data: FinancialResult }) {
  return <table className="financeiro-impresso__tabela"><thead><tr><th className="financeiro-impresso__celula financeiro-impresso__cabecalho">Descrição</th><th className="financeiro-impresso__celula financeiro-impresso__valor financeiro-impresso__cabecalho">Valor</th></tr></thead><tbody>{data.rows.map((row) => <tr key={row.code}><td className="financeiro-impresso__celula">{row.label}</td><td className="financeiro-impresso__celula financeiro-impresso__valor">{financialResultAmount(row.amount, data.currency)}</td></tr>)}</tbody></table>;
}

export function FinancialResultPrint({ data, organizationName, filtered, scopeDescription = "" }: { readonly data: FinancialResult; readonly organizationName: string; readonly filtered: boolean; readonly scopeDescription?: string }) {
  return <section aria-label="Folha do Resultado"><p>{organizationName}</p><h1>Resultado</h1><p>Competência: {data.competence} · {filtered ? scopeDescription || "Recorte selecionado" : "Todos os pátios permitidos"}</p><FinancialResultTable data={data} /><p>Fechamento: {data.close.status === "open" ? "Competência aberta" : data.close.matches ? "Conferido" : "Divergente"}</p></section>;
}
