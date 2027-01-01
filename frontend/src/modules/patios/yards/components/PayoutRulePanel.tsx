import { History, Percent, Plus, ShieldAlert, Users } from "lucide-react";
import { useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { formatPayoutDay, formatPayoutPercentage } from "../payout-rules.service";
import type { PayoutRecipient, PayoutRule, PayoutRulePart, PendingPayoutRule } from "../payout-rules.types";
import { usePayoutRules } from "../usePayoutRules";
import type { YardsApiContext } from "../yards.types";
import { RuleExample } from "./PayoutRuleExample";
import { PayoutRuleHistory } from "./PayoutRuleHistory";
import { PayoutAccountModal, PayoutPendingRuleModal, PayoutRecipientModal, PayoutRuleModal } from "./PayoutRuleModal";

// B-LEG-M05-10 (F3) — "Repasse do pátio": quem recebe, se a conta está conferida, o percentual em vigor, a troca dele e a
// confirmação da regra trazida do sistema antigo. O cartão da regra em vigor abre as versões anteriores.

const STATUS_LABEL = { PENDING_ACCOUNT: "Aguardando a conta", ACTIVE: "Ativo", INACTIVE: "Inativo" } as const;
const STATUS_TONE = { PENDING_ACCOUNT: "warning", ACTIVE: "success", INACTIVE: "default" } as const;

const PENDING_LABEL = { awaiting_confirmation: "Aguardando confirmação", active_rule_exists: "Já há regra em vigor" } as const;

const needsAccountCheck = (recipient: PayoutRecipient) => !recipient.accountConfirmed && recipient.status !== "INACTIVE";
const canReceive = (recipient: PayoutRecipient) => recipient.accountConfirmed && recipient.status === "ACTIVE";

type OpenWindow = { readonly kind: "recipient" } | { readonly kind: "rule"; readonly current: PayoutRule | null } | { readonly kind: "account"; readonly recipient: PayoutRecipient } | { readonly kind: "pending"; readonly pendingRule: PendingPayoutRule; readonly parts: readonly PayoutRulePart[] } | null;
type View = "all" | "accounts" | "legacy" | "history";
const FILTER_LABEL: Readonly<Record<View, string | null>> = { all: null, accounts: "Contas a conferir", legacy: "Regras do sistema antigo", history: "Versões da regra" };

type PayoutRulePanelProps = {
  readonly yardId: string;
  readonly timezone: string;
  readonly context: YardsApiContext;
  readonly canReadRules: boolean;
  readonly canManageRules: boolean;
};

/** Dados, seleções e formulários pertencem a um único contexto de acesso. */
export function PayoutRulePanel(props: PayoutRulePanelProps) {
  const { context, yardId, canReadRules, canManageRules } = props;
  const identity = JSON.stringify([yardId, context.tenantId, context.token, context.branchId, context.role, context.permissions, canReadRules, canManageRules]);
  const [scope, setScope] = useState({ identity, generation: 0 });
  if (scope.identity !== identity) {
    setScope({ identity, generation: scope.generation + 1 });
    return null;
  }
  // Só o contador vai à chave do React; a sessão não é exposta em DOM nem em chave.
  return <PayoutRulePanelContent key={scope.generation} {...props} />;
}

function PayoutRulePanelContent({ yardId, timezone, context, canReadRules, canManageRules }: PayoutRulePanelProps) {
  const { data, failure, reload } = usePayoutRules(context, yardId, canReadRules);
  const [chosen, setChosen] = useState<View>("all");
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

  const { recipients, rule, pendingRules } = data;
  const pending = recipients.filter(needsAccountCheck);
  const eligible = recipients.filter(canReceive);
  const waiting = pendingRules.filter((item) => !item.obsolete);
  // A última regra antiga foi confirmada: o cartão some e a lista volta aos recebedores.
  const view: View = chosen === "legacy" && pendingRules.length === 0 ? "all" : chosen;
  const rows = view === "accounts" ? pending : recipients;

  function openWindow(next: OpenWindow) {
    setNotice(null);
    setOpen(next);
  }
  function filter(next: View) {
    setChosen(next);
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

  const legacyColumns: DenseColumn<PendingPayoutRule>[] = [
    { key: "recipient", header: "Recebedor", render: (item) => <strong>{recipientOf(item, recipients)}</strong> },
    { key: "percentage", header: "Percentual", width: "17%", tabular: true, render: (item) => (item.share.kind === "single" ? formatPayoutPercentage(item.share.percentage) : "Dividido") },
    { key: "reach", header: "Vale para", width: "22%", render: (item) => (item.forItem ? item.itemName ?? "Um item" : "O pátio todo") },
    { key: "status", header: "Situação", width: "24%", render: (item) => <Chip tone={item.obsolete ? "default" : "warning"}>{item.obsolete ? "Obsoleta" : "A confirmar"}</Chip> },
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
            <Button type="button" size="sm" onClick={() => openWindow({ kind: "rule", current: null })}>
              Definir a regra do pátio
            </Button>
          ) : null}
          {rule !== null && eligible.length > 0 ? (
            <Button type="button" size="sm" onClick={() => openWindow({ kind: "rule", current: rule })}>
              Trocar a regra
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

        <div className={pendingRules.length > 0 ? "rp-cartoes rp-cartoes--4" : "rp-cartoes"}>
          <KpiStatCard icon={Percent} iconColor="var(--color-status-info)" iconBg="var(--color-neutral-50)" label="Regra em vigor (geral)" {...ruleCard(rule, recipients, timezone)} pressed={view === "history"} onClick={() => filter(view === "history" ? "all" : "history")} />
          <KpiStatCard icon={Users} iconColor="var(--color-status-info)" iconBg="var(--color-neutral-50)" value={recipients.length} label="Recebedores" hint="Ver todos" pressed={view === "all"} onClick={() => filter("all")} />
          <KpiStatCard icon={ShieldAlert} iconColor={pending.length > 0 ? "var(--color-status-warning)" : "var(--color-status-success)"} iconBg="var(--color-neutral-50)" value={pending.length} label="Contas a conferir" hint={pending.length > 0 ? "Ver só estas" : "Nenhuma pendente"} pressed={view === "accounts"} onClick={() => filter(view === "accounts" ? "all" : "accounts")} />
          {pendingRules.length > 0 ? (
            <KpiStatCard icon={History} iconColor={waiting.length > 0 ? "var(--color-status-warning)" : "var(--color-status-info)"} iconBg="var(--color-neutral-50)" value={waiting.length} label="Regras antigas a confirmar" hint={waiting.length > 0 ? "Ver estas regras" : "Ver as obsoletas"} pressed={view === "legacy"} onClick={() => filter(view === "legacy" ? "all" : "legacy")} />
          ) : null}
        </div>

        {rule === null ? (
          <p className="rp-nota">
            <strong>Este pátio ainda não tem regra de repasse geral.</strong>{" "}
            {eligible.length === 0 ? "Para definir a regra, é preciso ter um recebedor com a conta conferida." : "Sem ela, o valor a repassar fica retido."}
            {waiting.length > 0 ? " Há regra do sistema antigo a confirmar: veja antes de definir outra, porque a nova torna a antiga obsoleta." : null}
          </p>
        ) : null}

        {rule?.example ? <RuleExample example={rule.example} /> : rule ? (
          <p className="rp-nota">O exemplo em Pix só aparece quando este pátio tem conexão de pagamento, tarifa do Pix e percentual da plataforma configurados. A regra continua valendo sem o exemplo.</p>
        ) : null}
        <FilterChip label={FILTER_LABEL[view]} onClear={() => filter("all")} />
        {view === "history" ? <PayoutRuleHistory key={rule?.id ?? "sem-regra"} yardId={yardId} timezone={timezone} context={context} /> : view === "legacy" ? (
          <div className="rp-lista">
            <DenseTable
              rows={pendingRules}
              keyForRow={(item) => item.id}
              columns={legacyColumns}
              sort={null}
              onSort={() => undefined}
              expandedKey={expanded}
              onRowClick={(item) => setExpanded((current) => (current === item.id ? null : item.id))}
              cellTitle={(item, column) => (column === "recipient" ? recipientOf(item, recipients) : column === "reach" ? item.itemName ?? undefined : undefined)}
              renderDetail={(item) => (
                <PendingRuleDetail
                  pendingRule={item}
                  recipients={recipients}
                  canManageRules={canManageRules}
                  onConfirm={(parts) => openWindow({ kind: "pending", pendingRule: item, parts })}
                />
              )}
            />
          </div>
        ) : rows.length > 0 ? (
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
                      {rule ? partsOf(rule, recipients).filter((part) => part.recipientId === recipient.id).map((part) => <DetailProp key={part.recipientId} label="Recebe">{formatPayoutPercentage(part.percentage)}</DetailProp>) : null}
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
          <StatePanel tone="empty" embedded title={view === "accounts" ? "Nenhuma conta a conferir" : "Nenhum recebedor cadastrado"} detail={view === "accounts" ? "Todas as contas deste pátio já foram conferidas." : "Cadastre quem recebe o repasse deste pátio."} />
        )}
      </div>

      {open?.kind === "recipient" ? <PayoutRecipientModal {...windowProps} /> : null}
      {open?.kind === "account" ? <PayoutAccountModal key={open.recipient.id} {...windowProps} recipient={open.recipient} /> : null}
      {open?.kind === "rule" ? <PayoutRuleModal key={open.current?.id ?? "nova"} {...windowProps} current={open.current} recipients={eligible} everyone={recipients} onStale={() => void reload()} /> : null}
      {open?.kind === "pending" ? <PayoutPendingRuleModal key={open.pendingRule.id} {...windowProps} pendingRule={open.pendingRule} parts={open.parts} onStale={() => void reload()} /> : null}
    </Card>
  );
}

function recipientOf({ share }: PayoutRule, recipients: readonly PayoutRecipient[]): string {
  if (share.kind === "shared") return "Dividida entre recebedores";
  return recipients.find((recipient) => recipient.id === share.recipientId)?.displayName ?? "Recebedor fora da lista";
}

/** Quem recebe e quanto, com nome; vazio quando não dá para mostrar tudo o que a pessoa confirmaria. */
function partsOf({ share }: PayoutRule, recipients: readonly PayoutRecipient[]): readonly PayoutRulePart[] {
  if (share.kind === "shared") return share.parts;
  const recipient = recipients.find((candidate) => candidate.id === share.recipientId);
  return recipient ? [{ recipientId: recipient.id, recipientName: recipient.displayName, percentage: share.percentage }] : [];
}

/** O que falta para a regra antiga valer. O botão só aparece quando a pessoa vê tudo o que vai confirmar. */
function PendingRuleDetail({ pendingRule, recipients, canManageRules, onConfirm }: {
  readonly pendingRule: PendingPayoutRule;
  readonly recipients: readonly PayoutRecipient[];
  readonly canManageRules: boolean;
  readonly onConfirm: (parts: readonly PayoutRulePart[]) => void;
}) {
  const { share, forItem, itemName, obsolete, confirmable, pendingReason } = pendingRule;
  const parts = partsOf(pendingRule, recipients);
  const name = recipientOf(pendingRule, recipients);
  const visible = parts.length > 0 && (!forItem || itemName !== null);
  const ready = visible && parts.every((part) => recipients.some((recipient) => recipient.id === part.recipientId && canReceive(recipient)));
  const offerImportConfirmation = canManageRules && confirmable;
  const next = obsolete
    ? "Já há outra regra em vigor no lugar dela. Esta não pode mais ser confirmada."
    : !confirmable ? "O servidor não permite confirmar esta regra agora."
    : ready ? (share.kind === "shared" ? "Confira a parte de cada recebedor e confirme a divisão." : "Confira o recebedor e o percentual e confirme a regra.")
      : visible ? (share.kind === "shared" ? "Falta conferir a conta de um dos recebedores." : "Falta conferir a conta do recebedor.")
        : share.kind === "shared" ? "A parte de cada recebedor ainda não aparece aqui, por isso esta divisão não pode ser confirmada por esta tela."
          : forItem && parts.length > 0 ? "O nome do item da tabela de preço ainda não aparece aqui, por isso esta regra não pode ser confirmada por esta tela."
            : "O recebedor desta regra não está na lista do pátio, por isso ela não pode ser confirmada agora.";
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          {share.kind === "shared" && parts.length > 0 ? parts.map((part) => (
            <DetailProp key={part.recipientId} label={part.recipientName}>{formatPayoutPercentage(part.percentage)}</DetailProp>
          )) : (
            <>
              <DetailProp label="Recebedor">{name}</DetailProp>
              <DetailProp label="Percentual">{share.kind === "single" ? formatPayoutPercentage(share.percentage) : "Dividido"}</DetailProp>
            </>
          )}
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Vale para">{forItem ? itemName ?? "Um item da tabela de preço" : "O pátio todo"}</DetailProp>
          <DetailProp label="Origem">Sistema antigo, sem vigência</DetailProp>
          {pendingReason ? <DetailProp label="Pendência">{PENDING_LABEL[pendingReason]}</DetailProp> : null}
        </div>
      </div>
      <p className="rp-nota">{next}</p>
      {offerImportConfirmation && !obsolete && ready ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" onClick={() => onConfirm(parts)}>
            Confirmar a regra
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ruleCard(rule: PayoutRule | null, recipients: readonly PayoutRecipient[], timezone: string): { readonly value: string; readonly hint: string } {
  if (rule === null) return { value: "Sem regra", hint: "Falta definir" };
  const since = `Desde ${formatPayoutDay(rule.effectiveFrom, timezone)}`;
  const { share } = rule;
  if (share.kind === "shared") return { value: rule.yardPercentage == null ? "Dividida" : formatPayoutPercentage(rule.yardPercentage), hint: `Dividida entre os recebedores do pátio · ${rule.effectiveFrom ? since : "Vigência não informada"}` };
  const name = recipients.find((recipient) => recipient.id === share.recipientId)?.displayName ?? "Recebedor fora da lista";
  return { value: formatPayoutPercentage(share.percentage), hint: `${name} · ${rule.effectiveFrom ? since : "Vigência não informada"}` };
}
