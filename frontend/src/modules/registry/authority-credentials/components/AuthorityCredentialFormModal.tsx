import { useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Checkbox, Input, Modal, PasswordInput, Select } from "../../../../components/ui";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { createAuthorityCredential } from "../authority-credentials.service";
import type { AuthorityCredentialApiContext, AuthorityUnitOption, ProvisionedAuthorityCredential } from "../authority-credentials.types";

const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "start" };

type Props = {
  readonly context: AuthorityCredentialApiContext;
  readonly units: readonly AuthorityUnitOption[];
  readonly onClose: () => void;
  readonly onSaved: (result: ProvisionedAuthorityCredential) => void;
};

export function AuthorityCredentialFormModal({ context, units, onClose, onSaved }: Props) {
  const [authorityName, setAuthorityName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [agentName, setAgentName] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [functionalCard, setFunctionalCard] = useState("");
  const [authorityUnitId, setAuthorityUnitId] = useState("");
  const [canUploadPhotos, setCanUploadPhotos] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligibleUnits = units.filter((unit) => unit.isActive && unit.defaultYardId !== null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!authorityName.trim() || !username.trim() || !authorityUnitId) {
      setError("Preencha o órgão, o usuário e uma unidade vinculada a pátio.");
      document.getElementById(!authorityName.trim() ? "credential-authority-name" : !username.trim() ? "credential-username" : "credential-unit")?.focus();
      return;
    }
    setSaving(true); setError(null);
    try {
      onSaved(await createAuthorityCredential(context, {
        authorityName: authorityName.trim(), username: username.trim(), authorityUnitId, canUploadPhotos,
        ...(password ? { password } : {}), ...(agentName.trim() ? { agentName: agentName.trim() } : {}),
        ...(registrationNumber.trim() ? { registrationNumber: registrationNumber.trim() } : {}),
        ...(functionalCard.trim() ? { functionalCard: functionalCard.trim() } : {}),
      }));
    } catch (cause) { setError(describeAuthorityCredentialError(cause, "Não foi possível cadastrar a credencial.")); }
    finally { setSaving(false); }
  }

  return <Modal open size="lg" title="Nova credencial da autoridade" onClose={onClose}>
    <form onSubmit={submit} noValidate className="page-stack">
      {error ? <div role="alert"><Alert title="Não foi possível cadastrar" tone="danger">{error}</Alert></div> : null}
      <div style={fields}>
        <Input id="credential-authority-name" label="Órgão *" value={authorityName} onChange={(event) => setAuthorityName(event.target.value)} />
        <Input id="credential-username" label="Usuário *" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" />
        <PasswordInput label="Senha" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" placeholder="Deixe vazia para gerar" />
        <Input label="Nome do agente" value={agentName} onChange={(event) => setAgentName(event.target.value)} />
        <Input label="Matrícula" value={registrationNumber} onChange={(event) => setRegistrationNumber(event.target.value)} />
        <Input label="Carteira funcional" value={functionalCard} onChange={(event) => setFunctionalCard(event.target.value)} />
        <Select id="credential-unit" label="Unidade com pátio *" value={authorityUnitId} onChange={(event) => setAuthorityUnitId(event.target.value)}>
          <option value="">Escolha uma unidade</option>
          {eligibleUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
        </Select>
        <Checkbox label="Permitir envio de foto" checked={canUploadPhotos} onChange={(event) => setCanUploadPhotos(event.target.checked)} />
      </div>
      {eligibleUnits.length === 0 ? <Alert title="Nenhuma unidade disponível" tone="warning">Cadastre ou vincule uma unidade da autoridade a um pátio antes de criar a credencial.</Alert> : null}
      <div className="pat-ab-detail-actions"><Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button><Button type="submit" disabled={saving || eligibleUnits.length === 0}>{saving ? "Cadastrando…" : "Cadastrar credencial"}</Button></div>
    </form>
  </Modal>;
}
