/// A situação do veículo da frota, como o servidor a calcula.
enum YardFleetStatus {
  inOperation('Em operação', 'Em operação'),
  available('Disponível', 'Disponíveis'),
  unavailable('Indisponível', 'Indisponíveis'),
  unknown('Sem situação', 'Sem situação');

  const YardFleetStatus(this.label, this.plural);

  final String label;
  final String plural;

  static YardFleetStatus from(Object? value) => switch (value) {
    'in_operation' => inOperation,
    'available' => available,
    'unavailable' => unavailable,
    _ => unknown,
  };
}

typedef YardFleetPosition = ({
  double latitude,
  double longitude,
  DateTime recordedAt,
  bool stale,
});

class YardFleetVehicle {
  const YardFleetVehicle({
    required this.id,
    required this.plate,
    required this.model,
    required this.yardName,
    required this.status,
    this.position,
  });

  final String id;
  final String plate;
  final String model;
  final String yardName;
  final YardFleetStatus status;
  final YardFleetPosition? position;

  bool matches(String search) {
    final plain = _plain(search);
    return plain.isEmpty ||
        _plain(plate).contains(plain) ||
        _plain(model).contains(plain);
  }

  static String _plain(String text) =>
      text.toUpperCase().replaceAll(RegExp(r'[\s.-]'), '');
}

class YardFleet {
  const YardFleet({
    required this.vehicles,
    required this.generatedAt,
    this.truncated = false,
  });

  /// Sem a liberação do servidor, nenhuma posição passa daqui.
  factory YardFleet.fromJson(Map<String, dynamic> json) {
    final vehicles = json['vehicles'];
    final generatedAt = DateTime.tryParse('${json['generated_at']}');
    if (vehicles is! List || generatedAt == null) {
      throw const FormatException('Frota indisponível.');
    }
    final yards = {
      if (json['yards'] is List)
        for (final yard in (json['yards'] as List).whereType<Map>())
          yard['id']: '${yard['name'] ?? ''}',
    };
    final positions = json['positions_available'] == true;
    return YardFleet(
      generatedAt: generatedAt,
      truncated: json['truncated'] == true,
      vehicles: [
        for (final row in vehicles.whereType<Map>())
          if (row['id'] is String)
            YardFleetVehicle(
              id: row['id'] as String,
              plate: '${row['plate'] ?? 'Sem placa'}',
              model: '${row['model'] ?? ''}',
              yardName: yards[row['base_yard_id']] ?? '',
              status: YardFleetStatus.from(row['status']),
              position: positions ? _position(row['position']) : null,
            ),
      ],
    );
  }

  final List<YardFleetVehicle> vehicles;
  final DateTime generatedAt;
  final bool truncated;

  static YardFleetPosition? _position(Object? value) {
    if (value is! Map) return null;
    final latitude = value['latitude'];
    final longitude = value['longitude'];
    final recordedAt = DateTime.tryParse('${value['recorded_at']}');
    if (latitude is! num ||
        longitude is! num ||
        latitude.abs() > 90 ||
        longitude.abs() > 180 ||
        recordedAt == null) {
      return null;
    }
    return (
      latitude: latitude.toDouble(),
      longitude: longitude.toDouble(),
      recordedAt: recordedAt,
      stale: value['stale'] == true,
    );
  }
}

enum YardFleetFailure implements Exception { denied, offline, failed }
