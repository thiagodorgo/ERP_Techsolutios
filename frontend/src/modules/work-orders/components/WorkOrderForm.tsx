import { Plus } from "lucide-react";
import { type CSSProperties, type FormEvent, type ReactNode, useState } from "react";

import { AddressSuggestInput } from "../../../components/patterns/AddressSuggestInput";
import { CepField, useCepFill } from "../../../components/patterns/CepField";
import { ChoiceField } from "../../../components/patterns/ChoiceField";
import { Alert, Button, Card, Input, Select, Skeleton } from "../../../components/ui";
import { CustomerFormModal } from "../../registry/customers/components/CustomerFormModal";
import { ServiceFormModal } from "../../registry/service-catalog/components/ServiceFormModal";
import { TeamFormModal } from "../../registry/teams/components/TeamFormModal";
import { VehicleFormModal } from "../../registry/vehicles/components/VehicleFormModal";
import { usePermissions } from "../../../providers/PermissionProvider";
import { buildRegistryLinksPayload, buildServiceDetails, getWorkOrderPriorityLabel, toApiDateTime, validateWorkOrderForm, WORK_ORDER_YARD_REQUIRED_MESSAGE } from "../work-orders.adapter";
import { useRegistryLinkOptions } from "../useRegistryLinkOptions";
import { useWorkOrderYardOptions, type WorkOrderYardChoice } from "../useWorkOrderYardOptions";
import type { VehicleOption } from "../vehicle-options.service";
import { resolveIsVehicle, VEHICLE_ANSWER_REQUIRED, VEHICLE_OPTIONS, VEHICLE_QUESTION, vehicleFormError, type VehicleAnswer } from "../work-order-vehicle";
import type { CreateWorkOrderOutcome } from "../work-orders-create.handlers";
import { WORK_ORDER_PRIORITIES, type WorkOrderCreatePayload } from "../work-orders.types";

const VEHICLE_TEXT = {
  loading: "Carregando viaturas…",
  empty: "Nenhuma viatura cadastrada.",
  noMatch: "Nenhuma viatura encontrada com essa placa.",
  error: "Não foi possível carregar as viaturas. Tente de novo.",
  denied: "Seu perfil não permite escolher viatura.",
  retry: "Tentar de novo",
  search: "Buscar viatura pela placa",
  partial: (shown: number, total: number) => `Mostrando ${shown} de ${total}. Digite a placa.`,
};

const SERVICE_TEXT = {
  loading: "Carregando serviços…",
  empty: "Nenhum serviço cadastrado.",
  error: "Não foi possível carregar os serviços. Tente de novo.",
  denied: "Seu perfil não permite escolher serviço.",
  retry: "Tentar de novo",
};

type FormState = {
  readonly title: string;
  readonly description: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly requestSource: "" | NonNullable<WorkOrderCreatePayload["requestSource"]>;
  readonly requestSourceDescription: string;
  readonly requesterPhone: string;
  readonly serviceAddress: string;
  readonly serviceCity: string;
  readonly serviceState: string;
  readonly serviceZipCode: string;
  readonly serviceLatitude: string;
  readonly serviceLongitude: string;
  readonly priority: WorkOrderCreatePayload["priority"];
  readonly scheduledFor: string;
  readonly customerId: string;
  readonly vehicleId: string;
  readonly teamId: string;
  readonly serviceCatalogId: string;
  /** Resposta à pergunta de serviço de veículo; vazia quando o cadastro já diz ou ninguém respondeu. */
  readonly vehicleAnswer: VehicleAnswer;
  // Ω3F-2b — destino (#24, revelado quando o tipo exige) + campos dinâmicos por tipo (#23).
  readonly destinationAddress: string;
  readonly destinationCity: string;
  readonly destinationState: string;
  readonly destinationZipCode: string;
  readonly destinationLatitude: string;
  readonly destinationLongitude: string;
  readonly detailPlate: string;
  readonly detailVehicle: string;
  readonly detailColor: string;
  readonly detailAccessCode: string;
  readonly detailObject: string;
  readonly detailDescription: string;
};

// B2: cadastro rápido — qual modal de cadastro está aberto a partir da OS (null = nenhum).
type QuickCreateKind = "customer" | "vehicle" | "team" | "service" | null;

const initialState: FormState = {
  title: "",
  description: "",
  customerName: "",
  customerPhone: "",
  requestSource: "",
  requestSourceDescription: "",
  requesterPhone: "",
  serviceAddress: "",
  serviceCity: "",
  serviceState: "",
  serviceZipCode: "",
  serviceLatitude: "",
  serviceLongitude: "",
  priority: "medium",
  scheduledFor: "",
  customerId: "",
  vehicleId: "",
  teamId: "",
  serviceCatalogId: "",
  vehicleAnswer: "",
  destinationAddress: "",
  destinationCity: "",
  destinationState: "",
  destinationZipCode: "",
  destinationLatitude: "",
  destinationLongitude: "",
  detailPlate: "",
  detailVehicle: "",
  detailColor: "",
  detailAccessCode: "",
  detailObject: "",
  detailDescription: "",
};

// Seletor de vínculo + botão "+ Novo" (cadastro rápido). O rótulo visível é "+ Novo";
// o aria-label descreve a ação completa para leitores de tela (B2 / a11y).
function QuickCreateField({ children, ariaLabel, onNew, canCreate }: { readonly children: ReactNode; readonly ariaLabel: string; readonly onNew: () => void; readonly canCreate: boolean }) {
  return (
    <div className="ondas-workorderform-1" >
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      {canCreate ? (
        <Button type="button" variant="secondary" size="sm" aria-label={ariaLabel} onClick={onNew}>
          <Plus size={16} aria-hidden /> Novo
        </Button>
      ) : null}
    </div>
  );
}

// B-SAN3-26 (item 53; decisão B do dono, `D-PORTAO-5-RECOMENDACOES-1111`; emenda E-04 do dev) — a placa do veículo
// atendido é o que o guincheiro confirma ao chegar ao local ("No local"), e o servidor recusa a chegada pelo app quando
// a OS não tem placa. O campo aparece para todo tipo que atende veículo: socorro (no cartão dele), reboque, outro,
// "Sem tipo definido" e OS sem serviço. Só o residencial, isento sem placa (P1 do dono), não tem o campo.
export function showsVehiclePlateField(serviceType: string | null): boolean {
  return serviceType !== "residencial";
}

/**
 * O campo "Pátio responsável *" das três portas que criam OS (Nova OS, duplicar, aprovar orçamento). Tela-modelo: o campo
 * "Pátio *" de `NovoProcessoModal.tsx`; só componentes da biblioteca. Um pátio: preenchido e só leitura. Vários: a pessoa
 * escolhe, nada marcado. Nenhum e falha: o campo diz o que fazer, e quem o usa desliga o envio (`yard.canSubmit`).
 */
export function WorkOrderYardField({ yard, id, error }: { readonly yard: WorkOrderYardChoice; readonly id: string; readonly error?: string | null }) {
  const label = "Pátio responsável *";
  const helper = "O pátio que atende esta OS, mesmo quando o veículo não entra nele.";
  const single = yard.status === "ready" && yard.yards.length === 1;
  const empty = yard.status === "ready" && yard.yards.length === 0;
  const helperId = `${id}-ajuda`;
  const errorId = `${id}-erro`;

  if (single) return <Input id={id} label={label} value={yard.yards[0].name} readOnly aria-required helper={`É o único pátio liberado para você. ${helper}`} />;

  return (
    <div className="ui-field">
      <Select
        id={id}
        label={label}
        value={yard.yardId}
        disabled={yard.status !== "ready" || empty}
        aria-required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${errorId} ${helperId}` : helperId}
        onChange={(event) => yard.select(event.target.value)}
      >
        <option value="">
          {yard.status === "loading" ? "Carregando pátios…" : yard.status !== "ready" ? "Pátios não carregados" : empty ? "Nenhum pátio liberado" : "Escolha o pátio"}
        </option>
        {yard.yards.map((option) => (
          <option key={option.id} value={option.id}>{option.name}</option>
        ))}
      </Select>
      {error ? <small id={errorId} className="form-error" role="alert" style={{ color: "var(--color-status-danger)" }}>{error}</small> : null}
      <small id={helperId}>{helper}</small>
      {empty ? (
        <div role="alert">
          <Alert title="Você ainda não tem pátio liberado." tone="warning">Peça ao administrador.</Alert>
        </div>
      ) : null}
      {yard.status === "forbidden" ? (
        <div role="alert">
          <Alert title="O seu acesso não permite escolher o pátio." tone="warning">Peça ao administrador.</Alert>
        </div>
      ) : null}
      {yard.status === "error" ? (
        <div role="alert">
          <Alert title="Não foi possível carregar os pátios." tone="danger">
            <Button type="button" variant="secondary" size="sm" onClick={yard.reload}>Tentar de novo</Button>
          </Alert>
        </div>
      ) : null}
    </div>
  );
}

type ServiceDetailsFields = Pick<
  FormState,
  "detailPlate" | "detailVehicle" | "detailColor" | "detailAccessCode" | "detailObject" | "detailDescription"
>;

// Campos dinâmicos por tipo (#23): só as chaves do tipo selecionado (o `buildServiceDetails` tira os vazios).
export function serviceDetailsInputFor(serviceType: string | null, fields: ServiceDetailsFields, opensCustody = false): Record<string, string> {
  if (opensCustody && serviceType === "residencial") {
    return { plate: fields.detailPlate, vehicle: fields.detailVehicle, color: fields.detailColor, access_code: fields.detailAccessCode, object: fields.detailObject, description: fields.detailDescription };
  }
  if (opensCustody) return { plate: fields.detailPlate, vehicle: fields.detailVehicle, color: fields.detailColor };
  if (serviceType === "socorro" || serviceType === "reboque") {
    return { plate: fields.detailPlate, vehicle: fields.detailVehicle, color: fields.detailColor };
  }
  if (serviceType === "residencial") {
    return { access_code: fields.detailAccessCode, object: fields.detailObject, description: fields.detailDescription };
  }
  return showsVehiclePlateField(serviceType) ? { plate: fields.detailPlate } : {};
}

export function WorkOrderForm({
  saving,
  onCancel,
  onSubmit,
}: {
  readonly saving?: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (payload: WorkOrderCreatePayload) => Promise<CreateWorkOrderOutcome | void>;
}) {
  const cepFill = useCepFill();
  const [state, setState] = useState<FormState>(initialState);
  const [errors, setErrors] = useState<string[]>([]);
  const [quickCreate, setQuickCreate] = useState<QuickCreateKind>(null);
  const { customers, vehicles, vehiclesTotal, vehiclesStatus, searchVehicles, teams, services, servicesStatus, reloadServices, users, context, addOption } = useRegistryLinkOptions();
  const [vehicleSearch, setVehicleSearch] = useState("");
  // A viatura escolhida continua no seletor mesmo quando a busca seguinte não a traz.
  const [pickedVehicle, setPickedVehicle] = useState<VehicleOption | null>(null);
  const vehicleOptions =
    pickedVehicle && pickedVehicle.id === state.vehicleId && !vehicles.some((vehicle) => vehicle.id === pickedVehicle.id)
      ? [pickedVehicle, ...vehicles]
      : vehicles;
  const showVehicleSearch = vehicleSearch !== "" || vehiclesTotal > vehicles.length;
  const { can } = usePermissions();
  const yard = useWorkOrderYardOptions(context);
  const [yardError, setYardError] = useState<string | null>(null);

  const selectedCustomer = state.customerId ? customers.find((customer) => customer.id === state.customerId) : undefined;
  const customerLinked = Boolean(state.customerId);
  // Ω3F-2b — o tipo do serviço selecionado dirige a revelação: card Destino (requires_destination)
  // e campos dinâmicos por tipo (socorro/residencial). Backend é a autoridade (422); a UI só molda.
  const selectedService = state.serviceCatalogId ? services.find((service) => service.id === state.serviceCatalogId) : undefined;
  const requiresDestination = selectedService?.requiresDestination ?? false;
  const serviceType = selectedService?.serviceType ?? null;
  const opensCustody = selectedService?.opensCustody ?? false;
  // O cadastro do serviço manda; sem resposta dele (ou sem serviço), a tela pergunta.
  const declaredVehicle = selectedService?.isVehicleService ?? null;
  const isVehicle = resolveIsVehicle(declaredVehicle, state.vehicleAnswer);
  const requiresVehicle = isVehicle !== false && (serviceType === "reboque" || opensCustody || !serviceType);
  const showsPlateCard = isVehicle === true || (isVehicle !== false && (showsVehiclePlateField(serviceType) || (opensCustody && serviceType === "residencial")));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors = validateWorkOrderForm({ ...state, requiresDestination });
    if (!state.requestSource) nextErrors.push("Informe a origem do chamado.");
    if ((state.requestSource === "whatsapp" || state.requestSource === "telefone") && !state.requesterPhone.trim()) nextErrors.push("Informe o telefone de quem pediu.");
    if (state.requestSource === "outro" && !state.requestSourceDescription.trim()) nextErrors.push("Descreva a origem do chamado.");
    if (requiresVehicle && ((!customerLinked && !state.customerName.trim()) || !state.detailPlate.trim() || !state.detailVehicle.trim() || !state.detailColor.trim())) nextErrors.push("Informe proprietário, placa, modelo e cor.");
    const vehicleError = vehicleFormError(isVehicle, state.detailPlate);
    if (vehicleError && (isVehicle === undefined || !requiresVehicle)) nextErrors.push(vehicleError);
    const missingYard = yard.yardId ? null : WORK_ORDER_YARD_REQUIRED_MESSAGE;
    setYardError(missingYard);
    if (missingYard) nextErrors.unshift(missingYard); // OS-PATIO-CRIA:tela
    setErrors(nextErrors);
    if (nextErrors.length > 0) return;

    // Campos dinâmicos por tipo (#23): só as chaves do tipo selecionado, só valores preenchidos.
    const fields = serviceDetailsInputFor(serviceType, state, requiresVehicle);
    if (isVehicle === false) delete fields.plate;
    if (isVehicle) fields.plate = state.detailPlate;
    const filled = buildServiceDetails(fields);
    const serviceDetails = declaredVehicle === null && isVehicle !== undefined ? { ...filled, is_vehicle: isVehicle } : filled;

    const outcome = await onSubmit({
      yard_id: yard.yardId || undefined,
      title: state.title.trim(),
      description: state.description.trim() || undefined,
      requestSource: state.requestSource || undefined,
      requestSourceDescription: state.requestSource === "outro" ? state.requestSourceDescription.trim() : undefined,
      requesterPhone: state.requesterPhone.trim() || undefined,
      // Com cliente vinculado, o backend deriva o snapshot (nome/documento/telefone).
      // Sem vínculo, os campos livres seguem valendo como antes.
      customerName: customerLinked ? undefined : state.customerName.trim() || undefined,
      customerPhone: customerLinked ? undefined : state.customerPhone.trim() || undefined,
      serviceAddress: state.serviceAddress.trim() || undefined,
      serviceCity: state.serviceCity.trim() || undefined,
      serviceState: state.serviceState.trim() || undefined,
      serviceZipCode: state.serviceZipCode.trim() || undefined,
      serviceLatitude: state.serviceLatitude ? Number(state.serviceLatitude) : null,
      serviceLongitude: state.serviceLongitude ? Number(state.serviceLongitude) : null,
      // Destino só quando o tipo exige (reboque) — campos vazios não vão ao payload.
      destinationAddress: requiresDestination ? state.destinationAddress.trim() || undefined : undefined,
      destinationCity: requiresDestination ? state.destinationCity.trim() || undefined : undefined,
      destinationState: requiresDestination ? state.destinationState.trim() || undefined : undefined,
      destinationZipCode: requiresDestination ? state.destinationZipCode.trim() || undefined : undefined,
      destinationLatitude: requiresDestination && state.destinationLatitude ? Number(state.destinationLatitude) : undefined,
      destinationLongitude: requiresDestination && state.destinationLongitude ? Number(state.destinationLongitude) : undefined,
      service_details: serviceDetails,
      priority: state.priority,
      scheduledFor: toApiDateTime(state.scheduledFor),
      ...buildRegistryLinksPayload({
        customerId: state.customerId,
        vehicleId: state.vehicleId,
        teamId: state.teamId,
        serviceCatalogId: state.serviceCatalogId,
      }),
    });
    if (outcome?.reloadYards) yard.reload();
  }

  return (
    <>
      <form className="page-stack" onSubmit={submit}>
        {errors.length ? (
          <Alert title="Revise os campos obrigatórios" tone="warning">
            {errors.join(" ")}
          </Alert>
        ) : null}
        <section className="work-order-form-grid">
          <Card title="Identificação">
            <div className="form-section">
              <WorkOrderYardField yard={yard} id="work-order-yard" error={yard.yardId ? null : yardError} />
              <Input label="Título" value={state.title} onChange={(event) => setState({ ...state, title: event.target.value })} />
              <label className="ui-field">
                <span>Descrição</span>
                <textarea value={state.description} onChange={(event) => setState({ ...state, description: event.target.value })} />
              </label>
              <Select label="Prioridade" value={state.priority} onChange={(event) => setState({ ...state, priority: event.target.value as WorkOrderCreatePayload["priority"] })}>
                {WORK_ORDER_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>{getWorkOrderPriorityLabel(priority)}</option>
                ))}
              </Select>
            </div>
          </Card>
          <Card title="Vínculos de cadastro">
            <div className="form-section">
              <QuickCreateField ariaLabel="Cadastrar novo cliente" onNew={() => setQuickCreate("customer")} canCreate={can("customers:create")}>
                <Select
                  label="Cliente"
                  value={state.customerId}
                  onChange={(event) => setState({ ...state, customerId: event.target.value })}
                >
                  <option value="">Sem cliente vinculado</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>{customer.name}</option>
                  ))}
                </Select>
              </QuickCreateField>
              {showVehicleSearch ? (
                <Input
                  label={VEHICLE_TEXT.search}
                  value={vehicleSearch}
                  maxLength={10}
                  autoComplete="off"
                  onChange={(event) => {
                    setVehicleSearch(event.target.value);
                    void searchVehicles(event.target.value);
                  }}
                  // Enter na busca não pode criar a OS.
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.preventDefault();
                  }}
                />
              ) : null}
              <QuickCreateField
                ariaLabel="Cadastrar nova viatura"
                onNew={() => setQuickCreate("vehicle")}
                canCreate={can("vehicles:create") && can("vehicles:read") && can("screen:registry.vehicles")}
              >
                <Select
                  label="Viatura"
                  value={state.vehicleId}
                  onChange={(event) => {
                    setState({ ...state, vehicleId: event.target.value });
                    setPickedVehicle(vehicleOptions.find((vehicle) => vehicle.id === event.target.value) ?? null);
                  }}
                >
                  <option value="">Sem viatura</option>
                  {vehicleOptions.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>{`${vehicle.plate} - ${vehicle.model}`}</option>
                  ))}
                </Select>
              </QuickCreateField>
              {vehiclesStatus === "loading" ? <div role="status"><Skeleton lines={1} /><small>{VEHICLE_TEXT.loading}</small></div> : null}
              {vehiclesStatus === "denied" ? <small role="status">{VEHICLE_TEXT.denied}</small> : null}
              {vehiclesStatus === "error" ? (
                <div role="alert">
                  <small className="form-error">{VEHICLE_TEXT.error}</small>{" "}
                  <Button type="button" variant="secondary" size="sm" onClick={() => void searchVehicles(vehicleSearch)}>
                    {VEHICLE_TEXT.retry}
                  </Button>
                </div>
              ) : null}
              {vehiclesStatus === "ready" && vehicles.length === 0 ? (
                <small role="status">{vehicleSearch ? VEHICLE_TEXT.noMatch : VEHICLE_TEXT.empty}</small>
              ) : null}
              {vehiclesStatus === "ready" && vehiclesTotal > vehicles.length ? (
                <small role="status">{VEHICLE_TEXT.partial(vehicles.length, vehiclesTotal)}</small>
              ) : null}
              <QuickCreateField ariaLabel="Cadastrar nova equipe" onNew={() => setQuickCreate("team")} canCreate={can("teams:create")}>
                <Select
                  label="Equipe"
                  value={state.teamId}
                  onChange={(event) => setState({ ...state, teamId: event.target.value })}
                >
                  <option value="">Sem equipe</option>
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>{team.name}</option>
                  ))}
                </Select>
              </QuickCreateField>
              <QuickCreateField ariaLabel="Cadastrar novo serviço" onNew={() => setQuickCreate("service")} canCreate={can("service_catalog:create")}>
                <Select
                  label="Serviço"
                  value={state.serviceCatalogId}
                  onChange={(event) => setState({ ...state, serviceCatalogId: event.target.value, vehicleAnswer: "" })}
                >
                  <option value="">Sem serviço</option>
                  {services.map((service) => (
                    <option key={service.id} value={service.id}>{service.name}</option>
                  ))}
                </Select>
              </QuickCreateField>
              {servicesStatus === "loading" ? <div role="status"><Skeleton lines={1} /><small>{SERVICE_TEXT.loading}</small></div> : null}
              {servicesStatus === "denied" ? <small role="status">{SERVICE_TEXT.denied}</small> : null}
              {servicesStatus === "error" ? (
                <div role="alert">
                  <small className="form-error">{SERVICE_TEXT.error}</small>{" "}
                  <Button type="button" variant="secondary" size="sm" onClick={() => void reloadServices()}>
                    {SERVICE_TEXT.retry}
                  </Button>
                </div>
              ) : null}
              {servicesStatus === "ready" && services.length === 0 ? <small role="status">{SERVICE_TEXT.empty}</small> : null}
              {declaredVehicle === null ? (
                <ChoiceField
                  id="work-order-is-vehicle"
                  legend={VEHICLE_QUESTION}
                  name="work-order-is-vehicle"
                  value={state.vehicleAnswer}
                  options={VEHICLE_OPTIONS}
                  onChange={(value) => setState({ ...state, vehicleAnswer: value as VehicleAnswer })}
                  error={errors.includes(VEHICLE_ANSWER_REQUIRED) && state.vehicleAnswer === "" ? VEHICLE_ANSWER_REQUIRED : undefined}
                />
              ) : null}
            </div>
          </Card>
          <Card title="Cliente">
            <div className="form-section">
              {customerLinked ? (
                <>
                  <Input label="Nome do cliente" value={selectedCustomer?.name ?? ""} readOnly helper="Copiado do cadastro ao salvar." />
                  <Input label="Documento" value={selectedCustomer?.document ?? ""} placeholder="Não informado" readOnly helper="Copiado do cadastro ao salvar." />
                  <Input label="Telefone do cliente" value={selectedCustomer?.phone ?? ""} placeholder="Não informado" readOnly helper="Copiado do cadastro ao salvar." />
                </>
              ) : (
                <>
                  <Input label="Nome do cliente" value={state.customerName} onChange={(event) => setState({ ...state, customerName: event.target.value })} />
                  <Input label="Telefone do cliente" value={state.customerPhone} onChange={(event) => setState({ ...state, customerPhone: event.target.value })} inputMode="tel" />
                </>
              )}
            </div>
          </Card>
          <Card title="Origem do chamado">
            <div className="form-section">
              <Select label="Origem do chamado" value={state.requestSource} onChange={(event) => setState({ ...state, requestSource: event.target.value as FormState["requestSource"] })}>
                <option value="">Selecione</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="telefone">Telefone</option>
                <option value="presencial">Presencial</option>
                <option value="portal_autoridade">Portal da autoridade</option>
                <option value="outro">Outro</option>
              </Select>
              {state.requestSource === "outro" ? <Input label="Descreva a origem" value={state.requestSourceDescription} onChange={(event) => setState({ ...state, requestSourceDescription: event.target.value })} /> : null}
              <Input label="Telefone de quem pediu" value={state.requesterPhone} onChange={(event) => setState({ ...state, requesterPhone: event.target.value })} inputMode="tel" />
            </div>
          </Card>
          <Card title="Origem do atendimento">
            <div className="form-section">
              <AddressSuggestInput suggest={can("geographic:read")} context={context} label="Endereço de origem" value={state.serviceAddress} onChange={(next) => setState((current) => ({ ...current, serviceAddress: next }))} />
              <Input label="Cidade" value={state.serviceCity} onChange={(event) => setState({ ...state, serviceCity: event.target.value })} />
              <Input label="Estado" value={state.serviceState} onChange={(event) => setState({ ...state, serviceState: event.target.value })} maxLength={2} />
              <CepField
                context={context}
                value={state.serviceZipCode}
                onValueChange={(next) => setState((current) => ({ ...current, serviceZipCode: next }))}
                line={{ value: state.serviceAddress, onChange: (next) => setState((current) => ({ ...current, serviceAddress: next })) }}
                onFound={(found) => setState((current) => ({ ...current, serviceCity: cepFill("serviceCity", current.serviceCity, found.cidade), serviceState: cepFill("serviceState", current.serviceState, found.uf) }))}
              />
              <Input label="Latitude" value={state.serviceLatitude} onChange={(event) => setState({ ...state, serviceLatitude: event.target.value })} inputMode="decimal" />
              <Input label="Longitude" value={state.serviceLongitude} onChange={(event) => setState({ ...state, serviceLongitude: event.target.value })} inputMode="decimal" />
              <Input label="Agendada para" type="datetime-local" value={state.scheduledFor} onChange={(event) => setState({ ...state, scheduledFor: event.target.value })} />
            </div>
          </Card>
          {/* Ω3F-2b (#24) — destino revelado só quando o tipo do serviço exige (ex.: reboque). */}
          {requiresDestination ? (
            <Card title="Destino do reboque">
              <div className="form-section">
                <AddressSuggestInput suggest={can("geographic:read")} context={context} label="Endereço de destino" value={state.destinationAddress} onChange={(next) => setState((current) => ({ ...current, destinationAddress: next }))} />
                <Input label="Cidade" value={state.destinationCity} onChange={(event) => setState({ ...state, destinationCity: event.target.value })} />
                <Input label="Estado" value={state.destinationState} onChange={(event) => setState({ ...state, destinationState: event.target.value })} maxLength={2} />
                <CepField
                  context={context}
                  value={state.destinationZipCode}
                  onValueChange={(next) => setState((current) => ({ ...current, destinationZipCode: next }))}
                  line={{ value: state.destinationAddress, onChange: (next) => setState((current) => ({ ...current, destinationAddress: next })) }}
                  onFound={(found) => setState((current) => ({ ...current, destinationCity: cepFill("destinationCity", current.destinationCity, found.cidade), destinationState: cepFill("destinationState", current.destinationState, found.uf) }))}
                />
                <Input label="Latitude" value={state.destinationLatitude} onChange={(event) => setState({ ...state, destinationLatitude: event.target.value })} inputMode="decimal" />
                <Input label="Longitude" value={state.destinationLongitude} onChange={(event) => setState({ ...state, destinationLongitude: event.target.value })} inputMode="decimal" />
              </div>
            </Card>
          ) : null}
          {/* Ω3F-2b (#23) — campos dinâmicos revelados pelo tipo do serviço selecionado. */}
          {serviceType === "socorro" ? (
            <Card title="Detalhes do socorro">
              <div className="form-section">
                {isVehicle === false ? null : <Input label={isVehicle ? "Placa do veículo *" : "Placa do veículo"} aria-required={isVehicle || undefined} value={state.detailPlate} onChange={(event) => setState({ ...state, detailPlate: event.target.value })} maxLength={10} />}
                <Input label="Veículo" value={state.detailVehicle} onChange={(event) => setState({ ...state, detailVehicle: event.target.value })} />
                <Input label="Cor" value={state.detailColor} onChange={(event) => setState({ ...state, detailColor: event.target.value })} maxLength={30} />
              </div>
            </Card>
          ) : null}
          {/* B-SAN3-26 — a placa do veículo atendido nos tipos sem cartão próprio (reboque, outro, sem tipo, sem serviço). */}
          {showsPlateCard && serviceType !== "socorro" ? (
            <Card title="Veículo atendido">
              <div className="form-section">
                <Input
                  label={isVehicle ? "Placa do veículo *" : "Placa do veículo"}
                  aria-required={isVehicle || undefined}
                  value={state.detailPlate}
                  onChange={(event) => setState({ ...state, detailPlate: event.target.value })}
                  maxLength={10}
                  helper="O operador de campo confirma os 2 últimos dígitos ao chegar ao local."
                />
                {requiresVehicle ? <><Input label="Modelo do veículo" value={state.detailVehicle} onChange={(event) => setState({ ...state, detailVehicle: event.target.value })} /><Input label="Cor do veículo" value={state.detailColor} onChange={(event) => setState({ ...state, detailColor: event.target.value })} /></> : null}
              </div>
            </Card>
          ) : null}
          {serviceType === "residencial" ? (
            <Card title="Detalhes do reparo residencial">
              <div className="form-section">
                <Input label="Senha de acesso" value={state.detailAccessCode} onChange={(event) => setState({ ...state, detailAccessCode: event.target.value })} maxLength={40} helper="Visível só para a operação; nunca vai para auditoria." />
                <Input label="Objeto do reparo" value={state.detailObject} onChange={(event) => setState({ ...state, detailObject: event.target.value })} />
                <label className="ui-field">
                  <span>Descrição do problema</span>
                  <textarea value={state.detailDescription} onChange={(event) => setState({ ...state, detailDescription: event.target.value })} maxLength={2000} />
                </label>
              </div>
            </Card>
          ) : null}
        </section>
        <div className="erp-sticky-action-bar">
          <Button type="button" variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button type="submit" disabled={saving || !yard.canSubmit}>{saving ? "Salvando..." : "Salvar OS"}</Button>
        </div>
      </form>

      {/* B2: cadastro rápido — reaproveita os modais A1-A4 (modo criação) e auto-seleciona o novo cadastro. */}
      {quickCreate === "customer" ? (
        <CustomerFormModal
          customer={null}
          context={context}
          onClose={() => setQuickCreate(null)}
          onSaved={(created) => {
            if (created) {
              addOption("customer", created);
              setState((prev) => ({ ...prev, customerId: created.id }));
            }
            setQuickCreate(null);
          }}
        />
      ) : null}
      {quickCreate === "vehicle" ? (
        <VehicleFormModal
          vehicle={null}
          context={context}
          onClose={() => setQuickCreate(null)}
          onSaved={(created) => {
            if (created) {
              addOption("vehicle", created);
              setPickedVehicle({ id: created.id, plate: created.plate, model: created.model, type: created.type });
              setState((prev) => ({ ...prev, vehicleId: created.id }));
            }
            setQuickCreate(null);
          }}
        />
      ) : null}
      {quickCreate === "team" ? (
        <TeamFormModal
          team={null}
          context={context}
          users={users}
          onClose={() => setQuickCreate(null)}
          onSaved={(created) => {
            if (created) {
              addOption("team", created);
              setState((prev) => ({ ...prev, teamId: created.id }));
            }
            setQuickCreate(null);
          }}
        />
      ) : null}
      {quickCreate === "service" ? (
        <ServiceFormModal
          service={null}
          context={context}
          onClose={() => setQuickCreate(null)}
          onSaved={(created) => {
            if (created) {
              addOption("service", created);
              setState((prev) => ({ ...prev, serviceCatalogId: created.id }));
            }
            setQuickCreate(null);
          }}
        />
      ) : null}
    </>
  );
}
