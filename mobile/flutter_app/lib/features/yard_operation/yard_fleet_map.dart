import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../authority/ui/authority_map_style.dart';
import 'yard_fleet.dart';
import 'yard_fleet_map_stub.dart'
    if (dart.library.io) 'yard_fleet_map_native.dart'
    as platform;

/// O que o mapa da frota desenha: só veículos com posição.
class YardFleetMapSpec {
  const YardFleetMapSpec({
    required this.vehicles,
    required this.theme,
    required this.colorOf,
    required this.onSelect,
    required this.onFailed,
  });

  final List<YardFleetVehicle> vehicles;
  final AuthorityMapTheme theme;
  final Color Function(YardFleetVehicle vehicle) colorOf;
  final ValueChanged<YardFleetVehicle> onSelect;
  final VoidCallback onFailed;
}

typedef YardFleetMapBuilder = Widget Function(YardFleetMapSpec spec);

/// Nulo onde não há mapa (a página web): fica só a lista.
final yardFleetMapBuilderProvider = Provider<YardFleetMapBuilder?>(
  (ref) => platform.yardFleetMapBuilder,
);
