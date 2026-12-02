/* Fatia do app.js — leva 14, T3 (25/10/2026): a didática do pop-up do Estudar.

   O pop-up (renderer/estudar.js) é um pane de verdade; aqui moram os controles de ESTUDAR que ele
   ganha em volta do pane:
   - a linha de botões de estudo acima da caixa (InstrucaoEstudo.ACOES_ESTUDO, na ordem). Leva 15 (E3): o
     "Dica" é um botão de três degraus (dica pequena, dica maior, mostrar a resposta) e o "Me testa" abre a
     nota de confiança (1 a 5) que vai no fim da próxima fala da pessoa;
   - o estado vazio ("Estudando um texto de …") no lugar do logo grande do motor;
   - a linha de contexto abaixo do cabeçalho (a chave "Usar a conversa toda" antes da 1ª mensagem,
     o rótulo fixo depois);
   - o logo do motor como botão com menu (trocar de IA só antes da 1ª mensagem);
   - "Salvar no caderno" e "Levar pro chat" no cabeçalho;
   - o contexto de reserva (a sessão do estudo caiu sem fio) e o bloco Estudar de Ajustes.

   Os textos dos botões, a nota do caderno e a leitura dos cartões vêm do renderer/instrucao-estudo.js
   (window.InstrucaoEstudo): nada daquilo é repetido aqui. Esta fatia carrega sozinha: no topo só há
   function e const com valor pronto. Quem chama (estudar.js e app.js) usa `typeof`. Decisões:
   .superpowers/leva14/PLANO.md. */

const ESTUDO_PERFIL_MAX = 1000;           // Ajustes › Estudar › "Sobre você" (o mesmo teto do InstrucaoEstudo.LIMITES.perfil)
const ESTUDO_PERFIL_ESPERA = 600;         // ms entre a última tecla e a gravação do perfil
const ESTUDO_LEVAR_MAX = 1500;            // o teto que o citarTrecho aplica a um chat comum
const ESTUDO_PASTA_PADRAO = 'Documentos/Caderno de Estudos';
let estudoPerfilTimer = 0;

/* ---------------- montar ---------------- */
/* Chamado pelo montarPopDeEstudo, com o pop-up já no DOM e o pane dentro dele. Cria o que falta em
   volta do pane e liga os cliques. Tudo é refeito por pintarControlesDoEstudo (idempotente). */
function montarDidaticaDoEstudo(Q, pop) {
  if (!Q || !Q.estudo || !pop || !window.InstrucaoEstudo) return;
  const top = $('.ep-top', pop);
  if (!top) return;

  // 1) o logo do motor vira botão com menu (a troca de IA só vale antes da 1ª mensagem)
  const logo = $('.ep-logo', top);
  const motor = document.createElement('button');
  motor.type = 'button'; motor.className = 'ep-motor';
  motor.setAttribute('aria-haspopup', 'menu');
  motor.setAttribute('aria-label', 'Trocar de IA');
  motor.append(logo, Object.assign(document.createElement('span'), { className: 'ep-seta', innerHTML: ico('chevron-down') }));
  top.insertBefore(motor, top.firstChild);
  motor.addEventListener('click', (e) => { e.stopPropagation(); alternarMenuDeMotoresDoEstudo(Q, motor); });

  // 2) Salvar no caderno e Levar pro chat, antes do minimizar
  const minimizar = $('.ep-min', top);
  const levar = document.createElement('button');
  levar.type = 'button'; levar.className = 'ep-bt ep-levar'; levar.innerHTML = ico('reply');
  levar.setAttribute('aria-label', 'Levar pro chat');
  levar.addEventListener('click', () => levarEstudoParaOChat(Q));
  /* leva 15 (E1): no celular não há "Salvar no caderno": a nota é um arquivo .md gravado numa pasta do Mac, e o celular
     não escreve lá (o canal estudo:salvarNota nem está na lista branca). A pessoa salva o estudo de lá. */
  if (!window.SEM_ELECTRON) {
    const caderno = document.createElement('button');
    caderno.type = 'button'; caderno.className = 'ep-bt ep-caderno'; caderno.innerHTML = ico('book');
    caderno.setAttribute('aria-label', 'Salvar no caderno');
    caderno.addEventListener('click', () => salvarEstudoNoCaderno(Q));
    top.insertBefore(caderno, minimizar);
  }
  top.insertBefore(levar, minimizar);

  // 3) a linha de contexto, logo abaixo do cabeçalho
  const ctx = document.createElement('div');
  ctx.className = 'ep-ctx'; ctx.hidden = true;
  ctx.innerHTML = '<label class="chave ep-chave" title="Antes da primeira pergunta: a IA leva a conversa inteira do chat de origem, não só este texto."><input type="checkbox" class="ep-toda"><span>Usar a conversa toda</span></label>'
    + '<span class="ep-prep" hidden>preparando…</span><span class="ep-rotulo" hidden></span>';
  top.after(ctx);
  $('.ep-toda', ctx).addEventListener('change', (e) => {
    alternarConversaToda(Q, !!e.target.checked);
    pintarControlesDoEstudo(Q);
  });

  /* 4) os botões de estudo: uma linha rolável de lado, acima da caixa (fora do .pane-cmp). Leva 16: ela e a nota de
     confiança moram DENTRO do pane, que vai e volta do #estudosFundo; o pop-up é refeito cada vez que o estudo vem
     para a frente, e estas duas não podem nascer de novo (o resto, no cabeçalho do pop-up, nasce com ele). */
  const temLinha = !!$('.ep-acoes', Q.el);
  const linha = temLinha ? $('.ep-acoes', Q.el) : document.createElement('div');
  linha.className = 'ep-acoes'; linha.setAttribute('role', 'group'); linha.setAttribute('aria-label', 'Botões de estudo');
  for (const a of (temLinha ? [] : window.InstrucaoEstudo.ACOES_ESTUDO)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sug-chip ep-acao'; b.dataset.acao = a.id; b.textContent = a.rotulo;
    b.title = a.modo === 'escrever' ? 'Escrever na caixa: ' + a.texto.trim() : 'Enviar: ' + a.texto;   // leva 15: 'dica' também envia (o título do degrau certo vem do pintarControlesDoEstudo)
    b.addEventListener('click', () => acionarAcaoDeEstudo(Q, a));
    linha.appendChild(b);
  }
  if (!temLinha) {
    // roda do mouse (só vertical) anda a linha de lado; o trackpad já rola sozinho
    linha.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && linha.scrollWidth > linha.clientWidth) { linha.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
    Q.el.insertBefore(linha, $('.pane-cmp', Q.el));
    ligarRolagemDasAcoes(linha);   // leva 14 (acabamento): o esmaecido que mostra que a linha rola
  }
  if (!$('.ep-conf', Q.el)) montarConfiancaDoEstudo(Q);    // leva 15 (E3): a nota de confiança do "Me testa" (nasce escondida)

  pintarVazioDoEstudo(Q);
  pintarControlesDoEstudo(Q);
}

/* ---------------- a linha de botões mostra que rola ----------------
   Leva 14 (acabamento, 25/10/2026): são 11 botões numa linha de ~560 de largura, e a barra de rolagem
   está escondida: sem uma dica, quem não conhece o gesto nunca vê os últimos. As classes dizem de que
   lado ainda há botões escondidos (rola-dir / rola-esq) e o CSS faz o esmaecido (mask-image) naquela
   borda. Tudo cabendo, nenhuma classe e nenhum esmaecido. Atualiza ao rolar e quando a linha muda de
   tamanho (arrastar o canto do pop-up, janela que encolhe, pop-up que volta do minimizado). */
function pintarRolagemDasAcoes(linha) {
  if (!linha) return;
  const sobra = linha.scrollWidth - linha.clientWidth;
  const rola = sobra > 1;
  linha.classList.toggle('rola-esq', rola && linha.scrollLeft > 1);
  linha.classList.toggle('rola-dir', rola && linha.scrollLeft < sobra - 1);
}
function ligarRolagemDasAcoes(linha) {
  linha.addEventListener('scroll', () => pintarRolagemDasAcoes(linha), { passive: true });
  if (typeof ResizeObserver === 'function') {
    // o pop-up que fecha tira a linha da tela e o observador avisa com tamanho zero: aí ele se desliga (sem isso a linha, e o pop-up atrás dela, ficariam presos nele)
    const olho = new ResizeObserver(() => { if (!linha.isConnected) olho.disconnect(); else pintarRolagemDasAcoes(linha); });
    olho.observe(linha);
  } else {
    const aoRedimensionar = () => { if (!linha.isConnected) window.removeEventListener('resize', aoRedimensionar); else pintarRolagemDasAcoes(linha); };
    window.addEventListener('resize', aoRedimensionar);
  }
  pintarRolagemDasAcoes(linha);
}

/* ---------------- estado vazio ---------------- */
// no lugar do logo grande do motor: de onde vem o texto e o que fazer agora (o trecho já está citado na caixa)
function pintarVazioDoEstudo(Q) {
  const E = Q && Q.estudo;
  const vazio = E && Q.el && $('.pane-empty', Q.el);
  if (!vazio) return;
  let bloco = $('.pe-estudo', vazio);
  if (!bloco) {
    bloco = document.createElement('div');
    bloco.className = 'pe-estudo';
    bloco.innerHTML = '<div class="pe-et"></div><div class="pe-ed"></div>';
    vazio.appendChild(bloco);
  }
  const origem = String(E.tituloOrigem || '').replace(/\s+/g, ' ').trim();
  $('.pe-et', bloco).textContent = origem ? 'Estudando um texto de «' + (origem.length > 60 ? origem.slice(0, 60).trim() + '…' : origem) + '»' : 'Estudando um texto';
  $('.pe-ed', bloco).textContent = 'Escreva sua pergunta sobre o trecho ou use um botão de estudo.';
}

/* ---------------- repintar tudo o que depende do estado ---------------- */
// antes da 1ª mensagem = nada foi dito, o motor não subiu e nada trabalha (a mesma regra do trocarMotor)
function estudoAntesDaPrimeira(Q) { return !!Q && !(Q.hist && Q.hist.length) && !Q.started && !Q.busy && !(Q.estudo && Q.estudo.reaberto); }   // leva 14 (T4): estudo reaberto já tem a conversa dele
function ultimaRespostaDoEstudo(Q) {
  const hist = Array.isArray(Q && Q.hist) ? Q.hist : [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const h = hist[i];
    if (h && h.quem !== 'Você' && typeof h.texto === 'string' && h.texto.trim()) return h.texto.trim();
  }
  return '';
}
const ROTULO_CONTEXTO_DO_ESTUDO = { texto: 'Contexto: este texto', ramo: 'Contexto: a conversa toda', resumo: 'Contexto: resumo da conversa' };
function pintarControlesDoEstudo(Q) {
  const E = Q && Q.estudo;
  const pop = document.getElementById('estudoPop');
  if (!E || !pop || !pop.contains(Q.el)) return;
  const antes = estudoAntesDaPrimeira(Q);
  // (Q.trocando fica de fora: ele só dura o paneStop da troca e ninguém repinta quando termina; o trocarMotor e o send já se protegem)
  const ocupado = !!Q.busy || !!E.preparando;

  // botões de estudo: apagados com o pane ocupado ou preparando a conversa toda
  for (const b of Q.el.querySelectorAll('.ep-acao')) b.disabled = ocupado;
  pintarDicaDoEstudo(Q);        // leva 15 (E3): o rótulo do degrau em que o "Dica" está
  pintarConfiancaDoEstudo(Q);   // leva 15 (E3): a linha "Quão seguro você está?"

  // o logo do motor: menu antes da 1ª mensagem, parado depois
  const motor = $('.ep-motor', pop);
  if (motor) {
    motor.disabled = !antes;
    motor.classList.toggle('parado', !antes);
    motor.title = antes ? 'Trocar de IA (só antes da primeira pergunta)' : 'A IA fica a mesma depois da primeira pergunta';
  }

  // salvar no caderno e levar pro chat
  const caderno = $('.ep-caderno', pop), levar = $('.ep-levar', pop);
  if (caderno) {
    caderno.disabled = !!E.salvando;
    caderno.title = 'Salvar no caderno: guarda o estudo numa nota de texto na pasta do caderno';
  }
  if (levar) {
    const origem = destinoDoLevar(Q);
    const temOrigem = !!origem && origem !== Q;   // leva 16: a origem pode ser outro estudo (vivo, na frente ou atrás)
    const temResposta = !!ultimaRespostaDoEstudo(Q);
    const onde = origem && origem.estudo ? 'estudo de origem' : 'chat de origem';
    levar.disabled = !temOrigem || !temResposta;
    levar.title = !temOrigem ? 'Levar pro chat: o chat de origem não está mais aberto'
      : !temResposta ? 'Levar pro chat: ainda não há resposta da IA para levar'
        : 'Levar pro chat: a última resposta da IA vira citação na caixa do ' + onde;
  }

  // a linha de contexto
  const ctx = $('.ep-ctx', pop);
  if (ctx) {
    const origem = panes.get(E.origemId);
    const temHistorico = !!origem && Array.isArray(origem.hist) && origem.hist.length > 0;
    const chave = $('.ep-chave', ctx), cb = $('.ep-toda', ctx), prep = $('.ep-prep', ctx), rotulo = $('.ep-rotulo', ctx);
    const mostraChave = antes && temHistorico;
    chave.hidden = !mostraChave;
    cb.checked = !!E.conversaToda;
    cb.disabled = !!E.preparando;
    prep.hidden = !(mostraChave && E.preparando);
    rotulo.hidden = antes;
    rotulo.textContent = ROTULO_CONTEXTO_DO_ESTUDO[E.contexto] || ROTULO_CONTEXTO_DO_ESTUDO.texto;
    ctx.hidden = !mostraChave && antes;
  }
}

/* ---------------- botões de estudo ---------------- */
/* 'enviar': com um trecho esperando na caixa (Q.citacao) manda a fala com a citação do estudo e tira
   o trecho de lá; sem trecho, manda só o texto. O send programático não cita sozinho, então a
   citação é montada aqui (o send troca o prefixo para "Sobre este trecho do texto:").
   'escrever': põe o começo da frase na caixa, cursor no fim, sem apagar o que a pessoa já escreveu. */
async function acionarAcaoDeEstudo(Q, acao) {
  const E = Q && Q.estudo;
  if (!E || !acao || panes.get(Q.id) !== Q) return;
  if (Q.busy || E.preparando || Q.trocando) return;
  const inp = $('.p-input', Q.el);
  if (acao.modo === 'escrever') {
    if (!inp) return;
    inp.value = inp.value.trim() ? inp.value.replace(/\s+$/, '') + '\n' + acao.texto : acao.texto;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
    return;
  }
  /* leva 15 (E3): o "Dica" manda o texto do degrau em que está. O degrau só anda depois que a fala saiu de
     verdade (mais abaixo): se o send desistiu, a próxima vez repete o mesmo degrau. */
  const degraus = acao.modo === 'dica' && Array.isArray(acao.degraus) && acao.degraus.length ? acao.degraus : null;
  const passo = degraus ? degrauDaDica(E, degraus) : 0;
  const base = degraus ? degraus[passo].texto : acao.texto;
  const fala = Q.citacao ? comCitacao(Q.citacao, base) : base;
  const antes = Q.hist.length;
  /* leva 14 checagem (C1): o send espera o fork do Codex (1º envio com "a conversa toda") ANTES de criar a
     bolha. Sem o await, a conferência abaixo rodava com o histórico ainda parado e o trecho ficava preso na
     caixa depois de já ter sido mandado. Se ele desistiu (nada entrou), o trecho fica esperando. */
  await send(Q, fala, { estudoBotao: acao.id });   // leva 15 (E3): o estudoAoEnviar (chamado pelo send) sabe que veio de um botão, e de qual
  if (panes.get(Q.id) === Q && Q.hist.length > antes) {
    limparCitacao(Q);
    if (degraus) { E.degrau = (passo + 1) % degraus.length; pintarControlesDoEstudo(Q); }   // depois do 3º degrau o botão volta a "Dica"
  }
}

/* ---------------- dica em degraus e nota de confiança (leva 15, E3) ----------------
   O estado mora em Q.estudo, lido com valor de reserva (E.degrau, E.confianca, E.confiancaAberta): o
   estudar.js nem precisa saber deles. */
// 0 = "Dica", 1 = "Dica maior", 2 = "Mostrar a resposta" (sempre dentro da lista de degraus)
function degrauDaDica(E, degraus) {
  const n = Math.floor(Number(E && E.degrau)) || 0;
  return Math.max(0, Math.min(degraus.length - 1, n));
}
function pintarDicaDoEstudo(Q) {
  const E = Q && Q.estudo, I = window.InstrucaoEstudo;
  const botao = Q && Q.el && $('.ep-acao[data-acao="dica"]', Q.el);
  const acao = I && I.ACOES_ESTUDO.find((a) => a.id === 'dica');
  if (!E || !botao || !acao || !acao.degraus) return;
  const i = degrauDaDica(E, acao.degraus);
  botao.textContent = acao.degraus[i].rotulo;
  botao.dataset.degrau = String(i);
  botao.title = 'Enviar: ' + acao.degraus[i].texto;
}
// a linha "Quão seguro você está? 1 2 3 4 5 ×" mora no alto da caixa, logo abaixo do trecho citado
function montarConfiancaDoEstudo(Q) {
  const cmp = Q && Q.el && $('.pane-cmp', Q.el), I = window.InstrucaoEstudo;
  if (!cmp || !I) return;
  const linha = document.createElement('div');
  linha.className = 'ep-conf'; linha.hidden = true;
  linha.setAttribute('role', 'group'); linha.setAttribute('aria-label', 'Nota de confiança');
  const t = document.createElement('span');
  t.className = 'ep-conf-t'; t.textContent = 'Quão seguro você está?';
  linha.appendChild(t);
  for (let n = 1; n <= I.CONFIANCA_MAX; n++) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ep-conf-n'; b.dataset.nota = String(n); b.textContent = String(n);
    b.setAttribute('aria-pressed', 'false'); b.title = 'Minha confiança: ' + n + ' de ' + I.CONFIANCA_MAX;
    b.addEventListener('click', () => escolherConfiancaDoEstudo(Q, n));
    linha.appendChild(b);
  }
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'ep-conf-x'; x.innerHTML = ico('x');
  x.title = 'Tirar a nota de confiança'; x.setAttribute('aria-label', 'Tirar a nota de confiança');
  x.addEventListener('click', () => fecharConfiancaDoEstudo(Q));
  linha.appendChild(x);
  cmp.insertBefore(linha, cmp.firstChild);
}
function pintarConfiancaDoEstudo(Q) {
  const E = Q && Q.estudo, linha = Q && Q.el && $('.ep-conf', Q.el);
  if (!E || !linha) return;
  linha.hidden = !E.confiancaAberta;
  for (const b of linha.querySelectorAll('.ep-conf-n')) b.setAttribute('aria-pressed', String(Number(b.dataset.nota) === E.confianca));
}
// clicar no número escolhido de novo tira a escolha (a fala sai normal)
function escolherConfiancaDoEstudo(Q, n) {
  const E = Q && Q.estudo; if (!E) return;
  E.confianca = E.confianca === n ? 0 : n;
  pintarConfiancaDoEstudo(Q);
  const inp = $('.p-input', Q.el); if (inp) inp.focus();
}
function fecharConfiancaDoEstudo(Q) {
  const E = Q && Q.estudo; if (!E) return;
  E.confiancaAberta = false; E.confianca = 0;
  pintarConfiancaDoEstudo(Q);
  const inp = $('.p-input', Q.el); if (inp) inp.focus();
}
/* Chamado pelo send() do app.js com a fala já pronta (citação e neutralização feitas), só no estudo.
   Devolve a fala que vai de verdade. extra.estudoBotao = o id do botão de estudo que mandou (ou nada).
   - "Dica": não mexe em nada (o degrau anda em acionarAcaoDeEstudo, depois que a fala saiu);
   - qualquer outra fala: o degrau da dica volta a zero (a pessoa respondeu ou mudou de assunto);
   - fala escrita pela pessoa (não é de botão): leva "(minha confiança: N de 5)" no fim se ela escolheu
     um número, e a escolha zera. As falas dos botões não levam a nota: ela é da resposta da pessoa;
   - "Me testa" (o botão ou a pessoa escrevendo "me testa") abre a linha de confiança; "Fechar o estudo" tira. */
function estudoAoEnviar(P, text, extra) {
  const E = P && P.estudo, I = window.InstrucaoEstudo;
  if (!E || !I) return text;
  /* leva 15 auditoria (P1-5): o "continue" do religar (queda do motor, limite de uso liberado) é o app
     falando, não a pessoa: não gasta a nota de confiança, não zera o degrau da dica e não abre a linha do "Me testa" */
  if (P.religandoAgora) return text;
  const botao = extra && typeof extra.estudoBotao === 'string' ? extra.estudoBotao : '';
  if (botao === 'dica') return text;
  E.degrau = 0;
  let saida = text;
  if (!botao) {
    const nota = I.textoDaConfianca(E.confianca);
    if (nota && text) { saida = text + (text.includes('\n') ? '\n' : ' ') + nota; E.confianca = 0; }
    const c = typeof separarCitacao === 'function' ? separarCitacao(text) : null;
    if (I.pedidoDeTeste(c ? c.fala : text)) E.confiancaAberta = true;
  } else if (botao === 'testar') E.confiancaAberta = true;
  else if (botao === 'fechar') { E.confiancaAberta = false; E.confianca = 0; }
  pintarControlesDoEstudo(P);
  return saida;
}

/* ---------------- trocar de IA ---------------- */
// o logo do cabeçalho abre a lista das mesmas IAs que o pane já oferece (os .ch-lado, com o apagado de quem não existe aqui)
function alternarMenuDeMotoresDoEstudo(Q, botao) {
  if (!Q || !Q.estudo || botao.disabled) return;
  const aberto = $('.p-modal.como-menu:not(.hidden)', Q.el);
  if (aberto) { fecharMenus(); return; }
  const m = novoMenu(Q, botao);
  /* o botão mora no cabeçalho, FORA do pane: a conta do posicionarMenu (que mede a partir do pane) jogaria o
     menu para cima da borda dele, e o pane corta o que passa. Aqui o menu nasce no canto de cima do pane. */
  for (const k of ['--menu-r', '--menu-b']) m.style.removeProperty(k);
  m.style.setProperty('--menu-l', '10px'); m.style.setProperty('--menu-t', '8px'); m.style.setProperty('--menu-alt', 'calc(100% - 20px)');
  m.style.width = '220px';
  m.appendChild(tituloPopup('Trocar de IA', 'Só antes da primeira pergunta. Depois dela a conversa fica com a mesma IA.'));
  /* leva 21 (F2): os botões das IAs por chave (.ch-prov, DeepSeek/MiMo/OpenRouter) ficam de fora: o estudo
     roda nos motores de ESTUDO_MOTORES (num chat de IA por chave ele abre no Claude, renderer/estudar.js) */
  /* leva 22 (item 4): quem o chat esconde por não ter entrado (.hidden) também fica fora deste menu; a IA do próprio chat sempre aparece */
  for (const b of Q.el.querySelectorAll('.ch-lado:not(.ch-prov):not(.hidden)')) {
    const motor = b.dataset.motor;
    const apagado = b.classList.contains('apagado');
    const it = elItem({ nome: nomeDoMotor(motor), on: motor === Q.engine, dica: apagado ? b.title : undefined }, () => trocarMotor(Q, motor));
    it.dataset.motor = motor;
    const ic = $('.mi-ic', it);
    if (ic) { ic.classList.add('mi-logo'); ic.innerHTML = svgMotor(motor); }
    if (apagado) it.classList.add('apagado');
    m.appendChild(it);
  }
}

/* ---------------- salvar no caderno ---------------- */
// os blocos ```cartoes das respostas, validados pelo InstrucaoEstudo (sem repetir a mesma pergunta)
function cartoesDasRespostas(hist) {
  const saida = [], vistos = new Set();
  if (!window.InstrucaoEstudo) return saida;
  for (const h of Array.isArray(hist) ? hist : []) {
    if (!h || h.quem === 'Você' || typeof h.texto !== 'string') continue;
    /* leva 14 auditoria (20): a cerca aceita as duas grafias (cartoes e cartões, como a tela do baralho,
       VB_CT_LINGUAS) e só fecha numa linha só de crases, como o marked: uma resposta com ``` DENTRO do
       texto de um cartão (ex. "Três crases: ```") perdia o cartão porque a cerca fechava ali. */
    for (const m of h.texto.matchAll(/```(?:cartoes|cartões)[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}`{3,}[ \t]*(?=\r?\n|$)/g)) {
      const r = window.InstrucaoEstudo.validarCartoes(m[1]);
      if (!r.ok) continue;
      for (const c of r.spec.cartoes) {
        const k = c.pergunta.toLowerCase();
        if (vistos.has(k)) continue;
        vistos.add(k); saida.push(c);
      }
    }
  }
  return saida;
}
/* A nota do caderno, pronta para o estudo:salvarNota: {titulo, conteudo}. Os trechos são os do
   estudo mais os citados nas falas da pessoa; a conversa tem a fala dela SEM o bloco da citação
   (o trecho já está em "Trechos estudados") e a resposta da IA inteira. Leva 14 (acabamento): o título
   é "chat de origem · começo do 1º trecho" (InstrucaoEstudo.tituloDaNota); a fala que tinha trecho
   citado leva o trecho como citação curta em cima da pergunta (o notaDoCaderno corta em 300 letras);
   a linha de assinatura da IA no fim da resposta sai (o notaDoCaderno tira). */
function montarNotaDoEstudo(Q) {
  const E = Q.estudo, I = window.InstrucaoEstudo;
  const hist = Array.isArray(Q.hist) ? Q.hist : [];
  const trechos = [], vistos = new Set();
  const somar = (t) => {
    const limpo = String(t || '').trim(), chave = limpo.replace(/\s+/g, ' ');
    if (!chave || vistos.has(chave)) return;
    vistos.add(chave); trechos.push(limpo);
  };
  for (const t of E.trechos || []) somar(t);
  const conversa = [];
  for (const h of hist) {
    if (!h || typeof h.texto !== 'string') continue;
    if (h.quem === 'Você') {
      const c = separarCitacao(h.texto);
      if (c) somar(c.trecho);
      conversa.push({ quem: 'Você', texto: c ? c.fala : h.texto, citacao: c ? c.trecho : '' });
    } else conversa.push({ quem: 'IA', texto: h.texto });
  }
  let ia = nomeDoMotor(Q.engine);
  try { const nome = modeloAtual(Q).nome; if (nome) ia += ' ' + nome; } catch (_) {}
  const primeiro = String((E.trechos && E.trechos[0]) || trechos[0] || '');
  const titulo = I.tituloDaNota(E.tituloOrigem, primeiro);
  const conteudo = I.notaDoCaderno({
    titulo, hoje: I.dataLocal(new Date()), origem: E.tituloOrigem || '', ia,
    trechos, conversa, cartoes: cartoesDasRespostas(hist),
  });
  return { titulo, conteudo };
}
async function salvarEstudoNoCaderno(Q) {
  const E = Q && Q.estudo;
  if (!E || E.salvando || !window.InstrucaoEstudo) return;
  E.salvando = true; pintarControlesDoEstudo(Q);
  try {
    const nota = montarNotaDoEstudo(Q);
    const r = await window.api.estudoSalvarNota(nota);
    if (panes.get(Q.id) !== Q) return;     // fechou enquanto gravava
    if (r && r.ok) avisoTemp(Q, 'Salvei no caderno: ' + (r.nome || 'a nota') + (r.aviso ? '. ' + r.aviso : ''));
    else avisoTemp(Q, (r && r.erro) || 'Não consegui salvar no caderno.', true);
  } catch (e) {
    if (panes.get(Q.id) === Q) avisoTemp(Q, 'Não consegui salvar no caderno: ' + ((e && e.message) || e), true);
  } finally {
    E.salvando = false;
    if (panes.get(Q.id) === Q) pintarControlesDoEstudo(Q);
  }
}

/* ---------------- levar pro chat ---------------- */
// a última resposta da IA vira citação na caixa do chat de origem; o pop-up minimiza e a origem fica com o foco
/* Auditoria R2 (4): para onde o "Levar pro chat" leva. A origem (o chat ou, leva 16, o estudo de onde o trecho saiu); se
   ela já fechou (o estudo pai fechado com o filho vivo), o chat raiz da árvore, se ele estiver aberto. */
function destinoDoLevar(Q) {
  const E = Q && Q.estudo;
  if (!E) return null;
  const origem = panes.get(E.origemId);
  if (origem) return origem;
  const raiz = E.raizId ? panes.get(E.raizId) : null;
  return raiz && !raiz.estudo ? raiz : null;
}
function levarEstudoParaOChat(Q) {
  const E = Q && Q.estudo;
  if (!E) return;
  const origem = destinoDoLevar(Q);
  const resposta = ultimaRespostaDoEstudo(Q);
  if (!origem || origem === Q || !resposta) return;
  /* leva 16: a origem é outro estudo (o trecho saiu do pop-up dele): ele vem para a frente (este vai para trás) e a
     resposta vira citação na caixa dele */
  if (origem.estudo) {
    mostrarEstudo(origem);
    citarTrecho(origem, resposta);
    if (resposta.length > (window.InstrucaoEstudo ? window.InstrucaoEstudo.LIMITES.trecho : ESTUDO_LEVAR_MAX)) avisoTemp(origem, 'A citação levou só o começo da resposta.');
    return;
  }
  citarTrecho(origem, resposta);
  if (resposta.length > ESTUDO_LEVAR_MAX) avisoTemp(origem, 'A citação levou só o começo da resposta (' + ESTUDO_LEVAR_MAX + ' letras).');
  minimizarEstudo(Q);
  /* leva 15 auditoria (P1-2): o irAoChat faz o foco e a caixa do chat comum e, com a origem solta numa janela
     separada, traz a janela dela para a frente (antes a filha ficava atrás e a letra digitada se perdia) */
  irAoChat(origem);
}

/* ---------------- contexto de reserva ---------------- */
/* A sessão do estudo caiu sem fio e o send monta o contexto de reserva da conversa (montarContexto).
   Sem isto a IA nova receberia só o que foi dito no pop-up e perderia o texto estudado. O contexto
   do estudo (a fonte guardada em Q.estudo) vai na frente; o marcador "Agora, o novo pedido:" fica
   UMA vez só, no fim, porque o semContexto do main corta tudo até o primeiro. */
function juntarContextoDoEstudo(P, reserva) {
  const E = P && P.estudo, I = window.InstrucaoEstudo;
  const resto = typeof reserva === 'string' ? reserva : '';
  if (!E || !I || !E.fonte) return reserva;
  const origem = panes.get(E.origemId) || null;
  const base = I.contextoDoEstudo({
    modo: 'normal', fonte: E.fonte, pergunta: E.pergunta, titulo: E.tituloOrigem, trecho: (E.trechos && E.trechos[0]) || '', origem: E.origem || undefined,
    conversa: E.conversaToda && origem ? (origem.hist || []).map((h) => ({ quem: h.quem, texto: h.texto })) : undefined,
  }).replace(/\s*Agora, o novo pedido:\s*$/, '\n\n');
  return base + resto + (resto.includes(I.FIM_CONTEXTO) ? '' : I.FIM_CONTEXTO + '\n');
}

/* ---------------- Ajustes › Geral › Estudar ---------------- */
function estudoDoCfg() {
  if (!cfg.estudo || typeof cfg.estudo !== 'object') cfg.estudo = {};
  return cfg.estudo;
}
// fora do Mac o bloco some (o celular não grava config); os valores vêm do cfg
function pintarAjustesDoEstudo() {
  const bloco = $('#estudoBloco');
  if (!bloco) return;
  if (window.SEM_ELECTRON) { bloco.classList.add('hidden'); return; }
  const e = cfg.estudo && typeof cfg.estudo === 'object' ? cfg.estudo : {};
  $('#estudoPerfil').value = typeof e.perfil === 'string' ? e.perfil.slice(0, ESTUDO_PERFIL_MAX) : '';
  $('#chkEstudoConversaToda').checked = e.conversaToda === true;
  const pasta = typeof e.pastaCaderno === 'string' ? e.pastaCaderno.trim() : '';
  if (pasta) pintarCaminho($('#estudoPasta'), pasta);
  else {   // leva 18: só o nome da pasta, como as outras ("Caderno de Estudos"); o caminho fica na dica
    const el = $('#estudoPasta'); el.textContent = ''; const b = document.createElement('bdi');
    b.textContent = (typeof nomeDaPasta === 'function' ? nomeDaPasta : estudoNomeDaPasta)(ESTUDO_PASTA_PADRAO); el.appendChild(b); el.title = 'Padrão: ' + ESTUDO_PASTA_PADRAO;
  }
  $('#btnEstudoPastaPadrao').classList.toggle('hidden', !pasta);
}
async function gravarPerfilDoEstudo() {
  clearTimeout(estudoPerfilTimer); estudoPerfilTimer = 0;
  const campo = $('#estudoPerfil');
  if (!campo) return;
  const texto = campo.value.slice(0, ESTUDO_PERFIL_MAX);
  if ((estudoDoCfg().perfil || '') === texto) return;
  estudoDoCfg().perfil = texto;
  await window.api.setConfig(cfg);
}
// os ouvintes nascem uma vez, no app.js (na carga), com a guarda de quem existe só no Mac
function ligarAjustesDoEstudo() {
  if (!$('#estudoBloco')) return;
  const campo = $('#estudoPerfil');
  campo.addEventListener('input', () => {
    clearTimeout(estudoPerfilTimer);
    estudoPerfilTimer = setTimeout(gravarPerfilDoEstudo, ESTUDO_PERFIL_ESPERA);
  });
  campo.addEventListener('blur', gravarPerfilDoEstudo);
  $('#chkEstudoConversaToda').addEventListener('change', async (e) => {
    estudoDoCfg().conversaToda = !!e.target.checked;
    await window.api.setConfig(cfg);
  });
  $('#btnEstudoPasta').addEventListener('click', async () => {
    const atual = typeof estudoDoCfg().pastaCaderno === 'string' ? estudoDoCfg().pastaCaderno : '';
    const p = await window.api.pickFolder(atual || (HOME + '/Documents'), 'Pasta do caderno de estudos');   // leva 14 (acabamento): a janela não diz mais "Pasta de trabalho deste painel"
    if (!p) return;
    estudoDoCfg().pastaCaderno = p;
    await window.api.setConfig(cfg);
    pintarAjustesDoEstudo();
  });
  $('#btnEstudoPastaPadrao').addEventListener('click', async () => {
    delete estudoDoCfg().pastaCaderno;
    await window.api.setConfig(cfg);
    pintarAjustesDoEstudo();
  });
}
