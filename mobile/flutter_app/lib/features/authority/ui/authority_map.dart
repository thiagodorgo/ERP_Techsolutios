import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../domain/authority_position.dart';
import 'authority_map_stub.dart'
    if (dart.library.io) 'authority_map_native.dart'
    as platform
    show buildAuthorityMap;
import 'authority_map_style.dart';

/// O que o mapa pequeno precisa desenhar.
class AuthorityMapSpec {
  const AuthorityMapSpec({
    required this.center,
    required this.showPosition,
    required this.theme,
    required this.recenter,
    required this.onFailed,
  });

  final AuthorityFix center;

  /// Ponto azul e círculo da margem de erro.
  final bool showPosition;
  final AuthorityMapTheme theme;

  /// Sobe a cada toque em recentrar.
  final int recenter;

  /// O mapa não carregou: a tela diz isso e o pedido segue igual.
  final VoidCallback onFailed;
}

typedef AuthorityMapBuilder = Widget Function(AuthorityMapSpec spec);

/// O mapa atrás de uma interface trocável: teste não tem rede nem visão nativa.
final authorityMapBuilderProvider = Provider<AuthorityMapBuilder>(
  (ref) => platform.buildAuthorityMap,
);
