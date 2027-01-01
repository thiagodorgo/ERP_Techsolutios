import { useState } from "react";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Select, Skeleton } from "../../../components/ui";
import { useAppMapSettings } from "../useAppMapSettings";
import type { AppMapGroup, AppMapMode } from "../navigation-settings.service";

// Modelo: PlatformTenantModulesPage; mantém o shell de produção da página pai.
export function PlatformAppMapCard() {
  const state = useAppMapSettings();
  const [selected, setSelected] = useState<AppMapGroup | null>(null);
  const [mode, setMode] = useState<AppMapMode>("off");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const options = state.data?.options ?? [];
  const choice = options.find(option => option.mode === mode);
  const label = (mode: AppMapMode) => options.find(option => option.mode === mode)?.label ?? "Desligado";
  const toggle = (group: AppMapGroup) => { setSelected(selected?.id === group.id ? null : group); setMode(group.mode); setReason(""); };
  const close = () => { if (!state.saving) setConfirm(false); };
  const reload = () => { setSelected(null); setConfirm(false); setReason(""); state.reload(); };
  async function save() {
    if (selected && await state.save(selected, mode, reason)) { setConfirm(false); setSelected(null); setReason(""); }
  }
  const columns: DenseColumn<AppMapGroup>[] = [
    { key: "group", header: "Grupo econômico", render: group => group.name },
    { key: "mode", header: "Mapa do app", render: group => `${label(group.effective_mode)}${group.effective_mode !== group.mode ? " · configuração indisponível" : ""}` },
    { key: "updated", header: "Última alteração", tabular: true, render: group => group.updated_at ? new Date(group.updated_at).toLocaleString("pt-BR") : "Ainda não alterado" },
  ];
  return <Card title="Mapa do app">
    <p>Rota para carro. Confira altura, largura e peso.</p>
    {state.loading ? <Skeleton lines={5} /> : state.forbidden ? <StatePanel tone="forbidden" title="Sem acesso" detail="Apenas o administrador da plataforma pode configurar o mapa do app." /> : <>
      {state.stale ? <StaleDataBanner lastUpdatedAt={state.loadedAt} onRetry={reload} /> : null}
      {state.error ? <Alert title="Alteração não confirmada" tone="danger" action={<Button variant="secondary" onClick={reload}>Recarregar</Button>}><span role="alert">{state.error}</span></Alert> : null}
      {!state.data ? <StatePanel tone="error" title="Mapa do app indisponível" detail="Tente carregar novamente." actions={<StatePanelAction label="Tentar de novo" onClick={reload} />} /> : state.data.groups.length === 0 ? <StatePanel tone="empty" title="Nenhum grupo econômico" detail="Cadastre um grupo para escolher a navegação." /> : <DenseTable
        rows={state.data.groups}
        keyForRow={group => group.id}
        columns={columns}
        sort={null}
        onSort={() => undefined}
        onRowClick={toggle}
        expandedKey={selected?.id ?? null}
        cellTitle={(group, key) => key === "group" ? group.name : undefined}
        renderDetail={group => <div className="pat-ab-detail-content"><div className="page-stack">
          {group.reason ? <p>Último motivo: {group.reason}</p> : null}
          <Select label="Navegação do grupo" value={mode} onChange={event => setMode(event.target.value as AppMapMode)}>{options.map(option => <option key={option.mode} value={option.mode} disabled={!option.enabled}>{option.label}{option.reason ? ` — ${option.reason}` : ""}</option>)}</Select>
          {options.filter(option => !option.enabled).map(option => <p key={option.mode}>{option.label}: {option.reason}</p>)}
          {choice ? <p>{choice.effect} {choice.usage}</p> : null}
          <Input label="Motivo da alteração" value={reason} maxLength={300} onChange={event => setReason(event.target.value)} />
          <Button disabled={!choice?.enabled || reason.trim().length < 5 || mode === group.mode} onClick={() => setConfirm(true)}>Revisar alteração</Button>
        </div></div>}
      />}
    </>}
    <Modal title="Confirmar mapa do app" open={confirm && !state.forbidden} onClose={close} size="landscape" footer={<><Button variant="secondary" disabled={state.saving} onClick={close}>Cancelar</Button><Button disabled={state.saving || !choice?.enabled || reason.trim().length < 5} onClick={() => void save()}>{state.saving ? "Salvando…" : "Confirmar alteração"}</Button></>}>
      {state.error ? <Alert title="Alteração não confirmada" tone="danger"><span role="alert">{state.error}</span></Alert> : null}
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div><h3>{selected?.name}</h3><p>{label(selected?.mode ?? "off")} → {choice?.label}</p><p>{choice?.effect}</p></div><div><h3>Uso e custo</h3><p>{choice?.usage}</p><p>Abrir no GPS continua disponível se a navegação falhar.</p><p>Motivo: {reason}</p></div></div>
    </Modal>
  </Card>;
}
