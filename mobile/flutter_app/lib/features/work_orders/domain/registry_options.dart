import 'package:equatable/equatable.dart';

/// Viatura selecionável (cadastro) para vincular a uma OS.
/// Origem: GET /api/v1/work-orders/vehicle-options (envelope `{ items: [...] }`).
class VehicleOption extends Equatable {
  const VehicleOption({
    required this.id,
    required this.plate,
    required this.model,
  });

  final String id;
  final String plate;
  final String model;

  /// Rótulo denso para o seletor: "ABC-1234 · Ducato".
  String get label {
    final trimmedPlate = plate.trim();
    final trimmedModel = model.trim();
    if (trimmedPlate.isNotEmpty && trimmedModel.isNotEmpty) {
      return '$trimmedPlate · $trimmedModel';
    }
    if (trimmedPlate.isNotEmpty) return trimmedPlate;
    if (trimmedModel.isNotEmpty) return trimmedModel;
    return id;
  }

  @override
  List<Object?> get props => [id, plate, model];
}

/// Equipe selecionável (cadastro) para vincular a uma OS.
/// Origem: GET /api/v1/teams (envelope `{ data: { items: [...] } }`).
class TeamOption extends Equatable {
  const TeamOption({required this.id, required this.name});

  final String id;
  final String name;

  String get label => name.trim().isEmpty ? id : name.trim();

  @override
  List<Object?> get props => [id, name];
}

/// Conjunto de opções de cadastro para a tela de seleção viatura/equipe.
class RegistryOptions extends Equatable {
  const RegistryOptions({
    required this.vehicles,
    required this.teams,
    this.vehiclesDenied = false,
    this.vehiclesFailed = false,
    this.teamsFailed = false,
  });

  final List<VehicleOption> vehicles;
  final List<TeamOption> teams;

  /// O servidor recusou a lista de viaturas (403).
  final bool vehiclesDenied;

  /// A lista não carregou (rede, erro do servidor ou resposta inválida). É
  /// diferente de lista vazia: o valor atual da OS segue valendo no servidor.
  final bool vehiclesFailed;
  final bool teamsFailed;

  static const RegistryOptions empty = RegistryOptions(
    vehicles: <VehicleOption>[],
    teams: <TeamOption>[],
  );

  @override
  List<Object?> get props => [
    vehicles,
    teams,
    vehiclesDenied,
    vehiclesFailed,
    teamsFailed,
  ];
}
