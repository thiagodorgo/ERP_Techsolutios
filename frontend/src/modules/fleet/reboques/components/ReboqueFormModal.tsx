import { useState, type CSSProperties, type FormEvent } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { describeReboqueError } from "../reboques.adapter";
import { createReboque, updateReboque } from "../reboques.service";
import { getProviderVehicleKindLabel, PROVIDER_VEHICLE_KINDS } from "../reboques.types";
import type { ReboqueCreatePayload, ReboqueItem, ReboqueUpdatePayload, ReboquesApiContext } from "../reboques.types";

// Pop-up em PAISAGEM (D-POPUP-PAISAGEM): centralizado, com os campos em colunas e o rodapé de
// ações sempre à vista, sem rolar a página. Mesmo padrão de AuthorityCredentialFormModal.
const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "start" };

// O fornecedor é escolhido por SELECT populado pela listagem de fornecedores (read). Mesma janela
// da tela — a busca/paginação client-side não cabe dentro do pop-up; o backend recebe só o `limit`.
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

type Props = {
  readonly reboque: ReboqueItem | null;
  readonly context: ReboquesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: ReboqueItem) => void;
};

export function ReboqueFormModal({ reboque, context, onClose, onSaved }: Props) {
  const isEdit = Boolean(reboque);
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS);
  const yards = useYards(STABLE_YARD_FILTERS);

  // A página resolve o DTO único antes de editar; por isso a vigência atual chega preenchida.
  const [plate, setPlate] = useState(reboque?.plate ?? "");
  const [kind, setKind] = useState(reboque?.kind ?? "");
  const [isActive, setIsActive] = useState<boolean>(reboque?.isActive ?? true);
  // O dia da validade são os 10 primeiros caracteres da data do servidor (nunca reinterpretada no fuso do navegador).
  const initialAuthorizedUntil = reboque?.authorizedUntil?.slice(0, 10) ?? "";
  const [authorizedUntil, setAuthorizedUntil] = useState(initialAuthorizedUntil);
  const [supplierId, setSupplierId] = useState(reboque?.supplierId ?? "");
  const [yardId, setYardId] = useState(reboque?.yardId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cadastro NOVO nasce completo: fornecedor, pátio e validade são obrigatórios (linha 14 da tabela do dono).
  function buildCreatePayload(): ReboqueCreatePayload {
    return {
      plate: plate.trim(),
      kind,
      isActive,
      authorizedUntil: authorizedUntil,
      supplierId: supplierId,
      yardId: yardId,
    };
  }

  // Edição manda SÓ o que a pessoa mudou: reenviar a validade, o fornecedor, o pátio ou `isActive` de uma tela
  // aberta há tempo desfaria o que outra pessoa gravou (a data nula tira a autorização; `isActive` reativaria).
  // O legado pode ter pátio nulo: vazio no formulário NÃO é "trocar para vazio", é "deixar como está".
  function buildChanges(): ReboqueUpdatePayload {
    const next = buildCreatePayload();
    const authorizationChanged = authorizedUntil !== initialAuthorizedUntil;
    const nextSupplierId = supplierId || null;
    const nextYardId = yardId || null;
    return {
      ...(next.plate !== reboque?.plate ? { plate: next.plate } : {}),
      ...(next.kind !== reboque?.kind ? { kind: next.kind } : {}),
      ...(next.isActive !== reboque?.isActive ? { isActive: next.isActive } : {}),
      ...(nextSupplierId !== (reboque?.supplierId ?? null) ? { supplierId: nextSupplierId } : {}),
      ...(nextYardId !== (reboque?.yardId ?? null) && nextYardId !== null ? { yardId: nextYardId } : {}),
      ...(authorizationChanged ? { authorizedUntil: next.authorizedUntil ? next.authorizedUntil : null } : {}),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!plate.trim() || !kind) {
      setError("Preencha a placa e o tipo do reboque.");
      return;
    }
    // Na edição, o que já estava informado não pode ser retirado (o antigo que nunca teve segue editável).
    if (isEdit && ((reboque?.supplierId && !supplierId) || (reboque?.yardId && !yardId))) {
      setError("O fornecedor e o pátio já informados não podem ser retirados. Escolha outro.");
      return;
    }
    // A regra de completude vale para o cadastro NOVO; a edição de um reboque legado pode ser parcial.
    if (!isEdit && (!supplierId || !yardId || !authorizedUntil)) {
      setError("Reboque novo precisa de fornecedor, pátio e validade (Autorizado até).");
      return;
    }

    setSaving(true);
    try {
      if (isEdit && reboque) {
        const changes = buildChanges();
        if (Object.keys(changes).length === 0) {
          onClose();
          return;
        }
        const updated = await updateReboque(context, reboque.id, changes);
        onSaved(updated ?? undefined);
      } else {
        const created = await createReboque(context, buildCreatePayload());
        onSaved(created ?? undefined);
      }
    } catch (cause) {
      setError(describeReboqueError(cause, "Não foi possível salvar o reboque."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal size="lg" open title={isEdit ? "Editar reboque" : "Novo reboque"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {error}
            </Alert>
          </div>
        ) : null}
        <div style={fields}>
          <Input id="reboque-plate" label="Placa *" value={plate} maxLength={12} autoComplete="off" onChange={(event) => setPlate(event.target.value)} />
          <Select id="reboque-kind" label="Tipo *" value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">Escolha o tipo</option>
            {PROVIDER_VEHICLE_KINDS.map((option) => (
              <option key={option} value={option}>
                {getProviderVehicleKindLabel(option)}
              </option>
            ))}
          </Select>
          <Input id="reboque-authorized-until" label="Autorizado até *" helper="Sem data, o reboque não pode retirar veículo." type="date" value={authorizedUntil} onChange={(event) => setAuthorizedUntil(event.target.value)} />
          <Select id="reboque-supplier" label="Fornecedor *" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
            <option value="">Escolha o fornecedor</option>
            {suppliers.items.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </Select>
          <Select id="reboque-yard" label="Pátio *" value={yardId} onChange={(event) => setYardId(event.target.value)}>
            <option value="">Escolha o pátio</option>
            {yards.items.map((yard) => (
              <option key={yard.id} value={yard.id}>
                {yard.name}
              </option>
            ))}
          </Select>
          <Checkbox label="Reboque ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
        </div>
        <div className="pat-ab-detail-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Registrar reboque"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}