import type { ImpoundAccessScopeFilter } from "./impound-prisma.repository.js";
import type { CustodyHistoryItem } from "./impound.custody-history.types.js";

export interface ImpoundCustodyHistoryRepository {
  // Lista TODOS os processos que compartilham a identidade do processo alvo (incluindo o próprio, `isCurrent`).
  // Sem identidade resolvida → só o próprio processo (custódia única na base). Ordenado por entrada (mais recente
  // primeiro). Sempre tenant-scoped (nunca vaza cross-tenant). Processo inexistente no tenant → lista VAZIA (o
  // service traduz para 404): um processo existente SEMPRE inclui a si mesmo, então vazio ⟺ não-encontrado.
  // Recorte de pátio (B-SEG-RECORTE-PATIO F07c): `scope` é obrigatório no contrato e vale na própria consulta, para o
  // processo pedido E para cada passagem da lista. Sem nenhuma dimensão (`{}`) = organização inteira; dimensões
  // presentes e vazias = nada. Pedido fora do alcance → lista VAZIA (404), mesmo com passagem do veículo no alcance.
  listCustodyHistory(tenantId: string, processId: string, scope: ImpoundAccessScopeFilter): Promise<readonly CustodyHistoryItem[]>;

  reset?(): void;
}

// Registro de processo para os testes em memória — carrega o `identityId` (interno, usado só para agrupar; nunca
// sai no DTO) além dos campos do resumo.
export type RegisterHistoryProcessInput = {
  readonly tenantId: string;
  readonly id: string;
  readonly identityId?: string;
  readonly vehiclePlate?: string;
  readonly vehicleUnidentified?: boolean;
  readonly status: string;
  readonly enteredAt?: Date;
  readonly yardName?: string;
  // Só para o recorte (nunca saem no DTO): pátio e autoridade do processo.
  readonly yardId?: string;
  readonly profileId?: string;
};

type StoredProcess = RegisterHistoryProcessInput & { readonly vehicleUnidentified: boolean };

export class InMemoryImpoundCustodyHistoryRepository implements ImpoundCustodyHistoryRepository {
  private readonly processes = new Map<string, StoredProcess>(); // key = `${tenantId}:${id}`

  async listCustodyHistory(
    tenantId: string,
    processId: string,
    scope: ImpoundAccessScopeFilter = {},
  ): Promise<readonly CustodyHistoryItem[]> {
    const target = this.processes.get(`${tenantId}:${processId}`);
    if (!target || !isWithinScope(target, scope)) return [];
    const siblings = target.identityId
      ? [...this.processes.values()].filter((p) => p.tenantId === tenantId && p.identityId === target.identityId)
      : [target];
    return siblings
      .filter((p) => isWithinScope(p, scope))
      .map((p) => toItem(p, processId))
      .sort((a, b) => (b.enteredAt?.getTime() ?? 0) - (a.enteredAt?.getTime() ?? 0));
  }

  registerProcessForTests(input: RegisterHistoryProcessInput): void {
    this.processes.set(`${input.tenantId}:${input.id}`, { ...input, vehicleUnidentified: input.vehicleUnidentified ?? false });
  }

  reset(): void {
    this.processes.clear();
  }
}

// Espelha `buildImpoundAccessScopeWhere`: sem dimensão = organização; senão basta uma dimensão conter o processo. A
// filial chega já traduzida nos pátios derivados pelo leitor canônico, por isso o registro não guarda filial.
function isWithinScope(p: StoredProcess, scope: ImpoundAccessScopeFilter): boolean {
  if (!scope.allowedYardIds && !scope.allowedBranchIds && !scope.allowedProfileIds) return true;
  return (
    (p.yardId !== undefined && (scope.allowedYardIds ?? []).includes(p.yardId)) ||
    (p.profileId !== undefined && (scope.allowedProfileIds ?? []).includes(p.profileId))
  );
}

function toItem(p: StoredProcess, currentId: string): CustodyHistoryItem {
  return {
    id: p.id,
    vehiclePlate: p.vehiclePlate,
    vehicleUnidentified: p.vehicleUnidentified,
    status: p.status,
    enteredAt: p.enteredAt,
    yardName: p.yardName,
    isCurrent: p.id === currentId,
  };
}
