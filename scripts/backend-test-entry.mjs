// A API preserva a ordem fornecida; a CLI --test volta a ordenar por caminho.
import { run } from "node:test";
import { pipeline } from "node:stream/promises";
import backendTestReporter from "./backend-test-reporter.mjs";

// true mantém o paralelismo padrão da CLI (núcleos disponíveis menos um).
const events = run({ files: process.argv.slice(2), concurrency: true });
events.on("test:fail", () => { process.exitCode = 1; });
try {
  await pipeline(backendTestReporter(events), process.stdout);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
