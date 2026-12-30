import { Landmark, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { PageHeader } from "../../../../components/patterns";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import type { Cheque, ChequeDirection } from "../cheques.types";
import { EMPTY_FILTER } from "../useCheques";
import { ChequeDetail, ChequesTable, CountSkeleton, filterLabel, ListStates, MissingSettlementToggle, PendingCaption, ServerPager, type ChequesViewModel } from "./cheques.shared";

// B-SAN3-24 (24a) / B-CONFIGURACOES-USUARIO (F7) — cabeçalho, estados e a lista de cheques (abas de direção, conta e
// linha que abre o detalhe embaixo). O desenho da tela é o `ChequesViewB`.

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function ChequesHeader({ model }: { readonly model: ChequesViewModel }) {
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title="Cheques"
      subtitle="Registre, deposite, compense e devolva os cheques recebidos e emitidos. O dinheiro só se move na compensação."
      actions={
        <>
          {model.canRegister ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={model.onRegister}>
              <Plus size={15} aria-hidden="true" />
              Registrar cheque
            </button>
          ) : null}
          <Link className="pat-btn" to="/finance">
            <Landmark size={15} aria-hidden="true" />
            Ir ao Financeiro
          </Link>
        </>
      }
    />
  );
}

/** Erro sem dado anterior, acesso não permitido, mensagem da última ação e dado desatualizado (estados §7). */
export function ChequesStates({ model }: { readonly model: ChequesViewModel }) {
  const { list } = model;
  return (
    <>
      {model.message ? (
        <div role={model.message.tone === "error" ? "alert" : "status"} className={model.message.tone === "error" ? "pat-banner pat-banner--error" : "pat-banner pat-banner--info"} style={{ marginBottom: 12 }}>
          <span>{model.message.text}</span>
          <button type="button" className="pat-link" onClick={model.onDismissMessage}>
            Fechar
          </button>
        </div>
      ) : null}
      {list.stale || model.summaryStale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={model.onRetry} /> : null}
    </>
  );
}

export function ChequesBlocking({ model }: { readonly model: ChequesViewModel }) {
  if (model.list.forbidden) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os cheques desta organização. Fale com o administrador da sua organização." />;
  }
  if (model.list.failed) {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar os cheques"
        detail="A consulta ao servidor falhou. Nada foi alterado. Tente de novo em instantes."
        actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
      />
    );
  }
  return null;
}

function AccountSelect({ model }: { readonly model: ChequesViewModel }) {
  return (
    <label style={{ display: "inline-flex", alignItems: "center" }}>
      <span className="sr-only">Conta</span>
      <select className="pat-select" value={model.filter.accountId ?? ""} onChange={(event) => model.onFilter({ ...model.filter, accountId: event.currentTarget.value || null })}>
        <option value="">Todas as contas</option>
        {model.accounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.active ? account.name : `${account.name} (desativada)`}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilterChipBar({ model }: { readonly model: ChequesViewModel }) {
  const label = filterLabel(model.filter);
  if (!label) return null;
  return (
    <div className="pat-filtro-chip-bar" style={{ padding: "10px 18px 0" }}>
      <span className="pat-filtro-chip">
        {`Filtro: ${label}`}
        <button type="button" onClick={() => model.onFilter({ ...EMPTY_FILTER, accountId: model.filter.accountId })} aria-label="Limpar o filtro da lista">
          ✕
        </button>
      </span>
    </div>
  );
}

const DIRECTION_TABS: readonly { readonly id: ChequeDirection | null; readonly label: string }[] = [
  { id: "received", label: "A receber" },
  { id: "issued", label: "A pagar" },
  { id: null, label: "Todos" },
];

export function ChequeListPanel({ model, title, localFilter }: {
  readonly model: ChequesViewModel;
  readonly title: string;
  readonly localFilter?: { readonly label: string; readonly clear: () => void };
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const toggle = (cheque: Cheque) => {
    setOpenKey((current) => (current === cheque.id ? null : cheque.id));
    if (openKey !== cheque.id) model.onOpen(cheque);
  };
  const shown = model.list.items.length;
  const countText = model.list.total !== null ? plural(model.list.total, "cheque", "cheques") : plural(shown, "cheque", "cheques");
  // J-547 C3-11 — painel e barra da biblioteca (`financeiro-bc__panel`, `financeiro-bc__toolbar`: abas de 30 px), os da
  // tela-modelo Financeiro.
  return (
    <section className="financeiro-bc__panel" aria-label={title}>
      <div className="financeiro-bc__toolbar">
        <b style={{ fontSize: 14 }}>{title}</b>
        <div className="pat-os-tabs" role="tablist" aria-label="Direção">
          {DIRECTION_TABS.map((tab) => {
            const active = model.filter.direction === tab.id;
            return (
              <button
                key={tab.label}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => model.onFilter({ ...model.filter, direction: tab.id })}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <AccountSelect model={model} />
        <MissingSettlementToggle model={model} />
        <span className="pat-os-count" style={{ marginLeft: "auto" }} aria-busy={model.list.loading ? true : undefined}>
          {model.list.loading ? <CountSkeleton width={64} /> : countText}
        </span>
      </div>
      <FilterChipBar model={model} />
      {localFilter ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip">
            {localFilter.label}
            <button type="button" aria-label="Limpar o prazo dos cheques" onClick={localFilter.clear}>×</button>
          </span>
        </div>
      ) : null}
      <PendingCaption list={model.list} filter={model.filter} />
      <div style={{ marginTop: 10 }}>
        <ListStates model={model} emptyText={localFilter || filterLabel(model.filter) ? "Nenhum cheque com este filtro." : "Nenhum cheque registrado ainda."}>
          <ChequesTable rows={model.list.items} accounts={model.accounts} accountsLoading={model.accountsLoading} openKey={openKey} onToggle={toggle} withDirection renderDetail={(cheque) => <ChequeDetail model={model} cheque={cheque} />} />
        </ListStates>
      </div>
      {!localFilter && model.filter.status !== "pending" && !model.list.loading && shown > 0 ? <ServerPager model={model} shown={shown} /> : null}
    </section>
  );
}
