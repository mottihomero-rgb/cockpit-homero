/* ============ Espelho Mac <-> celular (16/11/2026) ============
   Pedido dele: "o que tá rolando no Mac tem que estar igual no celular, e vice-versa; se eu
   digitar no celular tem que aparecer no computador em tempo real". Antes o celular abria a
   MESMA conversa num chat proprio dele; ao mandar mensagem, o Mac recusava ("esta conversa ja
   esta aberta no Mac") e, na segunda vez, o celular roubava a conversa e o chat do Mac parava.

   Agora existe UM dono so: a janela principal do Mac. O celular vira espelho dela:
   - MAC: cada chat da janela principal tem a conversa (.pane-chat) e a pilha de baixo (pedido
     de permissao, perguntas, plano, aviso de limite) copiadas em pedacos com chave (data-ek).
     So o pedaco que mudou viaja. O main guarda a ultima copia e numera cada mudanca, entao o
     celular que volta do fundo pede "tudo desde a versao N" e recebe so a diferenca.
   - CELULAR: monta os mesmos chats, nas mesmas abas, e mostra o que o Mac mostra. Nao liga
     motor nenhum: o que ele escreve vai para o chat do Mac (enviar, parar, fechar, responder
     permissao/pergunta por clique repassado). O rascunho anda nos dois sentidos.
   Motor antigo (sem espelho:estado) = nada disto liga e o celular segue como era. */
(function () {
  'use strict';
  const NO_TELEFONE = !!window.SEM_ELECTRON;
  const api = window.api;
  if (!api) return;
  const qs = (sel, raiz) => $(sel, raiz || document);   // a busca do app.js: peça fixa do chat sem ler a conversa inteira

  // a pilha de baixo do chat: tudo que fica entre a conversa e a caixa de escrever
  function pilhaDe(el, soEspelho) {
    const chat = el.querySelector(':scope > .pane-chat');
    const lista = [];
    if (!chat) return lista;
    for (let n = chat.nextElementSibling; n && !n.classList.contains('pane-cmp'); n = n.nextElementSibling) {
      if (soEspelho && n.dataset.esp !== '1') continue;
      if (n.classList.contains('p-fim-base')) continue;   // o botão "ir para o fim" é desta tela, não se espelha
      lista.push(n);
    }
    return lista;
  }
  function raizesDe(P, zona, soEspelho) {
    if (zona === 'chat') return [...P.chat.children];
    return pilhaDe(P.el, soEspelho);
  }

  if (NO_TELEFONE) iniciarTelefone();
  else if (!JANELA_N) iniciarMac();   // janela extra (Dock > Nova janela) nao e espelhada

  /* =============================== MAC =============================== */
  function iniciarMac() {
    if (!api.espelhoMac || !api.onEspelhoCmd) return;   // motor antigo: espelho desligado
    const PREFIXO = Math.random().toString(36).slice(2, 5) + '-';
    const LIMITE_FALAS = 160;   // historico muito antigo fica so no Mac (o resto vai inteiro)
    let seq = 0, ligado = false, relogio = 0, metaEnviada = '', forcar = true;
    const rast = new Map();      // paneId -> { P, mo, sujos:Set, ordem:{chat,pilha}, enviado:{chat:Map,pilha:Map} }

    function chave(el, vistos) {
      let k = el.dataset.ek;
      if (!k || vistos.has(k)) { k = PREFIXO + (++seq); el.dataset.ek = k; }
      vistos.add(k);
      return k;
    }
    function reescreverSrc(html) {
      // foto do disco do Mac nao abre no celular: passa pela rota do servidor (so imagem, video, audio e PDF)
      // o player usa cockpit-midia://, que so existe no Mac: vai o mesmo arquivo, sem a chave do Mac
      html = html.replace(/(\s(?:src|poster)=")cockpit-midia:\/\/arquivo\/[^"\/]+\/([^"]+)"/g, (m, a, cam) => a + '/espelho-arquivo?c=' + cam + '"');
      return html.replace(/(\s(?:src|poster)=")(file:\/\/[^"]+|\/(?:Users|private|tmp|var|Volumes)\/[^"]+)"/g, (m, a, v) => {
        let cam = v;
        if (cam.startsWith('file://')) { try { cam = decodeURI(cam.slice(7)); } catch { cam = cam.slice(7); } }
        cam = cam.replace(/&amp;/g, '&');
        return a + '/espelho-arquivo?c=' + encodeURIComponent(cam) + '"';
      });
    }
    /* O que esta fechado (ou nunca aparece) vai so como casca; o conteudo vai quando ele abre. Era quase tudo
       o que o celular baixava ao abrir, e cada passo novo mandava o grupo inteiro de novo. */
    const FECHADO = '.exec:not(.aberto) > .exec-card, .exec-it:not(.aberto) > .exec-bd, .think:not(.aberto) > .think-in, .msg.user .av';
    let inerte = null;   // copia num documento parado: nao carrega foto nem video de novo
    function serializar(el) {
      let alvo = el;
      const sel = 'input,textarea,select';
      if (el.matches(sel) || el.querySelector(sel + ',canvas,.vb-desenho,img[data-arquivo],' + FECHADO)) {
        inerte = inerte || document.implementation.createHTMLDocument('');
        alvo = inerte.importNode(el, true);
        const orig = [el, ...el.querySelectorAll(sel)].filter(x => x.matches(sel));
        const copia = [alvo, ...alvo.querySelectorAll(sel)].filter(x => x.matches(sel));
        orig.forEach((o, i) => {
          const d = copia[i]; if (!d) return;
          if (o.tagName === 'TEXTAREA') d.textContent = o.value;
          else if (o.tagName === 'SELECT') [...d.options].forEach((op, j) => op.toggleAttribute('selected', o.options[j] && o.options[j].selected));
          else if (o.type === 'checkbox' || o.type === 'radio') d.toggleAttribute('checked', o.checked);
          else d.setAttribute('value', o.value);
        });
        fotografar(el, alvo);
        for (const x of alvo.querySelectorAll(FECHADO)) x.replaceChildren();
      }
      return reescreverSrc(alvo.outerHTML);
    }

    function fotografar(el, copia) {
      // o desenho sai com as cores do tema do Mac: vai dito qual é, para o celular em outro tema acertar (celular.css)
      const escuro = /^dark/.test(document.documentElement.getAttribute('data-theme') || '') ? '1' : '0';
      for (const d of copia.querySelectorAll('.vb-desenho')) d.dataset.escuro = escuro;
      // grafico e desenho num canvas, que nao viaja no HTML: vai a foto dele
      const originais = [...el.querySelectorAll('canvas')];
      [...copia.querySelectorAll('canvas')].forEach((c, i) => {
        const url = fotoDoGrafico(originais[i]);
        if (!url) return;
        const img = inerte.createElement('img');
        img.className = 'vb-foto'; img.alt = c.getAttribute('aria-label') || ''; img.src = url;
        const lugar = c.closest('.vb-desenho'); if (lugar) lugar.removeAttribute('style');   // a altura era a do Mac
        c.replaceWith(img);
      });
      // foto de arquivo vai pelo endereco: inteira dentro do HTML o celular baixava tudo de uma vez
      for (const img of copia.querySelectorAll('img[data-arquivo]')) {
        const cam = img.dataset.arquivo;
        if (!/^data:/.test(img.getAttribute('src') || '') || !/\.(png|jpe?g|gif|webp)$/i.test(cam) || /^vps:/i.test(cam)) continue;
        img.setAttribute('src', '/espelho-arquivo?c=' + encodeURIComponent(cam) + '&v=' + (img.dataset.v || ''));
      }
    }

    function acompanhar(P) {
      let r = rast.get(P.id);
      if (r && r.P === P) return r;
      if (r) { try { r.mo.disconnect(); } catch {} }
      r = { P, sujos: new Set(), ordem: { chat: '', pilha: '' }, enviado: { chat: new Map(), pilha: new Map() }, tudo: true };
      r.mo = new MutationObserver((lista) => {
        for (const m of lista) {
          if (m.type === 'attributes' && m.attributeName === 'data-ek') continue;
          let n = m.target.nodeType === 1 ? m.target : m.target.parentElement;
          if (!n) continue;
          // entrou/saiu algo da pilha. Classe do chat (foco, trabalhando) não muda nada do que viaja
          if (n === P.el) { if (m.type === 'childList') { r.mudouOrdem = true; for (const x of m.addedNodes) if (x.nodeType === 1) r.sujos.add(x); } continue; }
          // linha nova na conversa: só ela viaja (com r.tudo, cada linha relia a conversa inteira e prendia a tela)
          if (n === P.chat) { if (m.type === 'childList') { r.mudouOrdem = true; for (const x of m.addedNodes) if (x.nodeType === 1) r.sujos.add(x); } continue; }
          let topo = null;
          if (P.chat.contains(n)) { while (n && n.parentElement !== P.chat) n = n.parentElement; topo = n; }
          else { while (n && n.parentElement !== P.el) n = n.parentElement; if (n && pilhaDe(P.el).includes(n)) topo = n; }
          if (topo) r.sujos.add(topo);
        }
        agendar();
      });
      r.mo.observe(P.el, { subtree: true, childList: true, attributes: true, characterData: true });
      rast.set(P.id, r);
      return r;
    }

    function coletarZona(P, zona, r) {
      let filhos = raizesDe(P, zona);
      if (zona === 'chat' && filhos.length > LIMITE_FALAS) {   // conta as falas: os registros do trabalho entre elas viajam fechados, só com o título
        let i = filhos.length, falas = 0;
        while (i > 0 && falas < LIMITE_FALAS) if (filhos[--i].classList.contains('msg')) falas++;
        filhos = filhos.slice(i);
      }
      const vistos = new Set(), ordem = [], html = {};
      const env = r.enviado[zona];
      for (const f of filhos) {
        const k = chave(f, vistos);
        ordem.push(k);
        if (forcar || r.tudo || r.sujos.has(f) || !env.has(k)) {
          const h = serializar(f);
          if (forcar || env.get(k) !== h) { env.set(k, h); html[k] = h; }
        }
      }
      for (const k of [...env.keys()]) if (!vistos.has(k)) env.delete(k);
      const assinatura = ordem.join(',');
      if (!forcar && assinatura === r.ordem[zona] && !Object.keys(html).length) return null;
      r.ordem[zona] = assinatura;
      return { paneId: P.id, zona, ordem, html };
    }

    function metaAtual() {
      const ordemAbas = [...document.querySelectorAll('#abasLista > [data-aid]')].map(e => e.dataset.aid);
      const lista = ordemAbas.map(aid => abas.get(aid)).filter(Boolean);
      for (const A of abas.values()) if (!lista.includes(A)) lista.push(A);
      const ps = {};
      for (const P of panes.values()) {
        if (!P || !P.el || !P.el.isConnected) continue;
        const pt = qs('.p-dot', P.el), stop = qs('.p-stop', P.el), inp = qs('.p-input', P.el);
        let espera = false; try { espera = estadoDoPainel(P).cls === 'espera'; } catch {}
        ps[P.id] = {
          engine: P.engine, model: P.model, effort: P.effort, mode: P.mode, cwd: P.cwd,
          envio: P.envio, plano: P.collaborationMode || 'default', velocidade: P.serviceTier || '', memoria: !!P.experimentalContext,
          agentes: !!agTrabalhando(P),
          titulo: (qs('.pn-txt', P.el) || {}).textContent || P.titulo || '',
          sessao: P.sessaoId || P.resumeId || '', dot: P.dotEstado || 'off', busy: !!P.busy, espera,
          dotCls: pt ? pt.className : '', stop: !!(stop && !stop.classList.contains('hidden')),
          rascunho: inp ? inp.value : '', rascunhoVisto: P.rascunhoVisto || {}, aid: P.aid,
        };
      }
      return {
        abas: lista.map(A => ({ aid: A.id, cwd: A.cwd, chats: A.ordem.filter(id => ps[id]), ativo: A.ativo })).filter(a => a.chats.length),
        abaAtiva: abaAtiva ? abaAtiva.id : '', foco: focusPane ? focusPane.id : '', panes: ps,
      };
    }

    function agendar(rapido) {
      if (!ligado || relogio) return;
      relogio = setTimeout(despejar, rapido ? 0 : 120);
    }
    function despejar() {
      relogio = 0;
      if (!ligado || !window.__cockpitPronto) return;
      const lote = { zonas: [] };
      if (forcar) lote.tudo = true;
      // chat novo entra no acompanhamento; chat fechado sai
      for (const P of panes.values()) if (P && P.el && P.el.isConnected && !ESTA_TELA) acompanhar(P);
      for (const [id, r] of rast) {
        if (panes.get(id) !== r.P || !r.P.el.isConnected) { try { r.mo.disconnect(); } catch {} rast.delete(id); continue; }
        if (!forcar && !r.tudo && !r.mudouOrdem && !r.sujos.size) continue;
        for (const zona of ['chat', 'pilha']) {
          const z = coletarZona(r.P, zona, r);
          if (z) lote.zonas.push(z);
        }
        r.sujos.clear(); r.tudo = r.mudouOrdem = false;
      }
      const meta = metaAtual(), txt = JSON.stringify(meta);
      if (forcar || txt !== metaEnviada) { metaEnviada = txt; lote.meta = meta; }
      forcar = false;
      if (lote.tudo || lote.meta || lote.zonas.length) { try { api.espelhoMac(lote); } catch (e) { console.warn('[espelho]', e); } }
    }
    // o que nao gera mudanca no DOM da conversa (titulo, bolinha, rascunho, aba) e conferido aqui
    setInterval(() => { if (ligado) agendar(); }, 600);
    document.addEventListener('input', (e) => { if (ligado && e.target.matches && e.target.matches('.p-input')) agendar(); }, true);

    function ligar() { ligado = true; forcar = true; for (const r of rast.values()) { r.enviado.chat.clear(); r.enviado.pilha.clear(); } agendar(true); }
    function desligar() {
      ligado = false; clearTimeout(relogio); relogio = 0;
      for (const r of rast.values()) { try { r.mo.disconnect(); } catch {} }
      rast.clear(); metaEnviada = '';
    }

    function acharAlvo(P, zona, ek, caminho) {
      let el = raizesDe(P, zona).find(x => x.dataset.ek === ek);
      if (!el) return null;
      for (const i of caminho || []) { el = el.children[i]; if (!el) return null; }
      return el;
    }
    // o celular fica sabendo até onde o Mac já leu: o rascunho e o envio dele saem numerados
    function jaLi(P, c) { if (c && c.n) P.rascunhoVisto = { ...P.rascunhoVisto, [c.de]: Math.max(c.n, P.rascunhoVisto?.[c.de] || 0) }; }
    async function enviarNoPainel(P, texto, anexos, depois, c) {
      if (P.g6NoTerminal) return { error: 'a conversa está aberta no Terminal. Traga de volta para escrever aqui.' };
      const inp = qs('.p-input', P.el), antes = inp ? inp.value : '';
      // abrindo ou trocando de conta: espera, em vez de deixar a mensagem parada na caixa do Mac
      const presa = () => P.trocando || P.carregandoHistorico || motoresTrocandoConta.has(P.engine);
      for (let i = 0; i < 100 && presa(); i++) await new Promise(ok => setTimeout(ok, 200));
      if (panes.get(P.id) !== P) return { error: 'este chat não está mais aberto no Mac.' };
      if (presa()) return { error: 'a conversa ainda está abrindo. Mande de novo em instantes.' };
      if (Array.isArray(anexos) && anexos.length) await anexar(P, anexos.filter(a => typeof a === 'string'));
      const escrever = (t) => { inp.value = t; inp.dispatchEvent(new Event('input', { bubbles: true })); };
      // o que ele já escreve depois desta (na caixa do celular quando ela saiu de lá, ou enquanto ela esperava aqui) volta para a caixa
      let proxima = inp && ![antes, String(texto || '')].includes(inp.value) ? inp.value : String(depois || '');
      const devolver = () => { if (proxima && !inp.value) { const t = proxima; proxima = ''; escrever(t); } };
      if (inp) escrever(String(texto || ''));
      const foi = send(P); devolver(); jaLi(P, c);
      await foi; devolver();
      return { ok: true };
    }

    /* Pedido do celular NUNCA abre caixa no Mac: confirm/alert param a tela inteira (e o espelho) até
       alguém clicar lá. A pergunta volta para o celular; no sim, o pedido vem de novo com confirmado.
       A troca dura só o começo da função, que é onde trocarMotor, escolherModo e cia. perguntam. */
    function semCaixa(c, fazer) {
      const antes = { confirm: window.confirm, alert: window.alert, prompt: window.prompt };
      let pergunta = '', erro = '', feito;
      window.confirm = (t) => { if (c.confirmado === true) return true; pergunta = String(t); return false; };
      window.alert = (t) => { erro = String(t); };
      window.prompt = () => null;
      try { feito = fazer(); } finally { Object.assign(window, antes); }
      return Promise.resolve(feito).then(() => pergunta ? { precisaConfirmar: pergunta } : erro ? { error: erro } : { ok: true });
    }
    // escolha que ele fez no celular agora: vale aqui pelas mesmas funções dos botões do Mac
    function ajustar(P, c) {
      const v = c.valor, ja = { ok: true };
      if (c.campo === 'modo') {
        const mo = (MODOS[P.engine] || []).find(m => m.id === v);
        if (!mo) return { error: 'Essa permissão não existe no Mac.' };
        return mo.id === modoDe(P).id ? ja : semCaixa(c, () => escolherModo(P, mo));
      }
      if (c.campo === 'modelo') {
        const mo = modelosDe(P).find(m => m.id === v);
        if (!mo) return { error: 'Esse modelo não está disponível no Mac.' };
        return mo.id === P.model ? ja : semCaixa(c, () => escolherModelo(P, mo));
      }
      if (c.campo === 'forca') {
        if (!esforcosDe(P).some(e => e.id === v)) return { error: 'Essa força não existe no modelo do Mac.' };
        return v === P.effort ? ja : semCaixa(c, () => trocarEsforco(P, v));
      }
      if (c.campo === 'envio') {
        const b = qs('.p-modoenvio', P.el);
        if (b && (v === 'entra' || v === 'fila') && P.envio !== v) b.click();
        return ja;
      }
      if (c.campo === 'codex') {
        if (P.engine !== 'codex') return { error: 'Este chat não é do Codex no Mac.' };
        const muda = {};
        for (const k of ['collaborationMode', 'serviceTier', 'experimentalContext']) if (v && k in v) muda[k] = v[k];
        return semCaixa(c, () => mudarEscolhasCodex(P, muda));
      }
      if (c.campo === 'resumir') { compactarConversa(P); return ja; }   // o aviso dele aparece no chat, que o celular espelha
      return { error: 'Pedido desconhecido.' };
    }
    async function executar(c) {
      const P = c.paneId ? panes.get(c.paneId) : null;
      const semChat = { error: 'Este chat não está mais aberto no Mac.' };
      switch (c.tipo) {
        case 'ligar': ligar(); return { ok: true };
        case 'desligar': desligar(); return { ok: true };
        case 'enviar': return P ? enviarNoPainel(P, c.texto, c.anexos, c.depois, c) : semChat;
        // o cartão de erro de conta tocado no celular: quem tem as contas é o Mac
        case 'contas': { const e = await api.contasClaudeEstado(false); return { ok: true, contas: ((e && e.contas) || []).map(x => ({ id: x.id, email: x.email, ativa: x.ativa, estado: x.estado })) }; }
        case 'usarConta': return (await api.contasClaudeUsar(String(c.conta || ''))) || { ok: true };
        case 'rascunho': {
          if (!P) return semChat;
          const inp = qs('.p-input', P.el);
          jaLi(P, c);
          if (inp && inp.value !== String(c.texto || '')) { inp.value = String(c.texto || ''); inp.dispatchEvent(new Event('input', { bubbles: true })); }
          return { ok: true };
        }
        case 'clique': {
          let el = P && acharAlvo(P, c.zona, c.ek, c.caminho);
          while (el && !el.click) el = el.parentElement;   // alvo dentro de um desenho (SVG): vale quem esta em volta
          if (!el) return { error: 'Isto mudou no Mac antes do toque chegar. Tente de novo.' };
          P.respostaDoBotao = null;   // botão que ainda pergunta depois de esperar deixa aqui a promessa dele
          return semCaixa(c, () => {
            for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
              const Ev = t.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent;
              el.dispatchEvent(new Ev(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
            }
            el.click();
            return P.respostaDoBotao;
          });
        }
        case 'pegar': {   // o celular abre nele mesmo e pede so o que o desenho nao leva (nada abre aqui)
          const el = P && acharAlvo(P, c.zona, c.ek, c.caminho);
          if (!el || !el.paraCelular) return { error: 'Isto mudou no Mac antes do toque chegar. Tente de novo.' };
          return { ok: true, dados: await el.paraCelular(c.acao) };
        }
        case 'valor': {
          const el = P && acharAlvo(P, c.zona, c.ek, c.caminho);
          if (!el || !('value' in el)) return { error: 'O campo mudou no Mac.' };
          el.value = String(c.valor || '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return { ok: true };
        }
        case 'tecla': {
          const el = P && acharAlvo(P, c.zona, c.ek, c.caminho);
          if (!el) return { error: 'O campo mudou no Mac.' };
          return semCaixa(c, () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: c.key || 'Enter', bubbles: true, cancelable: true })); });
        }
        case 'parar': { if (!P) return semChat; const b = qs('.p-stop', P.el); if (b) b.click(); return { ok: true }; }
        case 'fechar': if (!P) return { ok: true }; await closePane(P.id, true); return { ok: true };
        case 'motor': if (!P) return semChat; return semCaixa(c, () => trocarMotor(P, c.motor));
        case 'ajuste': return P ? ajustar(P, c) : semChat;
        case 'novoChat': {
          const A = abaDoCaminho(c.cwd || HOME, true);
          const Q = newPane({ engine: c.engine, cwd: c.cwd || A.cwd, aba: A, model: c.model, effort: c.effort, mode: c.mode, collaborationMode: c.collaborationMode });
          if (c.envio === 'entra' || c.envio === 'fila') { Q.envio = c.envio; Q.pintarEnvio(); }
          const foi = c.texto || (c.anexos || []).length ? await enviarNoPainel(Q, c.texto, c.anexos) : null;
          if (foi && foi.error) { await closePane(Q.id, true); return foi; }   // o celular manda de novo e o Mac abre outro
          if (panes.get(Q.id) !== Q) return { error: 'este chat foi fechado no Mac.' };
          return { ok: true, paneId: Q.id };
        }
        case 'abrirSessao': {
          const s = c.s || {};
          if (!s.id || !s.engine) return { error: 'Conversa sem identificação.' };
          await openSession(s);
          const Q = [...panes.values()].find(q => q.engine === s.engine && (q.resumeId === s.id || q.sessaoId === s.id)) || focusPane;
          const foi = Q && (c.texto || (c.anexos || []).length) ? await enviarNoPainel(Q, c.texto, c.anexos) : null;
          return foi && foi.error ? foi : { ok: true, paneId: Q && panes.get(Q.id) === Q ? Q.id : '' };
        }
      }
      return { error: 'Pedido desconhecido.' };
    }
    api.onEspelhoCmd(async (c) => {
      if (!c || typeof c !== 'object') return;
      let r;
      try { r = await executar(c); } catch (e) { r = { error: (e && e.message) || String(e) }; }
      if (c.id && api.espelhoResposta) { try { api.espelhoResposta(c.id, r || { ok: true }); } catch {} }
      agendar(true);
    });
    // tela recarregada (tela viva): o main religa o espelho se tiver celular olhando
    const ola = () => { try { api.espelhoMac({ ola: true }); } catch {} };
    if (window.__cockpitPronto) ola(); else window.addEventListener('cockpit:pronto', ola);
  }

  /* ============================= CELULAR ============================= */
  function iniciarTelefone() {
    // quem descobre se o Mac sabe espelhar e o getConfig do web.js, que roda DEPOIS deste
    // arquivo carregar: por isso tudo comeca so quando a tela termina de abrir. O pedido dos
    // chats ja sai agora, junto com os da abertura, e a resposta espera a tela
    if (!api.espelhoEstado || !api.espelhoCmd) return;
    const cedo = api.espelhoEstado({ desde: 0 }).catch(() => null);
    const ir = () => { if (window.ESPELHO) telefone(cedo); };
    if (window.__cockpitPronto) ir(); else window.addEventListener('cockpit:pronto', ir, { once: true });
  }
  function telefone(cedo) {
    const mapa = new Map();          // id do chat no Mac -> painel do celular
    let versao = 0, emSinc = false, sincDeNovo = false, pronto = false;
    let escondidoDesde = 0, focoPendente = '', locaisPorTrocar = new Map();
    let criando = false, ultimaMeta = null;
    let abrindo = 0, quieto = 0;   // chats daqui que o Mac ainda abre; até quando um chat do Mac nasce por trás
    const ultimoRascunhoMac = new Map(), digitouEm = new Map();
    // cada rascunho daqui sai numerado: enquanto o Mac não leu o último, o texto dele é velho e não entra na caixa
    const APARELHO = Math.random().toString(36).slice(2, 8), rascunhoSaiu = new Map(); let nRascunho = 0;
    const numerar = (mid) => { rascunhoSaiu.set(mid, ++nRascunho); return nRascunho; };
    const soltarSeFalhar = (mid, n, ida) => ida.then((r) => { if ((!r || r.error) && rascunhoSaiu.get(mid) === n) rascunhoSaiu.delete(mid); return r; });   // não chegou: volta a valer o do Mac
    const esperando = new Set();   // 22/12: envios sem resposta: { P, texto, anexos, bolha }
    // parar, fechar e trocar de motor nao tem quem olhe a resposta: se o cano cair, ele precisa saber
    const cmd = (o, vez) => api.espelhoCmd(o, vez).catch(e => {
      const erro = (e && e.message) || 'O Mac não respondeu.';
      const P = o && ['parar', 'fechar', 'motor'].includes(o.tipo) && mapa.get(o.paneId);
      if (P) { try { avisoTemp(P, erro, true); } catch {} }
      return { error: erro, incerto: !!(e && e.incerto) };
    });
    const doMac = (P) => P && P.espelho;
    const painelDoEl = (el) => { const id = el && el.dataset.id; return id ? panes.get(id) : null; };

    // as contas do Claude do Mac, para escolher em qual os próximos chats rodam
    async function contasNoCelular(P) {
      const r = await cmd({ tipo: 'contas' });
      if (!r || r.error || !Array.isArray(r.contas)) { avisoTemp(P, (r && r.error) || 'Não consegui ler as contas.', true); return; }
      const m = novoMenu(P);
      m.appendChild(tituloPopup('Conta do Claude'));
      for (const c of r.contas) {
        m.appendChild(elItem({ nome: c.email || 'Conta do Claude', on: c.ativa, tag: c.estado === 'suspensa' ? 'suspensa' : c.estado ? 'entrar no Mac' : '', off: !!c.estado }, async () => {
          if (c.ativa) return;
          avisoTemp(P, 'Testando a conta…');   // o Mac só troca se ela responder
          const x = await cmd({ tipo: 'usarConta', conta: c.id });
          avisoTemp(P, x && x.error ? x.error : 'Conta trocada' + (c.email ? ' para ' + c.email : ''), !!(x && x.error));
        }));
      }
    }

    // ---- receber ----
    async function sincronizar(inicio) {
      if (emSinc) { sincDeNovo = true; return; }
      emSinc = true;
      try {
        const r = await (cedo || api.espelhoEstado({ desde: inicio ? 0 : versao }));
        if (cedo) { cedo = null; sincDeNovo = true; }   // o que mudou entre o pedido e agora
        if (!r || r.error) { semNoticia(); return; }
        aplicar(r);
      } catch (_) { semNoticia(); /* a ponte ja mostra a conexao caida */ }
      finally {
        emSinc = false;
        if (sincDeNovo) { sincDeNovo = false; sincronizar(); }
      }
    }
    /* Ate os chats chegarem fica a capa de abertura (index-web.html). A "Nova aba" so entra se o Mac nao tem
       chat aberto ou nao respondeu; nesse caso pergunta de novo ate ele responder. */
    let perguntando = 0;
    // so se ainda nao estiver na tela: aberta de novo, apagava o motor e a pasta que ele ja escolheu
    const folhaVazia = () => { if (!panes.size && qs('#novaAba')?.classList.contains('hidden')) telaNovaAba(true); };
    function semNoticia() {
      if (pronto) return;
      folhaVazia();
      window.dispatchEvent(new CustomEvent('cockpit:tirar-capa'));
      clearTimeout(perguntando); perguntando = setTimeout(() => { if (!pronto) sincronizar(true); }, 3000);
    }
    function aplicar(r, aoVivo) {
      if (r.meta) aplicarMeta(r.meta);
      let faltou = false;
      animar = !!aoVivo && !r.tudo && !document.hidden;
      try { for (const z of r.zonas || []) if (aplicarZona(z) === false) faltou = true; }
      finally { animar = false; }
      if (typeof r.v === 'number') versao = r.v;
      if (faltou) { versao = 0; sincDeNovo = true; }
    }

    function aplicarMeta(meta) {
      ultimaMeta = meta;
      const vivos = new Set(Object.keys(meta.panes || {}));
      // 1) chats que fecharam no Mac saem daqui
      for (const [mid, P] of [...mapa]) {
        if (vivos.has(mid) && panes.get(P.id) === P) continue;
        mapa.delete(mid);
        if (panes.get(P.id) !== P) continue;
        // 22/12: tem envio daqui esperando (ou que acabou de voltar para a caixa): o chat fica, solto do Mac
        if (P._fila?.n || (P._fila?.voltou && (qs('.p-input', P.el)?.value || P.anexos.length))) {
          P.espelho = null; P._mid = null; P.el.classList.remove('espelho'); continue;
        }
        try { closePane(P.id, true); } catch {}
      }
      // 2) abas e chats na mesma ordem do Mac
      // enquanto ele escreve, ou enquanto o chat que ele abriu aqui não virou o do Mac, o novo nasce por trás: na frente, partia o texto em dois
      const porTras = !!focusPane && (abrindo > 0 || Date.now() < quieto);
      criando = true;
      try {
        for (const a of meta.abas || []) {
          let A = null;
          for (const mid of a.chats) { const Q = mapa.get(mid); if (Q && abaDe(Q)) { A = abaDe(Q); break; } }
          for (const mid of a.chats) {
            const m = meta.panes[mid]; if (!m) continue;
            let P = mapa.get(mid);
            if (P && A && abaDe(P) !== A) { mapa.delete(mid); try { closePane(P.id, true); } catch {} P = null; }
            if (!P) {
              if (!A) A = novaAbaProjeto(a.cwd || m.cwd || HOME);
              P = newPane({ engine: m.engine, aba: A, cwd: m.cwd || a.cwd, model: m.model, effort: m.effort, mode: m.mode, titulo: m.titulo, porTras });
              P.espelho = mid;
              P.el.classList.add('espelho');
              mapa.set(mid, P);
              const vazio = qs('.pane-empty', P.chat); if (vazio && !vazio.dataset.ek) vazio.remove();
            }
          }
          if (A) {
            const ordem = a.chats.map(mid => mapa.get(mid)).filter(Boolean).map(P => P.id);
            const extras = A.ordem.filter(id => !ordem.includes(id));   // chat novo feito aqui, ainda local
            const nova = [...ordem, ...extras];
            if (nova.join() !== A.ordem.join() && !(porTras && extras.length)) {
              const meio = innerWidth / 2, naTela = A === abaAtiva && A.ordem.map(id => panes.get(id)).find(q => { const c = q?.el.getBoundingClientRect(); return c && c.left <= meio && c.right > meio; });
              A.ordem = nova; try { remontarEspaco(A); } catch {}
              if (naTela) enquadrarChatComProximo(naTela);   // entrou um à esquerda: o que ele está vendo segue na tela
            }
            const at = mapa.get(a.ativo); if (at && !A.ativo) A.ativo = at.id;
            try { pintarAba(A); } catch {}
          }
        }
      } finally { criando = false; }
      // 3) cada chat com a cara do Mac
      for (const [mid, P] of mapa) {
        const m = meta.panes[mid]; if (!m) continue;
        if (m.engine && P.engine !== m.engine) { P.engine = m.engine; try { fillModels(P); } catch {} }
        // a escolha feita no Mac aparece aqui: modelo, força, permissão, Entra/Fila e as do Codex
        if (m.model && P.model !== m.model) { P.model = m.model; try { fillModels(P); } catch {} P.model = m.model; }
        if (m.effort) P.effort = m.effort;
        if (m.mode) P.mode = m.mode;
        if (m.envio && P.envio !== m.envio) { P.envio = m.envio; try { P.pintarEnvio(); } catch {} }
        P.collaborationMode = m.plano || 'default'; P.serviceTier = m.velocidade || ''; P.experimentalContext = !!m.memoria;
        P.agentesMac = !!m.agentes;
        try { paintEngine(P); pintarModo(P); } catch {}
        P.sessaoId = m.sessao || null; P.resumeId = m.sessao || null;
        if ((m.titulo || '') !== (P.titulo || '')) { P.titulo = m.titulo || ''; try { pintarNome(P); } catch {} }
        P.busy = !!m.busy; P.dotEstado = m.dot;
        P.el.classList.toggle('ocupado', m.dot === 'busy');
        const pt = qs('.p-dot', P.el); if (pt && m.dotCls) pt.className = m.dotCls;
        const st = qs('.p-stop', P.el); if (st) st.classList.toggle('hidden', !m.stop);
        P.esperaMac = !!m.espera;
        const A = abaDe(P); if (A) { try { pintarAba(A); } catch {} }
        aplicarRascunho(mid, P, m.rascunho || '');
      }
      trocarLocais();   // 4)
      // primeira vez: abre no chat que esta na frente no Mac
      if (!pronto) {
        pronto = true;
        folhaVazia();
        seguirFocoDoMac();
        window.dispatchEvent(new CustomEvent('cockpit:tirar-capa'));
        // os chats do Mac ja estao na tela: o mobile.js repoe o anexo guardado e o envio pendente
        window.dispatchEvent(new CustomEvent('cockpit:espelho-pronto'));
      } else if (mapa.size && qs('#novaAba[data-travada="1"]:not(.hidden)')) seguirFocoDoMac();   // nao havia chat nenhum e o Mac abriu um: ele aparece
    }
    // chat criado aqui que o Mac acabou de abrir: troca o local pelo espelhado. Roda também na resposta do Mac: o desenho pode ter vindo antes dela, e sem mudança não vem outro
    function trocarLocais() {
      for (const [mid, local] of [...locaisPorTrocar]) {
        const P = mapa.get(mid); if (!P) continue;
        locaisPorTrocar.delete(mid);
        if (local?._fila) {   // o que ainda espera resposta muda de chat junto
          P._fila = local._fila;
          for (const it of esperando) if (it.P === local) { it.P = P; if (it.bolha) { it.bolha.jaVista = true; P.chat.appendChild(it.bolha); } }
          for (const el of P.chat.querySelectorAll(':scope > .msg.user[data-ek]')) darLugar(P, el);   // a de verdade pode ter chegado antes
        }
        const naFrente = !focusPane || focusPane === local;   // ele já foi para outro chat: não puxa de volta
        if (local && panes.get(local.id) === local) { levarRascunho(local, P); try { closePane(local.id, true); } catch {} }
        if (naFrente) focoPendente = mid;
      }
      if (focoPendente && mapa.has(focoPendente)) { focar(mapa.get(focoPendente)); focoPendente = ''; }
    }
    // a próxima, que ele já começou a escrever no chat daqui, vai para o do Mac sem fechar o teclado. A foto também, até a que ainda sobe (movimento.js)
    function levarRascunho(de, para) {
      const r = rascunhoDoChat(de), cx = qs('.p-input', de.el), digitava = document.activeElement === cx, subindo = qs('.mv-subindo', de.el);
      de.virou = para;
      if (r) { cx.value = ''; de.anexos = []; reporRascunho(para, r); }
      if (subindo) qs('.pane-cmp', para.el)?.prepend(subindo);
      if (digitava) { focar(para); qs('.p-input', para.el)?.focus({ preventScroll: true }); }
    }
    function focar(P) {
      if (!P || panes.get(P.id) !== P) return;
      const A = abaDe(P);
      try { if (A && abaAtiva !== A) ativarAbaProjeto(A); } catch {}
      try { setFocus(P); } catch {}
      try { const na = qs('#novaAba'); if (na && !na.classList.contains('hidden')) { na.dataset.travada = ''; na.classList.add('hidden'); } } catch {}
      setTimeout(() => { try { P.chat.scrollTop = P.chat.scrollHeight; } catch {} }, 30);
    }
    function seguirFocoDoMac() {
      if (!ultimaMeta) return;
      const P = mapa.get(ultimaMeta.foco) || mapa.values().next().value;
      if (P) focar(P);
    }

    const rascunhoEsperando = new Map();
    function aplicarRascunho(mid, P, texto) {
      if (ultimoRascunhoMac.get(mid) === texto) return;
      // o que ja foi mandado daqui e ainda espera resposta nao volta para a caixa pelo rascunho do Mac
      for (const it of esperando) if (it.P === P && it.texto === texto) return;
      const inp = qs('.p-input', P.el);
      if (!inp || inp.value === texto) { ultimoRascunhoMac.set(mid, texto); return; }
      const lido = ultimaMeta?.panes?.[mid]?.rascunhoVisto;   // Mac de antes desta versão não manda
      if (lido && (rascunhoSaiu.get(mid) || 0) > (lido[APARELHO] || 0)) return;   // o Mac avisa quando ler, e isto roda de novo
      // ele esta digitando aqui agora: o Mac so esta ecoando o que veio daqui, nao atropela.
      // Mas o que o Mac escreveu de verdade entra assim que ele parar de digitar aqui.
      const falta = 2500 - (Date.now() - (digitouEm.get(mid) || 0));
      if (falta > 0) {
        clearTimeout(rascunhoEsperando.get(mid));
        rascunhoEsperando.set(mid, setTimeout(() => {
          const m = ultimaMeta && ultimaMeta.panes && ultimaMeta.panes[mid];
          if (m && mapa.get(mid) === P) aplicarRascunho(mid, P, m.rascunho || '');
        }, falta + 50));
        return;
      }
      ultimoRascunhoMac.set(mid, texto);
      inp.value = texto;
      inp.style.height = 'auto'; inp.style.height = Math.min(inp.scrollHeight, 190) + 'px';
    }

    function deHtml(h) {
      const t = document.createElement('template');
      t.innerHTML = h;
      return t.content.firstElementChild;
    }
    // troca so o que mudou: o que gira (icone de trabalhando, spinner) nao recomeca a cada pedaco.
    // animar = pedaco ao vivo da resposta: o texto que cresceu ganha um <span class="mv-pal"> que
    // surge suave (movimento.css), como no app do Claude. Esses spans so existem aqui no celular;
    // por isso os filhos sao lidos "logicamente" (texto + spans que o seguem = um texto so).
    let animar = false;
    function grupos(el) {
      const g = [];
      for (const n of [...el.childNodes]) {
        if (n.nodeType === 1 && n.dataset && n.dataset.mvf === '1' && g.length && g[g.length - 1].n.nodeType === 3) g[g.length - 1].f.push(n);
        else if (n.nodeType === 1 && n.dataset && n.dataset.mvf === '1') { const t = document.createTextNode(n.textContent); n.replaceWith(t); g.push({ n: t, f: [] }); }
        else g.push({ n, f: [] });
      }
      return g;
    }
    function crescerTexto(item, novo) {
      const agora = Date.now();
      const atual = item.n.nodeValue + item.f.map(x => x.textContent).join('');
      if (novo === atual) return;
      if (!animar || !novo.startsWith(atual)) { item.n.nodeValue = novo; item.f.forEach(x => x.remove()); return; }
      // pedacos que ja terminaram de surgir voltam a ser texto comum
      while (item.f.length && agora - item.f[0].__t > 700) { item.n.nodeValue += item.f[0].textContent; item.f.shift().remove(); }
      const sp = document.createElement('span');
      sp.dataset.mvf = '1'; sp.className = 'mv-pal'; sp.__t = agora;
      sp.textContent = novo.slice(atual.length);
      (item.f.length ? item.f[item.f.length - 1] : item.n).after(sp);
      item.f.push(sp);
    }
    function surgir(n) {
      if (!animar || !n.animate) return;
      n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
    }
    function morfar(a, b) {
      if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b); return; }
      if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
      for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
      for (const at of [...b.attributes]) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
      if ((a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && document.activeElement !== a) {
        const v = a.tagName === 'TEXTAREA' ? b.textContent : (b.getAttribute('value') || '');
        if (a.value !== v) a.value = v;
        if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
      }
      const ag = grupos(a), bc = [...b.childNodes];
      for (let i = 0; i < bc.length; i++) {
        const item = ag[i], bn = bc[i];
        if (!item) {
          if (animar && bn.nodeType === 3 && bn.nodeValue.trim()) {
            const sp = document.createElement('span'); sp.dataset.mvf = '1'; sp.className = 'mv-pal'; sp.__t = Date.now();
            sp.textContent = bn.nodeValue; a.appendChild(document.createTextNode('')); a.appendChild(sp);
          } else { a.appendChild(bn); if (bn.nodeType === 1) surgir(bn); }
          continue;
        }
        if (item.n.nodeType === 3 && bn.nodeType === 3) { crescerTexto(item, bn.nodeValue); continue; }
        item.f.forEach(x => x.remove());
        morfar(item.n, bn);
      }
      for (let i = bc.length; i < ag.length; i++) { ag[i].f.forEach(x => x.remove()); ag[i].n.remove(); }
    }

    function aplicarZona(z) {
      const P = mapa.get(z.paneId);
      if (!P || panes.get(P.id) !== P) return true;
      const chat = P.chat;
      const noFim = P.noFim !== false;   // quem está no fim; subir com o dedo solta (ligarIrAoFim, app.js)
      const atuais = new Map();
      for (const e of raizesDe(P, z.zona, true)) if (e.dataset.ek) atuais.set(e.dataset.ek, e);
      const html = z.html || {};
      const novos = [];
      let faltou = false;
      for (const k of z.ordem) {
        let el = atuais.get(k);
        if (html[k] != null) {
          const novo = deHtml(html[k]);
          if (!novo) continue;
          if (z.zona === 'pilha') novo.dataset.esp = '1';
          if (el) { morfar(el, novo); if (!el.isConnected) el = novo; }
          else el = novo;
        }
        if (!el) { faltou = true; continue; }
        novos.push(el);
      }
      const ficam = new Set(novos);
      for (const e of atuais.values()) if (!ficam.has(e)) e.remove();
      const chegaram = z.zona === 'chat' ? novos.filter(e => !atuais.has(e.dataset.ek) && e.matches('.msg.user')) : [];
      if (z.zona === 'chat') {
        // o que esta tela escreveu sozinha (aviso de erro do envio) fica embaixo de tudo
        const proprios = [...chat.children].filter(e => !e.dataset.ek && !e.classList.contains('pane-empty'));
        chat.querySelectorAll(':scope > .pane-empty:not([data-ek])').forEach(e => e.remove());
        let ref = chat.firstChild;
        for (const el of novos) {
          if (el !== ref) chat.insertBefore(el, ref);
          ref = el.nextSibling;
        }
        for (const e of proprios) chat.appendChild(e);
        for (const el of chegaram) darLugar(P, el);
        // acompanhar a resposta deslizando (movimento.js); sem ele, pula direto pro fim
        if (noFim) { if (animar && window.MV && window.MV.seguirFim) window.MV.seguirFim(chat); else chat.scrollTop = chat.scrollHeight; }
      } else {
        const cmp = P.el.querySelector(':scope > .pane-cmp');
        for (const el of novos) if (el.nextElementSibling !== cmp || el.parentElement !== P.el) P.el.insertBefore(el, cmp);
        // a ordem relativa entre eles
        let ref = cmp;
        for (let i = novos.length - 1; i >= 0; i--) { if (novos[i].nextElementSibling !== ref) P.el.insertBefore(novos[i], ref); ref = novos[i]; }
        // sem pergunta aberta, a próxima volta a começar com o plano numa linha (mobile.js)
        if (!novos.some(n => n.classList.contains('pane-perguntas'))) P.el.classList.remove('plano-aqui');
      }
      return !faltou;
    }

    api.onEspelho && api.onEspelho((lote) => {
      if (!pronto && !lote.tudo) return;
      if (lote.antes !== versao && !lote.tudo) { sincronizar(); return; }
      aplicar(lote, true);
    });

    // ---- mandar ----
    /* 22/12: sem conexao a mensagem sai da caixa e fica na conversa com o relogio, num balao
       provisorio, ate o do Mac chegar. Varias vao na ordem: cada chat tem a sua fila. */
    const semCano = () => !!window.CANO && !window.CANO.ligado();
    function mostrarEsperando(it) {
      const P = it.P;
      if (panes.get(P.id) !== P) return;
      if (it.bolha && semCano()) window.marcarEsperandoConexao?.(it.bolha);
      if (it.bolha && it.bolha.isConnected) return;
      if (!it.bolha) {
        const d = document.createElement('div'); d.className = 'msg user ck-provisorio';
        d.innerHTML = '<div class="msg-role">Você<span class="msg-hora"></span></div><div class="msg-anx hidden"></div><div class="msg-body"></div>';
        qs('.msg-hora', d).textContent = horaCurta(Date.now());
        for (const a of it.anexos) { const cx = qs('.msg-anx', d); cx.classList.remove('hidden'); cx.appendChild(fichaAnexo(a, false, null, P)); }
        const corpo = qs('.msg-body', d); corpo.textContent = it.texto; corpo.classList.toggle('hidden', !it.texto);
        if (semCano()) window.marcarEsperandoConexao?.(d);
        it.bolha = d;
      }
      const vazio = qs('.pane-empty', P.chat); if (vazio && !vazio.dataset.ek) vazio.remove();
      P.chat.appendChild(it.bolha);
      P.chat.scrollTop = P.chat.scrollHeight;
    }
    function tirarEsperando(it) { it.bolha?.remove(); it.bolha = null; if (it.entregue) esperando.delete(it); }
    const semEspaco = (t) => t.replace(/\s+/g, '');
    // chegou o balao de verdade, vindo do Mac: o provisorio sai na hora, sem aparecer dobrado
    function darLugar(P, el) {
      const dito = qs('.msg-body', el)?.textContent || '';
      for (const it of esperando) {
        if (it.P !== P || !it.bolha) continue;
        if (it.texto.trim() ? !semEspaco(dito).includes(semEspaco(it.texto)) : !qs('.msg-anx:not(.hidden)', el)) continue;
        if (P._mvFixa === it.bolha) P._mvFixa = el;
        el.jaVista = true;
        tirarEsperando(it);
        return;
      }
    }
    window.addEventListener('cockpit:cano', () => { for (const it of esperando) if (!it.entregue) mostrarEsperando(it); });

    const enviarOriginal = window.send;
    window.send = async function (P, textoProg, opcoes) {
      if (!P || criando) return enviarOriginal.apply(this, arguments);
      const programatico = typeof textoProg === 'string';
      const inp = qs('.p-input', P.el);
      const texto = programatico ? textoProg : (inp ? inp.value : '');
      const guardados = programatico ? [] : (P.anexos || []).filter(a => a && a.path);
      const anexos = guardados.map(a => a.path);
      const temAlgo = !!texto.trim() || !!anexos.length;
      // chat aberto aqui no celular (ainda sem dono no Mac): o Mac abre um igual e manda
      if (!doMac(P) && !P._mid && !temAlgo) return enviarOriginal.apply(this, arguments);
      const retorno = (ok) => (opcoes && opcoes.ajustes ? { ok } : undefined);
      const fila = P._fila || (P._fila = { n: 0, ultima: Promise.resolve(true), voltou: '' });
      const item = { P, texto, anexos: guardados, bolha: null };
      const pendente = temAlgo && !programatico ? window.Pendentes?.anotar(P, texto, guardados) : null;
      if (!programatico && inp) {
        inp.value = ''; inp.style.height = 'auto';
        P.anexos = []; try { pintarAnexos(P); } catch {}
        if (doMac(P)) { clearTimeout(relogiosRascunho.get(P.espelho)); ultimoRascunhoMac.set(P.espelho, ''); digitouEm.set(P.espelho, 0); }
        window.dispatchEvent(new CustomEvent('cockpit:salvar-rascunhos'));
      }
      if (temAlgo && !programatico) {
        esperando.add(item);
        // 29/12: aparece na hora, sempre. O Mac ocupado leva segundos, e ela sumia da caixa e só surgia depois, do nada
        mostrarEsperando(item);
        setTimeout(() => { if (item.bolha && !item.entregue) window.marcarEnviando?.(item.bolha); }, 1500);
      }
      const mandar = async () => {
        const Q = item.P, mid = Q.espelho || Q._mid;
        if (mid) {
          const n = numerar(mid);
          return soltarSeFalhar(mid, n, cmd({ tipo: 'enviar', paneId: mid, texto, anexos, depois: Q.espelho ? qs('.p-input', Q.el)?.value : '', n, de: APARELHO }, pendente?.vez));
        }
        const fio = Q.sessaoId || Q.resumeId;
        abrindo++;
        const r = await cmd(fio
          ? { tipo: 'abrirSessao', s: { id: fio, engine: Q.engine, cwd: Q.cwd, file: Q.sessaoFile || '' }, texto, anexos }
          : { tipo: 'novoChat', engine: Q.engine, cwd: Q.cwd, model: Q.model, effort: Q.effort, mode: Q.mode,
            collaborationMode: Q.collaborationMode, envio: Q.envioEscolhido ? Q.envio : undefined, texto, anexos }, pendente?.vez);
        abrindo--; quieto = Date.now() + 3000;   // a troca vem logo atrás
        if (!r || r.error) return r;
        if (!r.paneId) return { error: 'sem resposta' };
        Q._mid = r.paneId;
        locaisPorTrocar.set(r.paneId, Q);
        trocarLocais();
        sincronizar();
        return r;
      };
      // um de cada vez: se o de antes voltou para a caixa, este volta junto, na ordem
      fila.n++;
      const vez = fila.ultima.then(async (foi) => (foi ? (await mandar()) || { error: 'sem resposta' } : { error: 'a anterior não foi', junto: true }));
      fila.ultima = vez.then(r => !r.error);
      const r = await vez;
      const Q = item.P;
      const deuCerto = !r.error;
      if (deuCerto) {
        fila.voltou = '';
        item.entregue = true;
        // o balao do Mac costuma chegar DEPOIS da resposta: o provisorio espera por ele (e nao para sempre)
        if (item.bolha) setTimeout(() => tirarEsperando(item), 4000); else esperando.delete(item);
      } else {
        tirarEsperando(item); esperando.delete(item);
        devolver(Q, item, r, programatico);
      }
      pendente?.fim();
      if (!--fila.n) fila.ultima = Promise.resolve(true);
      return retorno(deuCerto);
    };
    // nao foi: texto e foto voltam para a caixa, na ordem em que ele mandou, antes do que escreveu depois
    function devolver(P, item, r, programatico) {
      const campo = qs('.p-input', P.el);
      if (!programatico && campo) {
        const fila = P._fila;
        const antes = fila.voltou && campo.value.startsWith(fila.voltou) ? fila.voltou : '';
        const depois = campo.value.slice(antes.length).replace(/^\n+/, '');
        fila.voltou = [antes, item.texto].filter(Boolean).join('\n\n');
        campo.value = [fila.voltou, depois].filter(Boolean).join('\n\n');
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        for (const a of item.anexos) if (!P.anexos.some(x => x.path === a.path)) P.anexos.push(a);
        try { pintarAnexos(P); } catch {}
        window.dispatchEvent(new CustomEvent('cockpit:salvar-rascunhos'));
      }
      if (r.junto) return;
      try { avisoTemp(P, r.incerto ? r.error : 'Não consegui mandar para o Mac: ' + r.error, true); } catch {}
    }

    // pedido que pode precisar de um sim ou falhar: quem pergunta e quem avisa é o celular
    async function pedir(P, o) {
      let r = await cmd(o);
      if (r && r.precisaConfirmar) {
        if (!confirm(r.precisaConfirmar)) return false;
        r = await cmd({ ...o, confirmado: true });
      }
      if (!r || r.error) { try { avisoTemp(P, (r && r.error) || 'O Mac não respondeu.', true); } catch {} sincronizar(); return false; }
      return true;
    }

    /* O que ele escolhe aqui vale no Mac. Só vai quando ele mexe no botão: nunca junto com a mensagem
       nem na abertura, senão a escolha velha deste aparelho trocaria a do Mac. */
    const ajustar = (P, campo, valor) => pedir(P, { tipo: 'ajuste', paneId: P.espelho, campo, valor });
    const vaiAoMac = (nome, fazer) => {
      const daqui = window[nome];
      window[nome] = function (P, ...resto) { return doMac(P) ? fazer(P, ...resto) : daqui.apply(this, [P, ...resto]); };
    };
    vaiAoMac('escolherModo', async (P, mo) => { if (mo.id !== modoDe(P).id && await ajustar(P, 'modo', mo.id)) { P.mode = mo.id; pintarModo(P); } });
    vaiAoMac('escolherModelo', async (P, mo) => { if (mo.id !== P.model && await ajustar(P, 'modelo', mo.id)) { P.model = mo.id; fillModels(P); } });
    vaiAoMac('trocarEsforco', async (P, id) => {
      if (id === P.effort) return true;
      const foi = await ajustar(P, 'forca', id);
      if (foi) P.effort = id;
      return foi;                                             // false: a barra volta para onde estava
    });
    vaiAoMac('mudarEscolhasCodex', async (P, muda) => {       // plano, velocidade e memória do Codex
      const antes = {};
      for (const k in muda) antes[k] = P[k];
      Object.assign(P, muda); pintarControlesCodex(P);
      if (!await ajustar(P, 'codex', muda)) { Object.assign(P, antes); pintarControlesCodex(P); }
    });
    vaiAoMac('compactarConversa', (P) => ajustar(P, 'resumir'));

    // o X da pasta fecha no Mac também, com uma pergunta só para a pasta inteira
    const fecharAbaDaqui = window.fecharAba;
    window.fecharAba = async function (A) {
      const chats = A ? A.ordem.map(id => panes.get(id)).filter(Boolean) : [];
      if (!chats.some(doMac)) return fecharAbaDaqui.apply(this, arguments);
      const ocupados = chats.filter(q => q.busy || q.esperaMac || q.agentesMac).length;
      if (ocupados && !confirm(perguntaDeFecharPasta(ocupados))) return;
      let falha = '';
      for (const q of chats) {
        if (!doMac(q)) { if (panes.get(q.id) === q) closePane(q.id, true); continue; }
        const r = await cmd({ tipo: 'fechar', paneId: q.espelho });   // um por vez: cada um entra no "reabrir" do Mac
        if (!r || r.error) falha = (r && r.error) || 'sem resposta';
      }
      if (falha) alert('Não consegui fechar a pasta no Mac: ' + falha);
      sincronizar();
    };

    // abrir conversa pela gaveta: quem abre e o Mac, e aqui so leva ate ela
    const abrirOriginal = window.openSession;
    window.openSession = async function (s, el) {
      if (!s || criando) return abrirOriginal.apply(this, arguments);
      const ja = [...mapa.values()].find(P => P.engine === s.engine && (P.sessaoId === s.id || P.resumeId === s.id));
      document.body.classList.remove('gaveta');
      if (ja) { focar(ja); return; }
      const limpo = { id: s.id, engine: s.engine, cwd: s.cwd, file: s.file || '', remoto: !!s.remoto, titulo: s.titulo || '' };
      quieto = 0;   // esta ele pediu: vem para a frente
      if (Array.isArray(s.partes)) limpo.partes = s.partes.map(p => ({ engine: p.engine, id: p.id, file: p.file || '', cwd: p.cwd }));
      const r = await cmd({ tipo: 'abrirSessao', s: limpo });
      if (!r || r.error) { alert('Não consegui abrir no Mac: ' + ((r && r.error) || 'sem resposta')); return; }
      if (r.paneId) { focoPendente = r.paneId; trocarLocais(); sincronizar(); }
    };

    // rascunho daqui para o Mac, enquanto ele digita
    const relogiosRascunho = new Map();
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (!t || !t.matches) return;
      if (t.matches('.p-input')) quieto = Date.now() + 3000;
      const paneEl = t.closest('.pane.espelho'); if (!paneEl) return;
      const P = painelDoEl(paneEl); if (!doMac(P)) return;
      if (t.matches('.p-input')) {
        const mid = P.espelho;
        digitouEm.set(mid, Date.now());
        clearTimeout(relogiosRascunho.get(mid));
        relogiosRascunho.set(mid, setTimeout(() => {
          const n = numerar(mid);
          ultimoRascunhoMac.set(mid, t.value);
          soltarSeFalhar(mid, n, cmd({ tipo: 'rascunho', paneId: mid, texto: t.value, n, de: APARELHO }));
        }, 150));
        return;
      }
      // campo dentro do que veio do Mac (resposta de pergunta, ajuste do plano)
      const raiz = raizEspelhada(t, P); if (!raiz) return;
      clearTimeout(t.__espRel);
      t.__espRel = setTimeout(() => cmd({ tipo: 'valor', paneId: P.espelho, zona: raiz.zona, ek: raiz.el.dataset.ek, caminho: caminhoDe(t, raiz.el), valor: t.value }), 120);
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const t = e.target; if (!t || !t.matches || !t.matches('input,textarea') || t.matches('.p-input')) return;
      const paneEl = t.closest('.pane.espelho'); if (!paneEl) return;
      const P = painelDoEl(paneEl); if (!doMac(P)) return;
      const raiz = raizEspelhada(t, P); if (!raiz) return;
      e.preventDefault(); e.stopImmediatePropagation();
      clearTimeout(t.__espRel);
      const onde = { paneId: P.espelho, zona: raiz.zona, ek: raiz.el.dataset.ek, caminho: caminhoDe(t, raiz.el) };
      cmd({ tipo: 'valor', ...onde, valor: t.value }).then(() => pedir(P, { tipo: 'tecla', ...onde, key: 'Enter' }));
    }, true);

    function raizEspelhada(t, P) {
      let n = t;
      while (n && n !== P.el) {
        if (n.parentElement === P.chat && n.dataset.ek) return { el: n, zona: 'chat' };
        if (n.parentElement === P.el && n.dataset.esp === '1' && n.dataset.ek) return { el: n, zona: 'pilha' };
        n = n.parentElement;
      }
      return null;
    }
    function caminhoDe(alvo, raiz) {
      const c = [];
      for (let n = alvo; n && n !== raiz; n = n.parentElement) c.unshift([...n.parentElement.children].indexOf(n));
      return c;
    }
    const INTERATIVO = 'button, summary, [role="button"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="menuitem"], label, input[type="checkbox"], input[type="radio"], select, [data-acao]';
    function interativo(t, raiz) {
      // 1o o botao de verdade, subindo ate a raiz; so depois a maozinha. O desenho do icone herda a
      // maozinha do botao e era mandado no lugar dele (SVG nao tem .click: "el.click is not a function")
      for (let n = t; n && n !== raiz.parentElement; n = n.parentElement) {
        if (n.nodeType !== 1) continue;
        if (n.matches('input[type="text"], textarea, input:not([type])')) return null;   // campo: so foca, aqui mesmo
        if (n.matches(INTERATIVO)) return n;
      }
      for (let n = t; n && n !== raiz.parentElement; n = n.parentElement) {
        try { if (n instanceof HTMLElement && getComputedStyle(n).cursor === 'pointer') return n; } catch {}
      }
      return null;
    }

    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      // chat que ainda é só daqui: o Entra/Fila que ele escolher vai junto quando o Mac abrir o chat
      if (t.closest('.p-modoenvio')) { const Q = painelDoEl(t.closest('.pane')); if (Q && !doMac(Q)) Q.envioEscolhido = true; }
      const paneEl = t.closest('.pane.espelho'); if (!paneEl) return;
      const P = painelDoEl(paneEl); if (!doMac(P)) return;
      const para = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (t.closest('.p-stop')) { para(); pedir(P, { tipo: 'parar', paneId: P.espelho }); return; }
      if (t.closest('.p-close')) {
        para();
        if ((P.busy || P.esperaMac || P.agentesMac) && !confirm('Este chat está trabalhando no Mac. Fechar joga fora o que ele está fazendo. Fechar mesmo assim?')) return;
        pedir(P, { tipo: 'fechar', paneId: P.espelho });
        return;
      }
      if (t.closest('.p-modoenvio')) {
        para();
        const antes = P.envio;
        P.envio = antes === 'entra' ? 'fila' : 'entra'; P.pintarEnvio();
        ajustar(P, 'envio', P.envio).then(foi => { if (!foi) { P.envio = antes; P.pintarEnvio(); } });
        return;
      }
      const lado = t.closest('.ch-lado');
      if (lado && lado.dataset.motor && lado.dataset.motor !== P.engine) { para(); pedir(P, { tipo: 'motor', paneId: P.espelho, motor: lado.dataset.motor }); return; }
      const raiz = raizEspelhada(t, P); if (!raiz) return;
      if (t.closest('.mp-web')) return;                        // mini pagina rodando aqui: os botoes dela sao daqui
      if (abrirAqui(t, P, raiz)) { para(); return; }
      if (t.closest('a[href]')) return;                        // link: o celular abre do jeito dele
      const alvo = interativo(t, raiz.el); if (!alvo) return;
      // ouvir (30/11): toca NESTE aparelho, com a voz clonada; sem ela, segue indo pro Mac como antes
      if (alvo.matches('.bt-ouvir') && typeof window.ouvirNoCelular === 'function' && window.VOZ_CELULAR) {
        para();
        try { window.ouvirNoCelular(alvo, P); } catch {}
        return;
      }
      // a janela da Conta abriria no Mac, sem ninguém ver: a lista abre aqui
      if (alvo.matches('.bt-trocar-conta')) { para(); contasNoCelular(P); return; }
      if (alvo.matches('.bt-copiar')) {
        // copiar e do celular: o texto vai para a area de copiar DESTE aparelho
        para();
        const caixa = alvo.closest('pre') || raiz.el;
        const corpo = caixa.matches('pre') ? caixa : (caixa.querySelector('.msg-body, .md') || caixa);
        try { copiarTexto(corpo.innerText, alvo); } catch { try { api.copiar(corpo.innerText); } catch {} }
        return;
      }
      para();
      quieto = 0;   // o chat que este botão abrir vem para a frente
      pedir(P, { tipo: 'clique', paneId: P.espelho, zona: raiz.zona, ek: raiz.el.dataset.ek, caminho: caminhoDe(alvo, raiz.el) });
    }, true);

    /* Abrir, ampliar, exportar e copiar sao DESTE aparelho, com as mesmas funcoes que o time usa no
       navegador (antes o toque virava clique no Mac e a janela abria la). O celular so tem o desenho:
       o que falta (o texto original, a lista de mudancas) ele pede ao Mac com 'pegar'. */
    function abrirAqui(t, P, raiz) {
      const no = (sel) => { const n = t.closest(sel); return n && raiz.el.contains(n) ? n : null; };
      // o endereco do botao e tirado NA HORA do toque: o Mac pode redesenhar enquanto o menu esta aberto
      const pedir = (n) => {
        const onde = { tipo: 'pegar', paneId: P.espelho, zona: raiz.zona, ek: raiz.el.dataset.ek, caminho: caminhoDe(n, raiz.el) };
        return async (acao) => {
          const r = await cmd({ ...onde, acao });
          if (r && !r.error) return r.dados || {};
          try { avisoTemp(P, (r && r.error) || 'O Mac não respondeu.', true); } catch {}
          sincronizar(); return null;
        };
      };
      const arquivo = (c) => { verArquivo(P, caminhoDoPainel(P, c)); return true; };
      const cartao = (n) => n.closest('.vb');
      const com = (n, fazer) => { pedir(n)().then((d) => { if (d) fazer(d); }); return true; };
      let n;
      if ((n = no('a.arquivo'))) return arquivo(n.dataset.caminho || n.title);
      if ((n = no('[data-ler]'))) { abrirLeitorDeArquivo(P, n.dataset.ler); return true; }
      if ((n = no('[data-abrir]'))) return arquivo(n.dataset.abrir);
      if ((n = no('.pa-img'))) return com(n, (d) => verImagemGrande(P, d.src));
      if ((n = no('.pc-quadro'))) return com(n, (d) => abrirPrintGrande(P, d.alvo, d.pr));
      if ((n = no('.pc-marcar'))) return com(n, (d) => marcarPrint(P, d.alvo, d.pr));
      if ((n = no('.turno-prints'))) return com(n, (d) => mostrarPrintsDoTurno(P, d.prints));
      if ((n = no('.turno-mudancas'))) return com(n, (d) => mostrarMudancasDoTurno(P, d.mudancas, d.diffTurno));
      if ((n = no('.bt-leitor, .ltc-ler'))) return com(n, (d) => montarLeitor(P, { tipo: 'resposta', md: d.md, msgEl: raiz.el, titulo: d.titulo }));
      if ((n = no('.ls-cartao'))) return com(n, (d) => lousaDoCelular(P, d));
      if ((n = no('.msg-volta'))) {
        const fim = pedir(n);
        return com(n, (d) => menuVoltarNoTempo(P, raiz.el, d.texto, { n: d.n, fazer: async (acao) => {
          if (acao === 'desfazer' && d.n && !confirm('Desfazer no Mac ' + (d.n === 1 ? '1 edição' : d.n + ' edições') + ' de código?')) return;
          const r = await fim(acao);
          if (r && r.msg) avisoTemp(P, r.msg);
          if (r && r.paneId) { focoPendente = r.paneId; trocarLocais(); sincronizar(); }
        } }));
      }
      if ((n = no('.bt-exportar'))) {
        const exportar = pedir(n);
        if (expMenuAberto && expMenuAberto.bt === n) { fecharMenuExportar(); return true; }
        abrirMenuExportar(raiz.el, n, async (_msg, formato) => {
          n.classList.add('exportando');
          const r = await exportar(formato);
          n.classList.remove('exportando');
          if (r && r.ok) verArquivo(P, r.arquivo);   // o Mac gerou; o arquivo abre aqui
          else if (r) avisoTemp(P, 'Não consegui exportar: ' + (r.error || 'erro desconhecido'), true);
        });
        return true;
      }
      // desenhos: o que o toque faz e so trocar o que ESTE aparelho mostra
      if ((n = no('.vb-ampliar'))) { const c = cartao(n); vbCarregar('vendor/chart.umd.min.js', 'Chart').then(() => ampliarVisual(c)); return true; }
      if ((n = no('.vb-alternar'))) { cartao(n).classList.toggle('vb-ver-codigo'); vbPintarAlternar(cartao(n), n); return true; }
      if ((n = no('.vb-copiar'))) { copiarTexto(vbFonte(cartao(n)), n); return true; }
      if ((n = no('.tv-copiar'))) { tvCopiar(n.closest('.tv').querySelector('table'), n); return true; }
      if ((n = no('.mp-bt-codigo'))) { mpAlternarCodigo(cartao(n), n); return true; }
      if ((n = no('.mp-bt-grande'))) { mpWebAbrir(cartao(n), true); return true; }
      if ((n = no('.mp-bt-recarregar'))) { mpWebAbrir(cartao(n), null, true); return true; }
      if ((n = no('.mp-bt-abrir, .mp-principal'))) { mpWebAbrir(cartao(n)); return true; }
      if ((n = no('.mp-previa'))) { if (!cartao(n).querySelector('.mp-web')) mpWebAbrir(cartao(n)); return true; }
      return false;
    }

    // ---- voltar do fundo ----
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { escondidoDesde = Date.now(); return; }
      const longe = escondidoDesde && Date.now() - escondidoDesde > 20000;
      escondidoDesde = 0;
      sincronizar().then(() => { if (longe) seguirFocoDoMac(); });
    });
    window.addEventListener('pageshow', () => sincronizar());
    window.addEventListener('cockpit:conectado', () => sincronizar());
    perguntando = setTimeout(semNoticia, 8000);   // rede que engole o pedido: a capa nao fica para sempre
    sincronizar(true);
  }
})();
