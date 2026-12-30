import 'dart:async';

import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';

import '../../../shared/ui/campo_kit.dart';

/// Situação da leitura do recibo.
enum LeituraRecibo {
  /// Lida: valor e data conferidos, estabelecimento a revisar.
  lida,

  /// Tudo conferido.
  conferida,

  /// Lida, mas o estabelecimento veio vazio.
  semEstabelecimento,

  /// A leitura está em andamento.
  lendo,

  /// Não deu para ler: o técnico digita.
  naoLeu,
}

/// Um campo lido do recibo, com a confiança da leitura.
class CampoLido {
  const CampoLido({required this.valor, this.confianca, this.conferido = true});

  final String valor;

  /// "98% confiança"; nulo esconde o selo.
  final String? confianca;
  final bool conferido;
}

/// B-LEG-M10-07 — Revisar leitura do recibo (ocr-placa.png aprovado,
/// maquete 2affb3ba). Foto do recibo com os campos lidos marcados, câmera
/// para outra foto, Valor, Data e Estabelecimento com a confiança e o botão
/// fixo "Concluir".
///
/// Pendência de backend (registrada no diário do bloco): não há rota que
/// leia a foto e devolva os campos com a confiança; quem abre a tela entrega
/// a leitura (do aparelho) ou [LeituraRecibo.naoLeu].
class RevisarLeituraReciboTela extends StatefulWidget {
  const RevisarLeituraReciboTela({
    required this.leitura,
    this.codigoOs = 'OS',
    this.titulo = 'Revisar leitura',
    this.subtitulo,
    this.situacao = CampoSituacao.normal,
    this.valor,
    this.data,
    this.estabelecimento,
    this.foto,
    this.onTirarOutraFoto,
    this.onConcluir,
    this.onEditar,
    this.rascunho = const {},
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    super.key,
  });

  final Map<String, String> rascunho;
  final Future<void> Function(
    String valor,
    String data,
    String estabelecimento,
  )?
  onEditar;

  final LeituraRecibo leitura;
  final String codigoOs;
  final String titulo;
  final String? subtitulo;
  final CampoSituacao situacao;
  final CampoLido? valor;
  final CampoLido? data;
  final CampoLido? estabelecimento;

  /// Foto do recibo (do aparelho). Nula mostra um quadro neutro.
  final ImageProvider? foto;
  final VoidCallback? onTirarOutraFoto;

  /// Recebe valor, data e estabelecimento revisados.
  final FutureOr<void> Function(
    String valor,
    String data,
    String estabelecimento,
  )?
  onConcluir;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;

  @override
  State<RevisarLeituraReciboTela> createState() =>
      _RevisarLeituraReciboTelaState();
}

class _RevisarLeituraReciboTelaState extends State<RevisarLeituraReciboTela> {
  late final TextEditingController _valor;
  late final TextEditingController _data;
  late final TextEditingController _estab;
  bool _salvando = false;

  bool get _naoLeu =>
      widget.leitura == LeituraRecibo.naoLeu ||
      widget.situacao == CampoSituacao.offline;

  @override
  void initState() {
    super.initState();
    _valor = TextEditingController(
      text: widget.rascunho['amount'] ?? (_naoLeu ? '' : widget.valor?.valor),
    );
    _data = TextEditingController(
      text: widget.rascunho['date'] ?? (_naoLeu ? '' : widget.data?.valor),
    );
    _estab = TextEditingController(
      text:
          widget.rascunho['vendor_name'] ??
          (_naoLeu || widget.leitura == LeituraRecibo.semEstabelecimento
              ? ''
              : widget.estabelecimento?.valor),
    );
    for (final c in [_valor, _data, _estab]) {
      c.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    _valor.dispose();
    _data.dispose();
    _estab.dispose();
    super.dispose();
  }

  bool get _completo =>
      _valor.text.trim().isNotEmpty &&
      _data.text.trim().isNotEmpty &&
      _estab.text.trim().isNotEmpty;

  Future<void>? _gravacaoRascunho;

  void _editar(String _) {
    final editar = widget.onEditar;
    if (editar == null) return;
    final gravacao = _gravacaoRascunho = editar(
      _valor.text,
      _data.text,
      _estab.text,
    );
    unawaited(
      gravacao.catchError((Object _) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('Não foi possível guardar o rascunho.'),
            ),
          );
        }
      }),
    );
  }

  Future<void> _concluir() async {
    final concluir = widget.onConcluir;
    if (concluir == null || _salvando || !_completo) return;
    setState(() => _salvando = true);
    try {
      await _gravacaoRascunho;
      await concluir(_valor.text.trim(), _data.text.trim(), _estab.text.trim());
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Não foi possível salvar a revisão.')),
        );
      }
    } finally {
      if (mounted) setState(() => _salvando = false);
    }
  }

  Widget _campo({
    required String id,
    required String rotulo,
    required TextEditingController controller,
    CampoLido? lido,
    String? dica,
    TextInputType? teclado,
    String? erro,
  }) {
    final mostrarSelo = !_naoLeu && lido?.confianca != null;
    final tom = lido == null
        ? CampoTom.neutro
        : (lido.conferido ? CampoTom.sucesso : CampoTom.atencao);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextField(
        key: Key('recibo-$id'),
        controller: controller,
        enabled: !_salvando,
        onChanged: _editar,
        keyboardType: teclado,
        decoration: InputDecoration(
          labelText: rotulo,
          hintText: dica,
          errorText: erro,
          border: const OutlineInputBorder(),
          suffixIcon: mostrarSelo
              ? Padding(
                  padding: const EdgeInsets.all(10),
                  child: CampoChip(lido!.confianca!, tom: tom),
                )
              : null,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final w = widget;
    final c = context.psCores;
    final lendo = w.leitura == LeituraRecibo.lendo;
    final semEstab = w.leitura == LeituraRecibo.semEstabelecimento;
    final mostraLeitura =
        !_naoLeu && (w.leitura == LeituraRecibo.lida || semEstab);

    final recibo = Semantics(
      label: w.foto == null ? 'Foto do recibo indisponível' : 'Foto do recibo',
      child: Container(
        height: 180,
        margin: const EdgeInsets.only(bottom: 16),
        decoration: BoxDecoration(
          color: c.superficie2,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: c.textoMudo),
          image: w.foto == null
              ? null
              : DecorationImage(image: w.foto!, fit: BoxFit.cover),
        ),
        child: Stack(
          children: [
            if (w.foto == null)
              Center(
                child: Icon(
                  Icons.receipt_long_outlined,
                  size: 48,
                  color: c.textoMudo,
                ),
              ),
            if (lendo)
              const Positioned(
                left: 12,
                top: 12,
                child: CampoChip('Lendo o recibo…', tom: CampoTom.informacao),
              ),
            if (w.situacao.noAparelho)
              const Positioned(
                left: 12,
                top: 12,
                child: CampoChip(
                  'No aparelho',
                  tom: CampoTom.pendente,
                  icone: Icons.pending_actions_outlined,
                ),
              ),
            if (w.onTirarOutraFoto != null)
              Positioned(
                right: 8,
                bottom: 8,
                child: IconButton.filled(
                  tooltip: 'Tirar outra foto do recibo',
                  constraints: const BoxConstraints(
                    minWidth: 48,
                    minHeight: 48,
                  ),
                  onPressed: w.onTirarOutraFoto,
                  icon: const Icon(Icons.photo_camera_outlined),
                ),
              ),
          ],
        ),
      ),
    );

    final List<Widget> form;
    if (lendo) {
      form = [const CampoEsqueleto(cartoes: 3, rotulo: 'Lendo o recibo')];
    } else {
      form = [
        if (w.leitura == LeituraRecibo.naoLeu)
          const CampoFaixa(
            tom: CampoTom.atencao,
            icone: Icons.warning_amber_outlined,
            destaque: 'Não deu para ler o recibo.',
            texto: 'Confira o comprovante e preencha os campos.',
          ),
        _campo(
          id: 'valor',
          rotulo: mostraLeitura ? 'Valor detectado' : 'Valor',
          controller: _valor,
          lido: w.valor,
          dica: 'R\$ 0,00',
          teclado: const TextInputType.numberWithOptions(decimal: true),
        ),
        _campo(
          id: 'data',
          rotulo: mostraLeitura ? 'Data detectada' : 'Data',
          controller: _data,
          lido: w.data,
          dica: 'dd/mm/aaaa',
          teclado: TextInputType.datetime,
        ),
        _campo(
          id: 'estabelecimento',
          rotulo: 'Estabelecimento',
          controller: _estab,
          lido: semEstab ? null : w.estabelecimento,
          dica: 'Nome no recibo',
          erro: semEstab && _estab.text.trim().isEmpty
              ? 'Informe o estabelecimento para concluir.'
              : null,
        ),
      ];
    }

    final Widget rodape;
    if (lendo) {
      rodape = const CampoRodape(
        nota: 'Aguarde a leitura do recibo ou digite os valores.',
        botao: CampoBotaoPrincipal(rotulo: 'Concluir'),
      );
    } else {
      final nota = !_completo
          ? (semEstab
                ? 'Informe o estabelecimento para concluir.'
                : 'Preencha valor, data e estabelecimento para concluir.')
          : (w.situacao == CampoSituacao.offline
                ? 'Sem conexão: a despesa e a foto ficam no aparelho até a central receber.'
                : null);
      rodape = CampoRodape(
        nota: nota,
        botao: CampoBotaoPrincipal(
          rotulo: _salvando ? 'Salvando…' : 'Concluir',
          onPressed: _completo && !_salvando && w.onConcluir != null
              ? _concluir
              : null,
        ),
      );
    }

    return CampoTela(
      situacao: w.situacao,
      cabecalho: CampoCabecalho(
        titulo: w.titulo,
        subtitulo: w.subtitulo ?? 'Recibo · ${w.codigoOs}',
        selo: w.situacao.bloqueiaConteudo ? null : seloEnvio(w.situacao),
        rotuloVoltar: 'Voltar para a despesa',
        onVoltar: w.onVoltar,
      ),
      rotuloCarregando: 'Carregando o recibo',
      onTentarDeNovo: w.onTentarDeNovo,
      onVerFila: w.onVerFila,
      corpo: [
        CampoTopoSituacao(
          situacao: w.situacao,
          mostrarHorario: false,
          textoSemRede:
              'Sem conexão. A foto fica guardada no aparelho e você pode digitar os valores agora.',
          textoDesatualizado:
              'O relatório de despesas pode ter mudado na central.',
        ),
        CampoCartaoEnvio(situacao: w.situacao, oQue: 'Recibo'),
        recibo,
        ...form,
      ],
      rodape: rodape,
    );
  }
}
