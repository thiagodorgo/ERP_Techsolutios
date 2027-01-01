import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../domain/nav_contract.dart';
import 'nav_map_stub.dart'
    if (dart.library.io) 'nav_map_native.dart'
    as platform;

class NavMapSpec {
  const NavMapSpec({
    required this.style,
    this.route,
    this.destination,
    required this.position,
    required this.heading,
    required this.recenter,
    required this.onFailed,
  });
  final String style;
  // Na aba Mapa não existe rota: só posição e destino da OS em andamento.
  final NavRoute? route;
  final NavPoint? destination;
  final NavPoint position;
  final double heading;
  final int recenter;
  final VoidCallback onFailed;
}

typedef NavMapBuilder = Widget Function(NavMapSpec spec);
final navMapBuilderProvider = Provider<NavMapBuilder>(
  (ref) => platform.buildNavMap,
);
