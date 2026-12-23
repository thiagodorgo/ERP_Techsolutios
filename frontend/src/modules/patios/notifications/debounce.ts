// B-LEG-M01-08 — debounce da busca por placa na tela de notificações. A digitação continua imediata (o campo
// não trava), mas a recarga das filas espera a digitação parar, em vez de refazer o retrato inteiro a cada tecla.
export type DebouncedFunction<Args extends unknown[]> = {
  (...args: Args): void;
  cancel(): void;
};

export function debounce<Args extends unknown[]>(fn: (...args: Args) => void, waitMs: number): DebouncedFunction<Args> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const run = (...args: Args): void => {
    if (handle !== undefined) clearTimeout(handle);
    handle = setTimeout(() => {
      handle = undefined;
      fn(...args);
    }, waitMs);
  };
  run.cancel = () => {
    if (handle !== undefined) clearTimeout(handle);
    handle = undefined;
  };
  return run;
}
