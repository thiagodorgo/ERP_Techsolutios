import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_letra.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('escala semântica mantém os valores e a ordem', () {
    expect(PsLetra.escala, [22, 17, 16, 14, 12]);
    expect(PsLetra.tituloTela, 22);
    expect(PsLetra.tituloCartao, 17);
    expect(PsLetra.corpo, 16);
    expect(PsLetra.rotulo, 14);
    expect(PsLetra.legenda, 12);
  });

  for (final entry in <String, ThemeData>{
    'claro': ErpMobileTheme.light(),
    'escuro': ErpMobileTheme.dark(),
    'alto contraste': ErpMobileTheme.highContrast(),
  }.entries) {
    test('mapa tipográfico no tema ${entry.key}', () {
      final t = entry.value.textTheme;
      final tamanhos = <String, (TextStyle?, double)>{
        'headlineMedium': (t.headlineMedium, 22),
        'headlineSmall': (t.headlineSmall, 22),
        'titleLarge': (t.titleLarge, 22),
        'titleMedium': (t.titleMedium, 17),
        'bodyLarge': (t.bodyLarge, 16),
        'titleSmall': (t.titleSmall, 16),
        'bodyMedium': (t.bodyMedium, 14),
        'labelLarge': (t.labelLarge, 14),
        'bodySmall': (t.bodySmall, 12),
        'labelMedium': (t.labelMedium, 12),
        'labelSmall': (t.labelSmall, 12),
      };
      for (final e in tamanhos.entries) {
        expect(e.value.$1?.fontSize, e.value.$2, reason: e.key);
        expect(PsLetra.escala, contains(e.value.$1?.fontSize), reason: e.key);
      }
    });
  }
}
