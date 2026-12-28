import { useState, type CSSProperties, type FormEvent } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import type { TowDriverEquipment } from "../equipment";
import { equipmentLabel } from "../equipment";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { describeGuincheiroError } from "../guincheiros.adapter";
import { createGuincheiro, updateGuincheiro } from "../guincheiros.service";
import type { GuincheiroCreatePayload, GuincheiroItem, GuincheiroUpdatePayload, GuincheirosApiContext } from "../guincheiros.types";

// Pop-up em PAISAGEM (D-POPUP-PAISAGEM): centralizado, campos em colunas, rodapé sempre à vista.
// O guincheiro exige nome, fornecedor e PÁTIO (o servidor recusa 422 `tow_driver_incomplete` sem um deles).
const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "start" };

// Fornecedor e pátio são SELECTs populados pelas listagens irmãs (read). Mesma janela da tela: o backend recebe só o `limit`.
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

type Props = {
  readonly guincheiro: GuincheiroItem | null;
  readonly context: GuincheirosApiContext;
  /** Equipamentos dos fornecedores; `denied` = o perfil não consulta e o campo não aparece. */
  readonly equipment: TowDriverEquipment;
  readonly onClose: () => void;
  readonly onSaved: (saved?: GuincheiroItem) => void;
};

export function GuincheiroFormModal({ guincheiro, context, equipment, onClose, onSaved }: Props) {
  const isEdit = Boolean(guincheiro);
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS);
  const yards = useYards(STABLE_YARD_FILTERS);

  const [fullName, setFullName] = useState(guincheiro?.fullName ?? "");
  const [supplierId, setSupplierId] = useState(guincheiro?.supplierId ?? "");
  const [yardId, setYardId] = useState(guincheiro?.yardId ?? "");
  const [usualVehicleId, setUsualVehicleId] = useState(guincheiro?.usualVehicleId ?? "");
  const [isActive, setIsActive] = useState<boolean>(guincheiro?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savedVehicleId = guincheiro?.usualVehicleId ?? "";
  const supplierVehicles = supplierId && equipment.status === "ready"
    ? equipment.data.items.filter((vehicle) => vehicle.supplierId === supplierId && (vehicle.isActive || vehicle.id === savedVehicleId))
    : [];
  const savedVehicle = equipment.status === "ready" ? equipment.data.items.find((vehicle) => vehicle.id === savedVehicleId) : undefined;
  // O servidor não retira o equipamento usual, só troca: a tela diz o que continua gravado, sem prometer o contrário.
  const keepsOtherSupplierVehicle = Boolean(savedVehicle && supplierId && savedVehicle.supplierId !== supplierId && !usualVehicleId);

  function chooseSupplier(next: string) {
    setSupplierId(next);
    setUsualVehicleId(next === (guincheiro?.supplierId ?? "") ? savedVehicleId : "");
  }

  function buildPayload(): GuincheiroCreatePayload {
    return {
      fullName: fullName.trim(),
      supplierId: supplierId ? supplierId : "",
      yardId: yardId ? yardId : "",
      isActive,
      ...(usualVehicleId ? { usualVehicleId } : {}),
    };
  }

  // Edição manda SÓ o que mudou: reenviar fornecedor/pátio/situação de uma tela aberta há tempo desfaria o que outro gravou.
  function buildChanges(): GuincheiroUpdatePayload {
    const next = buildPayload();
    return {
      ...(next.fullName !== (guincheiro?.fullName ?? "") ? { fullName: next.fullName } : {}),
      ...(next.supplierId !== (guincheiro?.supplierId ?? "") ? { supplierId: next.supplierId } : {}),
      ...(next.yardId !== (guincheiro?.yardId ?? "") ? { yardId: next.yardId } : {}),
      ...(next.isActive !== (guincheiro?.isActive ?? true) ? { isActive: next.isActive } : {}),
      ...(next.usualVehicleId && next.usualVehicleId !== savedVehicleId ? { usualVehicleId: next.usualVehicleId } : {}),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!fullName.trim() || !supplierId || !yardId) {
      setError("Preencha o nome, o fornecedor e o pátio do guincheiro.");
      return;
    }

    setSaving(true);
    try {
      if (isEdit && guincheiro) {
        const changes = buildChanges();
        if (Object.keys(changes).length === 0) {
          onClose();
          return;
        }
        const updated = await updateGuincheiro(context, guincheiro.id, changes);
        onSaved(updated ?? undefined);
      } else {
        const created = await createGuincheiro(context, buildPayload());
        onSaved(created ?? undefined);
      }
    } catch (cause) {
      setError(describeGuincheiroError(cause, "Não foi possível salvar o guincheiro."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal size="lg" open title={isEdit ? "Editar guincheiro" : "Novo guincheiro"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {error}
            </Alert>
          </div>
        ) : null}
        {suppliers.error || yards.error ? (
          <div role="alert">
            <Alert title="Não foi possível carregar as opções" tone="danger">
              {suppliers.error ? "A lista de fornecedores não carregou. " : ""}
              {yards.error ? "A lista de pátios não carregou. " : ""}
              Feche e abra de novo para tentar.
            </Alert>
          </div>
        ) : null}
        <div style={fields}>
          <Input id="guincheiro-full-name" label="Nome do guincheiro *" value={fullName} autoComplete="off" onChange={(event) => setFullName(event.target.value)} />
          <Select id="guincheiro-supplier" label="Fornecedor *" value={supplierId} onChange={(event) => chooseSupplier(event.target.value)}>
            <option value="">Escolha o fornecedor</option>
            {suppliers.items.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </Select>
          <Select id="guincheiro-yard" label="Pátio *" value={yardId} onChange={(event) => setYardId(event.target.value)}>
            <option value="">Escolha o pátio</option>
            {yards.items.map((yard) => (
              <option key={yard.id} value={yard.id}>
                {yard.name}
              </option>
            ))}
          </Select>
          {equipment.status === "loading" ? (
            <Select id="guincheiro-vehicle" label="Equipamento usual" disabled><option>Carregando…</option></Select>
          ) : null}
          {equipment.status === "unavailable" ? (
            <div>
              <Select id="guincheiro-vehicle" label="Equipamento usual" disabled><option>Lista indisponível</option></Select>
              <Button type="button" variant="ghost" onClick={equipment.retry}>Tentar de novo</Button>
            </div>
          ) : null}
          {equipment.status === "ready" ? (
            <Select id="guincheiro-vehicle" label="Equipamento usual" value={usualVehicleId} disabled={!supplierId} onChange={(event) => setUsualVehicleId(event.target.value)}>
              {savedVehicleId && usualVehicleId && supplierVehicles.some((vehicle) => vehicle.id === savedVehicleId) ? null : (
                <option value="">{!supplierId ? "Escolha antes o fornecedor" : supplierVehicles.length === 0 ? "Nenhum deste fornecedor" : keepsOtherSupplierVehicle ? "Escolha o equipamento" : "Sem equipamento usual"}</option>
              )}
              {supplierVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{equipmentLabel(vehicle)}</option>)}
            </Select>
          ) : null}
          <Checkbox label="Guincheiro ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
        </div>
        {keepsOtherSupplierVehicle && savedVehicle ? (
          <p role="note" className="pat-ab-detail-note">O equipamento gravado é de outro fornecedor ({savedVehicle.plate}) e continua ligado até você escolher um deste.</p>
        ) : null}
        <div className="pat-ab-detail-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Registrar guincheiro"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}