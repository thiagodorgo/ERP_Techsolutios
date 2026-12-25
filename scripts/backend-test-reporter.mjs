// Emite TAP normal e, ao fim, um testemunho por processo de arquivo concluído pelo Node.
// test:complete do arquivo-raiz é distinto de test:pass dos testes: estes podem ser declarados
// por um helper importado e carregar o caminho do helper, não o do arquivo executado.
import { tap } from "node:test/reporters";

export default async function* backendTestReporter(source) {
  const completed = new Set();
  async function* observe() {
    for await (const event of source) {
      const data = event.data;
      if (event.type === "test:complete" && data.nesting === 0 && data.file && data.name === data.file) {
        completed.add(data.file);
      }
      yield event;
    }
  }
  yield* tap(observe());
  yield "# file-results-begin\n";
  for (const file of completed) yield `# executed ${file}\n`;
  yield "# file-results-end\n";
}
