import 'package:flutter/material.dart';

import '../../../shared/ui/campo_kit.dart';

/// Situação de envio de um material lançado na OS.
enum MaterialEnvio {
  sincronizado,
  pendente,
  noAparelho,
  recusado,
  falha,
  conflito,
}

/// Um material lançado na OS.
class MaterialUsado {
  const MaterialUsado({
    required this.nome,
    required this.codigo,
    required this.quantidade,
    required this.unidade,
    required this.envio,
    this.estoqueDisponivel,
  });

  final String nome;
  final String codigo;
  final int quantidade;
  final String unidade;
  final MaterialEnvio envio;

  /// Quanto a viatura tem. Se a quantidade passar disso, o cartão avisa e o
  /// "Confirmar consumo" trava.
  final int? estoqueDisponivel;

  bool get passaDoEstoque =>
      estoqueDisponivel != null && quantidade > estoqueDisponivel!;
}

/// B-LEG-M10-07 — Materiais usados (materiais-pecas.png aprovado, maquete
/// 2affb3ba): três indicadores (materiais, pendentes, impacto), um cartão
/// por peça com código, viatura, quantidade, situação de envio, Editar e
/// Remover; embaixo, Adicionar material, a câmera para ler o código e o
/// botão "Confirmar consumo".
///
/// Pendência de backend (no diário do bloco): a recusa por estoque
/// insuficiente ainda não devolve a quantidade disponível.
class MateriaisUsadosTela extends StatelessWidget {
  const MateriaisUsadosTela({
    required this.codigoOs,
    required this.cliente,
    required this.viatura,
    required this.materiais,
    this.situacao = CampoSituacao.normal,
    this.onEditar,
    this.onRemover,
    this.onAdicionar,
    this.onLerCodigo,
    this.onConfirmar,
    this.maisAcoes,
    this.onVerFila,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    super.key,
  });

  final String codigoOs;
  final String cliente;
  final String viatura;
  final List<MaterialUsado> materiais;
  final CampoSituacao situacao;
  final ValueChanged<MaterialUsado>? onEditar;
  final ValueChanged<MaterialUsado>? onRemover;
  final VoidCallback? onAdicionar;
  final VoidCallback? onLerCodigo;
  final VoidCallback? onConfirmar;
  final Widget? maisAcoes;
  final VoidCallback? onVerFila;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  int get _pendentes =>
      materiais.where((m) => m.envio != MaterialEnvio.sincronizado).length;

  int get _impacto => materiais.fold(0, (s, m) => s + m.quantidade);

  Widget _indicador(
    BuildContext context,
    String valor,
    String rotulo,
    String semantica, {
    CampoTom? tom,
  }) {
    final t = Theme.of(context).textTheme;
    final cor = tom == null ? null : campoTom(context, tom).frente;
    return Expanded(
      child: Semantics(
        button: true,
        label: semantica,
        excludeSemantics: true,
        child: CampoCartao(
          margin: const EdgeInsets.symmetric(horizontal: 4, vertical: 0),
          padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
          child: Column(
            children: [
              Text(
                valor,
                style: t.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w800,
                  color: cor,
                ),
              ),
              Text(rotulo, style: t.labelSmall),
            ],
          ),
        ),
      ),
    );
  }

  Widget _linhaAdicionar() => Row(
    children: [
      Expanded(
        child: CampoBotaoPrincipal(
          rotulo: 'Adicionar material',
          icone: Icons.add,
          secundario: true,
          onPressed: onAdicionar ?? () {},
        ),
      ),
      // d14mbp: sem leitor de código de material no produto (escrita não
      // existe), o atalho da câmera some — nenhum botão sem função.
      if (onLerCodigo != null) ...[
        const SizedBox(width: 8),
        IconButton.outlined(
          tooltip: 'Ler o código da peça com a câmera',
          constraints: const BoxConstraints(minWidth: 52, minHeight: 52),
          onPressed: onLerCodigo,
          icon: const Icon(Icons.photo_camera_outlined),
        ),
      ],
    ],
  );

  @override
  Widget build(BuildContext context) {
    final vazio = materiais.isEmpty;
    final excede = materiais.where((m) => m.passaDoEstoque).toList();
    final selo = situacao.bloqueiaConteudo || vazio
        ? null
        : (seloEnvio(situacao) ??
              (_pendentes == 0
                  ? null
                  : CampoSelo('$_pendentes a enviar', CampoTom.atencao)));

    final Widget rodape;
    if (vazio) {
      rodape = CampoRodape(botao: _linhaAdicionar());
    } else if (excede.isNotEmpty) {
      rodape = CampoRodape(
        nota:
            'Ajuste ${excede.first.nome} ao estoque da $viatura para confirmar.',
        extra: _linhaAdicionar(),
        botao: const CampoBotaoPrincipal(rotulo: 'Confirmar consumo'),
      );
    } else {
      rodape = CampoRodape(
        nota: situacao == CampoSituacao.offline
            ? 'Sem conexão: o consumo fica no aparelho até a central receber.'
            : null,
        extra: _linhaAdicionar(),
        botao:
            maisAcoes ??
            CampoBotaoPrincipal(
              rotulo: 'Confirmar consumo',
              onPressed: onConfirmar ?? () {},
            ),
      );
    }

    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: 'Materiais usados',
        subtitulo: '$codigoOs · $cliente',
        selo: selo,
        rotuloVoltar: 'Voltar para a OS',
        onVoltar: onVoltar,
      ),
      rotuloCarregando: 'Carregando os materiais',
      onTentarDeNovo: onTentarDeNovo,
      onVerFila: onVerFila,
      filaNoRodape: maisAcoes == null,
      corpo: [
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: onAtualizar,
          textoSemRede:
              'Sem conexão. O consumo fica guardado no aparelho e vai quando a internet voltar.',
          textoDesatualizado:
              'O estoque da $viatura pode ter mudado na central.',
        ),
        CampoCartaoEnvio(situacao: situacao, oQue: 'Consumo'),
        if (maisAcoes != null && situacao.mostraFila && onVerFila != null)
          CampoBotaoPrincipal(
            rotulo: 'Ver fila de envio',
            secundario: true,
            onPressed: onVerFila,
          ),
        if (vazio)
          const CampoVazio(
            icone: Icons.inventory_2_outlined,
            titulo: 'Nenhum material lançado',
            descricao:
                'Adicione as peças que você usou nesta OS. Elas saem do estoque da sua viatura.',
          )
        else ...[
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Row(
              children: [
                _indicador(
                  context,
                  '${materiais.length}',
                  'Materiais',
                  '${materiais.length} materiais, ver todos',
                ),
                _indicador(
                  context,
                  '$_pendentes',
                  'Pendentes',
                  '$_pendentes pendentes, filtrar',
                  tom: CampoTom.atencao,
                ),
                _indicador(
                  context,
                  '−$_impacto',
                  'Impacto est.',
                  'Impacto estimado no estoque: menos $_impacto',
                  tom: CampoTom.informacao,
                ),
              ],
            ),
          ),
          for (final m in materiais)
            MaterialUsadoCartao(
              material: m,
              viatura: viatura,
              onEditar: onEditar,
              onRemover: onRemover,
            ),
        ],
      ],
      rodape: rodape,
    );
  }
}

/// Cartão de material compartilhado pela tela aprovada e pela execução do prestador.
class MaterialUsadoCartao extends StatelessWidget {
  const MaterialUsadoCartao({
    required this.material,
    this.viatura,
    this.onEditar,
    this.onRemover,
    super.key,
  });

  final MaterialUsado material;
  final String? viatura;
  final ValueChanged<MaterialUsado>? onEditar;
  final ValueChanged<MaterialUsado>? onRemover;

  CampoSelo _selo(MaterialUsado m) {
    if (m.envio == MaterialEnvio.conflito) {
      return const CampoSelo('Em conflito', CampoTom.erro);
    }
    if (m.envio == MaterialEnvio.falha) {
      return const CampoSelo('Falha no envio', CampoTom.erro);
    }
    if (m.envio == MaterialEnvio.recusado) {
      return const CampoSelo('Recusado', CampoTom.erro);
    }
    if (m.envio == MaterialEnvio.noAparelho) {
      return const CampoSelo('No aparelho', CampoTom.pendente);
    }
    if (m.envio == MaterialEnvio.sincronizado) {
      return const CampoSelo('Sincronizado', CampoTom.sucesso);
    }
    return const CampoSelo('Pendente', CampoTom.atencao);
  }

  @override
  Widget build(BuildContext context) {
    final m = material;
    final editar = onEditar;
    final remover = onRemover;
    final t = Theme.of(context).textTheme;
    final c = Theme.of(context).colorScheme;
    final s = _selo(m);
    final aviso = m.envio == MaterialEnvio.recusado
        ? 'A central recusou: a $viatura tem ${m.estoqueDisponivel ?? 0} ${m.unidade}. Nada foi perdido.'
        : (m.passaDoEstoque
              ? 'Só há ${m.estoqueDisponivel} ${m.unidade} na $viatura. Ajuste a quantidade.'
              : null);
    return CampoCartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      m.nome,
                      style: t.bodyLarge?.copyWith(fontWeight: FontWeight.w700),
                    ),
                    Text(
                      viatura == null ? m.codigo : '${m.codigo} · $viatura',
                      style: t.bodySmall,
                    ),
                  ],
                ),
              ),
              Flexible(child: CampoChip(s.texto, tom: s.tom)),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: '${m.quantidade}',
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                      TextSpan(text: ' ${m.unidade}'),
                    ],
                  ),
                  style: t.titleMedium,
                ),
              ),
              if (editar != null) ...[
                Semantics(
                  label: 'Editar ${m.nome}',
                  container: true,
                  button: true,
                  onTap: () => editar(m),
                  excludeSemantics: true,
                  child: CampoBotaoPrincipal(
                    rotulo: 'Editar',
                    secundario: true,
                    expandir: false,
                    onPressed: () => editar(m),
                  ),
                ),
                const SizedBox(width: 8),
              ],
              if (remover != null)
                Semantics(
                  label: 'Remover ${m.nome}',
                  container: true,
                  button: true,
                  onTap: () => remover(m),
                  excludeSemantics: true,
                  child: CampoBotaoPrincipal(
                    rotulo: 'Remover',
                    perigo: true,
                    expandir: false,
                    onPressed: () => remover(m),
                  ),
                ),
            ],
          ),
          if (aviso != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Row(
                children: [
                  Icon(Icons.error_outline, size: 16, color: c.error),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(aviso, style: TextStyle(color: c.error)),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// Folha "Editar quantidade" (abre por cima da lista).
class EditarQuantidadeFolha extends StatelessWidget {
  const EditarQuantidadeFolha({
    required this.material,
    required this.viatura,
    required this.quantidade,
    this.onMenos,
    this.onMais,
    this.onSalvar,
    super.key,
  });

  final MaterialUsado material;
  final String viatura;
  final int quantidade;
  final VoidCallback? onMenos;
  final VoidCallback? onMais;
  final VoidCallback? onSalvar;

  @override
  Widget build(BuildContext context) => CampoFolha(
    titulo: material.nome,
    texto:
        '${material.codigo} · $viatura${material.estoqueDisponivel == null ? '' : ' · ${material.estoqueDisponivel} ${material.unidade} no estoque'}',
    children: [
      Center(
        child: CampoQuantidade(
          texto: '$quantidade ${material.unidade}',
          nomeItem: material.nome,
          onMenos: onMenos,
          onMais: onMais,
        ),
      ),
      const SizedBox(height: 16),
      Row(
        children: [
          Expanded(
            child: CampoBotaoPrincipal(
              rotulo: 'Cancelar',
              secundario: true,
              onPressed: () => Navigator.of(context).maybePop(),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: CampoBotaoPrincipal(
              rotulo: 'Salvar',
              onPressed: onSalvar ?? () {},
            ),
          ),
        ],
      ),
    ],
  );
}

/// Folha "Remover material?".
class RemoverMaterialFolha extends StatelessWidget {
  const RemoverMaterialFolha({
    required this.material,
    required this.viatura,
    this.onRemover,
    super.key,
  });

  final MaterialUsado material;
  final String viatura;
  final VoidCallback? onRemover;

  @override
  Widget build(BuildContext context) => CampoFolha(
    titulo: 'Remover ${material.nome}?',
    texto:
        'As ${material.quantidade} ${material.unidade} voltam para o estoque da $viatura. A central é avisada.',
    children: [
      Row(
        children: [
          Expanded(
            child: CampoBotaoPrincipal(
              rotulo: 'Manter',
              secundario: true,
              onPressed: () => Navigator.of(context).maybePop(),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: CampoBotaoPrincipal(
              rotulo: 'Remover',
              perigo: true,
              onPressed: onRemover ?? () {},
            ),
          ),
        ],
      ),
    ],
  );
}
