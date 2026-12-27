import { Percent, Plus, ShieldAlert, Users } from "lucide-react";
import { useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { formatPayoutDay, formatPayoutPercentage } from "../payout-rules.service";
import type { PayoutRecipient, PayoutRule } from "../payout-rules.types";
import { usePayoutRules } from "../usePayoutRules";
import type { YardsApiContext } from "../yards.types";
import { PayoutAccountModal, PayoutRecipientModal, PayoutRuleModal } from "./PayoutRuleModal";

// B-LEG-M05-10 (F3, parte 1) — "Repasse do pátio": quem recebe, se a conta está conferida e o percentual em vigor.
// Trocar regra em vigor, confirmar rascunho importado, regra por item e histórico ficam para a parte 2.

const STATUS_LABEL = { PENDING_ACCOUNT: "Aguardando a conta", ACTIVE: "Ativo", INACTIVE: "Inativo" } as const;
const STATUS_TONE = { PENDING_ACCOUNT: "warning", ACTIVE: "success", INACTIVE: "default" } as const;

const needsAccountCheck = (recipient: PayoutRecipient) => !recipient.accountConfirmed && recipient.status !== "INACTIVE";
const canReceive = (recipient: PayoutRecipient) => recipient.accountConfirmed && recipient.status === "ACTIVE";

type OpenWindow = { readonly kind: "recipient" } | { readonly kind: "rule" } | { readonly kind: "account"; readonly recipient: PayoutRecipient } | null;

export function PayoutRulePanel({ yardId, timezone, context, canReadRules, canManageRules }: {
  readonly yardId: string;
  readonly timezone: string;
  readonly context: YardsApiContext;
  readonly canReadRules: boolean;
  readonly canManageRules: boolean;
}) {
  const { data, failure, reload } = usePayoutRules(context, yardId, canReadRules);
  const [onlyPending, setOnlyPending] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenWindow>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!canReadRules) return null;
  if (failure === "forbidden") {
    return (
      <Card title="Repasse do pátio">
        <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu acesso não inclui o repasse deste pátio." />
      </Card>
    );
  }
  if (!data) {
    return (
      <Card title="Repasse do pátio">
        {failure ? <StatePanel tone="error" embedded title="Não foi possível carregar o repasse" detail="Nada foi alterado. Tente de novo em instantes." actions={<StatePanelAction label="Tentar de novo" onClick={() => void reload()} />} /> : <Skeleton lines={4} />}
      </Card>
    );
  }

  const { recipients, rule } = data;
  const pending = recipients.filter(needsAccountCheck);
  const eligible = recipients.filter(canReceive);
  const rows = onlyPending ? pending : recipients;

  function openWindow(next: OpenWindow) {
    setNotice(null);
    setOpen(next);
  }
  function filter(pendingOnly: boolean) {
    setOnlyPending(pendingOnly);
    setExpanded(null);
  }
  const windowProps = {
    yardId,
    timezone,
    context,
    onClose: () => setOpen(null),
    onSaved: (message: string) => {
      setOpen(null);
      setNotice(message);
      void reload();
    },
  };

  const columns: DenseColumn<PayoutRecipient>[] = [
    { key: "name", header: "Recebedor", render: (recipient) => <strong>{recipient.displayName}</strong> },
    { key: "status", header: "Situação", width: "29%", render: (recipient) => <Chip tone={STATUS_TONE[recipient.status]}>{STATUS_LABEL[recipient.status]}</Chip> },
    { key: "account", header: "Conta", width: "15%", render: (recipient) => (recipient.accountConfirmed ? "Conferida" : "A conferir") },
    { key: "vigency", header: "Desde", width: "16%", tabular: true, render: (recipient) => formatPayoutDay(recipient.effectiveFrom, timezone) },
  ];

  return (
    <Card
      title="Repasse do pátio"
      action={canManageRules ? (
        <div className="rp-acoes">
          <Button type="button" size="sm" variant="secondary" onClick={() => openWindow({ kind: "recipient" })}>
            <Plus size={14} aria-hidden /> Novo recebedor
          </Button>
          {rule === null && eligible.length > 0 ? (
            <Button type="button" size="sm" onClick={() => openWindow({ kind: "rule" })}>
              Definir a regra do pátio
            </Button>
          ) : null}
        </div>
      ) : undefined}
    >
      <div className="rp-corpo">
        {failure ? (
          <div role="alert">
            <Alert title="Os dados podem estar desatualizados" tone="warning">
              Não foi possível atualizar o repasse.{" "}
              <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
                Tentar de novo
              </Button>
            </Alert>
          </div>
        ) : null}
        {notice ? <p role="status" className="rp-aviso">{notice}</p> : null}

        <div className="rp-cartoes">
          <KpiStatCard icon={Percent} iconColor="var(--color-status-info)" iconBg="var(--color-neutral-50)" label="Regra em vigor" {...ruleCard(rule, recipients, timezone)} />
          <KpiStatCard icon={Users} iconColor="var(--color-status-info)" iconBg="var(--color-neutral-50)" value={recipients.length} label="Recebedores" hint="Ver todos" pressed={!onlyPending} onClick={() => filter(false)} />
          <KpiStatCard icon={ShieldAlert} iconColor={pending.length > 0 ? "var(--color-status-warning)" : "var(--color-status-success)"} iconBg="var(--color-neutral-50)" value={pending.length} label="Contas a conferir" hint={pending.length > 0 ? "Ver só estas" : "Nenhuma pendente"} pressed={onlyPending} onClick={() => filter(!onlyPending)} />
        </div>

        {rule === null ? (
          <p className="rp-nota">
            <strong>Este pátio ainda não tem regra de repasse.</strong>{" "}
            {eligible.length === 0 ? "Para definir a regra, é preciso ter um recebedor com a conta conferida." : "Sem ela, o valor a repassar fica retido."}
          </p>
        ) : null}

        <FilterChip label={onlyPending ? "Contas a conferir" : null} onClear={() => filter(false)} />
        {rows.length > 0 ? (
          <div className="rp-lista">
            <DenseTable
              rows={rows}
              keyForRow={(recipient) => recipient.id}
              columns={columns}
              sort={null}
              onSort={() => undefined}
              expandedKey={expanded}
              onRowClick={(recipient) => setExpanded((current) => (current === recipient.id ? null : recipient.id))}
              cellTitle={(recipient, column) => (column === "name" ? recipient.displayName : undefined)}
              renderDetail={(recipient) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Recebedor">{recipient.displayName}</DetailProp>
                      <DetailProp label="Situação">{STATUS_LABEL[recipient.status]}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Conta de repasse">{recipient.accountConfirmed ? "Conferida" : "Ainda não conferida"}</DetailProp>
                      <DetailProp label="Vigência desde">{formatPayoutDay(recipient.effectiveFrom, timezone)}</DetailProp>
                      {rule?.share.kind === "single" && rule.share.recipientId === recipient.id ? <DetailProp label="Recebe">{formatPayoutPercentage(rule.share.percentage)}</DetailProp> : null}
                    </div>
                  </div>
                  {canManageRules && needsAccountCheck(recipient) ? (
                    <div className="pat-ab-detail-actions">
                      <Button type="button" size="sm" onClick={() => openWindow({ kind: "account", recipient })}>
                        Conferir a conta
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            />
          </div>
        ) : (
          <StatePanel tone="empty" embedded title={onlyPending ? "Nenhuma conta a conferir" : "Nenhum recebedor cadastrado"} detail={onlyPending ? "Todas as contas deste pátio já foram conferidas." : "Cadastre quem recebe o repasse deste pátio."} />
        )}
      </div>

      {open?.kind === "recipient" ? <PayoutRecipientModal {...windowProps} /> : null}
      {open?.kind === "account" ? <PayoutAccountModal key={open.recipient.id} {...windowProps} recipient={open.recipient} /> : null}
      {open?.kind === "rule" ? <PayoutRuleModal {...windowProps} recipients={eligible} everyone={recipients} onStale={() => void reload()} /> : null}
    </Card>
  );
}

function ruleCard(rule: PayoutRule | null, recipients: readonly PayoutRecipient[], timezone: string): { readonly value: string; readonly hint: string } {
  if (rule === null) return { value: "Sem regra", hint: "Falta definir" };
  const since = `Desde ${formatPayoutDay(rule.effectiveFrom, timezone)}`;
  const { share } = rule;
  if (share.kind === "shared") return { value: "Dividida", hint: "Dividida entre os recebedores do pátio" };
  const name = recipients.find((recipient) => recipient.id === share.recipientId)?.displayName ?? "Recebedor fora da lista";
  return { value: formatPayoutPercentage(share.percentage), hint: `${name} · ${rule.effectiveFrom ? since : "Vigência não informada"}` };
}
