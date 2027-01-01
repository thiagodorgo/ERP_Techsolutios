import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:erp_techsolutions_mobile/shared/ui/theme_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'field_web_unified_test.dart' show UnifiedTab;

void main() {
  for (final yard in [true, false]) {
    testWidgets('D01-T6 aparência web ${yard ? 'pátio' : 'guincho'}', (
      t,
    ) async {
      final tab = (await t.runAsync(() async {
        final tab = UnifiedTab(yard: yard, tow: !yard);
        await tab.enter();
        return tab;
      }))!;
      await t.pumpWidget(
        ProviderScope(
          overrides: [
            fieldWebSessionProvider.overrideWithValue(tab.session),
            connectivityBridgeProvider.overrideWith((ref) {}),
            themeModeStoreProvider.overrideWithValue(InMemoryThemeModeStore()),
          ],
          child: const FieldWebApp(),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byTooltip('Aparência'), findsOneWidget);
      await t.tap(find.byTooltip('Aparência'));
      await t.pumpAndSettle();
      expect(find.byType(ThemeSelector), findsOneWidget);
      for (final name in ['light', 'dark', 'highContrast']) {
        await t.tap(find.byKey(Key('theme-option-$name')));
        await t.pumpAndSettle();
        final context = t.element(find.byType(ThemeSelector));
        expect(
          ProviderScope.containerOf(
            context,
          ).read(themeModeProvider).requireValue.mode.name,
          name,
        );
      }
      await t.pumpWidget(const SizedBox.shrink());
    });
  }
}
