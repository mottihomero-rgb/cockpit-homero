/* Leva 14 (25/10/2026): o "cérebro" do Estudar, num arquivo só, lido pelos dois lados.

   O Estudar é o pop-up que abre quando a pessoa seleciona um trecho de uma resposta e clica em
   "Estudar": uma sessão COMPLETA (o mesmo motor do chat de origem, com ferramentas, aprovações,
   gráficos, mermaid, mini página) cuja conversa fica toda dentro do pop-up.

   Aqui mora só o que é texto e conta (sem DOM, sem require, sem nada de fora: roda no main, no vm
   dos testes e no navegador), para as funções didáticas valerem em QUALQUER motor:
   - instrucaoEstudo(cfg): a instrução de sistema do modo estudo. O main põe no
     --append-system-prompt do Claude, no developerInstructions do Codex e, no ACP e no Gemini
     antigo (que não têm campo de sistema), na frente da 1ª mensagem de cada partida do motor.
   - contextoDoEstudo(...): o contexto ESCONDIDO da 1ª mensagem (o texto estudado, o pedido que o
     gerou e, quando não dá para ramificar, o fim da conversa). Vai pelo P.passarContexto e termina
     em "Agora, o novo pedido:", que o semContexto do main já corta ao reler o histórico.
   - ACOES_ESTUDO: os botões de estudo (o texto que cada um manda é VISÍVEL na conversa). Leva 15 (E3): o
     "Dica" tem três degraus no mesmo botão (DEGRAUS_DICA); textoDaConfianca / pedidoDeTeste cuidam da
     nota de confiança do "Me testa".
   - validarCartoes / textoFormatoCartoes: o bloco ```cartoes (cartões de revisão).
   - proximaRevisao: a caixa e a data do cartão depois de uma revisão (1, 7, 30, 90, 180 dias).
   - tituloDaNota / notaDoCaderno: o título e o markdown do "Salvar no caderno".

   Princípios (pesquisa da leva 14, .superpowers/leva14/PLANO.md): explicar direto primeiro e
   depois convidar a pensar (adulto, sem recusa); uma pergunta por vez; testar a memória e espaçar
   a revisão são o que mais ajuda a aprender; nunca inventar lei, número ou fonte. */
(function (raiz) {
  'use strict';

  const LIMITES = {
    perfil: 1000,          // Ajustes › Estudar › "Sobre você"
    fonte: 40000,          // o texto estudado que vai escondido na 1ª mensagem
    pergunta: 4000,        // o pedido que gerou o texto
    conversa: 16000,       // o fim da conversa de origem (só quando não dá para ramificar)
    trecho: 8000,          // um trecho selecionado
    instrucao: 8000,       // teto da instrução de sistema (o main confere de novo)
    cartoes: 10,           // cartões por bloco
    pergCartao: 300, respCartao: 600, tituloCartoes: 80,
    tituloNota: 80,        // título da nota do caderno: "chat de origem · começo do trecho", em palavra inteira
    chatNoTitulo: 30,      // quanto do título do chat de origem entra no título da nota quando há trecho (sobra o resto para o trecho)
    citacaoNota: 300,      // o trecho citado em cima da pergunta, na seção Conversa da nota
    assinatura: 30,        // a linha de assinatura da IA ("Use: 🍃 H5.5 ◔") que a nota não leva
  };
  const MARCA = '[Cockpit · Estudar]';
  const FIM_CONTEXTO = 'Agora, o novo pedido:';
  // caixa nova do cartão → dias até a próxima revisão. Errou = volta para a caixa 0 (amanhã).
  const INTERVALOS = [1, 7, 30, 90, 180];

  const texto = (v) => (typeof v === 'string' ? v : '');
  // tira controles invisíveis (menos \n e \t) e normaliza as quebras
  const limpo = (v) => texto(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  /* Leva 14 auditoria (28b): corte por letra que cai no MEIO de um par substituto (um emoji como 😀 ocupa
     dois "caracteres" do JavaScript) deixava meio emoji no fim, que vira "�" no título e no nome do arquivo.
     Recua um caractere para o par inteiro sair. */
  const semMeioPar = (c) => (/[\ud800-\udbff]$/.test(c) ? c.slice(0, -1) : c);
  const semMeioParNoInicio = (c) => (/^[\udc00-\udfff]/.test(c) ? c.slice(1) : c);
  const corta = (v, n) => { const s = limpo(v).trim(); return s.length > n ? semMeioPar(s.slice(0, n)) + '…' : s; };
  const cortaFim = (v, n) => { const s = limpo(v).trim(); return s.length > n ? '…' + semMeioParNoInicio(s.slice(-n)) : s; };

  function perfilDoCfg(cfg) {
    const p = cfg && typeof cfg === 'object' && cfg.estudo && typeof cfg.estudo === 'object' ? cfg.estudo.perfil : '';
    return corta(p, LIMITES.perfil);
  }

  function textoFormatoCartoes() {
    return 'CARTÕES DE REVISÃO: quando pedirem cartões, devolva um bloco de código com a linguagem cartoes e, dentro, SÓ um JSON:\n'
      + '```cartoes\n{"titulo":"Tema curto","cartoes":[{"pergunta":"Qual é o prazo para X?","resposta":"Y dias, contados de Z."}]}\n```\n'
      + 'Até ' + LIMITES.cartoes + ' cartões. Uma ideia por cartão. Pergunta precisa, que obrigue a lembrar (nada de sim/não nem de lista longa), '
      + 'até ' + LIMITES.pergCartao + ' caracteres. Resposta em 1 ou 2 linhas, até ' + LIMITES.respCartao + ' caracteres. Use "por quê" nas ideias importantes. '
      + 'Só cartão sobre o que foi estudado nesta conversa. A tela mostra os cartões e a pessoa guarda os que quiser para revisar depois.';
  }

  /* A instrução de sistema do modo estudo. Curta de propósito: o resto (os formatos de gráfico,
     mermaid e mini página) já vai pela instrução visual da leva 13, junto. */
  function instrucaoEstudo(cfg) {
    const perfil = perfilDoCfg(cfg);
    const linhas = [
      '# Modo estudo (pop-up Estudar do Cockpit)',
      'Esta conversa é uma janela de estudo aberta sobre um texto que a pessoa está lendo em outra conversa (uma resposta que veio de uma IA ou da internet). Seu papel: professor particular paciente e direto, focado nesse texto. Os trechos que ela selecionar chegam citados nas mensagens dela, com ">".',
      'Como responder:',
      '- Explique primeiro, direto e curto (umas 8 linhas), com um exemplo concreto. Nunca recuse explicar nem mande a pessoa "descobrir sozinha".',
      '- Depois, se fizer sentido, convide a pensar com UMA pergunta curta ou ofereça um próximo passo ("quer que eu te teste?"). Uma pergunta por vez, nunca uma lista de perguntas.',
      '- Português do Brasil, frases curtas, palavras simples. Termo técnico ganha uma explicação curta entre parênteses.',
      '- Fique no texto. Diga o que está no texto e o que vem do seu conhecimento. Não invente lei, artigo, súmula, número, data, autor nem fonte: sem certeza, diga "confira na fonte". Exemplo inventado leva "(exemplo hipotético)".',
      '- Se a pessoa pedir "só a resposta", "resumo" ou "sem perguntas", obedeça na hora. Se ela já mostrar domínio, pule o básico e vá ao ponto difícil.',
      '- Tom de colega que ensina: sem elogio exagerado, sem sermão, sem enrolação. Acertou: "Isso." Errou: "Quase. Olha este ponto."',
      'Pedidos de estudo (a pessoa escreve ou usa os botões do pop-up):',
      '- "Me testa": perguntas uma por vez, começando fácil e subindo se ela acertar. Não mostre a resposta antes da tentativa. Até 2 tentativas; depois revele e explique o erro em 2 frases. No fim (5 perguntas, ou antes se ela pedir), diga quantas acertou e o que revisar.',
      '- "Vou explicar com as minhas palavras": responda (1) o que ela acertou, (2) o que faltou ou está errado, (3) a explicação dela refeita em até 4 linhas.',
      '- "Por quê": pergunte o porquê das ideias principais, uma por vez. Se ela travar, uma dica pequena; depois uma maior; na terceira vez, responda.',
      '- "Dica": a pessoa quer ajuda sem a resposta. A 1ª dica é pequena (um empurrão, sem a resposta). Se ela pedir de novo, a 2ª é maior (quase lá, ainda sem a resposta). Só quando ela pedir a resposta, responda e explique.',
      '- Fala que termina com "(minha confiança: N de 5)": é o quanto ela diz estar segura, de 1 a 5. Corrija normalmente e diga numa linha se a confiança bateu com o acerto: confiança alta e erro = ponto para revisar com cuidado; confiança baixa e acerto = "você sabe mais do que acha". No fim do teste, resuma em uma linha como ela se saiu na calibragem.',
      '- "Caso prático": um caso curto (até 5 linhas) que obrigue a aplicar a ideia, sem a solução. Corrija quando ela responder.',
      '- "Confusões comuns": as 3 mais comuns; para cada uma, o erro, por que parece certo e o certo.',
      '- "Mais a fundo": a mesma ideia num nível técnico, com os detalhes e as exceções.',
      '- "Mapa mental": um bloco ```mermaid (mindmap ou flowchart, até 10 caixas, textos curtos) com 2 ou 3 linhas de explicação.',
      '- "Conferir": verifique as afirmações (busca na internet ou arquivos, se você tiver ferramenta para isso) e diga o que confere, o que não confere e o que não deu para conferir, com a fonte de cada ponto.',
      '- "Fechar o estudo": em 3 linhas o que ela entendeu, o que ficou em aberto e o que revisar primeiro.',
      textoFormatoCartoes(),
    ];
    if (perfil) linhas.push('Sobre quem estuda (escrito pela própria pessoa; use para escolher exemplos e nível): ' + perfil);
    return linhas.join('\n').slice(0, LIMITES.instrucao);
  }

  /* Corta o texto estudado para caber, mantendo o pedaço onde está o trecho selecionado. */
  function recortarFonte(fonte, trecho, limite) {
    const s = limpo(fonte).trim();
    const lim = Math.max(1000, Number(limite) || LIMITES.fonte);
    if (s.length <= lim) return s;
    const agulha = limpo(trecho).trim().slice(0, 200);
    let centro = agulha ? s.indexOf(agulha) : -1;
    if (centro < 0) centro = 0;
    let ini = Math.max(0, centro - Math.floor(lim / 2));
    let fim = Math.min(s.length, ini + lim);
    ini = Math.max(0, fim - lim);
    return (ini > 0 ? '[…início do texto omitido por tamanho…]\n' : '') + s.slice(ini, fim)
      + (fim < s.length ? '\n[…fim do texto omitido por tamanho…]' : '');
  }

  /* O fim da conversa de origem em texto, para quando não dá para ramificar a sessão de verdade
     (ACP, Gemini, VPS, chat sem número de sessão). hist = [{quem, texto}], o mais novo no fim. */
  function resumoDaConversa(hist, limite) {
    const lim = Math.max(500, Number(limite) || LIMITES.conversa);
    const itens = (Array.isArray(hist) ? hist : []).filter(h => h && typeof h.texto === 'string' && h.texto.trim());
    const linhas = [];
    let sobra = lim;
    for (let i = itens.length - 1; i >= 0 && sobra > 200; i--) {
      const h = itens[i];
      const t = '### ' + (texto(h.quem) || '?') + ':\n' + corta(h.texto, 3000);
      const pedaco = t.length > sobra ? cortaFim(t, sobra) : t;
      linhas.unshift(pedaco); sobra -= pedaco.length + 2;
    }
    return linhas.join('\n\n');
  }

  /* Leva 14 auditoria (22): o texto estudado, o pedido, o título e a conversa são TEXTO DE TERCEIRO dentro
     do contexto escondido. Se citam o marcador "Agora, o novo pedido:" ou uma tag técnica que o main corta
     ao reler o histórico (tiraBlocos: <plugins>, <system-reminder>, <environment_context>...), o estudo
     reaberto perdia a pergunta da pessoa (o corte vai "dali até o fim") ou mostrava um pedaço do texto
     como se fosse a fala dela, e a lista lateral lia a sessão como técnica. Um caractere de largura zero
     dentro do marcador e dentro de cada tag desfaz o casamento sem mudar o que a pessoa ou a IA leem.
     A lista de tags é a BLOCOS_TECNICOS do main.js (o teste leva14-auditoria confere que são a mesma). */
  const TAGS_TECNICAS = Object.freeze([
    'system-reminder', 'task-notification', 'command-name', 'command-message', 'command-args',
    'local-command-stdout', 'local-command-stderr', 'bash-input', 'bash-stdout', 'bash-stderr',
    'user-prompt-submit-hook', 'function_results', 'recommended_plugins', 'environment_context',
    'user_instructions', 'available_tools', 'plugins', 'workspace_roots', 'EXTREMELY_IMPORTANT',
    'ide_selection', 'ide_opened_file', 'ide_diagnostics',
  ]);
  const RE_TAGS_TECNICAS = new RegExp('<(/?)(' + TAGS_TECNICAS.join('|') + ')>', 'gi');
  const ZW = '\u200b';
  function neutralizar(v) {
    return texto(v)
      .replace(RE_TAGS_TECNICAS, '<' + ZW + '$1$2>')
      .split(FIM_CONTEXTO).join('Agora,' + ZW + ' o novo pedido:')
      .replace(/(hook additional)( context:)/gi, '$1' + ZW + '$2');   // o main corta "…hook additional context:" até o fim da mensagem
  }

  /* O contexto escondido da 1ª mensagem. A pessoa não vê; a bolha mostra só a fala (com o trecho
     citado). Sempre termina em FIM_CONTEXTO: o semContexto do main corta tudo até ali ao reler o
     histórico, então a conversa reaberta não mostra este bloco.
     modo 'ramo' = a sessão já é um ramo da conversa de origem (Claude --fork-session / Codex
     thread/fork): o texto já está na memória dela, vai só a referência. */
  /* Leva 16 (tarefa 2): o trecho pode vir de outra coisa que não a resposta da IA. `op.origem` = { tipo, detalhe }:
     'voce' (uma mensagem que a pessoa escreveu), 'comando' (a saída de um comando; detalhe = o comando), 'pensou' (o
     raciocínio da IA), 'plano' (o plano de trabalho), 'arquivo' (o conteúdo de um arquivo; detalhe = o caminho). Sem
     origem, ou 'resposta', o texto é o de sempre (byte a byte). */
  const ORIGENS_DO_TRECHO = Object.freeze({
    voce: 'uma mensagem que EU escrevi {c} (não é resposta sua)',
    comando: 'a saída de um comando que rodou {c}',
    pensou: 'o seu raciocínio (o "Pensou") {c}, não a resposta final',
    plano: 'o plano de trabalho proposto {c}',
    arquivo: 'o conteúdo de um arquivo aberto {c}',
  });
  function origemDoTrecho(origem, conversa) {
    const o = origem && typeof origem === 'object' ? origem : null;
    const base = o && Object.prototype.hasOwnProperty.call(ORIGENS_DO_TRECHO, o.tipo) ? ORIGENS_DO_TRECHO[o.tipo] : '';
    if (!base) return '';
    const det = neutralizar(corta(o.detalhe, 300)).replace(/\s+/g, ' ').replace(/"/g, "'");
    const rotuloDet = o.tipo === 'comando' ? 'o comando' : o.tipo === 'arquivo' ? 'o arquivo' : '';
    return base.replace('{c}', conversa) + (det && rotuloDet ? ' (' + rotuloDet + ': "' + det + '")' : '');
  }
  function contextoDoEstudo(o) {
    const op = o && typeof o === 'object' ? o : {};
    const titulo = neutralizar(corta(op.titulo, 120));
    const onde = titulo ? ' ("' + titulo.replace(/"/g, "'") + '")' : '';
    if (op.modo === 'ramo') {
      const comeco = neutralizar(corta(op.fonte, 300));
      const deOnde = origemDoTrecho(op.origem, 'nesta conversa');
      return MARCA + ' Esta é uma janela de estudo aberta sobre ' + (deOnde || 'uma resposta sua desta conversa') + onde
        + (comeco ? ', a que começa assim: "' + comeco.replace(/\n+/g, ' ') + '"' : '')
        + '. Daqui em diante, eu estudo esse texto com você. Os trechos que eu selecionar vêm citados nas minhas mensagens (com ">").\n\n'
        + FIM_CONTEXTO + '\n';
    }
    const deOnde = origemDoTrecho(op.origem, 'naquela conversa');
    const partes = [MARCA + ' Abri uma janela de estudo sobre um texto que estou lendo em outra conversa' + onde
      + '. Os trechos que eu selecionar vêm citados nas minhas mensagens (com ">"). Responda focado neles e no texto abaixo.'
      + (deOnde ? ' O texto abaixo é ' + deOnde + '.' : '')];
    const pergunta = neutralizar(corta(op.pergunta, LIMITES.pergunta));
    if (pergunta) partes.push('--- o que eu tinha pedido naquela conversa ---\n' + pergunta + '\n--- fim ---');
    const fonte = neutralizar(recortarFonte(op.fonte, op.trecho, LIMITES.fonte));
    if (fonte) partes.push('--- o texto que estou estudando ---\n' + fonte + '\n--- fim do texto ---');
    const conversa = op.conversa ? neutralizar(resumoDaConversa(op.conversa, LIMITES.conversa)) : '';
    if (conversa) partes.push('--- o fim daquela conversa, para contexto ---\n' + conversa + '\n--- fim ---');
    return partes.join('\n\n') + '\n\n' + FIM_CONTEXTO + '\n';
  }

  /* Os botões de estudo. modo 'enviar' = manda o texto (com o trecho citado, se houver um
     esperando na caixa); 'escrever' = põe o começo na caixa e deixa a pessoa completar.
     O texto é VISÍVEL na conversa (nada escondido): a instrução de sistema diz o que fazer. */
  /* Leva 15 (E3): o "Dica" é UM botão com três degraus. Cada clique manda o texto do degrau em que ele está e
     o rótulo do botão passa a ser o do degrau seguinte; depois do 3º ele volta ao 1º. O degrau também volta
     ao zero quando a pessoa manda qualquer outra fala (ela respondeu). Quem guarda o degrau é a tela
     (renderer/estudar-didatica.js); aqui só moram os textos. */
  const DEGRAUS_DICA = Object.freeze([
    { rotulo: 'Dica', texto: 'Me dá só uma dica pequena, sem a resposta.' },
    { rotulo: 'Dica maior', texto: 'Ainda não consegui. Me dá uma dica maior, ainda sem a resposta.' },
    { rotulo: 'Mostrar a resposta', texto: 'Pode me mostrar a resposta e explicar.' },
  ].map(Object.freeze));

  const ACOES_ESTUDO = Object.freeze([
    { id: 'explicar', rotulo: 'Explicar simples', modo: 'enviar', texto: 'Me explica isso de um jeito simples, com um exemplo.' },
    { id: 'testar', rotulo: 'Me testa', modo: 'enviar', texto: 'Me testa sobre isso.' },
    { id: 'eu-explico', rotulo: 'Eu explico', modo: 'escrever', texto: 'Vou explicar com as minhas palavras: ' },
    { id: 'porque', rotulo: 'Por quê?', modo: 'enviar', texto: 'Por quê? Me faz pensar no porquê das ideias principais disso.' },
    // modo 'dica': manda o texto do degrau atual (DEGRAUS_DICA); `texto` e `rotulo` são os do 1º degrau (o botão parado)
    { id: 'dica', rotulo: DEGRAUS_DICA[0].rotulo, modo: 'dica', texto: DEGRAUS_DICA[0].texto, degraus: DEGRAUS_DICA },
    { id: 'caso', rotulo: 'Caso prático', modo: 'enviar', texto: 'Monta um caso prático curto para eu aplicar isso.' },
    { id: 'confusoes', rotulo: 'Confusões comuns', modo: 'enviar', texto: 'Quais são as confusões mais comuns sobre isso?' },
    { id: 'fundo', rotulo: 'Mais a fundo', modo: 'enviar', texto: 'Me explica isso mais a fundo, num nível mais técnico.' },
    { id: 'mapa', rotulo: 'Mapa mental', modo: 'enviar', texto: 'Faz um mapa mental disso.' },
    { id: 'conferir', rotulo: 'Conferir fontes', modo: 'enviar', texto: 'Confere as afirmações disso e me diz o que se sustenta, com a fonte de cada ponto.' },
    { id: 'cartoes', rotulo: 'Cartões', modo: 'enviar', texto: 'Cria cartões de revisão sobre o que estudamos aqui.' },
    { id: 'fechar', rotulo: 'Fechar o estudo', modo: 'enviar', texto: 'Fecha o estudo: o que eu entendi, o que ficou em aberto e o que revisar primeiro.' },
  ].map(Object.freeze));

  /* Leva 15 (E3): a nota de confiança do "Me testa". A pessoa escolhe de 1 a 5 e a fala dela seguinte sai com
     "(minha confiança: N de 5)" no fim; a instrução de estudo manda a IA comparar isso com o acerto.
     pedidoDeTeste diz se uma fala é o pedido de "me testa" (o botão manda "Me testa sobre isso."; a pessoa
     também pode escrever "me testa", "me teste" ou "me testar"). Sem depender de acento ou de maiúscula. */
  const CONFIANCA_MAX = 5;
  function textoDaConfianca(n) {
    const v = Math.floor(Number(n));
    return v >= 1 && v <= CONFIANCA_MAX ? '(minha confiança: ' + v + ' de ' + CONFIANCA_MAX + ')' : '';
  }
  // leva 15 auditoria (P1-6a): "me testar" também vale ("quero me testar", "pode me testar?")
  function pedidoDeTeste(t) { return /(?:^|[^\p{L}])me\s+test(?:a|e|ar)(?![\p{L}])/iu.test(texto(t)); }

  /* ```cartoes → {ok, spec:{titulo, cartoes:[{pergunta, resposta}]}} ou {ok:false, erro}.
     Aceita o objeto ou o texto do bloco. Chave desconhecida é ignorada; cartão vazio sai. */
  function validarCartoes(entrada) {
    let obj = entrada;
    if (typeof entrada === 'string') {
      if (entrada.length > 200000) return { ok: false, erro: 'O bloco de cartões é grande demais.' };
      try { obj = JSON.parse(entrada); } catch { return { ok: false, erro: 'O bloco de cartões não é um JSON válido.' }; }
    }
    if (Array.isArray(obj)) obj = { cartoes: obj };
    if (!obj || typeof obj !== 'object') return { ok: false, erro: 'O bloco de cartões precisa ser um objeto.' };
    if (!Array.isArray(obj.cartoes)) return { ok: false, erro: 'Faltou a lista "cartoes".' };
    const cartoes = [];
    for (const c of obj.cartoes) {
      if (!c || typeof c !== 'object') continue;
      const pergunta = corta(c.pergunta, LIMITES.pergCartao);
      const resposta = corta(c.resposta, LIMITES.respCartao);
      if (!pergunta || !resposta) continue;
      cartoes.push({ pergunta, resposta });
      if (cartoes.length >= LIMITES.cartoes) break;
    }
    if (!cartoes.length) return { ok: false, erro: 'Nenhum cartão com pergunta e resposta.' };
    return { ok: true, spec: { titulo: corta(obj.titulo, LIMITES.tituloCartoes), cartoes } };
  }

  /* Data local AAAA-MM-DD (a data do dia da pessoa, não a do UTC). */
  function dataLocal(d) {
    const x = d instanceof Date ? d : new Date(d);
    if (isNaN(x)) return '';
    const p = (n) => String(n).padStart(2, '0');
    return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
  }
  function somarDias(aaaammdd, dias) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(aaaammdd || ''));
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);   // meio-dia: horário de verão não pula o dia
    d.setDate(d.getDate() + Number(dias || 0));
    return dataLocal(d);
  }

  /* Cartão novo: caixa 0, vence amanhã. Acertou: sobe uma caixa (1 → 7 dias, 2 → 30, 3 → 90,
     4 → 180, e fica em 4). Errou: volta para a caixa 0 e vence amanhã. hoje = 'AAAA-MM-DD'. */
  function proximaRevisao(caixa, acertou, hoje) {
    const atual = Math.max(0, Math.min(INTERVALOS.length - 1, Math.floor(Number(caixa) || 0)));
    const nova = acertou ? Math.min(INTERVALOS.length - 1, atual + 1) : 0;
    return { caixa: nova, venceEm: somarDias(hoje, INTERVALOS[nova]) };
  }
  function cartaoNovo(hoje) { return { caixa: 0, venceEm: somarDias(hoje, INTERVALOS[0]) }; }

  /* Corta em palavra inteira: até n letras, voltando ao último espaço se o corte cair no meio de uma
     palavra, e sem deixar pontuação solta no fim. Uma palavra única maior que o limite sofre corte seco
     (sem partir um emoji ao meio). Quebras e espaços repetidos viram um espaço só. */
  function cortaEmPalavra(v, n) {
    const s = limpo(v).replace(/\s+/g, ' ').trim();
    if (s.length <= n) return s;
    let corte = s.slice(0, n);
    if (s[n] !== ' ') {
      const esp = corte.lastIndexOf(' ');
      if (esp > 0) corte = corte.slice(0, esp);
      else corte = semMeioPar(corte);
    }
    return corte.replace(/[\s,;:·\-–—]+$/, '');
  }
  /* O título da nota: "título do chat de origem · começo do 1º trecho", cortado em palavra inteira em
     até 80 letras. Sem título de origem, só o trecho; sem os dois, "Estudo". O mesmo texto serve de
     título dentro da nota e de base para o nome do arquivo. */
  function tituloDaNota(origem, trecho) {
    const o = limpo(origem).replace(/\s+/g, ' ').trim(), t = limpo(trecho).replace(/\s+/g, ' ').trim();
    /* Leva 14 auditoria (28a): o título do chat de origem comia o título inteiro (um chat de 70 letras
       deixava o trecho de fora, e o nome do arquivo, que corta em 60, ficava só com o chat). Quando há
       os dois, o chat entra cortado em palavra inteira em ~30 letras e sobra o resto para o trecho. */
    const parteChat = o && t ? cortaEmPalavra(o, LIMITES.chatNoTitulo) : o;
    return cortaEmPalavra(parteChat && t ? parteChat + ' · ' + t : (t || parteChat), LIMITES.tituloNota) || 'Estudo';
  }
  /* O trecho citado na Conversa da nota: até n letras CONTANDO o "…" do corte (o teto vale para o que aparece). */
  function citacaoCurta(v, n) {
    const s = limpo(v).trim();
    // leva 14 checagem (D7): o corte no meio de um emoji (par substituto) recua um caractere, como os outros cortes
    return s.length > n ? semMeioPar(s.slice(0, n - 1)).trimEnd() + '…' : s;
  }
  /* A linha de assinatura que a IA põe no fim da resposta ("Use: 🍃 H5.5 ◔") não é conteúdo de estudo.
     Sai só a ÚLTIMA linha, e só se tiver o FORMATO da assinatura: "Use:", um ícone, a sigla (como H5.5 ou O4.8;
     a do Codex tem mais palavras) e o peso (um símbolo só), até 30 caracteres.
     Leva 14 auditoria (28c): antes bastava começar com "Use:" e ser curta, e "Use: npm test" (conteúdo
     de verdade, um comando) sumia da nota. Devolve o texto sem espaço no fim. */
  /* Leva 14 checagem (D2): a sigla pode ter mais de uma palavra (o Codex assina "Use: ⭐ GPT-6 Astra ◕"):
     ícone, de 1 a 4 palavras de sigla e o peso, que é um dos quatro símbolos do Cockpit (◔ ◑ ◕ ●).
     "Use: npm test" e "Use: Gemini 3 Pro" (sem o peso) continuam sendo conteúdo. */
  const ASSINATURA = /^Use:\s+\S+(?:\s+\S+){1,4}\s+[◔◑◕●]\s*$/u;
  function semAssinatura(t) {
    const s = limpo(t).replace(/\s+$/, '');
    const i = s.lastIndexOf('\n');
    const ultima = (i >= 0 ? s.slice(i + 1) : s).trim();
    if (!ASSINATURA.test(ultima) || Array.from(ultima).length > LIMITES.assinatura) return s;
    return (i >= 0 ? s.slice(0, i) : '').replace(/\s+$/, '');
  }

  /* Leva 14 auditoria (27): uma fala da IA que ficou com a cerca ``` ABERTA (a pessoa parou a resposta no
     meio de um bloco de código) engolia o resto da nota: as falas seguintes, os Cartões e as Revisões
     viravam texto de código no Obsidian. Acompanha as cercas linha a linha como o markdown (abre com
     3+ crases ou til, fecha só com o mesmo sinal, tamanho igual ou maior e nada depois) e, se a fala
     termina dentro de uma, fecha ela no fim. */
  function fecharCercas(t) {
    let aberta = null;   // { sinal, tam }
    for (const linha of String(t).split('\n')) {
      if (!aberta) {
        const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(linha);
        /* Leva 14 checagem (D1): guarda o recuo da linha que abriu. Cerca aberta dentro de item de lista
           vem recuada ("   ```bash"); fechar na coluna 0 saía do item e a nota seguinte virava código. */
        if (m && !(m[1][0] === '`' && m[2].includes('`'))) aberta = { sinal: m[1][0], tam: m[1].length, recuo: linha.length - linha.trimStart().length };
      } else {
        const m = /^( *)(`{3,}|~{3,})\s*$/.exec(linha);
        if (m && m[2][0] === aberta.sinal && m[2].length >= aberta.tam && m[1].length <= aberta.recuo + 3) aberta = null;
      }
    }
    return aberta ? t + '\n' + ' '.repeat(aberta.recuo) + aberta.sinal.repeat(aberta.tam) : t;
  }

  const yaml = (v) => '"' + limpo(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n+/g, ' ').trim() + '"';
  const dataBr = (aaaammdd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(aaaammdd || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; };
  const citado = (t) => limpo(t).trim().split('\n').map(l => '> ' + l).join('\n');

  /* O markdown do "Salvar no caderno". o = {titulo, hoje:'AAAA-MM-DD', origem, ia, trechos:[str],
     conversa:[{quem:'Você'|'IA', texto, citacao?}], cartoes:[{pergunta, resposta}]}. As revisões em 1, 7 e
     30 dias ficam como caixas para marcar (o mesmo jeito das aulas do cofre de estudos).
     Leva 14 (acabamento): na Conversa a fala da pessoa que tinha um trecho citado (`citacao`) mostra o
     trecho como citação curta ("> …", até 300 letras) antes da pergunta, e a resposta da IA sai sem a
     linha de assinatura do fim (semAssinatura). */
  function notaDoCaderno(o) {
    const op = o && typeof o === 'object' ? o : {};
    const hoje = /^\d{4}-\d{2}-\d{2}$/.test(op.hoje || '') ? op.hoje : dataLocal(new Date());
    const titulo = corta(op.titulo, 120) || 'Estudo';
    const r1 = somarDias(hoje, 1), r2 = somarDias(hoje, 7), r3 = somarDias(hoje, 30);
    const out = ['---', 'tipo: estudo', 'titulo: ' + yaml(titulo), 'data: ' + hoje];
    if (op.origem) out.push('origem: ' + yaml(corta(op.origem, 200)));
    if (op.ia) out.push('ia: ' + yaml(corta(op.ia, 120)));
    out.push('revisar_em: ' + r1, '---', '', '# ' + titulo.replace(/\n+/g, ' '), '');
    const trechos = (Array.isArray(op.trechos) ? op.trechos : []).map(t => corta(t, LIMITES.trecho)).filter(Boolean);
    if (trechos.length) {
      out.push('## Trechos estudados', '');
      for (const t of trechos) out.push(citado(t), '');
    }
    const conversa = [];
    for (const m of Array.isArray(op.conversa) ? op.conversa : []) {
      if (!m || typeof m.texto !== 'string') continue;
      const voce = m.quem === 'Você';
      const fala = fecharCercas(voce ? limpo(m.texto).trim() : semAssinatura(m.texto).trim());
      const citacao = voce ? citacaoCurta(m.citacao, LIMITES.citacaoNota) : '';
      if (fala || citacao) conversa.push({ voce, fala, citacao });
    }
    if (conversa.length) {
      out.push('## Conversa', '');
      for (const m of conversa) {
        out.push('**' + (m.voce ? 'Você' : 'IA') + ':**', '');
        if (m.citacao) out.push(citado(m.citacao), '');
        if (m.fala) out.push(m.fala, '');
      }
    }
    const cartoes = (Array.isArray(op.cartoes) ? op.cartoes : []).filter(c => c && c.pergunta && c.resposta);
    if (cartoes.length) {
      out.push('## Cartões', '');
      cartoes.forEach((c, i) => out.push((i + 1) + '. **P:** ' + limpo(c.pergunta).replace(/\n+/g, ' ').trim(),
        '   **R:** ' + limpo(c.resposta).replace(/\n+/g, ' ').trim()));
      out.push('');
    }
    out.push('## Revisões', '', '- [ ] Revisão 1 — ' + dataBr(r1), '- [ ] Revisão 2 — ' + dataBr(r2), '- [ ] Revisão 3 — ' + dataBr(r3), '');
    return out.join('\n');
  }

  const API = {
    LIMITES, MARCA, FIM_CONTEXTO, INTERVALOS, ACOES_ESTUDO, DEGRAUS_DICA, CONFIANCA_MAX, textoDaConfianca, pedidoDeTeste,
    perfilDoCfg, instrucaoEstudo, textoFormatoCartoes, recortarFonte, resumoDaConversa, contextoDoEstudo, origemDoTrecho, ORIGENS_DO_TRECHO,
    validarCartoes, dataLocal, somarDias, proximaRevisao, cartaoNovo, notaDoCaderno, tituloDaNota, semAssinatura, TAGS_TECNICAS,
    semMeioPar,    // leva 14 checagem (D7): o estudo.js usa no nome da sessão
    neutralizar,   // leva 14 checagem (D3): a tela usa na fala do estudo quando ela leva o trecho citado
  };
  if (typeof module === 'object' && module && module.exports) module.exports = API;   // o main e os testes
  else if (raiz && typeof raiz === 'object') raiz.InstrucaoEstudo = API;               // a tela
})(typeof window !== 'undefined' ? window : null);
