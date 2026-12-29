import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Modal, Select } from "../../../../components/ui";
import { describeRegistryError, isAccessDenied } from "../authority-units.errors";
import { getUnitYards, replaceUnitYards } from "../authority-units.service";
import type { RegistryApiContext, UnitYards } from "../authority-units.types";

const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "var(--space-10)", margin: 0, padding: 0, border: 0 };
const option: CSSProperties = { display: "flex", alignItems: "center", gap: 8, minHeight: 44 };
const muted: CSSProperties = { color: "var(--text-secondary)", margin: 0 };

type Reading = { readonly state: "loading" } | { readonly state: "failed"; readonly message: string } | { readonly state: "denied" } | { readonly state: "ok"; readonly yards: UnitYards };

function readingFailure(cause: unknown): Reading {
  if (isAccessDenied(cause)) return { state: "denied" };
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return { state: "failed", message: offline ? "Você está sem internet. Conecte-se para ver os pátios." : describeRegistryError(cause, "Não foi possível carregar os pátios da unidade.") };
}

/** Lê os pátios da unidade; resposta atrasada de outra leitura é descartada. */
function useUnitYards(context: RegistryApiContext, unitId: string) {
  const [reading, setReading] = useState<Reading>({ state: "loading" });
  const current = useRef(0);
  const load = useCallback(async () => {
    const mine = ++current.current;
    setReading({ state: "loading" });
    try {
      const yards = await getUnitYards(context, unitId);
      if (mine === current.current) setReading({ state: "ok", yards });
    } catch (cause) {
      if (mine === current.current) setReading(readingFailure(cause));
    }
  }, [context, unitId]);
  return { reading, load, stop: () => { current.current += 1; } };
}

function ReadingState({ reading, retry }: { readonly reading: Reading; readonly retry: () => void }) {
  if (reading.state === "loading") return <p role="status" style={muted}>Carregando os pátios da unidade…</p>;
  if (reading.state === "denied") return <Alert title="Acesso não permitido" tone="warning">Só quem tem acesso à organização inteira vê os pátios das unidades.</Alert>;
  if (reading.state === "failed") {
    return (
      <div role="alert">
        <Alert title="Pátios não carregados" tone="danger">
          {reading.message} <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button>
        </Alert>
      </div>
    );
  }
  return null;
}

export function UnitYardsSection({ context, unitId, unitName, version, canUpdate, onSaved }: { readonly context: RegistryApiContext; readonly unitId: string; readonly unitName: string; readonly version: string | null; readonly canUpdate: boolean; readonly onSaved: () => void }) {
  const { reading, load, stop } = useUnitYards(context, unitId);
  const [editing, setEditing] = useState(false);
  // `version` muda quando a unidade é gravada em outro lugar da tela (o pátio padrão também muda lá).
  useEffect(() => {
    void load();
    return stop;
  }, [load, version]);

  const linked = reading.state === "ok" ? reading.yards.items.filter((yard) => yard.selected) : [];
  const standard = reading.state === "ok" ? linked.find((yard) => yard.id === reading.yards.defaultYardId) : undefined;

  return (
    <div className="page-stack" role="group" aria-label={`Pátios de ${unitName}`}>
      <ReadingState reading={reading} retry={() => void load()} />
      {reading.state === "ok" ? (
        <>
          <DetailProp label="Pátios vinculados">
            {linked.length ? linked.map((yard) => (yard.active ? yard.name : `${yard.name} (desativado)`)).join(", ") : "Nenhum pátio vinculado"}
          </DetailProp>
          <DetailProp label="Pátio padrão">{standard ? standard.name : "Sem pátio padrão"}</DetailProp>
        </>
      ) : null}
      {canUpdate && reading.state === "ok" ? (
        <div>
          <Button type="button" size="sm" variant="secondary" style={{ minHeight: 44 }} onClick={() => setEditing(true)}>Alterar pátios</Button>
        </div>
      ) : null}
      {editing ? (
        <UnitYardsModal
          context={context}
          unitId={unitId}
          unitName={unitName}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); void load(); onSaved(); }}
        />
      ) : null}
    </div>
  );
}

function UnitYardsModal({ context, unitId, unitName, onClose, onSaved }: { readonly context: RegistryApiContext; readonly unitId: string; readonly unitName: string; readonly onClose: () => void; readonly onSaved: () => void }) {
  // Relê ao abrir: a escolha parte do que está gravado agora, não do que a linha mostrava.
  const { reading, load, stop } = useUnitYards(context, unitId);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [standard, setStandard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    void load();
    return stop;
  }, [load]);

  const yards = reading.state === "ok" ? reading.yards : null;
  useEffect(() => {
    if (!yards) return;
    const ids = yards.items.filter((yard) => yard.selected && yard.active).map((yard) => yard.id);
    setPicked(new Set(ids));
    setStandard(yards.defaultYardId && ids.includes(yards.defaultYardId) ? yards.defaultYardId : "");
  }, [yards]);

  const options = yards?.items.filter((yard) => yard.active) ?? [];
  const leaving = yards?.items.filter((yard) => yard.selected && !yard.active) ?? [];
  const chosen = options.filter((yard) => picked.has(yard.id));

  function toggle(id: string) {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    // Um pátio só é o padrão sem pergunta; tirar o padrão deixa a escolha em aberto.
    setStandard(next.size === 1 ? [...next][0]! : next.has(standard) ? standard : "");
    setError(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!yards || sending.current) return;
    if (chosen.length === 0) return setError("Marque ao menos um pátio.");
    if (!standard) return setError("Escolha o pátio padrão.");
    const before = yards.items.filter((yard) => yard.selected).map((yard) => yard.id);
    const same = before.length === chosen.length && chosen.every((yard) => before.includes(yard.id)) && standard === yards.defaultYardId;
    if (same) return onClose();
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      await replaceUnitYards(context, unitId, { yardIds: chosen.map((yard) => yard.id), ...(standard !== yards.defaultYardId ? { defaultYardId: standard } : {}) });
      onSaved();
    } catch (cause) {
      setError(describeRegistryError(cause, "Não tivemos resposta. Feche, abra de novo e confira o que foi gravado."));
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal open size="lg" title={`Pátios de ${unitName}`} onClose={onClose}>
      <form className="page-stack" onSubmit={(event) => void save(event)} noValidate>
        <ReadingState reading={reading} retry={() => void load()} />
        {yards && options.length === 0 ? <p style={muted}>Não há pátio ativo cadastrado.</p> : null}
        {yards && options.length > 0 ? (
          <>
            <fieldset style={grid}>
              <legend>Pátios que esta unidade usa</legend>
              {options.map((yard) => (
                <label key={yard.id} style={option}>
                  <input type="checkbox" checked={picked.has(yard.id)} disabled={saving} onChange={() => toggle(yard.id)} />
                  {yard.name}
                </label>
              ))}
            </fieldset>
            <Select id="unit-default-yard" label="Pátio padrão" value={standard} disabled={saving} onChange={(event) => { setStandard(event.target.value); setError(null); }}>
              <option value="">Escolha o pátio padrão</option>
              {chosen.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
            </Select>
          </>
        ) : null}
        {leaving.length ? <p style={muted}>Ao salvar, sai da unidade por estar desativado: {leaving.map((yard) => yard.name).join(", ")}.</p> : null}
        {error ? <div role="alert"><Alert title="Não foi possível salvar" tone="danger">{error}</Alert></div> : null}
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" variant="primary" disabled={saving || !yards || options.length === 0}>{saving ? "Salvando…" : "Salvar pátios"}</Button>
        </footer>
      </form>
    </Modal>
  );
}
