// B-APP-ABRIR-GPS — a URL do destino e a configuração nativa (T-01..T-06,
// T-08 do plano B-APP-ABRIR-GPS, CA-01..CA-06 e CA-08). Sem plugin nativo: as
// URLs são puras, e o lançador de verdade recebe um fake por injeção.
import 'dart:io';

import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:url_launcher/url_launcher.dart';

/// Dependências medidas na base e acréscimos autorizados depois.
const _medidas = <String>{
  'cupertino_icons',
  'flutter_riverpod',
  'go_router',
  'dio',
  'flutter_secure_storage',
  'drift',
  'sqlite3_flutter_libs',
  'path_provider',
  'uuid',
  'crypto',
  'equatable',
  'connectivity_plus',
  'image_picker',
  'geolocator',
  // Autorizada depois, pela junta J-BIBLIOTECAS-QR-2812 (leitura da etiqueta).
  'mobile_scanner',
  // Módulo do próprio app (packages/): só impede o leitor de entrar no navegador.
  'campo_camera_web',
  // D-DONO-2912-APP-AUTORIDADE-INICIO: mapa da autoridade.
  'maplibre_gl',
  // D-DONO-3012-APP-FILE-SELECTOR: escolher o PDF da evidência.
  'file_selector',
  // D-DONO-0101: navegação do guincheiro com voz e tela acesa.
  'flutter_tts',
  'wakelock_plus',
};

Set<String> _dependenciasDiretas() {
  final linhas = File('pubspec.yaml').readAsLinesSync();
  var dentro = false;
  final nomes = <String>{};
  for (final linha in linhas) {
    if (RegExp(r'^dependencies:\s*$').hasMatch(linha)) {
      dentro = true;
      continue;
    }
    if (dentro && RegExp(r'^[a-z_][a-z0-9_]*:\s*$').hasMatch(linha)) {
      break; // chegou em dev_dependencies (ou outra seção de raiz).
    }
    if (dentro) {
      final m = RegExp(r'^  ([a-zA-Z0-9_]+):').firstMatch(linha);
      if (m != null) nomes.add(m.group(1)!);
    }
  }
  return nomes..remove('flutter'); // o SDK não é pacote direto.
}

/// Um lançador fake que grava as chamadas e devolve as respostas na ordem
/// (a última exceção é lançada; os anteriores podem ser true/false).
class _FakeLauncher {
  _FakeLauncher(this.respostas);

  final List<Object> respostas;
  final List<Uri> uris = [];
  final List<LaunchMode> modos = [];

  Future<bool> call(Uri uri, LaunchMode mode) async {
    uris.add(uri);
    modos.add(mode);
    final r = respostas[uris.length - 1];
    if (r is Exception) throw r;
    return r as bool;
  }
}

void main() {
  // -------------------------------------------------------------------------
  // T-01 · CA-01 — lista fechada de dependências
  // -------------------------------------------------------------------------
  test('T-01 · CA-01 só entram dependências diretas autorizadas', () {
    // `flutter_localizations` vem do próprio SDK: calendário e menus em
    // português (k01, autorizado em 01/01/2027).
    expect(_dependenciasDiretas(), {
      ..._medidas,
      'url_launcher',
      'flutter_localizations',
    });
  });

  // -------------------------------------------------------------------------
  // T-02 · CA-02 — URL com coordenada
  // -------------------------------------------------------------------------
  test('T-02 · CA-02 URL com coordenada (Android geo + Google, iOS Apple + '
      'Google)', () {
    const d = NavigationDestination(
      latitude: -23.561414,
      longitude: -46.655881,
      endereco: 'irrelevante com coordenada',
      rotulo: NavigationDestination.rotuloColeta,
    );

    final android = navigationUrisFor(d, TargetPlatform.android);
    expect(android, hasLength(2));
    expect(
      android[0].toString(),
      'geo:-23.561414,-46.655881?q=-23.561414,-46.655881'
      '(Local%20da%20coleta)',
    );
    expect(
      android[1].toString(),
      'https://www.google.com/maps/dir/?api=1'
      '&destination=-23.561414,-46.655881&travelmode=driving',
    );

    final ios = navigationUrisFor(d, TargetPlatform.iOS);
    expect(ios, hasLength(2));
    expect(
      ios[0].toString(),
      'https://maps.apple.com/?daddr=-23.561414,-46.655881&dirflg=d',
    );
    expect(
      ios[1].toString(),
      'https://www.google.com/maps/dir/?api=1'
      '&destination=-23.561414,-46.655881&travelmode=driving',
    );
  });

  // -------------------------------------------------------------------------
  // T-03 · CA-03 — URL com endereço e acentos
  // -------------------------------------------------------------------------
  test('T-03 · CA-03 URL com endereço, acentos e nº; sem coordenada válida', () {
    const endereco = 'Rua São João, nº 12 - Ação';
    const enc =
        'Rua%20S%C3%A3o%20Jo%C3%A3o%2C%20n%C2%BA%2012%20-%20A%C3%A7%C3%A3o';

    NavigationDestination semCoord(String e) => NavigationDestination(
      latitude: null,
      longitude: null,
      endereco: e,
      rotulo: NavigationDestination.rotuloColeta,
    );

    final android = navigationUrisFor(
      semCoord(endereco),
      TargetPlatform.android,
    );
    expect(android[0].toString(), 'geo:0,0?q=$enc');
    expect(
      android[1].toString(),
      'https://www.google.com/maps/dir/?api=1&destination=$enc&travelmode=driving',
    );

    final ios = navigationUrisFor(semCoord(endereco), TargetPlatform.iOS);
    expect(ios[0].toString(), 'https://maps.apple.com/?daddr=$enc&dirflg=d');
    expect(
      ios[1].toString(),
      'https://www.google.com/maps/dir/?api=1&destination=$enc&travelmode=driving',
    );

    // Espaços das pontas saem (trim).
    expect(
      navigationUrisFor(
        semCoord('  $endereco  '),
        TargetPlatform.android,
      )[0].toString(),
      'geo:0,0?q=$enc',
    );

    // Coordenada inválida (0,0 / fora da faixa / NaN / nula) cai no endereço.
    final invalidas = <NavigationDestination>[
      NavigationDestination(
        latitude: 0,
        longitude: 0,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
      NavigationDestination(
        latitude: 91,
        longitude: -46.655881,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
      NavigationDestination(
        latitude: -23.561414,
        longitude: -181,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
      NavigationDestination(
        latitude: double.nan,
        longitude: -46.655881,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
      NavigationDestination(
        latitude: null,
        longitude: -46.655881,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
      NavigationDestination(
        latitude: -23.561414,
        longitude: null,
        endereco: endereco,
        rotulo: NavigationDestination.rotuloColeta,
      ),
    ];
    for (final d in invalidas) {
      expect(
        navigationUrisFor(d, TargetPlatform.android)[0].toString(),
        'geo:0,0?q=$enc',
      );
    }
  });

  // -------------------------------------------------------------------------
  // T-04 · CA-04 — sem destino
  // -------------------------------------------------------------------------
  test(
    'T-04 · CA-04 sem destino devolve noDestination sem chamar o lançador',
    () async {
      final fake = _FakeLauncher([true]);
      final launcher = UrlLauncherNavigationLauncher(
        launcher: fake.call,
        plataforma: TargetPlatform.android,
      );
      final r = await launcher.open(
        const NavigationDestination(
          latitude: null,
          longitude: null,
          endereco: '   ',
          rotulo: NavigationDestination.rotuloColeta,
        ),
      );
      expect(r, NavigationLaunchResult.noDestination);
      expect(fake.uris, isEmpty);
    },
  );

  // -------------------------------------------------------------------------
  // T-05 · CA-05 — fallback e falha
  // -------------------------------------------------------------------------
  test(
    'T-05 · CA-05 primeira URL falha → próxima; todas falham → noApp',
    () async {
      const d = NavigationDestination(
        latitude: -23.561414,
        longitude: -46.655881,
        rotulo: NavigationDestination.rotuloColeta,
      );

      final falsa = _FakeLauncher([false, true]);
      final l1 = UrlLauncherNavigationLauncher(
        launcher: falsa.call,
        plataforma: TargetPlatform.android,
      );
      expect(await l1.open(d), NavigationLaunchResult.opened);
      expect(falsa.uris, hasLength(2));
      expect(falsa.uris.last.toString(), contains('google.com/maps'));

      final excecao = _FakeLauncher([Exception('sem app'), true]);
      final l2 = UrlLauncherNavigationLauncher(
        launcher: excecao.call,
        plataforma: TargetPlatform.android,
      );
      expect(await l2.open(d), NavigationLaunchResult.opened);
      expect(excecao.uris, hasLength(2));

      final tudoFalha = _FakeLauncher([false, false]);
      final l3 = UrlLauncherNavigationLauncher(
        launcher: tudoFalha.call,
        plataforma: TargetPlatform.android,
      );
      expect(await l3.open(d), NavigationLaunchResult.noApp);
      expect(tudoFalha.uris, hasLength(2));
    },
  );

  // -------------------------------------------------------------------------
  // T-06 · CA-06 — só o destino na URL
  // -------------------------------------------------------------------------
  test('T-06 · CA-06 nenhuma URL leva identificador da OS, do cliente ou da '
      'organização', () {
    final wo = WorkOrder(
      localId: 'wo-segredo',
      serverId: 'srv-segredo',
      tenantId: 'tenant-a',
      code: 'OS-7711',
      title: 'Reboque leve',
      customerName: 'Cliente Secreto',
      customerDocument: '123.456.789-09',
      customerPhone: '(11) 99999-7777',
      serviceAddress: 'Rua do Destino, 42 — Centro',
      status: WorkOrderStatus.dispatched,
      priority: WorkOrderPriority.high,
      syncStatus: SyncStatus.synced,
      createdAt: DateTime.utc(2026, 11, 17),
      latitude: -23.561414,
      longitude: -46.655881,
    );
    final d = NavigationDestination.coletaDe(wo);
    final marcados = <String>[
      wo.localId,
      wo.serverId!,
      wo.tenantId,
      wo.code,
      wo.title,
      wo.customerName,
      wo.customerDocument!,
      wo.customerPhone!,
    ];
    for (final plataforma in [TargetPlatform.android, TargetPlatform.iOS]) {
      for (final uri in navigationUrisFor(d, plataforma)) {
        for (final marca in marcados) {
          expect(
            uri.toString().contains(marca),
            isFalse,
            reason: 'URL não pode conter "$marca"',
          );
        }
      }
    }
  });

  // -------------------------------------------------------------------------
  // T-08 · CA-08 — manifesto
  // -------------------------------------------------------------------------
  test('T-08 · CA-08 manifesto com VIEW+geo e VIEW+https, PROCESS_TEXT '
      'intacto e sem permissão nova', () {
    final xml = File(
      'android/app/src/main/AndroidManifest.xml',
    ).readAsStringSync();
    final queries = xml.substring(
      xml.indexOf('<queries>'),
      xml.indexOf('</queries>'),
    );
    expect(
      queries,
      contains('android:name="android.intent.action.PROCESS_TEXT"'),
    );
    expect(queries, contains('android:name="android.intent.action.VIEW"'));
    expect(queries, contains('<data android:scheme="geo" />'));
    expect(queries, contains('<data android:scheme="https" />'));

    final permissoes = RegExp(
      r'<uses-permission android:name="([^"]+)" />',
    ).allMatches(xml).map((m) => m.group(1)).toSet();
    expect(permissoes, {
      'android.permission.INTERNET',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
      // D-DONO-2512-APP-TRES-RESPOSTAS: a localização segue minimizada.
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
      // J-BIBLIOTECAS-QR-2812: a leitura da etiqueta pela câmera.
      'android.permission.CAMERA',
    });
  });
}
