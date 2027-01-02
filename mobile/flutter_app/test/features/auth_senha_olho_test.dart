import 'package:erp_techsolutions_mobile/shared/ui/password_reveal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  Future<void> abre(WidgetTester tester, {bool enabled = true}) =>
      tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PasswordReveal(
              enabled: enabled,
              builder: (obscured, eye) => TextField(
                obscureText: obscured,
                decoration: InputDecoration(suffixIcon: eye),
              ),
            ),
          ),
        ),
      );
  bool escondida(WidgetTester tester) =>
      tester.widget<TextField>(find.byType(TextField)).obscureText;

  testWidgets('a senha nasce escondida; o olho mostra e esconde', (
    tester,
  ) async {
    await abre(tester);
    await tester.enterText(find.byType(TextField), 'segredo');
    expect(escondida(tester), isTrue);

    await tester.tap(find.byTooltip('Mostrar senha'));
    await tester.pump();
    expect(escondida(tester), isFalse);
    expect(find.text('segredo'), findsOneWidget);

    await tester.tap(find.byTooltip('Ocultar senha'));
    await tester.pump();
    expect(escondida(tester), isTrue);
  });

  testWidgets('durante a entrada o olho não responde', (tester) async {
    await abre(tester, enabled: false);
    await tester.tap(find.byKey(const Key('senha-olho')));
    await tester.pump();
    expect(escondida(tester), isTrue);
  });
}
