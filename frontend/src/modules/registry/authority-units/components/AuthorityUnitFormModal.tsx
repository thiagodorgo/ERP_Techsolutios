import { useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { ActiveYardsNotice } from "../../authority-credentials/components/ActiveYardsNotice";
import { useActiveYards } from "../../authority-credentials/useActiveYards";
import { UNIT_KIND_LABEL, UNIT_KINDS, unitAndDescendants, validateUnitDraft } from "../authority-units.adapter";
import { describeRegistryError, isAmbiguousFailure, RegistryConflict } from "../authority-units.errors";
import { createAuthorityUnit, recoverAuthorityUnit, updateAuthorityUnit } from "../authority-units.service";
import type { AuthorityUnitDraft, AuthorityUnitItem, AuthorityUnitKind, AuthorityUnitNode, RegistryApiContext } from "../authority-units.types";

const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "start" };

type Props = {
  readonly context: RegistryApiContext;
  /** Nulo = nova unidade. */
  readonly unit: AuthorityUnitItem | null;
  readonly parentUnitId?: string | null;
  readonly units: readonly AuthorityUnitNode[];
  readonly canReadYards: boolean;
  readonly currentYardName?: string;
  readonly onClose: () => void;
  /** O reenvio achou um cadastro que a lista aberta ainda não mostra. */
  readonly onConflict: () => void;
  readonly onSaved: (saved: AuthorityUnitItem) => void;
};

export function AuthorityUnitFormModal({ context, unit, parentUnitId = null, units, canReadYards, currentYardName, onClose, onConflict, onSaved }: Props) {
  const source = useActiveYards(context, canReadYards);
  const [draft, setDraft] = useState<AuthorityUnitDraft>({
    kind: unit?.kind ?? (parentUnitId ? "DELEGACIA" : "ORGAO"),
    name: unit?.name ?? "",
    parentUnitId: unit ? unit.parentUnitId : parentUnitId,
    defaultYardId: unit?.defaultYardId ?? "",
  });
  const [errors, setErrors] = useState<ReturnType<typeof validateUnitDraft>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A trava vale já no clique: dois cliques seguidos não esperam a tela redesenhar.
  const sending = useRef(false);
  const knownIds = useRef<ReadonlySet<string>>(new Set(units.map((item) => item.id)));
  /** Tentativas que ficaram sem resposta: qualquer uma pode ter sido gravada. */
  const unanswered = useRef<AuthorityUnitDraft[]>([]);
  // Cadastro que a pessoa já viu no aviso. Mudar o formulário desfaz a decisão.
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());

  const parents = useMemo(() => {
    const blocked = unit ? unitAndDescendants(units, unit.id) : new Set<string>();
    return units.filter((item) => !blocked.has(item.id) && (item.isActive || item.id === unit?.parentUnitId));
  }, [unit, units]);
  // O pátio de hoje continua na lista mesmo desativado, para a edição de outro campo não trocá-lo.
  const yards = useMemo(() => {
    const active = source.yards ?? [];
    const current = unit?.defaultYardId;
    return current && !active.some((yard) => yard.id === current) ? [{ id: current, name: currentYardName ?? "Pátio atual" }, ...active] : active;
  }, [currentYardName, source.yards, unit?.defaultYardId]);
  const yardChanged = Boolean(unit && draft.defaultYardId && draft.defaultYardId !== unit.defaultYardId);
  const ready = source.yards !== null && yards.length > 0;

  function change(patch: Partial<AuthorityUnitDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setAccepted(new Set());
    setErrors({});
  }

  async function save(): Promise<AuthorityUnitItem> {
    if (unit) return updateAuthorityUnit(context, unit, draft);
    if (unanswered.current.length) {
      const recovered = await recoverAuthorityUnit(context, unanswered.current, new Set([...knownIds.current, ...accepted]), draft);
      if (recovered) return recovered;
    }
    try {
      return await createAuthorityUnit(context, draft);
    } catch (cause) {
      if (isAmbiguousFailure(cause)) unanswered.current.push(draft);
      throw cause;
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !ready) return;
    const found = validateUnitDraft(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    sending.current = true;
    setSaving(true);
    setServerError(null);
    try {
      onSaved(await save());
    } catch (cause) {
      sending.current = false;
      if (cause instanceof RegistryConflict) {
        if (cause.canProceed) setAccepted((current) => new Set([...current, cause.existingId]));
        onConflict();
      }
      setSaving(false);
      setServerError(describeRegistryError(cause, "Não tivemos resposta do servidor. O que você preencheu continua aqui: tente de novo."));
      if (cause instanceof ApiError && cause.reason === "yard_not_available") source.reload();
    }
  }

  return (
    <Modal open size="lg" title={unit ? `Editar ${unit.name}` : "Nova unidade"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {serverError ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {serverError}
            </Alert>
          </div>
        ) : null}
        <ActiveYardsNotice source={source} emptyDetail="Cadastre ou reative um pátio antes de cadastrar a unidade." />
        <div style={grid}>
          <Select id="unit-kind" label="Tipo *" value={draft.kind} onChange={(event) => change({ kind: event.target.value as AuthorityUnitKind })}>
            {UNIT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {UNIT_KIND_LABEL[kind]}
              </option>
            ))}
          </Select>
          <div>
            <Input autoFocus id="unit-name" label="Nome *" value={draft.name} maxLength={200} autoComplete="off" aria-invalid={errors.name ? true : undefined} onChange={(event) => change({ name: event.target.value })} />
            {errors.name ? <small className="form-error" role="alert">{errors.name}</small> : null}
          </div>
          <Select id="unit-parent" label="Unidade superior" value={draft.parentUnitId ?? ""} onChange={(event) => change({ parentUnitId: event.target.value || null })}>
            <option value="">Nenhuma: fica no topo</option>
            {parents.map((item) => (
              <option key={item.id} value={item.id}>
                {[...item.path, item.name].join(" › ")}
              </option>
            ))}
          </Select>
          <div>
            <Select id="unit-yard" label="Pátio que atende *" value={draft.defaultYardId} disabled={!ready} aria-invalid={errors.yard ? true : undefined} onChange={(event) => change({ defaultYardId: event.target.value })}>
              <option value="">Escolha o pátio</option>
              {yards.map((yard) => (
                <option key={yard.id} value={yard.id}>
                  {yard.name}
                </option>
              ))}
            </Select>
            {errors.yard ? <small className="form-error" role="alert">{errors.yard}</small> : null}
          </div>
        </div>
        <footer className="quitacao__rodape">
          <p className="quitacao__ajuda">{yardChanged ? "O novo pátio vale para os próximos chamados desta unidade. Os anteriores continuam no pátio de antes." : "Os campos com * são obrigatórios."}</p>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || !ready}>
            {saving ? "Salvando…" : unit ? "Salvar alterações" : accepted.size ? "Cadastrar assim mesmo" : "Cadastrar unidade"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
