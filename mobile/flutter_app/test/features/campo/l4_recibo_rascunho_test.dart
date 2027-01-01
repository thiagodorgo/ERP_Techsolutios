import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'campo_test_support.dart';

void main() {
  testWidgets('L4-20 nota única e rascunho reaberto conservam campos', (
    tester,
  ) async {
    var rascunho = <String, String>{};
    Future<void> editar(String v, String d, String e) async {
      rascunho = {'amount': v, 'date': d, 'vendor_name': e};
    }

    await montarCampo(
      tester,
      RevisarLeituraReciboTela(leitura: LeituraRecibo.naoLeu, onEditar: editar),
    );
    expect(find.text('Não deu para ler. Preencha os campos.'), findsOneWidget);
    expect(find.text('Falta: valor, data, estabelecimento'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('recibo-valor')), '42,50');
    await tester.pumpAndSettle();
    expect(find.text('Falta: data, estabelecimento'), findsOneWidget);
    await montarCampo(
      tester,
      RevisarLeituraReciboTela(
        key: UniqueKey(),
        leitura: LeituraRecibo.naoLeu,
        rascunho: rascunho,
        onEditar: editar,
      ),
    );
    final campo = tester.widget<TextField>(
      find.byKey(const Key('recibo-valor')),
    );
    expect(campo.controller!.text, '42,50');
    expect(find.text('Falta: data, estabelecimento'), findsOneWidget);
    expect(rascunho['amount'], '42,50');
  });
}
