import 'package:flutter/material.dart';

/// B-APP-TEMAS — a única fonte de cor do app de campo.
///
/// Os valores são os da tabela aprovada em
/// `docs/design/padrao-app-campo-e-entidade.md` (§3.1 paleta e §3.2 estados),
/// com uma instância por tema: [claro] (dia), [escuro] (noite) e
/// [altoContrasteCores]. Nenhuma tela escreve cor solta: toda cor vem daqui, pelo
/// `context.psCores` ou pelo `ColorScheme` que a fábrica do tema deriva destes
/// tokens (`ErpMobileTheme`).
///
/// Opção B: o azul identifica agendamento, o roxo indica a caminho e
/// o verde-água indica atendimento no local.
@immutable
class PsCores extends ThemeExtension<PsCores> {
  const PsCores({
    required this.fundo,
    required this.superficie,
    required this.superficie2,
    required this.borda,
    required this.larguraBorda,
    required this.texto,
    required this.textoMudo,
    required this.cabecalho,
    required this.sobreCabecalho,
    required this.cabecalhoBorda,
    required this.acao,
    required this.sobreAcao,
    required this.link,
    required this.fileteInicio,
    required this.fileteFim,
    required this.sucesso,
    required this.sucessoFundo,
    required this.atencao,
    required this.atencaoFundo,
    required this.erro,
    required this.erroFundo,
    required this.informacao,
    required this.informacaoFundo,
    required this.pendente,
    required this.pendenteFundo,
    required this.noLocal,
    required this.noLocalFundo,
    required this.contador,
    required this.sobreContador,
    required this.altoContraste,
  });

  /// Fundo da página.
  final Color fundo;

  /// Cartão, folha e campo.
  final Color superficie;

  /// Linha alternada, chip neutro e esqueleto (carregando).
  final Color superficie2;

  /// Borda de cartão e de campo.
  final Color borda;

  /// Espessura da borda: 1 dp no claro e no escuro, 2 dp no alto contraste.
  final double larguraBorda;

  /// Texto principal.
  final Color texto;

  /// Rótulo e texto de apoio.
  final Color textoMudo;

  /// Barra do topo e barra de baixo.
  final Color cabecalho;

  /// Texto e ícone sobre o cabeçalho.
  final Color sobreCabecalho;

  /// Linha embaixo do cabeçalho (só aparece no escuro e no alto contraste).
  final Color cabecalhoBorda;

  /// Botão principal, item ativo e foco.
  final Color acao;

  /// Texto e ícone sobre a cor de ação.
  final Color sobreAcao;

  /// Link de texto e destaque em texto ou ícone sobre a superfície.
  final Color link;

  /// Início e fim do filete da marca (só decorativo; o alto contraste não usa).
  final Color fileteInicio;
  final Color fileteFim;

  final Color sucesso;
  final Color sucessoFundo;
  final Color atencao;
  final Color atencaoFundo;
  final Color erro;
  final Color erroFundo;
  final Color informacao;
  final Color informacaoFundo;
  final Color pendente;
  final Color pendenteFundo;
  final Color noLocal;
  final Color noLocalFundo;

  /// Pílula com número (contador) e o número sobre ela.
  final Color contador;
  final Color sobreContador;

  /// Tema de alto contraste: borda de 2 dp, foco de 3 dp com 2 dp de folga,
  /// peso mínimo 500, sem sombra, degradê, transparência nem animação.
  final bool altoContraste;

  /// Claro (dia) — o padrão de fábrica.
  static const claro = PsCores(
    fundo: Color(0xFFF6F4EE),
    superficie: Color(0xFFFFFFFF),
    superficie2: Color(0xFFECE8DE),
    borda: Color(0xFFD9D3C5),
    larguraBorda: 1,
    texto: Color(0xFF24211B),
    textoMudo: Color(0xFF5D574B),
    cabecalho: Color(0xFFFFFFFF),
    sobreCabecalho: Color(0xFF24211B),
    cabecalhoBorda: Color(0xFFD9D3C5),
    acao: Color(0xFFFDC300),
    sobreAcao: Color(0xFF1A1A1A),
    link: Color(0xFF24211B),
    fileteInicio: Color(0xFFFBB343),
    fileteFim: Color(0xFFB8401E),
    sucesso: Color(0xFF14602F),
    sucessoFundo: Color(0xFFD9F2E0),
    atencao: Color(0xFF8A3B00),
    atencaoFundo: Color(0xFFFFE6D0),
    erro: Color(0xFFA3180F),
    erroFundo: Color(0xFFFBDDDA),
    informacao: Color(0xFF0B4F8A),
    informacaoFundo: Color(0xFFDCECFA),
    pendente: Color(0xFF5B2A9D),
    pendenteFundo: Color(0xFFECE2FB),
    noLocal: Color(0xFF075E5A),
    noLocalFundo: Color(0xFFD3F1EC),
    contador: Color(0xFFBF0000),
    sobreContador: Color(0xFFFFFFFF),
    altoContraste: false,
  );

  /// Escuro (noite): cores de situação sobre seus fundos próprios.
  static const escuro = PsCores(
    fundo: Color(0xFF171512),
    superficie: Color(0xFF24211C),
    superficie2: Color(0xFF312D26),
    borda: Color(0xFF4A443A),
    larguraBorda: 1,
    texto: Color(0xFFE9E3D6),
    textoMudo: Color(0xFFB5AC9B),
    cabecalho: Color(0xFF171512),
    sobreCabecalho: Color(0xFFE9E3D6),
    cabecalhoBorda: Color(0xFF4A443A),
    acao: Color(0xFFFDC300),
    sobreAcao: Color(0xFF1A1A1A),
    link: Color(0xFFE9E3D6),
    fileteInicio: Color(0xFFFBB343),
    fileteFim: Color(0xFFB8401E),
    sucesso: Color(0xFF8FE5A8),
    sucessoFundo: Color(0xFF1A442D),
    atencao: Color(0xFFFFC08A),
    atencaoFundo: Color(0xFF4F2C12),
    erro: Color(0xFFFFB3A9),
    erroFundo: Color(0xFF57231E),
    informacao: Color(0xFFA3CFFF),
    informacaoFundo: Color(0xFF16384F),
    pendente: Color(0xFFD0BAFF),
    pendenteFundo: Color(0xFF3A2A60),
    noLocal: Color(0xFF84E2D6),
    noLocalFundo: Color(0xFF11423F),
    contador: Color(0xFFBF0000),
    sobreContador: Color(0xFFFFFFFF),
    altoContraste: false,
  );

  /// Alto contraste: blocos de situação cheios com texto preto.
  static const altoContrasteCores = PsCores(
    fundo: Color(0xFF000000),
    superficie: Color(0xFF000000),
    superficie2: Color(0xFF1A1A1A),
    borda: Color(0xFFFFFFFF),
    larguraBorda: 2,
    texto: Color(0xFFFFFFFF),
    textoMudo: Color(0xFFFFFFFF),
    cabecalho: Color(0xFF000000),
    sobreCabecalho: Color(0xFFFFFFFF),
    cabecalhoBorda: Color(0xFFFFFFFF),
    acao: Color(0xFFFFD500),
    sobreAcao: Color(0xFF000000),
    link: Color(0xFFFFFFFF),
    fileteInicio: Color(0xFF000000),
    fileteFim: Color(0xFF000000),
    sucesso: Color(0xFF5CFF6E),
    sucessoFundo: Color(0xFF5CFF6E),
    atencao: Color(0xFFFFB000),
    atencaoFundo: Color(0xFFFFB000),
    erro: Color(0xFFFF8A7C),
    erroFundo: Color(0xFFFF8A7C),
    informacao: Color(0xFF7FC4FF),
    informacaoFundo: Color(0xFF7FC4FF),
    pendente: Color(0xFFD9B8FF),
    pendenteFundo: Color(0xFFD9B8FF),
    noLocal: Color(0xFF5FF0E0),
    noLocalFundo: Color(0xFF5FF0E0),
    contador: Color(0xFFBF0000),
    sobreContador: Color(0xFFFFFFFF),
    altoContraste: true,
  );

  /// "Sem pintura" — a única sentinela não cromática: a própria superfície com
  /// alfa zero, para os caminhos claro/escuro que já eram transparentes. O alto
  /// contraste nunca usa transparência: ali vale a superfície opaca.
  Color get semPintura =>
      altoContraste ? superficie : superficie.withValues(alpha: 0);

  /// O filete da marca, só decorativo; o alto contraste não usa degradê.
  Gradient? get filete =>
      altoContraste ? null : LinearGradient(colors: [fileteInicio, fileteFim]);

  /// Sombra leve só no escuro; o claro e o alto contraste não têm sombra.
  List<BoxShadow> get sombra => _ehEscuro
      ? [
          BoxShadow(
            color: sobreAcao.withValues(alpha: 0.35),
            blurRadius: 6,
            offset: const Offset(0, 2),
          ),
        ]
      : const <BoxShadow>[];

  bool get _ehEscuro => !altoContraste && fundo == escuro.fundo;

  // ── Acabamento (k01): degradê, realce e sombra do botão principal, e a
  // sombra leve em dois níveis. Tudo nulo ou vazio no alto contraste. ─────────

  /// O degradê do botão principal: o amarelo da marca mais claro no alto e um
  /// pouco mais fundo embaixo. No escuro o clareado é menor.
  Gradient? get degradeAcao => altoContraste
      ? null
      : LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          stops: const [0, 0.55, 1],
          colors: [
            Color.lerp(acao, _luz, _ehEscuro ? 0.10 : 0.20)!,
            acao,
            acaoFunda,
          ],
        );

  /// O degradê do botão principal enquanto é tocado: sem o clareado.
  Gradient? get degradeAcaoTocado => altoContraste
      ? null
      : LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [acao, acaoFunda],
        );

  /// O tom mais fundo do degradê: o ponto de menor contraste com [sobreAcao].
  Color get acaoFunda =>
      altoContraste ? acao : Color.lerp(acao, sobreAcao, 0.08)!;

  /// O realce fino no alto do botão principal.
  Color? get brilhoAcao =>
      altoContraste ? null : _luz.withValues(alpha: _ehEscuro ? 0.30 : 0.60);

  /// A sombra amarela curta do botão principal.
  List<BoxShadow> get sombraAcao => altoContraste
      ? const <BoxShadow>[]
      : [
          BoxShadow(
            color: Color.lerp(
              acao,
              sobreAcao,
              0.30,
            )!.withValues(alpha: _ehEscuro ? 0.55 : 0.42),
            blurRadius: 4,
            spreadRadius: -1,
            offset: const Offset(0, 2),
          ),
        ];

  /// Sombra de nível 1: o cartão pousado na tela.
  List<BoxShadow> get sombraNivel1 {
    if (altoContraste) return const <BoxShadow>[];
    if (_ehEscuro) return sombra;
    return [
      BoxShadow(
        color: texto.withValues(alpha: 0.05),
        blurRadius: 8,
        spreadRadius: -2,
        offset: const Offset(0, 2),
      ),
    ];
  }

  /// Sombra de nível 2: o cartão em destaque e o que flutua sobre a tela.
  List<BoxShadow> get sombraNivel2 {
    if (altoContraste) return const <BoxShadow>[];
    return [
      BoxShadow(
        color: (_ehEscuro ? sobreAcao : texto).withValues(
          alpha: _ehEscuro ? 0.50 : 0.10,
        ),
        blurRadius: 16,
        spreadRadius: -4,
        offset: const Offset(0, 6),
      ),
    ];
  }

  static const Color _luz = Color(0xFFFFFFFF);

  /// O fundo claro do estado de [cor] (sucesso, atenção, erro, informação ou
  /// pendente); para qualquer outra cor, a superfície neutra. Substitui o
  /// "fundo com transparência" de antes: o fundo vem da tabela, opaco.
  Color fundoDe(Color cor) {
    if (cor == sucesso) return sucessoFundo;
    if (cor == atencao) return atencaoFundo;
    if (cor == erro) return erroFundo;
    if (cor == informacao) return informacaoFundo;
    if (cor == pendente) return pendenteFundo;
    if (cor == noLocal) return noLocalFundo;
    return superficie2;
  }

  /// Cor da letra sobre um bloco cheio de situação.
  Color textoSobreEstado(Color cor) => altoContraste ? sobreAcao : cor;

  /// Texto e ícone sobre um botão ou círculo cheio na cor forte do estado.
  Color get sobreCheio => altoContraste || _ehEscuro ? sobreAcao : superficie;

  /// Texto/ícone sobre [fundoDe], inclusive a alternativa neutra.
  Color textoSobreFundoDe(Color cor) =>
      altoContraste && fundoDe(cor) != superficie2 ? sobreAcao : cor;

  /// O peso mínimo do texto (500 no alto contraste).
  FontWeight peso(FontWeight desejado) =>
      altoContraste && desejado.value < FontWeight.w500.value
      ? FontWeight.w500
      : desejado;

  /// A borda padrão (cor e espessura do tema).
  BorderSide get lado => BorderSide(color: borda, width: larguraBorda);

  @override
  PsCores copyWith({
    Color? fundo,
    Color? superficie,
    Color? superficie2,
    Color? borda,
    double? larguraBorda,
    Color? texto,
    Color? textoMudo,
    Color? cabecalho,
    Color? sobreCabecalho,
    Color? cabecalhoBorda,
    Color? acao,
    Color? sobreAcao,
    Color? link,
    Color? fileteInicio,
    Color? fileteFim,
    Color? sucesso,
    Color? sucessoFundo,
    Color? atencao,
    Color? atencaoFundo,
    Color? erro,
    Color? erroFundo,
    Color? informacao,
    Color? informacaoFundo,
    Color? pendente,
    Color? pendenteFundo,
    Color? noLocal,
    Color? noLocalFundo,
    Color? contador,
    Color? sobreContador,
    bool? altoContraste,
  }) {
    return PsCores(
      fundo: fundo ?? this.fundo,
      superficie: superficie ?? this.superficie,
      superficie2: superficie2 ?? this.superficie2,
      borda: borda ?? this.borda,
      larguraBorda: larguraBorda ?? this.larguraBorda,
      texto: texto ?? this.texto,
      textoMudo: textoMudo ?? this.textoMudo,
      cabecalho: cabecalho ?? this.cabecalho,
      sobreCabecalho: sobreCabecalho ?? this.sobreCabecalho,
      cabecalhoBorda: cabecalhoBorda ?? this.cabecalhoBorda,
      acao: acao ?? this.acao,
      sobreAcao: sobreAcao ?? this.sobreAcao,
      link: link ?? this.link,
      fileteInicio: fileteInicio ?? this.fileteInicio,
      fileteFim: fileteFim ?? this.fileteFim,
      sucesso: sucesso ?? this.sucesso,
      sucessoFundo: sucessoFundo ?? this.sucessoFundo,
      atencao: atencao ?? this.atencao,
      atencaoFundo: atencaoFundo ?? this.atencaoFundo,
      erro: erro ?? this.erro,
      erroFundo: erroFundo ?? this.erroFundo,
      informacao: informacao ?? this.informacao,
      informacaoFundo: informacaoFundo ?? this.informacaoFundo,
      pendente: pendente ?? this.pendente,
      pendenteFundo: pendenteFundo ?? this.pendenteFundo,
      noLocal: noLocal ?? this.noLocal,
      noLocalFundo: noLocalFundo ?? this.noLocalFundo,
      contador: contador ?? this.contador,
      sobreContador: sobreContador ?? this.sobreContador,
      altoContraste: altoContraste ?? this.altoContraste,
    );
  }

  /// A troca de tema não anima (`themeAnimationDuration: Duration.zero`): o
  /// `lerp` vai direto ao destino, sem cor intermediária fora da tabela.
  @override
  PsCores lerp(ThemeExtension<PsCores>? other, double t) {
    if (other is! PsCores) return this;
    return t < 0.5 ? this : other;
  }
}

/// Atalho: `context.psCores` devolve os tokens do tema em uso (claro se o tema
/// não tiver a extensão, por exemplo num teste que monta um `MaterialApp` cru).
extension PsCoresContexto on BuildContext {
  PsCores get psCores => Theme.of(this).extension<PsCores>() ?? PsCores.claro;
}
