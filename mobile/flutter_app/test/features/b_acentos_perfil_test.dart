// ignore_for_file: depend_on_referenced_packages
// `package:analyzer` vem do lock deste app como dependência TRANSITIVA (o mesmo uso de
// `test/features/bsan319b_acesso_nao_permitido_test.dart`). Se sumir da resolução, este teste
// NÃO COMPILA: a falha é ruidosa, nunca silenciosa. `pubspec.*` fica intocado.
//
// P-968-ACENTOS-PROFILE — o app de campo fala português com acento. A varredura lê a árvore
// sintática (`parseString`) de TODO `lib/`, coleta só LITERAIS de texto (comentário não conta), e
// acusa qualquer literal com palavra sem acento que o usuário venha a ver: sessão, ação, técnica,
// serviço, permissão, solicitação, etc. Identificadores, chaves e rotas ficam de fora por natureza
// (não são string; e os slugs com hífen e os e-mails demos são descartados explicitamente).
//
// Vermelho antes do conserto, verde depois — registrados no diário da revisão.
import 'dart:io';

import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/dart/ast/ast.dart';
import 'package:analyzer/dart/ast/visitor.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

// Raiz da varredura: todo `lib/`.
const _scanRoot = 'lib';

// Palavras sem acento que não podem aparecer em literal de UI. A lista cobre as palavras do defeito
// (sessao/Faca/…), a régua do `bsan319b` e as do mesmo tipo achadas na primeira varredura.
final _semAcento = RegExp(
  r'\b(nao|permissao|acao|acoes|voce|servico|servicos|aprovacao|aprovacoes|'
  r'diagnostico|criacao|preparacao|necessario|necessaria|area|areas|'
  r'organizacao|operacao|operacoes|tecnica|tecnico|tecnicos|configuracao|'
  r'configuracoes|disponivel|disponiveis|possivel|proxima|proximo|versao|'
  r'versoes|sessao|sessoes|faca|media|saude|visao|localizacao|localizacoes|'
  r'descricao|identificacao|execucao|execucoes|solicitacao|solicitacoes|'
  r'atualizacao|atualizacoes|ciencia|conclusao|conclusoes|informacao|'
  r'informacoes|prestacao|formulario|confirmacao|ultimo|ultima|precisao|'
  r'funcao|funcoes|opcao|opcoes|situacao|situacoes|notificacao|notificacoes|'
  r'avaliacao|avaliacoes|autorizacao|autorizacoes|utilizacao|utilizacoes|'
  r'visualizacao|visualizacoes|gravacao|gravacoes|sincronizacao|sincronizacoes|'
  r'finalizacao|finalizacoes|responsavel|responsaveis|concluida|concluidas|'
  r'concluido|concluidos|sera|serao|avancar|avanco|peca|pecas|atencao|adicao|'
  r'excecao|excecoes|conexao|conexoes|alteracao|alteracoes|obrigatorio|'
  r'obrigatoria|obrigatorios|obrigatorias|urgencia|urgencias|critica|criticas|'
  r'critico|criticos|observacao|observacoes|comparacao|comparacoes|'
  r'divergencia|divergencias|indisponivel|indisponiveis|instalacao|'
  r'instalacoes|endereco|numero|numeros|titulo|titulos|relatorio|relatorios|'
  r'violacao|violacoes|politica|politicas|valido|valida|validos|validas|'
  r'ancora|secao|secoes|'
  r'manutencao|manutencoes|duracao|duracoes|validacao|validacoes|verificacao|'
  r'verificacoes|correcao|correcoes|selecao|selecoes|aplicacao|aplicacoes|'
  r'posicao|posicoes|condicao|condicoes|movimentacao|movimentacoes|veiculo|'
  r'veiculos|serie|series|saida|saidas|tensao|alimentacao|eletrica|eletrico|'
  r'eletricas|eletricos|fixacao|mecanica|mecanico|mecanicas|mecanicos|'
  r'caminhao|hidraulica|hidraulico|hidraulicas|hidraulicos|ja|onibus)\b',
  caseSensitive: false,
);

// Literais que contêm palavra sem acento mas NÃO são texto de tela: valor de filtro guardado em
// estado, o VALOR dos motivos do "não foi possível iniciar" (o servidor/telemetria conhecem a
// grafia sem acento; só o rótulo da tela leva acento — ver checkin_confirm_dialog.dart) e o
// identificador da seção de localização do detalhe da OS.
const _naoUiExatos = <String>{
  'ultima',
  'Endereco nao localizado',
  'Veiculo inacessivel / impedimento',
  'Condicoes de seguranca',
  'localizacao',
  'veiculo',
  'endereco',
  // Rota da porta web de campo (D-DONO-0101).
  '/operacoes',
};

class _Violacao {
  _Violacao(this.arquivo, this.linha, this.texto, this.palavra);
  final String arquivo;
  final int linha;
  final String texto;
  final String palavra;

  @override
  String toString() => '$arquivo:$linha — $palavra em "$texto"';
}

class _CacaSemAcento extends RecursiveAstVisitor<void> {
  _CacaSemAcento(this.arquivo, this.unidade);
  final String arquivo;
  final CompilationUnit unidade;
  final violacoes = <_Violacao>[];

  void _confere(String texto, int offset) {
    // Slug/chave/rota (kebab-case) e e-mail demo não são texto de tela.
    if (texto.contains('-') || texto.contains('@')) return;
    if (_naoUiExatos.contains(texto)) return;
    final m = _semAcento.firstMatch(texto);
    if (m == null) return;
    final linha = unidade.lineInfo.getLocation(offset).lineNumber;
    violacoes.add(_Violacao(arquivo, linha, texto, m.group(0)!));
  }

  @override
  void visitSimpleStringLiteral(SimpleStringLiteral node) {
    _confere(node.value, node.offset);
    super.visitSimpleStringLiteral(node);
  }

  // O texto fixo de `'… $x …'` fica em nós de interpolação (as partes fora de `${}`), não em
  // `SimpleStringLiteral`; sem esta visita, rótulos como `'Precisao: ${…}'` escapariam.
  @override
  void visitInterpolationString(InterpolationString node) {
    _confere(node.value, node.offset);
    super.visitInterpolationString(node);
  }
}

String _rel(String caminho) {
  final p = caminho.replaceAll(r'\', '/');
  final i = p.indexOf('lib/');
  return i < 0 ? p : p.substring(i);
}

List<_Violacao> _varre() {
  final saida = <_Violacao>[];
  final arquivos =
      Directory(_scanRoot)
          .listSync(recursive: true)
          .whereType<File>()
          .where((f) => f.path.endsWith('.dart'))
          .toList()
        ..sort((a, b) => a.path.compareTo(b.path));
  for (final f in arquivos) {
    final fonte = f.readAsStringSync();
    final unidade = parseString(
      content: fonte,
      path: f.path,
      throwIfDiagnostics: false,
    ).unit;
    final caca = _CacaSemAcento(_rel(f.path), unidade);
    unidade.accept(caca);
    saida.addAll(caca.violacoes);
  }
  return saida;
}

void main() {
  group('P-968-ACENTOS-PROFILE · acentuação dos textos de UI', () {
    test('todo literal de lib/ que o usuário vê tem acento', () {
      final violacoes = _varre();
      debugPrint('[acentos] violacoes=${violacoes.length}');
      expect(violacoes, isEmpty, reason: violacoes.map((v) => '$v').join('\n'));
    });
  });
}
