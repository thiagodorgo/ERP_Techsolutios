import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter/rendering.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';

import 'package:erp_techsolutions_mobile/features/commissions/ui/commissions_screen.dart'
    show CommissionsScreen;
import 'package:erp_techsolutions_mobile/features/commissions/state/commissions_controller.dart';
import 'package:erp_techsolutions_mobile/features/commissions/data/commissions_by_patio.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_list_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_report_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_submit_screen.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';

import 'package:erp_techsolutions_mobile/features/campo/ui/prestador_telas.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/materiais_usados_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'campo_test_support.dart';

void main() {
  setUpAll(() async {
    for (final family in ['Roboto', 'monospace']) {
      final loader = FontLoader(family);
      for (final weight in ['regular', 'medium', 'bold']) {
        loader.addFont(
          File(
            'test/assets/fonts/roboto/roboto-$weight.ttf',
          ).readAsBytes().then(ByteData.sublistView),
        );
      }
      await loader.load();
    }
    var sdk = File(Platform.resolvedExecutable).parent;
    for (var i = 0; i < 8; i++, sdk = sdk.parent) {
      final icons = File(
        '${sdk.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
      );
      if (icons.existsSync()) {
        await (FontLoader(
          'MaterialIcons',
        )..addFont(icons.readAsBytes().then(ByteData.sublistView))).load();
        break;
      }
    }
  });
  for (final tema in temasCampo.entries) {
    for (final escala in [1.0, 1.5]) {
      testWidgets('L4 prestador ${tema.key} letra $escala sem hora inventada', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(390, 812);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final telas = <String, Widget>{
          'diagnostico': const PrestadorDiagnosticoTela(
            codigoOs: 'OS-2891',
            cliente: 'Cliente',
            equipamento: EquipamentoCliente(
              nome: 'Quadro elétrico',
              linha: '250A',
            ),
            defeito: 'Disjuntor desarmando',
          ),
          'comissoes': const CommissionsScreen(),
          'comissoes-vazio': const CommissionsScreen(),
          'comissoes-erro': const CommissionsScreen(),
          'comissoes-carregando': const CommissionsScreen(),
          'comissoes-offline': const CommissionsScreen(),
          'resumo': const PrestadorResumoTela(
            codigoOs: 'OS-2891',
            cliente: 'Cliente',
            equipamento: 'Quadro elétrico',
            avaliacao: 'Falha identificada',
            servico: 'Peça substituída',
          ),
          'recibo': const RevisarLeituraReciboTela(
            leitura: LeituraRecibo.naoLeu,
          ),
          'financas': const ExpenseListScreen(),
          'prestacao': const ExpenseReportDetailScreen(reportId: 'PC-local-1'),
          'envio': const ExpenseSubmitScreen(reportId: 'PC-local-1'),
          'execucao': const PrestadorExecucaoTela(
            codigoOs: 'OS-2891',
            cliente: 'Cliente',
          ),
          'materiais': const MateriaisUsadosTela(
            codigoOs: 'OS-2891',
            cliente: 'Cliente',
            viatura: 'Viatura 07',
            materiais: [
              MaterialUsado(
                nome: 'Fusível',
                codigo: 'F01',
                quantidade: 2,
                unidade: 'un',
                envio: MaterialEnvio.pendente,
                estoqueDisponivel: 5,
              ),
            ],
          ),
        };
        for (final tela in telas.entries) {
          final boundary = GlobalKey();
          final router = GoRouter(
            routes: [GoRoute(path: '/', builder: (_, _) => tela.value)],
          );
          addTearDown(router.dispose);
          await tester.pumpWidget(
            ProviderScope(
              key: UniqueKey(),
              overrides: [
                bootstrapSessionProvider.overrideWith(
                  (ref) async => devBootstrapSession,
                ),
                commissionPatiosProvider.overrideWithValue(const [
                  CommissionPatioEntry(patio: _patio, isCurrent: true),
                ]),
                commissionsControllerProvider.overrideWith(
                  () => _CaptureCommissions(tela.key),
                ),
                if (tela.key == 'comissoes-offline')
                  networkStatusProvider.overrideWith(_OfflineNetwork.new),
                expenseLocalStoreProvider.overrideWithValue(
                  InMemoryExpenseLocalStore([_captureReport()]),
                ),
                syncActionStoreProvider.overrideWithValue(
                  InMemorySyncActionStore(),
                ),
              ],
              child: MaterialApp.router(
                debugShowCheckedModeBanner: false,
                theme: tema.value().copyWith(
                  textTheme: tema.value().textTheme.apply(fontFamily: 'Roboto'),
                ),
                routerConfig: router,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: TextScaler.linear(escala)),
                  child: RepaintBoundary(key: boundary, child: child!),
                ),
              ),
            ),
          );
          if (tela.key == 'comissoes-carregando') {
            await tester.pump(const Duration(milliseconds: 200));
          } else {
            await tester.pumpAndSettle();
          }
          const etapa = String.fromEnvironment('L4_CAPTURAS');
          if (etapa.isNotEmpty) {
            final nome =
                '${tela.key}-${tema.key.replaceAll(' ', '-')}-${escala.toString().replaceAll('.', '-')}.png';
            await _capturarComFonte(
              tester,
              boundary,
              Uri.file('${Directory.systemTemp.path}/$etapa-$nome'),
            );
          }
          if (!const bool.fromEnvironment('L4_ANTES')) {
            expect(find.textContaining('Atualizado há'), findsNothing);
            if (tela.key == 'diagnostico') {
              expect(find.text('Diagnóstico'), findsNothing);
              expect(find.text('do cadastro'), findsNothing);
              expect(find.text('Obrigatório'), findsNothing);
              expect(find.text('Ir para a execução'), findsOneWidget);
            }
            if (tela.key == 'execucao') {
              expect(find.text('Revisar e concluir'), findsOneWidget);
            }
            if (tela.key == 'materiais') {
              expect(find.text('Impacto est.'), findsNothing);
            }
            if (tela.key == 'comissoes') {
              expect(find.text('Pátio atual'), findsNothing);
              expect(find.textContaining('Atualizado às'), findsOneWidget);
            }
          }
          expect(tester.takeException(), isNull);
        }
      });
    }
  }
  testWidgets('L4-13 não inventa horário sem fonte', (tester) async {
    await montarCampo(
      tester,
      const PrestadorDiagnosticoTela(
        codigoOs: 'OS-1',
        cliente: 'Cliente',
        equipamento: EquipamentoCliente(nome: 'Equipamento'),
        defeito: 'Falha',
      ),
    );
    expect(find.textContaining('Atualizado há'), findsNothing);
  });
}

const _patio = CommissionPatio(id: 'p1', name: 'Pátio Central');

class _CaptureCommissions extends CommissionsController {
  _CaptureCommissions(this.mode);
  final String mode;
  @override
  Map<String, CommissionPatioState> build() {
    if (mode == 'comissoes-offline') return {};
    if (mode == 'comissoes-carregando') {
      return {'p1': const CommissionPatioState(loading: true)};
    }
    if (mode == 'comissoes-erro') {
      return {
        'p1': CommissionPatioState(
          loading: false,
          block: CommissionPatioBlock.failed(_patio),
          attemptAt: DateTime(2026, 11, 21, 14, 32),
        ),
      };
    }
    return {
      'p1': CommissionPatioState(
        loading: false,
        block: CommissionPatioBlock.loaded(
          _patio,
          CommissionPatioData(
            totalCents: mode == 'comissoes-vazio' ? 0 : 12345,
            count: mode == 'comissoes-vazio' ? 0 : 1,
            calculations: const [],
            months: [
              CommissionMonthSummary(
                month: CommissionMonth.of(DateTime(2026, 11)),
                totalCents: mode == 'comissoes-vazio' ? 0 : 12345,
                count: mode == 'comissoes-vazio' ? 0 : 1,
              ),
            ],
          ),
        ),
        loadedAt: DateTime(2026, 11, 21, 14, 32),
      ),
    };
  }

  @override
  Future<void> open(List<CommissionPatio> patios) async {}
}

ExpenseReport _captureReport() => ExpenseReport(
  localId: 'PC-local-1',
  title: 'Prestação OS-1042',
  tenantId: devBootstrapSession.activeTenant.tenantId,
  employeeId: devBootstrapSession.user.userId,
  policyVersion: devBootstrapSession.expensePolicy.version,
  status: ExpenseReportStatus.draft,
  advance: ExpenseAdvance(
    tenantId: devBootstrapSession.activeTenant.tenantId,
    amount: 80,
  ),
  items: [
    ExpenseItem(
      localId: 'item-1',
      tenantId: devBootstrapSession.activeTenant.tenantId,
      categoryId: 'fuel',
      amount: 100,
      date: DateTime(2026, 11, 21),
    ),
  ],
);

class _OfflineNetwork extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

Future<void> _capturarComFonte(
  WidgetTester tester,
  GlobalKey key,
  Uri arquivo,
) async {
  final originais = <RenderParagraph, InlineSpan>{};
  void vestir(RenderObject object) {
    if (object is RenderParagraph) {
      originais[object] = object.text;
      object.text = TextSpan(
        style: const TextStyle(fontFamily: 'Roboto'),
        children: [object.text],
      );
    }
    object.visitChildren(vestir);
  }

  vestir(tester.renderObject(find.byKey(key)));
  await tester.pump();
  try {
    await expectLater(find.byKey(key), matchesGoldenFile(arquivo));
  } finally {
    for (final original in originais.entries) {
      original.key.text = original.value;
    }
    await tester.pump();
  }
}
