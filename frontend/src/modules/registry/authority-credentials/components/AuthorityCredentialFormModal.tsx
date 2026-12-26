import { useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { createAuthorityCredential } from "../authority-credentials.service";
import type { AuthorityCredentialApiContext, AuthorityCredentialItem } from "../authority-credentials.types";
import { useActiveYards } from "../useActiveYards";
import { ActiveYardsNotice } from "./ActiveYardsNotice";

const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-12) var(--space-16)", alignItems: "start" };

type Props = {
  readonly context: AuthorityCredentialApiContext;
  readonly canReadYards: boolean;
  readonly onClose: () => void;
  readonly onSaved: (credential: AuthorityCredentialItem) => void;
};

export function AuthorityCredentialFormModal({ context, canReadYards, onClose, onSaved }: Props) {
  const source = useActiveYards(context, canReadYards);
  const [authorityName, setAuthorityName] = useState("");
  const [unitName, setUnitName] = useState("");
  const [pickedYardId, setPickedYardId] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentPhone, setAgentPhone] = useState("");
  const [agentEmail, setAgentEmail] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [functionalCard, setFunctionalCard] = useState("");
  const [username, setUsername] = useState("");
  const [canUploadPhotos, setCanUploadPhotos] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const yardId = source.yards?.some((yard) => yard.id === pickedYardId) ? pickedYardId : "";
  const missingRequired = !authorityName.trim() || !unitName.trim() || !yardId || !agentPhone.trim() || !agentEmail.trim() || !username.trim();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || missingRequired) return;
    setSaving(true); setError(null);
    try {
      onSaved(await createAuthorityCredential(context, {
        authorityName: authorityName.trim(), authorityUnitName: unitName.trim(), yardId,
        agentPhone: agentPhone.trim(), agentEmail: agentEmail.trim(), username: username.trim(), canUploadPhotos,
        ...(agentName.trim() ? { agentName: agentName.trim() } : {}),
        ...(registrationNumber.trim() ? { registrationNumber: registrationNumber.trim() } : {}),
        ...(functionalCard.trim() ? { functionalCard: functionalCard.trim() } : {}),
      }));
    } catch (cause) {
      setSaving(false);
      setError(describeAuthorityCredentialError(cause, "Não foi possível cadastrar a credencial. Confira a lista antes de tentar de novo."));
      if (cause instanceof ApiError && (cause.reason === "yard_not_available" || cause.reason === "yard_not_found")) source.reload();
    }
  }

  return <Modal open size="lg" title="Nova credencial da autoridade" onClose={onClose}>
    <form onSubmit={submit} noValidate className="page-stack">
      {error ? <div role="alert"><Alert title="Não foi possível cadastrar" tone="danger">{error}</Alert></div> : null}
      <ActiveYardsNotice source={source} emptyDetail="Cadastre ou reative um pátio antes de criar a credencial." />
      <div style={fields}>
        <Input id="credential-authority-name" label="Órgão *" value={authorityName} onChange={(event) => setAuthorityName(event.target.value)} maxLength={200} aria-required />
        <Input id="credential-unit-name" label="Unidade *" value={unitName} onChange={(event) => setUnitName(event.target.value)} maxLength={200} aria-required />
        <Select id="credential-yard" label="Pátio *" value={yardId} onChange={(event) => setPickedYardId(event.target.value)} disabled={!source.yards?.length} aria-required>
          <option value="">Escolha o pátio</option>
          {source.yards?.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
        </Select>
        <Input id="credential-agent-name" label="Nome do agente" value={agentName} onChange={(event) => setAgentName(event.target.value)} maxLength={200} />
        <Input id="credential-agent-phone" label="Telefone *" type="tel" inputMode="tel" placeholder="(11) 98888-7777" value={agentPhone} onChange={(event) => setAgentPhone(event.target.value)} autoComplete="off" aria-required />
        <Input id="credential-agent-email" label="E-mail *" type="email" value={agentEmail} onChange={(event) => setAgentEmail(event.target.value)} maxLength={254} autoComplete="off" aria-required />
        <Input id="credential-registration" label="Matrícula" value={registrationNumber} onChange={(event) => setRegistrationNumber(event.target.value)} maxLength={50} />
        <Input id="credential-card" label="Carteira funcional" value={functionalCard} onChange={(event) => setFunctionalCard(event.target.value)} maxLength={50} />
        <Input id="credential-username" label="Usuário *" value={username} onChange={(event) => setUsername(event.target.value)} maxLength={64} autoComplete="off" aria-required />
      </div>
      <Checkbox label="Permitir envio de foto" checked={canUploadPhotos} onChange={(event) => setCanUploadPhotos(event.target.checked)} />
      <footer className="quitacao__rodape">
        <p className="quitacao__ajuda">O agente recebe por e-mail um link para criar a própria senha. O link vale 24 horas e uma vez só.</p>
        <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        <Button type="submit" disabled={saving || missingRequired} title={missingRequired ? "Preencha os campos com *" : undefined}>{saving ? "Cadastrando…" : "Cadastrar credencial"}</Button>
      </footer>
    </form>
  </Modal>;
}
