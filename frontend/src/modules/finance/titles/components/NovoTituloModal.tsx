import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { SupplierFormModal } from "../../../registry/suppliers/components/SupplierFormModal";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import type { HistoryCategory } from "../../classifications/financial-categories.types";
import { financeErrorMessage } from "../../entries/finance-errors";
import { newClientActionId, parseMoneyInput } from "../../entries/useFinanceActions";
import { localIsoDate } from "../../pages/financeiro.state";
import { formatBRL } from "../financial-titles.adapter";
import { createFinancialTitle, createTitleInstallments, getClassificationSuggestion, getNextTitleDocument, previewTitleInstallments } from "../financial-titles.service";
import type { ClassificationSuggestion, CreateTitleBase, FinancialTitlesApiContext, InstallmentPreview } from "../financial-titles.types";
import { dropTitleAttempt, keepTitleAttempt, readTitleAttempts, titleAttemptsKey, type TitleAttempt } from "../title-attempts";
import type { TitleClassificationOption, TitleClassificationOptions } from "../useFinancialTitles";

// B-LEG-M04-07 (07c) — NOVA CONTA A PAGAR, à vista ou em parcelas (telas antigas cobranca-1-010, 1-011, 2-003 e 2-004 numa
// só). Nasce do `LancamentoAvulsoForm`: pop-up em paisagem, chave de envio criada ao abrir e repetida em todo reenvio.
//   • Quem divide o valor é o servidor: com mais de uma parcela, a tela pede a prévia, mostra e envia a MESMA grade.
//   • A sugestão (número do documento, centro de custo e origem) só entra com o clique de quem está lançando.
//   • "Salvar e lançar outra" é o modo rápido: a conta, as datas e a classificação ficam para a próxima.
//   • Envio sem resposta fica guardado neste navegador, por organização e pessoa. Enquanto houver um, a janela só confere:
//     reenvia o MESMO conteúdo com a MESMA chave. Conta diferente só sai depois que o servidor disser o que houve com ele.

const MAX_INSTALLMENTS = 99;
const YARD_FILTERS: YardsFilters = { search: "", isActive: "active", limit: 100 };

const MESSAGES: Readonly<Record<string, string>> = {
  creation_requirement_missing: "Escolha a conta prevista para o pagamento.",
  yard_id_required: "Escolha o pátio desta conta a pagar.",
  yard_not_found: "O pátio escolhido não está disponível para você.",
  account_not_linked_to_yard: "A conta escolhida não atende este pátio. Troque a conta ou o pátio.",
  invalid_party_reference: "O fornecedor escolhido não está mais disponível. Escolha outro.",
  party_name_required: "Informe quem recebe o pagamento.",
  invalid_cost_center_reference: "O centro de custo escolhido não está mais disponível.",
  invalid_origin_category_reference: "A origem escolhida não está mais disponível.",
  invalid_financial_category_reference: "O histórico bancário escolhido não está mais disponível.",
  invalid_installments: "Informe de 1 a 99 parcelas e um intervalo de 1 a 12 meses.",
  installment_amount_too_small: "O valor é pequeno demais para tantas parcelas.",
  installment_sum_mismatch: "A soma das parcelas não fecha o valor total. Peça a prévia de novo.",
  invalid_amount_precision: "Informe o valor com no máximo duas casas decimais.",
  invalid_due_date: "Informe um vencimento válido.",
  due_date_required: "Informe o vencimento.",
  direction_forbidden: "Seu perfil não lança contas a pagar.",
  period_closed: "O mês da emissão está fechado. Mude a data de emissão ou peça a reabertura.",
  client_action_conflict: "Este envio já foi registrado com outros dados. Confira a lista A pagar antes de lançar de novo.",
};
const NOT_KEPT = "Este navegador não guardou o registro do envio, por isso a conta não foi enviada. Libere espaço no navegador e tente de novo.";
// Na conferência, só erros do próprio conteúdo ou conflito da chave encerram a tentativa. Uma recusa do período ou do
// vínculo da conta pode ocorrer enquanto o primeiro pedido ainda está terminando e não confirma se ele foi gravado.
const NOTHING_SAVED: ReadonlySet<string> = new Set([
  "client_action_conflict", "invalid_amount_precision", "invalid_installments",
  "installment_amount_too_small", "installment_sum_mismatch", "invalid_due_date", "due_date_required", "party_name_required",
]);

/** Rede, tempo esgotado, erro do servidor ou resposta ilegível: a conta pode ter sido gravada. */
const isUncertain = (error: unknown) => !(error instanceof ApiError) || error.status === 408 || error.status >= 500;
const errorText = (error: unknown) => (error instanceof ApiError && error.reason && MESSAGES[error.reason]) || financeErrorMessage(error);
const dayLabel = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const attemptLabel = (attempt: TitleAttempt) =>
  attempt.kind === "single"
    ? `${attempt.body.party_name} · ${formatBRL(attempt.body.amount)} · vence em ${dayLabel(attempt.body.due_date)}`
    : `${attempt.body.party_name} · ${formatBRL(attempt.body.total_amount)} em ${attempt.body.installments.length} parcelas`;

type Payee = { readonly id: string; readonly name: string };

export function NovoTituloModal({
  context,
  personId,
  accounts,
  options,
  history,
  access,
  onCreated,
  onUncertain,
  onClose,
}: {
  readonly context: FinancialTitlesApiContext;
  /** De quem é o envio guardado: outra pessoa neste navegador não o vê. */
  readonly personId: string | undefined;
  readonly accounts: readonly FinancialAccount[];
  readonly options: TitleClassificationOptions;
  readonly history: readonly HistoryCategory[];
  readonly access: { readonly readSuppliers: boolean; readonly createSuppliers: boolean; readonly manageWorkshop: boolean; readonly readYards: boolean };
  /** Gravou: a página relê a lista. A janela decide se fecha. */
  readonly onCreated: () => void;
  /** Sem resposta útil ou conflito: pode haver título que a lista ainda não mostra. */
  readonly onUncertain: () => void;
  readonly onClose: () => void;
}) {
  const attemptsKey = titleAttemptsKey(context.tenantId, personId);
  const [pending, setPending] = useState(() => readTitleAttempts(attemptsKey));
  const [clientActionId, setClientActionId] = useState(newClientActionId);
  const [payee, setPayee] = useState<Payee | null>(null);
  const [otherName, setOtherName] = useState("");
  const [document, setDocument] = useState("");
  const [description, setDescription] = useState("");
  const [amountText, setAmountText] = useState("");
  const [issueDate, setIssueDate] = useState(() => localIsoDate());
  const [dueDate, setDueDate] = useState("");
  const [countText, setCountText] = useState("1");
  const [intervalText, setIntervalText] = useState("1");
  const [accountId, setAccountId] = useState("");
  const [yardId, setYardId] = useState("");
  const [costCenterId, setCostCenterId] = useState("");
  const [originId, setOriginId] = useState("");
  const [historyId, setHistoryId] = useState("");
  const [preview, setPreview] = useState<{ readonly key: string; readonly value: InstallmentPreview } | null>(null);
  const [nextDocument, setNextDocument] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<ClassificationSuggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [launched, setLaunched] = useState(0);
  const [supplierFormOpen, setSupplierFormOpen] = useState(false);

  useEffect(() => {
    let current = true;
    void getNextTitleDocument(context, "payable").then(
      (value) => current && setNextDocument(value),
      () => current && setNextDocument(null), // sem sugestão, o número continua livre
    );
    return () => {
      current = false;
    };
  }, [context, launched]);

  const payeeId = payee?.id ?? null;
  useEffect(() => {
    setSuggestion(null);
    if (!payeeId) return;
    let current = true;
    void getClassificationSuggestion(context, { partyId: payeeId, partyType: "supplier", direction: "payable" }).then(
      (value) => current && setSuggestion(value),
      () => undefined, // sem sugestão, a classificação continua manual
    );
    return () => {
      current = false;
    };
  }, [context, payeeId]);

  const count = /^\d{1,2}$/.test(countText.trim()) ? Number(countText) : 0;
  const interval = /^\d{1,2}$/.test(intervalText.trim()) ? Number(intervalText) : 0;
  const amount = parseMoneyInput(amountText);
  const parcelled = count > 1;
  // A prévia só vale para os números que a geraram: mudou um deles, ela some e precisa ser pedida de novo.
  const previewKey = `${amountText}|${countText}|${intervalText}|${dueDate}`;
  const grid = preview?.key === previewKey ? preview.value : null;

  const activeOnly = (list: readonly TitleClassificationOption[]) => list.filter((item) => item.isActive);
  const suggestedCenter = activeOnly(options.costCenters).find((item) => item.id === suggestion?.costCenter?.id);
  const suggestedOrigin = activeOnly(options.origins).find((item) => item.id === suggestion?.originCategory?.id);
  const hasSuggestion = Boolean((suggestedCenter && suggestedCenter.id !== costCenterId) || (suggestedOrigin && suggestedOrigin.id !== originId));

  function problem(): string | null {
    if (!payee && !otherName.trim()) return access.readSuppliers ? "Escolha o fornecedor ou escreva quem recebe." : "Escreva quem recebe o pagamento.";
    if (!Number.isFinite(amount) || amount <= 0) return "Informe um valor maior que zero.";
    if (!accountId) return "Escolha a conta prevista para o pagamento.";
    if (!issueDate) return "Informe a data de emissão.";
    if (!dueDate) return parcelled ? "Informe o vencimento da primeira parcela." : "Informe o vencimento.";
    if (count < 1 || count > MAX_INSTALLMENTS) return "Informe de 1 a 99 parcelas.";
    if (parcelled && (interval < 1 || interval > 12)) return "Informe um intervalo de 1 a 12 meses.";
    return null;
  }

  function base(): CreateTitleBase {
    return {
      direction: "payable",
      ...(payee ? { party_type: "supplier", party_id: payee.id, party_name: payee.name } : { party_type: "other", party_name: otherName.trim() }),
      issue_date: issueDate,
      account_id: accountId,
      ...(document.trim() ? { document: document.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(yardId ? { yard_id: yardId } : {}),
      ...(costCenterId ? { cost_center_id: costCenterId } : {}),
      ...(originId ? { origin_category_id: originId } : {}),
      ...(historyId ? { financial_category_id: historyId } : {}),
    };
  }

  function startNext() {
    setClientActionId(newClientActionId());
    setLaunched((value) => value + 1);
    setPayee(null);
    setOtherName("");
    setDocument("");
    setDescription("");
    setAmountText("");
    setCountText("1");
    setPreview(null);
  }

  const post = (attempt: TitleAttempt) => (attempt.kind === "single" ? createFinancialTitle(context, attempt.body) : createTitleInstallments(context, attempt.body));

  /** Envio em dúvida: repete o mesmo conteúdo com a mesma chave. Se já foi gravado, o servidor devolve a conta que existe. */
  async function check(attempt: TitleAttempt) {
    if (busy) return;
    const actionId = attempt.body.client_action_id;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await post(attempt);
      dropTitleAttempt(attemptsKey, actionId);
      onCreated();
      setDone(`Confirmado: a conta a pagar de ${attempt.body.party_name} está gravada, uma vez só. Pode lançar a próxima.`);
      startNext();
    } catch (caught) {
      const reason = caught instanceof ApiError ? caught.reason : undefined;
      if (!isUncertain(caught) && reason && NOTHING_SAVED.has(reason)) {
        dropTitleAttempt(attemptsKey, actionId);
        if (reason === "client_action_conflict") {
          setClientActionId(newClientActionId());
          onUncertain();
        }
        setError(reason === "client_action_conflict" ? errorText(caught) : `A conta de ${attempt.body.party_name} não foi gravada. ${errorText(caught)}`);
      } else {
        onUncertain();
        setError(isUncertain(caught) ? "O servidor ainda não respondeu. Tente conferir de novo daqui a pouco." : `Ainda não deu para conferir. ${errorText(caught)}`);
      }
    } finally {
      setPending(readTitleAttempts(attemptsKey));
      setBusy(false);
    }
  }

  async function askPreview() {
    if (busy) return;
    const missing = problem();
    setDone(null);
    setError(missing);
    if (missing) return;
    setBusy(true);
    try {
      const value = await previewTitleInstallments(context, { ...base(), total_amount: amount, installments: { count, first_due_date: dueDate, interval_months: interval } });
      setPreview({ key: previewKey, value });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function save(another: boolean) {
    if (busy) return;
    const missing = problem();
    setDone(null);
    setError(missing);
    if (missing) return;
    if (parcelled && !grid) return void askPreview();
    // Outra aba da mesma pessoa pode ter deixado um envio em dúvida: ele vem antes de qualquer conta nova.
    const waiting = readTitleAttempts(attemptsKey);
    if (waiting.length > 0) return setPending(waiting);
    const attempt: TitleAttempt =
      parcelled && grid
        ? {
            kind: "installments",
            body: {
              ...base(),
              total_amount: grid.totalAmount,
              installments: grid.installments.map((item) => ({ due_date: item.dueDate.slice(0, 10), amount: item.amount })),
              client_action_id: clientActionId,
            },
          }
        : { kind: "single", body: { ...base(), amount, due_date: dueDate, client_action_id: clientActionId } };
    // Guarda ANTES de enviar: se a página cair no meio, a dúvida não se perde.
    if (!keepTitleAttempt(attemptsKey, attempt)) return setError(NOT_KEPT);
    setBusy(true);
    try {
      await post(attempt);
      dropTitleAttempt(attemptsKey, clientActionId);
      onCreated();
      if (!another) return onClose();
      setDone(parcelled ? `${count} parcelas de ${attempt.body.party_name} lançadas. Pode lançar a próxima.` : `Conta de ${attempt.body.party_name} lançada. Pode lançar a próxima.`);
      startNext();
    } catch (caught) {
      if (isUncertain(caught)) {
        onUncertain();
        return setPending(readTitleAttempts(attemptsKey));
      }
      // Recusa no primeiro envio: nada foi gravado, e a mesma chave serve para a conta corrigida.
      dropTitleAttempt(attemptsKey, clientActionId);
      if (caught instanceof ApiError && caught.reason === "client_action_conflict") {
        setClientActionId(newClientActionId());
        onUncertain();
      }
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  const select = (label: string, name: string, value: string, empty: string, list: readonly { readonly id: string; readonly name: string }[], onChange: (next: string) => void) => (
    <label className="ui-field">
      <span>{label}</span>
      <select className="ui-input" name={name} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)}>
        <option value="">{empty}</option>
        {list.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );

  const waiting = pending[0];
  if (waiting) {
    return (
      <Modal title="Nova conta a pagar" open onClose={busy ? () => {} : onClose} size="lg">
        <form
          aria-label="Nova conta a pagar"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void check(waiting);
          }}
        >
          <div className="ui-alert ui-alert--warning" role="alert">
            <b>Não deu para confirmar se a conta a pagar foi gravada.</b>
            <p style={{ margin: "8px 0 0" }}>{attemptLabel(waiting)}</p>
          </div>
          <p>
            Confira antes de lançar outra conta ou de mudar esta. A conferência repete o mesmo envio: se a conta já estiver gravada, ela não é lançada de novo; se não estiver, é gravada agora.
          </p>
          {pending.length > 1 ? <p>{`Há ${pending.length} envios para conferir, um de cada vez.`}</p> : null}
          {done ? (
            <div className="ui-alert ui-alert--info" role="status" style={{ marginTop: 12 }}>
              {done}
            </div>
          ) : null}
          {error ? (
            <div className="ui-alert ui-alert--danger" role="alert" style={{ marginTop: 12 }}>
              {error}
            </div>
          ) : null}
          <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>
              Deixar para depois
            </button>
            <button type="submit" className="pat-btn pat-btn--primary" disabled={busy}>
              {busy ? "Conferindo…" : "Conferir e concluir"}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <>
      <Modal title="Nova conta a pagar" open onClose={busy ? () => {} : onClose} size="lg">
        <form
          aria-label="Nova conta a pagar"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save(false);
          }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, alignItems: "start" }}>
            {access.readSuppliers ? <SupplierField value={payee} disabled={busy} onChange={setPayee} onNew={access.createSuppliers ? () => setSupplierFormOpen(true) : undefined} /> : null}
            {payee ? null : (
              <label className="ui-field">
                <span>{access.readSuppliers ? "Ou escreva quem recebe" : "Quem recebe"}</span>
                <input className="ui-input" name="quem-recebe" value={otherName} maxLength={160} disabled={busy} onChange={(event) => setOtherName(event.target.value)} />
              </label>
            )}
            <label className="ui-field">
              <span>Documento</span>
              <input className="ui-input" name="documento" value={document} maxLength={60} disabled={busy} onChange={(event) => setDocument(event.target.value)} placeholder="Número da nota ou do boleto" />
              {nextDocument && !document ? (
                <button type="button" className="pat-link" disabled={busy} onClick={() => setDocument(nextDocument)}>
                  {`Usar o próximo número: ${nextDocument}`}
                </button>
              ) : null}
            </label>
            <label className="ui-field">
              <span>{parcelled ? "Valor total (R$)" : "Valor (R$)"}</span>
              <input className="ui-input" name="valor" inputMode="decimal" value={amountText} disabled={busy} onChange={(event) => setAmountText(event.target.value)} placeholder="0,00" />
            </label>
            <label className="ui-field">
              <span>Emissão</span>
              <input className="ui-input" name="emissao" type="date" value={issueDate} disabled={busy} onChange={(event) => setIssueDate(event.target.value)} />
            </label>
            <label className="ui-field">
              <span>{parcelled ? "Vencimento da 1ª parcela" : "Vencimento"}</span>
              <input className="ui-input" name="vencimento" type="date" value={dueDate} disabled={busy} onChange={(event) => setDueDate(event.target.value)} />
            </label>
            <label className="ui-field">
              <span>Parcelas</span>
              <input className="ui-input" name="parcelas" inputMode="numeric" value={countText} maxLength={2} disabled={busy} onChange={(event) => setCountText(event.target.value)} />
            </label>
            {parcelled ? (
              <label className="ui-field">
                <span>Intervalo em meses</span>
                <input className="ui-input" name="intervalo" inputMode="numeric" value={intervalText} maxLength={2} disabled={busy} onChange={(event) => setIntervalText(event.target.value)} />
              </label>
            ) : null}
            {select("Conta prevista", "conta", accountId, "Escolha a conta", accounts.filter((account) => account.active), setAccountId)}
            {access.readYards ? <YardField value={yardId} disabled={busy} onChange={setYardId} /> : null}
            {options.loading ? <span className="pat-skel" aria-busy="true" aria-label="Carregando as classificações" style={{ display: "block", height: 60 }} /> : null}
            {!options.loading && !options.failed && !options.forbidden ? (
              <>
                {select("Centro de custo", "centro-de-custo", costCenterId, "Sem centro de custo", activeOnly(options.costCenters), setCostCenterId)}
                {select("Origem", "origem", originId, "Sem origem", activeOnly(options.origins), setOriginId)}
              </>
            ) : null}
            {history.length > 0 ? select("Histórico bancário", "historico", historyId, "Sem histórico", history, setHistoryId) : null}
            <label className="ui-field" style={{ gridColumn: "1 / -1" }}>
              <span>Descrição</span>
              <input className="ui-input" name="descricao" value={description} maxLength={2000} disabled={busy} onChange={(event) => setDescription(event.target.value)} placeholder="Opcional" />
            </label>
          </div>
          {options.failed ? (
            <p className="financeiro-bc__unavailable" role="alert">
              Não foi possível carregar centros de custo e origens.{" "}
              <button type="button" className="pat-link" onClick={options.refresh}>
                Tentar novamente
              </button>
            </p>
          ) : null}
          {hasSuggestion ? (
            <button
              type="button"
              className="pat-btn"
              style={{ marginTop: 12 }}
              disabled={busy}
              onClick={() => {
                if (suggestedCenter) setCostCenterId(suggestedCenter.id);
                if (suggestedOrigin) setOriginId(suggestedOrigin.id);
              }}
            >
              {`Usar a classificação mais comum deste fornecedor: ${[suggestedCenter?.name, suggestedOrigin?.name].filter(Boolean).join(" · ")}`}
            </button>
          ) : null}
          {parcelled && grid ? (
            <div role="group" aria-label="Prévia das parcelas" style={{ marginTop: 12 }}>
              <b>{`Prévia: ${grid.installments.length} parcelas, total de ${formatBRL(grid.totalAmount)}`}</b>
              <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, maxHeight: 132, overflowY: "auto" }}>
                {grid.installments.map((item) => (
                  <li key={item.number}>
                    <b>{item.label}</b> {`· ${dayLabel(item.dueDate)} · ${formatBRL(item.amount)}`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {done ? (
            <div className="ui-alert ui-alert--info" role="status" style={{ marginTop: 12 }}>
              {done}
            </div>
          ) : null}
          {error ? (
            <div className="ui-alert ui-alert--danger" role="alert" style={{ marginTop: 12 }}>
              {error}
            </div>
          ) : null}
          <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", position: "sticky", bottom: 0, background: "var(--surface-panel)", padding: "8px 0" }}>
            <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>
              Cancelar
            </button>
            {parcelled && !grid ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => void askPreview()} disabled={busy}>
                {busy ? "Calculando…" : "Ver as parcelas"}
              </button>
            ) : (
              <>
                <button type="button" className="pat-btn" onClick={() => void save(true)} disabled={busy}>
                  Salvar e lançar outra
                </button>
                <button type="submit" className="pat-btn pat-btn--primary" disabled={busy}>
                  {busy ? "Lançando…" : parcelled ? `Lançar ${count} parcelas` : "Lançar conta a pagar"}
                </button>
              </>
            )}
          </div>
        </form>
      </Modal>
      {supplierFormOpen ? (
        <SupplierFormModal
          supplier={null}
          context={context}
          canManageWorkshop={access.manageWorkshop}
          onClose={() => setSupplierFormOpen(false)}
          onSaved={(saved) => {
            setSupplierFormOpen(false);
            if (saved) setPayee({ id: saved.id, name: saved.name });
          }}
        />
      ) : null}
    </>
  );
}

function SupplierField({ value, disabled, onChange, onNew }: { readonly value: Payee | null; readonly disabled: boolean; readonly onChange: (next: Payee | null) => void; readonly onNew?: () => void }) {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const filters = useMemo<SuppliersFilters>(() => ({ search, isActive: "active", limit: 100 }), [search]);
  const suppliers = useSuppliers(filters);
  // O escolhido continua na lista mesmo quando a busca o tira dela, ou quando acabou de ser cadastrado.
  const listed = value && !suppliers.items.some((item) => item.id === value.id) ? [value, ...suppliers.items] : suppliers.items;
  return (
    <div className="ui-field">
      <label className="ui-field">
        <span>Fornecedor</span>
        <select
          className="ui-input"
          name="fornecedor"
          value={value?.id ?? ""}
          disabled={disabled}
          onChange={(event) => {
            const chosen = listed.find((item) => item.id === event.target.value);
            onChange(chosen ? { id: chosen.id, name: chosen.name } : null);
          }}
        >
          <option value="">{suppliers.loading ? "Carregando…" : "Escolha o fornecedor"}</option>
          {listed.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      {text || suppliers.pagination.total > suppliers.items.length ? (
        <input className="ui-input" type="search" name="busca-fornecedor" aria-label="Buscar fornecedor pelo nome" placeholder="Buscar pelo nome" value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} />
      ) : null}
      {suppliers.source === "fallback" ? <small role="alert">{suppliers.error ?? "Não foi possível consultar os fornecedores."}</small> : null}
      {onNew ? (
        <button type="button" className="pat-link" disabled={disabled} onClick={onNew}>
          Cadastrar fornecedor
        </button>
      ) : null}
    </div>
  );
}

function YardField({ value, disabled, onChange }: { readonly value: string; readonly disabled: boolean; readonly onChange: (next: string) => void }) {
  const yards = useYards(YARD_FILTERS);
  return (
    <label className="ui-field">
      <span>Pátio</span>
      <select className="ui-input" name="patio" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">O pátio da conta escolhida</option>
        {yards.items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {yards.error ? <small className="form-error" role="alert">A lista de pátios não carregou. Feche e abra de novo para tentar.</small> : null}
    </label>
  );
}
