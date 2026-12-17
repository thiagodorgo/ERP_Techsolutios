import { useState } from "react";
import { Alert, Button, Card } from "../../../../components/ui";
import type { ProcessPartyRole, ProcessesApiContext, RegisterProcessPartyBody } from "../processes.types";
import { useProcessPeople } from "../useProcessPeople";

type Props = { readonly processId: string; readonly context: ProcessesApiContext; readonly canUpdate: boolean; readonly onChanged: () => void };
const roles: readonly { value: ProcessPartyRole; label: string }[] = [
  { value: "OWNER", label: "Proprietário" }, { value: "BUYER", label: "Comprador" },
  { value: "DRIVER", label: "Condutor" }, { value: "ATTORNEY", label: "Procurador" },
  { value: "PAYER", label: "Pagador" },
];

export function ProcessPeopleCard({ processId, context, canUpdate, onChanged }: Props) {
  const people = useProcessPeople(context, processId);
  const [formOpen, setFormOpen] = useState(false);
  const [role, setRole] = useState<ProcessPartyRole>("OWNER");
  const [name, setName] = useState("");
  const [documentType, setDocumentType] = useState<"CPF" | "CNPJ" | "FOREIGN">("CPF");
  const [document, setDocument] = useState("");
  const [procuracao, setProcuracao] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const active = people.items.filter((item) => !item.endedAt);
  const hasOwner = active.some((item) => item.role === "OWNER");

  async function submit() {
    const body: RegisterProcessPartyBody = {
      role, display_name: name.trim(), document_type: documentType, document: document.trim(),
      ...(role === "ATTORNEY" ? { procuracao_reference: procuracao.trim() } : {}),
    };
    setActionError(null);
    try {
      await people.register(body);
      setFormOpen(false);
      setName("");
      setDocument("");
      onChanged();
    } catch {
      setActionError("Não foi possível registrar esta pessoa. Confira os dados e tente novamente.");
    }
  }

  return <Card title="Pessoas do processo">
    {people.loading ? <p role="status">Carregando pessoas…</p> : null}
    {people.denied ? <Alert title="Acesso não permitido" tone="warning">Seu perfil não pode consultar as pessoas deste processo.</Alert> : null}
    {people.error ? <Alert title="Não foi possível carregar" tone="warning">{people.error} <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button></Alert> : null}
    {people.stale ? <Alert title="Dados desatualizados" tone="warning">A última atualização falhou. <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button></Alert> : null}
    {!people.loading && !people.denied && !people.error ? <>
      <p>{hasOwner ? "Proprietário identificado" : "Próximo requisito: identificar o proprietário"}</p>
      {!hasOwner && canUpdate ? <Button type="button" variant="secondary" onClick={() => { setRole("OWNER"); setFormOpen(true); }}>Registrar proprietário</Button> : null}
      {people.items.length === 0 ? <p>Nenhuma pessoa registrada neste processo.</p> : <div role="list">
        {people.items.map((item) => {
          const insight = people.insights.find((entry) => entry.partyId === item.partyId);
          return <div key={item.id} role="listitem">
            <strong>{item.roleLabel}</strong> · {item.snapshot.displayName} {item.endedAt ? "· Encerrado" : "· Ativo"}
            {item.snapshot.document ? <> · {item.snapshot.document}</> : null}
            {item.recordedByName ? <> · Registrado por {item.recordedByName}</> : null}
            {insight ? <p>Veículos no ERP: {insight.erpCount} · {insight.historicalCount === null ? "histórico ainda não disponível" : `Histórico: ${insight.historicalCount}`} · {insight.avgRoleDelayHours === null ? "Tempo médio ainda não disponível" : `Tempo médio até o registro: ${insight.avgRoleDelayHours.toFixed(1)} h`}</p> : null}
            {canUpdate && !item.endedAt ? <Button type="button" variant="secondary" disabled={people.saving} onClick={() => void people.end(item.id).then(onChanged).catch(() => setActionError("Não foi possível encerrar o papel."))}>Encerrar papel</Button> : null}
          </div>;
        })}
      </div>}
      {canUpdate ? <Button type="button" onClick={() => setFormOpen(true)}>Registrar pessoa</Button> : null}
    </> : null}
    {actionError ? <div role="alert">{actionError}</div> : null}
    {formOpen && canUpdate ? <div role="dialog" aria-modal="true" aria-label="Registrar pessoa" className="pat-modal">
      <div className="pat-modal__content">
        <h2>Registrar pessoa</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "var(--space-16)" }}>
          <label className="ui-field">Papel<select className="ui-input" value={role} onChange={(event) => setRole(event.target.value as ProcessPartyRole)}>{roles.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <label className="ui-field">Nome<input className="ui-input" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label className="ui-field">Tipo de documento<select className="ui-input" value={documentType} onChange={(event) => setDocumentType(event.target.value as typeof documentType)}><option value="CPF">CPF</option><option value="CNPJ">CNPJ</option><option value="FOREIGN">Documento estrangeiro</option></select></label>
          <label className="ui-field">Documento<input className="ui-input" value={document} onChange={(event) => setDocument(event.target.value)} /></label>
          {role === "ATTORNEY" ? <label className="ui-field">Referência da procuração<input className="ui-input" value={procuracao} onChange={(event) => setProcuracao(event.target.value)} /></label> : null}
        </div>
        <p>Para corrigir um retrato, encerre o papel e registre um novo. O histórico permanece.</p>
        <div style={{ display: "flex", gap: "var(--space-8)", justifyContent: "flex-end" }}>
          <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>Cancelar</Button>
          <Button type="button" disabled={people.saving || !name.trim() || !document.trim() || (role === "ATTORNEY" && !procuracao.trim())} onClick={() => void submit()}>{people.saving ? "Salvando…" : "Salvar pessoa"}</Button>
        </div>
      </div>
    </div> : null}
  </Card>;
}
