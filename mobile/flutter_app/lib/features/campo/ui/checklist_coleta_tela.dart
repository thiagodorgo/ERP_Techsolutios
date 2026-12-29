import 'package:flutter/material.dart';

import '../../../shared/theme/erp_mobile_theme.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../checklists/ui/vehicle_asset_helper.dart';
import 'campo_kit.dart';

/// Tipo da avaria marcada no mapa.
enum TipoAvaria { amassado, risco, quebrado }

extension TipoAvariaX on TipoAvaria {
  String get rotulo => switch (this) {
    TipoAvaria.amassado => 'Amassado',
    TipoAvaria.risco => 'Risco',
    TipoAvaria.quebrado => 'Quebrado',
  };

  CampoTom get tom => switch (this) {
    TipoAvaria.amassado => CampoTom.atencao,
    TipoAvaria.risco => CampoTom.informacao,
    TipoAvaria.quebrado => CampoTom.erro,
  };
}

/// Uma avaria marcada: a vista, o ponto (0–1 na foto) e o tipo.
class AvariaMarcada {
  const AvariaMarcada({
    required this.vista,
    required this.x,
    required this.y,
    required this.tipo,
  });

  final String vista;
  final double x;
  final double y;
  final TipoAvaria tipo;
}

/// Os tipos de veículo com foto no app (assets do checklist aprovado).
const tiposDeVeiculo = <(String, String)>[
  ('sedan', 'Carro'),
  ('pickup', 'Picape'),
  ('van', 'Van'),
  ('truck', 'Caminhão'),
  ('bus', 'Ônibus'),
  ('motorcycle', 'Moto'),
];

String nomeDoTipo(String tipo) => tiposDeVeiculo
    .firstWhere(
      (t) => t.$1 == VehicleAssetHelper.assetFolder(tipo),
      orElse: () => tiposDeVeiculo.first,
    )
    .$2;

const _nomesVista = {
  'left': 'Lateral esquerda',
  'right': 'Lateral direita',
  'front': 'Frente',
  'back': 'Traseira',
};

/// As 8 fotos do veículo, na ordem da maquete.
const fotosDoVeiculo = [
  'Frente',
  'Traseira',
  'Lat. esq.',
  'Lat. dir.',
  'Painel',
  'Hodôm.',
  'Chave',
  'Avaria',
];

/// A foto do tipo de veículo numa vista. As fotos do projeto têm fundo
/// branco e ficam em fundo branco também no tema escuro (decisão da maquete).
class FotoDoVeiculo extends StatelessWidget {
  const FotoDoVeiculo({
    required this.tipo,
    required this.vista,
    this.altura = 56,
    super.key,
  });

  final String tipo;
  final String vista;
  final double altura;

  /// O fundo das fotos é a superfície do tema claro (branca) em QUALQUER
  /// tema pessoal, de propósito: a maquete aprovada do checklist de coleta
  /// (artefato 37d335d8, quadro de notas, item 0) pede as fotos reais do
  /// projeto "em fundo branco também no tema escuro", porque os PNGs em
  /// assets/images têm fundo branco e ficariam recortados num fundo escuro.
  static final Color _fundoDasFotos =
      ErpMobileTheme.light().colorScheme.surface;

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: _fundoDasFotos,
    child: SizedBox(
      height: altura,
      width: double.infinity,
      child: Image.asset(
        VehicleAssetHelper.assetPath(tipo, vista),
        fit: BoxFit.contain,
        excludeFromSemantics: true,
        errorBuilder: (_, _, _) => const Icon(Icons.directions_car_outlined),
      ),
    ),
  );
}

/// B-LEG-M10-07 — Checklist de coleta (checklist-coleta.png aprovado,
/// maquete 37d335d8): etapas, Placa e Odômetro, Tipo de veículo, Vista 360°
/// com 4 ângulos, Mapa de avarias com marcadores e legenda, Fotos x/8 e o
/// "Continuar" fixo, que avisa o que falta em vez de ficar apagado.
class ChecklistColetaTela extends StatelessWidget {
  const ChecklistColetaTela({
    required this.codigoOs,
    required this.cliente,
    required this.tipoVeiculo,
    this.entrega = false,
    this.placa = '',
    this.odometro = '',
    this.vista = 'left',
    this.avarias = const [],
    this.fotos = const [],
    this.faltando = const [],
    this.concluidoNoAparelho,
    this.situacao = CampoSituacao.normal,
    this.onPlaca,
    this.onOdometro,
    this.onTrocarTipo,
    this.onVista,
    this.onMarcarAvaria,
    this.onVerAvarias,
    this.onFoto,
    this.onContinuar,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    super.key,
  });

  final String codigoOs;
  final String cliente;
  final String tipoVeiculo;

  /// `true` = "Checklist de Entrega" (mesmo layout, etapa 5).
  final bool entrega;
  final String placa;
  final String odometro;
  final String vista;
  final List<AvariaMarcada> avarias;

  /// Situação de cada uma das 8 fotos (lista vazia = nenhuma feita).
  final List<CampoFotoSituacao> fotos;

  /// O que falta para continuar (aparece em vermelho no topo).
  final List<String> faltando;

  /// Hora em que o checklist foi concluído e ficou no aparelho.
  final String? concluidoNoAparelho;
  final CampoSituacao situacao;
  final ValueChanged<String>? onPlaca;
  final ValueChanged<String>? onOdometro;
  final VoidCallback? onTrocarTipo;
  final ValueChanged<String>? onVista;

  /// Toque no mapa: ponto (0–1) na vista atual.
  final void Function(double x, double y)? onMarcarAvaria;
  final VoidCallback? onVerAvarias;
  final ValueChanged<int>? onFoto;
  final VoidCallback? onContinuar;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;

  int get _feitas =>
      fotos.where((f) => f != CampoFotoSituacao.adicionar).length;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final c = Theme.of(context).colorScheme;
    final faltaOdometro = faltando.any((f) => f.contains('odômetro'));
    final faltaFotos = faltando.any((f) => f.contains('fotos'));
    final nesta = avarias.where((a) => a.vista == vista).toList();
    final nomeVista = _nomesVista[vista] ?? vista;

    Widget campo(
      String id,
      String rotulo,
      String valor,
      ValueChanged<String>? on, {
      bool erro = false,
      TextInputType? teclado,
      String? dica,
    }) => Expanded(
      child: TextFormField(
        key: Key('checklist-$id'),
        initialValue: valor,
        onChanged: on,
        keyboardType: teclado,
        decoration: InputDecoration(
          labelText: '$rotulo *',
          hintText: dica,
          errorText: erro ? 'Obrigatório' : null,
          border: const OutlineInputBorder(),
        ),
      ),
    );

    final mapa = CampoCartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Mapa de avarias',
                  style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              Text('Toque para marcar', style: t.labelMedium),
            ],
          ),
          const SizedBox(height: 8),
          Semantics(
            label:
                '$nomeVista (${nomeDoTipo(tipoVeiculo)}) com ${nesta.length} avaria(s) marcada(s) nesta vista. Toque para marcar.',
            button: true,
            excludeSemantics: true,
            child: LayoutBuilder(
              builder: (context, box) {
                const altura = 170.0;
                return GestureDetector(
                  onTapUp: (d) => onMarcarAvaria?.call(
                    (d.localPosition.dx / box.maxWidth).clamp(0, 1),
                    (d.localPosition.dy / altura).clamp(0, 1),
                  ),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: Stack(
                      children: [
                        FotoDoVeiculo(
                          tipo: tipoVeiculo,
                          vista: vista,
                          altura: altura,
                        ),
                        for (var i = 0; i < nesta.length; i++)
                          Positioned(
                            left: nesta[i].x * box.maxWidth - 12,
                            top: nesta[i].y * altura - 12,
                            child: _Marca(numero: i + 1, tipo: nesta[i].tipo),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 12,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              for (final tipo in TipoAvaria.values)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.circle,
                      size: 10,
                      color: campoTom(context, tipo.tom).frente,
                    ),
                    const SizedBox(width: 4),
                    Text(tipo.rotulo, style: t.labelMedium),
                  ],
                ),
              TextButton(
                style: TextButton.styleFrom(
                  minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
                ),
                onPressed: onVerAvarias ?? () {},
                child: Text('${avarias.length} avaria(s) ›'),
              ),
            ],
          ),
        ],
      ),
    );

    final grade = CampoCartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Fotos do veículo',
                  style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              Text(
                '$_feitas/${fotosDoVeiculo.length}',
                style: t.labelLarge?.copyWith(
                  color: faltaFotos ? c.error : null,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (var i = 0; i < fotosDoVeiculo.length; i++)
                CampoFoto(
                  rotulo: 'Foto ${fotosDoVeiculo[i]}',
                  situacao: i < fotos.length
                      ? fotos[i]
                      : CampoFotoSituacao.adicionar,
                  destaqueErro:
                      faltaFotos &&
                      (i >= fotos.length ||
                          fotos[i] == CampoFotoSituacao.adicionar),
                  onTap: () => onFoto?.call(i),
                ),
            ],
          ),
        ],
      ),
    );

    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: entrega ? 'Checklist de Entrega' : 'Checklist de Coleta',
        subtitulo: '$codigoOs · $cliente',
        selo: situacao.bloqueiaConteudo
            ? null
            : (seloEnvio(situacao) ??
                  CampoSelo(
                    entrega ? 'Entrega' : 'Guincho',
                    entrega ? CampoTom.sucesso : CampoTom.informacao,
                  )),
        rotuloVoltar: 'Voltar para a OS',
        onVoltar: onVoltar,
      ),
      passos: CampoPassos(nomes: CampoPassos.guincho, atual: entrega ? 4 : 2),
      rotuloCarregando: 'Carregando o checklist',
      tituloErro: 'Não foi possível abrir o checklist',
      textoErro:
          'O modelo não veio. Confira a internet e tente de novo. O que já foi preenchido continua no aparelho.',
      textoSemAcesso:
          'Seu perfil não pode fazer checklist. Fale com o administrador da sua organização.',
      onTentarDeNovo: onTentarDeNovo,
      onVerFila: onVerFila,
      naFila: _feitas,
      corpo: [
        if (faltando.isNotEmpty)
          CampoFaixa(
            tom: CampoTom.erro,
            icone: Icons.error_outline,
            destaque: 'Falta preencher para continuar:',
            texto: '${faltando.join(' e ')}.',
          ),
        if (situacao == CampoSituacao.offline)
          const CampoFaixa(
            tom: CampoTom.atencao,
            icone: Icons.cloud_off_outlined,
            destaque: 'Sem conexão.',
            texto:
                'Pode seguir: tudo fica salvo no aparelho e vai quando a internet voltar.',
          ),
        if (situacao == CampoSituacao.desatualizado)
          const CampoFaixa(
            tom: CampoTom.atencao,
            icone: Icons.warning_amber_outlined,
            destaque: 'O modelo do checklist mudou na central.',
            texto: 'O que você preencheu fica; os itens novos aparecem no fim.',
          ),
        if (concluidoNoAparelho != null)
          CampoCartaoSituacao(
            tom: CampoTom.pendente,
            icone: Icons.pending_actions_outlined,
            titulo: 'Checklist salvo no aparelho',
            texto:
                'Concluído às $concluidoNoAparelho. Vai para a central quando a conexão voltar ($_feitas fotos).',
          ),
        CampoCartaoEnvio(situacao: situacao, oQue: 'Checklist'),
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              campo('placa', 'Placa', placa, onPlaca),
              const SizedBox(width: 10),
              campo(
                'odometro',
                'Odômetro',
                odometro,
                onOdometro,
                erro: faltaOdometro,
                teclado: TextInputType.number,
                dica: 'km',
              ),
            ],
          ),
        ),
        CampoCartao(
          child: Row(
            children: [
              Expanded(child: Text('Tipo de veículo', style: t.bodyMedium)),
              Flexible(
                child: Text(
                  nomeDoTipo(tipoVeiculo),
                  style: t.bodyLarge?.copyWith(fontWeight: FontWeight.w700),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 6),
              const CampoChip('via cadastro'),
              TextButton(
                style: TextButton.styleFrom(
                  minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
                ),
                onPressed: onTrocarTipo ?? () {},
                child: const Text(
                  'Trocar',
                  semanticsLabel: 'Trocar o tipo de veículo',
                ),
              ),
            ],
          ),
        ),
        const CampoSecao('Vista do veículo · vistoria 360°'),
        Semantics(
          container: true,
          label: 'Ângulo da vistoria',
          child: Row(
            children: [
              for (final v in VehicleAssetHelper.views)
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 3),
                    child: Semantics(
                      selected: v == vista,
                      button: true,
                      label: VehicleAssetHelper.viewLabels[v],
                      excludeSemantics: true,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(10),
                        onTap: () => onVista?.call(v),
                        child: Container(
                          constraints: const BoxConstraints(
                            minHeight: campoAlvoMinimo,
                          ),
                          padding: const EdgeInsets.all(4),
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(
                              color: v == vista ? c.primary : c.outlineVariant,
                              width: v == vista ? 2 : 1,
                            ),
                          ),
                          child: Column(
                            children: [
                              FotoDoVeiculo(
                                tipo: tipoVeiculo,
                                vista: v,
                                altura: 36,
                              ),
                              const SizedBox(height: 2),
                              Text(
                                VehicleAssetHelper.viewLabels[v]!,
                                style: t.labelSmall,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 12),
        mapa,
        grade,
      ],
      rodape: concluidoNoAparelho != null
          ? CampoRodape(
              botao: CampoBotaoPrincipal(
                rotulo: 'Ver fila de envio',
                icone: Icons.sync,
                secundario: true,
                onPressed: onVerFila ?? () {},
              ),
            )
          : CampoRodape(
              botao: CampoBotaoPrincipal(
                rotulo: 'Continuar',
                onPressed: onContinuar ?? () {},
              ),
            ),
    );
  }
}

class _Marca extends StatelessWidget {
  const _Marca({required this.numero, required this.tipo});

  final int numero;
  final TipoAvaria tipo;

  @override
  Widget build(BuildContext context) {
    final cores = campoTom(context, tipo.tom);
    return Container(
      width: 24,
      height: 24,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: cores.frente,
        shape: BoxShape.circle,
        border: Border.all(color: cores.fundo, width: 2),
      ),
      child: Text(
        '$numero',
        style: TextStyle(
          color: cores.fundo,
          fontSize: PsLetra.legenda,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

/// Folha "Marcar avaria": tipo (Amassado, Risco, Quebrado), observação
/// opcional, "Cancelar" e "Foto e salvar".
class MarcarAvariaFolha extends StatelessWidget {
  const MarcarAvariaFolha({
    required this.vista,
    required this.tipo,
    this.observacao = '',
    this.onTipo,
    this.onObservacao,
    this.onSalvar,
    super.key,
  });

  final String vista;
  final TipoAvaria? tipo;
  final String observacao;
  final ValueChanged<TipoAvaria>? onTipo;
  final ValueChanged<String>? onObservacao;
  final VoidCallback? onSalvar;

  @override
  Widget build(BuildContext context) => CampoFolha(
    titulo: 'Marcar avaria',
    texto: '${_nomesVista[vista] ?? vista} · ponto tocado no mapa.',
    children: [
      Semantics(
        container: true,
        label: 'Tipo da avaria',
        child: SegmentedButton<TipoAvaria>(
          emptySelectionAllowed: true,
          showSelectedIcon: false,
          segments: [
            for (final t in TipoAvaria.values)
              ButtonSegment(value: t, label: Text(t.rotulo)),
          ],
          selected: {?tipo},
          onSelectionChanged: (s) {
            if (s.isNotEmpty) onTipo?.call(s.first);
          },
        ),
      ),
      const SizedBox(height: 12),
      TextFormField(
        key: const Key('avaria-observacao'),
        initialValue: observacao,
        onChanged: onObservacao,
        decoration: const InputDecoration(
          labelText: 'Observação (opcional)',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: 12),
      Row(
        children: [
          Expanded(
            child: CampoBotaoPrincipal(
              rotulo: 'Cancelar',
              secundario: true,
              onPressed: () => Navigator.of(context).maybePop(),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            flex: 2,
            child: CampoBotaoPrincipal(
              rotulo: 'Foto e salvar',
              icone: Icons.photo_camera_outlined,
              onPressed: tipo == null ? null : (onSalvar ?? () {}),
            ),
          ),
        ],
      ),
    ],
  );
}

/// Folha "Tipo de veículo": veio do cadastro; trocar troca as 4 fotos.
class TipoVeiculoFolha extends StatelessWidget {
  const TipoVeiculoFolha({required this.tipo, this.onEscolher, super.key});

  final String tipo;
  final ValueChanged<String>? onEscolher;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    final atual = VehicleAssetHelper.assetFolder(tipo);
    return CampoFolha(
      titulo: 'Tipo de veículo',
      texto:
          'Veio do cadastro. Troque só se estiver errado; as fotos das vistas mudam junto.',
      children: [
        GridView.count(
          crossAxisCount: 3,
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          mainAxisSpacing: 8,
          crossAxisSpacing: 8,
          childAspectRatio: 1.05,
          children: [
            for (final t in tiposDeVeiculo)
              Semantics(
                button: true,
                selected: t.$1 == atual,
                label: t.$2,
                excludeSemantics: true,
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () => onEscolher?.call(t.$1),
                  child: Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: t.$1 == atual ? c.primary : c.outlineVariant,
                        width: t.$1 == atual ? 2 : 1,
                      ),
                    ),
                    child: Column(
                      children: [
                        FotoDoVeiculo(tipo: t.$1, vista: 'left', altura: 48),
                        const SizedBox(height: 4),
                        Text(t.$2),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 12),
        CampoBotaoPrincipal(
          rotulo: 'Fechar',
          secundario: true,
          onPressed: () => Navigator.of(context).maybePop(),
        ),
      ],
    );
  }
}
