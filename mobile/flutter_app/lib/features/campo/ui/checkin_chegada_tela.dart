import 'package:flutter/material.dart';

import '../domain/campo_os.dart';
import 'campo_kit.dart';
import 'campo_os_widgets.dart';

/// Etapa do check-in de chegada.
enum CheckinEtapa {
  /// Antes de sair: "Iniciar atendimento".
  iniciar,

  /// A caminho: "Cheguei no local".
  rota,

  /// O aparelho está no endereço: "Confirmar chegada".
  noEndereco,

  /// O aparelho está longe do endereço: "Ainda não" / "Confirmar assim".
  longe,

  /// A localização do aparelho está desligada: "Ativar a localização".
  semLocalizacao,
}

/// B-LEG-M10-07 — Check-in de chegada (checkin-chegada.png aprovado,
/// maquete 2affb3ba). Distância com "Abrir no GPS" no lugar do mapa (app
/// v1 sem mapa), o cartão da OS e o botão fixo, que é sempre a próxima coisa
/// a fazer. Nada aparece como feito antes de a central confirmar.
class CheckinChegadaTela extends StatelessWidget {
  const CheckinChegadaTela({
    required this.os,
    required this.etapa,
    this.situacao = CampoSituacao.normal,
    this.distancia,
    this.horaSaida,
    this.previsaoChegada,
    this.onIniciar,
    this.onCheguei,
    this.onConfirmarChegada,
    this.onAindaNao,
    this.onAtivarLocalizacao,
    this.onAbrirGps,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    super.key,
  });

  final CampoOs os;
  final CheckinEtapa etapa;
  final CampoSituacao situacao;

  /// "600 m · 2 min" ou "Você está a 40 m". Nulo: o backend não calcula.
  final String? distancia;
  final String? horaSaida;
  final String? previsaoChegada;
  final VoidCallback? onIniciar;
  final VoidCallback? onCheguei;
  final VoidCallback? onConfirmarChegada;
  final VoidCallback? onAindaNao;
  final VoidCallback? onAtivarLocalizacao;
  final VoidCallback? onAbrirGps;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  CampoSelo get _selo => switch (etapa) {
    CheckinEtapa.iniciar => const CampoSelo('A iniciar', CampoTom.neutro),
    CheckinEtapa.noEndereco => const CampoSelo('No local', CampoTom.informacao),
    _ => const CampoSelo('A caminho', CampoTom.atencao),
  };

  Widget? _cartaoEtapa() {
    if (situacao.noAparelho) return null;
    return switch (etapa) {
      CheckinEtapa.rota => CampoCartaoSituacao(
        tom: CampoTom.pendente,
        icone: Icons.navigation_outlined,
        titulo: 'A caminho${horaSaida == null ? '' : ' desde $horaSaida'}',
        texto: previsaoChegada == null
            ? null
            : 'Previsão de chegada $previsaoChegada.',
      ),
      CheckinEtapa.noEndereco => CampoCartaoSituacao(
        tom: CampoTom.sucesso,
        icone: Icons.gps_fixed,
        titulo: 'Você está no endereço',
        texto:
            '${distancia ?? 'Perto'} de ${os.endereco}. Confirme a chegada para abrir o checklist de coleta.',
      ),
      CheckinEtapa.longe => CampoCartaoSituacao(
        tom: CampoTom.atencao,
        icone: Icons.warning_amber_outlined,
        titulo: 'Você ainda está ${distancia ?? 'longe'} do endereço',
        texto:
            'Se já chegou (por exemplo, numa entrada de fundos), confirme assim mesmo: a central vê a distância registrada.',
      ),
      CheckinEtapa.semLocalizacao => const CampoCartaoSituacao(
        tom: CampoTom.erro,
        icone: Icons.gps_off,
        titulo: 'A localização do aparelho está desligada',
        texto:
            'Sem ela não dá para confirmar a chegada. Ative nas configurações do aparelho.',
      ),
      CheckinEtapa.iniciar => null,
    };
  }

  Widget _rodape(BuildContext context) {
    final offline = situacao == CampoSituacao.offline;
    final nota = offline
        ? 'Sem conexão: a etapa fica guardada no aparelho e vai quando a internet voltar.'
        : null;
    switch (etapa) {
      case CheckinEtapa.iniciar:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Iniciar atendimento',
            icone: Icons.navigation_outlined,
            onPressed: onIniciar ?? () {},
          ),
        );
      case CheckinEtapa.rota:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Cheguei no local',
            icone: Icons.flag_outlined,
            onPressed: onCheguei ?? () {},
          ),
        );
      case CheckinEtapa.noEndereco:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Confirmar chegada',
            icone: Icons.check,
            onPressed: onConfirmarChegada ?? () {},
          ),
        );
      case CheckinEtapa.longe:
        return CampoRodape(
          nota: nota,
          botao: Row(
            children: [
              SizedBox(
                width: 120,
                child: CampoBotaoPrincipal(
                  rotulo: 'Ainda não',
                  secundario: true,
                  onPressed: onAindaNao ?? () {},
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: CampoBotaoPrincipal(
                  rotulo: 'Confirmar assim',
                  icone: Icons.check,
                  onPressed: onConfirmarChegada ?? () {},
                ),
              ),
            ],
          ),
        );
      case CheckinEtapa.semLocalizacao:
        return CampoRodape(
          nota: nota,
          botao: CampoBotaoPrincipal(
            rotulo: 'Ativar a localização',
            icone: Icons.gps_fixed,
            onPressed: onAtivarLocalizacao ?? () {},
          ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final selo = seloEnvio(situacao) ?? _selo;
    final distTxt = situacao == CampoSituacao.offline
        ? 'Sem conexão'
        : etapa == CheckinEtapa.semLocalizacao
        ? 'Localização desligada'
        : (distancia ?? 'Veja no GPS do aparelho');
    final ajudaGps =
        etapa == CheckinEtapa.iniciar ||
        etapa == CheckinEtapa.rota ||
        situacao.noAparelho;
    final cartaoEtapa = _cartaoEtapa();
    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: etapa == CheckinEtapa.iniciar ? 'Início' : 'Rota coleta',
        subtitulo: '${os.codigo} · ${os.servico.split(' · ').first}',
        selo: situacao.bloqueiaConteudo ? null : selo,
        rotuloVoltar: 'Voltar para as OS',
        onVoltar: onVoltar,
      ),
      passos: CampoPassos(
        nomes: CampoPassos.guincho,
        atual: etapa == CheckinEtapa.iniciar ? 0 : 1,
      ),
      onTentarDeNovo: onTentarDeNovo,
      onVoltarSemAcesso: onVoltar,
      onVerFila: onVerFila,
      corpo: [
        CampoCartaoGps(
          distancia: distTxt,
          mostrarAjuda: ajudaGps,
          onAbrirGps: onAbrirGps,
        ),
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: onAtualizar,
          textoSemRede:
              'Sem conexão. Você pode seguir: o início e a chegada ficam guardados no aparelho e vão quando a internet voltar.',
        ),
        CampoCartaoEnvio(situacao: situacao, oQue: '"Iniciar atendimento"'),
        ?cartaoEtapa,
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CampoTopoOs(os: os, selo: selo),
              const Divider(height: 24),
              CampoGradeVeiculo(os.veiculo),
              const Divider(height: 24),
              CampoInfoLinha(icone: Icons.place_outlined, valor: os.endereco),
              CampoInfoLinha(icone: Icons.schedule, valor: os.janela),
            ],
          ),
        ),
      ],
      rodape: _rodape(context),
    );
  }
}
