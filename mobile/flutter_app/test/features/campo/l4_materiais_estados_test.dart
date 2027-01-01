import 'package:erp_techsolutions_mobile/features/campo/ui/materiais_usados_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'campo_test_support.dart';

void main() {
  const rotulos = {
    MaterialEnvio.sincronizado: 'Enviado',
    MaterialEnvio.pendente: 'Pendente',
    MaterialEnvio.noAparelho: 'No aparelho',
    MaterialEnvio.recusado: 'Recusado',
    MaterialEnvio.falha: 'Falha no envio',
    MaterialEnvio.conflito: 'Mudou na central',
  };
  for (final envio in MaterialEnvio.values) {
    testWidgets('L4-18 ${envio.name} mantém quantidade e ação', (tester) async {
      MaterialUsado? removido;
      final material = MaterialUsado(
        nome: 'Fusível',
        codigo: 'F01',
        quantidade: 2,
        unidade: 'un',
        envio: envio,
        estoqueDisponivel: 5,
      );
      await montarCampo(
        tester,
        Scaffold(
          body: MaterialUsadoCartao(
            material: material,
            viatura: 'Viatura 07',
            onRemover: (m) => removido = m,
          ),
        ),
      );
      expect(find.text(rotulos[envio]!), findsOneWidget);
      if (envio == MaterialEnvio.recusado) {
        expect(find.textContaining('tem 5 un'), findsOneWidget);
      }
      await tester.tap(find.bySemanticsLabel('Remover Fusível'));
      expect(removido, same(material));
      expect(removido!.quantidade, 2);
      expect(tester.takeException(), isNull);
    });
  }
}
