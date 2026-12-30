import 'package:flutter/material.dart';

import '../../../shared/ui/campo_kit.dart';

/// Casco aprovado da coleta. O controlador da vistoria fornece os campos e
/// as ações do modelo, inclusive os anexos já gravados no aparelho.
class ChecklistColetaTela extends StatelessWidget {
  const ChecklistColetaTela({
    required this.titulo,
    required this.onVoltar,
    this.identificacao,
    this.situacao = CampoSituacao.normal,
    this.campos = const [],
    this.progresso,
    this.rodape,
    this.onTentarDeNovo,
    this.etapaOs = 2,
    super.key,
  });

  final String titulo;
  final String? identificacao;
  final CampoSituacao situacao;
  final List<Widget> campos;
  final Widget? progresso;
  final Widget? rodape;
  final VoidCallback onVoltar;
  final VoidCallback? onTentarDeNovo;
  final int etapaOs;

  @override
  Widget build(BuildContext context) {
    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: titulo,
        subtitulo: identificacao,
        selo: situacao.bloqueiaConteudo
            ? null
            : const CampoSelo('Guincho', CampoTom.informacao),
        onVoltar: onVoltar,
      ),
      passos: CampoPassos(nomes: CampoPassos.guincho, atual: etapaOs),
      rotuloCarregando: 'Carregando a vistoria',
      tituloErro: 'Não foi possível abrir a vistoria',
      textoErro: 'Confira a conexão e tente de novo.',
      textoSemAcesso: 'Fale com o responsável pelo pátio.',
      onTentarDeNovo: onTentarDeNovo,
      onVoltarSemAcesso: onVoltar,
      corpo: [
        if (progresso != null) progresso!,
        if (campos.isEmpty)
          const CampoVazio(
            icone: Icons.fact_check_outlined,
            titulo: 'Nenhum campo nesta vistoria',
          ),
        for (final campo in campos)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: campo,
          ),
      ],
      rodape: rodape,
    );
  }
}
