import { Alert, Button } from "../../../../components/ui";
import { ASK_REGISTRY_KEEPER, describeCoverageGaps, matchesDailyFilter, type DailyFilter } from "../daily-service";
import type { ProfileItem } from "../profiles.types";
import type { DailyRegistryLink } from "../useDailyRegistryLinks";

const SHOWN = 2;

/** Os dois avisos da diária, acima da lista. Clicar filtra a lista; clicar de novo tira o filtro. */
export function DailyServiceNotices({
  profiles,
  pressed,
  onToggle,
  canComplete,
  links,
}: {
  readonly profiles: readonly ProfileItem[];
  readonly pressed: DailyFilter | null;
  readonly onToggle: (filter: DailyFilter) => void;
  readonly canComplete: boolean;
  readonly links: readonly DailyRegistryLink[];
}) {
  const missing = profiles.filter((profile) => matchesDailyFilter(profile, "missing"));
  const gaps = profiles.filter((profile) => matchesDailyFilter(profile, "gaps"));
  const shown = pressed === "gaps" ? gaps : gaps.slice(0, SHOWN);
  const tariffs = links.find((link) => link.to === "/cadastros/tarifas");

  const filter = (key: DailyFilter, count: number) => (
    <Button type="button" size="sm" variant="secondary" aria-pressed={pressed === key} onClick={() => onToggle(key)}>
      {pressed === key ? "Ver todos os perfis" : count === 1 ? "Ver o perfil" : `Ver os ${count} perfis`}
    </Button>
  );

  return (
    <>
      {missing.length ? (
        <Alert title={`${missing.length === 1 ? "1 perfil" : `${missing.length} perfis`} sem serviço de diária`} tone="warning">
          As diárias não são lançadas e nenhum carro sai. {canComplete ? "Use “Completar” no perfil." : ASK_REGISTRY_KEEPER} {filter("missing", missing.length)}
        </Alert>
      ) : null}
      {gaps.length ? (
        <Alert title={`${gaps.length === 1 ? "1 perfil" : `${gaps.length} perfis`} sem preço de diária em algum lugar`} tone="warning">
          {shown.map((profile) => `${profile.name}: ${describeCoverageGaps(profile.dailyCoverageGaps)}`).join(". ")}
          {gaps.length > shown.length ? ` e mais ${gaps.length - shown.length}` : ""}. {tariffs ? null : `${ASK_REGISTRY_KEEPER} `}
          {filter("gaps", gaps.length)} {tariffs ? <a className="pat-link" href={tariffs.to}>Completar as tarifas</a> : null}
        </Alert>
      ) : null}
    </>
  );
}
