import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/tow_intake_form.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'field_web_session_test.dart' show Transport, enter;
import 'guincho/field_tow_web_test.dart' show Harness, ControlledTowApi;
import 'guincho/field_tow_web_test.dart' as tow;

class Orders extends ControlledTowApi {
  Orders(Harness harness)
    : super(harness, tow.order(WorkOrderStatus.inService));
  int reads = 0;
  @override
  Future<List<WorkOrder>> orders() async {
    reads++;
    return [
      current,
      current.copyWith(localId: 'wo-2', serverId: 'wo-2', code: 'OS-002'),
    ];
  }

  @override
  Future<WorkOrder> order(String id) async => current.copyWith(
    localId: id,
    serverId: id,
    code: id == 'wo-1' ? 'OS-001' : 'OS-002',
  );
}

void main() {
  late Harness harness;
  late Orders api;
  late Transport transport;
  setUp(() {
    harness = Harness();
    api = Orders(harness);
    transport = Transport()..tow = true;
  });
  tearDown(() => harness.dispose());

  Future<ProviderContainer> mount(
    WidgetTester tester, {
    bool shell = false,
  }) async {
    tester.view.physicalSize = const Size(1200, 1800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final session = (await tester.runAsync(() => enter(transport)))!;
    final container = ProviderContainer(
      overrides: [
        fieldWebSessionProvider.overrideWithValue(session),
        connectivitySourceProvider.overrideWithValue(harness.source),
        themeModeStoreProvider.overrideWithValue(InMemoryThemeModeStore()),
        fieldTowWebDestinationProvider.overrideWithValue(
          (_, _, _) => FieldTowWebHomeScreen(api: api),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: shell
            ? const FieldWebApp()
            : MaterialApp(home: FieldTowWebHomeScreen(api: api)),
      ),
    );
    await tester.pumpAndSettle();
    if (shell) {
      await tester.tap(find.text('Guincho'));
      await tester.pumpAndSettle();
    }
    return container;
  }

  Future<void> intake(WidgetTester tester, String code) async {
    await tester.tap(find.text(code));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Concluir com a pré-entrada'));
    await tester.pumpAndSettle();
  }

  testWidgets('G01 Sair cancela sem perder pre-entrada', (tester) async {
    await mount(tester, shell: true);
    await intake(tester, 'OS-001');
    await tester.enterText(find.byType(TextField).first, 'RASCUNHO');
    await tester.tap(find.byTooltip('Sair'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    await tester.tap(find.text('Ficar aqui'));
    await tester.pumpAndSettle();
    expect(find.text('RASCUNHO'), findsOneWidget);
    await tester.tap(find.byTooltip('Sair'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Descartar'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('field-enter')), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('G03 voltar preserva rascunho por OS', (tester) async {
    await mount(tester);
    await intake(tester, 'OS-001');
    await tester.enterText(find.byType(TextField).first, 'RASCUNHO');
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await intake(tester, 'OS-002');
    expect(find.text('RASCUNHO'), findsNothing);
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).draft.drvNumber,
      isEmpty,
    );
    expect(
      tester
          .widget<TowIntakeForm>(find.byType(TowIntakeForm))
          .draft
          .vehicle
          .plate,
      isEmpty,
    );
    await tester.enterText(find.byType(TextField).first, 'OUTRA OS');
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await intake(tester, 'OS-001');
    expect(find.text('RASCUNHO'), findsOneWidget);
    expect(find.text('OUTRA OS'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('M01 casca aplica escuro e alto contraste', (tester) async {
    final container = await mount(tester, shell: true);
    for (final mode in [AppThemeMode.dark, AppThemeMode.highContrast]) {
      await container.read(themeModeProvider.notifier).setMode(mode);
      await tester.pumpAndSettle();
      final theme = tester.widget<MaterialApp>(find.byType(MaterialApp)).theme!;
      final expected = mode == AppThemeMode.dark
          ? ErpMobileTheme.dark()
          : ErpMobileTheme.highContrast();
      expect(theme.colorScheme, expected.colorScheme);
    }
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('M02 atualiza aos 15 minutos sem fechar preenchimento', (
    tester,
  ) async {
    await mount(tester);
    await intake(tester, 'OS-001');
    await tester.enterText(find.byType(TextField).first, 'RASCUNHO');
    final before = api.reads;
    await tester.pump(const Duration(minutes: 15));
    await tester.pumpAndSettle();
    expect(api.reads, greaterThan(before));
    expect(find.text('RASCUNHO'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('M02 aba escondida para relogio e reconexao atualiza', (
    tester,
  ) async {
    await mount(tester);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    final before = api.reads;
    await tester.pump(const Duration(minutes: 30));
    expect(api.reads, before);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(api.reads, greaterThan(before));
    harness.source.emit(NetworkStatus.offline);
    await tester.pumpAndSettle();
    final offline = api.reads;
    await tester.pump(const Duration(minutes: 15));
    expect(api.reads, offline);
    harness.source.emit(NetworkStatus.online);
    await tester.pumpAndSettle();
    expect(api.reads, greaterThan(offline));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final revoked in [false, true]) {
    testWidgets('G01 encerramento pelo servidor avisa sem impedir $revoked', (
      tester,
    ) async {
      final container = await mount(tester, shell: true);
      await intake(tester, 'OS-001');
      await tester.enterText(find.byType(TextField).first, 'NÃO ENVIADO');
      final session = container.read(fieldWebSessionProvider);
      await tester.runAsync(() async {
        try {
          if (revoked) {
            transport.bootstrapStatus = 403;
            await session.reloadAccess();
          } else {
            transport.expired = true;
            transport.refreshStatus = 401;
            await session.createClient().get('/protected');
          }
        } catch (_) {}
      });
      await tester.pumpAndSettle();
      expect(find.byType(TowIntakeForm), findsNothing);
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.textContaining('trabalho não enviado'), findsOneWidget);
      expect(session.access, isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('G03 outra sessao nao recebe rascunho', (tester) async {
    final container = await mount(tester);
    await intake(tester, 'OS-001');
    await tester.enterText(find.byType(TextField).first, 'PRIMEIRA SESSÃO');
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(home: FieldTowWebHomeScreen(api: Orders(harness))),
      ),
    );
    await tester.pumpAndSettle();
    await intake(tester, 'OS-001');
    expect(find.text('PRIMEIRA SESSÃO'), findsNothing);
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).draft.drvNumber,
      isEmpty,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
