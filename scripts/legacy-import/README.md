# Gerador do manifesto do legado

O `manifest.mjs` confere o pacote privado do snapshot e gera um manifesto novo, sem conteúdo de linha. O contrato e o formato estão em `docs/migracao-legado/`.

Características:

- Node.js, sem dependência nova;
- SHA-256 por arquivo e por lote;
- paridade fail-closed contra 88 tabelas e 330 itens M14;
- esquema medido no pacote recebido: lê o cabeçalho `{"$columns": [...]}` de cada arquivo de tabela, confere cada registro contra ele, compara as colunas com o inventário M14 e calcula o `schema_sha256` sobre esse esquema (regra em `docs/migracao-legado/manifesto-entrada.md`);
- contagem física de registros por arquivo, comparada com a contagem declarada no recibo;
- caminhos confinados à raiz privada, sem links simbólicos;
- entrada e saída por allowlist;
- escrita com `flag: wx`, sem sobrescrever evidência anterior.

O script não acessa banco, armazenamento remoto ou serviço externo. A extração e a cópia são atos separados e autorizados; o script apenas mede arquivos já recebidos na área privada.
