// appvis1-2412 (item 1.a) — as medidas do padrão visual.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/shared/theme/ps_medidas.dart';

void main() {
  group('letra — os 7 tamanhos do padrão', () {
    test('valores exatos e distintos', () {
      final tamanhos = {
        PsMedidas.letra28,
        PsMedidas.letra22,
        PsMedidas.letra18,
        PsMedidas.letra16,
        PsMedidas.letra14,
        PsMedidas.letra13,
        PsMedidas.letra12,
      };
      expect(tamanhos, {28.0, 22.0, 18.0, 16.0, 14.0, 13.0, 12.0});
    });
  });

  group('espaço e margem', () {
    test('seis espaços e a margem fixa de 16', () {
      expect(
        {
          PsMedidas.espaco4,
          PsMedidas.espaco8,
          PsMedidas.espaco12,
          PsMedidas.espaco16,
          PsMedidas.espaco20,
          PsMedidas.espaco24,
        },
        {4.0, 8.0, 12.0, 16.0, 20.0, 24.0},
      );
      expect(PsMedidas.margemTela, 16);
    });
  });

  group('canto', () {
    // k01-acabamento: cantos maiores e coerentes, do selo ao painel.
    test('8 no selo, 14 no botão e no campo, 18 no cartão, 20 no diálogo, '
        '24 no painel', () {
      expect(PsMedidas.cantoSelo, 8);
      expect(PsMedidas.cantoBotao, 14);
      expect(PsMedidas.cantoCampo, 14);
      expect(PsMedidas.cantoCartao, 18);
      expect(PsMedidas.cantoDialogo, 20);
      expect(PsMedidas.cantoPainel, 24);
    });
  });

  group('toque', () {
    test('mínimo 48 e botão principal 52', () {
      expect(PsMedidas.toqueMinimo, 48);
      expect(PsMedidas.botaoPrincipal, 52);
    });
  });

  group('movimento', () {
    test('durações 110/220/280 e curva (.2,0,0,1)', () {
      expect(PsMedidas.movimentoToque, const Duration(milliseconds: 110));
      expect(PsMedidas.movimentoTroca, const Duration(milliseconds: 220));
      expect(PsMedidas.movimentoPainel, const Duration(milliseconds: 280));
      expect(PsMedidas.curva, const Cubic(0.2, 0, 0, 1));
    });

    test('zera no alto contraste e quando pede menos movimento', () {
      const pedido = PsMedidas.movimentoTroca;
      expect(
        PsMedidas.movimento(
          pedido: pedido,
          altoContraste: false,
          menosMovimento: false,
        ),
        pedido,
      );
      expect(
        PsMedidas.movimento(
          pedido: pedido,
          altoContraste: true,
          menosMovimento: false,
        ),
        Duration.zero,
      );
      expect(
        PsMedidas.movimento(
          pedido: pedido,
          altoContraste: false,
          menosMovimento: true,
        ),
        Duration.zero,
      );
      expect(
        PsMedidas.movimento(
          pedido: pedido,
          altoContraste: true,
          menosMovimento: true,
        ),
        Duration.zero,
      );
    });
  });
}
