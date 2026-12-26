import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/features/auth/splash_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_layout.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

double _ratio(Color a, Color b) {
  final x = a.computeLuminance();
  final y = b.computeLuminance();
  return (math.max(x, y) + .05) / (math.min(x, y) + .05);
}

void main() {
  final temas = {
    'claro': ErpMobileTheme.light(),
    'escuro': ErpMobileTheme.dark(),
    'alto contraste': ErpMobileTheme.highContrast(),
  };
  for (final entry in temas.entries) {
    final c = entry.value.extension<PsCores>()!;
    test(
      '${entry.key}: cores genéricas não usam amarelo e bordas são legíveis',
      () {
        final cs = entry.value.colorScheme;
        expect(
          cs.primary,
          isNot(c.acao),
          reason: 'ícones e controles genéricos',
        );
        expect(cs.primaryContainer, isNot(c.acao), reason: 'fundos genéricos');
        expect(_ratio(cs.onPrimary, cs.primary), greaterThanOrEqualTo(4.5));
        expect(_ratio(cs.outline, c.superficie), greaterThanOrEqualTo(3));
        expect(
          _ratio(cs.outlineVariant, c.superficie),
          greaterThanOrEqualTo(3),
        );
        final selected = <WidgetState>{WidgetState.selected};
        final unchecked = <WidgetState>{};
        final checkbox = entry.value.checkboxTheme;
        final checkedFill = checkbox.fillColor!.resolve(selected)!;
        expect(_ratio(checkedFill, c.superficie), greaterThanOrEqualTo(3));
        expect(
          _ratio(checkbox.checkColor!.resolve(selected)!, checkedFill),
          greaterThanOrEqualTo(3),
        );
        expect(
          _ratio(checkbox.side!.color, c.superficie),
          greaterThanOrEqualTo(3),
        );
        final toggle = entry.value.switchTheme;
        final selectedTrack = toggle.trackColor!.resolve(selected)!;
        final unselectedTrack = toggle.trackColor!.resolve(unchecked)!;
        expect(_ratio(selectedTrack, c.superficie), greaterThanOrEqualTo(3));
        expect(
          _ratio(toggle.thumbColor!.resolve(selected)!, selectedTrack),
          greaterThanOrEqualTo(3),
        );
        expect(
          _ratio(toggle.thumbColor!.resolve(unchecked)!, unselectedTrack),
          greaterThanOrEqualTo(3),
        );
        expect(
          _ratio(
            toggle.trackOutlineColor!.resolve(unchecked)!,
            unselectedTrack,
          ),
          greaterThanOrEqualTo(3),
        );
      },
    );
    testWidgets(
      '${entry.key}: etapas têm controle visível e não pintam de amarelo',
      (t) async {
        await t.pumpWidget(
          MaterialApp(
            theme: entry.value,
            home: const Scaffold(
              body: MobileShortSteps(
                labels: ['Feito', 'Agora', 'Depois'],
                current: 1,
              ),
            ),
          ),
        );
        final circles = find.descendant(
          of: find.byType(MobileShortSteps),
          matching: find.byType(Container),
        );
        expect(circles, findsNWidgets(3));
        final current = t.widget<Container>(circles.at(1));
        final currentColor = (current.decoration! as BoxDecoration).color!;
        expect(currentColor, isNot(c.acao));
        final text = t.widget<Text>(find.text('2'));
        expect(
          _ratio(text.style!.color!, currentColor),
          greaterThanOrEqualTo(4.5),
        );
        final upcoming = t.widget<Container>(circles.at(2));
        final decoration = upcoming.decoration! as BoxDecoration;
        expect(
          _ratio(decoration.border!.top.color, decoration.color!),
          greaterThanOrEqualTo(3),
        );
      },
    );
    testWidgets(
      '${entry.key}: ícones informativos e autoridade não usam amarelo',
      (t) async {
        await t.pumpWidget(
          MaterialApp(
            theme: entry.value,
            home: Scaffold(
              body: Column(
                children: [
                  const Expanded(
                    child: EmptyState(
                      icon: Icons.inbox,
                      title: 'Vazio',
                      message: 'Sem dados',
                    ),
                  ),
                  AuthorityEntryTile(
                    icon: Icons.article_outlined,
                    label: 'Entrada',
                    onTap: () {},
                  ),
                ],
              ),
            ),
          ),
        );
        final vazio = t.widget<Icon>(find.byIcon(Icons.inbox));
        final entrada = t.widget<Icon>(find.byIcon(Icons.article_outlined));
        expect(vazio.color, isNot(c.acao));
        expect(entrada.color, isNot(c.acao));
        expect(_ratio(entrada.color!, c.superficie), greaterThanOrEqualTo(3));
      },
    );
    testWidgets('${entry.key}: indicador de carregamento não usa amarelo', (
      t,
    ) async {
      await t.pumpWidget(
        MaterialApp(theme: entry.value, home: const SplashScreen()),
      );
      final linear = t.widget<LinearProgressIndicator>(
        find.byType(LinearProgressIndicator),
      );
      final circular = t.widget<CircularProgressIndicator>(
        find.byType(CircularProgressIndicator),
      );
      expect(linear.valueColor!.value, isNot(c.acao));
      expect(circular.color, isNot(c.acao));
      await t.pumpWidget(const SizedBox.shrink());
      expect(
        _ratio(linear.valueColor!.value!, linear.backgroundColor!),
        greaterThanOrEqualTo(3),
      );
      expect(_ratio(circular.color!, c.cabecalho), greaterThanOrEqualTo(3));
      await t.pump(const Duration(seconds: 3));
    });
  }
}
