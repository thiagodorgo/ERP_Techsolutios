import { Truck, UserRound, Users, Wrench } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { Chip } from "../../../components/ui";
import { formatBRL } from "../../registry/service-catalog/service-catalog.adapter";
import type { WorkOrderDetail } from "../work-orders.types";
// C2 (Detalhe de OS enriquecido): "Cadastros vinculados" — mostra os vínculos
// resolvidos (cliente/viatura/equipe/serviço) que o backend anexa ao detalhe.
// Regras: nunca exibe UUID (só nome/placa/valor); o snapshot do cliente é a
// fonte da verdade e o vínculo com o cadastro é apenas um reforço; degrada
// para snapshot-only quando `links` está ausente (OS antiga / backend sem C2).


function LinkRow({ icon, label, children, last }: { icon: ReactNode; label: string; children: ReactNode; last?: boolean }) {
  return (
    <div style={{ padding: "14px 0", borderBottom: last ? "none" : "1px solid var(--tela-neutro-fundo)" }}>
      <div className="ondas-workorderregistrylinkscard-1" >
        <span className="ondas-workorderregistrylinkscard-2"  aria-hidden>{icon}</span>
        {label}
      </div>
      {children}
    </div>
  );
}

export function WorkOrderRegistryLinksCard({ workOrder }: { workOrder: WorkOrderDetail }) {
  const links = workOrder.links ?? null;
  const customerLink = links?.customer ?? null;
  const vehicle = links?.vehicle ?? null;
  const team = links?.team ?? null;
  const service = links?.serviceCatalog ?? null;

  const hasSnapshot = Boolean(workOrder.customerName || workOrder.customerDocument || workOrder.customerPhone);

  return (
    <div className="ondas-workorderregistrylinkscard-3" >
      <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>Cadastros vinculados</div>
      <div style={{ fontSize: 12.5, color: "var(--tela-texto-3)", marginBottom: 6, lineHeight: 1.45 }}>Cliente, viatura, equipe e serviço ligados a esta ordem.</div>

      {/* Cliente — o snapshot capturado na criação é a fonte da verdade;
          o vínculo com o cadastro atual (quando existe) é um reforço. */}
      <LinkRow icon={<UserRound size={13} />} label="Cliente">
        {hasSnapshot ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="ondas-workorderregistrylinkscard-4" >{workOrder.customerName ?? "Cliente sem nome informado"}</span>
              {customerLink ? <Chip tone="info">Vinculado ao cadastro</Chip> : null}
              {customerLink && !customerLink.isActive ? <Chip tone="warning">Cadastro inativo</Chip> : null}
            </div>
            {workOrder.customerDocument || workOrder.customerPhone ? (
              <div className="ondas-workorderregistrylinkscard-5" >{[workOrder.customerDocument, workOrder.customerPhone].filter(Boolean).join(" · ")}</div>
            ) : null}
            <div style={{ fontSize: 11, color: "var(--tela-texto-4)", marginTop: 4 }}>Dados no momento da criação</div>
          </>
        ) : customerLink ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="ondas-workorderregistrylinkscard-4" >{customerLink.name}</span>
            <Chip tone="info">Vinculado ao cadastro</Chip>
            {!customerLink.isActive ? <Chip tone="warning">Cadastro inativo</Chip> : null}
          </div>
        ) : (
          <span className="ondas-workorderregistrylinkscard-6" >Sem cliente vinculado</span>
        )}
      </LinkRow>

      {/* Viatura */}
      <LinkRow icon={<Truck size={13} />} label="Viatura">
        {vehicle ? (
          <span className="ondas-workorderregistrylinkscard-4" >{[vehicle.plate, vehicle.model].filter(Boolean).join(" · ")}</span>
        ) : (
          <span className="ondas-workorderregistrylinkscard-6" >Sem viatura vinculada</span>
        )}
      </LinkRow>

      {/* Equipe */}
      <LinkRow icon={<Users size={13} />} label="Equipe">
        {team ? <span className="ondas-workorderregistrylinkscard-4" >{team.name}</span> : <span className="ondas-workorderregistrylinkscard-6" >Sem equipe vinculada</span>}
      </LinkRow>

      {/* Serviço */}
      <LinkRow icon={<Wrench size={13} />} label="Serviço" last>
        {service ? (
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span className="ondas-workorderregistrylinkscard-4" >{service.name}</span>
            <span className="ondas-workorderregistrylinkscard-7" >{formatBRL(service.basePrice)}</span>
          </div>
        ) : (
          <span className="ondas-workorderregistrylinkscard-6" >Sem serviço vinculado</span>
        )}
      </LinkRow>
    </div>
  );
}

export default WorkOrderRegistryLinksCard;
