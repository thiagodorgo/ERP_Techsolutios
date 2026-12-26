import { Skeleton } from "../../../components/ui";
import type { Block } from "../useBlock";

/** Carregando, falha e acesso negado de um bloco da tela; com os dados na mão e sem falha, não desenha nada. */
export function BlockState({ block, label }: { readonly block: Block<unknown>; readonly label: string }) {
  if (block.failure === "forbidden") return <p className="cfg__erro" role="alert">Acesso não permitido.</p>;
  if (block.failure === "error") {
    return (
      <div className="cfg-linha" role="alert">
        <p className="cfg__erro">Não foi possível carregar {label}.</p>
        <button type="button" className="pat-btn" onClick={() => void block.reload()}>Tentar de novo</button>
      </div>
    );
  }
  if (block.data !== null) return null;
  return (
    <div role="status" aria-label="Carregando">
      <Skeleton lines={2} />
    </div>
  );
}
