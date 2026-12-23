// B-GRV-DOWNLOAD-DERRUBA-API — interromper um download não afeta as outras requisições.
//
// Cada caso sobe o servidor num processo FILHO (tests/helpers/download-interrompido-server.ts), corta a conexão TCP num
// ponto conhecido e afirma três coisas: o processo continua o mesmo, o pedido seguinte recebe o arquivo inteiro e a fonte
// do download cortado foi fechada. As esperas são por CONDIÇÃO (bytes recebidos ou contagem do servidor), nunca por relógio.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { withChildServer, type ChildServer } from "./helpers/child-server.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE_BYTES = 9 + 8 * 1024 * 1024;
const WAIT_MS = 20_000;

type Estado = { abertas: number; fechadas: number; esperando: number; interrompidas: number; soquetesS3: number; abortosS3: number; pedidosComChecksum: number };
type Contexto = {
  readonly server: ChildServer;
  readonly port: number;
  json<T>(route: string): Promise<T>;
  /** Espera a contagem do servidor chegar onde o caso precisa; falha com o último estado lido. */
  estado(descricao: string, ok: (estado: Estado) => boolean): Promise<Estado>;
};

async function comServidor(use: (contexto: Contexto) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "download-interrompido-"));
  try {
    await withChildServer(
      {
        args: ["--import", "tsx", path.join(ROOT, "tests/helpers/download-interrompido-server.ts"), root],
        cwd: ROOT,
        env: { ...process.env, NODE_ENV: "test", LOG_LEVEL: "info" },
      },
      async (server) => {
        const port = Number(server.readyValue);
        const json = async <T>(route: string): Promise<T> => {
          const response = await fetch(`http://127.0.0.1:${port}${route}`).catch(() => assert.fail(queda(server)));
          return (await response.json()) as T;
        };
        await use({
          server, port, json,
          estado: async (descricao, ok) => {
            const limite = Date.now() + WAIT_MS;
            let ultimo: Estado;
            do {
              ultimo = await json<Estado>("/estado");
              if (ok(ultimo)) return ultimo;
              await new Promise((resolve) => setTimeout(resolve, 20));
            } while (Date.now() < limite);
            return assert.fail(`${descricao}: ${JSON.stringify(ultimo)}`);
          },
        });
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function queda(server: ChildServer): string {
  return `o servidor caiu (saída ${server.child.exitCode ?? server.child.signalCode ?? "em curso"}): ${server.stderr().slice(-600)}`;
}

/** Conexão TCP crua: é ela que permite cortar num byte exato e ler o que saiu no fio, sem o cliente HTTP no meio. */
class Cliente {
  private readonly partes: Buffer[] = [];
  private total = 0;
  private parar = Number.POSITIVE_INFINITY;
  private avisar: () => void = () => undefined;
  private fim = false;
  readonly socket: net.Socket;

  constructor(port: number, method: string, route: string) {
    this.socket = net.connect(port, "127.0.0.1");
    this.socket.on("error", () => undefined); // o corte pode chegar aqui como reset; quem julga é o servidor
    this.socket.on("data", (chunk: Buffer) => {
      this.partes.push(chunk);
      this.total += chunk.length;
      if (this.total >= this.parar) this.socket.pause();
      this.avisar();
    });
    this.socket.on("close", () => {
      this.fim = true;
      this.avisar();
    });
    this.socket.write(`${method} ${route} HTTP/1.1\r\nHost: teste\r\nConnection: close\r\n${method === "POST" ? "Content-Length: 0\r\n" : ""}\r\n`);
  }

  private async ate(pronto: () => boolean, descricao: string): Promise<void> {
    if (pronto()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${descricao}: ${this.total} bytes recebidos`)), WAIT_MS);
      this.avisar = () => {
        if (!pronto()) return;
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** Lê até ter `bytes` no fio e para de ler (o servidor sente a contrapressão). */
  async lerAte(bytes: number): Promise<void> {
    this.parar = bytes;
    await this.ate(() => this.total >= bytes || this.fim, `esperava ${bytes} bytes`);
    assert.ok(this.total >= bytes, `a conexão fechou antes de ${bytes} bytes (${this.total})`);
  }

  /** Desfaz a pausa do `lerAte`. Só o `resume()` não basta: com o limite ainda valendo, o pedaço seguinte pausaria de novo. */
  voltarALer(): void {
    this.parar = Number.POSITIVE_INFINITY;
    this.socket.resume();
  }

  async lerTudo(): Promise<{ cabeca: string; corpo: Buffer }> {
    await this.ate(() => this.fim, "a conexão não fechou");
    const tudo = Buffer.concat(this.partes);
    const corte = tudo.indexOf("\r\n\r\n");
    return corte < 0
      ? { cabeca: tudo.toString("latin1"), corpo: Buffer.alloc(0) }
      : { cabeca: tudo.subarray(0, corte).toString("latin1"), corpo: tudo.subarray(corte + 4) };
  }

  cortar(): void {
    this.socket.destroy();
  }
}

async function semQueda(contexto: Contexto): Promise<void> {
  const [baixado, original] = await Promise.all(
    ["/arquivo", "/conteudo"].map(async (route) => {
      const response = await fetch(`http://127.0.0.1:${contexto.port}${route}`).catch(() => assert.fail(queda(contexto.server)));
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    }),
  );
  assert.equal(baixado?.length, FILE_BYTES);
  assert.equal(Buffer.compare(baixado as Buffer, original as Buffer), 0, "o download seguinte sai byte a byte igual");
  assert.equal(contexto.server.child.exitCode, null, queda(contexto.server));
  assert.doesNotMatch(contexto.server.output(), /segredo|caminho\.pdf|laudo|org\/run/, "o log não leva nome, caminho nem chave");
}

test("o cliente deste teste, depois de pausar, volta a ler até a conexão fechar, em quantos pedaços vier", async () => {
  const servidor = net.createServer();
  try {
    servidor.listen(0, "127.0.0.1");
    await once(servidor, "listening");
    const conectou = once(servidor, "connection");
    const cliente = new Cliente((servidor.address() as net.AddressInfo).port, "GET", "/");
    const [conexao] = (await conectou) as [net.Socket];
    conexao.on("error", () => undefined);
    conexao.resume();
    conexao.write(Buffer.alloc(1000));
    await cliente.lerAte(1000);
    cliente.voltarALer();
    const segundo = once(cliente.socket, "data");
    conexao.write(Buffer.alloc(1000));
    await segundo; // só então sai o terceiro: os dois nunca chegam juntos
    conexao.end(Buffer.alloc(1000));
    assert.equal((await cliente.lerTudo()).cabeca.length, 3000);
  } finally {
    servidor.close();
  }
});

for (const quantidade of [1, 50]) {
  const cortarAntesDosCabecalhos = async (contexto: Contexto, route: string, method = "GET"): Promise<void> => {
    const clientes = Array.from({ length: quantidade }, () => new Cliente(contexto.port, method, route));
    await contexto.estado("as fontes abriram", (estado) => estado.esperando === quantidade);
    for (const cliente of clientes) cliente.cortar();
    await contexto.estado("o servidor viu a saída", (estado) => estado.interrompidas === quantidade);
  };

  test(`CA-1 cancelar ANTES dos cabeçalhos (${quantidade}) não afeta o servidor`, async () => {
    await comServidor(async (contexto) => {
      await cortarAntesDosCabecalhos(contexto, "/fonte-lenta");
      await contexto.json("/libera"); // os bytes que faltavam chegam depois de o cliente já ter ido embora
      await semQueda(contexto);
    });
  });

  test(`CA-3 cancelar ANTES dos cabeçalhos (${quantidade}) fecha a fonte sem esperar por ela`, async () => {
    await comServidor(async (contexto) => {
      await cortarAntesDosCabecalhos(contexto, "/fonte-lenta");
      await contexto.estado("as fontes fecham com a saída do cliente", (estado) => estado.fechadas === quantidade);
      await semQueda(contexto);
    });
  });

  test(`CA-1/CA-3 cancelar logo depois do cabeçalho e no meio do corpo (${quantidade}) não afeta o servidor e fecha a fonte`, async () => {
    await comServidor(async (contexto) => {
      for (const [volta, bytes] of [1, 1024 * 1024].entries()) {
        const clientes = Array.from({ length: quantidade }, () => new Cliente(contexto.port, "GET", "/arquivo"));
        await Promise.all(clientes.map((cliente) => cliente.lerAte(bytes)));
        for (const cliente of clientes) cliente.cortar();
        await contexto.estado("as fontes fecham com a saída do cliente", (estado) => estado.fechadas === quantidade * (volta + 1));
      }
      await semQueda(contexto);
    });
  });
}

test("CA-1 pedir e sumir na hora, 50 vezes, não afeta o servidor", async () => {
  await comServidor(async (contexto) => {
    await Promise.all(Array.from({ length: 50 }, () => {
      const cliente = new Cliente(contexto.port, "GET", "/arquivo");
      return new Promise<void>((resolve) => cliente.socket.once("connect", () => setImmediate(() => {
        cliente.cortar();
        resolve();
      })));
    }));
    await semQueda(contexto);
    await contexto.estado("nenhuma fonte fica aberta", (estado) => estado.fechadas === estado.abertas);
  });
});

test("CA-1 cancelar no último byte não afeta o servidor", async () => {
  await comServidor(async (contexto) => {
    const medida = await new Cliente(contexto.port, "GET", "/arquivo").lerTudo();
    const tudo = medida.cabeca.length + 4 + medida.corpo.length;
    for (const bytes of [tudo - 1, tudo]) {
      const cliente = new Cliente(contexto.port, "GET", "/arquivo");
      await cliente.lerAte(bytes);
      cliente.cortar();
    }
    await semQueda(contexto);
    await contexto.estado("nenhuma fonte fica aberta", (estado) => estado.fechadas === estado.abertas);
  });
});

test("CA-1/CA-3 cancelar o logo enquanto ele é lido fecha a fonte e não afeta o servidor", async () => {
  await comServidor(async (contexto) => {
    const cliente = new Cliente(contexto.port, "GET", "/logo-lento");
    await contexto.estado("a fonte abriu", (estado) => estado.esperando === 1);
    cliente.cortar();
    await contexto.estado("a fonte fecha com a saída do cliente", (estado) => estado.fechadas === 1);
    await contexto.json("/libera");
    await semQueda(contexto);
  });
});

test("CA-2 a fonte falha no meio: só aquela conexão termina, com corpo incompleto", async () => {
  await comServidor(async (contexto) => {
    const cliente = new Cliente(contexto.port, "GET", "/fonte-falha-no-meio");
    await cliente.lerAte(1000);
    cliente.voltarALer();
    await contexto.estado("a fonte espera", (estado) => estado.esperando === 1);
    await contexto.json("/libera");
    const { cabeca, corpo } = await cliente.lerTudo();
    assert.match(cabeca, /^HTTP\/1\.1 200 OK/);
    assert.equal(corpo.length, 100_000, "nada além do que a fonte entregou");
    await semQueda(contexto);
    assert.match(contexto.server.output(), /"code":"SOURCE_ERROR".*file download interrupted/, "a falha da fonte fica no log, só com o código");
  });
});

test("CA-2 a fonte falha antes da cabeça: a conexão termina sem cabeçalho de sucesso", async () => {
  await comServidor(async (contexto) => {
    const cliente = new Cliente(contexto.port, "GET", "/fonte-falha-antes");
    await contexto.estado("a fonte espera", (estado) => estado.esperando === 1);
    await contexto.json("/libera");
    assert.equal((await cliente.lerTudo()).cabeca, "");
    await semQueda(contexto);
  });
});

for (const provedor of ["local", "s3"]) {
  test(`CA-2 a fonte (${provedor}) falha entre abrir o arquivo e responder: só aquela conexão termina`, async () => {
    await comServidor(async (contexto) => {
      const cliente = new Cliente(contexto.port, "GET", `/janela/${provedor}`);
      await contexto.estado("a fonte falhou com a rota na espera do meio", (estado) => estado.esperando === 1 && estado.fechadas === 1);
      await contexto.json("/libera");
      assert.equal((await cliente.lerTudo()).cabeca, "");
      await semQueda(contexto);
    });
  });
}

test("CA-4 corpo menor que o declarado: a conexão morre e o servidor segue", async () => {
  await comServidor(async (contexto) => {
    const { cabeca, corpo } = await new Cliente(contexto.port, "GET", "/tamanho-declarado-maior").lerTudo();
    assert.match(cabeca, new RegExp(`Content-Length: ${FILE_BYTES + 1000}`));
    assert.ok(corpo.length <= FILE_BYTES, "o cliente percebe que faltou");
    await semQueda(contexto);
  });
});

test("CA-4 corpo maior que o declarado: nenhum byte além do Content-Length", async () => {
  await comServidor(async (contexto) => {
    const { cabeca, corpo } = await new Cliente(contexto.port, "GET", "/tamanho-declarado-menor").lerTudo();
    assert.match(cabeca, new RegExp(`Content-Length: ${FILE_BYTES - 1000}`));
    assert.ok(corpo.length <= FILE_BYTES - 1000, `saíram ${corpo.length} bytes`);
    await semQueda(contexto);
  });
});

test("CA-4 os cabeçalhos e o corpo do download normal são exatamente estes (gabarito medido antes do conserto)", async () => {
  await comServidor(async (contexto) => {
    const comuns = (tipo: string): string[] => [
      "HTTP/1.1 200 OK",
      "X-Powered-By: Express",
      `Content-Type: ${tipo}`,
      "X-Content-Type-Options: nosniff",
      `Content-Disposition: attachment; filename="laudo _.pdf"; filename*=UTF-8''laudo%20%C3%A9.pdf`,
      "Content-Security-Policy: default-src 'none'; sandbox allow-downloads",
      "Cross-Origin-Resource-Policy: same-origin",
      "Cache-Control: private, no-store",
    ];
    const linhas = (cabeca: string): string[] => cabeca.split("\r\n").filter((linha) => !linha.startsWith("Date: "));
    const original = Buffer.from(await (await fetch(`http://127.0.0.1:${contexto.port}/conteudo`)).arrayBuffer());

    const normal = await new Cliente(contexto.port, "GET", "/arquivo").lerTudo();
    assert.deepEqual(linhas(normal.cabeca), [...comuns("application/pdf"), `Content-Length: ${FILE_BYTES}`, "Connection: close"]);
    assert.equal(Buffer.compare(normal.corpo, original), 0);

    const soCabeca = await new Cliente(contexto.port, "HEAD", "/arquivo").lerTudo();
    assert.deepEqual(linhas(soCabeca.cabeca), linhas(normal.cabeca));
    assert.equal(soCabeca.corpo.length, 0);

    const curto = await new Cliente(contexto.port, "GET", "/arquivo-curto").lerTudo();
    assert.deepEqual(linhas(curto.cabeca), [
      ...comuns("application/pdf"), "Content-Length: 5", 'ETag: W/"5-6GUZUCson6BgvpmHylP3m4FZU4s"', "Connection: close",
    ]);
    assert.equal(Buffer.compare(curto.corpo, original.subarray(0, 5)), 0);

    const semTamanho = await new Cliente(contexto.port, "GET", "/arquivo-sem-tamanho").lerTudo();
    assert.deepEqual(linhas(semTamanho.cabeca), [...comuns("application/pdf"), "Connection: close", "Transfer-Encoding: chunked"]);
    const lido = Buffer.from(await (await fetch(`http://127.0.0.1:${contexto.port}/arquivo-sem-tamanho`)).arrayBuffer());
    assert.equal(Buffer.compare(lido, original), 0);
    await semQueda(contexto);
  });
});

// ── CA-5: a rota pública do lote ────────────────────────────────────────────────────────────────────────────────────

async function lote(contexto: Contexto, modo: string): Promise<string> {
  return (await contexto.json<{ caminho: string }>(`/lote/modo/${modo}`)).caminho;
}

test("CA-5 lote: o download normal sai inteiro, com os cabeçalhos de sempre", async () => {
  await comServidor(async (contexto) => {
    const caminho = await lote(contexto, "arquivo");
    const response = await fetch(`http://127.0.0.1:${contexto.port}${caminho}`, { method: "POST" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="lote-44444444-4444-4444-8444-444444444444-v1.zip"');
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("transfer-encoding"), "chunked");
    assert.equal(response.headers.get("content-length"), null);
    assert.equal((await response.arrayBuffer()).byteLength, FILE_BYTES);
    await semQueda(contexto);
  });
});

for (const quantidade of [1, 50]) {
  test(`CA-5 lote: cancelar antes do corpo e no meio (${quantidade}) fecha a fonte e não afeta o servidor`, async () => {
    await comServidor(async (contexto) => {
      const lenta = await lote(contexto, "lenta");
      const parados = Array.from({ length: quantidade }, () => new Cliente(contexto.port, "POST", lenta));
      await contexto.estado("as fontes abriram", (estado) => estado.esperando === quantidade);
      for (const cliente of parados) cliente.cortar();
      await contexto.estado("as fontes fecham com a saída do cliente", (estado) => estado.fechadas === quantidade);
      await contexto.json("/libera");

      const caminho = await lote(contexto, "arquivo");
      const clientes = Array.from({ length: quantidade }, () => new Cliente(contexto.port, "POST", caminho));
      await Promise.all(clientes.map((cliente) => cliente.lerAte(100_000)));
      for (const cliente of clientes) cliente.cortar();
      await contexto.estado("as fontes fecham com a saída do cliente", (estado) => estado.fechadas === quantidade * 2);
      await semQueda(contexto);
    });
  });
}

test("CA-5 lote: a fonte falha no meio e só aquela conexão termina", async () => {
  await comServidor(async (contexto) => {
    const cliente = new Cliente(contexto.port, "POST", await lote(contexto, "falha-no-meio"));
    await contexto.estado("a fonte espera", (estado) => estado.esperando === 1);
    await contexto.json("/libera");
    const { cabeca, corpo } = await cliente.lerTudo();
    assert.match(cabeca, /^HTTP\/1\.1 200 OK/);
    assert.equal(corpo.includes("\r\n0\r\n\r\n"), false, "o cliente percebe que o arquivo não terminou");
    await semQueda(contexto);
  });
});

test("CA-5 lote: arquivo ausente no armazenamento durante a contagem não afeta o servidor", async () => {
  await comServidor(async (contexto) => {
    const cliente = new Cliente(contexto.port, "POST", await lote(contexto, "ausente"));
    await contexto.estado("a contagem espera", (estado) => estado.esperando === 1);
    await contexto.estado("a fonte já falhou", (estado) => estado.fechadas === 1);
    await contexto.json("/libera");
    assert.doesNotMatch((await cliente.lerTudo()).cabeca, /200 OK/);
    await semQueda(contexto);
  });
});

test("CA-5 lote: a contagem falha e o arquivo aberto é fechado", async () => {
  await comServidor(async (contexto) => {
    const { cabeca } = await new Cliente(contexto.port, "POST", await lote(contexto, "contagem-falha")).lerTudo();
    assert.doesNotMatch(cabeca, /200 OK/);
    await contexto.estado("a fonte fecha", (estado) => estado.fechadas === 1);
    await semQueda(contexto);
  });
});

// ── armazenamento S3: cliente real do SDK contra um servidor S3 de mentira na própria máquina ───────────────────────

for (const [nome, method] of [["anexo", "GET"], ["lote", "POST"]] as const) {
  test(`CA-3 S3 (${nome}): 200 downloads cancelados devolvem as conexões, e o seguinte completa`, async () => {
    await comServidor(async (contexto) => {
      const route = nome === "lote" ? await lote(contexto, "s3") : "/s3/grande.pdf";
      // Levas de 50 = o limite de conexões que o cliente do SDK usa por padrão: uma leva presa barra a seguinte.
      for (let leva = 1; leva <= 4; leva += 1) {
        const clientes = Array.from({ length: 50 }, () => new Cliente(contexto.port, method, route));
        await Promise.all(clientes.map((cliente) => cliente.lerAte(1000)));
        for (const cliente of clientes) cliente.cortar();
        await contexto.estado("as conexões com o armazenamento são devolvidas", (estado) =>
          estado.interrompidas === leva * 50 && estado.soquetesS3 === 0);
      }
      const inteiro = await fetch(`http://127.0.0.1:${contexto.port}${route}`, { method });
      assert.equal((await inteiro.arrayBuffer()).byteLength, FILE_BYTES);
      await semQueda(contexto);
    });
  });
}

test("CA-4 S3: o download completo não aborta nada, reaproveita a conexão e o checksum continua conferido", async () => {
  await comServidor(async (contexto) => {
    for (let vez = 0; vez < 3; vez += 1) {
      const response = await fetch(`http://127.0.0.1:${contexto.port}/s3/grande.pdf`);
      assert.equal((await response.arrayBuffer()).byteLength, FILE_BYTES);
    }
    const estado = await contexto.estado("as fontes terminam", (lido) => lido.fechadas === 3);
    assert.deepEqual([estado.abortosS3, estado.soquetesS3, estado.pedidosComChecksum], [0, 1, 3]);
    assert.doesNotMatch(contexto.server.output(), /file download interrupted/);

    await new Cliente(contexto.port, "GET", "/s3/corrompido.pdf").lerTudo();
    await semQueda(contexto);
    assert.match(contexto.server.output(), /"code":"SOURCE_ERROR".*file download interrupted/, "checksum divergente é falha da fonte");
  });
});
