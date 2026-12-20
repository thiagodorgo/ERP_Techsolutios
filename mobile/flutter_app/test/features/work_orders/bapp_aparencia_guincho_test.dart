// B-APP-APARENCIA (F2) — a execução do guincho, seção Vistorias
// (`execucao-guincho-3opcoes.reference.html`). Desde o B-APP-TEMAS o layout é
// um só, o A ("Fiel à tela de hoje"); os grupos que corriam a B e a C ficam
// registrados como substituídos, no lugar de cada um. Ficam: a vista única no
// guincho e no prestador, a cor do passo concluído
// (`P-APP-TEMA-SUCESSO-TERTIARY`), os passos com acento e as peças do kit.
import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_stepper.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _keyA = ValueKey('bsan314-fase-entrega');

Future<void> _pump(
  WidgetTester t,
  String estado, {
  GuinchoCenario? cenario,
  Size size = const Size(800, 3000),
}) async {
  fixarTela(t, size);
  // Um app novo por chamada: o ProviderScope anterior sai da árvore.
  await t.pumpWidget(const SizedBox.shrink());
  await t.pumpWidget(await guinchoApp(cenario ?? GuinchoCenario.of(estado)));
  await t.pumpAndSettle();
}

/// O contraste WCAG de [c] sobre o branco.
double _contrastOnWhite(Color c) {
  double ch(double x) =>
      x <= 0.03928 ? x / 12.92 : math.pow((x + 0.055) / 1.055, 2.4).toDouble();
  final l = 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  return 1.05 / (l + 0.05);
}

void main() {
  // Grupo "despacho" (GD1-A/B/C, GD2-B/C, GD3): escolhia a vista pela
  // preferência e esperava o cofre dela. A preferência saiu (B-APP-TEMAS);
  // substituído pelos dois casos abaixo.
  group('vista única', () {
    testWidgets('GD1. a execução do guincho abre na vista de hoje', (t) async {
      await _pump(t, 'rota');
      expect(find.byKey(_keyA), findsOneWidget);
    });

    testWidgets('GD2. OS de prestador mostra o Checklist, sem as fases do '
        'guincho', (t) async {
      await _pump(
        t,
        'rota',
        cenario: GuinchoCenario(
          runs: [guinchoColeta()],
          order: guinchoOrder(type: WorkOrderServiceType.provider),
        ),
      );
      expect(find.byKey(_keyA), findsNothing);
      expect(find.text('Checklist'), findsOneWidget);
    });
  });

  // Grupos "opção B — Guiada por fases" (GB1 a GB15b) e "opção C — Coleta ×
  // Entrega lado a lado" (GC1 a GC15b): as vistas B e C saíram (B-APP-TEMAS).
  // Substituídos pelos casos da vista de hoje em
  // test/features/work_orders/bsan314_guincho_entrega_test.dart e
  // test/features/work_orders/bguifid1_detalhe_e_checkin_test.dart.
  //
  // GX1, GX2, GX4, GX5 e GX6-B/C mediam a B e a C; substituídos pelos mesmos
  // arquivos. GX7 (registro de aparências) e GX8 (escolha no Perfil):
  // substituídos por test/features/bapp_temas_source_guard_test.dart:T-06 e
  // test/features/bapp_temas_test.dart:T-04.
  group('regras da vista', () {
    testWidgets('GX3. passo concluído na cor de sucesso do tema e o título '
        'dos cartões no texto do tema (P-APP-TEMA-SUCESSO-TERTIARY)', (
      t,
    ) async {
      await _pump(t, 'rota');
      final circle = t.widget<Container>(
        find
            .descendant(
              of: find.byKey(const Key('wo-step-0')),
              matching: find.byType(Container),
            )
            .first,
      );
      expect(
        (circle.decoration! as BoxDecoration).color,
        PsCores.claro.sucesso,
      );
      final label = t.widget<Text>(
        find.descendant(
          of: find.byKey(const Key('wo-step-0')),
          matching: find.byType(Text),
        ),
      );
      expect(label.style?.color, PsCores.claro.sucesso);
      final title = t.renderObject<RenderParagraph>(
        find.descendant(of: find.byKey(_keyA), matching: find.text('Entrega')),
      );
      expect(title.text.style?.color, PsCores.claro.texto);
      expect(find.byType(WorkOrderStepper), findsOneWidget);
    });
  });

  group('kit', () {
    testWidgets('GK1. a barra fixa sem texto de apoio desenha como antes; com '
        'ele, o texto vem acima das ações', (t) async {
      Widget bar({String? text}) => MaterialApp(
        home: Scaffold(
          body: MobileStickyBar(
            supportingText: text,
            children: [
              Expanded(
                child: FilledButton(onPressed: () {}, child: const Text('Ir')),
              ),
            ],
          ),
        ),
      );
      await t.pumpWidget(bar());
      expect(find.byType(Text), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(MobileStickyBar),
          matching: find.byType(Column),
        ),
        findsNothing,
      );
      await t.pumpWidget(bar(text: 'Leve o veículo.'));
      expect(
        t.getRect(find.text('Leve o veículo.')).bottom,
        lessThanOrEqualTo(t.getRect(find.text('Ir')).top),
      );
    });

    testWidgets('GK2. as peças do kit passam no contraste AA, isoladas', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      await t.pumpWidget(
        MaterialApp(
          theme: ErpMobileTheme.light(),
          home: Scaffold(
            body: ListView(
              children: [
                const MobilePhaseTimeline(
                  title: 'Vistorias do guincho',
                  nodes: [
                    MobilePhaseNode(
                      title: 'Vistoria de coleta',
                      state: MobilePhaseState.done,
                      marker: Icons.check,
                      meta: 'Vistoria de veículo leve · 3 de 3 obrigatórios',
                    ),
                    MobilePhaseNode(
                      title: 'Vistoria de entrega',
                      state: MobilePhaseState.todo,
                      marker: Icons.local_shipping_outlined,
                      meta: 'Não iniciada',
                    ),
                  ],
                ),
                Row(
                  children: [
                    Expanded(
                      child: MobilePhaseCard(
                        label: 'Coleta',
                        statusLabel: 'Pronta',
                        statusTone: PillTone.info,
                        value: '3/3',
                        valueSuffix: 'obrigatórios',
                        progress: 1,
                        meta: 'Concluída',
                        metaEmphasis: 'na fila',
                        actionLabel: 'Ver',
                        actionSemanticLabel: 'Ver vistoria de coleta',
                        onAction: () {},
                      ),
                    ),
                  ],
                ),
                const MobileRequirementList(
                  items: [
                    MobileRequirement(MobileRequirementState.met, 'Feito'),
                    MobileRequirement(MobileRequirementState.pending, 'Falta'),
                    MobileRequirement(MobileRequirementState.unmet, 'Não'),
                    MobileRequirement(MobileRequirementState.info, 'Informa'),
                    MobileRequirement(MobileRequirementState.queued, 'Fila'),
                  ],
                ),
                MobileStickyBar(
                  supportingText: 'Conclua a vistoria de entrega.',
                  supportingTextColor: PsCores.claro.atencao,
                  children: [
                    Expanded(
                      child: FilledButton(
                        onPressed: () {},
                        child: const Text('Abrir'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
      await expectLater(t, meetsGuideline(textContrastGuideline));
      // O `textContrastGuideline` pula o texto com `semanticsLabel` (medido:
      // um `Text` com rótulo próprio e cor de 1,9:1 passa). Então o contraste
      // de cada texto das peças é medido também pela cor, contra o branco do
      // cartão: 4,5:1 (AA, texto pequeno). Fora da conta: a pílula e o botão
      // cheio, que são do kit de antes, e os ícones (glifos, não texto).
      final pieces = find.byWidgetPredicate(
        (w) =>
            w is MobilePhaseTimeline ||
            w is MobilePhaseCard ||
            w is MobileRequirementList ||
            w is MobileStickyBar,
      );
      final low = <String>[];
      for (final p in t.renderObjectList<RenderParagraph>(
        find.descendant(of: pieces, matching: find.byType(RichText)),
      )) {
        final excluded = find.ancestor(
          of: find.byElementPredicate((e) => e.renderObject == p),
          matching: find.byWidgetPredicate(
            (w) => w is MobilePill || w is FilledButton || w is Icon,
          ),
        );
        if (excluded.evaluate().isNotEmpty) continue;
        void visit(InlineSpan span, Color? inherited) {
          final color = span.style?.color ?? inherited;
          if (span is TextSpan) {
            final text = span.text ?? '';
            if (text.trim().isNotEmpty && color != null) {
              final ratio = _contrastOnWhite(color);
              if (ratio < 4.5) {
                low.add('"$text" ${ratio.toStringAsFixed(2)}:1');
              }
            }
            for (final c in span.children ?? const <InlineSpan>[]) {
              visit(c, color);
            }
          }
        }

        visit(p.text, null);
      }
      expect(low, isEmpty, reason: low.join(r' | '));
      handle.dispose();
    });

    testWidgets('GK3. a borda tracejada é desenhada em pedaços, na cor de '
        'informação do tema', (t) async {
      await t.pumpWidget(
        MaterialApp(
          theme: ErpMobileTheme.light(),
          home: const Center(
            child: MobileDashedBorder(child: SizedBox(width: 120, height: 48)),
          ),
        ),
      );
      // O traço é desenhado em pedaços (um contínuo seria 1 só).
      expect(
        find.byType(MobileDashedBorder),
        paints
          ..path(color: PsCores.claro.informacao)
          ..path(color: PsCores.claro.informacao)
          ..path(color: PsCores.claro.informacao),
      );
    });
  });

  // Conferência visual da F2 (orquestrador, `conf-visual-f2-orq.md`). CV2-2
  // (selo da C), CV2-3 (links da B) e CV2-4 (tracejado da B) mediam vistas que
  // saíram (B-APP-TEMAS); o tracejado segue no GK3 deste arquivo.
  group('conferência visual F2', () {
    setUpAll(loadRoboto);

    testWidgets('CV2-1. os passos dizem "Início" e "Conclusão", com acento', (
      t,
    ) async {
      await _pump(t, 'rota');
      final steps = find.byType(WorkOrderStepper);
      expect(
        find.descendant(of: steps, matching: find.text('Início')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: steps, matching: find.text('Conclusão')),
        findsOneWidget,
      );
      expect(find.text('Inicio'), findsNothing);
      expect(find.text('Conclusao'), findsNothing);
    });
  });
}
