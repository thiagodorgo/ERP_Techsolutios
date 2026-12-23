// B-APP-PERDA-DE-CAMPO parte 2 — captura "parte1": o cartão da OS encalhada
// ("Tentar de novo", sem "Descartar") na tela Sincronização, nos 3 temas, com
// a Roboto do repositório e o tema real. Refaz a captura do #1165 (que veio sem
// fonte e sem o tema). Só grava quando `ERP_CAPTURAS_DIR` está definida.

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../capturas/captura_helper.dart';

SyncAction _encalhada() => SyncAction(
  clientActionId: 'acao-1',
  tenantId: 'tenant-demo',
  userId: 'u-demo',
  type: WorkOrderSyncActionTypes.create,
  payload: const {
    'local_id': 'wo-local-1',
    'title': 'Remoção na avenida',
    'customer_name': 'Cliente Exemplo',
    'service_address': 'Rua Um, 10',
    'priority': 'normal',
  },
  status: SyncStatus.failed,
  createdAt: DateTime.utc(2026, 12, 23, 12),
  retryCount: 5,
  lastErrorCode: 'SYNC_INTERRUPTED',
  lastSafeError: 'O envio não foi confirmado pelo servidor.',
);

Widget _app(ThemeData theme) {
  final router = GoRouter(
    initialLocation: '/sync',
    routes: [GoRoute(path: '/sync', builder: (_, _) => const SyncScreen())],
  );
  final base = theme;
  ButtonStyle comLetra(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve({}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return ProviderScope(
    overrides: [
      syncActionStoreProvider.overrideWithValue(
        InMemorySyncActionStore([_encalhada()]),
      ),
      currentSyncUserIdProvider.overrideWithValue('u-demo'),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(),
      ),
      bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: base.copyWith(
          filledButtonTheme: FilledButtonThemeData(
            style: comLetra(base.filledButtonTheme.style),
          ),
          outlinedButtonTheme: OutlinedButtonThemeData(
            style: comLetra(base.outlinedButtonTheme.style),
          ),
          chipTheme: base.chipTheme.copyWith(
            labelStyle: base.chipTheme.labelStyle?.copyWith(
              fontFamily: 'Roboto',
            ),
          ),
          textButtonTheme: TextButtonThemeData(
            style: comLetra(base.textButtonTheme.style),
          ),
        ),
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
      ),
    ),
  );
}

void main() {
  final skip = capturasDir == null;

  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

  group('capturas parte1 (OS encalhada)', () {
    for (final tema in AppThemeMode.values) {
      testWidgets('parte1-${tema.name}', skip: skip, (t) async {
        fixarTela(t, const Size(390, 812));
        await t.pumpWidget(_app(temaDe(tema)));
        await t.pumpAndSettle();
        expect(find.text('Tentar de novo'), findsOneWidget);
        expect(find.text('Descartar'), findsNothing);
        await capturar(t, 'parte1-${tema.name}');
      });
    }
  });
}
