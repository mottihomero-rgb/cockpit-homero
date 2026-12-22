/* Leva 13, G4 (20/10/2026): o texto que avisa as IAs do que a tela do Cockpit desenha.

   UM arquivo só, lido pelos dois lados (nada duplicado):
   - a tela (index.html / index-web.html): <script src="instrucao-visual.js"> ANTES do
     visual-blocos.js e do mini-pagina.js → window.InstrucaoVisual. Os textos de cada formato
     (VisualBlocos.textoFormatoGrafico/Mermaid, MiniPagina.textoFormatoArtefato e o
     VisualBlocos.instrucaoParaIA) vêm daqui.
   - o main: require('./renderer/instrucao-visual.js') → instrucaoMotor() vai no
     --append-system-prompt do Claude e no developerInstructions do Codex (thread/start e
     thread/resume), sempre JUNTO do que já ia (ultracode, idioma, ~/.codex/AGENTS.md).

   Sem DOM, sem require, sem nada de fora: roda no Node do main, no vm dos testes e no navegador.
   Quem liga/desliga: Ajustes › "Respostas visuais" (cfg.respostasVisuais, ligado por padrão).
   Desligado = nenhuma instrução vai para o motor; os blocos que vierem continuam desenhando. */
(function (raiz) {
  'use strict';

  function textoFormatoGrafico() {
    return 'GRÁFICO: quando a resposta tiver números que ficam mais claros vistos (comparação, evolução, '
      + 'participação), escreva um bloco de código com a linguagem grafico e, dentro, SÓ um JSON de dados:\n'
      + '```grafico\n{"tipo":"barra","titulo":"Faturamento por mês","rotulos":["Jan","Fev","Mar"],'
      + '"series":[{"nome":"2025","valores":[12000,15500.5,9800]}],"unidade":"R$"}\n```\n'
      + 'tipo: barra, barra-horizontal, linha, area, pizza, rosca ou dispersao. series: até 8, um valor '
      + 'numérico por rótulo (null = sem dado); pizza/rosca usam uma série só; dispersao usa '
      + '{"nome":"...","pontos":[[x,y],...]}. Até 500 pontos. unidade: "R$", "US$", "€", "%" ou um texto '
      + 'curto ("leads"). Opcionais: casas (0 a 4), eixoX, eixoY, empilhado (true). Números sem aspas e '
      + 'com ponto decimal (1234.5); nada de função ou código no JSON.';
  }

  function textoFormatoMermaid() {
    return 'DIAGRAMA: para processo, fluxo, etapas, linha do tempo, cronograma ou organograma, escreva um '
      + 'bloco de código com a linguagem mermaid (flowchart, sequenceDiagram, timeline, gantt, pie, '
      + 'stateDiagram...). Sem HTML nos rótulos, sem click/links e sem %%{init}%%: o Cockpit desenha em '
      + 'modo estrito e com o tema dele.';
  }

  function textoFormatoArtefato() {
    return 'MINI PÁGINA: quando pedirem uma ferramenta interativa (calculadora, simulador, mini jogo, '
      + 'checklist que soma, painel com filtro), escreva UM documento HTML completo num bloco com a linguagem artefato:\n'
      + '```artefato\n<!doctype html>\n<html lang="pt-BR"><head><meta charset="utf-8"><title>Contador</title>'
      + '<style>body{font:16px -apple-system,sans-serif;margin:24px}</style></head>\n'
      + '<body><button id="mais">+1</button> <output id="total">0</output>\n'
      + '<script>let n=0;mais.onclick=()=>{total.textContent=++n};</script></body></html>\n```\n'
      + 'CSS e JavaScript dentro do arquivo; o <title> vira o nome. Roda isolada e SEM internet: nada de CDN, '
      + 'fetch, fonte ou imagem de fora (imagem só data:), sem eval, sem window.open, sem alert; nada fica '
      + 'guardado depois de fechar. Até 300 KB.';
  }

  // 22/12: o texto grande abre num quadro onde a pessoa edita na mão ou muda só um trecho (lousa.js)
  function textoFormatoLousa() {
    return 'LOUSA: quando você escrever um texto que a pessoa vai USAR (copy, roteiro, e-mail, mensagem, post, artigo, '
      + 'proposta, contrato) com mais de umas 8 linhas, ponha o texto inteiro, em markdown, num bloco de QUATRO crases com a '
      + 'linguagem lousa e o título na mesma linha:\n````lousa E-mail de boas-vindas\nOi, Ana!\n\n...\n````\n'
      + 'Ele abre num quadro ao lado, onde a pessoa edita. Fora do bloco vai só o seu recado, curto, sem repetir o texto. '
      + 'Explicação, resposta de conversa, relatório do que você fez e código NÃO vão na lousa. Um texto por bloco. Para mudar '
      + 'um texto que já está na lousa, escreva o bloco inteiro de novo com o mesmo título, a partir da última versão que a '
      + 'pessoa mandou. Se o texto também for salvo em arquivo, a lousa continua valendo.';
  }

  /* o que vai para o motor (Claude e Codex) em todo chat novo ou retomado: QUANDO usar cada
     bloco, o que NÃO fazer, e os três formatos. Curto de propósito (teste: até 25 linhas). */
  function instrucaoMotor() {
    return [
      '# Respostas visuais (tela do Cockpit)',
      'A tela onde a pessoa lê suas respostas DESENHA quatro tipos de bloco de código. Use só quando o visual ajudar de verdade:',
      '- números reais em série, comparação ou participação (vendas por mês, gasto por campanha, fatias de um total) → bloco ```grafico;',
      '- processo ou fluxo com 3 etapas ou mais (com decisão, volta, aprovação), linha do tempo ou organograma → bloco ```mermaid junto da explicação;',
      '- ferramenta interativa que a pessoa PEDIU (simulador, calculadora, painel com filtro) → bloco ```artefato;',
      '- texto grande que a pessoa vai usar ou mexer (copy, roteiro, e-mail, artigo) → bloco ````lousa.',
      'Não use:',
      '- em resposta curta, conversa simples, saudação ou pergunta direta: aí é só texto;',
      '- para tabela comum: tabela continua em markdown (a tela já ordena e copia);',
      '- com número inventado ou estimado só para ter gráfico: sem dado de verdade, sem gráfico.',
      'O bloco não substitui a explicação: escreva o texto normal em volta. No máximo um visual por ideia.',
      'Imagem, áudio ou vídeo em arquivo do Mac: cite como link de arquivo com o caminho completo, [nome](/Users/.../arte.png); a tela mostra a imagem grande e põe um player no áudio e no vídeo. Trabalhando numa pasta da VPS, o mesmo vale com o caminho de lá: [nome](/root/.../podcast.m4a).',
      textoFormatoGrafico(),
      textoFormatoMermaid(),
      textoFormatoArtefato(),
      textoFormatoLousa(),
    ].join('\n');
  }

  // a chave dos Ajustes: só false desliga (sem a chave = ligado, que é o padrão)
  function respostasVisuaisLigadas(cfg) {
    return !(cfg && typeof cfg === 'object' && cfg.respostasVisuais === false);
  }

  const API = { textoFormatoGrafico, textoFormatoMermaid, textoFormatoArtefato, textoFormatoLousa, instrucaoMotor, respostasVisuaisLigadas };
  if (typeof module === 'object' && module && module.exports) module.exports = API;   // o main
  else if (raiz && typeof raiz === 'object') raiz.InstrucaoVisual = API;               // a tela
})(typeof window !== 'undefined' ? window : null);
