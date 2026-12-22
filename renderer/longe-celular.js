/* ================= aprovar de longe, no celular (leva 10, bloco D — 14/10/2026) =================
   O aviso do iMessage/Telegram traz um link https://<endereço do Mac>/#chat=<id>&pedido=<chave>.
   Aberto no iPhone (com a senha e a sessão de sempre), esta folha:
     1. lê o link (o #trecho; se a senha pediu login no meio, a página de senha guardou o trecho);
     2. pergunta ao Mac o que aquele chat espera (longe:ver, só leitura);
     3. abre a mesma conversa no celular (o chat do celular é outro, com outro id: o do Mac roda
        lá; aqui é a mesma conversa para ele ler o que a IA estava fazendo);
     4. mostra o pedido em destaque, embaixo, e responde pelo longe:responder (o Mac confere a
        chave e o chat e usa os MESMOS handlers do cartão de lá).
   Chat fechado no Mac → "Esse chat foi fechado"; pedido já respondido → "Já resolvido". O que
   chega do Mac sobre aquele chat (respondido lá, plano aprovado, fim do turno, pedido novo)
   relê o estado: a folha nunca deixa um Permitir para um pedido morto. Só existe no celular. */
(function () {
  'use strict';
  if (!window.SEM_ELECTRON) return;
  const L = window.AprovarLonge;
  if (!L || !window.api || !window.api.longeVer) return;

  let alvo = null;         // { chat, pedido } do link
  let cartao = null;       // o pedido que está na folha
  let respondi = '';       // o que ESTA folha respondeu (para não dizer "resolvido no Mac")
  let enviando = false;
  let releitura = 0;
  let celularPronto = false;
  let folha = null;

  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };
  const botao = (cls, txt, fn) => { const b = el('button', cls, txt); b.type = 'button'; b.addEventListener('click', fn); return b; };

  function lerAlvo() {
    let a = L.lerLinkDireto(location.hash);
    try {
      const veio = a ? '' : sessionStorage.getItem('cockpit:longe') || '';   // guardado pela página da senha (servidor-web.js)
      if (!a) a = L.lerLinkDireto(veio);
      if (veio !== '#revisao') sessionStorage.removeItem('cockpit:longe');   // esse é da caixa de revisão
    } catch (_) { /* aba privada: fica só o #trecho */ }
    // o trecho sai do endereço: recarregar a página não reabre um pedido velho
    if (a && /^#chat=/.test(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} }
    return a;
  }

  function fechar() {
    alvo = null; cartao = null; respondi = ''; enviando = false;
    clearTimeout(releitura);
    if (folha) { folha.remove(); folha = null; }
  }

  // a moldura: o mesmo cartão de vidro do pedido de autorização (.pane-perm), preso embaixo
  function moldura(titulo, trava) {
    if (!folha) {
      folha = el('div', 'longe');
      folha.setAttribute('role', 'dialog');
      folha.setAttribute('aria-label', 'Pedido do Mac');
      document.body.appendChild(folha);
    }
    folha.replaceChildren();
    const c = el('div', 'pane-perm longe-cartao' + (trava ? ' pp-trava' : ''));
    const cab = el('div', 'pp-cab');
    cab.append(el('span', 'rd-espera'), el('span', 'pp-tit', titulo));
    const x = botao('longe-x', '×', fechar);
    x.setAttribute('aria-label', 'Fechar');
    cab.append(x);
    c.append(cab);
    folha.append(c);
    return c;
  }
  const nomeDoChat = (r) => [r && r.ia, r && r.titulo].filter(Boolean).join(' · ') || 'Cockpit';

  function pintarFim(r, titulo, texto) {
    const c = moldura(nomeDoChat(r), false);
    c.classList.add('longe-fim');
    const sinal = c.querySelector('.rd-espera');
    if (sinal) sinal.className = 'longe-ok';
    c.append(el('div', 'longe-pede', titulo));
    if (texto) c.append(el('div', 'pp-por', texto));
    const bts = el('div', 'pp-btns');
    bts.append(botao('pp-yes', 'Fechar', fechar));
    c.append(bts);
  }

  function recado(c, texto, ruim) {
    let p = c.querySelector('.longe-recado');
    if (!p) { p = el('p', 'longe-recado'); p.setAttribute('role', 'status'); c.append(p); }
    p.textContent = texto || '';
    p.classList.toggle('ruim', !!ruim);
  }

  async function responder(c, acao, respostas, feito) {
    if (enviando || !cartao || !alvo) return;
    enviando = true;
    c.querySelectorAll('button:not(.longe-x)').forEach((b) => { b.disabled = true; });
    recado(c, 'Mandando para o Mac…');
    let r;
    const pedido = { paneId: alvo.chat, key: cartao.key, acao };
    if (respostas) pedido.respostas = respostas;
    try { r = await window.api.longeResponder(pedido); }
    catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    enviando = false;
    if (!alvo) return;
    if (r && r.ok) {
      respondi = cartao.key;
      pintarFim(ultimo, feito, r.pelaTela ? 'O Mac apertou o Executar do cartão. A IA segue lá.' : 'A IA segue no Mac.');
      // um pedido atrás do outro (dois comandos seguidos): o próximo aparece sozinho
      agendarReler(1200);
      return;
    }
    if (r && r.resolvido) { pintarFim(ultimo, 'Já resolvido', 'Esse pedido já foi respondido.'); return; }
    c.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    recado(c, 'Não deu: ' + String((r && r.error) || 'o Mac não respondeu').replace(/[.\s]+$/, '') + '.', true);
  }

  function pintarPedido(r, e) {
    const k = r.cartao;
    const c = moldura(nomeDoChat(r), e.tipo === 'trava');
    if (e.outro) c.append(el('div', 'longe-nota', 'O pedido do aviso já foi respondido. Este é o que está esperando agora.'));
    if (e.tipo === 'trava') c.append(el('div', 'longe-selo', 'Trava de segurança'));
    if (e.agente) c.append(el('div', 'longe-nota longe-agente', 'Pedido do agente: ' + e.agente));   // leva 12 (5)
    // a frase curta em cima (o selo já diz que é a trava); o comando inteiro vai embaixo, em mono
    const frase = L.linhaCurta(e.pede.replace(/^⚠️ ação perigosa: /, ''), 80);
    c.append(el('div', 'longe-pede', frase.charAt(0).toUpperCase() + frase.slice(1)));
    const obj = el('div', 'pp-obj');
    const detalhe = String(k.detail || '').trim();
    if (detalhe && (e.tipo === 'permissao' || e.tipo === 'trava')) obj.append(el('div', 'pp-txt', detalhe));
    if (e.motivo) obj.append(el('div', 'pp-por', 'Motivo: ' + e.motivo));
    if (obj.children.length) c.append(obj);
    const bts = el('div', 'pp-btns');
    const pode = Array.isArray(k.pode) ? k.pode : [];

    if (k.tipo === 'plano') {
      if (k.plano) {
        const corpo = el('div', 'longe-plano msg-body');
        try { corpo.innerHTML = window.marked ? window.marked.parse(k.plano) : ''; if (typeof desenharVisuais === 'function') desenharVisuais(corpo); } catch (_) { corpo.textContent = k.plano; }
        if (!corpo.innerHTML) corpo.textContent = k.plano;
        c.append(corpo);
      } else c.append(el('div', 'pp-por', 'O plano está na conversa, logo acima.'));
      if (pode.includes('executar')) {
        bts.append(botao('pp-no', 'Agora não', fechar), botao('pp-yes', 'Executar', () => responder(c, 'executar', null, 'Plano liberado para executar')));
      }
    } else if (k.tipo === 'pergunta' && pode.includes('responder')) {
      const escolhas = (k.perguntas || []).map(() => new Set());
      const enviar = botao('pp-yes', 'Responder', () => {
        const respostas = {};
        k.perguntas.forEach((q, i) => { respostas[q.pergunta] = [...escolhas[i]].join(', '); });
        responder(c, 'responder', respostas, 'Resposta enviada');
      });
      const conferir = () => { enviar.disabled = escolhas.some((s) => !s.size); };
      (k.perguntas || []).forEach((q, i) => {
        const bloco = el('div', 'longe-q');
        bloco.append(el('div', 'longe-q-tit', q.pergunta));
        const ops = el('div', 'longe-ops');
        for (const o of q.opcoes) {
          const b = botao('longe-op', o.label, () => {
            if (!q.multipla) { escolhas[i].clear(); ops.querySelectorAll('.longe-op').forEach((x) => x.setAttribute('aria-pressed', 'false')); }
            if (escolhas[i].has(o.label)) escolhas[i].delete(o.label); else escolhas[i].add(o.label);
            b.setAttribute('aria-pressed', String(escolhas[i].has(o.label)));
            conferir();
          });
          b.setAttribute('aria-pressed', 'false');
          if (o.descricao) b.title = o.descricao;
          ops.append(b);
        }
        bloco.append(ops);
        c.append(bloco);
      });
      bts.append(botao('pp-no', 'Agora não', fechar), enviar);
      conferir();
    } else if (pode.includes('permitir')) {
      bts.append(botao('pp-no', 'Negar', () => responder(c, 'negar', null, 'Negado')),
        botao('pp-yes', 'Permitir', () => responder(c, 'permitir', null, 'Permitido')));
    }
    if (!bts.children.length) {
      c.append(el('div', 'pp-por', 'Este pedido se responde no Mac.'));
      bts.append(botao('pp-yes', 'Fechar', fechar));
    }
    c.append(bts);
  }

  let ultimo = null;   // a última resposta do longe:ver (nome do chat para as telas de fim)
  function pintar(r) {
    ultimo = r;
    const e = L.estadoDoCartao(r, alvo && alvo.pedido);
    if (e.estado === 'pedido') {
      // o que esta folha acabou de responder e o Mac ainda não tirou da tela dele: segue "Permitido"
      if (r.cartao.key === respondi) return;
      // a mesma chave já na folha: não redesenha (ele pode estar escolhendo uma opção)
      if (cartao && cartao.key === r.cartao.key && folha && !folha.querySelector('.longe-fim')) return;
      cartao = r.cartao;
      pintarPedido(r, e);
      return;
    }
    const tinha = cartao;
    cartao = null;
    // respondido aqui: a folha já diz "Permitido"; não troca por "resolvido"
    if (tinha && tinha.key === respondi) return;
    if (!tinha && respondi) return;
    if (tinha) { pintarFim(r, 'Já resolvido', e.estado === 'fechado' ? 'O chat foi fechado no Mac.' : 'Respondido no Mac.'); return; }
    pintarFim(r, e.titulo, e.texto);
  }

  // o chat do celular com a MESMA conversa (as abas do celular vêm do mesmo config do Mac)
  async function irAoChat(r) {
    /* g4-seguranca: com o espelho do Mac ligado (window.ESPELHO) os chats do celular são os do Mac:
       abrir a conversa de novo aqui brigaria com ele. A folha basta. */
    if (window.ESPELHO) return;
    if (!r || !r.existe || !r.sessao || typeof panes === 'undefined') return;
    const mesma = (p) => p.engine === r.engine && (p.sessaoId === r.sessao || p.resumeId === r.sessao);
    let P = [...panes.values()].find(mesma);
    if (!P && typeof openSession === 'function' && r.cwd) {
      try { P = await openSession({ id: r.sessao, engine: r.engine, cwd: r.cwd, file: '', title: r.titulo, remoto: typeof NA_VPS === 'function' && NA_VPS(r.cwd) }); } catch (_) { P = null; }
      if (!P || !panes.has(P.id)) P = [...panes.values()].find(mesma);
    }
    if (P && typeof setFocus === 'function') setFocus(P);
  }

  async function ler() {
    const a = alvo;
    if (!a) return null;
    try { return await window.api.longeVer({ paneId: a.chat, pedido: a.pedido }); }
    catch (e) { return { erro: (e && e.message) || String(e) }; }
  }
  function agendarReler(ms) {
    clearTimeout(releitura);
    releitura = setTimeout(async () => {
      if (!alvo || enviando) return;
      const r = await ler();
      if (!alvo || !r || r.erro) return;
      pintar(r);
    }, ms == null ? 400 : ms);
  }

  async function abrir(a) {
    fechar();
    alvo = a;
    const c = moldura('Cockpit', false);
    c.append(el('div', 'pp-por', 'Abrindo o pedido…'));
    const r = await ler();
    if (alvo !== a) return;
    if (!r || r.erro) {
      const m = moldura('Cockpit', false);
      m.append(el('div', 'longe-pede', 'Não consegui falar com o Mac'));
      m.append(el('div', 'pp-por', (r && r.erro) || 'Confira o Tailscale e tente de novo.'));
      const bts = el('div', 'pp-btns');
      bts.append(botao('pp-no', 'Fechar', fechar), botao('pp-yes', 'Tentar de novo', () => abrir(a)));
      m.append(bts);
      return;
    }
    await irAoChat(r);
    if (alvo !== a) return;
    pintar(r);
  }

  function talvezAbrir() {
    if (!celularPronto) return;
    const a = lerAlvo();
    if (a) abrir(a);
  }
  window.addEventListener('cockpit:celular-pronto', () => { celularPronto = true; talvezAbrir(); });
  /* g4-seguranca: este Cockpit não dispara o 'cockpit:celular-pronto'. A folha abre na primeira
     conexão com o Mac (ou, por garantia, 2,5 s depois de carregar a página). */
  window.addEventListener('cockpit:conectado', () => { if (!celularPronto) setTimeout(() => { if (!celularPronto) { celularPronto = true; talvezAbrir(); } }, 800); });
  setTimeout(() => { if (!celularPronto) { celularPronto = true; talvezAbrir(); } }, 2500);
  // já aberto no Safari e chegou outro link (mesma página, outro #trecho)
  window.addEventListener('hashchange', talvezAbrir);
  // o que o Mac conta sobre AQUELE chat relê o pedido (respondido lá, plano aprovado, fim do turno)
  if (window.api.onPaneEvent) window.api.onPaneEvent((ev) => {
    if (!alvo || !ev || ev.paneId !== alvo.chat) return;
    if (['pedido-respondido', 'plano-aprovado', 'turn-end', 'engine-down', 'approval', 'perguntas', 'plano-pronto', 'question'].includes(ev.kind)) agendarReler();
  });
  // voltou da outra aba / do Telegram: o pedido pode ter sido respondido no Mac nesse meio tempo
  document.addEventListener('visibilitychange', () => { if (!document.hidden && alvo) agendarReler(); });
  window.addEventListener('cockpit:conectado', () => { if (alvo) agendarReler(); });

  window.LongeCelular = { abrir, fechar };
})();
