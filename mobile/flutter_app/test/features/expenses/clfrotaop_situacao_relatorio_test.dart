// Situação do relatório de despesas lida no servidor: o devolvido reabre com o motivo, a pessoa corrige e
// reenvia o MESMO relatório, e nada do que esperava no aparelho se perde.
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_expense_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/expense_sync_pass.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_conflict_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_situation_sync.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_sync_entity_updater.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/services/expense_totals_calculator.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_report_detail_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-demo';
const _server = '11111111-1111-4111-8111-111111111111';
final _checked = DateTime.utc(2026, 12, 30, 18, 5);

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Demo'),
  enabledModules: [],
  permissions: PermissionSet({
    'expense_report:read_own',
    'expense_report:create',
    'expense_report:submit',
    'expense_receipt:attach',
  }),
);

class _Api implements ExpenseSituationApi {
  List<ExpenseSituation> answer = const [];
  bool offline = false;
  final asked = <List<String>>[];
  Future<void> Function()? during;

  @override
  Future<List<ExpenseSituation>> fetch(List<String> ids) async {
    asked.add(ids);
    await during?.call();
    if (offline) throw const ApiNetworkError();
    return answer;
  }
}

class _Queue extends InMemorySyncQueueRepository {
  bool full = false;

  @override
  Future<void> enqueue(SyncAction action) async {
    if (full) throw StateError('disk_full');
    await super.enqueue(action);
  }
}

class _Scene {
  _Scene._(this.queue, this.repository, this.api)
    : service = ExpenseSituationSyncService(
        queue: queue,
        repository: repository,
        api: api,
        now: () => _checked,
      );

  final _Queue queue;
  final LocalExpenseRepository repository;
  final _Api api;
  final ExpenseSituationSyncService service;
  late final String reportId;
  late final String itemId;

  ExpenseReport get report => repository.findReport(reportId)!;
  Future<List<SyncAction>> actions(String type) async =>
      (await queue.actionsForTenant(
        _tenant,
      )).where((action) => action.type == type).toList();

  Future<void> settle({String? except}) async {
    for (final action in await queue.actionsForTenant(_tenant)) {
      if (action.type == except) continue;
      await queue.update(action.copyWith(status: SyncStatus.synced));
    }
  }

  Future<SyncAction> withdrawal() async =>
      (await actions(ExpenseSyncActionTypes.itemWithdraw)).single;

  /// O envio de verdade, com o servidor respondendo por ação; devolve os tipos na ordem em que saíram.
  Future<List<String>> send([
    SyncActionResult Function(SyncAction action)? answer,
  ]) async {
    final sent = <String>[];
    await SyncReplayService(
      queue: queue,
      supportedActionTypes: ExpenseSyncActionTypes.backendSupported,
      entityUpdater: buildExpenseSyncEntityUpdater(repository),
      serverIdForReport: repository.serverIdForReport,
      api: CaptureBatchApi((batch) {
        sent.addAll(batch.map((action) => action.type));
        return [
          for (final action in batch)
            answer?.call(action) ??
                SyncActionResult(
                  clientActionId: action.clientActionId,
                  status: 'processed',
                  resultRef: 'srv-${action.payload['local_id']}',
                ),
        ];
      }),
    ).replayTenant(_tenant);
    return sent;
  }

  Future<void> returned() async {
    await repository.markItemSynced(reportId, itemId, 'srv-item');
    serverSays(ExpenseReportStatus.returned, reason: 'Valor errado');
    await service.refresh(_tenant);
  }

  Future<void> withdraw({String reason = 'Valor digitado errado'}) => repository
      .withdrawItem(reportId: reportId, itemId: itemId, reason: reason);

  Future<void> relaunch() => repository.addItem(
    reportId: reportId,
    categoryId: 'meal',
    amount: 35,
    city: '',
    vendorName: 'Restaurante',
  );

  void serverSays(ExpenseReportStatus status, {String? reason}) => api.answer =
      [ExpenseSituation(reportId: _server, status: status, reason: reason)];

  static Future<_Scene> submitted({ExpenseLocalStore? store}) async {
    final queue = _Queue();
    final scene = _Scene._(
      queue,
      LocalExpenseRepository(
        session: _session,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store ?? InMemoryExpenseLocalStore(),
        blobStore: InMemoryEvidenceBlobStore(),
      ),
      _Api(),
    );
    final created = await scene.repository.createReport(
      title: 'Viagem',
      advanceAmount: 0,
    );
    scene.reportId = created.report.localId;
    final added = await scene.repository.addItem(
      reportId: scene.reportId,
      categoryId: 'meal',
      amount: 50,
      city: 'Campinas',
      vendorName: 'Restaurante',
    );
    scene.itemId = added.report.items.single.localId;
    await scene.repository.markReportSynced(scene.reportId, _server);
    await scene.repository.submitReport(scene.reportId);
    await scene.settle();
    return scene;
  }
}

void main() {
  test(
    'devolvido reabre com o motivo e o reenvio usa o mesmo relatório, uma vez só',
    () async {
      final s = await _Scene.submitted();
      s.serverSays(ExpenseReportStatus.returned, reason: 'Falta o recibo');

      await s.service.refresh(_tenant);

      expect(s.api.asked, [
        [_server],
      ]);
      expect(s.report.status, ExpenseReportStatus.returned);
      expect(s.report.reviewReason, 'Falta o recibo');
      expect(s.report.statusCheckedAt, _checked);

      final fixed = await s.repository.addItem(
        reportId: s.reportId,
        categoryId: 'toll',
        amount: 15,
        city: '',
        vendorName: '',
      );
      expect(
        fixed.report.status,
        ExpenseReportStatus.returned,
        reason: 'corrigir não esconde a devolução nem o motivo',
      );

      await Future.wait([
        s.repository.submitReport(s.reportId),
        expectLater(s.repository.submitReport(s.reportId), throwsStateError),
      ]);
      expect(s.report.status, ExpenseReportStatus.submitted);
      expect(s.report.reviewReason, isNull);
      final submits = await s.actions(ExpenseSyncActionTypes.reportSubmit);
      expect(submits, hasLength(2), reason: 'o antigo e um reenvio');
      expect(submits.last.payload['report_id'], _server);
      expect(submits.last.clientActionId, isNot(submits.first.clientActionId));
      expect(
        await s.actions(ExpenseSyncActionTypes.reportCreate),
        hasLength(1),
      );
      expect(s.repository.reports, hasLength(1));
    },
  );

  test(
    'o reenvio que ainda não saiu do aparelho não é desfeito pela situação antiga do servidor',
    () async {
      final s = await _Scene.submitted();
      s.serverSays(ExpenseReportStatus.returned, reason: 'Falta o recibo');
      await s.service.refresh(_tenant);
      await s.repository.submitReport(s.reportId);

      await s.service.refresh(_tenant);
      expect(s.report.status, ExpenseReportStatus.submitted);

      // O reenvio sai enquanto a resposta (antiga) está a caminho.
      s.api.during = s.settle;
      await s.service.refresh(_tenant);
      expect(s.report.status, ExpenseReportStatus.submitted);

      // O reenvio só chega à fila com a consulta já em curso.
      final resubmit = (await s.actions(
        ExpenseSyncActionTypes.reportSubmit,
      )).last;
      s.api.during = () =>
          s.queue.update(resubmit.copyWith(status: SyncStatus.pending));
      await s.service.refresh(_tenant);
      expect(s.report.status, ExpenseReportStatus.submitted);
    },
  );

  test(
    'item e foto barrados pelo relatório enviado voltam à fila com a mesma chave; outra recusa fica como está',
    () async {
      final s = await _Scene.submitted();
      Future<SyncAction> attach(String name) async =>
          (await s.repository.attachReceiptPlaceholder(
            reportLocalId: s.reportId,
            itemLocalId: s.itemId,
            fileName: name,
            bytes: Uint8List.fromList([1, 2, 3]),
            sha256: 'a' * 64,
          ))!;
      Future<void> refuse(SyncAction action, String code) async {
        await s.queue.update(
          action.copyWith(
            status: SyncStatus.conflict,
            retryCount: 2,
            lastErrorCode: code,
            lastSafeError: 'Recusado.',
          ),
        );
      }

      final locked = await attach('nota.jpg');
      final oversized = await attach('grande.jpg');
      await refuse(locked, 'RECEIPT_REPORT_LOCKED');
      await refuse(oversized, 'RECEIPT_UNSUPPORTED_TYPE');
      for (final receipt in s.report.items.single.receipts) {
        await s.repository.markReceiptUploadStatus(
          s.reportId,
          receipt.localId,
          ReceiptUploadStatus.conflict,
        );
      }
      final item = (await s.actions(ExpenseSyncActionTypes.itemCreate)).single;
      await refuse(item, 'status_not_editable');

      s.serverSays(ExpenseReportStatus.approvedManager);
      await s.service.refresh(_tenant);
      expect(
        (await s.actions(ExpenseSyncActionTypes.itemCreate)).single.status,
        SyncStatus.conflict,
        reason: 'aprovado não reabre nada',
      );

      s.serverSays(ExpenseReportStatus.returned, reason: 'Falta o recibo');
      await s.service.refresh(_tenant);

      final requeued = (await s.actions(
        ExpenseSyncActionTypes.itemCreate,
      )).single;
      expect(requeued.status, SyncStatus.pending);
      expect(requeued.clientActionId, item.clientActionId);
      expect(requeued.retryCount, 0);
      expect(requeued.lastErrorCode, isNull);
      final receipts = await s.actions(ExpenseSyncActionTypes.receiptAttach);
      expect(receipts.map((action) => (action.clientActionId, action.status)), [
        (locked.clientActionId, SyncStatus.pending),
        (oversized.clientActionId, SyncStatus.conflict),
      ]);
      expect(
        s.report.items.single.receipts.map((receipt) => receipt.uploadStatus),
        [ReceiptUploadStatus.pending, ReceiptUploadStatus.conflict],
      );
    },
  );

  test(
    'sem sinal, a última situação e a hora continuam, também depois de reabrir o aplicativo',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final s = await _Scene.submitted(store: DriftExpenseLocalStore(db));
      s.serverSays(ExpenseReportStatus.rejected, reason: 'Gasto pessoal');
      await s.service.refresh(_tenant);
      s.api.offline = true;
      await s.service.refresh(_tenant);

      final saved = (await DriftExpenseLocalStore(db).loadReports()).single;
      expect(saved.status, ExpenseReportStatus.rejected);
      expect(saved.reviewReason, 'Gasto pessoal');
      expect(saved.statusCheckedAt, _checked);
      expect(
        ExpenseReportCodec.fromJson(ExpenseReportCodec.toJson(saved)),
        saved,
      );
      expect(
        () => s.repository.submitReport(s.reportId),
        throwsStateError,
        reason: 'recusado está encerrado',
      );
    },
  );

  test('a passada de despesas termina lendo a situação', () async {
    final s = await _Scene.submitted();
    s.serverSays(ExpenseReportStatus.returned, reason: 'Falta o recibo');
    Future<void> pass(ExpenseSituationSyncService Function() situations) =>
        runExpenseSyncPass(
          _tenant,
          replay: SyncReplayService(
            queue: s.queue,
            api: CaptureBatchApi((_) => const []),
          ),
          receipts: () => throw StateError('sem envio de foto'),
          situations: situations,
        );

    await pass(() => throw StateError('sem leitura'));
    expect(s.report.status, ExpenseReportStatus.submitted);
    await pass(() => s.service);
    expect(s.report.status, ExpenseReportStatus.returned);
  });

  test('aparelho na versão anterior abre com o relatório intacto', () async {
    final dir = await Directory.systemTemp.createTemp('rdv-v30-');
    final file = File.fromUri(dir.uri.resolve('erp.sqlite'));
    final previous = AppDatabase(NativeDatabase(file));
    final report = (await _Scene.submitted(
      store: DriftExpenseLocalStore(previous),
    )).report;
    for (final (table, column) in [
      ('expense_reports', 'review_reason'),
      ('expense_reports', 'status_checked_at'),
      ('expense_items', 'withdrawn_at'),
      ('expense_items', 'withdrawal_reason'),
    ]) {
      await previous.customStatement('ALTER TABLE $table DROP COLUMN $column');
    }
    await previous.customStatement('PRAGMA user_version = 30');
    await previous.close();

    final migrated = AppDatabase(NativeDatabase(file));
    addTearDown(migrated.close);
    final loaded = (await DriftExpenseLocalStore(
      migrated,
    ).loadReports()).single;
    expect(loaded.serverId, _server);
    expect(loaded.status, ExpenseReportStatus.submitted);
    expect(loaded.items.single.localId, report.items.single.localId);
    expect(loaded.statusCheckedAt, isNull);
    expect(loaded.items.single.isWithdrawn, isFalse);
  });

  test('banco 31 de verdade ganha a retirada sem perder relatório nem gasto', () async {
    // O esquema é o que a versão 31 publicada cria, tirado dela em execução.
    final schema = File('test/fixtures/banco_aparelho_v31.sql')
        .readAsStringSync()
        .split(RegExp(r';\r?\n(?:\r?\n|$)'))
        .where((sql) => sql.trim().isNotEmpty);
    // O segundo caso é o aparelho de teste que já tinha uma das colunas na 31.
    for (final partial in [false, true]) {
      final db = AppDatabase(
        NativeDatabase.memory(
          setup: (raw) {
            for (final sql in schema) {
              raw.execute(sql);
            }
            if (partial) {
              raw.execute(
                'ALTER TABLE expense_items ADD COLUMN withdrawn_at INTEGER',
              );
            }
            raw.execute(
              "INSERT INTO expense_reports (local_id, server_id, tenant_id, employee_id, title, policy_version, status, review_reason, status_checked_at) "
              "VALUES ('PC-1', '$_server', '$_tenant', 'u-1', 'Viagem', 'v1', 'returned', 'Valor errado', 1767117900000)",
            );
            raw.execute(
              "INSERT INTO expense_items (local_id, server_id, tenant_id, report_local_id, category_id, amount, city, vendor_name, date) "
              "VALUES ('IT-1', 'srv-item', '$_tenant', 'PC-1', 'meal', 50.0, 'Campinas', 'Restaurante', 1767117900000)",
            );
            raw.execute('PRAGMA user_version = 31');
          },
        ),
      );
      final store = DriftExpenseLocalStore(db);
      final report = (await store.loadReports()).single;
      expect(
        (report.serverId, report.status, report.reviewReason),
        (_server, ExpenseReportStatus.returned, 'Valor errado'),
      );
      final item = report.items.single;
      expect((item.serverId, item.amount), ('srv-item', 50.0));
      expect(item.isWithdrawn, isFalse);

      await store.saveReports([
        report.copyWith(
          items: [
            item.copyWith(withdrawnAt: _checked, withdrawalReason: 'Errado'),
          ],
        ),
      ]);
      final again = (await store.loadReports()).single.items.single;
      expect((again.isWithdrawn, again.withdrawalReason), (true, 'Errado'));
      final version = await db.customSelect('PRAGMA user_version').getSingle();
      expect(version.read<int>('user_version'), 32);
      await db.close();
    }
  });

  double total(_Scene s) =>
      const ExpenseTotalsCalculator().calculate(s.report).total;

  test(
    'gasto errado sai do devolvido com motivo, sem sinal, e o certo é lançado e reenviado na ordem',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final s = await _Scene.submitted(store: DriftExpenseLocalStore(db));
      await s.repository.markItemSynced(s.reportId, s.itemId, 'srv-item');
      await expectLater(s.withdraw(), throwsStateError, reason: 'enviado');
      expect(total(s), 50, reason: 'enviado: nada sai do relatório');
      await s.returned();
      await expectLater(s.withdraw(reason: '  '), throwsStateError);
      expect(await s.actions(ExpenseSyncActionTypes.itemWithdraw), isEmpty);

      s.queue.full = true;
      await expectLater(s.withdraw(), throwsStateError);
      expect(total(s), 50, reason: 'sem fila gravada, o gasto não some');
      s.queue.full = false;

      await Future.wait([s.withdraw(), s.withdraw()]);
      final action = await s.withdrawal();
      expect(action.payload, {
        'report_local_id': s.reportId,
        'item_local_id': s.itemId,
        'report_id': _server,
        'item_id': 'srv-item',
        'reason': 'Valor digitado errado',
      });
      expect(total(s), 0);
      await expectLater(
        s.repository.submitReport(s.reportId),
        throwsStateError,
        reason: 'só o retirado: não reenvia vazio',
      );
      final saved = (await DriftExpenseLocalStore(db).loadReports()).single;
      expect(saved.items.single.withdrawalReason, 'Valor digitado errado');
      expect(
        ExpenseReportCodec.fromJson(ExpenseReportCodec.toJson(saved)),
        saved,
      );

      await s.relaunch();
      expect(total(s), 35);
      await s.repository.submitReport(s.reportId);

      // Sem sinal, a retirada segura o gasto novo e o reenvio.
      SyncActionResult offline(SyncAction _) => throw const ApiNetworkError();
      expect(await s.send(offline), [ExpenseSyncActionTypes.itemWithdraw]);
      expect(s.report.items.first.isWithdrawn, isTrue);

      expect(await s.send(), [
        ExpenseSyncActionTypes.itemWithdraw,
        ExpenseSyncActionTypes.itemCreate,
      ]);
      expect((await s.withdrawal()).clientActionId, action.clientActionId);
      expect(await s.send(), [ExpenseSyncActionTypes.reportSubmit]);
      expect(total(s), 35);
      expect(s.report.items, hasLength(2), reason: 'a linha fica no aparelho');
    },
  );

  test(
    'retirada recusada devolve o gasto ao total, não derruba o novo e segura o reenvio até a pessoa decidir',
    () async {
      final s = await _Scene.submitted();
      await s.returned();
      await s.withdraw();
      await s.relaunch();
      await s.repository.submitReport(s.reportId);

      final sent = await s.send(
        (action) => action.type == ExpenseSyncActionTypes.itemWithdraw
            ? throw const ExpenseSyncDomainError(409, 'fleet_effect_advanced')
            : SyncActionResult(
                clientActionId: action.clientActionId,
                status: 'processed',
                resultRef: 'srv-novo',
              ),
      );
      expect(sent, [
        ExpenseSyncActionTypes.itemWithdraw,
        ExpenseSyncActionTypes.itemCreate,
      ]);
      final refused = await s.withdrawal();
      expect(refused.status, SyncStatus.conflict);
      expect(refused.lastSafeError, contains('já deu andamento a este gasto'));
      expect(s.report.items.map((item) => item.isWithdrawn), [false, false]);
      expect(total(s), 85);
      expect(await s.send(), isEmpty, reason: 'o reenvio espera a decisão');

      await s.queue.update(
        resolveConflictAction(refused, ConflictChoice.useServer),
      );
      expect(await s.send(), [ExpenseSyncActionTypes.reportSubmit]);
    },
  );

  test('lê a visão do próprio autor e traduz a situação do servidor', () async {
    final asked = <RequestOptions>[];
    final dio = Dio(BaseOptions(baseUrl: 'http://localhost'))
      ..interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            asked.add(options);
            handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 200,
                data: {
                  'items': [
                    {
                      'id': _server,
                      'status': 'returned',
                      'lastDecision': {
                        'decision': 'returned',
                        'reason': 'Falta o recibo',
                      },
                    },
                    {'id': 'outro', 'status': 'situacao_nova'},
                  ],
                },
              ),
            );
          },
        ),
      );

    final read = await DioExpenseSituationApi(dio).fetch([_server]);

    expect(asked.single.path, ExpenseApiEndpoints.expenseReports);
    expect(asked.single.queryParameters, {
      'view': 'own',
      'report_ids': _server,
      'limit': 50,
    });
    expect(read.map((s) => (s.reportId, s.status, s.reason)), [
      (_server, ExpenseReportStatus.returned, 'Falta o recibo'),
    ]);
  });

  testWidgets('a tela mostra o motivo, a hora e só abre o que pode mudar', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 3000);
    addTearDown(tester.view.reset);
    final s = await _Scene.submitted();
    await s.repository.markItemSynced(s.reportId, s.itemId, 'srv-item');
    s.serverSays(ExpenseReportStatus.returned, reason: 'Falta o recibo');
    Future<void> open() async {
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            expenseRepositoryProvider.overrideWithValue(s.repository),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore(),
            ),
            expenseSituationSyncServiceProvider.overrideWithValue(s.service),
            bootstrapSessionProvider.overrideWith((ref) async => _session),
          ],
          child: MaterialApp.router(
            theme: ErpMobileTheme.light(),
            routerConfig: GoRouter(
              routes: [
                GoRoute(
                  path: '/',
                  builder: (_, _) =>
                      ExpenseReportDetailScreen(reportId: s.reportId),
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    final local = _checked.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    final when =
        '${two(local.day)}/${two(local.month)} às ${two(local.hour)}:${two(local.minute)}';

    await open();
    expect(find.text('Devolvido para correção'), findsOneWidget);
    expect(find.text('Falta o recibo'), findsOneWidget);
    expect(find.text('Situação conferida em $when'), findsOneWidget);
    expect(find.text('Adicionar item'), findsOneWidget);
    expect(find.text('Corrigir e reenviar'), findsOneWidget);
    expect(find.text('Alimentação · Restaurante'), findsOneWidget);
    expect(find.text('A receber'), findsOneWidget);
    expect(find.textContaining('A receber R'), findsNothing);

    await tester.tap(find.text('Retirar gasto'));
    await tester.pumpAndSettle();
    final confirm = find.widgetWithText(FilledButton, 'Retirar gasto');
    expect(tester.widget<FilledButton>(confirm).onPressed, isNull);
    await tester.enterText(find.byType(TextField), 'Valor digitado errado');
    await tester.pump();
    await tester.tap(confirm);
    await tester.pumpAndSettle();
    expect(find.text('Sem itens'), findsOneWidget);
    expect(find.text('Sem diferença'), findsOneWidget);
    expect(find.text('Adicionar item'), findsOneWidget);
    expect(
      tester
          .widget<OutlinedButton>(
            find.ancestor(
              of: find.text('Corrigir e reenviar'),
              matching: find.bySubtype<OutlinedButton>(),
            ),
          )
          .onPressed,
      isNull,
    );
    expect(find.text('Adicione um gasto para poder reenviar.'), findsOneWidget);
    expect(find.text('Retirados, fora do total'), findsOneWidget);
    expect(find.textContaining('Valor digitado errado'), findsOneWidget);
    expect(find.text('Retirar gasto'), findsNothing);

    s.serverSays(ExpenseReportStatus.approvedFinance);
    await open();
    expect(find.text('Falta o recibo'), findsNothing);
    expect(find.text('Adicionar item'), findsNothing);
    expect(find.text('Corrigir e reenviar'), findsNothing);
    expect(find.text('Aprovado pelo financeiro'), findsOneWidget);
  });
}
