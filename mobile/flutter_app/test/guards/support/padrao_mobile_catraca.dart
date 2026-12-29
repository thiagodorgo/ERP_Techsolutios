import 'dart:convert';
import 'dart:io';

import 'padrao_mobile_letra_analisador.dart';

String _caminhoCanonico(String caminho) {
  final partes = caminho.replaceAll(r'\', '/').split('/');
  if (partes.length < 2 ||
      partes.first != 'lib' ||
      partes.any((parte) => parte.isEmpty || parte == '.' || parte == '..')) {
    throw FormatException('Caminho relativo inválido: $caminho');
  }
  return partes.join('/');
}

Map<String, int> _normalizar(Map<String, int> contagens) {
  final resultado = <String, int>{};
  for (final entrada in contagens.entries) {
    final caminho = _caminhoCanonico(entrada.key);
    if (resultado.containsKey(caminho) || entrada.value <= 0) {
      throw FormatException('Entrada inválida ou duplicada: ${entrada.key}');
    }
    resultado[caminho] = entrada.value;
  }
  return resultado;
}

/// Compara o registro injetado com a medição atual, exigindo ganhos travados.
List<String> compararCatraca(
  Map<String, int> baseline,
  Map<String, int> atual,
) {
  final esperado = _normalizar(baseline);
  final medido = _normalizar(atual);
  final caminhos = {...esperado.keys, ...medido.keys}.toList()..sort();
  return [
    for (final caminho in caminhos)
      if ((esperado[caminho] ?? 0) != (medido[caminho] ?? 0))
        '$caminho: baseline ${esperado[caminho] ?? 0}, atual ${medido[caminho] ?? 0}',
  ];
}

/// Gera o registro ordenado a partir de fontes indexadas pelo caminho em lib/.
String gerarJsonCatraca(Map<String, String> fontes) {
  final contagens = <String, int>{};
  final vistos = <String>{};
  for (final entrada in fontes.entries) {
    final caminho = _caminhoCanonico(entrada.key);
    if (!vistos.add(caminho)) {
      throw FormatException('Caminho duplicado: $caminho');
    }
    final total = analisarLetra(entrada.value)
        .where(
          (ocorrencia) =>
              ocorrencia.categoria == 'L1' || ocorrencia.categoria == 'L2',
        )
        .length;
    if (total > 0) contagens[caminho] = total;
  }
  final ordenado = <String, int>{};
  for (final caminho in contagens.keys.toList()..sort()) {
    ordenado[caminho] = contagens[caminho]!;
  }
  return '${const JsonEncoder.withIndent('  ').convert(ordenado)}\n';
}

/// Lê a árvore lib/ da raiz do app com caminhos relativos e canônicos.
Map<String, String> lerFontesDaCatraca() {
  final fontes = <String, String>{};
  for (final entidade in Directory(
    'lib',
  ).listSync(recursive: true, followLinks: false)) {
    if (entidade is File && entidade.path.endsWith('.dart')) {
      fontes[_caminhoCanonico(entidade.path)] = entidade.readAsStringSync();
    }
  }
  return fontes;
}

/// Executar na raiz do app; a saída padrão pode ser redirecionada ao fixture.
void main() {
  stdout.write(gerarJsonCatraca(lerFontesDaCatraca()));
}
