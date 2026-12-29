/// Rascunho local da pré-entrada do guincho (fatia 03b — B-LEG-M10-03).
///
/// O formulário único coleta o intake; o rascunho é gravado particionado por
/// `(tenantId, userId, workOrderLocalId)` para que ele
/// sobreviva a falhas offline e conflitos, e só seja limpo quando a ação
/// `work_order.tow_complete_with_intake` for ACEITA pelo backend (ou por um
/// replay compatível).
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Escopo de particionamento do rascunho.
///
/// Espelha o padrão usado por `ServiceNotesScope`.
class TowIntakeScope {
  const TowIntakeScope({
    required this.tenantId,
    required this.userId,
    required this.workOrderLocalId,
  });

  final String tenantId;
  final String userId;
  final String workOrderLocalId;

  @override
  bool operator ==(Object other) =>
      other is TowIntakeScope &&
      other.tenantId == tenantId &&
      other.userId == userId &&
      other.workOrderLocalId == workOrderLocalId;

  @override
  int get hashCode => Object.hash(tenantId, userId, workOrderLocalId);
}

/// Dados do veículo rebocado (guinchado).
class TowIntakeVehicle {
  const TowIntakeVehicle({
    required this.plate,
    required this.brand,
    required this.model,
    required this.color,
    this.chassis,
    this.renavam,
  });

  final String plate;
  final String brand;
  final String model;
  final String color;
  final String? chassis;
  final String? renavam;

  TowIntakeVehicle copyWith({
    String? plate,
    String? brand,
    String? model,
    String? color,
    String? chassis,
    String? renavam,
  }) => TowIntakeVehicle(
    plate: plate ?? this.plate,
    brand: brand ?? this.brand,
    model: model ?? this.model,
    color: color ?? this.color,
    chassis: chassis ?? this.chassis,
    renavam: renavam ?? this.renavam,
  );

  Map<String, Object?> toPayload() => {
    'plate': plate,
    'brand': brand,
    'model': model,
    'color': color,
    'chassis': chassis,
    'renavam': renavam,
  }..removeWhere((_, v) => v == null);
}

/// Dados de uma pessoa (motorista ou proprietário).
class TowIntakePerson {
  const TowIntakePerson({required this.name, this.document, this.phone});

  final String name;
  final String? document;
  final String? phone;

  TowIntakePerson copyWith({String? name, String? document, String? phone}) =>
      TowIntakePerson(
        name: name ?? this.name,
        document: document ?? this.document,
        phone: phone ?? this.phone,
      );

  /// [String?] no campo `name` conta como ausência (obrigatório).
  bool get hasName => name.trim().isNotEmpty;

  Map<String, Object?> toPayload() =>
      {'name': name, 'document': document, 'phone': phone}
        ..removeWhere((_, v) => v == null);
}

/// Dados opcionais do chamado.
class TowIntakeCall {
  const TowIntakeCall({
    this.calledAt,
    this.arrivalAt,
    this.origin,
    this.destination,
    this.notes,
    this.latitude,
    this.longitude,
  });

  final String? calledAt;
  final String? arrivalAt;
  final String? origin;
  final String? destination;
  final String? notes;
  final double? latitude;
  final double? longitude;

  TowIntakeCall copyWith({
    String? calledAt,
    String? arrivalAt,
    String? origin,
    String? destination,
    String? notes,
    double? latitude,
    double? longitude,
  }) => TowIntakeCall(
    calledAt: calledAt ?? this.calledAt,
    arrivalAt: arrivalAt ?? this.arrivalAt,
    origin: origin ?? this.origin,
    destination: destination ?? this.destination,
    notes: notes ?? this.notes,
    latitude: latitude ?? this.latitude,
    longitude: longitude ?? this.longitude,
  );

  Map<String, Object?> toPayload() => {
    'called_at': calledAt,
    'arrival_at': arrivalAt,
    'origin': origin,
    'destination': destination,
    'notes': notes,
    // latitude/longitude seguem como `num` (permitidas pelo contrato).
    'latitude': latitude,
    'longitude': longitude,
  }..removeWhere((_, v) => v == null);
}

/// Rascunho completo da pré-entrada.
class TowIntakeDraft {
  const TowIntakeDraft({
    required this.drvNumber,
    required this.vehicle,
    required this.driver,
    required this.owner,
    this.call,
  });

  /// Rascunho vazio: o formulário parte dele quando não há nada salvo.
  const TowIntakeDraft.empty()
    : drvNumber = '',
      vehicle = const TowIntakeVehicle(
        plate: '',
        brand: '',
        model: '',
        color: '',
      ),
      driver = const TowIntakePerson(name: ''),
      owner = const TowIntakePerson(name: ''),
      call = null;

  final String drvNumber;
  final TowIntakeVehicle vehicle;
  final TowIntakePerson driver;
  final TowIntakePerson owner;
  final TowIntakeCall? call;

  TowIntakeDraft copyWith({
    String? drvNumber,
    TowIntakeVehicle? vehicle,
    TowIntakePerson? driver,
    TowIntakePerson? owner,
    TowIntakeCall? call,
  }) => TowIntakeDraft(
    drvNumber: drvNumber ?? this.drvNumber,
    vehicle: vehicle ?? this.vehicle,
    driver: driver ?? this.driver,
    owner: owner ?? this.owner,
    call: call ?? this.call,
  );

  /// Campos obrigatórios (contrato R4): OS + placa + marca + modelo + cor +
  /// número da DRV + nome do motorista + nome do proprietário.
  List<String> get missingFields {
    final missing = <String>[];
    if (drvNumber.trim().isEmpty) missing.add('drvNumber');
    if (vehicle.plate.trim().isEmpty) missing.add('vehicle.plate');
    if (vehicle.brand.trim().isEmpty) missing.add('vehicle.brand');
    if (vehicle.model.trim().isEmpty) missing.add('vehicle.model');
    if (vehicle.color.trim().isEmpty) missing.add('vehicle.color');
    if (!driver.hasName) missing.add('driver.name');
    if (!owner.hasName) missing.add('owner.name');
    return missing;
  }

  bool get isValid => missingFields.isEmpty;

  /// Reconstrói os campos do armazenamento local ou da ação da fila.
  static TowIntakeDraft? fromPayload(Map<String, Object?> payload) {
    final vehicle = payload['vehicle'];
    final driver = payload['driver'];
    final owner = payload['owner'];
    if (vehicle is! Map || driver is! Map || owner is! Map) return null;
    String text(Object? value) => value is String ? value : '';
    String? optional(Object? value) => value is String ? value : null;
    double? number(Object? value) => value is num ? value.toDouble() : null;
    final call = payload['call'];
    return TowIntakeDraft(
      drvNumber: text(payload['drv_number']),
      vehicle: TowIntakeVehicle(
        plate: text(vehicle['plate']),
        brand: text(vehicle['brand']),
        model: text(vehicle['model']),
        color: text(vehicle['color']),
        chassis: optional(vehicle['chassis']),
        renavam: optional(vehicle['renavam']),
      ),
      driver: TowIntakePerson(
        name: text(driver['name']),
        document: optional(driver['document']),
        phone: optional(driver['phone']),
      ),
      owner: TowIntakePerson(
        name: text(owner['name']),
        document: optional(owner['document']),
        phone: optional(owner['phone']),
      ),
      call: call is Map
          ? TowIntakeCall(
              calledAt: optional(call['called_at']),
              arrivalAt: optional(call['arrival_at']),
              origin: optional(call['origin']),
              destination: optional(call['destination']),
              notes: optional(call['notes']),
              latitude: number(call['latitude']),
              longitude: number(call['longitude']),
            )
          : null,
    );
  }

  /// Converte para o payload enfileirado (APENAS chaves permitidas).
  ///
  /// O `local_id` e o `version` são adicionados pelo repositório de forma
  /// explícita (fora deste mapa), para que nenhuma chave extra vaze.
  Map<String, Object?> toEnqueuePayload(String workOrderId) => {
    'work_order_id': workOrderId,
    ..._toFields(),
  };

  Map<String, Object?> _toFields() => {
    'drv_number': drvNumber,
    'vehicle': vehicle.toPayload(),
    'driver': driver.toPayload(),
    'owner': owner.toPayload(),
    'call': call?.toPayload(),
  }..removeWhere((_, v) => v == null);
}

/// Armazenamento do rascunho (abstração para injeção/in-memory/persistência).
abstract class TowIntakeDraftStore {
  Future<TowIntakeDraft?> load(TowIntakeScope scope);
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft);
  Future<void> clearIfMatches(TowIntakeScope scope, TowIntakeDraft sent);
}

/// Implementação em memória (chave idêntica ao padrão de `ServiceNotes`).
class InMemoryTowIntakeDraftStore implements TowIntakeDraftStore {
  InMemoryTowIntakeDraftStore([Map<String, TowIntakeDraft>? seed])
    : _entries = {...?seed};

  final Map<String, TowIntakeDraft> _entries;

  static String _key(TowIntakeScope scope) =>
      '${scope.tenantId}\u0000${scope.userId}\u0000${scope.workOrderLocalId}';

  @override
  Future<TowIntakeDraft?> load(TowIntakeScope scope) async =>
      _entries[_key(scope)];

  @override
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft) async {
    _entries[_key(scope)] = draft;
  }

  @override
  Future<void> clearIfMatches(TowIntakeScope scope, TowIntakeDraft sent) async {
    final key = _key(scope);
    final current = _entries[key];
    if (current != null && _sameDraft(current, sent)) _entries.remove(key);
  }
}

/// Persiste os campos, inclusive incompletos, no armazenamento seguro do app.
class SecureTowIntakeDraftStore implements TowIntakeDraftStore {
  const SecureTowIntakeDraftStore(this._storage);

  final FlutterSecureStorage _storage;
  static Future<void>? _pendingWrite;

  static Future<void> _serializeWrite(Future<void> Function() write) async {
    final previous = _pendingWrite;
    final done = Completer<void>();
    final pending = done.future;
    _pendingWrite = pending;
    try {
      if (previous != null) await previous;
      await write();
    } finally {
      done.complete();
      if (identical(_pendingWrite, pending)) _pendingWrite = null;
    }
  }

  static String _key(TowIntakeScope scope) {
    final identity = jsonEncode([
      scope.tenantId,
      scope.userId,
      scope.workOrderLocalId,
    ]);
    return 'tow_intake_draft.v1.${base64Url.encode(utf8.encode(identity))}';
  }

  @override
  Future<TowIntakeDraft?> load(TowIntakeScope scope) async {
    final raw = await _storage.read(key: _key(scope));
    if (raw == null) return null;
    final decoded = jsonDecode(raw);
    final draft = decoded is Map<String, Object?>
        ? TowIntakeDraft.fromPayload(decoded)
        : null;
    if (draft == null) throw const FormatException('Rascunho inválido.');
    return draft;
  }

  @override
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft) =>
      _serializeWrite(
        () => _storage.write(
          key: _key(scope),
          value: jsonEncode(draft._toFields()),
        ),
      );

  @override
  Future<void> clearIfMatches(TowIntakeScope scope, TowIntakeDraft sent) =>
      _serializeWrite(() async {
        final key = _key(scope);
        final current = await _storage.read(key: key);
        if (current == jsonEncode(sent._toFields())) {
          await _storage.delete(key: key);
        }
      });
}

bool _sameDraft(TowIntakeDraft current, TowIntakeDraft sent) =>
    jsonEncode(current._toFields()) == jsonEncode(sent._toFields());

/// Fallback para instâncias construídas diretamente, fora dos providers.
final sharedTowIntakeDraftStore = InMemoryTowIntakeDraftStore();
