import { AlertTriangle, Building2, Clock, DollarSign, Layers, TrendingUp, type LucideIcon } from "lucide-react";

import { formatCount, formatBRL, formatRate } from "../cloud-billing.money";
import { monthName, reasonLabel } from "../cloud-billing.labels";
import type { CloudBillingView } from "../cloud-billing.state";
import type { CloudBillingAction, CloudBillingViewProps } from "./cloudBilling.shared";

// B-ASS-10b (T5) / B-CONFIGURACOES-USUARIO (F7) — "O que pede atenção" (regras do mês, sem IA): cada item filtra a lista
// ou abre a ação. O desenho da tela é o `CloudBillingViewB`.

type AttentionItem = {
  readonly key: string;
  readonly kind: "alvo" | "acao";
  readonly action?: CloudBillingAction;
  readonly icon: LucideIcon;
  readonly bg: string;
  readonly fg: string;
  readonly title: string;
  readonly text: string;
};

const nonZero = (value: string | null) => value !== null && /[1-9]/.test(value);

/** "O que pede atenção": as regras do mês (a maquete, `renderA`). O item "Comparação" não é desenhado (B1). */
export function attentionItems(model: CloudBillingView): AttentionItem[] {
  const counts = model.counts;
  const items: AttentionItem[] = [];
  for (const line of model.lines.filter((item) => item.alert === "critical")) {
    items.push({
      key: `org:${line.tenantId}`,
      kind: "alvo",
      icon: TrendingUp,
      bg: "var(--tela-perigo-fundo)",
      fg: "var(--tela-perigo-marca)",
      title: "Crítico",
      text:
        line.subscriptionSource === "cancelled"
          ? `${line.tenantName}: demonstrativo do mês cancelado, e o custo de ${formatBRL(line.allocatedCost)} continua.`
          : `${line.tenantName}: custo de ${formatBRL(line.allocatedCost)} passou da assinatura de ${formatBRL(line.subscriptionAmount)}.`,
    });
  }
  if (counts.warningCount) {
    items.push({ key: "alert:warning", kind: "alvo", icon: AlertTriangle, bg: "var(--tela-aviso-fundo)", fg: "var(--tela-aviso-marca)", title: "Atenção", text: `${formatCount(counts.warningCount)} ${counts.warningCount === 1 ? "organização com custo" : "organizações com custo"} em 80 % da assinatura ou mais.` });
  }
  if (counts.withoutSubscriptionCount) {
    items.push({ key: "semass", kind: "alvo", icon: Building2, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)", title: "Grupos", text: `${formatCount(counts.withoutSubscriptionCount)} sem assinatura própria: filiais em que a matriz assina, e plano ou rastreamento sem preço.` });
  }
  if (model.global && nonZero(model.global.unallocatedOther)) {
    const reasons = model.global.unallocatedByReason.map((item) => reasonLabel(item.reason).toLocaleLowerCase("pt-BR"));
    items.push({
      key: "nr",
      kind: "alvo",
      icon: Layers,
      bg: "var(--tela-aviso-fundo)",
      fg: "var(--tela-aviso-marca)",
      title: "Não rateado",
      text: `${formatBRL(model.global.unallocatedOther)} sem dono neste mês${reasons.length ? `: ${reasons.join(" e ")}` : ""}.`,
    });
  }
  if (counts.estimateCount) {
    items.push({ key: "est", kind: "alvo", icon: Clock, bg: "var(--tela-violeta-fundo)", fg: "var(--tela-violeta)", title: "Estimativa", text: `${formatCount(counts.estimateCount)} ${counts.estimateCount === 1 ? "assinatura é estimativa" : "assinaturas são estimativa"}: demonstrativo do mês em aberto ou reaberto.` });
  }
  if (model.fx && model.fx.version > 1) {
    items.push({ key: "acao:fx", kind: "acao", action: { kind: "fx" }, icon: DollarSign, bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)", title: "Dólar", text: `O dólar de ${monthName(model.month)} foi corrigido: versão ${model.fx.version} (${formatRate(model.fx.rate, 4)}).` });
  }
  return items;
}

export function AttentionPanel({ model, onTarget, onAction }: Pick<CloudBillingViewProps, "model" | "onTarget" | "onAction">) {
  const items = attentionItems(model);
  return (
    <aside className="cb-att" aria-label="O que pede atenção">
      <div className="cb-att__head">
        <AlertTriangle size={16} aria-hidden="true" />
        <b>O que pede atenção</b>
        <span>regras do mês</span>
      </div>
      {items.length ? (
        items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              className="cb-att__item"
              data-alvo={item.kind === "alvo" ? item.key : undefined}
              aria-pressed={item.kind === "alvo" ? model.ui.alvo === item.key : undefined}
              onClick={() => (item.kind === "alvo" ? onTarget(item.key) : item.action ? onAction(item.action) : undefined)}
            >
              <span className="cb-att__icon" style={{ background: item.bg, color: item.fg }} aria-hidden="true">
                <Icon size={14} />
              </span>
              <span>
                <span className="cb-att__kind" style={{ color: item.fg }}>
                  {item.title}
                </span>
                <span className="cb-att__text">{item.text}</span>
              </span>
            </button>
          );
        })
      ) : (
        <div className="cb-att__empty">Nada pede atenção neste mês.</div>
      )}
    </aside>
  );
}
