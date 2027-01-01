// A frota do pátio: consulta só de leitura, aberta pela operação do pátio.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'yard_inspection_server_fake.dart';

const _entry = 'Frota do pátio';

Future<void> _openFleet(WidgetTester tester, YardServerFake server) async {
  await openYardHome(tester, server, yardReadPermissions);
  await tapVisible(tester, find.text(_entry));
}

Finder _row(String plate) => find.byKey(ValueKey('fleet-v-$plate'));

void main() {
  testWidgets('sem o acesso, a entrada não aparece', (tester) async {
    final server = YardServerFake();
    await openYardHome(tester, server, {'impound:read', 'checklist_runs:read'});
    expect(find.text('ABC1D23'), findsOneWidget);
    expect(find.text(_entry), findsNothing);
    expect(server.fleetReads, 0);
  });

  testWidgets('lista placa, modelo e situação; a linha abre o detalhe', (
    tester,
  ) async {
    final server = YardServerFake();
    await _openFleet(tester, server);
    expect(_row('ABC1D23'), findsOneWidget);
    expect(find.text('Em operação'), findsWidgets);
    expect(find.text('Disponível'), findsOneWidget);
    expect(find.text('Indisponível'), findsOneWidget);
    await tapVisible(tester, _row('DEF4G56'));
    expect(find.text('Pátio Norte'), findsOneWidget);
    expect(find.text('Delivery 11.180'), findsOneWidget);
    // Um detalhe aberto por vez.
    await tapVisible(tester, _row('GHI7J89'));
    expect(find.text('Pátio Norte'), findsOneWidget);
    expect(find.text('Delivery 11.180'), findsNothing);
    expect(
      server.calls.where((c) => c.path.contains('yard-fleet')).single.method,
      'GET',
    );
  });

  testWidgets('o bloco filtra pela situação e sai com um toque', (
    tester,
  ) async {
    await _openFleet(tester, YardServerFake());
    await tapVisible(tester, find.text('Disponíveis'));
    expect(_row('DEF4G56'), findsOneWidget);
    expect(_row('ABC1D23'), findsNothing);
    await tapVisible(tester, find.text('Disponíveis'));
    expect(_row('ABC1D23'), findsOneWidget);
  });

  testWidgets('a busca acha por placa ou modelo e sai com um toque', (
    tester,
  ) async {
    await _openFleet(tester, YardServerFake());
    Future<void> search(String text) async {
      await tester.tap(find.byTooltip('Buscar veículo'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), text);
      await tapVisible(tester, find.text('Buscar'));
    }

    await search('def-4g');
    expect(_row('DEF4G56'), findsOneWidget);
    expect(_row('ABC1D23'), findsNothing);
    await tester.tap(find.byTooltip('Limpar busca'));
    await tester.pumpAndSettle();
    expect(_row('ABC1D23'), findsOneWidget);
    await search('atego');
    expect(_row('ABC1D23'), findsOneWidget);
    expect(_row('DEF4G56'), findsNothing);
    await search('zzz');
    expect(find.text('Nenhum veículo encontrado'), findsOneWidget);
  });

  testWidgets('frota vazia', (tester) async {
    await _openFleet(
      tester,
      YardServerFake()..fleet = yardFleet(vehicles: const []),
    );
    expect(find.text('Nenhum veículo na frota'), findsOneWidget);
  });

  testWidgets('erro deixa tentar de novo', (tester) async {
    final server = YardServerFake()..fleetFailure = 500;
    await _openFleet(tester, server);
    expect(find.text('Não foi possível carregar'), findsOneWidget);
    server.fleetFailure = null;
    await tapVisible(tester, find.text('Tentar de novo'));
    expect(_row('ABC1D23'), findsOneWidget);
  });

  testWidgets('sem internet no primeiro acesso', (tester) async {
    await _openFleet(tester, YardServerFake()..fleetFailure = 0);
    expect(find.text('Sem internet'), findsOneWidget);
  });

  testWidgets('falha ao atualizar mantém a lista e diz a hora dela', (
    tester,
  ) async {
    final server = YardServerFake();
    await _openFleet(tester, server);
    server.fleetFailure = 500;
    await tester.tap(find.byTooltip('Atualizar').last);
    await tester.pumpAndSettle();
    expect(_row('ABC1D23'), findsOneWidget);
    expect(find.textContaining('Dados das '), findsOneWidget);
  });

  testWidgets('acesso retirado apaga a lista', (tester) async {
    final server = YardServerFake();
    await _openFleet(tester, server);
    server.fleetFailure = 403;
    await tester.tap(find.byTooltip('Atualizar').last);
    await tester.pumpAndSettle();
    expect(_row('ABC1D23'), findsNothing);
    expect(find.text('Sem acesso à frota'), findsOneWidget);
  });

  testWidgets('atualiza sozinha a cada 15 minutos, sem sumir com a lista', (
    tester,
  ) async {
    final server = YardServerFake();
    await _openFleet(tester, server);
    expect(server.fleetReads, 1);
    final gate = server.fleetGate = Completer<void>();
    server.fleet = yardFleet(
      vehicles: [yardFleetVehicle('NEW1A11', 'available')],
    );
    await tester.pump(const Duration(minutes: 15));
    await tester.pump();
    expect(server.fleetReads, 2);
    expect(_row('ABC1D23'), findsOneWidget);
    gate.complete();
    await tester.pumpAndSettle();
    expect(_row('NEW1A11'), findsOneWidget);
    expect(_row('ABC1D23'), findsNothing);
  });

  testWidgets('volta da internet recarrega', (tester) async {
    final server = YardServerFake()..fleetFailure = 0;
    final container = await openYardHome(tester, server, yardReadPermissions);
    await tapVisible(tester, find.text(_entry));
    final network = container.read(networkStatusProvider.notifier);
    network.setStatus(NetworkStatus.offline);
    await tester.pumpAndSettle();
    server.fleetFailure = null;
    network.setStatus(NetworkStatus.online);
    await tester.pumpAndSettle();
    expect(_row('ABC1D23'), findsOneWidget);
  });
}
