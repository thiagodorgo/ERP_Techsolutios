import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../checklists/ui/signature_pad.dart';
import '../../../shared/ui/campo_kit.dart';

/// Equipamento do cliente atendido pelo prestador.
///
/// Pendência de backend (no diário do bloco): não há cadastro de equipamento
/// ligado à OS; quem abre a tela passa o que tiver.
class EquipamentoCliente {
  const EquipamentoCliente({required this.nome, this.linha, this.serie});

  final String nome;
  final String? linha;
  final String? serie;
}

/// Material lançado na execução do prestador.
class MaterialPrestador {
  const MaterialPrestador({
    required this.nome,
    required this.codigo,
    required this.quantidade,
  });

  final String nome;
  final String codigo;
  final String quantidade;
}

Widget _fotos(
  List<CampoFotoSituacao> fotos,
  String prefixo,
  VoidCallback? onAdicionar,
) => Wrap(
  spacing: 8,
  runSpacing: 8,
  children: [
    for (var i = 0; i < fotos.length; i++)
      CampoFoto(rotulo: '$prefixo ${i + 1}', situacao: fotos[i]),
    // d14mbp: sem captura de foto do prestador (MB-4g é de outro agente), o
    // "Adicionar foto" some — nenhum botão sem função.
    if (onAdicionar != null)
      CampoFoto(
        rotulo: 'Adicionar foto',
        situacao: CampoFotoSituacao.adicionar,
        onTap: onAdicionar,
      ),
  ],
);

Widget _textoObrigatorio({
  required Key key,
  required String rotulo,
  required String dica,
  required TextEditingController controller,
}) => Padding(
  padding: const EdgeInsets.only(bottom: 12),
  child: TextField(
    key: key,
    controller: controller,
    minLines: 4,
    maxLines: 8,
    decoration: InputDecoration(
      labelText: '$rotulo *',
      hintText: dica,
      helperText: 'Obrigatório',
      border: const OutlineInputBorder(),
      alignLabelWithHint: true,
    ),
  ),
);

Widget _rodapeAvancar({
  required CampoSituacao situacao,
  required bool completo,
  required String faltando,
  required String semRede,
  required String rotulo,
  required VoidCallback? onPressed,
  IconData? icone,
  Widget? extra,
}) => CampoRodape(
  extra: extra,
  nota: !completo
      ? faltando
      : (situacao == CampoSituacao.offline ? semRede : null),
  botao: CampoBotaoPrincipal(
    rotulo: rotulo,
    icone: icone,
    onPressed: completo ? (onPressed ?? () {}) : null,
  ),
);

CampoCabecalho _cabecalho(
  String titulo,
  String? subtitulo,
  String selo,
  CampoSituacao s,
  VoidCallback? onVoltar, {
  String rotuloVoltar = 'Voltar para a OS',
}) => CampoCabecalho(
  titulo: titulo,
  subtitulo: subtitulo,
  selo: s.bloqueiaConteudo
      ? null
      : (seloEnvio(s) ?? CampoSelo(selo, CampoTom.informacao)),
  rotuloVoltar: rotuloVoltar,
  onVoltar: onVoltar,
);

/// B-LEG-M10-07 — Prestador · diagnóstico (prestador-diagnostico.png
/// aprovado, maquete 2affb3ba): passo a passo de 4 etapas, cliente e
/// equipamento, defeito relatado, diagnóstico técnico obrigatório, fotos e o
/// botão "Avançar", travado até o diagnóstico ser escrito.
class PrestadorDiagnosticoTela extends StatefulWidget {
  const PrestadorDiagnosticoTela({
    required this.codigoOs,
    required this.cliente,
    required this.equipamento,
    required this.defeito,
    this.diagnostico = '',
    this.fotos = const [],
    this.situacao = CampoSituacao.normal,
    this.onAvancar,
    this.onAdicionarFoto,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    this.onMudou,
    this.aviso,
    super.key,
  });

  final String codigoOs;
  final String cliente;
  final EquipamentoCliente equipamento;
  final String defeito;
  final String diagnostico;
  final List<CampoFotoSituacao> fotos;
  final CampoSituacao situacao;
  final ValueChanged<String>? onAvancar;
  final VoidCallback? onAdicionarFoto;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  /// d14mbp — a tela antiga gravava o diagnóstico a cada mudança; este gancho
  /// preserva essa escrita sem reescrever o repositório.
  final ValueChanged<String>? onMudou;

  /// d14mbp — faixa de aviso no topo do corpo (ex.: falha ao salvar no aparelho).
  final Widget? aviso;

  @override
  State<PrestadorDiagnosticoTela> createState() =>
      _PrestadorDiagnosticoTelaState();
}

class _PrestadorDiagnosticoTelaState extends State<PrestadorDiagnosticoTela> {
  late final TextEditingController _texto =
      TextEditingController(text: widget.diagnostico)..addListener(() {
        setState(() {});
        widget.onMudou?.call(_texto.text);
      });

  @override
  void dispose() {
    _texto.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = widget;
    final t = Theme.of(context).textTheme;
    final at = campoTom(context, CampoTom.atencao);
    final completo = _texto.text.trim().length >= 8;
    return CampoTela(
      situacao: w.situacao,
      cabecalho: _cabecalho(
        'Atendimento',
        '${w.codigoOs} · Diagnóstico · ${w.cliente}',
        'Diagnóstico',
        w.situacao,
        w.onVoltar,
      ),
      passos: CampoPassos(nomes: CampoPassos.prestador, atual: 2),
      rotuloCarregando: 'Carregando o atendimento',
      onTentarDeNovo: w.onTentarDeNovo,
      onVerFila: w.onVerFila,
      corpo: [
        if (w.aviso != null) w.aviso!,
        CampoTopoSituacao(situacao: w.situacao, onAtualizar: w.onAtualizar),
        CampoCartaoEnvio(situacao: w.situacao, oQue: 'Diagnóstico'),
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CampoInfoLinha(
                icone: Icons.person_outline,
                rotulo: 'Cliente',
                valor: w.cliente,
              ),
              CampoInfoLinha(
                icone: Icons.handyman_outlined,
                rotulo: w.equipamento.linha,
                valor: w.equipamento.nome,
                // Flexível para não estourar a linha com texto grande: o selo
                // encolhe com reticências antes de empurrar o nome do
                // equipamento para fora do cartão.
                trailing: const Flexible(child: CampoChip('do cadastro')),
              ),
              if (w.equipamento.serie != null)
                Text('Nº série ${w.equipamento.serie}', style: t.bodySmall),
            ],
          ),
        ),
        Semantics(
          container: true,
          label: 'Defeito relatado',
          child: Container(
            width: double.infinity,
            margin: const EdgeInsets.only(bottom: 16),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: at.fundo,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      Icons.warning_amber_outlined,
                      size: 16,
                      color: at.frente,
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Defeito relatado',
                        overflow: TextOverflow.ellipsis,
                        maxLines: 1,
                        style: t.labelLarge?.copyWith(color: at.frente),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  w.defeito,
                  style: t.bodyMedium?.copyWith(color: at.frente),
                ),
              ],
            ),
          ),
        ),
        _textoObrigatorio(
          key: const Key('prestador-diagnostico'),
          rotulo: 'Diagnóstico técnico',
          dica:
              'Descreva a causa identificada, componentes afetados e a ação necessária…',
          controller: _texto,
        ),
        const CampoSecao('Fotos do diagnóstico'),
        _fotos(w.fotos, 'Foto', w.onAdicionarFoto),
      ],
      rodape: _rodapeAvancar(
        situacao: w.situacao,
        completo: completo,
        faltando: 'Descreva o diagnóstico em pelo menos 8 caracteres',
        semRede:
            'Sem conexão: o diagnóstico e as fotos ficam no aparelho até a central receber.',
        rotulo: 'Avançar',
        onPressed: () => w.onAvancar?.call(_texto.text.trim()),
      ),
    );
  }
}

/// B-LEG-M10-07 — Prestador · execução (prestador-execucao.png aprovado):
/// serviço executado obrigatório, fotos, o material usado com "Adicionar"
/// (abre o estoque do técnico) e o botão "Avançar".
class PrestadorExecucaoTela extends StatefulWidget {
  const PrestadorExecucaoTela({
    required this.codigoOs,
    required this.cliente,
    this.servico = '',
    this.fotos = const [],
    this.materiais = const [],
    this.situacao = CampoSituacao.normal,
    this.onAvancar,
    this.onAdicionarMaterial,
    this.onTirarMaterial,
    this.onAdicionarFoto,
    this.onVerFila,
    this.situacaoMateriais,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    this.onMudou,
    this.aviso,
    this.onVerMateriais,
    super.key,
  });

  final String codigoOs;
  final String cliente;
  final String servico;
  final List<CampoFotoSituacao> fotos;
  final List<MaterialPrestador> materiais;
  final CampoSituacao situacao;
  final ValueChanged<String>? onAvancar;
  final VoidCallback? onAdicionarMaterial;
  final ValueChanged<MaterialPrestador>? onTirarMaterial;
  final VoidCallback? onAdicionarFoto;
  final VoidCallback? onVerFila;
  final CampoSituacao? situacaoMateriais;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  /// d14mbp — a tela antiga gravava a execução a cada mudança.
  final ValueChanged<String>? onMudou;

  /// d14mbp — faixa de aviso no topo do corpo (ex.: falha ao salvar no aparelho).
  final Widget? aviso;

  /// d14mbp — abre a tela completa "Materiais usados" (MB-4d).
  final VoidCallback? onVerMateriais;

  @override
  State<PrestadorExecucaoTela> createState() => _PrestadorExecucaoTelaState();
}

class _PrestadorExecucaoTelaState extends State<PrestadorExecucaoTela> {
  late final TextEditingController _texto =
      TextEditingController(text: widget.servico)..addListener(() {
        setState(() {});
        widget.onMudou?.call(_texto.text);
      });

  @override
  void dispose() {
    _texto.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = widget;
    final completo = _texto.text.trim().isNotEmpty;
    final envioMateriais = w.situacaoMateriais ?? w.situacao;
    return CampoTela(
      situacao: w.situacao,
      cabecalho: _cabecalho(
        'Atendimento',
        '${w.codigoOs} · Execução · ${w.cliente}',
        'Execução',
        w.situacao,
        w.onVoltar,
        rotuloVoltar: 'Voltar para o diagnóstico',
      ),
      passos: CampoPassos(nomes: CampoPassos.prestador, atual: 2),
      rotuloCarregando: 'Carregando o atendimento',
      onTentarDeNovo: w.onTentarDeNovo,
      filaNoRodape: false,
      corpo: [
        if (w.aviso != null) w.aviso!,
        CampoTopoSituacao(situacao: w.situacao, onAtualizar: w.onAtualizar),
        CampoCartaoEnvio(situacao: w.situacao, oQue: 'Execução'),
        _textoObrigatorio(
          key: const Key('prestador-servico'),
          rotulo: 'Serviço executado',
          dica:
              'Descreva o que foi feito, peças substituídas e testes realizados…',
          controller: _texto,
        ),
        const CampoSecao('Fotos da execução'),
        _fotos(w.fotos, 'Foto', w.onAdicionarFoto),
        const SizedBox(height: 8),
        CampoSecao(
          'Material usado',
          acao: TextButton.icon(
            style: TextButton.styleFrom(
              minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
            ),
            onPressed: w.onAdicionarMaterial ?? () {},
            icon: const Icon(Icons.add, size: 16),
            label: const Text('Adicionar'),
          ),
        ),
        if (w.materiais.isEmpty)
          const CampoVazio(
            icone: Icons.inventory_2_outlined,
            titulo: 'Nenhum material lançado',
            descricao: 'Se usou peças da sua viatura, toque em Adicionar.',
          )
        else
          CampoCartao(
            child: Column(
              children: [
                for (final m in w.materiais)
                  CampoInfoLinha(
                    icone: Icons.inventory_2_outlined,
                    rotulo: m.codigo,
                    valor: '${m.nome} · ${m.quantidade}',
                    trailing: IconButton(
                      visualDensity: VisualDensity.standard,
                      tooltip: 'Tirar ${m.nome} da lista',
                      constraints: const BoxConstraints(
                        minWidth: 48,
                        minHeight: 48,
                      ),
                      onPressed: () => w.onTirarMaterial?.call(m),
                      icon: const Icon(Icons.close, size: 18),
                    ),
                  ),
              ],
            ),
          ),
        if (w.onVerMateriais != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: CampoBotaoPrincipal(
              rotulo: 'Materiais usados',
              icone: Icons.inventory_2_outlined,
              secundario: true,
              onPressed: w.onVerMateriais,
            ),
          ),
      ],
      rodape: _rodapeAvancar(
        situacao: w.situacao,
        completo: completo,
        faltando: 'Descreva o serviço executado para concluir',
        semRede:
            'Sem conexão: a execução e as fotos ficam no aparelho até a central receber.',
        rotulo: 'Avançar',
        extra: _faixaFilaMateriais(envioMateriais, w.onVerFila),
        onPressed: () => w.onAvancar?.call(_texto.text.trim()),
      ),
    );
  }
}

Widget? _faixaFilaMateriais(CampoSituacao situacao, VoidCallback? onVerFila) {
  if (!situacao.mostraFila || onVerFila == null) return null;
  final falha = situacao == CampoSituacao.falha;
  return Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      CampoFaixa(
        tom: falha ? CampoTom.erro : CampoTom.pendente,
        icone: Icons.pending_actions_outlined,
        texto: falha ? 'Falha no envio' : 'Materiais na fila',
      ),
      CampoBotaoPrincipal(
        rotulo: 'Ver fila de envio',
        secundario: true,
        onPressed: onVerFila,
      ),
    ],
  );
}

/// Assinatura já coletada: o nome de quem assinou e os traços, no formato
/// do `SignatureStrokes` que o checklist já usa.
class AssinaturaCliente {
  const AssinaturaCliente({required this.nome, required this.tracos});

  final String nome;
  final String tracos;
}

class _AssinaturaSoLeitura extends StatefulWidget {
  const _AssinaturaSoLeitura(this.tracos);

  final String tracos;

  @override
  State<_AssinaturaSoLeitura> createState() => _AssinaturaSoLeituraState();
}

class _AssinaturaSoLeituraState extends State<_AssinaturaSoLeitura> {
  late final SignaturePadController _c = SignaturePadController(
    initial: widget.tracos,
  );

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      SignaturePad(controller: _c, height: 90, readOnly: true);
}

/// B-LEG-M10-07 — Prestador · resumo (prestador-resumo.png aprovado): cartão
/// da OS, avaliação técnica, serviço executado, material usado, assinatura do
/// cliente e o botão "Concluir", travado até a assinatura.
///
/// Pendência de backend: a assinatura com o nome de quem assinou, ligada à
/// conclusão (tipo "assinatura" e a trava na conclusão).
class PrestadorResumoTela extends StatelessWidget {
  const PrestadorResumoTela({
    required this.codigoOs,
    required this.cliente,
    required this.equipamento,
    required this.avaliacao,
    required this.servico,
    this.materiais = const [],
    this.assinatura,
    this.situacao = CampoSituacao.normal,
    this.onAdicionarAssinatura,
    this.onConcluir,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    super.key,
  });

  final String codigoOs;
  final String cliente;
  final String equipamento;
  final String avaliacao;
  final String servico;
  final List<MaterialPrestador> materiais;
  final AssinaturaCliente? assinatura;
  final CampoSituacao situacao;
  final VoidCallback? onAdicionarAssinatura;
  final VoidCallback? onConcluir;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    Widget bloco(String titulo, String texto) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        CampoSecao(titulo),
        CampoCartao(
          child: SizedBox(
            width: double.infinity,
            child: Text(texto.isEmpty ? '—' : texto, style: t.bodyMedium),
          ),
        ),
      ],
    );

    return CampoTela(
      situacao: situacao,
      cabecalho: _cabecalho('Conclusão', null, 'Revisão', situacao, onVoltar),
      passos: CampoPassos(nomes: CampoPassos.prestador, atual: 3),
      rotuloCarregando: 'Carregando o resumo',
      onTentarDeNovo: onTentarDeNovo,
      filaNoRodape: false,
      corpo: [
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: onAtualizar,
          textoSemRede:
              'Sem conexão. Você pode concluir: a conclusão e as fotos ficam no aparelho e vão quando a internet voltar.',
        ),
        CampoCartaoEnvio(situacao: situacao, oQue: 'Conclusão'),
        CampoCartao(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      codigoOs,
                      style: t.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                        fontFamily: 'monospace',
                      ),
                    ),
                  ),
                  const CampoChip('Prestador', tom: CampoTom.informacao),
                ],
              ),
              CampoInfoLinha(icone: Icons.person_outline, valor: cliente),
              CampoInfoLinha(
                icone: Icons.inventory_2_outlined,
                valor: equipamento,
              ),
            ],
          ),
        ),
        bloco('Avaliação técnica', avaliacao),
        bloco('Serviço executado', servico),
        CampoSecao('Material usado · ${materiais.length}'),
        if (materiais.isEmpty)
          const CampoCartao(child: Text('Nenhum material lançado'))
        else
          CampoCartao(
            child: Column(
              children: [
                for (final m in materiais)
                  CampoInfoLinha(
                    icone: Icons.inventory_2_outlined,
                    rotulo: m.codigo,
                    valor: '${m.nome} · ${m.quantidade}',
                  ),
              ],
            ),
          ),
        const CampoSecao('Assinatura'),
        const Padding(
          padding: EdgeInsets.only(bottom: 8),
          child: Text(avisoAssinaturaSoNaTela),
        ),
        if (assinatura != null)
          Semantics(
            label: 'Assinatura do cliente coletada: ${assinatura!.nome}',
            image: true,
            excludeSemantics: true,
            child: CampoCartao(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _AssinaturaSoLeitura(assinatura!.tracos),
                  const SizedBox(height: 6),
                  Text(assinatura!.nome, style: t.bodySmall),
                ],
              ),
            ),
          )
        else
          CampoBotaoPrincipal(
            rotulo: 'Adicionar assinatura do cliente',
            icone: Icons.draw_outlined,
            secundario: true,
            onPressed: onAdicionarAssinatura ?? () {},
          ),
      ],
      rodape: _rodapeAvancar(
        situacao: situacao,
        completo: assinatura != null,
        faltando: 'Colete a assinatura do cliente para concluir',
        semRede:
            'Sem conexão: a conclusão fica no aparelho até a central receber.',
        rotulo: 'Concluir',
        extra: _faixaFilaMateriais(situacao, onVerFila),
        icone: Icons.check,
        onPressed: onConcluir,
      ),
    );
  }
}

/// A assinatura ainda não tem onde ser gravada no servidor: a tela diz isso.
const avisoAssinaturaSoNaTela =
    'A assinatura ainda não é guardada nem enviada à central: ela vale só nesta tela.';

/// Folha "Assinatura do cliente": nome de quem assina, quadro para assinar
/// com o dedo, "Limpar" e "Confirmar assinatura" (travado com o quadro vazio).
class AssinaturaClienteFolha extends StatefulWidget {
  const AssinaturaClienteFolha({
    this.nomeInicial = '',
    this.onSalvar,
    super.key,
  });

  final String nomeInicial;
  final ValueChanged<AssinaturaCliente>? onSalvar;

  @override
  State<AssinaturaClienteFolha> createState() => _AssinaturaClienteFolhaState();
}

class _AssinaturaClienteFolhaState extends State<AssinaturaClienteFolha> {
  late final TextEditingController _nome = TextEditingController(
    text: widget.nomeInicial,
  )..addListener(() => setState(() {}));
  final SignaturePadController _traco = SignaturePadController();

  @override
  void initState() {
    super.initState();
    _traco.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _nome.dispose();
    _traco.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pronto = _traco.isNotEmpty && _nome.text.trim().isNotEmpty;
    return CampoFolha(
      titulo: 'Assinatura do cliente',
      texto: 'Peça ao responsável para assinar com o dedo dentro do quadro.',
      children: [
        TextField(
          key: const Key('assinatura-nome'),
          controller: _nome,
          decoration: const InputDecoration(
            labelText: 'Nome de quem assina',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 12),
        Semantics(
          label: _traco.isEmpty
              ? 'Quadro para assinar, vazio'
              : 'Quadro para assinar, assinado',
          child: SignaturePad(controller: _traco, height: 160),
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: CampoBotaoPrincipal(
                rotulo: 'Limpar',
                secundario: true,
                onPressed: _traco.isEmpty ? null : _traco.clear,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: CampoBotaoPrincipal(
                rotulo: 'Confirmar assinatura',
                onPressed: pronto
                    ? () => widget.onSalvar?.call(
                        AssinaturaCliente(
                          nome: _nome.text.trim(),
                          tracos: _traco.encode(),
                        ),
                      )
                    : null,
              ),
            ),
          ],
        ),
      ],
    );
  }
}

/// Uma peça do estoque da viatura.
class PecaEstoque {
  const PecaEstoque({
    required this.nome,
    required this.saldo,
    this.selecionada = 0,
    this.codigo,
    this.disponivel,
    this.unidade = 'un',
    this.ultimaUnidade = false,
  });

  final String nome;
  final String saldo;

  /// Quantidade escolhida para a OS (0 = não escolhida).
  final int selecionada;

  /// SKU da peça (o código do detalhe; o host usa para gravar a seleção).
  final String? codigo;

  /// Saldo em número: limita a seleção (inteiros) e escreve a nota do detalhe.
  final num? disponivel;
  final String unidade;

  /// Saldo de 1 ou menos (o filtro "Última unidade").
  final bool ultimaUnidade;
}

enum _FiltroEstoque { todas, selecionadas, ultima }

/// B-LEG-M10-07 — Estoque do técnico (prestador-estoque-tecnico.png
/// aprovado) com a opção A de `prestador-atendimento-3opcoes`: busca por peça
/// ou código, os filtros "Todas", "Selecionadas" e "Última unidade", a linha
/// de uma linha que abre o detalhe (um por vez) e o botão fixo, travado até
/// escolher uma peça.
class EstoqueTecnicoTela extends StatefulWidget {
  const EstoqueTecnicoTela({
    required this.viatura,
    required this.pecas,
    this.busca = '',
    this.situacao = CampoSituacao.normal,
    this.onBuscar,
    this.onAdicionar,
    this.onMenos,
    this.onMais,
    this.onConfirmar,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    this.semCustodia = false,
    this.responsavel,
    this.atualizadoEm,
    super.key,
  });

  final String viatura;

  /// Todas as peças; a busca e o filtro são aplicados aqui.
  final List<PecaEstoque> pecas;
  final String busca;
  final CampoSituacao situacao;

  /// d14mbp — o estoque veio sem custódia (nenhum profissional cadastrado).
  final bool semCustodia;

  /// De quem é o estoque; nulo na lista salva (aí vale [atualizadoEm]).
  final String? responsavel;
  final String? atualizadoEm;
  final ValueChanged<String>? onBuscar;
  final ValueChanged<PecaEstoque>? onAdicionar;
  final ValueChanged<PecaEstoque>? onMenos;
  final ValueChanged<PecaEstoque>? onMais;
  final VoidCallback? onConfirmar;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  @override
  State<EstoqueTecnicoTela> createState() => _EstoqueTecnicoTelaState();
}

class _EstoqueTecnicoTelaState extends State<EstoqueTecnicoTela> {
  _FiltroEstoque _filtro = _FiltroEstoque.todas;
  PecaEstoque? _aberta;

  static String _chave(PecaEstoque p) => p.codigo ?? p.nome;

  // Tocar no filtro aplicado volta para "Todas"; toda troca fecha o detalhe.
  void _filtrar(_FiltroEstoque f) => setState(() {
    _filtro = _filtro == f ? _FiltroEstoque.todas : f;
    _aberta = null;
  });

  Widget _chip(_FiltroEstoque f, String chave, String rotulo, int n) =>
      FilterChip(
        key: Key('stock-filter-$chave'),
        label: Text.rich(
          TextSpan(
            text: '$rotulo ',
            children: [
              TextSpan(
                text: '$n',
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ],
          ),
        ),
        selected: _filtro == f,
        onSelected: (_) => _filtrar(f),
      );

  @override
  Widget build(BuildContext context) {
    final viatura = widget.viatura;
    final pecas = widget.pecas;
    final busca = widget.busca;
    final situacao = widget.situacao;
    final escolhidas = pecas.fold(0, (s, p) => s + p.selecionada);
    final q = busca.trim().toLowerCase();
    final visiveis = [
      for (final p in pecas)
        if (switch (_filtro) {
              _FiltroEstoque.todas => true,
              _FiltroEstoque.selecionadas => p.selecionada > 0,
              _FiltroEstoque.ultima => p.ultimaUnidade,
            } &&
            (q.isEmpty ||
                p.nome.toLowerCase().contains(q) ||
                (p.codigo?.toLowerCase().contains(q) ?? false)))
          p,
    ];

    final Widget lista;
    if (pecas.isEmpty && q.isEmpty) {
      lista = widget.semCustodia
          ? const CampoVazio(
              icone: Icons.person_off_outlined,
              titulo: 'Cadastro de profissional não encontrado',
              descricao:
                  'Peça ao administrador da sua organização para cadastrar você como profissional.',
            )
          : CampoVazio(
              icone: Icons.inventory_2_outlined,
              titulo: 'Sua viatura está sem peças',
              descricao:
                  'O estoque da $viatura está zerado. Fale com a central para repor.',
            );
    } else if (visiveis.isEmpty &&
        _filtro == _FiltroEstoque.selecionadas &&
        q.isEmpty) {
      lista = const CampoVazio(
        icone: Icons.inventory_2_outlined,
        titulo: 'Nenhuma peça selecionada',
        descricao: 'Toque numa peça para escolher a quantidade.',
      );
    } else if (visiveis.isEmpty) {
      lista = CampoVazio(
        icone: Icons.search_off,
        titulo: 'Nenhuma peça encontrada',
        descricao: q.isEmpty
            ? 'Nenhuma peça neste filtro.'
            : 'Não há "$busca" na $viatura. Confira o nome ou o código, ou peça a peça à central.',
      );
    } else {
      lista = CampoCartao(
        padding: EdgeInsets.zero,
        child: Column(
          children: [
            for (final (i, p) in visiveis.indexed) ...[
              if (i > 0) const Divider(height: 1),
              _linha(context, p),
            ],
          ],
        ),
      );
    }

    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: 'Estoque do técnico',
        subtitulo: 'Selecione as peças consumidas no serviço',
        selo: situacao.bloqueiaConteudo
            ? null
            : CampoSelo(viatura, CampoTom.informacao),
        rotuloVoltar: 'Voltar para a execução',
        onVoltar: widget.onVoltar,
      ),
      rotuloCarregando: 'Carregando o estoque da viatura',
      onTentarDeNovo: widget.onTentarDeNovo,
      filaNoRodape: false,
      corpo: [
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: TextFormField(
            key: const Key('estoque-busca'),
            initialValue: busca,
            onChanged: widget.onBuscar,
            textInputAction: TextInputAction.search,
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search),
              hintText: 'Buscar peça ou código…',
              labelText: 'Buscar peça ou código',
              border: OutlineInputBorder(),
            ),
          ),
        ),
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: widget.onAtualizar,
          textoSemRede:
              'Sem conexão. Você vê o estoque da última atualização e pode selecionar: o consumo vai quando a internet voltar.',
          textoDesatualizado:
              'O estoque da $viatura pode ter mudado na central.',
        ),
        if (pecas.isNotEmpty)
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              children: [
                _chip(_FiltroEstoque.todas, 'todas', 'Todas', pecas.length),
                const SizedBox(width: 8),
                _chip(
                  _FiltroEstoque.selecionadas,
                  'sel',
                  'Selecionadas',
                  pecas.where((p) => p.selecionada > 0).length,
                ),
                const SizedBox(width: 8),
                _chip(
                  _FiltroEstoque.ultima,
                  'ultima',
                  'Última unidade',
                  pecas.where((p) => p.ultimaUnidade).length,
                ),
              ],
            ),
          ),
        lista,
      ],
      rodape: escolhidas > 0
          ? CampoRodape(
              nota: situacao == CampoSituacao.offline
                  ? 'Sem conexão: fica no aparelho até a central receber.'
                  : null,
              botao: CampoBotaoPrincipal(
                rotulo:
                    'Adicionar $escolhidas ${escolhidas == 1 ? 'peça' : 'peças'} à OS',
                icone: Icons.add,
                onPressed: widget.onConfirmar ?? () {},
              ),
            )
          : const CampoRodape(
              botao: CampoBotaoPrincipal(rotulo: 'Selecione as peças'),
            ),
    );
  }

  /// A linha da peça (a `MobileExpandableRow` da biblioteca): sem botão, o
  /// detalhe abre logo abaixo.
  Widget _linha(BuildContext context, PecaEstoque p) {
    final chave = _chave(p);
    final aberta = _aberta != null && _chave(_aberta!) == chave;
    return MobileExpandableRow(
      key: Key('stock-item-$chave'),
      leading: Icon(
        Icons.inventory_2_outlined,
        size: 20,
        color: MobilePill.colorsFor(PillTone.neutral, context.psCores).$2,
      ),
      title: p.nome,
      meta: ' · ${p.codigo == null ? '' : '${p.codigo} · '}${p.saldo}',
      trailing: p.selecionada > 0
          ? MobilePill(label: '+${p.selecionada}', tone: PillTone.info)
          : null,
      expanded: aberta,
      onToggle: () => setState(() => _aberta = aberta ? null : p),
      detail: _DetalhePeca(
        peca: p,
        responsavel: widget.responsavel,
        atualizadoEm: widget.atualizadoEm,
        onAdicionar: () => widget.onAdicionar?.call(p),
        onMenos: () => widget.onMenos?.call(p),
        onMais: () => widget.onMais?.call(p),
      ),
    );
  }
}

/// O detalhe da peça (opção A): Código, Saldo, Responsável (ou Atualizado, na
/// lista salva), a nota do intervalo e a Quantidade.
class _DetalhePeca extends StatelessWidget {
  const _DetalhePeca({
    required this.peca,
    required this.responsavel,
    required this.atualizadoEm,
    required this.onAdicionar,
    required this.onMenos,
    required this.onMais,
  });

  final PecaEstoque peca;
  final String? responsavel;
  final String? atualizadoEm;
  final VoidCallback onAdicionar;
  final VoidCallback onMenos;
  final VoidCallback onMais;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final disponivel = peca.disponivel;
    final max = disponivel?.floor();
    final responsavel = this.responsavel;
    final String? nota;
    if (max == null) {
      nota = null;
    } else if (max < 1) {
      nota =
          'O saldo é menor que 1 ${peca.unidade}. A seleção é em números inteiros.';
    } else {
      nota =
          'Você pode usar de 1 a $max ${peca.unidade} nesta OS.'
          '${disponivel != max ? ' A seleção é em números inteiros.' : ''}';
    }
    final adicionar = CampoBotaoPrincipal(
      key: Key('stock-add-${_EstoqueTecnicoTelaState._chave(peca)}'),
      rotulo: 'Adicionar',
      icone: Icons.add,
      secundario: true,
      expandir: false,
      onPressed: max != null && max < 1 ? null : onAdicionar,
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Com letra grande a linha corta o nome: o detalhe o mostra inteiro.
          if (MediaQuery.textScalerOf(context).scale(10) > 10) ...[
            Text(
              peca.nome,
              key: const Key('stock-detail-name'),
              style: t.bodyMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
          ],
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: _CampoDetalhe(
                  rotulo: 'Código',
                  valor: peca.codigo ?? '—',
                  mono: true,
                ),
              ),
              Expanded(
                child: _CampoDetalhe(rotulo: 'Saldo', valor: peca.saldo),
              ),
              Expanded(
                child: responsavel != null
                    ? _CampoDetalhe(rotulo: 'Responsável', valor: responsavel)
                    : _CampoDetalhe(
                        rotulo: 'Atualizado',
                        valor: atualizadoEm ?? '—',
                      ),
              ),
            ],
          ),
          if (nota != null) ...[
            const SizedBox(height: 8),
            Text(nota, style: t.bodySmall),
          ],
          const SizedBox(height: 8),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            runSpacing: 8,
            children: [
              Text(
                'Quantidade',
                style: t.bodyMedium?.copyWith(
                  fontSize: PsLetra.rotulo,
                  fontWeight: FontWeight.w700,
                  color: context.psCores.texto,
                ),
              ),
              if (peca.selecionada > 0)
                CampoQuantidade(
                  texto: '${peca.selecionada}',
                  nomeItem: peca.nome,
                  onMenos: onMenos,
                  onMais: onMais,
                )
              else
                Semantics(
                  label: 'Adicionar ${peca.nome}',
                  button: true,
                  enabled: max == null || max >= 1,
                  onTap: max != null && max < 1 ? null : onAdicionar,
                  excludeSemantics: true,
                  child: adicionar,
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Um campo do detalhe (opção A): rótulo em caixa alta e valor em negrito; o
/// código em fonte mono.
class _CampoDetalhe extends StatelessWidget {
  const _CampoDetalhe({
    required this.rotulo,
    required this.valor,
    this.mono = false,
  });

  final String rotulo;
  final String valor;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          rotulo.toUpperCase(),
          style: t.labelSmall?.copyWith(
            fontSize: PsLetra.legenda,
            fontWeight: FontWeight.w700,
            letterSpacing: 0.5,
            color: context.psCores.textoMudo,
          ),
        ),
        const SizedBox(height: 2),
        Text(
          valor,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: t.bodyMedium?.copyWith(
            fontFamily: mono ? 'monospace' : null,
            fontSize: mono ? PsLetra.legenda : PsLetra.rotulo,
            fontWeight: mono ? FontWeight.w500 : FontWeight.w700,
            color: context.psCores.texto,
          ),
        ),
      ],
    );
  }
}
