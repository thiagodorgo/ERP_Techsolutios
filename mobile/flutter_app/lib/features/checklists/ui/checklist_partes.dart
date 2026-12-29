import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../../work_orders/domain/work_order_steps.dart';
import '../domain/checklist_models.dart';
import '../../../shared/theme/ps_letra.dart';

/// B-APP-GUINCHO-ENXUTO F2 — a vistoria de coleta e de entrega em 4 partes.
///
/// Só agrupa os campos que o modelo já tem: nada é inventado, nada some. Parte
/// sem campo não entra no contador.
enum ParteVistoria {
  veiculo('Veículo', 'Ver o veículo', Icons.directions_car_outlined),
  avarias('Avarias', 'Marcar avarias', Icons.car_repair_outlined),
  fotos('Fotos', 'Tirar as fotos', Icons.photo_camera_outlined),
  assinatura('Assinatura', 'Colher a assinatura', Icons.draw_outlined);

  const ParteVistoria(this.rotulo, this.acao, this.icone);

  /// Nome da parte no contador.
  final String rotulo;

  /// Texto do botão que leva até esta parte.
  final String acao;
  final IconData icone;
}

class GrupoVistoria {
  const GrupoVistoria(this.parte, this.campos);

  final ParteVistoria parte;
  final List<MobileChecklistField> campos;
}

/// Pátio e genérica continuam numa lista só.
bool vistoriaUsaPartes(MobileChecklistRunKind kind) =>
    kind == MobileChecklistRunKind.collection ||
    kind == MobileChecklistRunKind.delivery;

/// Sem `default` de propósito: um tipo novo não compila sem escolher a parte.
ParteVistoria parteDoCampo(MobileChecklistFieldType tipo) => switch (tipo) {
  MobileChecklistFieldType.damageMap => ParteVistoria.avarias,
  MobileChecklistFieldType.photoUpload ||
  MobileChecklistFieldType.beforeAfter => ParteVistoria.fotos,
  MobileChecklistFieldType.signature => ParteVistoria.assinatura,
  MobileChecklistFieldType.text ||
  MobileChecklistFieldType.number ||
  MobileChecklistFieldType.boolean ||
  MobileChecklistFieldType.singleChoice ||
  MobileChecklistFieldType.multiChoice ||
  MobileChecklistFieldType.vehicleSelector ||
  MobileChecklistFieldType.observation ||
  MobileChecklistFieldType.acknowledgement ||
  MobileChecklistFieldType.unsupported => ParteVistoria.veiculo,
};

/// Agrupa na ordem das partes, mantendo dentro de cada uma a ordem recebida.
List<GrupoVistoria> agruparPartes(List<MobileChecklistField> campos) => [
  for (final parte in ParteVistoria.values)
    if (campos.any((c) => parteDoCampo(c.type) == parte))
      GrupoVistoria(parte, [
        for (final c in campos)
          if (parteDoCampo(c.type) == parte) c,
      ]),
];

/// Os quatro passos do guincho no alto da vistoria.
const passosDoGuincho = ['Coleta', 'Rota', 'Entrega', 'Conclusão'];

/// Qual dos quatro está aceso: a regra dos passos da OS
/// ([buildWorkOrderSteps]), encurtada. `4` é tudo feito.
int passoDoGuinchoNaVistoria(
  WorkOrderStatus situacao,
  MobileChecklistRunKind kind,
) {
  final passos = buildWorkOrderSteps(
    WorkOrderServiceType.tow,
    situacao.isFinal ? situacao : WorkOrderStatus.inService,
    towLeg: kind == MobileChecklistRunKind.delivery
        ? TowLeg.delivery
        : TowLeg.collection,
  );
  final ativo = passos.indexWhere((p) => p.isActive);
  // Início, Rota coleta, Coleta | Rota entrega | Entrega | Conclusão.
  return ativo < 0 ? 4 : const [0, 0, 0, 1, 2, 3][ativo];
}

/// "2 de 4 · Avarias" e as barrinhas do andamento.
class VistoriaParteIndicador extends StatelessWidget {
  const VistoriaParteIndicador({
    required this.atual,
    required this.total,
    required this.rotulo,
    super.key,
  });

  final int atual;
  final int total;
  final String rotulo;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Row(
      children: [
        Expanded(
          child: Text(
            '${atual + 1} de $total · $rotulo',
            style: TextStyle(
              fontSize: PsLetra.corpo,
              fontWeight: FontWeight.w700,
              color: c.texto,
            ),
          ),
        ),
        const SizedBox(width: PsMedidas.espaco8),
        ExcludeSemantics(
          child: Row(
            children: [
              for (var i = 0; i < total; i++)
                Container(
                  width: 22,
                  height: 6,
                  margin: const EdgeInsets.only(left: PsMedidas.espaco4),
                  decoration: BoxDecoration(
                    color: i < atual
                        ? c.sucesso
                        : i == atual
                        ? c.acao
                        : c.borda,
                    borderRadius: BorderRadius.circular(3),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

/// Placa (mascarada pelo servidor), modelo e cor do veículo atendido. Só
/// aparece o que a OS traz; sem nada, não há cartão.
class VistoriaVeiculoCard extends StatelessWidget {
  const VistoriaVeiculoCard({this.placa, this.modelo, this.cor, super.key});

  final String? placa;
  final String? modelo;
  final String? cor;

  static bool temDados(String? placa, String? modelo, String? cor) =>
      placa != null || modelo != null || cor != null;

  @override
  Widget build(BuildContext context) {
    final rotuloModelo = modelo != null && cor != null
        ? 'Modelo e cor'
        : modelo != null
        ? 'Modelo'
        : 'Cor';
    final modeloCor = [?modelo, ?cor].join(', ');
    return PsCard(
      padding: const EdgeInsets.all(PsMedidas.espaco16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (placa != null) _linha(context, 'Placa', placa!, grande: true),
          if (placa != null && modeloCor.isNotEmpty)
            const SizedBox(height: PsMedidas.espaco12),
          if (modeloCor.isNotEmpty) _linha(context, rotuloModelo, modeloCor),
        ],
      ),
    );
  }

  Widget _linha(
    BuildContext context,
    String rotulo,
    String valor, {
    bool grande = false,
  }) {
    final c = context.psCores;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          rotulo,
          style: TextStyle(fontSize: PsLetra.rotulo, color: c.textoMudo),
        ),
        Text(
          valor,
          style:
              (grande
                      ? const TextStyle(fontSize: PsLetra.tituloTela)
                      : const TextStyle(fontSize: PsLetra.corpo))
                  .copyWith(fontWeight: FontWeight.w700, color: c.texto),
        ),
      ],
    );
  }
}

/// A barra fixa de baixo: o que falta (só na última parte) e o botão único.
class VistoriaRodape extends StatelessWidget {
  const VistoriaRodape({required this.botao, this.falta, super.key});

  final Widget botao;
  final String? falta;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    // Com o teclado aberto o aviso cede o espaço ao campo que está sendo escrito.
    final mostraFalta =
        falta != null && MediaQuery.viewInsetsOf(context).bottom == 0;
    return Container(
      decoration: BoxDecoration(
        color: c.superficie,
        border: Border(
          top: BorderSide(color: c.borda, width: c.larguraBorda),
        ),
      ),
      padding: const EdgeInsets.fromLTRB(
        PsMedidas.margemTela,
        PsMedidas.espaco12,
        PsMedidas.margemTela,
        PsMedidas.espaco12,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (mostraFalta)
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 72),
              child: SingleChildScrollView(
                child: Padding(
                  padding: const EdgeInsets.only(bottom: PsMedidas.espaco8),
                  child: Text(
                    falta!,
                    style: TextStyle(
                      fontSize: PsLetra.rotulo,
                      fontWeight: FontWeight.w600,
                      color: c.texto,
                    ),
                  ),
                ),
              ),
            ),
          botao,
        ],
      ),
    );
  }
}
