import type { FormEvent } from "react";
import { useId, useMemo, useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { adjustableLines, formatMoney, getLinePrimaryLabel, normalizeMoneyInput } from "../charges.adapter";
import { createCharge } from "../charges.service";
import { newEntryClientActionId } from "../useEntryComposition";
import type { ChargeCreateInput, ChargeLine, ChargesApiContext, ManualChargeKind } from "../charges.types";

// Lançamento manual de encargo (charging:create). SÓ ADDITIONAL | ADJUSTMENT — DAILY é PRIVATIVA do motor (o
// seletor nem a oferece; o backend recusaria com 422 daily_is_engine_only). ADJUSTMENT = correção append-only
// (RN-DIA-05): delta ASSINADO + encargo-alvo obrigatório. §2.8: o alvo é escolhido por rótulo+valor, nunca UUID cru.
const footerStyle = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" } as const;

// Opções do seletor de tipo — a ORDEM/valores espelham ManualChargeKind. DAILY/REMOVAL ausentes por decisão.
export const MANUAL_CHARGE_OPTIONS: readonly { value: ManualChargeKind; label: string }[] = [
  { value: "ADDITIONAL", label: "Adicional (guincho especial, içamento, etc.)" },
  { value: "ADJUSTMENT", label: "Ajuste (correção retroativa)" },
];

export function LancamentoChargeModal({
  processId,
  lines,
  currency,
  context,
  onClose,
  onDone,
  onRefresh,
}: {
  readonly processId: string;
  readonly lines: readonly ChargeLine[];
  readonly currency: string;
  readonly context: ChargesApiContext;
  readonly onClose: () => void;
  /** Chamado depois do registro. Se devolver uma promessa (recarga da Guia de débitos), o modal continua em
   *  "Registrando…", com o botão desabilitado, até ela terminar — a guia já mostra o encargo quando ele fecha e não
   *  há janela para lançar o mesmo encargo duas vezes (demo 02/11). */
  readonly onDone: () => void | Promise<void>;
  /** Recarrega a Guia de débitos SEM fechar o modal: a cobrança pode já estar nela (envio repetido, conflito de chave ou
   *  resposta perdida), e quem lança precisa ver a guia antes de decidir. */
  readonly onRefresh: () => void | Promise<void>;
}) {
  // Nasce com o formulário e se repete em todo reenvio dele: o servidor reconhece o envio e não lança a cobrança de novo.
  const [clientActionId] = useState(newEntryClientActionId);
  const [kind, setKind] = useState<ManualChargeKind>("ADDITIONAL");
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitValue, setUnitValue] = useState("");
  const [adjustmentTarget, setAdjustmentTarget] = useState("");
  const [adjustmentValue, setAdjustmentValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [replayed, setReplayed] = useState(false);
  // Houve um envio sem resposta: até o servidor decidir (409/422), nenhuma frase pode dizer que a cobrança não foi lançada.
  const [uncertain, setUncertain] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeId = useId();
  const rejectedDiscountAmount = notice?.invalidAdjustmentAmount === true;

  // Só encargos NÃO-ADJUSTMENT podem ser corrigidos (o backend recusa ajuste-de-ajuste).
  const targets = useMemo(() => adjustableLines(lines), [lines]);

  function clearDiscountAmountError() {
    if (rejectedDiscountAmount) setNotice(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || replayed || rejectedDiscountAmount) return;
    setNotice(null);
    // Depois de um envio incerto, erro de preenchimento não pode sair sob "Não foi possível lançar".
    const invalid = (message: string) => setNotice(uncertain ? { ...refused(message), title: "Confira o preenchimento" } : refused(message));

    if (!clientActionId) {
      invalid("Este navegador não conseguiu criar uma chave segura. Atualize a página e tente novamente.");
      return;
    }
    if (!description.trim()) {
      invalid("Descreva o encargo (fica registrado na cadeia de eventos).");
      return;
    }

    const input = buildInput(kind, { description, quantity, unitValue, adjustmentTarget, adjustmentValue, currency });
    if (typeof input === "string") {
      invalid(input);
      return;
    }

    setSaving(true);
    try {
      const result = await createCharge(context, processId, { ...input, clientActionId });
      if (result.replayed) {
        await onRefresh();
        setReplayed(true);
        setNotice(REPLAYED_NOTICE);
        return;
      }
      await onDone();
    } catch (err) {
      const next = noticeFor(err, uncertain);
      setUncertain(next === UNCERTAIN_NOTICE);
      setNotice(next);
      if (next === UNCERTAIN_NOTICE || next === CONFLICT_NOTICE) await onRefresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Lançar encargo manual" open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {notice ? (
          <div role="alert" id={noticeId}>
            <Alert title={notice.title} tone={notice.tone}>
              {notice.message}
            </Alert>
          </div>
        ) : null}

        <fieldset className="m03-lancamento-encargo__campos" disabled={saving || replayed}>
          <Select label="Tipo de encargo *" value={kind} onChange={(event) => {
            setKind(event.target.value as ManualChargeKind);
            clearDiscountAmountError();
          }} required>
            {MANUAL_CHARGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          {kind === "ADDITIONAL" ? (
            <>
              <Input label="Quantidade *" value={quantity} onChange={(event) => setQuantity(event.target.value)} inputMode="decimal" required />
              <Input
                label="Valor unitário (R$) *"
                value={unitValue}
                onChange={(event) => setUnitValue(event.target.value)}
                inputMode="decimal"
                placeholder="0,00"
                required
              />
            </>
          ) : (
            <>
              <Select label="Encargo a corrigir *" value={adjustmentTarget} onChange={(event) => {
                setAdjustmentTarget(event.target.value);
                clearDiscountAmountError();
              }} required>
                <option value="">Selecione o encargo…</option>
                {targets.map((line) => (
                  <option key={line.id} value={line.id}>
                    {getLinePrimaryLabel(line)} · {formatMoney(line.totalAmount, line.currency)}
                  </option>
                ))}
              </Select>
              <Input
                label="Valor do ajuste (R$) *"
                value={adjustmentValue}
                onChange={(event) => {
                  setAdjustmentValue(event.target.value);
                  clearDiscountAmountError();
                }}
                aria-invalid={rejectedDiscountAmount || undefined}
                aria-describedby={rejectedDiscountAmount ? noticeId : undefined}
                inputMode="decimal"
                placeholder="-0,00"
                helper="Use valor negativo para estorno/redução. A correção é registrada como novo lançamento (sem apagar o original)."
                required
              />
            </>
          )}
          <div className="m03-lancamento-encargo__descricao">
            <Input label="Descrição *" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={280} required />
          </div>
        </fieldset>

        <footer style={footerStyle}>
          {replayed ? (
            <Button type="button" onClick={onClose}>
              Fechar
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
                Cancelar
              </Button>
              <Button type="submit" disabled={saving || rejectedDiscountAmount}>
                {saving ? "Registrando…" : "Registrar encargo"}
              </Button>
            </>
          )}
        </footer>
      </form>
    </Modal>
  );
}

type RawForm = {
  readonly description: string;
  readonly quantity: string;
  readonly unitValue: string;
  readonly adjustmentTarget: string;
  readonly adjustmentValue: string;
  readonly currency: string;
};

// Constrói e VALIDA o input (retorna string com a mensagem de erro quando inválido). Dinheiro sempre canônico.
export function buildInput(kind: ManualChargeKind, form: RawForm): ChargeCreateInput | string {
  const description = form.description.trim();

  if (kind === "ADJUSTMENT") {
    if (!form.adjustmentTarget) return "Selecione o encargo a corrigir.";
    const delta = normalizeMoneyInput(form.adjustmentValue, true);
    if (delta === null) return "Informe um valor de ajuste válido (ex.: -50,00).";
    if (Number(delta) === 0) return "O valor do ajuste não pode ser zero.";
    const magnitude = Math.abs(Number(delta)).toFixed(2);
    return {
      kind,
      description,
      adjustmentOfChargeId: form.adjustmentTarget,
      totalAmount: delta, // assinado (delta de correção)
      unitAmount: magnitude, // magnitude (>= 0, exigida pelo CHECK do ledger)
      quantity: "1",
      currency: form.currency,
    };
  }

  const quantity = normalizeMoneyInput(form.quantity);
  if (quantity === null || Number(quantity) <= 0) return "Informe uma quantidade válida (maior que zero).";
  const unitAmount = normalizeMoneyInput(form.unitValue);
  if (unitAmount === null) return "Informe um valor unitário válido (ex.: 150,00).";
  return { kind, description, quantity, unitAmount, currency: form.currency };
}

type Notice = {
  readonly title: string;
  readonly message: string;
  readonly tone: "info" | "warning" | "danger";
  readonly invalidAdjustmentAmount?: true;
};

const REPLAYED_NOTICE: Notice = {
  title: "Cobrança já registrada",
  message: "Esta cobrança já estava registrada; nada foi lançado de novo.",
  tone: "info",
};
const CONFLICT_NOTICE: Notice = {
  title: "Confira a guia",
  message: "Este envio já foi registrado com outros dados. Confira a guia antes de tentar de novo.",
  tone: "warning",
};
const UNCERTAIN_NOTICE: Notice = {
  title: "Resposta não recebida",
  message: "Não deu para confirmar se a cobrança foi gravada. Tente de novo aqui: ela não será lançada duas vezes.",
  tone: "warning",
};

function refused(message: string): Notice {
  return { title: "Não foi possível lançar", message, tone: "danger" };
}

// Rede caída, resposta ilegível, 5xx e o 400 `invalid_request` (a rota responde assim à falha inesperada do banco) são
// INCERTEZA: a cobrança pode ter sido gravada. 409 e 422 são a decisão do
// servidor, que relê a chave antes de recusar. Depois de um envio incerto, outra recusa (sessão, acesso) não decide nada.
function noticeFor(err: unknown, uncertain: boolean): Notice {
  if (!(err instanceof ApiError) || err.status >= 500 || err.reason === "invalid_request") return UNCERTAIN_NOTICE;
  if (err.status === 422 && err.reason === "transport_discount_exceeds_net") {
    return { ...refused("O desconto excede o valor líquido do transporte. Reduza o desconto."), invalidAdjustmentAmount: true };
  }
  if (err.status === 422 && err.reason === "transport_discount_currency_mismatch") {
    return refused("O desconto precisa usar a mesma moeda da cobrança do transporte.");
  }
  if (err.reason === "charge_discount_exceeds_net") return { ...refused(err.safeMessage), invalidAdjustmentAmount: true };
  if (err.reason === "charge_discount_currency_mismatch") return refused("O desconto precisa usar a mesma moeda do encargo.");
  if (err.status === 422) return refused("Lançamento não permitido: verifique o tipo, o valor e (no ajuste) o encargo de destino.");
  if (err.reason === "client_action_conflict") return CONFLICT_NOTICE;
  if (err.status === 409) return refused("Conflito ao registrar o encargo. Recarregue a guia e tente novamente.");
  return uncertain ? UNCERTAIN_NOTICE : refused(err.safeMessage);
}

export default LancamentoChargeModal;
