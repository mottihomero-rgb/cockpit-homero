/* Só o telefone: instalação, teclado, rascunhos e atualização do histórico do Mac.
   Não grava o config do desktop e não liga nenhum motor para ler uma conversa. */
(function () {
  if (!window.SEM_ELECTRON) return;
  let pronto = false, atualizando = false;
  let reabrindo = false;
  let relogio = 0;
  const selos = new WeakMap();
  const chaveRascunhos = 'cockpit:rascunhos';
  const chaveConversa = 'cockpit:ultima-conversa';
  /* Guardar em localStorage, e não em sessionStorage: o iPhone joga a gaveta de sessão fora
     quando o app fecha ou quando o iOS o descarta da memória (acontece direto com app na Tela
     de Início), e o texto que ele estava escrevendo sumia. Junto vai o carimbo da hora, pra
     rascunho de ontem não ressuscitar amanhã. */
  const VALIDADE = 24 * 60 * 60 * 1000;   // passou de um dia, não volta mais
  const TETO = 512 * 1024;                // meio mega: a gaveta do navegador é pequena
  const sessao = P => P.sessaoId || P.resumeId || '';

  /* Só no Cockpit da Equipe (03/12): no telefone o Enter só pula linha; quem manda é o botão
     de enviar. Escuta na captura, antes do keydown do campo (app.js), e só segura a tecla:
     sem preventDefault, o próprio teclado põe a linha nova. Teclado de computador segue igual. */
  const noTelefone = () => document.documentElement.classList.contains('ck-equipe') && (matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0 || /Android|iPhone|iPad/i.test(navigator.userAgent));
  const campoDeTexto = t => !!(t && t.matches && t.matches('textarea') && !t.closest('.term-wrap, .xterm'));
  window.addEventListener('keydown', e => {
    if (e.key === 'Enter' && noTelefone() && campoDeTexto(e.target)) e.stopImmediatePropagation();
  }, true);
  // a tecla do teclado mostra a seta de pular linha, e não a de enviar
  document.addEventListener('focusin', e => {
    if (noTelefone() && campoDeTexto(e.target)) e.target.setAttribute('enterkeyhint', 'enter');
  });

  const vv = window.visualViewport;
  let remedida = 0;

  /* Quanto do app o iPhone mostra de verdade AGORA. Com o teclado aberto a janela visível
     encolhe (height) e às vezes ainda desce um pouco (offsetTop): somando os dois, o fim do
     app cai exatamente em cima do teclado, nunca por baixo dele. */
  function medida() { return vv ? Math.round(vv.height + vv.offsetTop) : innerHeight; }

  function altura() {
    /* Ele deu zoom com os dedos: não mexer na tela enquanto isso. A folga de 5% existe porque
       o iOS dá um micro-zoom sozinho no campo em foco — exigir zoom exato (scale !== 1)
       congelava a altura bem na hora em que o teclado abria. */
    if (vv && vv.scale > 1.05) return;
    document.documentElement.style.setProperty('--altura-app', medida() + 'px');
    /* O iOS rola a página inteira para revelar o campo em foco. Como o app encolheu no mesmo
       instante, essa rolagem sobra e leva a barra de escrever para cima do relógio. Voltar ao
       topo devolve a barra para o rodapé, colada no teclado. */
    if (window.scrollY || window.pageYOffset) window.scrollTo(0, 0);
  }

  /* Mede agora e mede DE NOVO quando a animação do teclado termina (~350ms). Sem a segunda
     medida a altura fica gravada no meio do movimento e sobra uma faixa preta morta no
     rodapé. Serve também para girar o aparelho, que o iPhone só acerta no fim do giro. */
  function alturaDeNovo() { altura(); clearTimeout(remedida); remedida = setTimeout(altura, 350); }

  altura();
  vv?.addEventListener('resize', alturaDeNovo);
  vv?.addEventListener('scroll', altura);          // a rolagem do iOS avisa aqui, não no resize
  window.addEventListener('resize', alturaDeNovo);
  window.addEventListener('orientationchange', alturaDeNovo);
  window.addEventListener('pageshow', alturaDeNovo);
  document.addEventListener('focusin', alturaDeNovo);   // tocou no campo: o teclado vem aí
  // voltou do WhatsApp ou de outra aba: o iPhone às vezes devolve a tela com a medida velha
  document.addEventListener('visibilitychange', () => { if (!document.hidden) alturaDeNovo(); });

  function mostrarConversa() {
    requestAnimationFrame(() => {
      if (!focusPane || !matchMedia('(max-width: 820px), (pointer: coarse) and (max-width: 1100px)').matches) return;
      const corpo = abaDe(focusPane)?.corpoEl;
      if (!corpo) return;
      // 16/11: o chat fica no meio (aparece um pouquinho dos dois vizinhos, movimento.css)
      const deslocamento = focusPane.el.getBoundingClientRect().left - corpo.getBoundingClientRect().left
        - (corpo.clientWidth - focusPane.el.offsetWidth) / 2;
      corpo.scrollTo({ left: corpo.scrollLeft + deslocamento, behavior: 'instant' });
      if (pronto && !reabrindo) guardarConversa();
    });
  }
  window.addEventListener('cockpit:foco', mostrarConversa);

  /* Pergunta aberta no telefone: o plano fica numa linha só (celular.css). Tocar abre e fecha só
     aqui; o toque só segue adiante (para o plano, ou para o Mac) quando a lista não está desenhada.
     Na janela, e não no document: tem de rodar antes do repasse do espelho.js. */
  window.addEventListener('click', (e) => {
    const cab = e.target.closest && e.target.closest('.pl-cab');
    const pane = cab && cab.closest('.pane');
    if (!pane || !pane.querySelector(':scope > .pane-perguntas')
      || !matchMedia('(max-width: 820px), (pointer: coarse) and (max-width: 1100px)').matches) return;
    const abrir = !pane.classList.contains('plano-aqui');
    pane.classList.toggle('plano-aqui', abrir);
    if (!abrir || cab.getAttribute('aria-expanded') === 'true') { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  function guardarConversa() {
    if (!pronto || reabrindo || !focusPane) return;
    const P = focusPane;
    try {
      if (sessao(P)) localStorage.setItem(chaveConversa, JSON.stringify({
        id: sessao(P), engine: P.engine, cwd: P.cwd, file: P.sessaoFile || '', title: P.titulo || '', remoto: NA_VPS(P.cwd),
        em: Date.now(),
      }));
      else localStorage.removeItem(chaveConversa);
    } catch {}
  }

  /* ---- envio que ainda nao teve resposta (22/12) ----
     Sem conexao a mensagem sai da caixa e espera. Se a pagina recarregar antes da confirmacao,
     ela nao pode sumir: fica guardada aqui com o numero do pedido, e na abertura seguinte a gente
     pergunta ao Mac se aquele numero ja foi feito antes de devolver para a caixa. */
  const chavePendentes = 'cockpit:pendentes';
  function lerPendentes() {
    try {
      const l = JSON.parse(localStorage.getItem(chavePendentes) || '[]');
      return l.filter(x => x && x.vez && typeof x.texto === 'string' && Date.now() - (Number(x.em) || 0) < VALIDADE);
    } catch { return []; }
  }
  function gravarPendentes(l) {
    try {
      if (l.length) localStorage.setItem(chavePendentes, JSON.stringify(l));
      else localStorage.removeItem(chavePendentes);
    } catch {}
  }
  const herdados = lerPendentes();   // os de antes desta abertura
  window.Pendentes = {
    anotar(P, texto, anexos) {
      const vez = window.CANO.novaVez();
      gravarPendentes([...lerPendentes(), { vez, texto: String(texto || ''), anexos: (anexos || []).map(({ mini, ...r }) => r),
        engine: P.engine, cwd: P.cwd, sessao: sessao(P), mac: P.espelho || '', indice: [...panes.values()].indexOf(P), em: Date.now() }]);
      return { vez, fim: () => gravarPendentes(lerPendentes().filter(x => x.vez !== vez)) };
    },
  };
  // saiu daqui: anota para qual servidor foi (se ele reiniciar, nao da para saber se fez)
  window.addEventListener('cockpit:saiu', e => {
    const l = lerPendentes(), x = l.find(i => i.vez === e.detail.vez);
    if (x) { x.inst = e.detail.instancia; gravarPendentes(l); }
  });
  // a mensagem que ainda nao saiu fica na conversa com o relogio (so aparece sem conexao)
  const RELOGIO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.5"/></svg>';
  window.marcarEsperandoConexao = (bolha) => {
    if (!bolha?.appendChild || bolha.querySelector('.ck-vai')) return;
    const d = document.createElement('div'); d.className = 'ck-vai';
    d.innerHTML = RELOGIO + '<span>Vai quando a conexão voltar</span>';
    bolha.appendChild(d);
  };
  // com conexão, mas o Mac ocupado: o mesmo relógio, com "Enviando"
  window.marcarEnviando = (bolha) => {
    window.marcarEsperandoConexao(bolha);
    const d = bolha.querySelector('.ck-vai'); if (!d || d.querySelector('.ck-indo')) return;
    const s = document.createElement('span'); s.className = 'ck-indo'; s.textContent = 'Enviando'; d.appendChild(s);
  };
  function painelDe(item, usados) {
    const todos = [...panes.values()], livre = p => !usados?.has(p) && item.engine === p.engine && item.cwd === p.cwd;
    return todos.find(p => livre(p) && item.mac && p.espelho === item.mac && (!item.sessao || !sessao(p) || sessao(p) === item.sessao))
      || todos.find((p, indice) => livre(p) && (item.sessao ? item.sessao === sessao(p) : !sessao(p) && item.indice === indice));
  }
  async function reporPendentes() {
    for (const item of herdados) {
      let r;
      try { r = await window.CANO.feito(item.vez); } catch { continue; }   // sem resposta: fica guardado para a proxima
      const res = r?.resposta;
      const falhou = r?.feito && (r.erro || res === false || !!res && (res.error || res.ok === false));
      if (!r?.feito || falhou) {
        let P = painelDe(item);
        if (!P && item.sessao && !window.ESPELHO) {
          await openSession({ id: item.sessao, engine: item.engine, cwd: item.cwd, file: '', remoto: NA_VPS(item.cwd) });
          P = painelDe(item);
        }
        if (!P) { P = newPane({ engine: item.engine, cwd: item.cwd, aba: abaDoCaminho(item.cwd, true) }); if (P && item.sessao) P.resumeId = item.sessao; }
        const campo = P?.el.querySelector('.p-input');
        if (!campo) continue;
        if (item.texto && !campo.value.includes(item.texto)) {
          campo.value = [item.texto, campo.value].filter(Boolean).join('\n\n');
          campo.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (item.anexos?.length) await anexar(P, item.anexos).catch(() => {});
        // tinha saido para um servidor que ja nao e o mesmo: pode ter sido feito
        if (!r?.feito && item.inst && item.inst !== window.CANO.instancia()) avisoTemp(P, 'Confira a conversa antes de mandar de novo.', true);
      }
      gravarPendentes(lerPendentes().filter(x => x.vez !== item.vez));
    }
    guardarRascunhos();
  }

  /* 22/12: no espelho o texto da caixa vem do Mac, mas o anexo ainda nao mandado so existe aqui:
     ele volta para o chat espelhado da mesma conversa quando o iPhone fecha o app. */
  let orfaos = [];
  async function reporAnexosDoEspelho() {
    let itens = [];
    try { itens = JSON.parse(localStorage.getItem(chaveRascunhos) || '[]'); } catch {}
    const usados = new Set();
    for (const item of Array.isArray(itens) ? itens : []) {
      if (!item?.anexos?.length || Date.now() - (Number(item.em) || 0) >= VALIDADE) continue;
      const P = painelDe(item, usados);
      if (!P) { orfaos.push({ ...item, texto: '' }); continue; }   // o chat nao esta aberto agora: segue guardado
      usados.add(P);
      await anexar(P, item.anexos).catch(() => {});
    }
  }
  window.addEventListener('cockpit:espelho-pronto', async () => {
    try { await reporAnexosDoEspelho(); } catch {} finally { reabrindo = false; }
    reporPendentes().catch(() => {});
  }, { once: true });

  function guardarRascunhos() {
    clearTimeout(relogio);
    if (!pronto || reabrindo || window.ckSaindo) return;   // ckSaindo (time): entrou outra pessoa neste navegador
    guardarConversa();
    const agora = Date.now();
    const itens = [...panes.values()].map((P, indice) => ({
      engine: P.engine, cwd: P.cwd, sessao: sessao(P), file: P.sessaoFile || '', indice,
      texto: P.el.querySelector('.p-input')?.value || '',
      // o anexo vai SEM a miniatura: ela é a imagem inteira em base64 e sozinha entope a gaveta
      anexos: (P.anexos || []).map(({ mini, ...resto }) => resto),
      mac: P.espelho || '',
      em: agora,
    })).filter(x => x.texto || x.anexos.length);
    itens.push(...orfaos.filter(o => agora - (Number(o.em) || 0) < VALIDADE));
    // se mesmo assim não couber, o que cai é o rascunho dos outros painéis; o do foco fica
    const noFoco = focusPane ? [...panes.values()].indexOf(focusPane) : -1;
    itens.sort((a, b) => (b.indice === noFoco) - (a.indice === noFoco));
    while (itens.length > 1 && JSON.stringify(itens).length > TETO) itens.pop();
    try {
      if (itens.length) localStorage.setItem(chaveRascunhos, JSON.stringify(itens));
      else localStorage.removeItem(chaveRascunhos);   // nada escrito: não deixa lixo guardado
    } catch {}
  }
  async function reporRascunhos() {
    let itens = [];
    try { itens = JSON.parse(localStorage.getItem(chaveRascunhos) || '[]'); } catch {}
    if (!Array.isArray(itens)) itens = [];
    // rascunho de mais de um dia não volta, e ainda sai da gaveta pra não ocupar espaço à toa
    const vivos = itens.filter(x => x && typeof x.texto === 'string' && typeof x.cwd === 'string'
      && ['claude', 'codex', 'acp', 'gemini', 'grok', 'deepseek', 'mimo', 'muse', 'jusia'].includes(x.engine)
      && Date.now() - (Number(x.em) || 0) < VALIDADE);
    if (vivos.length !== itens.length) {
      try {
        if (vivos.length) localStorage.setItem(chaveRascunhos, JSON.stringify(vivos));
        else localStorage.removeItem(chaveRascunhos);
      } catch {}
    }
    const usados = new Set();
    for (const item of vivos) {
      let P = [...panes.values()].find((p, indice) => !usados.has(p) && item.engine === p.engine && item.cwd === p.cwd
        && (item.sessao ? item.sessao === sessao(p) : !sessao(p) && item.indice === indice));
      // Painéis criados no telefone não fazem parte do config do Mac. Sem recriar
      // esses painéis, seus rascunhos ficavam salvos, mas nunca voltavam à tela.
      if (!P) {
        if (item.sessao) {
          await openSession({ id: item.sessao, engine: item.engine, cwd: item.cwd,
            file: item.file || '', remoto: NA_VPS(item.cwd) });
          P = [...panes.values()].find(p => p.engine === item.engine && p.cwd === item.cwd && sessao(p) === item.sessao);
        } else P = newPane({ engine: item.engine, cwd: item.cwd, aba: abaDoCaminho(item.cwd, true) });
      }
      if (!P) continue;
      usados.add(P);
      const campo = P.el.querySelector('.p-input');
      if (!campo || campo.value) continue;
      campo.value = item.texto;
      campo.dispatchEvent(new Event('input', { bubbles: true }));
      if (Array.isArray(item.anexos) && item.anexos.length && !P.anexos.length) await anexar(P, item.anexos).catch(() => {});
    }
  }
  // não gravar a cada tecla: espera ele parar de digitar meio segundo
  function agendarRascunhos() { clearTimeout(relogio); relogio = setTimeout(guardarRascunhos, 500); }
  document.addEventListener('input', e => { if (e.target.matches('.p-input')) agendarRascunhos(); });
  /* Mandou a mensagem: o campo esvazia e o rascunho tem que sumir junto, senão o texto que
     ele JÁ enviou voltava sozinho na próxima abertura. Aqui o campo já está vazio, então
     gravar de novo é o que apaga. */
  document.addEventListener('click', e => { if (e.target.closest?.('.p-send')) setTimeout(guardarRascunhos, 0); });
  document.addEventListener('keydown', e => {
    // o ?. porque existe tecla disparada por codigo, e ai o alvo e o proprio documento
    if (e.key === 'Enter' && !e.shiftKey && e.target.matches?.('.p-input')) setTimeout(guardarRascunhos, 0);
  });
  // ele pula pro WhatsApp e o iPhone pode matar o app sem avisar: gravar na hora que esconde
  document.addEventListener('visibilitychange', () => { if (document.hidden) guardarRascunhos(); });
  window.addEventListener('pagehide', guardarRascunhos);
  window.addEventListener('cockpit:salvar-rascunhos', guardarRascunhos);
  // anexar ou tirar foto nao dispara 'input': guardar tambem quando as fichinhas mudam
  const pintarAnexosOriginal = window.pintarAnexos;
  if (pintarAnexosOriginal) window.pintarAnexos = function (P) { pintarAnexosOriginal.apply(this, arguments); agendarRascunhos(); };

  async function atualizar() {
    // espelho (16/11): a conversa vem pronta do Mac; reler do disco aqui apagaria o que ele mostra
    if (window.ESPELHO) return;
    // time: quem atualiza os chats é o equipe.js (todos, não só o da frente)
    if (document.documentElement?.classList?.contains('ck-equipe')) return;
    if (!pronto || document.hidden || atualizando || document.body.classList.contains('sem-mac')) return;
    const P = focusPane;
    // Um painel com motor próprio recebe os eventos em tempo real. Nunca substituir
    // sua resposta por uma leitura parcial de disco, nem reiniciar esse motor.
    // R3-005: com P.started true, P.busy preso em true (turn-end perdido na queda do
    // WebSocket) não pode mais barrar aqui — senão o pane:estado do R2-012 nunca é chamado
    // e a tela fica presa em "trabalhando…" pra sempre. Só bloqueia por P.busy quando o
    // painel NÃO está em P.started (aí não tem como perguntar ao Mac o estado real).
    if (!P || (P.busy && !P.started) || !sessao(P) || restaurando) return;
    const id = sessao(P), engine = P.engine;
    atualizando = true;
    try {
      if (P.started) {
        // R2-012: o painel acha que ainda esta rodando, mas pode ter dormido e perdido o
        // fim do turno (ou uma aprovacao) enquanto o WebSocket estava caido. Pergunta pro
        // Mac o estado real antes de desistir; sem isso a tela fica presa em "trabalhando…"
        // pra sempre. So LEITURA: nao mexe em nada, so decide se pode seguir abaixo.
        if (!window.api.paneEstado) return;
        // R3-005: guarda o P.busy de ANTES do await pra distinguir "estava preso" (segue)
        // de "uma resposta ao vivo chegou durante a espera" (aí sim tem que barrar embaixo).
        const busyAntes = P.busy;
        const estado = await window.api.paneEstado({ paneId: P.id }).catch(() => null);
        if (!estado || !panes.has(P.id) || focusPane !== P || sessao(P) !== id || P.engine !== engine) return;
        if (estado.aprovacao) receberEventoPane({ paneId: P.id, kind: estado.aprovacao.tipo, ...estado.aprovacao.dados });
        if (estado.busy || (P.busy && !busyAntes)) return;
        // R4-004: quem zera P.busy normalmente é o turn-end, que foi o evento perdido na queda
        // do WebSocket — sem reconciliar aqui, a guarda "if (P.busy...) return" mais abaixo
        // descartava a releitura e a tela ficava presa em "trabalhando…" pra sempre, mesmo com
        // o Mac já confirmado que o turno acabou. setDot junto porque ele só muda por chamada
        // explícita (nunca sozinho a partir de P.busy) — sem isso o ponto e o botão Parar
        // ficavam presos em "ocupado" mesmo com o histórico voltando a renderizar certo.
        P.busy = false; setDot(P, 'idle');
        // segue pra releitura do historico abaixo mesmo com P.started true: o Mac confirmou que acabou
      }
      /* 25/09: conversa costurada (trocou de IA no meio): reler so a parte de agora apagaria
         da tela tudo o que as outras IAs fizeram antes. Relê a cadeia inteira, do mesmo jeito
         que o Mac abre (lerPartes/desenharPartes do app.js). */
      const antes = Array.isArray(P.partesAnteriores) ? P.partesAnteriores : [];
      const lidas = antes.length
        ? await lerPartes([...antes, { engine, id, file: P.sessaoFile || '', cwd: P.cwd }])
        : null;
      const msgs = lidas ? lidas[lidas.length - 1].msgs : (engine === 'claude' && NA_VPS(P.cwd))
        ? await window.api.sessionHistoryRemoto({ id })
        : await window.api.sessionHistory({ engine, file: P.sessaoFile, id, cwd: P.cwd });
      if (P.busy || !panes.has(P.id) || focusPane !== P || sessao(P) !== id || P.engine !== engine) return;
      if (lidas && lidas.some(x => x.erro)) { avisarPartesIndisponiveis(P, lidas); return; }
      if (!Array.isArray(msgs) || !msgs.length) return;
      if (P.historicoIncompleto) { P.historicoIncompleto = null; }
      const selo = JSON.stringify(lidas ? lidas.map(x => x.msgs) : msgs);
      if (selos.get(P) === selo) return;
      const topo = P.chat.scrollTop;
      const noFim = P.chat.scrollHeight - topo - P.chat.clientHeight < 100;
      /* esvazia o MESMO array em vez de criar outro: o dono do nome da conversa e a identidade do
         P.hist (nomeDono). Com um array novo, a conversa perdia o dono na 1a vez que ele saia e
         voltava ao app, e o nome congelava (nenhum marco seguinte chamava a IA). */
      P.hist.length = 0; P.blocks.clear(); P.tools.clear(); P.execEl = null; P.rolagem = null;
      P.chat.replaceChildren();
      if (lidas) desenharPartes(P, lidas);
      else for (const m of msgs) renderizarHistorico(P, m);
      selos.set(P, selo);
      if (noFim) scroll(P, true); else P.chat.scrollTop = topo;
    } catch { /* a ponte já mostra a conexão caída; preservar o histórico atual */ }
    finally { atualizando = false; }
  }

  function voltou() {
    if (!pronto || document.hidden) return;
    atualizar();
    // 25/09: a gaveta mostra UMA lista com as conversas de todas as IAs
    if (lateralAberta()) Promise.resolve(recarregarConversas(true)).catch(() => {});
  }
  window.addEventListener('cockpit:pronto', async () => {
    pronto = true; reabrindo = true;
    // espelho (16/11): quem diz o que fica aberto e o Mac; aqui nao reabre nada por conta propria.
    // 22/12: 'reabrindo' so solta no cockpit:espelho-pronto, para nao apagar o anexo guardado antes de repor.
    if (window.ESPELHO) return;
    try {
      try {
        const ultima = JSON.parse(localStorage.getItem(chaveConversa) || 'null');
        // time com as abas guardadas: elas já voltaram, e a última conversa está entre elas
        if (!window.ckAbasGuardadas && ultima?.id && ultima.cwd && Date.now() - (Number(ultima.em) || 0) < VALIDADE
          && ['claude', 'codex', 'acp', 'gemini', 'grok', 'deepseek', 'mimo', 'muse', 'jusia'].includes(ultima.engine)) await openSession(ultima);
      } catch { /* rascunhos ainda voltam se só a última conversa ficou indisponível */ }
      const focoAnterior = focusPane;
      await reporRascunhos();
      if (focoAnterior && panes.get(focoAnterior.id) === focoAnterior) setFocus(focoAnterior);
    } catch { /* o histórico completo continua disponível na gaveta */ }
    finally { reabrindo = false; }
    reporPendentes().catch(() => {});
    mostrarConversa(); voltou();
  });
  window.addEventListener('cockpit:conectado', voltou);
  window.addEventListener('pageshow', voltou);
  document.addEventListener('visibilitychange', voltou);
  // Resposta terminada em outra tela: trazer do MESMO histórico. Sem cópia separada.
  window.api.onPaneEvent(ev => {
    if (!panes.has(ev.paneId) && ev.kind === 'turn-end') setTimeout(atualizar, 500);
  });

  const gaveta = document.getElementById('btnGaveta');
  new MutationObserver(() => gaveta?.setAttribute('aria-expanded', String(document.body.classList.contains('gaveta'))))
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const instalar = document.getElementById('btnInstalar');
  const dialogo = document.getElementById('instalarApp');
  const standalone = matchMedia('(display-mode: standalone)');
  // instalado, a linha inteira dos Ajustes some (no time o botão é um ícone solto na barra)
  function modoApp() { (instalar.closest('.aj') || instalar).hidden = standalone.matches || navigator.standalone === true; }
  modoApp(); standalone.addEventListener('change', modoApp);
  instalar.addEventListener('click', () => dialogo.showModal());
  document.getElementById('fecharInstalar').addEventListener('click', () => dialogo.close());
})();
