import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../data/checklist_repository.dart';
import '../domain/checklist_comparison.dart';
import '../domain/checklist_models.dart';
import '../../../shared/theme/ps_letra.dart';

/// B-APP-GUINCHO-ENXUTO F3 — o que mudou entre a coleta e a entrega, lido só do
/// que está guardado no aparelho. Sem a coleta aqui, não há comparação: lista
/// vazia nunca é lida como "sem avaria".

/// A lista do que foi marcado, numerada. Com [novas], cada item leva o selo.
class ListaAvarias extends StatelessWidget {
  const ListaAvarias({
    required this.marcadores,
    this.novas = false,
    this.inicio = 0,
    super.key,
  });

  final List<MobileChecklistMarker> marcadores;
  final bool novas;

  /// Quantas vieram antes, para a numeração continuar.
  final int inicio;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < marcadores.length; i++)
          Padding(
            padding: const EdgeInsets.only(top: PsMedidas.espaco8),
            child: Row(
              children: [
                CircleAvatar(
                  radius: 12,
                  backgroundColor: c.texto,
                  child: Text(
                    '${inicio + i + 1}',
                    style: TextStyle(
                      fontSize: PsLetra.legenda,
                      fontWeight: FontWeight.w700,
                      color: c.superficie,
                    ),
                  ),
                ),
                const SizedBox(width: PsMedidas.espaco12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        marcadores[i].label ?? 'Avaria',
                        style: TextStyle(
                          fontSize: PsLetra.corpo,
                          fontWeight: FontWeight.w700,
                          color: c.texto,
                        ),
                      ),
                      if (marcadores[i].description != null)
                        Text(
                          marcadores[i].description!,
                          style: TextStyle(
                            fontSize: PsLetra.rotulo,
                            color: c.textoMudo,
                          ),
                        ),
                    ],
                  ),
                ),
                if (novas)
                  const MobilePill(label: 'Nova', tone: PillTone.danger),
              ],
            ),
          ),
      ],
    );
  }
}

class _Comparacao {
  const _Comparacao({
    required this.novas,
    this.coleta = const [],
    this.mudancas = const [],
    this.comparouRespostas = false,
    this.comparouAvarias = false,
    this.coletaConcluida = false,
  });

  /// As marcadas na vistoria de entrega.
  final List<MobileChecklistMarker> novas;
  final List<MobileChecklistMarker> coleta;
  final List<String> mudancas;
  final bool comparouRespostas;
  final bool comparouAvarias;
  final bool coletaConcluida;
}

class EntregaDiferencasCard extends ConsumerWidget {
  const EntregaDiferencasCard({
    required this.workOrderId,
    required this.runId,
    required this.schema,
    required this.respostas,
    required this.avariasVistas,
    required this.mapaDaColeta,
    this.onAbrirAvarias,
    super.key,
  });

  final String workOrderId;
  final VoidCallback? onAbrirAvarias;

  /// A vistoria de entrega aberta.
  final String runId;

  /// O modelo da entrega e as respostas que estão na tela agora.
  final MobileChecklistSchema schema;
  final Map<String, MobileChecklistAnswer> respostas;

  /// A parte Avarias da entrega já foi aberta.
  final bool avariasVistas;

  /// Guarda, por modelo da coleta, se ele tem mapa: o quadro redesenha a cada
  /// resposta e o modelo não pode ser buscado de novo em cada uma.
  final Map<String, Future<bool>> mapaDaColeta;

  bool _temMapa(MobileChecklistSchema? s) =>
      s?.fields.any((f) => f.type == MobileChecklistFieldType.damageMap) ??
      false;

  Future<_Comparacao> _comparar(ChecklistRepository repo) async {
    final novas = await repo.getMarkers(runId);
    final busca = await repo.lookupRunByKind(
      workOrderId: workOrderId,
      kind: MobileChecklistRunKind.collection,
    );
    final coleta = busca.run;
    if (coleta == null || busca.hasUnknownKindRun) {
      return _Comparacao(novas: novas);
    }
    final marcadas = await repo.getMarkers(coleta.localId);
    // Sem marca e sem ter sido concluída aqui, a coleta pode ter sido feita em
    // outro aparelho: não é "sem avaria", é não saber.
    final concluida = coleta.status == MobileChecklistRunStatus.completed;
    if (!concluida && marcadas.isEmpty && coleta.answers.isEmpty) {
      return _Comparacao(novas: novas);
    }
    final mapaNaColeta =
        marcadas.isNotEmpty ||
        (concluida &&
            await mapaDaColeta.putIfAbsent(
              coleta.checklistId,
              () async => _temMapa(await repo.getSchema(coleta.checklistId)),
            ));
    return _Comparacao(
      novas: novas,
      coleta: marcadas,
      mudancas: _mudancas(coleta),
      comparouRespostas: true,
      comparouAvarias: mapaNaColeta,
      coletaConcluida: concluida,
    );
  }

  /// Só o que foi respondido nas duas fases e mudou; foto muda por natureza e
  /// o mapa é a lista de marcadores.
  List<String> _mudancas(MobileChecklistRun coleta) {
    const fora = {
      MobileChecklistFieldType.photoUpload,
      MobileChecklistFieldType.beforeAfter,
      MobileChecklistFieldType.damageMap,
    };
    final campos = {for (final f in schema.fields) f.id: f};
    String legivel(MobileChecklistField campo, String valor) {
      for (final o in campo.options ?? const <MobileChecklistFieldOption>[]) {
        if (o.value == valor) return o.label;
      }
      return valor;
    }

    return [
      for (final d in compareChecklistRuns(
        schema: schema,
        collection: coleta,
        delivery: coleta.copyWith(answers: respostas),
      ))
        if (!fora.contains(campos[d.fieldId]!.type) &&
            (coleta.answers[d.fieldId]?.hasValue ?? false) &&
            (respostas[d.fieldId]?.hasValue ?? false))
          '${d.label}: antes ${legivel(campos[d.fieldId]!, d.collectionValue)}, '
              'agora ${legivel(campos[d.fieldId]!, d.deliveryValue)}',
    ];
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repo = ref.watch(checklistRepositoryProvider);
    return FutureBuilder<_Comparacao>(
      future: _comparar(repo),
      builder: (context, snapshot) {
        final dados = snapshot.data;
        if (dados == null) {
          return snapshot.hasError
              ? const _Faixa(
                  'Não foi possível comparar agora',
                  PillTone.neutral,
                )
              : const SizedBox.shrink();
        }
        return _corpo(context, dados);
      },
    );
  }

  /// O mesmo aviso no primeiro passo e no passo das avarias.
  static Widget _faixaAvarias(int n, bool nenhuma) => _Faixa(
    switch (n) {
      0 when !nenhuma => 'Avarias não conferidas',
      0 => 'Nenhuma avaria nova depois da coleta',
      1 => '1 avaria nova depois da coleta',
      _ => '$n avarias novas depois da coleta',
    },
    n > 0
        ? PillTone.danger
        : nenhuma
        ? PillTone.done
        : PillTone.neutral,
  );

  Widget _corpo(BuildContext context, _Comparacao d) {
    final temMapa = _temMapa(schema);
    final n = d.novas.length;
    final nenhuma = d.coletaConcluida && avariasVistas;
    final abrir = onAbrirAvarias;
    if (abrir != null) {
      return InkWell(
        key: const Key('vistoria-resumo-avarias'),
        onTap: abrir,
        borderRadius: BorderRadius.circular(10),
        child: Semantics(
          button: true,
          child: d.comparouAvarias
              ? n == 0 && !nenhuma
                    ? const _Faixa('0 avarias novas', PillTone.neutral)
                    : _faixaAvarias(n, nenhuma)
              : const _Faixa(
                  'Avarias: comparação indisponível',
                  PillTone.neutral,
                ),
        ),
      );
    }
    return PsCard(
      padding: const EdgeInsets.all(PsMedidas.espaco16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!d.comparouRespostas || (temMapa && !d.comparouAvarias))
            const _Faixa('Não foi possível comparar agora', PillTone.neutral),
          if (temMapa && d.comparouAvarias) _faixaAvarias(n, nenhuma),
          if (d.coleta.isNotEmpty) ...[
            const _Titulo('Marcadas na coleta'),
            ListaAvarias(marcadores: d.coleta),
          ],
          if (d.novas.isNotEmpty) ...[
            const _Titulo('Marcadas na entrega'),
            ListaAvarias(
              marcadores: d.novas,
              novas: d.comparouAvarias,
              inicio: d.coleta.length,
            ),
          ],
          if (d.mudancas.isNotEmpty) ...[
            const _Titulo('Respostas que mudaram'),
            for (final m in d.mudancas)
              Padding(
                padding: const EdgeInsets.only(top: PsMedidas.espaco4),
                child: Text(m),
              ),
          ],
        ],
      ),
    );
  }
}

class _Titulo extends StatelessWidget {
  const _Titulo(this.texto);

  final String texto;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: PsMedidas.espaco12),
    child: Text(
      texto,
      style: TextStyle(
        fontSize: PsLetra.rotulo,
        fontWeight: FontWeight.w700,
        color: context.psCores.textoMudo,
      ),
    ),
  );
}

class _Faixa extends StatelessWidget {
  const _Faixa(this.texto, this.tom);

  final String texto;
  final PillTone tom;

  @override
  Widget build(BuildContext context) {
    final (fundo, frente) = MobilePill.colorsFor(tom, context.psCores);
    return Container(
      constraints: const BoxConstraints(minHeight: 48),
      alignment: Alignment.centerLeft,
      padding: const EdgeInsets.all(PsMedidas.espaco12),
      decoration: BoxDecoration(
        color: fundo,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        texto,
        style: TextStyle(fontWeight: FontWeight.w700, color: frente),
      ),
    );
  }
}
