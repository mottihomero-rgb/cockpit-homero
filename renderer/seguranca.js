/* ===================== g4-seguranca (21/11/2026) — a cola da tela =====================
   Carregado DEPOIS do app.js (Mac e celular). Usa o que o app.js já tem ($, ico, panes, abas,
   estadoDoPainel, focusPane, mostrarAviso, avisoTemp, desenharPlano, savePanes, verArquivo,
   fecharPlano, showApproval, marcarEspera) e só ACRESCENTA:
     1. Ajustes › Segurança: a trava de segurança (desligada por padrão, com chave para ligar e
        "Abrir a lista"), o aviso no iMessage e o aviso no Telegram (os dois desligados por padrão);
     2. o cartão do pedido parado pela trava ganha o destaque (.pp-trava); pedido respondido pelo
        celular sai da tela do Mac;
     3. o retrato pequeno dos chats para o main avisar de longe (só no Mac);
     4. "Planejar primeiro" no Claude: ⌥↩ com texto, ou a dica ao lado do enviar em mensagem
        grande, manda SÓ esta mensagem no modo Plano; o plano aprovado vira a lista de passos e
        fica guardado em .cockpit/planos/ na pasta do projeto.
   Nada aqui troca função do app.js: os três pontos de contato lá são linhas marcadas
   "g4-seguranca" que chamam planejarDoEnvio e aoAprovarPlanoG4 quando existem. */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.api) return;
  const api = window.api;
  const NO_CELULAR = !!window.SEM_ELECTRON;
  const temApp = () => typeof panes !== 'undefined' && panes instanceof Map;
  const aviso = (id, texto, tipo) => { try { mostrarAviso({ id: 'seg-' + id, texto, tipo: tipo || 'info', reseta: Date.now() }); } catch (_) {} };

  /* ---------------------------------------------------------------- 1. Ajustes › Segurança */
  function ligarAjustes() {
    const bloco = document.getElementById('ajSeguranca');
    if (!bloco) return;
    if (NO_CELULAR) { bloco.classList.add('hidden'); return; }
    const chkTrava = document.getElementById('chkTrava');
    const chkIM = document.getElementById('chkAvisoIMessage');
    const campoIM = document.getElementById('iMessageDestino');
    const chkTG = document.getElementById('chkAvisoTelegram');
    const campoTG = document.getElementById('telegramPonte');
    const estadoTG = document.getElementById('telegramEstado');
    const linhaIM = document.getElementById('ajIMessageLinha');
    const linhaTG = document.getElementById('ajTelegramLinha');
    const gravar = async (o) => {
      let r = null;
      try { r = await api.segurancaGravar(o); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      if (!r || r.ok === false) aviso('gravar', 'Não consegui salvar o ajuste: ' + ((r && r.error) || 'erro desconhecido'), 'erro');
      return r;
    };
    const pintarTelegram = async () => {
      if (!estadoTG) return;
      let st = null;
      try { st = await api.telegramEstado(); } catch (_) {}
      estadoTG.textContent = !st || !st.pasta ? '' : !st.existe ? 'Ponte não encontrada' : st.ligada ? 'Ponte ligada' : 'Ponte parada';
    };
    const mostrarLinhas = () => {
      if (linhaIM) linhaIM.classList.toggle('hidden', !chkIM.checked);
      if (linhaTG) linhaTG.classList.toggle('hidden', !chkTG.checked);
    };
    api.segurancaLer().then((s) => {
      if (!s) return;
      chkTrava.checked = s.trava === true;
      chkIM.checked = s.avisoIMessage === true;
      campoIM.value = s.iMessageDestino || '';
      chkTG.checked = s.avisoTelegram === true;
      campoTG.value = s.telegramPonte || '';
      campoTG.placeholder = s.telegramPasta || '';
      const lista = document.getElementById('travaListaCaminho');
      if (lista) lista.textContent = String(s.lista || '').replace(/^\/Users\/[^/]+/, '~');
      mostrarLinhas();
      if (chkTG.checked) pintarTelegram();
    }).catch(() => {});
    chkTrava.addEventListener('change', () => gravar({ trava: chkTrava.checked }));
    chkIM.addEventListener('change', () => { mostrarLinhas(); gravar({ avisoIMessage: chkIM.checked }); });
    chkTG.addEventListener('change', () => { mostrarLinhas(); gravar({ avisoTelegram: chkTG.checked }); if (chkTG.checked) pintarTelegram(); });
    campoIM.addEventListener('change', () => gravar({ iMessageDestino: campoIM.value }));
    campoTG.addEventListener('change', async () => { await gravar({ telegramPonte: campoTG.value }); pintarTelegram(); });
    const bt = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
    bt('btnTravaLista', async () => {
      let r = null;
      try { r = await api.travaAbrirLista(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      if (!r || !r.ok) aviso('lista', 'Não consegui abrir a lista: ' + ((r && r.error) || 'erro desconhecido'), 'erro');
    });
    bt('btnIMessageTeste', async () => {
      await gravar({ iMessageDestino: campoIM.value });
      let r = null;
      try { r = await api.imessageTeste(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      aviso('teste-im', r && r.ok ? 'Teste enviado pelo iMessage.' : 'O teste não saiu: ' + ((r && r.error) || 'erro desconhecido'), r && r.ok ? 'info' : 'erro');
    });
    bt('btnTelegramTeste', async () => {
      await gravar({ telegramPonte: campoTG.value });
      let r = null;
      try { r = await api.telegramTeste(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      aviso('teste-tg', r && r.ok ? 'Teste deixado na ponte do Telegram.' : 'O teste não saiu: ' + ((r && r.error) || 'erro desconhecido'), r && r.ok ? 'info' : 'erro');
      pintarTelegram();
    });
    if (api.onSegurancaRecado) api.onSegurancaRecado((p) => { if (p && p.texto) aviso('recado', p.texto, 'alerta'); });
  }

  /* ---------------------------------------------------------------- 2. o cartão travado */
  const travadas = new Set();   // chaves dos pedidos parados pela trava
  function pintarTravas() {
    if (!temApp()) return;
    for (const P of panes.values()) {
      const bar = P.el && P.el.querySelector('.pane-perm');
      if (!bar) continue;
      const k = P.aprovacaoAtual && P.aprovacaoAtual.key;
      bar.classList.toggle('pp-trava', !!k && travadas.has(k) && !bar.classList.contains('hidden'));
    }
  }
  // o pedido foi respondido em outra tela (o celular, pelo aviso de longe): sai daqui também
  function respondidoLaFora(P, key) {
    if (!P || !P.aprovacaoAtual || P.aprovacaoAtual.key !== key) {
      if (P && Array.isArray(P.aprovacoesPendentes)) P.aprovacoesPendentes = P.aprovacoesPendentes.filter((x) => x.key !== key);
      return;
    }
    P.aprovacaoAtual = null;
    const bar = P.el && P.el.querySelector('.pane-perm');
    if (bar) bar.classList.add('hidden');
    try { marcarEspera(P); } catch (_) {}
    const proximo = (P.aprovacoesPendentes || []).shift();
    if (proximo && typeof showApproval === 'function') showApproval(P, proximo);
  }
  function planoAprovadoLaFora(P, ev) {
    const est = P && P.planoPendente;
    if (!est || est.key !== ev.key || est.enviando) return;
    try { fecharPlano(P, 'Liberado para executar'); } catch (_) {}
    if (ev.modo && typeof MODOS !== 'undefined' && (MODOS[P.engine] || []).some((m) => m.id === ev.modo)) {
      P.mode = ev.modo; P.modoAntesDoPlano = null;
      try { pintarModo(P); savePanes(); } catch (_) {}
    }
    aoAprovarPlanoG4(P, est);
  }

  /* ---------------------------------------------------------------- 3. o retrato para o aviso de longe */
  const esperaDesde = new Map();   // paneId -> quando entrou em "esperando você"
  function retrato() {
    const grupos = { espera: [], ocupado: [], pronta: [], parado: [] };
    const vivos = [];
    const agora = Date.now();
    const vistos = new Set();
    for (const A of abas.values()) {
      for (const id of A.ordem || []) {
        const P = panes.get(id);
        if (!P) continue;
        vivos.push(P.id);
        let e;
        try { e = estadoDoPainel(P); } catch (_) { continue; }
        const base = { id: P.id, engine: P.engine || '', titulo: P.titulo || '', sessao: P.sessaoId || P.resumeId || '', cwd: P.cwd || A.cwd || '',
          voltaDoPlano: P.modoAntesDoPlano || '' };
        if (e.cls === 'espera') {
          vistos.add(P.id);
          if (!esperaDesde.has(P.id)) esperaDesde.set(P.id, agora);
          const it = { ...base, desde: esperaDesde.get(P.id) };
          if (P.aprovacaoAtual && P.aprovacaoAtual.key) it.pedido = { key: P.aprovacaoAtual.key, tipo: 'permissao', desde: P.aprovacaoAtual.desde || it.desde };
          else if (P.planoPendente && P.planoPendente.key) it.pedido = { key: String(P.planoPendente.key), tipo: 'plano', desde: it.desde };
          grupos.espera.push(it);
        } else if (e.cls === 'ocupado') grupos.ocupado.push({ ...base, desde: P.trabT0 || P.t0 || agora });
        else if (P.nova) grupos.pronta.push({ ...base, desde: 0 });
        else grupos.parado.push({ ...base, desde: 0 });
      }
    }
    for (const id of [...esperaDesde.keys()]) if (!vistos.has(id)) esperaDesde.delete(id);
    return { grupos: [{ id: 'espera', itens: grupos.espera }, { id: 'ocupado', itens: grupos.ocupado }, { id: 'pronta', itens: grupos.pronta }, { id: 'parado', itens: grupos.parado }], vivos };
  }
  let retratoTimer = 0, ultimoRetrato = '';
  function mandarRetrato(forcar) {
    if (NO_CELULAR || !temApp() || typeof abas === 'undefined' || typeof estadoDoPainel !== 'function') return;
    let r;
    try { r = retrato(); } catch (_) { return; }
    const txt = JSON.stringify(r);
    if (!forcar && txt === ultimoRetrato) return;
    ultimoRetrato = txt;
    try { api.longeRetrato(r); } catch (_) {}
  }
  const agendarRetrato = () => { clearTimeout(retratoTimer); retratoTimer = setTimeout(() => mandarRetrato(false), 400); };

  /* ---------------------------------------------------------------- 4. "Planejar primeiro" */
  const PP = () => window.PlanoPrimeiro;
  const podePlanejar = (P) => !!P && P.engine === 'claude' && !(typeof NA_VPS === 'function' && NA_VPS(P.cwd));
  const modoAtual = (P) => { try { return modoDe(P).id; } catch (_) { return P.mode || ''; } };
  /* chamado pelo send() do app.js (linha marcada) logo antes do paneSend do Claude: devolve o
     que vai junto no pedido. O modo de antes fica em P.modoAntesDoPlano, que é de onde o
     "Executar" do cartão do plano tira o modo de volta. */
  window.planejarDoEnvio = function (P) {
    if (!P || !P.planejar || !podePlanejar(P)) return {};
    if (modoAtual(P) !== 'plan' && !P.modoAntesDoPlano) P.modoAntesDoPlano = modoAtual(P);
    return { planejar: true };
  };
  function pintarDica(P) {
    if (!P || !P.el) return;
    const bar = P.el.querySelector('.cmp-bar'), gap = bar && bar.querySelector('.cmp-gap');
    if (!gap) return;
    let b = bar.querySelector('.p-sug-plano');
    if (!b) {
      b = document.createElement('button');
      b.type = 'button'; b.className = 'p-sug-plano hidden';
      b.innerHTML = ico('clipboard-list') + '<span></span>';
      b.addEventListener('click', () => {
        P.planejar = !P.planejar;
        if (!P.planejar) P.modoAntesDoPlano = null;
        pintarDica(P);
        const c = P.el.querySelector('.p-input'); if (c) c.focus();
      });
      gap.insertAdjacentElement('afterend', b);
    }
    const campo = P.el.querySelector('.p-input');
    const L = PP();
    const sugere = !!(L && campo && !P.planoPendente && L.deveSugerir({ texto: campo.value, modo: modoAtual(P), podePlanejar: podePlanejar(P), ligado: !!P.planejar }));
    const mostrar = podePlanejar(P) && (sugere || !!P.planejar);
    b.classList.toggle('hidden', !mostrar);
    b.classList.toggle('ligado', !!P.planejar);
    b.setAttribute('aria-pressed', String(!!P.planejar));
    b.querySelector('span').textContent = P.planejar ? 'Planejar primeiro' : 'Planejar primeiro?';
    b.title = P.planejar ? 'A próxima mensagem só monta o plano. Você aprova e ele executa. Clique para desligar.'
      : 'Pedido grande: ele mostra o plano antes de mexer em qualquer coisa (⌥↩ manda assim).';
  }
  /* chamado pelo responderPlano do app.js (linha marcada) e pelo plano aprovado no celular:
     desliga o "Planejar primeiro", o plano vira a lista de passos e é guardado na pasta. */
  function aoAprovarPlanoG4(P, est) {
    if (!P) return;
    if (P.planejar) { P.planejar = false; pintarDica(P); }
    const texto = String((est && est.texto) || '');
    const L = PP();
    if (L && texto.trim()) {
      const passos = L.passosDoPlano(texto);
      // planoVivo fora: aprovado mas ainda não começado, o fim deste turno não diz que "parou"
      if (passos.length >= 2 && typeof desenharPlano === 'function') { try { planoChegou(P, passos); P.planoVivo = false; savePanes(); } catch (_) {} }
    }
    if (NO_CELULAR || !texto.trim() || !api.planoGuardar || (typeof NA_VPS === 'function' && NA_VPS(P.cwd))) return;
    const d = est && est.el;
    Promise.resolve(api.planoGuardar({ cwd: P.cwd, texto, motor: P.engine })).then((r) => {
      if (!r || !r.ok || !r.caminho || !d || !d.isConnected) return;
      const acoes = d.querySelector('.plx-acoes'); if (!acoes || acoes.querySelector('.plx-abrir')) return;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'plx-abrir';
      b.innerHTML = ico('file') + '<span>Abrir o plano</span>';
      b.title = 'Guardado em ' + (typeof shortPath === 'function' ? shortPath(r.caminho) : r.caminho);
      b.onclick = (e) => { e.stopPropagation(); if (typeof verArquivo === 'function') verArquivo(P, r.caminho); };
      acoes.appendChild(b);
    }).catch(() => {});
  }
  window.aoAprovarPlanoG4 = aoAprovarPlanoG4;
  const paneDoCampo = (alvo) => {
    if (!temApp() || !alvo || !alvo.classList || !alvo.classList.contains('p-input')) return null;
    for (const P of panes.values()) if (P.el && P.el.contains(alvo)) return P;
    return null;
  };
  // ⌥↩ com texto no campo = mandar em "Planejar primeiro" (campo vazio continua sendo o "sempre permitir")
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.altKey || e.shiftKey || e.metaKey || e.ctrlKey || e.isComposing) return;
    const P = paneDoCampo(e.target);
    if (!P || !String(e.target.value || '').trim()) return;
    if (!podePlanejar(P)) return;
    P.planejar = true;
    pintarDica(P);
  }, true);
  document.addEventListener('input', (e) => { const P = paneDoCampo(e.target); if (P) pintarDica(P); }, true);

  /* ---------------------------------------------------------------- os eventos do main */
  if (api.onPaneEvent) api.onPaneEvent((ev) => {
    if (!ev) return;
    if (ev.kind === 'approval' && ev.trava === true && ev.key) travadas.add(ev.key);
    if (travadas.size > 300) travadas.delete(travadas.values().next().value);
    const P = temApp() ? panes.get(ev.paneId) : null;
    if (ev.kind === 'pedido-respondido' && P) respondidoLaFora(P, ev.key);
    if (ev.kind === 'plano-aprovado' && P) planoAprovadoLaFora(P, ev);
    if (P && (ev.kind === 'turn-end' || ev.kind === 'plano-pronto')) setTimeout(() => pintarDica(P), 0);
    setTimeout(pintarTravas, 0);
    if (['approval', 'perguntas', 'plano-pronto', 'question', 'turn-end', 'busy', 'engine-down', 'pedido-respondido', 'plano-aprovado'].includes(ev.kind)) agendarRetrato();
  });

  // para os testes da tela (e o que mais precisar marcar um pedido como travado à mão)
  window.SegurancaG4 = { travadas, pintarTravas, pintarDica, mandarRetrato, retrato };

  function iniciar() {
    ligarAjustes();
    // abrir os Robôs (Mac e celular) já pinta o que espera resposta dele, sem esperar o giro
    const btRev = document.querySelector('.act[data-view="robos"]');
    if (btRev) btRev.addEventListener('click', () => setTimeout(() => { if (window.CaixaRevisao) window.CaixaRevisao.pintar(true); }, 0));
    if (!NO_CELULAR) {
      setInterval(() => mandarRetrato(false), 10000);
      setInterval(() => mandarRetrato(true), 60000);   // sinal de vida: o main sabe que a tela está aí
      setTimeout(() => mandarRetrato(true), 3000);
    }
    setInterval(pintarTravas, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
