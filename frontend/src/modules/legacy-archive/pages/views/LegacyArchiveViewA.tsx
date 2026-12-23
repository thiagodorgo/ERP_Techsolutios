import { ArchiveBody, PeopleKpis, PeopleListCard, visibleUserColumns } from "./legacy-archive.shared";
import type { LegacyArchiveViewModel } from "./legacy-archive.view-model";

// B-LEG-M11-08b — APARÊNCIA A "Lista padrão com indicadores" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`, `opA`): cabeçalho padrão, aviso de arquivo histórico, recortes com
// a nota do cadeado, os 5 indicadores que filtram e a lista de uma linha que abre o detalhe embaixo. VIEW PURA.

export function LegacyArchiveViewA(model: LegacyArchiveViewModel) {
  return (
    <div data-aparencia="A" className="aparos acervo acervo--a">
      <ArchiveBody model={model} withAnalytics={false}>
        {() => (
          <>
            <PeopleKpis model={model} withTags={false} />
            <PeopleListCard model={model} userColumns={visibleUserColumns(model)} />
          </>
        )}
      </ArchiveBody>
    </div>
  );
}
