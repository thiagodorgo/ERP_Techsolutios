import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _AuthFalso extends AuthNotifier {
  _AuthFalso(this.aviso);
  final bool aviso;
  @override
  Future<AuthState> build() async => aviso
      ? const AuthState(
          status: AuthStatus.unauthenticated,
          safeNotice: 'Senha alterada.',
        )
      : const AuthState(
          status: AuthStatus.expired,
          safeError: 'Sessão expirada.',
        );
}

double _contraste(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return (math.max(x, y) + 0.05) / (math.min(x, y) + 0.05);
}

void main() {
  for (final aviso in [false, true]) {
    testWidgets('Login HC mostra ${aviso ? 'sucesso' : 'erro'} legível', (
      t,
    ) async {
      await t.pumpWidget(
        ProviderScope(
          overrides: [authStateProvider.overrideWith(() => _AuthFalso(aviso))],
          child: MaterialApp(
            theme: ErpMobileTheme.highContrast(),
            home: const LoginScreen(),
          ),
        ),
      );
      await t.pumpAndSettle();
      final key = Key(aviso ? 'login-aviso' : 'login-erro');
      final container = t.widget<Container>(find.byKey(key));
      final bg = (container.decoration! as BoxDecoration).color!;
      final label = t.widget<Text>(
        find.text(aviso ? 'Senha alterada.' : 'Sessão expirada.'),
      );
      expect(_contraste(label.style!.color!, bg), greaterThanOrEqualTo(4.5));
    });
  }

  test('prazos do detalhe têm tinta legível em fundo cheio', () {
    final c = PsCores.altoContrasteCores;
    for (final tom in [PillTone.done, PillTone.danger, PillTone.warning]) {
      final (fundo, _, tinta) = detalheOsPrazoCores(tom, c);
      expect(
        _contraste(tinta, fundo),
        greaterThanOrEqualTo(4.5),
        reason: '$tom',
      );
    }
  });

  test('caixa e interruptor usam neutros e borda de controle legível', () {
    for (final tema in [
      ErpMobileTheme.light(),
      ErpMobileTheme.dark(),
      ErpMobileTheme.highContrast(),
    ]) {
      final c = tema.extension<PsCores>()!;
      final marcado = <WidgetState>{WidgetState.selected};
      expect(tema.checkboxTheme.fillColor!.resolve(marcado), isNot(c.acao));
      expect(tema.switchTheme.trackColor!.resolve(marcado), isNot(c.acao));
      final borda = tema.switchTheme.trackOutlineColor!.resolve(
        <WidgetState>{},
      )!;
      expect(_contraste(borda, c.superficie2), greaterThanOrEqualTo(3));
    }
  });

  for (final (nome, tema) in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('alto contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets('chip de situação trata local e roxo no tema $nome', (
      tester,
    ) async {
      final c = tema.extension<PsCores>()!;
      await tester.pumpWidget(
        MaterialApp(
          theme: tema,
          home: const Material(
            child: Column(
              children: [
                OperationalStatusChip(label: 'No local', status: 'local'),
                OperationalStatusChip(label: 'A caminho', status: 'purple'),
              ],
            ),
          ),
        ),
      );

      for (final (rotulo, cor) in [
        ('No local', c.noLocal),
        ('A caminho', c.pendente),
      ]) {
        final chip = tester.widget<Chip>(
          find.ancestor(of: find.text(rotulo), matching: find.byType(Chip)),
        );
        expect(chip.side!.color, cor, reason: rotulo);
        expect(chip.backgroundColor, c.fundoDe(cor), reason: rotulo);
        expect(chip.labelStyle!.color, c.textoSobreFundoDe(cor));
        expect(
          _contraste(chip.labelStyle!.color!, chip.backgroundColor!),
          greaterThanOrEqualTo(4.5),
          reason: rotulo,
        );
      }
    });
  }
}
