import 'package:flutter/material.dart';

import '../../../shared/ui/campo_kit.dart';

/// Conexão do aparelho no diagnóstico.
enum DiagnosticoConexao {
  estavel,
  instavel,
  semConexao,
  verificando,
  desconhecida,
}

/// Um erro recente, já protegido (sem senha, caminho nem recibo inteiro).
class DiagnosticoErro {
  const DiagnosticoErro({
    required this.selo,
    required this.tom,
    required this.titulo,
    required this.detalhe,
  });

  final String selo;
  final CampoTom tom;
  final String titulo;
  final String detalhe;
}

/// B-LEG-M10-07 — Diagnóstico do app (diagnostico.png aprovado, maquete
/// 2affb3ba): aviso de dados protegidos, organização, versão, fila de
/// envio, último envio e conexão; erros recentes e "Ver fila de envio".
/// Tudo sai do próprio aparelho: não depende de rota nova.
class DiagnosticoAppTela extends StatelessWidget {
  const DiagnosticoAppTela({
    required this.organizacao,
    required this.versao,
    required this.acoesPendentes,
    required this.ultimoEnvio,
    required this.conexao,
    this.contexto,
    this.organizacaoId,
    this.resumoFila,
    this.porDominio,
    this.acoesComFalha = 0,
    this.erros = const [],
    this.situacao = CampoSituacao.normal,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    super.key,
  });

  final String organizacao;
  final Widget? contexto;
  final String? organizacaoId;
  final String? resumoFila;
  final String? porDominio;
  final String versao;
  final int acoesPendentes;
  final int acoesComFalha;
  final String ultimoEnvio;
  final DiagnosticoConexao conexao;
  final List<DiagnosticoErro> erros;
  final CampoSituacao situacao;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final fila = acoesPendentes == 0
        ? const CampoSelo('Nada a enviar', CampoTom.sucesso)
        : acoesComFalha > 0
        ? CampoSelo(
            '$acoesPendentes ações · $acoesComFalha com falha',
            CampoTom.erro,
          )
        : CampoSelo('$acoesPendentes ações pendentes', CampoTom.atencao);
    final con = switch (situacao == CampoSituacao.offline
        ? DiagnosticoConexao.semConexao
        : conexao) {
      DiagnosticoConexao.semConexao => const CampoSelo(
        'Sem conexão',
        CampoTom.erro,
      ),
      DiagnosticoConexao.instavel => const CampoSelo(
        'Online · instável',
        CampoTom.atencao,
      ),
      DiagnosticoConexao.estavel => const CampoSelo(
        'Online · estável',
        CampoTom.sucesso,
      ),
      DiagnosticoConexao.verificando => const CampoSelo(
        'Verificando conexão',
        CampoTom.informacao,
      ),
      DiagnosticoConexao.desconhecida => const CampoSelo(
        'Conexão desconhecida',
        CampoTom.neutro,
      ),
    };

    Widget kv(String rotulo, Widget valor) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          Expanded(child: Text(rotulo, style: t.bodyMedium)),
          Flexible(child: valor),
        ],
      ),
    );
    Widget negrito(String s) => Text(
      s,
      textAlign: TextAlign.end,
      style: t.bodyMedium?.copyWith(fontWeight: FontWeight.w700),
    );

    return CampoTela(
      situacao: situacao,
      filaNoRodape: false,
      naFila: acoesPendentes,
      cabecalho: CampoCabecalho(
        titulo: 'Diagnóstico',
        rotuloVoltar: 'Voltar para o perfil',
        onVoltar: onVoltar,
      ),
      rotuloCarregando: 'Carregando o diagnóstico',
      onTentarDeNovo: onTentarDeNovo,
      corpo: [
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: onAtualizar,
          textoSemRede:
              'Sem conexão. O diagnóstico abaixo é o do aparelho; os envios esperam a internet voltar.',
          textoDesatualizado:
              'Não deu para falar com a central na última tentativa.',
        ),
        if (contexto != null) contexto!,
        const CampoFaixa(
          tom: CampoTom.informacao,
          icone: Icons.shield_outlined,
          texto:
              'Dados protegidos. Nenhuma senha, caminho de arquivo ou recibo inteiro aparece neste relatório.',
        ),
        CampoCartao(
          child: Column(
            children: [
              kv('Organização ativa', negrito(organizacao)),
              kv('Versão do app', negrito(versao)),
              kv('Fila de envio', CampoChip(fila.texto, tom: fila.tom)),
              kv('Último envio', negrito(ultimoEnvio)),
              kv('Conexão', CampoChip(con.texto, tom: con.tom)),
              if (organizacaoId != null)
                kv('Identificação', negrito(organizacaoId!)),
              if (resumoFila != null) Text(resumoFila!, style: t.bodySmall),
              if (porDominio != null) kv('Por domínio', negrito(porDominio!)),
            ],
          ),
        ),
        const CampoSecao('Erros recentes (protegidos)'),
        CampoCartao(
          child: erros.isEmpty
              ? const CampoVazio(
                  icone: Icons.check_circle_outline,
                  titulo: 'Nenhum erro recente',
                  descricao: 'Tudo o que você fez já chegou à central.',
                )
              : Column(
                  children: [
                    for (final e in erros)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 6),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                const Icon(Icons.report_problem_outlined),
                                const SizedBox(width: 8),
                                CampoChip(e.selo, tom: e.tom),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    e.titulo,
                                    overflow: TextOverflow.ellipsis,
                                    style: t.bodyMedium?.copyWith(
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            Text(e.detalhe, style: t.bodySmall),
                          ],
                        ),
                      ),
                  ],
                ),
        ),
        CampoBotaoPrincipal(
          rotulo: 'Ver fila de envio',
          icone: Icons.pending_actions_outlined,
          secundario: true,
          onPressed: onVerFila ?? () {},
        ),
      ],
    );
  }
}
