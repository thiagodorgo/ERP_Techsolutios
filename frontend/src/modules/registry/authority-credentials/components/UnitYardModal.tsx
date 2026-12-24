import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Modal, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { listActiveYards, setAuthorityUnitYard } from "../authority-credentials.service";
import type { AuthorityCredentialApiContext, YardOption } from "../authority-credentials.types";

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
  const [yards, setYards] = useState<readonly YardOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [yardId, setYardId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A resposta que chega depois de fechar, ou de outra leitura, é descartada.
  const reading = useRef(0);

  const load = useCallback(async () => {
    const mine = ++reading.current;
    setFailed(false); setYards(null);
    try {
      const active = await listActiveYards(context);
      if (mine !== reading.current) return;
      setYards(active); setYardId((current) => (active.some((yard) => yard.id === current) ? current : ""));
    } catch {
      if (mine === reading.current) setFailed(true);
    }
  }, [context]);
  useEffect(() => {
    if (canReadYards) void load();
    return () => { reading.current += 1; };
  }, [canReadYards, load]);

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
      if (cause instanceof ApiError && cause.reason === "yard_not_available") void load();
      return;
    }
    onSaved();
  }

  return <Modal open size="lg" title={`Pátio da unidade ${unit.name}`} onClose={onClose}>
    <form onSubmit={submit} noValidate className="page-stack">
      {error ? <div role="alert"><Alert title="Pátio não definido" tone="danger">{error}</Alert></div> : null}
      {!canReadYards ? <Alert title="Acesso não permitido" tone="warning">Seu perfil não pode consultar os pátios. Peça ao administrador da organização.</Alert> : null}
      {canReadYards && failed ? <Alert title="Não foi possível carregar os pátios." tone="danger"><Button type="button" size="sm" variant="secondary" onClick={() => void load()}>Tentar de novo</Button></Alert> : null}
      {canReadYards && !failed && !yards ? <><span className="sr-only">Carregando pátios</span><Skeleton lines={2} /></> : null}
      {yards?.length === 0 ? <Alert title="Nenhum pátio ativo" tone="warning">Cadastre ou reative um pátio antes de definir o da unidade.</Alert> : null}
      {yards?.length ? <div style={row}>
        <Select id="unit-yard" label="Pátio que atende a unidade *" value={yardId} onChange={(event) => setYardId(event.target.value)}>
          <option value="">Escolha o pátio</option>
          {yards.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
        </Select>
        <p className="quitacao__ajuda" style={help}>Vale para todas as credenciais desta unidade.</p>
      </div> : null}
      <footer className="quitacao__rodape"><Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button type="submit" disabled={saving || !yards?.length}>{saving ? "Salvando…" : "Salvar pátio"}</Button></footer>
    </form>
  </Modal>;
}
