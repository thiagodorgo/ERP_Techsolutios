import { Coins, Gavel, ListChecks, Truck } from "lucide-react";

import { kpiRowClass } from "../../../../components/patterns/kpiRow";

import { KpiStatCard } from "../../../../components/patterns";
import { isGatePending, pendingGateCount } from "../release.adapter";
import type { ReleaseGatePrecondition, ReleaseSection } from "../release.types";

// B-LEG-M01-06b — cartões do topo. Só leem o resultado de `deriveReleaseGate`: nenhum decide por conta própria, então
// cartão e lista nunca se contradizem. A forma de saída não trava a conclusão, mas sem ela o cartão não diz "Completo". Clicar leva ao que resolver; "Pendências" filtra a lista.
const OK = { iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" } as const;
const HIDDEN = { iconBg: "var(--surface-panel-muted)", iconColor: "var(--text-strong)" } as const;
const PENDING = { iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" } as const;

function status(text: string) {
  return <span style={{ fontSize: "var(--text-md)", letterSpacing: "normal", overflowWrap: "anywhere" }}>{text}</span>;
}

export function ResumoLiberacao({
  preconditions,
  forRepair = false,
  transportInformed,
  onlyPending,
  onTogglePending,
  onGoTo,
}: {
  readonly preconditions: readonly ReleaseGatePrecondition[];
  /** Saída para reparo: não há lista de conclusão nem quitação, só autoridade e quem transporta. */
  readonly forRepair?: boolean;
  readonly transportInformed: boolean;
  readonly onlyPending: boolean;
  readonly onTogglePending: () => void;
  readonly onGoTo: (section: ReleaseSection) => void;
}) {
  const pendingCount = pendingGateCount(preconditions);
  const pendingIn = (...sections: readonly ReleaseSection[]) => preconditions.filter((item) => sections.includes(item.section) && isGatePending(item));
  const debts = pendingIn("quitacao");
  const amountsHidden = preconditions.some((item) => item.section === "quitacao" && item.hidden);
  const authority = pendingIn("autoridade");
  const exit = pendingIn("quem-retira", "transporte");
  const missing = (items: readonly ReleaseGatePrecondition[], ...others: readonly string[]) =>
    `falta: ${[...items.map((item) => item.label.toLocaleLowerCase("pt-BR")), ...others].join("; ")}`;
  const exitComplete = exit.length === 0 && transportInformed;
  const debtsText = amountsHidden ? "Sem acesso" : debts.length === 0 ? "Quitados" : "Pendentes";

  return (
    <div className={kpiRowClass(forRepair ? 2 : 4)} style={{ marginBottom: 0 }} data-resumo-liberacao="">
      {forRepair ? null : (
        <>
          <KpiStatCard
            icon={ListChecks}
            {...(pendingCount === 0 ? OK : PENDING)}
            value={status(String(pendingCount))}
            label="Pendências"
            hint={onlyPending ? "lista mostra só as pendentes" : "filtra a lista abaixo"}
            border={onlyPending ? "var(--color-status-info)" : undefined}
            pressed={onlyPending}
            ariaLabel={`Pendências: ${pendingCount}. Mostrar só as pendentes`}
            onClick={onTogglePending}
          />
          <KpiStatCard
            icon={Coins}
            {...(amountsHidden ? HIDDEN : debts.length === 0 ? OK : PENDING)}
            value={status(debtsText)}
            label="Débitos"
            hint={amountsHidden ? "o seu perfil não vê os valores" : debts.length === 0 ? "nada em aberto" : missing(debts)}
            ariaLabel={`Débitos: ${debtsText.toLocaleLowerCase("pt-BR")}. Ir para a quitação`}
            onClick={() => onGoTo("quitacao")}
          />
        </>
      )}
      <KpiStatCard
        icon={Gavel}
        {...(authority.length === 0 ? OK : PENDING)}
        value={status(authority.length === 0 ? "Autorizada" : "Pendente")}
        label="Autoridade"
        hint={authority.length === 0 ? "ato registrado" : "falta registrar o ato"}
        ariaLabel={`Autoridade: ${authority.length === 0 ? "autorizada" : "pendente"}. Ir para a autorização`}
        onClick={() => onGoTo("autoridade")}
      />
      <KpiStatCard
        icon={Truck}
        {...(exitComplete ? OK : PENDING)}
        value={status(exitComplete ? "Completo" : "Incompleto")}
        label="Quem retira e como sai"
        hint={exitComplete ? "nada faltando" : missing(exit, ...(transportInformed ? [] : ["forma de saída"]))}
        ariaLabel={`Quem retira e como sai: ${exitComplete ? "completo" : "incompleto"}. Ir para os dados`}
        onClick={() => onGoTo(exit[0]?.section ?? (transportInformed ? "quem-retira" : "transporte"))}
      />
    </div>
  );
}

export default ResumoLiberacao;
