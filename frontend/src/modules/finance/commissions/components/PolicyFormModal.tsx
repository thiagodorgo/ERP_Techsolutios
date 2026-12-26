import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, FormEvent, ReactNode } from "react";
import { Link } from "react-router-dom";

import { Alert, Button, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { listYardsFromApi } from "../../../patios/yards/yards.service";
import { createCommissionPolicy } from "../commissions.service";
import type { CommissionsApiContext } from "../commissions.types";

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-8) var(--space-16)", alignItems: "start" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const errorStyle: CSSProperties = { display: "block", marginTop: 4, fontSize: 12, color: "var(--color-status-danger)" };
const scopeStyle: CSSProperties = { border: 0, padding: 0, margin: 0, display: "flex", gap: "var(--space-16)", flexWrap: "wrap" };
const legendStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-secondary)", padding: 0 };
const radioStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-4)", minHeight: 32 };

type Field = "name" | "scope" | "yardId" | "vertical" | "effectiveFrom" | "effectiveTo";

// Cada recusa do servidor aparece no campo que a causou, em português.
const REFUSALS: Readonly<Record<string, readonly [field: Field | null, text: string]>> = {
  policy_scope_incomplete: ["scope", "Informe se a política vale para a empresa ou para um pátio."],
  policy_scope_not_found: ["scope", "Seu acesso não permite política para a empresa inteira. Escolha um pátio."],
  policy_yard_not_found: ["yardId", "Pátio não encontrado. Escolha outro."],
  policy_vertical_required: ["vertical", "Informe a área de atuação."],
  policy_vigency_required: ["effectiveFrom", "Informe o início da vigência."],
  policy_name_exists: ["name", "Já existe uma política com este nome."],
  invalid_effective_range: ["effectiveTo", "O fim da vigência não pode ser antes do início."],
  reserved_scope: [null, "Este tipo de política é reservado pelo sistema."],
};

export function PolicyFormModal({
  context,
  onClose,
  onCreated,
}: {
  readonly context: CommissionsApiContext;
  readonly onClose: () => void;
  readonly onCreated: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"" | "tenant" | "yard">("");
  const [yardId, setYardId] = useState("");
  const [vertical, setVertical] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [yards, setYards] = useState<readonly { id: string; name: string }[] | "loading" | "error">("loading");
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadYards = useCallback(async () => {
    setYards("loading");
    const data = await listYardsFromApi(context, { limit: 100 });
    setYards(data.source === "fallback" ? "error" : data.items.map(({ id, name: yardName }) => ({ id, name: yardName })));
  }, [context]);

  useEffect(() => {
    void loadYards();
  }, [loadYards]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const missing: Partial<Record<Field, string>> = {};
    if (!name.trim()) missing.name = "Informe o nome da política.";
    if (!scope) missing.scope = "Informe se a política vale para a empresa ou para um pátio.";
    if (scope === "yard" && !yardId) missing.yardId = "Escolha o pátio.";
    if (!vertical) missing.vertical = "Informe a área de atuação.";
    if (!effectiveFrom) missing.effectiveFrom = "Informe o início da vigência.";
    if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) missing.effectiveTo = "O fim da vigência não pode ser antes do início.";
    setErrors(missing);
    setRefusal(null);
    if (!scope || Object.keys(missing).length > 0) return;

    setSaving(true);
    try {
      await createCommissionPolicy(context, {
        name: name.trim(),
        scope,
        yardId: scope === "yard" ? yardId : undefined,
        vertical,
        effectiveFrom,
        effectiveTo: effectiveTo || undefined,
      });
      onCreated(name.trim());
    } catch (error) {
      const known = error instanceof ApiError && error.reason ? REFUSALS[error.reason] : undefined;
      if (known?.[0]) setErrors({ [known[0]]: known[1] });
      else if (known) setRefusal(known[1]);
      else if (error instanceof ApiError && error.status === 403) setRefusal("Seu perfil não permite criar políticas de comissão.");
      else setRefusal("Não foi possível salvar a política. Tente novamente.");
      setSaving(false);
    }
  }

  const yardOptions = typeof yards === "string" ? [] : yards;

  return (
    <Modal title="Nova política de comissão" open onClose={onClose} size="lg">
      <form onSubmit={(event) => void submit(event)} noValidate>
        {refusal ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {refusal}
          </Alert>
        ) : null}
        <div style={gridStyle}>
          <FieldBox error={errors.name}>
            <Input label="Nome *" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} autoFocus aria-invalid={Boolean(errors.name)} />
          </FieldBox>
          <FieldBox error={errors.scope}>
            <fieldset style={scopeStyle} aria-invalid={Boolean(errors.scope)}>
              <legend style={legendStyle}>Vale para *</legend>
              {(
                [
                  ["tenant", "Empresa inteira"],
                  ["yard", "Um pátio"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} style={radioStyle}>
                  <input type="radio" name="policy-scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
                  {label}
                </label>
              ))}
            </fieldset>
          </FieldBox>
          {scope === "yard" ? (
            <FieldBox error={errors.yardId}>
              {yards === "loading" ? (
                <Skeleton lines={2} />
              ) : yards === "error" ? (
                <Alert title="Não foi possível carregar os pátios" tone="warning">
                  <Button type="button" size="sm" variant="secondary" onClick={() => void loadYards()}>
                    Tentar novamente
                  </Button>
                </Alert>
              ) : yardOptions.length === 0 ? (
                <Alert title="Nenhum pátio cadastrado" tone="warning">
                  <Link to="/patios/patios">Cadastrar pátio</Link>
                </Alert>
              ) : (
                <Select label="Pátio *" value={yardId} onChange={(event) => setYardId(event.target.value)} aria-invalid={Boolean(errors.yardId)}>
                  <option value="">Selecione</option>
                  {yardOptions.map((yard) => (
                    <option key={yard.id} value={yard.id}>
                      {yard.name}
                    </option>
                  ))}
                </Select>
              )}
            </FieldBox>
          ) : null}
          <FieldBox error={errors.vertical}>
            <Select label="Área de atuação *" value={vertical} onChange={(event) => setVertical(event.target.value)} aria-invalid={Boolean(errors.vertical)}>
              <option value="">Selecione</option>
              <option value="field_services">Serviços de campo</option>
            </Select>
          </FieldBox>
          <FieldBox error={errors.effectiveFrom}>
            <Input label="Início da vigência *" type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} aria-invalid={Boolean(errors.effectiveFrom)} />
          </FieldBox>
          <FieldBox error={errors.effectiveTo}>
            <Input label="Fim da vigência" type="date" value={effectiveTo} onChange={(event) => setEffectiveTo(event.target.value)} aria-invalid={Boolean(errors.effectiveTo)} />
          </FieldBox>
        </div>
        <div style={footerStyle}>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : "Criar política"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function FieldBox({ error, children }: { readonly error?: string; readonly children: ReactNode }) {
  return (
    <div style={{ minWidth: 0 }}>
      {children}
      {error ? (
        <span role="alert" style={errorStyle}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
