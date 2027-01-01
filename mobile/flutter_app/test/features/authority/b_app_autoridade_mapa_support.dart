import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_position.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map_style.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';

import '../../capturas/captura_helper.dart' show capturaKey;
import 'b_app_autoridade_b2_telas_support.dart';

const aqui = AuthorityFix(
  latitude: -23.5505,
  longitude: -46.6333,
  accuracy: 18,
);
const endereco = 'Avenida do Porto, 1240, Centro, Santos';

/// O sensor de mentira: devolve [leitura] e anota o que a tela pediu.
class Gps implements AuthorityPositionSource {
  Gps([this.leitura = const AuthorityPositionReading.at(aqui)]);

  AuthorityPositionReading leitura;
  final leituras = <bool>[];
  final ajustes = <bool>[];
  final posicoes = StreamController<AuthorityFix>.broadcast();

  @override
  Future<AuthorityPositionReading> read({required bool ask}) async {
    leituras.add(ask);
    return leitura;
  }

  @override
  Stream<AuthorityFix> updates() => posicoes.stream;

  @override
  Future<void> openSettings({required bool app}) async => ajustes.add(app);
}

/// O mapa de mentira: guarda o que foi pedido e desenha um esboço com as cores
/// do tema (sem rede e sem visão nativa).
class Mapa {
  AuthorityMapSpec? ultimo;

  Widget build(AuthorityMapSpec spec) {
    ultimo = spec;
    return CustomPaint(painter: _Esboco(spec), child: const SizedBox.expand());
  }
}

class _Esboco extends CustomPainter {
  _Esboco(this.spec);

  final AuthorityMapSpec spec;

  static Color _cor(String hex) =>
      Color(int.parse('ff${hex.substring(1)}', radix: 16));

  @override
  void paint(Canvas canvas, Size size) {
    final t = authorityMapTokens(spec.theme);
    canvas.drawRect(Offset.zero & size, Paint()..color = _cor(t.background));
    canvas.drawRect(
      Rect.fromLTWH(0, size.height * .72, size.width, size.height * .28),
      Paint()..color = _cor(t.water),
    );
    final rua = Paint()
      ..color = _cor(t.roadMinor)
      ..strokeWidth = 10;
    final avenida = Paint()
      ..color = _cor(t.roadMajor)
      ..strokeWidth = 16;
    for (final y in [.2, .55]) {
      canvas.drawLine(
        Offset(0, size.height * y),
        Offset(size.width, size.height * (y - .08)),
        y > .5 ? avenida : rua,
      );
    }
    for (final x in [.22, .68]) {
      canvas.drawLine(
        Offset(size.width * x, 0),
        Offset(size.width * (x + .06), size.height),
        rua,
      );
    }
    if (!spec.showPosition) return;
    final centro = size.center(Offset.zero);
    final ponto = _cor(t.position);
    canvas.drawCircle(
      centro,
      30,
      Paint()..color = ponto.withValues(alpha: .18),
    );
    canvas.drawCircle(centro, 11, Paint()..color = const Color(0xFFFFFFFF));
    canvas.drawCircle(centro, 8, Paint()..color = ponto);
  }

  @override
  bool shouldRepaint(_Esboco old) => true;
}

class Rede extends NetworkStatusNotifier {
  Rede(this.inicial);

  final NetworkStatus inicial;

  @override
  NetworkStatus build() => inicial;

  void mudar(NetworkStatus novo) => state = novo;
}

/// O servidor de mentira com o endereço.
class ServidorMapa extends Servidor {
  String? resposta = endereco;
  final consultas = <({String token, double lat, double lon})>[];

  @override
  Future<String?> addressFor(
    String token,
    double latitude,
    double longitude,
  ) async {
    consultas.add((token: token, lat: latitude, lon: longitude));
    return resposta;
  }
}

class SessaoAviso extends Sessao {
  SessaoAviso() : super(canUploadPhotos: false);

  @override
  Future<AuthorityAuthState> build() async => AuthorityAuthState.authenticated(
    const AuthoritySession(
      token: 'jwe-a',
      authorityName: 'Órgão a',
      locationNoticeRequired: true,
      capabilities: {'request_removal', 'my_requests', 'profile'},
      credentialKey: 'a',
    ),
  );
}

class Mundo {
  Mundo({
    Gps? gps,
    this.offline = false,
    this.aviso = false,
    this.fila = true,
    this.canUploadPhotos = false,
    this.tema,
    this.mapBuilder,
  }) : gps = gps ?? Gps();

  final Gps gps;
  final Mapa mapa = Mapa();
  final ServidorMapa servidor = ServidorMapa();
  final bool offline;
  final bool aviso;
  final bool fila;
  final bool canUploadPhotos;
  final ThemeData? tema;
  final AuthorityMapBuilder? mapBuilder;

  Widget app(Widget tela) => ProviderScope(
    overrides: [
      authorityAuthStateProvider.overrideWith(
        aviso
            ? SessaoAviso.new
            : () => Sessao(canUploadPhotos: canUploadPhotos),
      ),
      authorityRepositoryProvider.overrideWithValue(servidor),
      authorityRemovalStoreProvider.overrideWithValue(Cofre()),
      evidenceBlobStoreProvider.overrideWithValue(InMemoryEvidenceBlobStore()),
      evidencePickerProvider.overrideWithValue(Galeria()),
      authorityOfflineQueueProvider.overrideWithValue(fila),
      authorityPositionSourceProvider.overrideWithValue(gps),
      authorityMapBuilderProvider.overrideWithValue(mapBuilder ?? mapa.build),
      networkStatusProvider.overrideWith(
        () => Rede(offline ? NetworkStatus.offline : NetworkStatus.online),
      ),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: tema ?? ErpMobileTheme.light(),
        routerConfig: GoRouter(
          routes: [GoRoute(path: '/', builder: (_, _) => tela)],
        ),
      ),
    ),
  );
}
