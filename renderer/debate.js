/* ===================== DEBATE ENTRE MOTORES (a tela) =====================
   Porte do Cockpit do Windows (13/10), com o visual do Mac: a janelinha do painel (.p-modal,
   a mesma da Conta e da Configuração), o segmentado .cf-seg, o interruptor .chave e as
   mensagens .msg da conversa. Nada de cor ou peça nova: só o arranjo (sheets.css, seção 12).

   O que faz: o dono escolhe um tema; Codex e Claude discutem em rodadas (uma fala de cada),
   lendo os arquivos do projeto do chat SÓ PARA LEITURA. Dá para parar, continuar com mais
   rodadas (com ou sem um recado seu), rever qualquer debate salvo e levar a conclusão para o
   campo do chat. Quem decide a leitura, guarda e corta é o main (cockpit-debate.js); aqui a
   tela só mostra e pede.

   Nada roda sem clique: abrir a janela, listar e rever debates salvos nunca chama motor.
   Não existe no celular: os canais do debate ficam fora do acesso remoto (ver main.js).
   Depende do app.js (carregado antes): $, ico, svgMotor, nomeDoMotor, MODELOS_CLAUDE,
   MODELOS_CODEX, traduzCodex, EF_PT, EF_DESC_PT, marked, fecharMenus, fecharModal, panes. */
(function () {
  'use strict';
  const DEBATEDORES = ['codex', 'claude'];
  const outroMotor = (e) => DEBATEDORES.find((x) => x !== e);
  const ROTULO = { ready: 'Pronto para começar', running: 'Em discussão', completed: 'Rodadas concluídas', interrupted: 'Interrompido', failed: 'Parou com erro' };
  /* O que vem do app.js: os const/let do topo dele NÃO viram propriedade do window (moram no
     escopo global de script, que este arquivo enxerga pelo nome). Por isso cada um é lido com
     typeof — e o node dos testes, que carrega este arquivo sozinho, não quebra. */
  const doApp = {
    nomeDoMotor: () => (typeof nomeDoMotor === 'function' ? nomeDoMotor : null),
    ico: () => (typeof ico === 'function' ? ico : null),
    svgMotor: () => (typeof svgMotor === 'function' ? svgMotor : null),
    EF_PT: () => (typeof EF_PT === 'object' && EF_PT) || {},
    EF_DESC_PT: () => (typeof EF_DESC_PT === 'object' && EF_DESC_PT) || {},
    panes: () => (typeof panes !== 'undefined' && panes instanceof Map ? panes : new Map()),
    modeloNovo: () => (typeof modeloNovo === 'function' ? modeloNovo : null),
    claude: () => (typeof MODELOS_CLAUDE !== 'undefined' && Array.isArray(MODELOS_CLAUDE) ? MODELOS_CLAUDE : []),
    codex: () => (typeof MODELOS_CODEX !== 'undefined' && Array.isArray(MODELOS_CODEX) ? MODELOS_CODEX : []),
  };

  /* ---------- peças puras (testadas em node, tests/renderer-debate.test.cjs) ---------- */
  /* o que vai junto como contexto: as últimas 30 falas do chat. "Você" vira "Usuário": o
     prompt diz "Você é Codex", e "### Você" confundia quem é quem */
  function contextoDe(P) {
    return ((P && P.hist) || []).slice(-30).map((h) => '### ' + (h.quem === 'Você' ? 'Usuário' : h.quem) + '\n' + (h.texto || '')).join('\n\n').slice(-24000);
  }
  function tamanhoTexto(n) {
    if (!n) return 'a conversa ainda está vazia';
    return n < 1000 ? '~' + n + ' caracteres' : '~' + Math.round(n / 1000).toLocaleString('pt-BR') + ' mil caracteres';
  }
  /* o Codex manda cada esforço como {id, desc}; o Claude, como texto */
  function esforcosDoModelo(modelo) {
    const brutos = modelo && Array.isArray(modelo.efforts) && modelo.efforts.length ? modelo.efforts : ['low', 'medium', 'high'];
    return brutos.map((x) => (typeof x === 'string' ? x : x && x.id)).filter(Boolean);
  }
  // padrão do debate: Alto (no Windows o "Máximo" passava minutos calado antes de cada fala)
  function esforcoEscolhido(ids, pedido, modelo) {
    if (pedido && ids.includes(pedido)) return pedido;
    if (ids.includes('high')) return 'high';
    if (modelo && ids.includes(modelo.padraoEffort)) return modelo.padraoEffort;
    return ids[0] || '';
  }
  const minSeg = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const nome = (e) => (e === 'user' ? 'Você' : (doApp.nomeDoMotor() ? doApp.nomeDoMotor()(e) : (e === 'codex' ? 'Codex' : 'Claude')));
  const ATIVIDADE = { pensando: () => 'pensando…', escrevendo: () => 'escrevendo…', lendo: (a) => 'lendo ' + (a.alvo || 'arquivo'),
    buscando: (a) => 'buscando "' + (a.alvo || '') + '"', listando: () => 'olhando os arquivos', rodando: () => 'rodando um comando de leitura' };
  function estadoDaFala(m, agora = Date.now()) {
    if (m.status === 'running') {
      const a = m.activity, f = a && ATIVIDADE[a.kind];
      return (f ? f(a) : 'começando…') + ' · ' + minSeg(agora - Date.parse(m.at));
    }
    if (m.status === 'completed') {
      const partes = [];
      if (m.durationMs) partes.push('levou ' + minSeg(m.durationMs));
      const u = m.usage || {}, tokens = u.total || ((u.entrada || 0) + (u.saida || 0));
      if (tokens) partes.push((tokens >= 1000 ? (tokens / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : tokens) + ' tokens');
      if (m.truncated) partes.push('cortada em 16 mil caracteres');
      return partes.join(' · ');
    }
    return (ROTULO[m.status] || m.status) + (m.durationMs ? ' depois de ' + minSeg(m.durationMs) : '');
  }
  function statusDoDebate(state) {
    if (state.status !== 'running') return ROTULO[state.status] || state.status;
    const falando = [...(state.messages || [])].reverse().find((m) => m.status === 'running');
    const p = state.progress;
    const rodada = p ? 'Rodada ' + Math.ceil(p.fala / 2) + ' de ' + Math.ceil(p.total / 2) : 'Em discussão';
    return rodada + (falando ? ' · ' + nome(falando.speaker) + ' respondendo' : '');
  }
  const pastaCurta = (cwd) => String(cwd || '').split('/').filter(Boolean).pop() || 'Projeto';
  /* a etiqueta do topo e o porquê dela (balão). Mesma regra do main: quem decide é ele. */
  function escopo(l, cwd) {
    if (l.leitura) return { curto: pastaCurta(cwd) + ' · só leitura', longo: 'Os dois leem os arquivos de ' + pastaCurta(cwd) + ' (só leitura, nada é alterado).' };
    if (l.semLeitura === 'remoto') return { curto: 'sem leitura · servidor', longo: 'Este chat é de um servidor. O debate roda neste ' + (typeof MAQUINA === 'string' ? MAQUINA : 'Mac') + ' e não lê os arquivos de lá: os dois discutem só com o texto.' };   // Windows (22/10/2026): MAQUINA do app.js
    if (l.semLeitura === 'ampla') return { curto: 'sem leitura · pasta sensível', longo: 'A pasta deste chat guarda chaves, senhas ou contas (pasta pessoal, raiz do disco, ~/.ssh, Chaveiro, .claude, .codex, ~/.cockpit). Aqui os dois não leem arquivos: escolha uma pasta de projeto.' };
    return { curto: 'sem leitura', longo: 'A pasta deste chat não foi encontrada: os dois discutem só com o texto.' };
  }
  /* uma rodada = uma fala de cada. As que faltam aparecem como passos apagados (até 6). */
  function passos(state) {
    const falas = (state.messages || []).filter((m) => DEBATEDORES.includes(m.speaker));
    const faltam = state.status === 'running' && state.progress ? Math.max(0, Number(state.progress.total || 0) - Number(state.progress.fala || 0)) : 0;
    return [...falas.map((m) => m.status), ...Array.from({ length: Math.min(faltam, 6) }, () => 'pending')];
  }
  /* "Conclusão do debate" que vai para o campo do chat: a última fala concluída de um motor */
  function conclusao(state) {
    const m = [...(state.messages || [])].reverse().find((x) => x.speaker !== 'user' && x.status === 'completed');
    if (!m) return '';
    return 'Conclusão do debate Codex ↔ Claude (para avaliar)' + (state.review ? ' · revisão ' + String(state.review.hash || '').slice(0, 12) : '') + ':\n' + m.text;
  }

  /* ---------- a janela ---------- */
  const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  function checar(r) { if (!r || (r.error && !r.id)) throw new Error((r && r.error) || 'O Cockpit não respondeu.'); return r; }
  const icone = (n) => (doApp.ico() ? doApp.ico()(n) : '');
  const logo = (e) => (doApp.svgMotor() ? doApp.svgMotor()(e) : '');
  const catalogo = (e) => (e === 'claude' ? doApp.claude() : doApp.codex());
  function modeloInicial(P, e, lista) {
    const outro = P.engine === e ? P : [...doApp.panes().values()].find((x) => x.engine === e && x.model);
    if (outro && outro.model && lista.some((m) => m.id === outro.model)) return outro.model;
    if (doApp.modeloNovo()) { const m = doApp.modeloNovo()(e); if (m && lista.some((x) => x.id === m)) return m; }
    return ((lista.find((m) => m.padrao) || lista[0]) || {}).id || '';
  }
  function preencherModelos(sel, lista, valor) {
    sel.replaceChildren(...lista.filter((m) => m.id).map((m) => { const o = el('option', '', m.nome || m.id); o.value = m.id; return o; }));
    if (valor && ![...sel.options].some((o) => o.value === valor)) { const o = el('option', '', valor); o.value = valor; sel.prepend(o); }
    if (valor) sel.value = valor;
  }
  function preencherEsforco(sel, modelo, pedido) {
    const ids = esforcosDoModelo(modelo), EF = doApp.EF_PT(), DESC = doApp.EF_DESC_PT();
    sel.replaceChildren(...ids.map((id) => { const o = el('option', '', EF[id] || id); o.value = id; o.title = DESC[id] || ''; return o; }));
    sel.value = esforcoEscolhido(ids, pedido, modelo);
  }

  let atual = null;   // a janela aberta agora: { P, cx, render, state, ... }

  function fechar(P) { if (typeof fecharModal === 'function') fecharModal(P); }
  const aberta = (ui) => !!(ui && atual === ui && ui.cx.isConnected && ui.cx.classList.contains('cx-debate')
    && !ui.modal.classList.contains('hidden'));

  async function abrir(P, opcoes = {}) {
    if (!P || P.morto || window.SEM_ELECTRON || !window.api || !window.api.debateStart) return;
    if (typeof fecharMenus === 'function') fecharMenus();
    const modal = P.el.querySelector('.p-modal'), cx = modal && modal.querySelector('.modal-cx');
    if (!modal || !cx) return;
    modal.classList.remove('hidden', 'como-menu');
    modal.dataset.codexSurface = '';
    cx.className = 'modal-cx cx-debate';
    modal.onclick = (e) => { if (e.target === modal) fechar(P); };
    cx.onclick = (e) => e.stopPropagation();
    const ui = { P, modal, cx, cards: new Map(), state: null, iniciando: false, carregando: false };
    atual = ui;

    /* topo: título, a etiqueta do que eles leem e o × */
    const topo = el('div', 'mo-top');
    const tit = el('span', 'mo-tit', 'Debater com Codex e Claude');
    tit.title = 'Os dois discutem o tema em rodadas e respondem um ao outro. Nada roda até você clicar em Iniciar.';
    const etiqueta = el('span', 'db-escopo', '…');
    const x = el('button', 'mo-x'); x.type = 'button'; x.title = 'Fechar (o debate continua rodando)'; x.setAttribute('aria-label', 'Fechar');
    x.innerHTML = icone('x'); x.onclick = () => fechar(P);
    topo.append(tit, el('span', 'mo-gap'), etiqueta, x);
    cx.replaceChildren(topo, el('div', 'mo-carregando', 'Conferindo a pasta deste chat…'));

    let leitura = { leitura: false, semLeitura: 'pasta' };
    try { const r = await window.api.debateLeitura({ cwd: P.cwd }); if (r && !r.error) leitura = r; } catch {}
    if (!aberta(ui)) return;
    const pintarEscopo = (l, cwd) => { const e = escopo(l, cwd); etiqueta.textContent = e.curto; etiqueta.title = e.longo; etiqueta.classList.toggle('aviso', !l.leitura); };
    pintarEscopo(leitura, P.cwd);
    const remoto = leitura.semLeitura === 'remoto';

    const corpo = el('div', 'db-corpo');
    /* ---- 1) preparar ---- */
    const preparo = el('section', 'db-preparo');
    preparo.append(el('p', 'mo-sub', leitura.leitura
      ? 'Os dois leem o projeto deste chat (só leitura), discutem e respondem um ao outro.'
      : 'Os dois discutem o tema e respondem um ao outro, só com o texto.'));
    const tema = el('textarea', 'db-tema'); tema.rows = 3; tema.maxLength = 8000;
    tema.placeholder = 'Ex.: qual é a melhor forma de organizar o cache deste projeto?';
    tema.setAttribute('aria-label', 'Tema do debate');
    tema.value = opcoes.review ? 'Revisem as alterações de código. Discutam problemas concretos e proponham correções.' : ((P.el.querySelector('.p-input') || {}).value || '');
    preparo.append(el('div', 'mo-sec', 'Tema'), tema);

    // cartões NA ORDEM DA FALA: à esquerda quem começa
    const grade = el('div', 'db-motores');
    const cartoes = {}, escolhas = {};
    for (const e of DEBATEDORES) {
      const cartao = el('div', 'db-motor'); cartao.dataset.motor = e;
      const cab = el('div', 'db-motor-cab');
      const lg = el('span', 'mo-logo'); lg.dataset.motor = e; lg.innerHTML = logo(e);
      const selo = el('span', 'db-selo');
      cab.append(lg, el('strong', '', nome(e)), selo);
      const form = el('div', 'mo-form');
      const modelo = el('select'); modelo.setAttribute('aria-label', 'Modelo do ' + nome(e));
      const esforco = el('select'); esforco.setAttribute('aria-label', 'Esforço do ' + nome(e));
      form.append(modelo, esforco);
      cartao.append(cab, form);
      cartoes[e] = { cartao, selo }; escolhas[e] = { modelo, esforco };
      const sync = () => preencherEsforco(esforco, catalogo(e).find((m) => m.id === modelo.value), esforco.value || 'high');
      modelo.addEventListener('change', () => { sync(); pintarCredito(); });
      const montar = () => { preencherModelos(modelo, catalogo(e), modeloInicial(P, e, catalogo(e))); modelo.disabled = false; esforco.disabled = false; sync(); };
      if (catalogo(e).length) montar();
      else {
        // a lista do Codex vem do próprio Codex; se ainda não chegou, pede agora (só leitura)
        modelo.replaceChildren(el('option', '', 'carregando modelos…')); modelo.disabled = true; esforco.disabled = true;
        ui.carregandoCodex = (async () => {
          try {
            const ms = await window.api.codexModels();
            // o mesmo que o app.js faz quando a lista chega (MODELOS_CODEX é o let dele)
            if (Array.isArray(ms) && ms.length && typeof traduzCodex === 'function' && typeof MODELOS_CODEX !== 'undefined') MODELOS_CODEX = traduzCodex(ms);
          } catch {}
          if (!aberta(ui)) return;
          if (catalogo(e).length) montar();
          else { modelo.replaceChildren(el('option', '', 'não consegui ler os modelos')); erro('Não consegui ler a lista de modelos do ' + nome(e) + '. Confira se ele está instalado e com a conta conectada.'); }
        })();
      }
    }
    const ordem = [DEBATEDORES.includes(P.engine) ? P.engine : 'codex']; ordem.push(outroMotor(ordem[0]));
    const inverter = el('button', 'rd-bt-icone db-inverter'); inverter.type = 'button';
    inverter.title = 'Trocar quem começa'; inverter.setAttribute('aria-label', 'Trocar quem começa');
    inverter.innerHTML = icone('arrow-left-right');
    inverter.onclick = () => { ordem.reverse(); pintarOrdem(); };
    function pintarOrdem() {
      grade.replaceChildren(cartoes[ordem[0]].cartao, inverter, cartoes[ordem[1]].cartao);
      cartoes[ordem[0]].selo.textContent = 'propõe · começa'; cartoes[ordem[1]].selo.textContent = 'contesta';
    }
    pintarOrdem();
    preparo.append(el('div', 'mo-sec', 'Participantes'), grade);

    // rodadas 1 · 2 · 3 (o segmentado da Configuração)
    let rodadas = 2;
    const seg = el('div', 'cf-seg db-rodadas'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Rodadas');
    const dicaRodadas = el('div', 'mo-sec-d');
    const botoesRodada = [1, 2, 3].map((n) => {
      const b = el('button', '', n === 1 ? '1 rodada' : n + ' rodadas'); b.type = 'button'; b.dataset.n = String(n); b.setAttribute('role', 'radio');
      b.onclick = () => { rodadas = n; pintarRodadas(); }; return b;
    });
    function pintarRodadas() {
      for (const b of botoesRodada) { const on = Number(b.dataset.n) === rodadas; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); }
      dicaRodadas.textContent = rodadas * 2 + ' falas, uma de cada, alternando. A última fecha com consenso, divergências e próximos passos.';
    }
    seg.append(...botoesRodada); pintarRodadas();
    preparo.append(el('div', 'mo-sec', 'Rodadas'), seg, dicaRodadas);

    // opções: o interruptor dos Ajustes (.chave)
    const contexto = contextoDe(P);
    const chave = (texto, ligado) => { const l = el('label', 'chave'); const i = el('input'); i.type = 'checkbox'; i.checked = ligado; l.append(i, el('span', '', texto)); return { l, i }; };
    const incluir = chave('Levar o texto recente desta conversa (' + tamanhoTexto(contexto.length) + ')', !!contexto);
    const revisar = chave('Incluir as alterações atuais do Git para revisão', !!opcoes.review && !remoto);
    revisar.l.hidden = remoto;
    const credito = chave('Autorizo usar os créditos que o Fable pode consumir', false);
    const opcoesBox = el('div', 'db-opcoes'); opcoesBox.append(incluir.l, revisar.l, credito.l);
    preparo.append(el('div', 'mo-sec', 'Opções'), opcoesBox);
    function pintarCredito() { credito.l.hidden = !Object.values(escolhas).some((c) => /fable/i.test(c.modelo.value)); }
    pintarCredito();
    preparo.append(el('p', 'mo-sec-d db-limites', 'Cada fala tem até ' + (leitura.leitura ? '15' : '10') + ' min e até 16 mil caracteres (o que passar é cortado e marcado). Usa o limite das contas dos dois. Ninguém altera arquivos.'));

    /* ---- 2) a conversa ---- */
    const conversa = el('section', 'db-conversa'); conversa.hidden = true;
    const linhaStatus = el('div', 'db-status'); linhaStatus.setAttribute('aria-live', 'polite');
    const anel = el('span', 'rd-anel'); anel.setAttribute('aria-hidden', 'true');
    const statusTxt = el('span', 'db-status-txt');
    const trilha = el('span', 'db-passos'); trilha.setAttribute('role', 'img');
    linhaStatus.append(anel, statusTxt, el('span', 'mo-gap'), trilha);
    const tituloTema = el('p', 'db-tema-lido');
    const falas = el('div', 'db-falas'); falas.setAttribute('aria-label', 'Conversa entre Codex e Claude');
    const recado = el('textarea', 'db-recado'); recado.rows = 2; recado.maxLength = 8000;
    recado.placeholder = 'Um recado para os dois antes de continuar (opcional)…'; recado.setAttribute('aria-label', 'Seu recado');
    conversa.append(linhaStatus, tituloTema, falas, recado);

    const alerta = el('p', 'mo-erro'); alerta.setAttribute('role', 'alert'); alerta.hidden = true;
    const nota = el('p', 'mo-sec-d db-nota'); nota.hidden = true;
    corpo.append(preparo, conversa, alerta, nota);
    function erro(msg) { alerta.textContent = String((msg && msg.message) || msg || ''); alerta.hidden = !alerta.textContent; }

    /* ---- rodapé ---- */
    const rodape = el('div', 'mo-rodape');
    const salvosBox = el('span', 'mo-form db-salvos');
    const salvos = el('select'); salvos.setAttribute('aria-label', 'Debates salvos');
    salvos.append(Object.assign(el('option', '', 'Debates salvos…'), { value: '' }));
    salvosBox.append(salvos);
    const bt = (txt, cls) => { const b = el('button', 'mo-btn' + (cls ? ' ' + cls : ''), txt); b.type = 'button'; return b; };
    const btIniciar = bt('Iniciar debate', 'destaque'), btParar = bt('Parar', 'perigo'), btContinuar = bt('Continuar', 'destaque');
    const btLevar = bt('Levar conclusão ao chat'), btNovo = bt('Novo debate'), btConferir = bt('Conferir o código');
    btConferir.title = 'Confere se o código continua igual ao que foi revisado';
    for (const b of [btParar, btContinuar, btLevar, btNovo, btConferir]) b.hidden = true;
    rodape.append(salvosBox, btParar, btConferir, btNovo, btLevar, btContinuar, btIniciar);
    cx.replaceChildren(topo, corpo, rodape);

    /* ---- pintar o estado que vem do main ---- */
    function pintarFala(m, numero) {
      let c = ui.cards.get(m.id);
      if (!c) {
        const user = m.speaker === 'user';
        const d = el('article', 'msg ' + (user ? 'user' : 'bot')); d.dataset.motor = m.speaker;
        const role = el('div', 'msg-role');
        if (!user) { const av = el('span', 'av'); av.innerHTML = logo(m.speaker); role.append(av); }
        role.append(document.createTextNode(nome(m.speaker)));
        if (!user) {
          const EF = doApp.EF_PT();
          const doCatalogo = catalogo(m.speaker).find((x) => x.id === m.model);
          const meta = [(doCatalogo && doCatalogo.nome) || m.model, m.effort ? 'esforço ' + String(EF[m.effort] || m.effort).toLowerCase() : '', 'rodada ' + Math.ceil(numero / 2)].filter(Boolean).join(' · ');
          role.append(el('span', 'db-meta', meta));
        }
        const corpoMsg = el('div', 'msg-body'), leu = el('p', 'db-leu'), aviso = el('p', 'db-aviso'), estado = el('p', 'db-estado');
        d.append(role, corpoMsg, leu, aviso, estado);
        c = { d, corpoMsg, leu, aviso, estado, texto: null };
        ui.cards.set(m.id, c); falas.append(d);
      }
      c.m = m;
      if (c.texto !== m.text) {
        c.texto = m.text;
        if (m.speaker === 'user') c.corpoMsg.textContent = m.text;
        else {
          // o markdown do app (marked com o renderizador seguro do app.js): o mesmo das respostas do chat
          if (typeof marked !== 'undefined') { try { c.corpoMsg.innerHTML = marked.parse(m.text || '…'); } catch { c.corpoMsg.textContent = m.text || ''; } }
          else c.corpoMsg.textContent = m.text || '…';
        }
      }
      // leva 13: gráfico/diagrama só desenha com a fala pronta (enquanto escreve fica o "desenhando…")
      if (m.speaker !== 'user' && m.status !== 'running' && typeof desenharVisuais === 'function') { try { desenharVisuais(c.corpoMsg); } catch {} }
      c.leu.hidden = !(m.reads && m.reads.length); if (!c.leu.hidden) c.leu.textContent = 'Leu: ' + m.reads.join(', ');
      c.aviso.hidden = !m.aviso; c.aviso.textContent = m.aviso || '';
      c.estado.textContent = m.speaker === 'user' ? '' : estadoDaFala(m);
      c.estado.hidden = !c.estado.textContent;
    }
    function render(state) {
      if (!aberta(ui)) return;
      ui.state = state;
      // debate de OUTRO chat aberto pela lista não troca o deste
      if (state.paneId === P.id) { P.debateId = state.id; P.debateRodando = state.status === 'running'; }
      const rodando = state.status === 'running';
      preparo.hidden = true; conversa.hidden = false; cx.classList.add('db-com-conversa');
      pintarEscopo(state, state.cwd);
      anel.hidden = !rodando;
      statusTxt.textContent = statusDoDebate(state);
      const ps = passos(state);
      trilha.replaceChildren(...ps.map((s, i) => { const p = el('span', 'db-passo ' + s); p.title = 'Fala ' + (i + 1) + ': ' + (s === 'pending' ? 'aguardando' : ROTULO[s] || s); return p; }));
      trilha.setAttribute('aria-label', ps.filter((s) => s === 'completed').length + ' de ' + ps.length + ' falas concluídas');
      tituloTema.textContent = state.topic || '';
      btIniciar.hidden = true; btParar.hidden = !rodando; btContinuar.hidden = rodando; btNovo.hidden = rodando;
      salvosBox.hidden = rodando; recado.hidden = rodando; btConferir.hidden = !state.review || rodando;
      btContinuar.textContent = 'Continuar · ' + state.rounds + (state.rounds === 1 ? ' rodada' : ' rodadas');
      btLevar.hidden = rodando || !conclusao(state);
      if (state.error) erro(state.error); else if (rodando) erro('');
      if (state.saveError && !ui.avisouGravacao) { ui.avisouGravacao = true; nota.textContent = state.saveError; nota.hidden = false; }
      const perto = falas.scrollHeight - falas.scrollTop - falas.clientHeight < 100;
      let n = 0;
      for (const m of state.messages || []) { if (DEBATEDORES.includes(m.speaker)) n++; pintarFala(m, n); }
      if (perto) falas.scrollTop = falas.scrollHeight;
    }
    ui.render = render;
    // relógio da fala em andamento ("pensando… 0:42"); para sozinho quando a janela fecha
    const relogio = setInterval(() => {
      if (!aberta(ui)) { clearInterval(relogio); return; }
      for (const c of ui.cards.values()) if (c.m && c.m.status === 'running') c.estado.textContent = estadoDaFala(c.m);
    }, 1000);

    function guardarNaLista(state) {
      if (!state || !state.id || [...salvos.options].some((o) => o.value === state.id)) return;
      const o = el('option', '', String(state.topic || '').slice(0, 80) + ' · ' + (ROTULO[state.status] || state.status)); o.value = state.id;
      salvos.options[0].after(o);
    }

    btIniciar.onclick = async () => {
      if (ui.iniciando || ui.carregando) return;
      ui.iniciando = true; btIniciar.disabled = true; erro('');
      try {
        if (!tema.value.trim()) throw new Error('Escreva o tema para os dois discutirem.');
        if (ui.carregandoCodex) await ui.carregandoCodex;
        if (!aberta(ui)) return;
        const revisao = revisar.i.checked && !remoto ? checar(await window.api.debateReview({ cwd: P.cwd })) : null;
        if (!aberta(ui)) return;
        const state = checar(await window.api.debateStart({ paneId: P.id, cwd: P.cwd, remoto, topic: tema.value.trim(), context: incluir.i.checked ? contexto : '',
          rounds: rodadas, first: ordem[0], paidApproved: credito.i.checked, review: revisao,
          models: Object.fromEntries(Object.entries(escolhas).map(([e, c]) => [e, { model: c.modelo.value, effort: c.esforco.value }])) }));
        render(state); guardarNaLista(state);
        // arquivos novos fora do Git: informação, não erro
        if (revisao && revisao.note) { nota.textContent = revisao.note; nota.hidden = false; }
      } catch (e) { erro(e); } finally { ui.iniciando = false; btIniciar.disabled = false; }
    };
    btParar.onclick = async () => {
      try { btParar.disabled = true; render(checar(await window.api.debateStop(ui.state.id))); } catch (e) { erro(e); } finally { btParar.disabled = false; }
    };
    btContinuar.onclick = async () => {
      if (ui.carregando) return;
      try {
        btContinuar.disabled = true; erro('');
        const s = checar(await window.api.debateContinue({ id: ui.state.id, message: recado.value, rounds: ui.state.rounds }));
        recado.value = ''; render(s);
      } catch (e) { erro(e); } finally { btContinuar.disabled = false; }
    };
    btLevar.onclick = async () => {
      if (ui.carregando || !ui.state || ui.state.status === 'running') return;
      if (ui.state.review) {
        try {
          const r = checar(await window.api.debateReview({ cwd: ui.state.review.cwd }));
          if (r.hash !== ui.state.review.hash) throw new Error('O código mudou. Comece uma revisão nova antes de usar esta conclusão.');
        } catch (e) { erro(e); return; }
      }
      const texto = conclusao(ui.state); const campo = P.el.querySelector('.p-input');
      if (!texto || !campo) return;
      campo.value = (campo.value ? campo.value + '\n\n' : '') + texto;
      campo.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof savePanes === 'function') savePanes();
      fechar(P); campo.focus();
    };
    btNovo.onclick = () => { P.debateId = null; abrir(P); };
    btConferir.onclick = async () => {
      try {
        const r = await window.api.debateReview({ cwd: ui.state.review.cwd });
        if (r.error) throw new Error('Não consegui conferir esta revisão: ' + r.error);
        statusTxt.textContent = r.hash === ui.state.review.hash ? 'O código continua igual ao revisado.' : 'O código mudou: esta revisão ficou velha. Comece outra.';
      } catch (e) { erro(e); }
    };
    let geracao = 0;
    async function carregarSalvo(id) {
      const minha = ++geracao;
      ui.carregando = !!id;
      for (const b of [btIniciar, btContinuar, btLevar, btConferir, btNovo]) b.disabled = !!id;
      if (!id) return;
      try {
        const r = await window.api.debateGet(id);
        if (!aberta(ui) || minha !== geracao || salvos.value !== id) return;
        const state = checar(r);
        if (state.id !== id) throw new Error('A resposta não é do debate escolhido. Tente de novo.');
        falas.replaceChildren(); ui.cards.clear(); render(state);
      } catch (e) { if (aberta(ui) && minha === geracao) erro(e); }
      finally {
        if (minha === geracao) { ui.carregando = false; for (const b of [btIniciar, btContinuar, btLevar, btConferir, btNovo]) b.disabled = false; }
      }
    }
    salvos.onchange = () => carregarSalvo(salvos.value);
    // Esc dentro de um campo fecha a janela e NÃO sobe: lá em cima ele pararia a IA do chat
    for (const campo of [tema, recado]) campo.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(P); } });

    const anterior = P.debateId;
    try {
      const lista = checar(await window.api.debateList());
      if (!aberta(ui)) return;
      for (const item of Array.isArray(lista) ? lista : []) {
        const o = el('option', '', String(item.topic || '').slice(0, 80) + ' · ' + (ROTULO[item.status] || item.status)); o.value = item.id; salvos.append(o);
      }
      // o debate deste chat volta aberto (rodando ou não), menos quando se pediu revisão nova
      if (anterior && !opcoes.review && !ui.state && !ui.iniciando && [...salvos.options].some((o) => o.value === anterior)) { salvos.value = anterior; await carregarSalvo(anterior); }
    } catch (e) { if (aberta(ui)) erro(e); }
    if (aberta(ui) && !ui.state) tema.focus();
  }

  /* o main avisa cada mudança do debate (texto chegando, fala concluída...): pinta a janela
     aberta se for o debate dela, e lembra no chat dono qual é o debate dele */
  function aoEvento(state) {
    if (!state || !state.id) return;
    if (atual && aberta(atual) && !atual.carregando && ((atual.state && atual.state.id === state.id) || (atual.iniciando && state.paneId === atual.P.id))) atual.render(state);
    const P = doApp.panes().get(state.paneId);
    // o item "Debater" do menu / mostra "em andamento" enquanto o debate deste chat roda
    if (P) { P.debateId = state.id; P.debateRodando = state.status === 'running'; }
  }
  if (typeof window !== 'undefined' && window.api && typeof window.api.onDebateEvent === 'function') window.api.onDebateEvent(aoEvento);

  /* chat fechado: o debate dele para junto (antes seguia gastando, sem tela pra mostrar) */
  function aoFecharPainel(P) {
    if (P && P.debateId && window.api && window.api.debateStop) { try { Promise.resolve(window.api.debateStop(P.debateId)).catch(() => {}); } catch {} }
  }

  const pecas = { contextoDe, tamanhoTexto, esforcosDoModelo, esforcoEscolhido, estadoDaFala, statusDoDebate, escopo, passos, conclusao, minSeg };
  if (typeof window !== 'undefined') window.CockpitDebate = { abrir, aoFecharPainel, aoEvento, pecas };
  if (typeof module !== 'undefined' && module.exports) module.exports = pecas;
})();
