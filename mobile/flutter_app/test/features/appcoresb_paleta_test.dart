import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

double contraste(Color a, Color b) {
  final x = a.computeLuminance();
  final y = b.computeLuminance();
  return (math.max(x, y) + 0.05) / (math.min(x, y) + 0.05);
}

void main() {
  final temas = [PsCores.claro, PsCores.escuro, PsCores.altoContrasteCores];
  test('opção B: valores dos três temas', () {
    final esperado = [
      [
        0xFFF6F4EE,
        0xFFFFFFFF,
        0xFFECE8DE,
        0xFFD9D3C5,
        0xFF24211B,
        0xFF5D574B,
        0xFFFFFFFF,
        0xFF24211B,
      ],
      [
        0xFF171512,
        0xFF24211C,
        0xFF312D26,
        0xFF4A443A,
        0xFFE9E3D6,
        0xFFB5AC9B,
        0xFF171512,
        0xFFE9E3D6,
      ],
      [
        0xFF000000,
        0xFF000000,
        0xFF1A1A1A,
        0xFFFFFFFF,
        0xFFFFFFFF,
        0xFFFFFFFF,
        0xFF000000,
        0xFFFFFFFF,
      ],
    ];
    for (var i = 0; i < temas.length; i++) {
      final c = temas[i];
      expect(
        [
          c.fundo,
          c.superficie,
          c.superficie2,
          c.borda,
          c.texto,
          c.textoMudo,
          c.cabecalho,
          c.sobreCabecalho,
        ],
        esperado[i].map(Color.new).toList(),
        reason: 'tema $i',
      );
    }
  });

  test('cores de situação e contraste dos tokens utilizados', () {
    final valores = [
      [
        0xFF0B4F8A,
        0xFFDCECFA,
        0xFF5B2A9D,
        0xFFECE2FB,
        0xFF075E5A,
        0xFFD3F1EC,
        0xFF14602F,
        0xFFD9F2E0,
        0xFF8A3B00,
        0xFFFFE6D0,
        0xFFA3180F,
        0xFFFBDDDA,
      ],
      [
        0xFFA3CFFF,
        0xFF16384F,
        0xFFD0BAFF,
        0xFF3A2A60,
        0xFF84E2D6,
        0xFF11423F,
        0xFF8FE5A8,
        0xFF1A442D,
        0xFFFFC08A,
        0xFF4F2C12,
        0xFFFFB3A9,
        0xFF57231E,
      ],
      [
        0xFF7FC4FF,
        0xFF7FC4FF,
        0xFFD9B8FF,
        0xFFD9B8FF,
        0xFF5FF0E0,
        0xFF5FF0E0,
        0xFF5CFF6E,
        0xFF5CFF6E,
        0xFFFFB000,
        0xFFFFB000,
        0xFFFF8A7C,
        0xFFFF8A7C,
      ],
    ];
    for (var i = 0; i < temas.length; i++) {
      final c = temas[i];
      final cores = [
        c.informacao,
        c.informacaoFundo,
        c.pendente,
        c.pendenteFundo,
        c.noLocal,
        c.noLocalFundo,
        c.sucesso,
        c.sucessoFundo,
        c.atencao,
        c.atencaoFundo,
        c.erro,
        c.erroFundo,
      ];
      expect(
        cores,
        valores[i].map(Color.new).toList(),
        reason: 'situações tema $i',
      );
      final pares = <String, (Color, Color)>{
        'texto/fundo': (c.texto, c.fundo),
        'texto/superfície': (c.texto, c.superficie),
        'texto mudo/superfície': (c.textoMudo, c.superficie),
        'texto mudo/superfície2': (c.textoMudo, c.superficie2),
        'cabeçalho': (c.sobreCabecalho, c.cabecalho),
        'ação': (c.sobreAcao, c.acao),
        'link': (c.link, c.superficie),
        for (var j = 0; j < cores.length; j += 2)
          'situação $j': (c.textoSobreEstado(cores[j]), cores[j + 1]),
      };
      for (final e in pares.entries) {
        expect(
          contraste(e.value.$1, e.value.$2),
          greaterThanOrEqualTo(4.5),
          reason: 'tema $i ${e.key}',
        );
      }
      expect(contraste(c.textoMudo, c.superficie), greaterThanOrEqualTo(3));
      expect(contraste(c.textoMudo, c.superficie2), greaterThanOrEqualTo(3));
    }
  });

  test('situações de OS mantêm texto e tom próprios', () {
    expect(WorkOrderStatus.scheduled.label, 'Agendada');
    expect(
      pillToneFromStatus(WorkOrderStatus.scheduled.statusTone),
      PillTone.info,
    );
    expect(
      pillToneFromStatus(WorkOrderStatus.enRoute.statusTone),
      PillTone.purple,
    );
    expect(
      pillToneFromStatus(WorkOrderStatus.arrived.statusTone),
      PillTone.local,
    );
    expect(
      pillToneFromStatus(WorkOrderStatus.inService.statusTone),
      PillTone.local,
    );
    expect(
      pillToneFromStatus(WorkOrderStatus.completed.statusTone),
      PillTone.done,
    );
  });

  testWidgets('pílulas renderizam bloco cheio e texto preto no contraste', (
    t,
  ) async {
    for (final tone in [
      PillTone.scheduled,
      PillTone.purple,
      PillTone.local,
      PillTone.done,
      PillTone.warning,
      PillTone.danger,
    ]) {
      await t.pumpWidget(
        MaterialApp(
          theme: ErpMobileTheme.highContrast(),
          home: Scaffold(
            body: MobilePill(label: 'Situação', tone: tone),
          ),
        ),
      );
      final texto = t.widget<Text>(find.text('Situação'));
      final box = t.widget<Container>(
        find
            .descendant(
              of: find.byType(MobilePill),
              matching: find.byType(Container),
            )
            .first,
      );
      expect(texto.style!.color, PsCores.altoContrasteCores.sobreAcao);
      expect(
        (box.decoration! as BoxDecoration).color,
        MobilePill.colorsFor(tone, PsCores.altoContrasteCores).$1,
      );
    }
  });
}
