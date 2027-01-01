import 'nav_contract.dart';

/// Frases próprias, independentes do texto e do idioma do fornecedor de rota.
String navInstruction(NavStep step, {double meters = 0}) {
  final direction = switch (step.modifier) {
    'left' => 'à esquerda',
    'right' => 'à direita',
    'slight_left' => 'levemente à esquerda',
    'slight_right' => 'levemente à direita',
    'sharp_left' => 'acentuadamente à esquerda',
    'sharp_right' => 'acentuadamente à direita',
    _ => 'em frente',
  };
  final road = step.roadName?.trim().replaceAll(RegExp(r'\s+'), ' ');
  final via = road == null || road.isEmpty ? '' : ', na via $road';
  final exit = step.exitNumber;
  final action = switch (step.type) {
    'depart' => 'Siga $direction$via',
    'continue' => 'Continue $direction$via',
    'turn' =>
      direction == 'em frente' ? 'Siga em frente$via' : 'Vire $direction$via',
    'keep' =>
      direction == 'em frente'
          ? 'Siga em frente$via'
          : 'Mantenha-se $direction$via',
    'ramp' => 'Pegue a rampa $direction$via',
    'enter_highway' => 'Entre na rodovia$via',
    'exit_highway' => 'Saia da rodovia $direction$via',
    'u_turn' => 'Faça o retorno$via',
    'roundabout_enter' =>
      exit != null && exit > 0
          ? 'Na rotatória, pegue a saída $exit$via'
          : 'Entre na rotatória$via',
    'roundabout_exit' =>
      exit != null && exit > 0
          ? 'Pegue a saída $exit da rotatória$via'
          : 'Saia da rotatória$via',
    'arrive' => 'O destino está à frente$via',
    _ => 'Siga em frente$via',
  };
  if (!meters.isFinite || meters <= 0) return '$action.';
  final rounded = (meters / 10).round() * 10;
  return 'Em ${rounded < 10 ? 10 : rounded} metros, ${action[0].toLowerCase()}${action.substring(1)}.';
}
