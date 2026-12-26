import { useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { setAuthorityUnitYard } from "../authority-credentials.service";
import type { AuthorityCredentialApiContext } from "../authority-credentials.types";
import { useActiveYards } from "../useActiveYards";
import { ActiveYardsNotice } from "./ActiveYardsNotice";

const row: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "end" };
const help: CSSProperties = { alignSelf: "end", paddingBottom: "var(--space-10)" };

type Props = {
  readonly context: AuthorityCredentialApiContext;
  readonly unit: { readonly id: string; readonly name: string };
  readonly canReadYards: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
};

export function UnitYardModal({ context, unit, canReadYards, onClose, onSaved }: Props) {
  const source = useActiveYards(context, canReadYards);
  const { yards } = source;
  const [picked, setPicked] = useState("");
  const yardId = yards?.some((yard) => yard.id === picked) ? picked : "";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !yards?.length) return;
    if (!yardId) { setError("Escolha um pátio."); return; }
    setSaving(true); setError(null);
    try {
      await setAuthorityUnitYard(context, unit.id, yardId);
    } catch (cause) {
      setSaving(false);
      setError(describeAuthorityCredentialError(cause, "Não foi possível definir o pátio. Nada foi alterado."));
      if (cause instanceof ApiError && cause.reason === "yard_not_available") source.reload();
      return;
    }
    onSaved();
  }

  return <Modal open size="lg" title={`Pátio da unidade ${unit.name}`} onClose={onClose}>
    <form onSubmit={submit} noValidate className="page-stack">
      {error ? <div role="alert"><Alert title="Pátio não definido" tone="danger">{error}</Alert></div> : null}
      <ActiveYardsNotice source={source} emptyDetail="Cadastre ou reative um pátio antes de definir o da unidade." />
      {yards?.length ? <div style={row}>
        <Select id="unit-yard" label="Pátio que atende a unidade *" value={yardId} onChange={(event) => setPicked(event.target.value)}>
          <option value="">Escolha o pátio</option>
          {yards.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
        </Select>
        <p className="quitacao__ajuda" style={help}>Vale para todas as credenciais desta unidade.</p>
      </div> : null}
      <footer className="quitacao__rodape"><Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button type="submit" disabled={saving || !yards?.length}>{saving ? "Salvando…" : "Salvar pátio"}</Button></footer>
    </form>
  </Modal>;
}
