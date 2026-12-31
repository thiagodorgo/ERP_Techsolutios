import { CircleDollarSign, FileClock, PencilLine, PlugZap, Plus, Warehouse } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Chip, Skeleton } from "../../../components/ui";
import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { readAllPages } from "../../../services/api/read-all-pages";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import {
  activateProviderConnection,
  assignProviderToYards,
  cancelProviderChange,
  confirmProviderChange,
  confirmProviderWebhookKey,
  createProviderConnection,
  endProviderAssignments,
  generateProviderWebhookKey,
  listProviderAssignments,
  listProviderChangeRequests,
  readProviderConnectionCatalog,
  proposeProviderChange,
  retireProviderConnection,
  saveProviderCredential,
  setDefaultProviderConnection,
  type ProviderApiContext,
} from "../provider-connections.service";
import type {
  ProviderAssignment,
  ProviderChangeInput,
  ProviderChangeRequest,
  ProviderConnection,
  ProviderEnvironment,
  ProviderKind,
} from "../provider-connections.types";
import { IntegrationModal, type ModalSpec, type YardOption } from "./IntegrationModal";
import {
  actionError,
  CONNECTION_STATUS,
  ENVIRONMENT_LABELS,
  keyText,
  KIND_LABELS,
  needsSecondConfirmation,
  OPERATION_LABELS,
  providerLabel,
  REQUEST_STATUS,
} from "./integrations.presentation";

// B-PROVEDORES-POR-PATIO F5 — Integrações de pagamento e de nota: conexões, pedidos com segunda confirmação e pátios
// com provedor próprio. Padrão de blocos clicáveis + linha que abre o detalhe. A chave só é escrita, nunca relida.
// Esta tela não mostra percentual nenhum: as rotas não o oferecem.

type Data = {
  readonly connections: readonly ProviderConnection[];
  readonly manageYardIds: readonly string[] | null;
  readonly assignments: readonly ProviderAssignment[];
  readonly requests: readonly ProviderChangeRequest[];
};
type Load = { readonly status: "loading" | "forbidden" | "error" } | { readonly status: "ready"; readonly data: Data; readonly key: string };
type Filter = "active" | "draft" | "pending" | "yards" | null;

const FILTER_LABELS: Readonly<Record<Exclude<Filter, null>, string>> = {
  active: "Conexões ativas",
  draft: "Rascunhos",
  pending: "Pedidos aguardando confirmação",
  yards: "Pátios com provedor próprio",
};
const KINDS: readonly ProviderKind[] = ["payment", "invoice"];
const tile = (color: string) => ({ iconColor: color, iconBg: `color-mix(in srgb, ${color} 12%, var(--surface-panel))` });
const dateTime = (value: string | null) => (value ? new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

export function IntegrationsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("provider_connections:manage") || can("provider_connections:read");
  const canReadYards = can("yard:read");
  const context = useMemo<ProviderApiContext>(
    () => ({ tenantId: activeContext?.tenantId ?? "", token: session?.accessToken ?? "" }),
    [activeContext?.tenantId, session?.accessToken],
  );

  const [environment, setEnvironment] = useState<ProviderEnvironment>("production");
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalSpec | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [yards, setYards] = useState<readonly YardOption[]>([]);
  const [yardsProblem, setYardsProblem] = useState<string | null>(null);
  const round = useRef(0);
  const lastRead = useRef<string | null>(null);
  const key = `${context.tenantId}|${environment}|${context.token}`;
  const webhookScope = `${context.tenantId}|${environment}|${session?.user.id ?? ""}`;
  const manageYardIds = load.status === "ready" && load.key === key ? load.data.manageYardIds : undefined;
  const canManage = manageYardIds === null;
  const allowWebhookModal = canRead && load.status !== "forbidden" &&
    (load.status !== "ready" || load.key !== key || canManage);
  const canAssign = canManage || (manageYardIds?.length ?? 0) > 0;
  const canManageYard = (yardId: string) => canManage || manageYardIds?.includes(yardId) === true;

  const reload = useCallback(async () => {
    const current = ++round.current;
    const readKey = key;
    try {
      const [catalog, payment, invoice, requests] = await Promise.all([
        readProviderConnectionCatalog(context),
        listProviderAssignments(context, { kind: "payment", environment }),
        listProviderAssignments(context, { kind: "invoice", environment }),
        listProviderChangeRequests(context),
      ]);
      if (round.current !== current) return;
      lastRead.current = new Date().toISOString();
      setStaleAt(null);
      setLoad({ status: "ready", key: readKey, data: { connections: catalog.items, manageYardIds: catalog.manageYardIds, assignments: [...payment, ...invoice], requests } });
    } catch (error) {
      if (round.current !== current) return;
      if (error instanceof ApiError && error.status === 403) setLoad({ status: "forbidden" });
      else {
        // Com dado da mesma organização e ambiente na tela, a falha vira faixa de desatualizado.
        setLoad((previous) => (previous.status === "ready" && previous.key === readKey ? previous : { status: "error" }));
        setStaleAt(lastRead.current ?? new Date().toISOString());
      }
    }
  }, [context, environment, key]);

  useEffect(() => {
    setFilter(null);
    setExpanded(null);
    setModal((current) => current?.webhookScope === webhookScope ? current : null);
    setNotice(null);
    setRowError(null);
    if (canRead && !isMockMode()) void reload();
  }, [reload, canRead, webhookScope]);

  useEffect(() => {
    if (!allowWebhookModal) setModal((current) => current?.webhookScope ? null : current);
  }, [allowWebhookModal]);

  useEffect(() => {
    if (!canAssign || !canReadYards || isMockMode()) {
      setYards([]);
      setYardsProblem(canReadYards ? null : "Seu acesso não lista os pátios. Peça ao administrador.");
      return;
    }
    let live = true;
    void readAllPages((page) => listYardsFromApi({ tenantId: context.tenantId, token: context.token, role: activeContext?.role, permissions: activeContext?.permissions }, { isActive: "active", ...page })).then((result) => {
      if (!live) return;
      setYards(result.items.map((yard) => ({ id: yard.id, name: yard.name })));
      setYardsProblem(result.source === "fallback" ? (result.fallbackReason ?? "Não foi possível consultar os pátios.") : null);
    });
    return () => {
      live = false;
    };
  }, [canAssign, canReadYards, context, activeContext?.role, activeContext?.permissions]);

  const header = (
    <PageHeader
      kicker="Configurações"
      title="Integrações de pagamento e de nota"
      subtitle="Gerencie as conexões de pagamento e de nota do grupo e de cada pátio."
      actions={canRead && canManage && load.status === "ready" ? (
        <Button type="button" size="sm" onClick={() => setModal(newConnection())}>
          <Plus size={14} aria-hidden="true" /> Nova conexão
        </Button>
      ) : null}
    />
  );

  const page = (body: ReactNode) => (
    <div className="page-stack work-orders-page" data-tela="integracoes">
      {header}
      {body}
      {modal && canRead && load.status !== "forbidden" &&
      (modal.webhookScope === undefined || (allowWebhookModal && modal.webhookScope === webhookScope)) ? (
        <IntegrationModal key={modal.record} spec={modal} context={context} yards={yards.filter(yard => canManageYard(yard.id))}
          yardsProblem={yardsProblem} onClose={() => setModal(null)} />
      ) : null}
    </div>
  );

  if (!canRead || load.status === "forbidden") {
    return page(<StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não consulta as integrações de pagamento e de nota. Peça ao administrador da organização." />);
  }
  if (isMockMode()) return page(<StatePanel tone="empty" title="Indisponível no modo demonstração" detail="As integrações aparecem quando o sistema está conectado." />);
  if (load.status === "error") {
    return page(<StatePanel tone="error" title="Não foi possível carregar as integrações" detail="Nada é mostrado enquanto a leitura falha." actions={<StatePanelAction label="Tentar de novo" onClick={() => void reload()} />} />);
  }
  if (load.status !== "ready" || load.key !== key) return page(<div aria-busy="true"><Skeleton lines={8} /></div>);

  const { data } = load;
  const connections = data.connections.filter((item) => item.environment === environment);
  const requests = environment === "production" ? data.requests : [];
  const pending = requests.filter((item) => item.status === "pending");
  const ownYards = new Set(data.assignments.map((item) => item.yardId)).size;
  const noDefault = KINDS.filter((kind) => !connections.some((item) => item.kind === kind && item.isDefault && item.status === "active"));
  const byId = new Map(data.connections.map((item) => [item.id, item]));
  const connectionName = (id: string | null) => (id ? (byId.get(id)?.label ?? "Conexão não encontrada") : "—");
  const yardName = (id: string) => yards.find((yard) => yard.id === id)?.name ?? data.assignments.find((item) => item.yardId === id)?.yardName ?? "Pátio não listado";

  const connectionRows = connections.filter(
    (item) =>
      (filter !== "active" || item.status === "active") &&
      (filter !== "draft" || item.status === "draft"),
  );
  const requestRows = filter === "pending" ? pending : requests;

  function toggle(next: Exclude<Filter, null>) {
    setFilter((current) => (current === next ? null : next));
    setExpanded(null);
  }
  const open = (rowKey: string) => {
    setRowError(null);
    setExpanded((current) => (current === rowKey ? null : rowKey));
  };

  // ── Ações ──────────────────────────────────────────────────────────────────────────────────────────────────────
  async function done(message: string) {
    setNotice(message);
    await reload();
  }
  async function propose(change: ProviderChangeInput) {
    const receipt = await proposeProviderChange(context, change);
    await done(receipt.status === "applied" ? "Mudança aplicada." : "Pedido registrado. Vale quando outra pessoa confirmar, em até 24 horas.");
  }
  const actionId = () => crypto.randomUUID();
  const askNote = "Pagamento em produção: o pedido só vale com a confirmação de outra pessoa em até 24 horas (o gestor do grupo aplica na hora).";

  function newConnection(): ModalSpec {
    return {
      record: `new:${environment}`,
      title: `Nova conexão (${ENVIRONMENT_LABELS[environment]})`,
      confirm: "Cadastrar",
      note: "A conexão nasce como rascunho. Depois grave a chave e ative.",
      fields: ["connection"],
      environment,
      submit: async (values) => {
        await createProviderConnection(context, { kind: values.kind, provider: values.provider as ProviderConnection["provider"], environment, label: values.label });
        await done("Conexão cadastrada como rascunho.");
      },
    };
  }

  function credential(item: ProviderConnection): ModalSpec {
    const guarded = needsSecondConfirmation(item.kind, item.environment) && item.status === "active";
    return {
      record: `credential:${item.id}`,
      title: guarded ? "Pedir a troca da chave" : "Gravar chave",
      confirm: guarded ? "Enviar pedido" : "Gravar chave",
      note: `${item.label}: a chave não aparece mais depois de gravada; ficam só os 4 últimos caracteres.${guarded ? ` ${askNote}` : ""}`,
      fields: guarded ? ["credential", "reason"] : ["credential"],
      protectedChange: guarded,
      connection: item,
      submit: async (values) => {
        if (guarded) {
          await propose({ clientActionId: actionId(), operation: "rotate_credential", connectionId: item.id, credentialKind: values.credentialKind, value: values.value, reason: values.reason });
          return;
        }
        await saveProviderCredential(context, item.id, values.credentialKind, values.value);
        await done("Chave gravada.");
      },
    };
  }

  function webhookKey(item: ProviderConnection): ModalSpec {
    return {
      record: `webhook-key:${item.id}`,
      title: "Gerar chave de avisos",
      confirm: "Gerar chave",
      note: `A chave de ${item.label} só será substituída depois que você confirmar a cópia da nova.`,
      fields: [],
      webhookScope,
      generateWebhookKey: (latestContext) => generateProviderWebhookKey(latestContext, item.id),
      confirmWebhookKey: (latestContext, confirmationId) => confirmProviderWebhookKey(latestContext, item.id, confirmationId),
    };
  }

  function lifecycle(item: ProviderConnection, operation: "activate_connection" | "set_default"): void {
    const label = operation === "activate_connection" ? "Ativar" : "Tornar padrão";
    if (needsSecondConfirmation(item.kind, item.environment)) {
      setModal({
        record: `${operation}:${item.id}`,
        title: `Pedir: ${label.toLowerCase()}`,
        confirm: "Enviar pedido",
        note: `${item.label}. ${askNote}`,
        fields: ["reason"],
        protectedChange: true,
        submit: (values) => propose({ clientActionId: actionId(), operation, connectionId: item.id, reason: values.reason }),
      });
      return;
    }
    setRowError(null);
    const call = operation === "activate_connection" ? activateProviderConnection : setDefaultProviderConnection;
    call(context, item.id)
      .then(() => done(operation === "activate_connection" ? "Conexão ativada." : "Padrão do grupo atualizado."))
      .catch((failure: unknown) => setRowError(actionError(failure)));
  }

  function retire(item: ProviderConnection): ModalSpec {
    return {
      record: `retire:${item.id}`,
      title: "Aposentar conexão",
      confirm: "Aposentar",
      note: `${item.label} deixa de ser usada agora e nada assume o lugar dela.${item.isDefault ? " Ela é o padrão do grupo." : ""}`,
      fields: ["reason"],
      submit: async (values) => {
        await retireProviderConnection(context, item.id, values.reason);
        await done("Conexão aposentada.");
      },
    };
  }

  function assign(item: ProviderConnection): ModalSpec {
    const guarded = needsSecondConfirmation(item.kind, item.environment);
    return {
      record: `assign:${item.id}`,
      title: guarded ? "Pedir atribuição a pátios" : "Atribuir a pátios",
      confirm: guarded ? "Enviar pedido" : "Atribuir",
      note: `Os pátios marcados passam a usar ${item.label}.${guarded ? ` ${askNote}` : ""}`,
      fields: ["yards", "reason"],
      protectedChange: guarded,
      submit: async (values) => {
        if (guarded) {
          await propose({ clientActionId: actionId(), operation: "assign_yards", connectionId: item.id, yardIds: values.yardIds, reason: values.reason });
          return;
        }
        await assignProviderToYards(context, { kind: item.kind, connectionId: item.id, yardIds: values.yardIds, reason: values.reason });
        await done("Pátios atribuídos.");
      },
    };
  }

  function endAssignment(row: ProviderAssignment): ModalSpec {
    const guarded = needsSecondConfirmation(row.kind, environment);
    return {
      record: `end:${environment}:${row.kind}:${row.yardId}`,
      title: guarded ? "Pedir o fim da atribuição" : "Encerrar atribuição",
      confirm: guarded ? "Enviar pedido" : "Encerrar",
      note: `${row.yardName} volta a usar o padrão do grupo.${guarded ? ` ${askNote}` : ""}`,
      fields: ["reason"],
      protectedChange: guarded,
      submit: async (values) => {
        if (guarded) {
          await propose({ clientActionId: actionId(), operation: "end_assignments", yardIds: [row.yardId], reason: values.reason });
          return;
        }
        await endProviderAssignments(context, { kind: row.kind, environment, yardIds: [row.yardId], reason: values.reason });
        await done("Atribuição encerrada.");
      },
    };
  }

  function decide(request: ProviderChangeRequest, decision: "confirm" | "cancel"): ModalSpec {
    return {
      record: `${decision}:${request.id}`,
      title: decision === "confirm" ? "Confirmar pedido" : "Cancelar pedido",
      confirm: decision === "confirm" ? "Confirmar" : "Cancelar pedido",
      note: `${OPERATION_LABELS[request.operation]} — ${connectionName(request.connectionId)}.`,
      fields: ["reason"],
      protectedChange: true,
      submit: async (values) => {
        if (decision === "confirm") {
          await confirmProviderChange(context, request, values.reason);
          await done("Pedido confirmado e aplicado.");
          return;
        }
        await cancelProviderChange(context, request.id, values.reason);
        await done("Pedido cancelado.");
      },
    };
  }

  // ── Listas ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const connectionColumns: DenseColumn<ProviderConnection>[] = [
    { key: "label", header: "Conexão", width: "34%", render: (item) => item.label },
    { key: "provider", header: "Provedor", width: "17%", render: (item) => providerLabel(item.provider) },
    { key: "kind", header: "Tipo", width: "15%", render: (item) => KIND_LABELS[item.kind] },
    { key: "status", header: "Situação", width: "22%", render: (item) => <Chip tone={CONNECTION_STATUS[item.status].tone}>{CONNECTION_STATUS[item.status].label}</Chip> },
    { key: "default", header: "Padrão", width: "12%", render: (item) => (item.isDefault ? <Chip tone="success">Padrão</Chip> : "—") },
  ];
  const connectionsCard = (
    <div className="pat-table" key="conexoes">
      <div className="pat-table__topbar">
        <span className="pat-table__title"><PlugZap size={15} aria-hidden="true" /> Conexões</span>
        <span className="pat-table__count">{connectionRows.length} de {connections.length}</span>
      </div>
      {connectionRows.length === 0 ? (
        <StatePanel tone="empty" embedded title={connections.length === 0 ? "Nenhuma conexão neste ambiente" : "Nenhuma conexão neste filtro"} detail={connections.length === 0 ? "Cadastre a primeira conexão para receber pagamentos e emitir notas." : "Remova o filtro para ver as demais."} />
      ) : (
        <DenseTable
          rows={connectionRows}
          keyForRow={(item) => `c|${item.id}`}
          columns={connectionColumns}
          cellTitle={(item, column) => (column === "label" ? item.label : column === "provider" ? providerLabel(item.provider) : undefined)}
          sort={null}
          onSort={() => undefined}
          onRowClick={(item) => open(`c|${item.id}`)}
          expandedKey={expanded}
          renderDetail={(item) => (
            <div className="pat-ab-detail-content">
              <div className="pat-ab-detail-grid pat-detalhe-fluido">
                <div className="pat-ab-detail-col">
                  <DetailProp label="Ambiente">{ENVIRONMENT_LABELS[item.environment]}</DetailProp>
                  <DetailProp label="Integração">{item.adapterAvailable ? "Disponível" : "Ainda não disponível"}</DetailProp>
                </div>
                <div className="pat-ab-detail-col">
                  <DetailProp label="Chave da API">{keyText(item.apiToken)}</DetailProp>
                  {item.kind === "payment" ? <DetailProp label="Segredo do aviso">{keyText(item.webhookSecret)}</DetailProp> : null}
                </div>
                <div className="pat-ab-detail-col">
                  <DetailProp label="Cadastrada em">{dateTime(item.createdAt)}</DetailProp>
                  <DetailProp label="Atualizada em">{dateTime(item.updatedAt)}</DetailProp>
                </div>
              </div>
              {rowError ? <div role="alert"><Alert tone="danger" title="Não foi possível concluir">{rowError}</Alert></div> : null}
              {((canManage && item.status !== "retired") || (canAssign && item.status === "active")) ? (
                <div className="pat-ab-detail-actions">
                  {canManage ? <>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setModal(credential(item))}>
                      {needsSecondConfirmation(item.kind, item.environment) && item.status === "active" ? "Pedir a troca da chave" : "Gravar chave"}
                    </Button>
                    {item.status === "draft" && item.adapterAvailable ? (
                      <Button type="button" size="sm" onClick={() => lifecycle(item, "activate_connection")}>
                        {needsSecondConfirmation(item.kind, item.environment) ? "Pedir ativação" : "Ativar"}
                      </Button>
                    ) : null}
                    {item.status === "active" && !item.isDefault ? (
                      <Button type="button" size="sm" onClick={() => lifecycle(item, "set_default")}>
                        {needsSecondConfirmation(item.kind, item.environment) ? "Pedir para tornar padrão" : "Tornar padrão"}
                      </Button>
                    ) : null}
                    {item.kind === "payment" && item.provider === "stripe" ? (
                      <Button type="button" size="sm" variant="secondary" onClick={() => setModal(webhookKey(item))}>
                        Gerar chave de avisos
                      </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="danger" onClick={() => setModal(retire(item))}>Aposentar</Button>
                  </> : null}
                  {canAssign && item.status === "active" ? (
                    <Button type="button" size="sm" variant="secondary" onClick={() => setModal(assign(item))}>
                      {needsSecondConfirmation(item.kind, item.environment) ? "Pedir atribuição a pátios" : "Atribuir a pátios"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {canManage && item.status === "draft" && !item.adapterAvailable ? <p className="pat-form-nota">A integração com este provedor ainda não está disponível: não dá para ativar.</p> : null}
            </div>
          )}
        />
      )}
    </div>
  );

  const requestColumns: DenseColumn<ProviderChangeRequest>[] = [
    { key: "operation", header: "Pedido de mudança", width: "30%", render: (item) => item.operation === "set_default" ? "Tornar padrão" : OPERATION_LABELS[item.operation] },
    { key: "connection", header: "Conexão", width: "30%", render: (item) => connectionName(item.connectionId) },
    { key: "status", header: "Situação", width: "22%", render: (item) => <Chip tone={REQUEST_STATUS[item.status].tone}>{item.status === "pending" ? "Aguardando" : REQUEST_STATUS[item.status].label}</Chip> },
    { key: "when", header: "Pedido em", width: "18%", render: (item) => new Date(item.proposedAt).toLocaleDateString("pt-BR", { dateStyle: "short" }) },
  ];
  const canCancel = (item: ProviderChangeRequest) => canManage ||
    ((item.operation === "assign_yards" || item.operation === "end_assignments") &&
      item.yardIds.length > 0 && item.yardIds.every(canManageYard));
  const requestsCard =
    environment === "production" ? (
      <div className="pat-table" key="pedidos">
        <div className="pat-table__topbar">
          <span className="pat-table__title"><FileClock size={15} aria-hidden="true" /> Pedidos de mudança</span>
          <span className="pat-table__count">{requestRows.length} de {requests.length}</span>
        </div>
        {requestRows.length === 0 ? (
          <StatePanel tone="empty" embedded title={filter === "pending" ? "Nenhum pedido aguardando confirmação" : "Nenhum pedido de mudança"} detail="Mudanças de pagamento em produção aparecem aqui." />
        ) : (
          <DenseTable
            rows={requestRows}
            keyForRow={(item) => `r|${item.id}`}
            columns={requestColumns}
            cellTitle={(item, column) => (column === "connection" ? connectionName(item.connectionId) : column === "operation" ? OPERATION_LABELS[item.operation] : undefined)}
            sort={null}
            onSort={() => undefined}
            onRowClick={(item) => open(`r|${item.id}`)}
            expandedKey={expanded}
            renderDetail={(item) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-detalhe-fluido">
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Motivo">{item.reason}</DetailProp>
                    {item.yardIds.length > 0 ? <DetailProp label="Pátios">{item.yardIds.map(yardName).join(", ")}</DetailProp> : null}
                  </div>
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Pedido em">{dateTime(item.proposedAt)}</DetailProp>
                    <DetailProp label="Vale até">{dateTime(item.expiresAt)}</DetailProp>
                    <DetailProp label="Decidido em">{dateTime(item.decidedAt)}</DetailProp>
                    {item.decisionReason ? <DetailProp label="Motivo da decisão">{item.decisionReason}</DetailProp> : null}
                  </div>
                </div>
                {item.status === "pending" && item.confirmationAvailability === "no_confirmer" ? <p className="pat-form-nota">Sem confirmador designado. O gestor do grupo pode confirmar.</p> : null}
                {item.status === "pending" && (item.canConfirm === true || canCancel(item)) ? (
                  <div className="pat-ab-detail-actions">
                    {item.canConfirm === true ? <Button type="button" size="sm" onClick={() => setModal(decide(item, "confirm"))}>Confirmar</Button> : null}
                    {canCancel(item) ? <Button type="button" size="sm" variant="danger" onClick={() => setModal(decide(item, "cancel"))}>Cancelar pedido</Button> : null}
                  </div>
                ) : null}
              </div>
            )}
          />
        )}
      </div>
    ) : null;

  const assignmentColumns: DenseColumn<ProviderAssignment>[] = [
    { key: "yard", header: "Pátio", width: "34%", render: (row) => row.yardName },
    { key: "kind", header: "Tipo", width: "18%", render: (row) => KIND_LABELS[row.kind] },
    { key: "connection", header: "Conexão", width: "32%", render: (row) => connectionName(row.connectionId) },
    { key: "since", header: "Desde", width: "16%", render: (row) => new Date(row.assignedAt).toLocaleDateString("pt-BR") },
  ];
  const assignmentsCard = (
    <div className="pat-table" key="patios">
      <div className="pat-table__topbar">
        <span className="pat-table__title"><Warehouse size={15} aria-hidden="true" /> Pátios com provedor próprio</span>
        <span className="pat-table__count">{data.assignments.length} {data.assignments.length === 1 ? "atribuição" : "atribuições"}</span>
      </div>
      {data.assignments.length === 0 ? (
        <StatePanel tone="empty" embedded title="Nenhum pátio com provedor próprio" detail="Todos usam o padrão do grupo. Para mudar, abra uma conexão ativa e atribua os pátios." />
      ) : (
        <DenseTable
          rows={data.assignments}
          keyForRow={(row) => `p|${row.kind}|${row.yardId}`}
          columns={assignmentColumns}
          cellTitle={(row, column) => (column === "yard" ? row.yardName : column === "connection" ? connectionName(row.connectionId) : undefined)}
          sort={null}
          onSort={() => undefined}
          onRowClick={(row) => open(`p|${row.kind}|${row.yardId}`)}
          expandedKey={expanded}
          renderDetail={(row) => (
            <div className="pat-ab-detail-content">
              <div className="pat-ab-detail-grid pat-detalhe-fluido">
                <div className="pat-ab-detail-col"><DetailProp label="Usa">{connectionName(row.connectionId)}</DetailProp></div>
                <div className="pat-ab-detail-col"><DetailProp label="Desde">{dateTime(row.assignedAt)}</DetailProp></div>
              </div>
              {canManageYard(row.yardId) ? (
                <div className="pat-ab-detail-actions">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setModal(endAssignment(row))}>
                    {needsSecondConfirmation(row.kind, environment) ? "Pedir o fim da atribuição" : "Encerrar atribuição"}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        />
      )}
    </div>
  );

  // O bloco clicado sobe a lista dele.
  const cards =
    filter === "pending"
      ? [requestsCard, connectionsCard, assignmentsCard]
      : filter === "yards"
        ? [assignmentsCard, connectionsCard, requestsCard]
        : [connectionsCard, requestsCard, assignmentsCard];
  const card = (name: Exclude<Filter, null>) => ({ pressed: filter === name, border: filter === name ? "var(--color-status-info)" : undefined, onClick: () => toggle(name) });

  return page(
    <>
      {staleAt ? <StaleDataBanner lastUpdatedAt={staleAt} onRetry={() => void reload()} /> : null}
      {notice ? <div role="status"><Alert title="Feito">{notice}</Alert></div> : null}
      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard icon={CircleDollarSign} {...tile("var(--color-status-success)")} value={String(connections.filter((item) => item.status === "active").length)} label="Conexões ativas" {...card("active")} />
        <KpiStatCard icon={PencilLine} {...tile("var(--color-status-pending)")} value={String(connections.filter((item) => item.status === "draft").length)} label="Rascunhos" {...card("draft")} />
        <KpiStatCard icon={FileClock} {...tile("var(--color-status-warning)")} value={environment === "production" ? String(pending.length) : "—"} label="Aguardando confirmação" {...card("pending")} />
        <KpiStatCard icon={Warehouse} {...tile("var(--color-status-info)")} value={String(ownYards)} label="Pátios com provedor próprio" {...card("yards")} />
      </div>
      <div className="pat-os-tabs" role="group" aria-label="Ambiente">
        {(["production", "sandbox"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={environment === value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
            aria-pressed={environment === value}
            onClick={() => setEnvironment(value)}
          >
            {ENVIRONMENT_LABELS[value]}
          </button>
        ))}
      </div>
      <FilterChip label={filter ? FILTER_LABELS[filter] : null} onClear={() => setFilter(null)} />
      {cards}
      {noDefault.length > 0 ? (
        <Alert tone="warning" title={`Sem padrão do grupo para ${noDefault.map((kind) => KIND_LABELS[kind].toLowerCase()).join(" e ")} em ${ENVIRONMENT_LABELS[environment].toLowerCase()}`}>
          {noDefault.includes("payment") ? "O pagamento on-line exige uma conexão do pátio ou do grupo. " : null}
          {noDefault.includes("invoice") ? "Sem conexão de nota do pátio ou do grupo, a emissão usa o emissor nacional." : null}
        </Alert>
      ) : null}
    </>,
  );
}
