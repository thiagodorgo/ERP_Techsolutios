# Emissor Nacional da NFS-e — contrato 1.02

O canal permanece desligado por padrão (`NFSE_NATIONAL_ENABLED=false`). A flag,
sozinha, não habilita emissão: a composição de produção ainda devolve certificado
indisponível, identidade fiscal ausente e assinatura indisponível. Nenhuma dessas
portas deve receber segredo do navegador ou retornar material em logs/DTOs.

## Composição e execução

`national-nfse.channel.ts` compõe o transporte mTLS, cliente e resolutores do
emitente. A prontidão valida disponibilidade, vigência do certificado e
correspondência da chave usando as mesmas APIs TLS do transporte. A cada operação,
o transporte repete a validação; prontidão não substitui o handshake TLS.

`server.ts` entrega o resolutor ao bootstrap canônico. Os jobs
`fiscal.nfse-dispatch`, `fiscal.nfse-refresh` e `fiscal.nfse-cancel` só são
registrados/enfileirados com worker habilitado, persistência Prisma, flag ligada e
canal apto. O bootstrap compartilha o serviço fiscal com as rotas.

A emissão reserva DPS antes do contato externo. Resultado ambíguo é reconciliado
por DPS, sem repetir o POST cegamente. Cancelamento incerto consulta o evento
correlacionado. DANFSe é renderizado do XML persistido com digest conferido,
respeitando o escopo e as permissões fiscais existentes.

## Provas existentes

- `tests/b-nfse-nacional-channel*.test.ts`: padrão fechado, certificado e prontidão.
- `tests/b-nfse-nacional-mtls.test.ts`: validação TLS, indisponibilidade e transporte.
- `tests/b-nfse-nacional-jobs.test.ts` e testes `*-job.test.ts`: bootstrap, gates,
  despacho, consulta e reconciliação.
- `tests/b-nfse-nacional-db.test.ts`, caso `T-NAC-08 servidor`: jornada HTTP com
  Postgres e provedor falso em loopback; emissão, recuperação após resposta
  ambígua, consulta, DANFSe, cancelamento e estado final. Confere valor de 10,01,
  idempotência, XML/digest e sequência dos contatos.
- `tests/b-nfse-nacional-danfse.test.ts`: integridade, marca de cancelamento e
  correspondência entre UF e município.
- `frontend/tests/b-nfse-tela*.test.ts*`: gestos, estado apresentado e permissões
  da tela existente, de propriedade de B-NFSE-TELA.

Os testes com banco pertencem à janela de integração. Testes locais deste bloco
usam somente memória, transportes injetados e credencial sintética da fixture.
Não se utiliza certificado real nem rede fiscal externa para verificar o código.

## Condições externas para ativação

1. P-NAC-01: certificado vigente, cadeia, referência opaca e autorização de uso.
2. P-NAC-02: homologação compatível com o contrato 1.02 e município aderente.
3. P-NAC-03: par sanitizado XML oficial/DANFSe para validação fiscal do template.
4. P-NAC-04: autorização explícita de ativação após homologação.

A integração operacional dessas portas e a homologação são trabalho autorizado
separadamente. As condições acima não alteram a flag nem abrem a composição atual.
