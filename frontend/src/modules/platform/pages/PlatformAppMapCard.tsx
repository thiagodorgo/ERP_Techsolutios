import { Fragment, useState } from "react";
import { StatePanel, StatePanelAction } from "../../../components/patterns";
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
  return <Card title="Mapa do app">
    <p>Escolha a navegação para cada grupo econômico. A mudança chega ao Android no próximo carregamento do app. No iPhone e na web, use Abrir no GPS.</p>
    <p>Rota para carro. Não considera altura, largura nem peso do guincho. Siga a sinalização.</p>
    {state.loading ? <Skeleton lines={5} /> : state.forbidden ? <StatePanel tone="forbidden" title="Sem acesso" detail="Apenas o administrador da plataforma pode configurar o mapa do app." /> : <>
      {state.error ? <Alert title="Alteração não confirmada" tone="danger" action={<Button variant="secondary" onClick={reload}>Recarregar</Button>}><span role="alert">{state.error}</span></Alert> : null}
      {!state.data ? <StatePanel tone="error" title="Mapa do app indisponível" detail="Tente carregar novamente." actions={<StatePanelAction label="Tentar de novo" onClick={reload} />} /> : state.data.groups.length === 0 ? <StatePanel tone="empty" title="Nenhum grupo econômico" detail="Cadastre um grupo para escolher a navegação." /> : <div className="ui-table-wrap"><table className="pat-ab-table"><thead><tr><th>Grupo econômico</th><th>Mapa do app</th><th>Última alteração</th></tr></thead><tbody>
        {state.data.groups.map(group => <Fragment key={group.id}>
          <tr className="pat-ab-row" tabIndex={0} aria-expanded={selected?.id === group.id} aria-label={`Mapa do app · ${group.name}`} onClick={() => toggle(group)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(group); } else if (event.key === "Escape") setSelected(null); }}><td title={group.name}>{group.name}</td><td>{label(group.effective_mode)}{group.effective_mode !== group.mode ? " · configuração indisponível" : ""}</td><td>{group.updated_at ? new Date(group.updated_at).toLocaleString("pt-BR") : "Ainda não alterado"}</td></tr>
          {selected?.id === group.id ? <tr className="pat-ab-detail-row"><td colSpan={3} className="pat-ab-detail-cell"><div className="page-stack">
            {group.reason ? <p>Último motivo: {group.reason}</p> : null}
            <Select label="Navegação do grupo" value={mode} onChange={event => setMode(event.target.value as AppMapMode)}>{options.map(option => <option key={option.mode} value={option.mode} disabled={!option.enabled}>{option.label}{option.reason ? ` — ${option.reason}` : ""}</option>)}</Select>
            {options.filter(option => !option.enabled).map(option => <p key={option.mode}>{option.label}: {option.reason}</p>)}
            {choice ? <p>{choice.effect} {choice.usage}</p> : null}
            <Input label="Motivo da alteração" value={reason} maxLength={300} onChange={event => setReason(event.target.value)} />
            <Button disabled={!choice?.enabled || reason.trim().length < 5 || mode === group.mode} onClick={() => setConfirm(true)}>Revisar alteração</Button>
          </div></td></tr> : null}
        </Fragment>)}
      </tbody></table></div>}
    </>}
    <Modal title="Confirmar mapa do app" open={confirm && !state.forbidden} onClose={close} size="landscape" footer={<><Button variant="secondary" disabled={state.saving} onClick={close}>Cancelar</Button><Button disabled={state.saving || !choice?.enabled || reason.trim().length < 5} onClick={() => void save()}>{state.saving ? "Salvando…" : "Confirmar alteração"}</Button></>}>
      {state.error ? <Alert title="Alteração não confirmada" tone="danger"><span role="alert">{state.error}</span></Alert> : null}
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div><h3>{selected?.name}</h3><p>{label(selected?.mode ?? "off")} → {choice?.label}</p><p>{choice?.effect}</p></div><div><h3>Uso e custo</h3><p>{choice?.usage}</p><p>Abrir no GPS continua disponível se a navegação falhar.</p><p>Motivo: {reason}</p></div></div>
    </Modal>
  </Card>;
}
