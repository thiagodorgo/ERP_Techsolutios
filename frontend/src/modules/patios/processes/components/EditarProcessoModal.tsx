import type { CSSProperties, FormEvent } from "react";
import { useEffect, useState } from "react";

import { readAllPages } from "../../../../services/api/read-all-pages";
import { Alert, Button, Input, Select, Tabs } from "../../../../components/ui";
import { AddressFields, type AddressValue } from "../../../../components/patterns/AddressFields";
import { ApiError } from "../../../../services/api/client";
import { listVehicleTypesFromApi } from "../../../registry/vehicle-types/vehicle-types.service";
import { getEntryOptions, type EntryOption } from "../entry-options.service";
import { entryDateInputValue, entryDateToIso, REMOVAL_PARTY_MESSAGES } from "../processes.adapter";
import { updateProcess } from "../processes.service";
import type { ProcessDetail, ProcessesApiContext } from "../processes.types";
import { hiddenTowDriverToDecide, RemovalPartyFields, useRemovalPartyOptions } from "../removal-parties";
import type { RemovalPartyIds } from "../removal-parties";
import { ProcessFormModal } from "./NovoProcessoModal";

// B-CORRECAO-DEPOIS-DA-SAIDA — passagem encerrada: a pessoa sabe antes de salvar que a nova data não mexe na cobrança.
const RECORD_ONLY_START: Readonly<Partial<Record<ProcessDetail["status"], string>>> = {
  RELEASED: "Este veículo já saiu do pátio.",
  TRANSFERRED_OUT: "Este veículo já saiu do pátio.",
  RELEASED_BY_COURT: "Este veículo já saiu do pátio.",
  CLOSED: "Este veículo já saiu do pátio.",
  AUCTION_CLOSED: "Este veículo já foi vendido em leilão.",
  CANCELLED: "Este processo foi anulado.",
};

export function EditarProcessoModal({
  process,
  context,
  onClose,
  onSaved,
}: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const readsRegister = context.permissions?.includes("vehicle_types:read") === true;
  const canOpenProcess = context.permissions?.includes("impound:create") === true;
  const [section, setSection] = useState("main");
  const [vehicleTypes, setVehicleTypes] = useState<readonly EntryOption[]>([]);
  const [plate, setPlate] = useState(process.vehiclePlate ?? "");
  const [chassis, setChassis] = useState(process.vehicleChassis ?? "");
  const [renavam, setRenavam] = useState(process.vehicleRenavam ?? "");
  const [brand, setBrand] = useState(process.vehicleBrand ?? "");
  const [model, setModel] = useState(process.vehicleModel ?? "");
  const [color, setColor] = useState(process.vehicleColor ?? "");
  const [year, setYear] = useState(process.vehicleYear == null ? "" : String(process.vehicleYear));
  const [vehicleTypeId, setVehicleTypeId] = useState(process.vehicleTypeId ?? "");
  const [removalDocumentNumber, setRemovalDocumentNumber] = useState(process.removalDocumentNumber ?? "");
  const [driverName, setDriverName] = useState(process.driverName ?? "");
  const [ownerName, setOwnerName] = useState(process.ownerName ?? "");
  const [ownerAddress, setOwnerAddress] = useState<AddressValue>({
    postalCode: process.ownerAddress?.postalCode ?? "",
    street: process.ownerAddress?.street ?? "",
    number: process.ownerAddress?.number ?? "",
    complement: process.ownerAddress?.complement ?? "",
    neighborhood: process.ownerAddress?.neighborhood ?? "",
    city: process.ownerAddress?.city ?? "",
    state: process.ownerAddress?.state ?? "",
    ibge: process.ownerAddress?.ibge ?? "",
  });
  // Data E hora gravadas, no fuso de quem usa: quem corrige só o dia mantém a hora, e quem errou a hora a vê.
  const originalEntry = process.enteredAt ? entryDateInputValue(new Date(process.enteredAt)) : ""; // ENTRY_KEEPS_HOUR
  const canCorrectEntryDate = context.permissions?.includes("impound:correct_entry_date") ?? false;
  const [enteredAt, setEnteredAt] = useState(originalEntry);
  const [entryDateReason, setEntryDateReason] = useState("");
  const [caseNumber, setCaseNumber] = useState(process.authorityCaseNumber ?? "");
  const [incidentNumber, setIncidentNumber] = useState(process.incidentReportNumber ?? "");
  const [legalBasis, setLegalBasis] = useState(process.legalBasis ?? "");
  const parties = useRemovalPartyOptions(context, context.permissions ?? [], { credentials: true });
  const [savedParties] = useState<RemovalPartyIds>({ supplierId: process.supplierId ?? "", towDriverId: process.towDriverId ?? "", authorityCredentialId: process.authorityCredentialId ?? "" });
  const [partyIds, setPartyIds] = useState(savedParties);
  const [partyErrors, setPartyErrors] = useState<Partial<Record<keyof RemovalPartyIds, string>>>({});
  // O que a pessoa abriu: só vai ao servidor o que ela mudou em relação a isto.
  const [opened] = useState(process);
  const recordOnlyStart = RECORD_ONLY_START[process.status];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vehicleTypeError, setVehicleTypeError] = useState<string | null>(null);
  const [ownerNameError, setOwnerNameError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const show = (items: readonly EntryOption[]) => { if (active) setVehicleTypes(items); };
    if (readsRegister) void readAllPages((page) => listVehicleTypesFromApi(context, page)).then((data) => show(data.items));
    else if (canOpenProcess) void getEntryOptions(context).then((options) => show(options.vehicleTypes), () => undefined);
    return () => { active = false; };
  }, [context, readsRegister, canOpenProcess]);
  // O tipo gravado fica à vista mesmo fora da lista (inativo, ou cadastro que não veio).
  const typeChoices = opened.vehicleTypeId && !vehicleTypes.some((item) => item.id === opened.vehicleTypeId)
    ? [{ id: opened.vehicleTypeId, name: opened.vehicleTypeName ?? "Tipo gravado" }, ...vehicleTypes]
    : vehicleTypes;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (partyIds.towDriverId && hiddenTowDriverToDecide(partyIds, savedParties, parties)) {
      setPartyErrors({ towDriverId: "Decida o que fazer com o guincheiro gravado antes de salvar." });
      return;
    }
    setSaving(true);
    setError(null);
    setVehicleTypeError(null);
    setOwnerNameError(null);
    setPartyErrors({});
    try {
      const correctedEntry = enteredAt === originalEntry ? undefined : entryDateToIso(enteredAt);
      const typed = {
        vehiclePlate: plate.trim() || null,
        vehicleChassis: chassis.trim() || null,
        vehicleRenavam: renavam.trim() || null,
        vehicleBrand: brand.trim() || null,
        vehicleModel: model.trim() || null,
        vehicleColor: color.trim() || null,
        vehicleYear: year ? Number(year) : null,
        vehicleTypeId: vehicleTypeId || null,
        removalDocumentNumber: removalDocumentNumber.trim() || null,
        driverName: driverName.trim() || null,
        ownerName: ownerName.trim() || null,
        authorityCaseNumber: caseNumber.trim() || null,
        incidentReportNumber: incidentNumber.trim() || null,
        legalBasis: legalBasis.trim() || null,
        supplierId: partyIds.supplierId || null,
        towDriverId: partyIds.towDriverId || null,
        authorityCredentialId: partyIds.authorityCredentialId || null,
      };
      const changed = Object.fromEntries((Object.keys(typed) as Array<keyof typeof typed>)
        .filter((key) => typed[key] !== (opened[key] ?? null)).map((key) => [key, typed[key]]));
      const changedAddress = Object.fromEntries((Object.keys(ownerAddress) as Array<keyof AddressValue>)
        .filter((key) => ownerAddress[key] !== (opened.ownerAddress?.[key] ?? "")).map((key) => [key, ownerAddress[key]]));
      await updateProcess(context, opened.id, {
        ...changed,
        ownerAddress: changedAddress,
        enteredAt: correctedEntry,
        entryDateReason: correctedEntry ? (entryDateReason.trim() || null) : undefined,
      });
      onSaved();
    } catch (caught) {
      if (caught instanceof ApiError && caught.reason === "vehicle_type_required") setVehicleTypeError("Informe o tipo de veículo.");
      else if (caught instanceof ApiError && caught.field === "owner_name") setOwnerNameError("Informe o nome do proprietário.");
      else if (caught instanceof ApiError && caught.reason && REMOVAL_PARTY_MESSAGES[caught.reason]) {
        const field = (Object.keys(savedParties) as Array<keyof RemovalPartyIds>).find((key) => key === caught.field) ?? "supplierId";
        setPartyErrors({ [field]: REMOVAL_PARTY_MESSAGES[caught.reason] });
      }
      else if (caught instanceof ApiError && caught.status === 403) setError("Você não tem permissão para corrigir este processo.");
      else if (caught instanceof ApiError && caught.status === 409) setError("O processo precisa estar confirmado antes da correção.");
      else if (caught instanceof ApiError && caught.reason === "entry_correction_daily_unpostable") setError("A correção não foi salva: falta diária a lançar e não há tarifa vigente na nova data de entrada. Cadastre a tarifa e corrija de novo.");
      else setError(caught instanceof Error ? caught.message : "Não foi possível salvar a correção.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ProcessFormModal title="Corrigir dados do processo" onClose={onClose}>
      <form className="process-edit-form" onSubmit={submit} noValidate>
        <div className="process-form-sections">
          <Tabs tabs={[{ id: "main", label: "Dados do processo" }, { id: "address", label: "Endereço do proprietário" }]} active={section} onChange={setSection} />
          <div hidden={section !== "main"}>
        <div className="work-order-form-grid process-form-grid">
          <Input label="Placa" value={plate} maxLength={16} onChange={(event) => setPlate(event.target.value.toUpperCase())} />
          <div>
          <Select label="Tipo de veículo" value={vehicleTypeId} aria-invalid={vehicleTypeError ? true : undefined} onChange={(event) => { setVehicleTypeId(event.target.value); setVehicleTypeError(null); }}>
            {!opened.vehicleTypeId ? <option value="">Escolha o tipo</option> : null}
            {typeChoices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
          {vehicleTypeError ? <small className="form-error" role="alert">{vehicleTypeError}</small> : null}
          </div>
          <Input label="Chassi" value={chassis} maxLength={40} onChange={(event) => setChassis(event.target.value.toUpperCase())} />
          <Input label="RENAVAM" value={renavam} maxLength={40} onChange={(event) => setRenavam(event.target.value)} />
          <Input label="Fabricante" value={brand} maxLength={80} onChange={(event) => setBrand(event.target.value)} />
          <Input label="Modelo" value={model} maxLength={80} onChange={(event) => setModel(event.target.value)} />
          <Input label="Cor" className="ui-input process-short-input" value={color} maxLength={40} onChange={(event) => setColor(event.target.value)} />
          <Input label="Ano" className="ui-input process-short-input" type="number" min={1900} max={2200} value={year} onChange={(event) => setYear(event.target.value)} />
          <Input label="Documento de remoção" value={removalDocumentNumber} maxLength={80} onChange={(event) => setRemovalDocumentNumber(event.target.value)} />
          <RemovalPartyFields value={partyIds} saved={savedParties} options={parties} errors={partyErrors} onChange={(next) => { setPartyIds(next); setPartyErrors({}); }} />
          <Input label="Motorista" value={driverName} maxLength={160} onChange={(event) => setDriverName(event.target.value)} />
          <div>
          <Input label="Nome do proprietário" value={ownerName} maxLength={160} aria-invalid={ownerNameError ? true : undefined} onChange={(event) => { setOwnerName(event.target.value); setOwnerNameError(null); }} />
          {ownerNameError ? <small className="form-error" role="alert">{ownerNameError}</small> : null}
          </div>
          <Input label="Entrada no pátio" disabled={!canCorrectEntryDate} type="datetime-local" value={enteredAt} max={entryDateInputValue(new Date())} onChange={(event) => setEnteredAt(event.target.value)} helper="Corrigir a data ou a hora da entrada exige uma permissão específica do seu perfil." />
          <Input label="Motivo da correção da data" disabled={!canCorrectEntryDate} value={entryDateReason} maxLength={500} onChange={(event) => setEntryDateReason(event.target.value)} helper="Obrigatório quando a data ou a hora da entrada for alterada." />
          <Input label="Nº do procedimento" value={caseNumber} maxLength={80} onChange={(event) => setCaseNumber(event.target.value)} />
          <Input label="Nº do auto/BO" value={incidentNumber} maxLength={80} onChange={(event) => setIncidentNumber(event.target.value)} />
          <Input label="Fundamento legal" value={legalBasis} maxLength={240} onChange={(event) => setLegalBasis(event.target.value)} />
        </div>
          </div>
          <div hidden={section !== "address"}>
            <AddressFields value={ownerAddress} onChange={setOwnerAddress} context={context} />
          </div>
        </div>
        {recordOnlyStart ? (
          <Alert title="A correção não muda a cobrança" tone="info">{`${recordOnlyStart} A nova data fica só no registro: nada é cobrado nem devolvido.`}</Alert>
        ) : null}
        {/* Junto do botão: no alto, a recusa ficava fora da tela para quem acabou de salvar. */}
        {error ? <Alert title="Não foi possível salvar" tone="danger">{error}</Alert> : null}
        <footer className="process-form-actions ondas-editarprocessomodal-1" >
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar correção"}</Button>
        </footer>
      </form>
    </ProcessFormModal>
  );
}

export default EditarProcessoModal;
