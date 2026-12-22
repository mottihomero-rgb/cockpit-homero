/* Ponte para o telefone: o mesmo window.api, só que falando por WebSocket com o Mac. */
(function () {
  window.SEM_ELECTRON = true;   // estamos no telefone, pelo navegador
  /* Na versão da equipe nenhum aviso fala "Mac": quem usa está num navegador e o Cockpit roda em outro
     computador. O telefone do dono continua como era. */
  const raiz = document.documentElement;
  const TIME = !!(raiz && raiz.classList && raiz.classList.contains('ck-equipe'));
  // "só funciona no Mac" vira "não funciona no navegador"; o resto ("a conexão com o Mac caiu") troca o nome
  const SO_DE_LA = /\bsó\b.*\bMac\b|\b(pelo|no|do|é do|são do|sai do) Mac\.?$/i;
  const semMac = (t) => (!TIME || typeof t !== 'string' || !/\bMac\b/.test(t) ? t
    : SO_DE_LA.test(t) && !/conexão|consegui|respondeu/i.test(t) ? 'Isto não funciona no navegador.' : t.replace(/Cockpit (do|no) Mac\b/g, 'Cockpit').replace(/\bMac\b/g, 'Cockpit'));
  const limpar = (r) => {
    if (!TIME || !r || typeof r !== 'object' || Array.isArray(r)) return r;
    for (const k of ['error', 'erro', 'motivo']) if (typeof r[k] === 'string') r[k] = semMac(r[k]);
    return r;
  };
  document.addEventListener('submit', (ev) => {
    if (ev.target && ev.target.id === 'formSairCelular') {
      window.dispatchEvent(new CustomEvent('cockpit:salvar-rascunhos'));
    }
  });
  const pend = new Map();
  const ouvintes = Object.create(null);
  let seq = 0, ws = null, religar = null;
  let jaConectou = false;
  /* 22/12: o servidor se apresenta ao abrir o cano ({tipo:'ola'}). 'instancia' diz quem esta do
     outro lado: mudou = ele reiniciou no meio, e o que ja tinha saido nao da para repetir. */
  let pronto = false, instancia = null, apresentacao = 0, segurando = false, quedaDesde = 0;
  const INCERTO = 'Confira a conversa antes de mandar de novo.';
  /* A página diz a versão dela ao ligar. Se o Cockpit foi atualizado no meio, o servidor fecha o cano e ela abre de
     novo já atualizada, com o texto guardado. Com algo que não volta (anexo, gravação, envio no meio), ou se acabou
     de fazer isso, liga sem dizer a versão e fica como está até a próxima vez. */
  const VERSAO = (raiz && raiz.dataset && raiz.dataset.v) || '';
  function versaoParaDizer() {
    try { if (Date.now() - Number(sessionStorage.getItem('ck-trocou') || 0) < 60000) return ''; } catch (_) { return ''; }
    if (document.querySelector('.p-anexos > *, .gravando, .zap, .mv-subindo > *') || [...pend.values()].some(p => p.vez)) return '';
    return VERSAO;
  }
  const CAIU = 'A conexão com o Mac caiu. Confira a conversa antes de enviar de novo.';

  /* ---- a faixa ----
     16/11: voltar do fundo derruba o cano por 1 ou 2 segundos e a faixa piscava toda vez. Por isso
     ela espera 2,5 s quando ele acabou de voltar. Com a tela aberta na frente dele, aparece na hora. */
  let faixaRel = 0, voltouEm = 0;
  function mostrarSemMac(naHora) {
    if (naHora) { clearTimeout(faixaRel); faixaRel = 0; document.body.classList.add('sem-mac'); return; }
    if (faixaRel) return;   // ja esta contando: tentativa de religar que falha nao recomeca o relogio
    faixaRel = setTimeout(() => { faixaRel = 0; document.body.classList.add('sem-mac'); },
      document.hidden || Date.now() - voltouEm < 3000 ? 2500 : 900);
  }
  function esconderSemMac() { clearTimeout(faixaRel); faixaRel = 0; document.body.classList.remove('sem-mac'); }

  /* ---- numero unico por pedido ----
     22/12: quem cai e volta manda de novo com o MESMO numero, e o servidor nao faz duas vezes.
     Leitura que pode rodar outra vez vai sem numero; na duvida, o pedido TEM numero. */
  const REPETIVEL = /^(sessions:|espelho:estado$|config:get$|fs:|arquivo:ver|arquivo:revisar$|anexo:ler$|sys:|skills:|uso:|git:status$|motores:|catalogo:|agentes:|conta:ler$|cano:)/;
  const PESADO = /^(sessions:|config:get$|arquivo:|anexo:ler$)/;
  const novaVez = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  /* Parar, permissao e resposta de pergunta valem para o que ele VIU na tela: com mais de 30 s de
     queda voltam com erro, em vez de cair minutos depois em cima de outro trabalho. */
  const DE_AGORA = (nome, arg) => /^(pane:(interrupt|stop|approve|respond|perguntas|plano)|longe:responder)$/.test(nome)
    || (nome === 'espelho:cmd' && !!arg && ['parar', 'clique', 'tecla', 'valor', 'motor', 'fechar'].includes(arg.tipo));
  const TETO_QUEDA = 30000;

  function encerrarPedido(id, erro, resposta, incerto) {
    const p = pend.get(id);
    if (!p) return;
    pend.delete(id); clearTimeout(p.relogio); clearTimeout(p.fora);
    if (!erro) return p.res(limpar(resposta));
    const e = new Error(semMac(erro));
    if (incerto) e.incerto = true;
    p.rej(e);
  }
  function vencer(p) {
    encerrarPedido(p.id, 'O Mac não respondeu.');
    if (p.nome === 'detalhe:perguntar' && ws && ws.readyState === 1) chamar('detalhe:cancelar', { requestId: p.requestId }).catch(() => {});
  }
  // o prazo de 120 s so corre com conexao: comeca quando o pedido sai e para quando o cano cai
  function sair(p) {
    try { ws.send(p.txt); } catch (e) { return encerrarPedido(p.id, (e && e.message) || 'Não consegui enviar para o Mac.'); }
    p.saiu = true; p.instancia = instancia;
    clearTimeout(p.fora); p.fora = 0; clearTimeout(p.relogio);
    p.relogio = setTimeout(() => vencer(p), p.prazo);
    if (p.vez) {
      avisarSaida(p);
      bater();   // cano que parece aberto e morreu: descobre em 4 s, nao no proximo ciclo
    }
  }
  function avisarSaida(p) { if (p.vez) window.dispatchEvent(new CustomEvent('cockpit:saiu', { detail: { vez: p.vez, instancia: p.instancia } })); }
  function armarFora(p) {
    if (!p.deAgora || p.fora || !quedaDesde) return;
    p.fora = setTimeout(() => encerrarPedido(p.id, 'A conexão caiu. Confira antes de tentar de novo.'),
      Math.max(0, quedaDesde + TETO_QUEDA - Date.now()));
  }

  function apresentado(quem) {
    if (!pronto) return despachar(quem);
    instancia = quem;   // o que saiu antes da apresentacao chegar: anota para quem foi
    for (const p of pend.values()) if (p.saiu && !p.instancia) { p.instancia = quem; avisarSaida(p); }
  }
  // o cano esta pronto: manda o que esta guardado, na ordem
  function despachar(quem) {
    if (pronto) return;
    clearTimeout(apresentacao); segurando = false;
    pronto = true; instancia = quem; quedaDesde = 0;
    esconderSemMac();
    for (const p of [...pend.values()]) {
      if (!p.saiu || !p.vez || (quem && p.instancia === quem)) sair(p);
      // ja tinha saido e nao da para saber se foi feito: nao repete
      else encerrarPedido(p.id, quem ? INCERTO : CAIU, null, true);
    }
    const reconectou = jaConectou; jaConectou = true;
    window.dispatchEvent(new CustomEvent('cockpit:conectado', { detail: { reconectou } }));
  }
  // o cano caiu: nada e jogado fora, so o relogio para
  function caiu(naHora) {
    const estava = pronto;
    pronto = false; segurando = false; clearTimeout(apresentacao); pararBatida();
    if (!quedaDesde) quedaDesde = Date.now();
    for (const p of pend.values()) { clearTimeout(p.relogio); armarFora(p); }
    mostrarSemMac(naHora);
    if (estava) window.dispatchEvent(new CustomEvent('cockpit:cano', { detail: { ligado: false } }));
  }
  function derrubar(naHora) {
    const velho = ws; ws = null;   // o onclose do velho vem atrasado e e ignorado
    if (velho) { try { velho.close(); } catch (_) {} }
    caiu(naHora);
    ligar();
  }

  function ligar() {
    clearTimeout(religar);
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?ola=' + versaoParaDizer());
    const conexao = ws;
    // rede que engole tudo deixa a ligacao "abrindo" para sempre: 8 s e tenta outra
    const demora = conexao.readyState === 0 ? setTimeout(() => { if (ws === conexao && conexao.readyState === 0) derrubar(false); }, 8000) : 0;
    ws.onopen = () => {
      clearTimeout(demora);
      if (ws !== conexao) return;
      // so o que ja tinha saido precisa saber se o servidor e o mesmo; sem isso, vai na hora
      if (![...pend.values()].some(p => p.saiu && p.vez)) return despachar(null);
      segurando = true;
      apresentacao = setTimeout(() => despachar(null), 1500);
    };
    ws.onclose = (ev) => {
      clearTimeout(demora);
      if (ws !== conexao) return;
      caiu(false);
      if (ev.code === 1008 && /sessao/.test(ev.reason || '')) {
        window.dispatchEvent(new CustomEvent('cockpit:salvar-rascunhos'));
        if (/versao/.test(ev.reason)) try { sessionStorage.setItem('ck-trocou', String(Date.now())); } catch (_) {}
        location.replace('/'); return;
      }
      religar = setTimeout(ligar, document.hidden ? 1500 : 400);
    };
    ws.onmessage = (ev) => {
      if (ws !== conexao) return;
      pararBatida();   // chegou qualquer coisa: o cano esta vivo
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      if (m.tipo === 'ola') apresentado(String(m.instancia || '') || null);
      else if (m.tipo === 'resposta') {
        encerrarPedido(m.id, m.erro, m.resposta);
      } else if (m.tipo === 'evento') {
        (ouvintes[m.canal] || []).slice().forEach(f => {
          try { f(m.dados); } catch (e) { console.error('[cockpit] erro ao mostrar evento do Mac:', e); }
        });
      }
    };
  }

  const chamar = (nome, arg, vezDele) => new Promise((res, rej) => {
    const id = ++seq;
    const detalhe = nome === 'detalhe:perguntar';
    // prints e mudanças de uma resposta: só leitura, e grande. Caiu no meio, pede de novo inteiro
    const soLer = nome === 'espelho:cmd' && !!arg && arg.tipo === 'pegar' && !arg.acao;
    const p = { id, nome, res, rej, relogio: 0, fora: 0, saiu: false, instancia: null,
      vez: REPETIVEL.test(nome) || soLer ? null : (vezDele || novaVez()), deAgora: DE_AGORA(nome, arg),
      prazo: detalhe ? 185000 : 120000, requestId: detalhe ? arg && arg.requestId : null };
    try { p.txt = JSON.stringify({ tipo: 'chamada', id, nome, arg, ...(p.vez ? { vez: p.vez } : {}) }); }
    catch (e) { return rej(new Error((e && e.message) || 'Não consegui enviar para o Mac.')); }
    // mandar arquivo ou audio grande demora: a batida atras dele espera mais
    p.pesado = soLer || p.txt.length > 65536 || PESADO.test(nome) || (nome === 'espelho:estado' && !(arg && arg.desde));
    pend.set(id, p);
    if (ws && ws.readyState === 1 && !segurando) sair(p); else armarFora(p);
  });

  /* ---- a batida ----
     22/12: com a tela a vista, uma pergunta boba a cada 10 s. Sem nada de volta em 4 s, o cano
     esta morto mesmo dizendo "aberto": derruba, liga de novo e mostra a faixa. */
  let batida = 0;
  function pararBatida() { clearTimeout(batida); batida = 0; }
  function bater(espera, suave) {
    if (!pronto || document.hidden || batida || !ws || ws.readyState !== 1) return;
    const velho = ws;
    try { velho.send(JSON.stringify({ tipo: 'chamada', id: 'batida', nome: 'cano:batida' })); } catch (_) { return; }
    const grande = velho.bufferedAmount > 65536 || [...pend.values()].some(p => p.saiu && p.pesado);
    batida = setTimeout(() => { batida = 0; if (ws === velho) derrubar(!suave); }, espera || (grande ? 30000 : 4000));
  }
  if (typeof setInterval === 'function') setInterval(() => bater(), 10000);
  ligar();

  window.addEventListener('online', ligar);
  window.addEventListener('offline', () => { if (ws) derrubar(true); });
  /* 16/11: o iPhone congela a pagina no fundo e, ao voltar, as vezes entrega um WebSocket que
     diz "aberto" mas morreu no caminho. Sem conferir, nada chegava e nada saia ate ele recarregar.
     Agora: voltou, pergunta algo bobo ao Mac; sem resposta em 2,5 s, derruba e liga de novo. */
  function conferirCano() {
    voltouEm = Date.now();
    // caiu enquanto estava no fundo: a faixa recomeca a contagem, para nao piscar na volta
    if (quedaDesde) { esconderSemMac(); mostrarSemMac(false); }
    if (!ws || ws.readyState !== 1) { ligar(); return; }
    pararBatida(); bater(2500, true);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pararBatida(); else conferirCano(); });
  // na primeira abertura não há o que conferir: a ligação acabou de nascer, e o prazo curto a derrubava numa rede lenta
  window.addEventListener('pageshow', (ev) => { if (ev && ev.persisted) conferirCano(); else voltouEm = Date.now(); });

  // o que a tela precisa saber do cano (balao esperando, rascunho de envio pendente)
  window.CANO = {
    ligado: () => pronto,
    instancia: () => instancia,
    novaVez,
    // depois de recarregar: aquele numero chegou a ser feito?
    feito: (vez) => chamar('cano:feito', { vez }),
  };

  /* ---- escolher foto ou video pelo telefone ----
     O <input type="file"> e a unica janela de arquivo que o Safari abre. O que ele escolher sobe
     para o Mac, que grava em colados/ e devolve o caminho de la — e e esse caminho que a tela
     espera receber.
     Tres coisas quebravam no iPhone (video do dono, 19/09, quadros q101 a q107):
      1. so aparecia foto: com accept 'image/*' a Fototeca do iPhone ESCONDE os videos;
      2. o menu "Fototeca / Tirar Foto / Escolher Arquivo" abria no canto de CIMA da tela, longe
         do "+" que ele tocou, porque o input nascia com display:none colado no <body>;
      3. a pior: o app desistia 800ms depois de a janela receber 'focus' — e o 'focus' chega
         quando o TECLADO fecha, antes de a Fototeca sequer abrir. Ele passou 3 segundos
         escolhendo a foto e nao chegou nada. */

  const MB = 1024 * 1024;
  /* O cano do WebSocket leva 8 MB por mensagem e virar texto (data URL) engorda o arquivo em
     1/3: passando disso a conexao com o Mac CAI em vez de dar erro. So vale para o cano antigo. */
  const TETO_CANO_ANTIGO = 5 * MB;
  let temUpload = null;   // o Mac ja tem a rota /upload? null = ainda nao sei

  // qual painel esta em foco agora. So leitura: quem manda nele e o app.js.
  function painelEmFoco() {
    try { return (typeof focusPane !== 'undefined' && focusPane) || null; } catch (_) { return null; }
  }

  /* Cano novo: POST /upload grava o arquivo direto em colados/, sem virar texto. E o unico que
     aguenta video. Devolve SEM_ROTA quando este Mac ainda nao tem a rota, e null quando a
     tentativa em si falhou (rede, resposta estranha) — os dois caem no cano antigo, mas so o
     primeiro vale para a sessao inteira. */
  const SEM_ROTA = { semRota: true };
  async function mandarPeloUpload(f) {
    const nome = f.name || 'anexo';
    let r;
    try {
      r = await fetch('/upload?nome=' + encodeURIComponent(nome), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Nome': encodeURIComponent(nome) },
        body: f,
      });
    } catch (_) { return null; }
    if (r.status === 404 || r.status === 405 || r.status === 501) return SEM_ROTA;
    let j = null;
    try { j = await r.json(); } catch (_) { return null; }
    const caminho = j && (j.arquivo || j.caminho || j.path);
    if (r.ok && caminho) return { arquivo: String(caminho) };
    return { error: (j && (j.error || j.erro)) || ('o Mac respondeu ' + r.status) };
  }

  /* Cano antigo: o arquivo vira texto (data URL) e sobe pelo MESMO WebSocket da camera. So serve
     para imagem pequena — o Mac recusa o que nao for png/jpg/webp — e fica de reserva enquanto
     o servidor do Mac nao tiver a rota /upload. */
  async function mandarPeloWebSocket(f, motivo) {
    if (/^video\//.test(f.type || '')) {
      // R3-045: so culpa "Mac desatualizado" quando de fato falta a rota /upload; se foi a
      // rede que caiu no meio do envio, o Mac pode ja ter a rota nova — mensagem certa evita
      // ele ir reiniciar o Mac atras de um problema que e so da conexao.
      const msg = motivo === 'rede'
        ? 'A conexão caiu no meio do envio do vídeo. Tente de novo com uma rede mais estável.'
        : 'Mandar vídeo daqui só funciona com o Cockpit do Mac atualizado. Reinicie o Cockpit no Mac e tente de novo.';
      return { error: msg };
    }
    if (f.size > TETO_CANO_ANTIGO) {
      return { error: 'Este arquivo tem ' + Math.round(f.size / MB) + ' MB e por aqui só passam 5 MB. Reinicie o Cockpit no Mac para mandar arquivo grande.' };
    }
    const dados = await new Promise((ok, nao) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result || ''));
      fr.onerror = () => nao(new Error('nao consegui abrir o arquivo'));
      fr.readAsDataURL(f);
    });
    return (await chamar('imagem:salvar', { dados, prefixo: 'anexo' })) || { error: 'erro' };
  }

  async function mandarProMac(f) {
    let motivo = 'semRota';   // R3-045: por que caiu no cano antigo — o Mac decide a mensagem certa
    if (temUpload !== false) {
      const r = await mandarPeloUpload(f);
      if (r === SEM_ROTA) temUpload = false;         // este Mac nao tem a rota: nao insiste mais
      else if (r) { temUpload = true; return r; }    // respondeu: a resposta dela e que vale
      // r === null: so esta tentativa falhou (rede). O cano antigo assume desta vez, e na
      // proxima foto a gente tenta o /upload de novo — mas sem culpar o Mac por isso.
      else motivo = 'rede';
    }
    return mandarPeloWebSocket(f, motivo);
  }

  function escolherArquivo() {
    return new Promise((res) => {
      const P = painelEmFoco();   // guardado AGORA: se a escolha demorar, ainda sei onde anexar
      const caixa = (P && P.el && P.el.querySelector('.pane-cmp'))
        || document.querySelector('.pane.focus .pane-cmp')
        || document.querySelector('.pane-cmp')
        || document.body;

      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*,video/*';   // sem o video/* a Fototeca do iPhone esconde os videos
      /* Invisivel, de 1px, e DENTRO da caixa de escrever: assim o iPhone abre o menu junto do "+"
         que ele tocou, em vez do canto de cima. A .pane-cmp ja e position:relative (style.css),
         entao este input nao empurra nada nem faz a fileira de botoes rolar. */
      inp.style.cssText = 'position:absolute;left:10px;bottom:8px;width:1px;height:1px;'
        + 'opacity:0;border:0;padding:0;pointer-events:none';
      caixa.appendChild(inp);

      let respondeu = false, escolheu = false, desistir = null, folga = null;
      const responder = (v) => { if (!respondeu) { respondeu = true; res(v); } };
      const limpar = () => {
        clearTimeout(desistir); clearTimeout(folga);
        document.removeEventListener('visibilitychange', aoVoltar);
        try { inp.remove(); } catch (_) {}
      };
      /* Quem avisa que ele voltou da Fototeca e o visibilitychange, nao o 'focus': o 'focus'
         chega quando o teclado fecha, com a galeria ainda nem aberta. A folga de 2,5 s e porque
         no iPhone o 'change' chega logo DEPOIS de a pagina reaparecer. */
      function aoVoltar() {
        if (document.hidden) return;        // a pagina sumiu: e agora que ele esta escolhendo
        clearTimeout(folga);
        folga = setTimeout(() => { if (!escolheu) { limpar(); responder([]); } }, 2500);
      }

      inp.addEventListener('change', async () => {
        escolheu = true;
        const f = inp.files && inp.files[0];
        limpar();
        if (!f) return responder([]);
        let r;
        try { r = await mandarProMac(f); }
        catch (e) { r = { error: (e && e.message) || 'erro' }; }
        const caminho = r && r.arquivo;
        if (!caminho) { alert(semMac('Não consegui mandar para o Mac: ' + ((r && r.error) || 'erro'))); return responder([]); }
        if (!respondeu) return responder([caminho]);
        /* Chegou atrasado: quem ia anexar ja desistiu. Em vez de jogar o arquivo fora (foi isso
           que aconteceu no video dele), anexa direto no painel guardado la em cima. */
        try { await window.anexar(P, [caminho]); }
        catch (_) { alert(semMac('Mandei para o Mac, mas não consegui anexar. O arquivo está em: ' + caminho)); }
      });

      /* Cancelar o seletor nem sempre avisa: sem estas tres redes a promessa ficaria pendurada
         pra sempre e o menu do + nunca terminaria. So valem se ele nao escolheu nada. */
      inp.addEventListener('cancel', () => { if (!escolheu) { limpar(); responder([]); } });
      document.addEventListener('visibilitychange', aoVoltar);
      desistir = setTimeout(() => { if (!escolheu) { limpar(); responder([]); } }, 120000);
      inp.click();
    });
  }

  /* Ajustes no telefone: agora GRAVAM de verdade — so que no proprio celular.
     Quem manda no config do Mac continua sendo o Mac: o app.js e o MESMO arquivo nos dois e ele
     grava o config INTEIRO de uma vez, entao um Safari aberto desde ontem escrevia o retrato de
     ontem por cima e as abas do Mac sumiam. So que, do jeito que estava, o toque mentia: tema,
     mostrar robos, favoritar conversa, recolher grupo — tudo voltava ao recarregar. Daqui pra
     frente estas preferencias ficam guardadas no proprio celular, e o getConfig as poe por cima
     do que veio do Mac.
     As abas (abas, abaAberta, panes, grupos) ficam de fora DE PROPOSITO: essas sao so do Mac.
     Criou preferencia nova no app.js? Ponha o nome dela aqui, senao o telefone volta a esquecer. */
  const AJUSTES_DO_TELEFONE = [
    'tema', 'verRobos', 'foco', 'envioPadrao', 'defMode', 'lastEngine', 'cameraPreferida',
    'favoritos', 'gruposConversa', 'grupoSessao', 'gruposRecolhidos',
    'porPasta', 'usoSkills', 'prompts',
  ];
  const GAVETA = 'cockpit:ajustes-do-telefone';
  let comoOMacEstava = {};   // as preferencias como o Mac mandou no ultimo config:get
  // R3-044: retrato do que ESTA aba considera "atual" desde a ultima vez que ELA MESMA leu ou
  // gravou a gaveta. Com duas abas abertas (Safari deixa reabrir sem fechar), guardarConfig so
  // pode reagir a uma chave que mudou aqui — senao ela recalcula TODAS a partir do retrato
  // congelado do boot e apaga a mudanca que a OUTRA aba acabou de salvar.
  let ultimoCfgLocal = {};

  const mesmoValor = (a, b) =>
    JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
  /* Redesenho 25/09: o Mac regrava o tema com o nome novo (escuro -> escura, claro/jornal ->
     clara) sem ninguem ter tocado nele. Comparado cru, 'escura' != 'escuro' pareceria "o Mac
     trocou depois" e jogaria fora a escolha que o telefone guardou. Por isso o tema compara pelo
     nome novo. O mapa e o mesmo do aparencia.js, repetido aqui porque o web.js nao pode depender
     da ordem em que os <script defer> rodam. So troca nome antigo: tema vazio continua
     diferente de 'auto' (o Mac escolher de fato continua valendo).
     Sem isto, depois da atualizacao o celular voltava para Escura sozinho. */
  const NOME_NOVO_DO_TEMA = { escuro: 'escura', claro: 'clara' };
  const temaNovo = (t) => (Object.prototype.hasOwnProperty.call(NOME_NOVO_DO_TEMA, t) ? NOME_NOVO_DO_TEMA[t] : t);
  const mesmaBase = (k, a, b) => (k === 'tema' ? mesmoValor(temaNovo(a), temaNovo(b)) : mesmoValor(a, b));
  // copia de verdade: a tela mexe nas listas por dentro (splice/push), e sem copiar o retrato
  // do Mac mudaria junto — ai nunca daria pra saber o que foi o telefone que trocou.
  const copiar = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);

  function lerGaveta() {
    try {
      const valor = JSON.parse(window.localStorage.getItem(GAVETA) || '{}');
      return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {};
    } catch (_) { return {}; }
  }
  function gravarGaveta(g) {
    try { window.localStorage.setItem(GAVETA, JSON.stringify(g)); return; } catch (_) {}
    /* celular sem espaco (ou Safari anonimo): o historico do "/" e o que mais cresce e o que
       menos faz falta. Sem ele, tema e favoritos continuam sendo guardados. */
    try { delete g.prompts; window.localStorage.setItem(GAVETA, JSON.stringify(g)); } catch (_) {}
  }

  /* Time: as abas ficam guardadas neste navegador, por pessoa (recarregar volta como estava). No celular do Mac
     não: lá quem manda nas abas é o espelho. */
  let chaveAbas = '';

  async function lerConfig() {
    const doMac = (await chamar('config:get')) || {};
    if (doMac.equipe && doMac.equipe.login && document.documentElement?.classList?.contains('ck-equipe')) {
      chaveAbas = 'cockpit:equipe-abas:' + doMac.equipe.login;
      try {
        const g = JSON.parse(localStorage.getItem(chaveAbas) || 'null');
        if (g && Array.isArray(g.abas) && g.abas.length) { doMac.abas = g.abas; doMac.abaAberta = g.abaAberta || 0; window.ckAbasGuardadas = true; }
      } catch { /* sem o guardado, abre como o servidor manda */ }
    }
    /* 16/11 (espelho): se o Mac sabe espelhar, as abas e os chats daqui vem DELE, ao vivo
       (espelho.js). Sem isto o celular remontava as abas do config como chats proprios e,
       ao mandar mensagem, brigava com o Mac pela mesma conversa. Mac antigo: segue como era. */
    window.ESPELHO = doMac.espelhoDoMac === true;
    delete doMac.espelhoDoMac;
    if (window.ESPELHO) { doMac.abas = []; doMac.abaAberta = 0; }
    comoOMacEstava = {};
    for (const k of AJUSTES_DO_TELEFONE) if (doMac[k] !== undefined) comoOMacEstava[k] = copiar(doMac[k]);
    const g = lerGaveta();
    let limpou = false;
    for (const k of Object.keys(g)) {
      const meuAjuste = g[k];
      const vale = AJUSTES_DO_TELEFONE.includes(k) && meuAjuste && typeof meuAjuste === 'object'
        && Object.prototype.hasOwnProperty.call(meuAjuste, 'meu')
        // o Mac mexeu nesta preferencia depois de mim: quem manda e o Mac, minha copia vai fora
        && mesmaBase(k, doMac[k], meuAjuste.base);
      if (!vale) { delete g[k]; limpou = true; continue; }
      doMac[k] = meuAjuste.meu;
    }
    if (limpou) gravarGaveta(g);
    // R3-044: a partir de agora, "mudou" para esta aba e a partir DESTE retrato, nao do boot
    ultimoCfgLocal = {};
    for (const k of AJUSTES_DO_TELEFONE) if (doMac[k] !== undefined) ultimoCfgLocal[k] = copiar(doMac[k]);
    return doMac;
  }

  function guardarConfig(cfg) {
    if (chaveAbas && !window.ckSaindo && cfg && Array.isArray(cfg.abas)) {
      try { localStorage.setItem(chaveAbas, JSON.stringify({ abas: cfg.abas, abaAberta: cfg.abaAberta || 0 })); } catch { /* sem espaço no navegador: só não guarda */ }
    }
    const g = lerGaveta();   // fresca do disco: pode ter chave que OUTRA aba acabou de gravar
    for (const k of AJUSTES_DO_TELEFONE) {
      const meu = cfg ? cfg[k] : undefined;
      // R3-044: chave que esta aba nao tocou desde a ultima leitura/gravacao dela mesma fica
      // como esta na gaveta — so recalcula (e talvez apague) a que ELA de fato mudou.
      if (mesmoValor(meu, ultimoCfgLocal[k])) continue;
      // igual ao que o Mac ja tem: nao ha o que guardar aqui
      if (meu === undefined || mesmoValor(meu, comoOMacEstava[k])) delete g[k];
      else g[k] = { meu, base: comoOMacEstava[k] === undefined ? null : comoOMacEstava[k] };
    }
    gravarGaveta(g);
    ultimoCfgLocal = {};
    for (const k of AJUSTES_DO_TELEFONE) if (cfg && cfg[k] !== undefined) ultimoCfgLocal[k] = copiar(cfg[k]);
    return Promise.resolve(true);
  }

  /* Link de fora abre numa aba solta: ligada à do Cockpit, o site conseguia trocá-la por uma tela de senha falsa.
     Só http, https e e-mail; caminho sem endereço vale como deste próprio servidor. */
  function abrirAba(u) {
    let p = ''; try { p = new URL(u, window.location.href).protocol; } catch (_) {}
    if (p === 'http:' || p === 'https:' || p === 'mailto:') window.open(u, '_blank', 'noopener,noreferrer');
    return Promise.resolve();
  }

  window.api = {
    getConfig: () => lerConfig(),
    daEquipe: (nome, arg) => chamar(`equipe:${nome}`, arg),   // só existe no servidor do time (renderer/equipe.js)
    // Guarda so aqui no celular, nas chaves de AJUSTES_DO_TELEFONE la de cima. Nada sobe pro
    // Mac: quem manda nas abas do Mac e o Mac.
    setConfig: (cfg) => guardarConfig(cfg),
    home: () => chamar('sys:home'),
    pessoal: () => chamar('sys:pessoal'),
    // no telefone estas tres nao existem: quem abre janela do sistema e o Mac. Responder na
    // hora evita o toque ficar 2 minutos esperando uma resposta que nunca vem.
    pickFolder: () => { alert(semMac('No iPhone use o campo de caminho ou os atalhos: a janela de pastas só abre no Mac.')); return Promise.resolve(null); },
    listDir: (d) => chamar('fs:list', d),
    readFile: (f) => chamar('fs:read', f),
    openPath: (p) => chamar('shell:open', p),
    abrirLink: abrirAba,
    paneStart: (o) => chamar('pane:start', o),
    paneSend: (o, vez) => chamar('pane:send', o, vez),
    paneRespond: (o) => chamar('pane:respond', o),
    panePerguntas: (o) => chamar('pane:perguntas', o),
    panePlano: (o) => chamar('pane:plano', o),
    sessionTempo: (o) => chamar('sessions:tempo', o),
    paneSettings: (o) => chamar('pane:settings', o),
    paneSteer: (o, vez) => chamar('pane:steer', o, vez),
    paneCompactar: (o) => chamar('pane:compactar', o),
    paneInterrupt: (o) => chamar('pane:interrupt', o),
    paneStop: (o) => chamar('pane:stop', o),
    approve: (o) => chamar('pane:approve', o),
    // so leitura: o celular usa isso pra saber se perdeu evento enquanto estava dormindo (R2-012)
    paneEstado: (o) => chamar('pane:estado', o),
    codexModels: () => chamar('codex:models'),
    // a lista de modelos do Mac (no time, a do servidor), inclusive quando ela muda com a tela aberta
    catalogoEstado: () => chamar('catalogo:estado'),
    onCatalogoAtualizado: (cb) => { (ouvintes['catalogo:atualizado'] = ouvintes['catalogo:atualizado'] || []).push(cb); },
    onSessaoRenomeada: (cb) => { (ouvintes['sessao:renomeada'] = ouvintes['sessao:renomeada'] || []).push(cb); },
    codexApiStatus: () => chamar('codex:api-status'),
    codexApiKey: () => Promise.resolve({ error: 'Guarde a chave pelo Mac.' }),
    codexApiTest: () => Promise.resolve({ error: 'Teste a chave pelo Mac.' }),
    codexApiConfig: () => Promise.resolve({ error: 'Altere o uso por créditos pelo Mac.' }),
    sessionsClaude: (r) => chamar('sessions:claude', r),
    sessionsCodex: (r) => chamar('sessions:codex', r),
    /* R2: o app.js e o MESMO arquivo nos dois. Sem estas duas linhas, abrir a coluna do
       ACP no iPhone morria num TypeError e derrubava o boot da tela inteira. */
    sessionsCli: (engine) => chamar('sessions:cli', engine),
    sessionsAcp: () => chamar('sessions:acp'),
    acpConfig: (o) => chamar('acp:config', o),
    sessionHistory: (o) => chamar('sessions:history', o),
    sessionPassos: (o) => chamar('sessions:passos', o),
    registroAnotar: (o) => chamar('registro:anotar', o),
    sessionTitulo: (o) => chamar('sessions:titulo', o),
    // trocar de IA no iPhone costura a conversa igual ao Mac: o app.js e o MESMO nos dois
    ligacoesLer: () => chamar('ligacoes:ler'),
    ligacoesGravar: (o) => chamar('ligacoes:gravar', o),
    buscarConversas: (o) => chamar('sessions:buscar', o),
    renomear: (o) => chamar('sessao:renomear', o),
    nomeCurto: (o) => chamar('sessao:nomeCurto', o),
    donoNome: (o) => chamar('sessao:donoNome', o),
    // o nome simples dos agentes vem do Haiku do Mac: no iPhone o cartao do time fala igual
    agentesNomes: (o) => chamar('agentes:nomes', o),
    detalhePerguntar: (o) => chamar('detalhe:perguntar', o),
    detalheCancelar: (o) => chamar('detalhe:cancelar', o),
    // a Lousa: o texto mora no Mac (no time, na pasta da pessoa no servidor)
    lousaLer: (o) => chamar('lousa:ler', o),
    lousaGravar: (o) => chamar('lousa:gravar', o),
    onLousa: (cb) => { (ouvintes['lousa:mudou'] = ouvintes['lousa:mudou'] || []).push(cb); },
    /* Apagar conversa manda arquivo do Mac para a Lixeira: o main nem expoe o canal ao Wi-Fi, e
       aqui a resposta sai na hora, com o tipo certo, para o toque nao ficar 2 minutos esperando.
       Sem esta linha o app.js (o MESMO arquivo nos dois) morreria num TypeError. */
    apagarSessao: () => Promise.resolve({ error: 'Apagar conversa só funciona no Mac.' }),
    // ramificar de verdade é só criar conversa nova: vai pelo mesmo cano
    sessaoFork: (o) => chamar('sessao:fork', o),
    /* g2-estudar: o Estudar no celular. O registro dos estudos e o baralho moram no Mac e vêm pelo mesmo
       cano (lista PERMITIDOS do servidor-web.js). Apagar e "Salvar no caderno" só no Mac: respondem na hora. */
    estudoListar: (o) => chamar('estudo:listar', o),
    estudoGravar: (o) => chamar('estudo:gravar', o),
    estudoApagar: () => Promise.resolve({ ok: false, erro: 'Apagar um estudo só funciona no Mac.' }),
    estudoSalvarNota: () => Promise.resolve({ ok: false, erro: 'Salvar no caderno só funciona no Mac.' }),
    cartoesListar: () => chamar('cartoes:listar'),
    cartoesGuardar: (o) => chamar('cartoes:guardar', o),
    cartoesResponder: (o) => chamar('cartoes:responder', o),
    cartoesApagar: () => Promise.resolve({ ok: false, erro: 'Apagar um cartão só funciona no Mac.' }),
    skills: (e) => chamar('skills:list', e),
    /* prompts salvos e busca de arquivo do "@": os dois moram no Mac e vem pelo mesmo cano.
       Sem estas duas linhas o menu "/" do telefone morria inteiro num TypeError — o app.js e
       o MESMO arquivo nos dois, e o catch de dentro nao segura erro sincrono. */
    promptsLer: () => chamar('prompts:ler'),
    promptsSalvar: (l) => chamar('prompts:salvar', l),
    buscarArquivos: (o) => chamar('fs:buscarArquivos', o),
    /* Os tres itens do menu Anexar caiam aqui e nao faziam NADA: o menu fechava e pronto.
       Agora 'Enviar foto ou vídeo' abre a Fototeca do proprio celular de verdade. Arquivo comum
       e pasta nao tem cano ate o Mac, e nem aparecem mais no menu do telefone: se alguem cair
       aqui assim mesmo, ouve o porque em vez de o toque morrer calado. */
    pickFiles: (tipo) => {
      // 26/09: o "Anexar arquivo" do + pede 'tudo'; no telefone isso é a galeria/arquivos dele
      if (tipo === 'image' || tipo === 'tudo') return escolherArquivo();
      alert(semMac(tipo === 'folder'
        ? 'No iPhone escreva o caminho da pasta na mensagem: a janela de pastas só abre no Mac.'
        : 'No iPhone dá para anexar foto e vídeo (use "Enviar foto ou vídeo" ou "Fotografar"). Outro tipo de arquivo, só pelo Mac.'));
      return Promise.resolve([]);
    },
    pickPhoto: () => Promise.resolve(null),
    // erro interno do processo principal so chega na janela do Mac; aqui e so pra a tela
    // nao ter de checar se a funcao existe
    onErroApp: () => {},
    onConfigMudou: () => {},   // aviso entre janelas do Mac
    telaErro: (t) => chamar('tela:erro', t),
    anexoLer: (f) => chamar('anexo:ler', f),
    colados: () => Promise.resolve({ arquivos: [] }),
    // foto tirada no telefone tambem vira arquivo: quem grava e o Mac, no mesmo colados/
    imagemSalvar: (o) => chamar('imagem:salvar', o),
    // este é só leitura: quem passa a Vision na imagem é o Mac, e o texto volta pelo mesmo cano
    ocrLer: (o) => chamar('ocr:ler', o),
    // o quadro branco funciona no iPhone/iPad igual ao Mac: quem grava o PNG e o JSON e o Mac
    quadroSalvar: (o) => chamar('quadro:salvar', o),
    quadroRascunhoGravar: (o) => chamar('quadro:rascunhoGravar', o),
    quadroRascunhoLer: () => chamar('quadro:rascunhoLer'),
    verArquivo: (f) => chamar('arquivo:ver', f),
    revisarArquivo: async (f) => {
      const r = await chamar('arquivo:revisar', f);
      if (r && r.ticket && !r.erro) {
        r.url = location.origin + '/revisao/' + r.ticket + '/arquivo';
        r.baseUrl = location.origin + '/revisao/' + r.ticket + '/assets/';
      }
      return r;
    },
    revisaoConferir: (o) => chamar('arquivo:revisaoConferir', o),
    // quem fala com a VPS e sempre o Mac: aqui e so o mesmo cano de pedido
    verArquivoVps: (f) => chamar('arquivo:verVps', f),
    sessionsClaudeRemoto: (r) => chamar('sessions:claudeRemoto', r),
    sessionHistoryRemoto: (o) => chamar('sessions:historyRemoto', o),
    termLinhaShell: (cwd) => chamar('term:linhaShell', cwd),
    contaLer: (e) => chamar('conta:ler', e),
    usoLer: (e) => chamar('uso:ler', e),
    geminiModelos: () => chamar('gemini:modelos'),
    provedorSalvar: () => Promise.resolve({ error: 'Colar a chave só funciona no Mac.' }),
    provedorRemover: () => Promise.resolve({ error: 'Remover a chave só funciona no Mac.' }),
    /* Trocar a conta do Mac por um toque no telefone é exatamente o que não pode acontecer: o
       main já barra os cinco, e aqui a resposta sai na hora, com o tipo certo, para o menu não
       ficar 2 minutos esperando. Sem estas linhas o app.js (o MESMO arquivo nos dois) morreria
       num TypeError e derrubaria o boot do celular. */
    contasListar: () => Promise.resolve([]),
    contasDisponivel: () => Promise.resolve({ ok: false, motivo: 'Trocar de conta só funciona no Mac.' }),
    contasSalvar: () => Promise.resolve({ error: 'Guarde a conta pelo Mac.' }),
    contasTrocar: () => Promise.resolve({ error: 'Trocar de conta só funciona no Mac.' }),
    contasEsquecer: () => Promise.resolve({ error: 'Esqueça a conta pelo Mac.' }),
    codexReiniciar: () => Promise.resolve({ error: 'Reiniciar o Codex só funciona no Mac.' }),
    // este é só leitura: o telefone pode ver os Apps da conta igual ao Mac
    codexApps: () => chamar('codex:apps'),
    /* leva 10: as tres sao leitura pura e vao pelo mesmo cano do Wi-Fi. A Torre no telefone
       mostra os mesmos chats do Mac, e o chip do git some sozinho em pasta sem repositorio. */
    agentesClaude: () => chamar('agentes:claude'),
    gitStatus: (o) => chamar('git:status', o),
    gitDiff: (o) => chamar('git:diff', o),
    motoresVersoes: () => chamar('motores:versoes'),
    motoresDisponiveis: () => chamar('motores:disponiveis'),
    /* leva 11: no telefone ele VÊ quais robôs do Mac pararam (é leitura, vai pelo mesmo cano),
       mas não dispara nenhum — o main nem expõe esse canal ao Wi-Fi (R1). A resposta sai aqui
       na hora, com o tipo certo, senão o app.js (que é o MESMO arquivo nos dois) morreria num
       TypeError e derrubaria o boot do celular. */
    rotinasListar: () => chamar('rotinas:listar'),
    robosOutros: () => chamar('robos:outros'),
    robosRodar: () => Promise.resolve({ error: 'Rodar robô só funciona no Mac.' }),
    rotinasDisparar: () => Promise.resolve({ error: 'Disparar uma rotina só funciona no Mac.' }),
    /* g6-automacao: no celular ele VÊ os funcionários e diz "Já resolvi"; criar, ligar, apagar,
       log, Terminal, conectores e diagnóstico são do Mac (o main nem expõe ao Wi-Fi). */
    funcionariosListar: () => chamar('funcionarios:listar'),
    funcionariosResolvi: (o) => chamar('funcionarios:resolvi', o),
    funcionariosAbrir: () => Promise.resolve({ error: 'Abrir arquivo só no computador.' }),
    funcionariosLink: () => Promise.resolve({ error: 'Este link abre pelo navegador do celular.' }),
    rotinasDoCockpit: () => Promise.resolve({ itens: [] }),
    rotinasCriar: () => Promise.resolve({ error: 'Criar uma rotina só funciona no Mac.' }),
    rotinasApagar: () => Promise.resolve({ error: 'Apagar uma rotina só funciona no Mac.' }),
    rotinasLigar: () => Promise.resolve({ error: 'Ligar ou desligar uma rotina só funciona no Mac.' }),
    rotinasLog: () => Promise.resolve({ error: 'O log das rotinas só abre no Mac.' }),
    rotinasModelos: () => Promise.resolve(null),
    rotinasFinder: () => Promise.resolve({ error: 'O Finder é do Mac.' }),
    rotinasItensDeInicio: () => Promise.resolve({ error: 'Os Ajustes do Sistema são do Mac.' }),
    rotinasAbrirPasta: () => Promise.resolve({ error: 'A pasta da rotina abre só no Mac.' }),
    mcpDiagnostico: () => Promise.resolve({ error: 'O diagnóstico dos conectores só roda no Mac.' }),
    mcpRecarregar: () => Promise.resolve({ error: 'Recarregar os conectores só funciona no Mac.' }),
    conectoresLista: () => Promise.resolve({ error: 'A escolha dos conectores da aba é feita no Mac.' }),
    conectoresReligarCodex: () => Promise.resolve({ error: 'Religar os chats só funciona no Mac.' }),
    terminalContinuar: () => Promise.resolve({ ok: false, error: 'O Terminal é do Mac.' }),
    terminalAberto: () => Promise.resolve({ aberto: false }),
    onDeFora: () => {},
    deForaPronto: () => Promise.resolve({ ok: false }),
    contasCifraDisponivel: () => Promise.resolve({ ok: false }),
    mcpList: (e) => chamar('mcp:list', e),
    mcpAcao: (o) => chamar('mcp:acao', o),
    auth: (o) => chamar('auth:acao', o),
    // terminal
    termRun: (o) => chamar('term:run', o),
    termInput: (o) => chamar('term:input', o),
    termResize: (o) => chamar('term:resize', o),
    termKill: (o) => chamar('term:kill', o),
    onTermEvent: (cb) => { (ouvintes['term:event'] = ouvintes['term:event'] || []).push(cb); },
    // quem mostra aviso do sistema e' o Mac. Responder aqui na hora evita o TypeError que
    // derruba o boot do telefone (o app.js e' o MESMO arquivo nos dois).
    avisarAgente: () => Promise.resolve({ ok: false }),
    // o irmao dele: o "terminou" que a tela dispara no fim de TODA resposta. Sem esta linha o
    // telefone morria num TypeError bem no fim do turno, e o que vem depois nunca rodava: o
    // "trabalhando" nao saia, a bolinha verde nao acendia e a mensagem da fila nao ia embora.
    avisarPronto: () => Promise.resolve({ ok: false }),
    // atalho global é do teclado do MAC: o telefone não liga nem desliga isso. Responder aqui
    // na hora evita o TypeError que derrubaria o boot (o app.js é o MESMO arquivo nos dois).
    atalhosEstado: () => Promise.resolve({ falhos: [] }),
    atalhosLigar: () => Promise.resolve({ falhos: [] }),
    /* Caixa de entrada: a pasta e os arquivos moram no MAC, e o main nem expõe os três canais
       ao Wi-Fi (R1). Aqui as respostas saem na hora, com o tipo certo, para o app.js — que é o
       MESMO arquivo nos dois — não morrer num TypeError e derrubar o boot do telefone.
       O onInbox existe e não faz nada: aviso de arquivo que está no Mac não serve aqui. */
    inboxConsumir: () => Promise.resolve({ error: 'A caixa de entrada é do Mac.' }),
    inboxPasta: () => Promise.resolve(null),
    inboxOuvindo: () => Promise.resolve({ ok: false }),
    onInbox: () => {},
    /* leva 12: estas oito a tela chama e aqui nao existiam. Cada uma derrubava o telefone num
       TypeError no meio da tarefa (o app.js e o MESMO arquivo nos dois). As tres de baixo sao
       trabalho de arquivo e de leitura, e o main ja as serve pelo Wi-Fi: vao pelo mesmo cano,
       quem faz e o Mac. As de baixo delas ficam so aqui mesmo. */
    desfazerEdicao: (o) => chamar('arquivo:desfazer', o),
    salvarNoVault: (o) => chamar('vault:salvar', o),
    configClaude: () => chamar('config:claude'),
    // ditar: o celular grava pelo microfone DELE e o Mac so passa o texto a limpo, igual ao ocrLer
    ditar: (o) => chamar('voz:transcrever', o),
    /* ja o ditado AO VIVO escuta o microfone DO MAC: por Wi-Fi isso abriria o microfone de casa
       a distancia. Respondendo 'ok: false' a tela cai sozinha no ditado normal, que funciona aqui. */
    vozVivo: () => Promise.resolve({ ok: false }),
    vozParar: () => Promise.resolve({ ok: true }),
    // puxar a aba aberta e ler o navegador DO MAC; do celular so daria a aba que ficou la
    abaDoNavegador: () => Promise.resolve({ error: 'Puxar a aba do navegador só funciona no Mac.' }),
    // aviso de motor atualizado o Mac manda so pra janela dele: aqui fica quieto, como o onMenu
    onMotorAtualizado: () => {},
    /* copiar: no Mac quem copia e o processo principal, porque dentro do app o clipboard do
       navegador as vezes e barrado. No telefone e o contrario — o clipboard que serve e o do
       proprio celular. Se o navegador barrar, o app.js ja tem a segunda tentativa dele. */
    copiar: (t) => (navigator.clipboard
      ? navigator.clipboard.writeText(String(t == null ? '' : t))
      : Promise.reject(new Error('o navegador nao deixa copiar aqui'))),
    // no telefone nao faz sentido mexer no servidor nem abrir janela do Mac
    webEstado: () => Promise.resolve({ ligado: true, endereco: location.origin, senha: '' }),
    webLigar: () => Promise.resolve({ ligado: true, endereco: location.origin, senha: '' }),
    openUrl: abrirAba,
    onPaneEvent: (cb) => { (ouvintes['pane:event'] = ouvintes['pane:event'] || []).push(cb); },
    // espelho do Mac (espelho.js): o retrato e as mudancas dos chats da janela principal
    espelhoEstado: (o) => chamar('espelho:estado', o),
    espelhoCmd: (o, vez) => chamar('espelho:cmd', o, vez),
    onEspelho: (cb) => { (ouvintes['espelho'] = ouvintes['espelho'] || []).push(cb); },
    onCodexEvent: (cb) => { (ouvintes['codex:event'] = ouvintes['codex:event'] || []).push(cb); },
    onMenu: () => {},
    /* g3-debate — debate entre motores e concurso de agentes: rodam IA e mexem no git do Mac, os
       canais ficam fora do Wi-Fi. Aqui respondem que só funcionam no Mac (e a tela esconde os itens). */
    ...Object.fromEntries(['debateStart', 'debateGet', 'debateList', 'debateLeitura', 'debateContinue', 'debateStop', 'debateReview',
      'concursoCriar', 'concursoResumo', 'concursoDescartar', 'concursoFecharLado', 'concursoLimparOrfaos', 'concursoEscolhido']
      .map((n) => [n, () => Promise.resolve({ error: 'Isto só funciona no Mac.' })])),
    onDebateEvent: () => {},
    /* g5-tela — os quatro são só da janela do Mac (tiram print da tela ou leem arquivo do
       disco): no telefone respondem na hora, sem ir ao Mac. A tela também esconde os botões aqui
       (window.SEM_ELECTRON), então isto é só a rede para não quebrar. */
    printPagina: () => Promise.resolve({ ok: false, error: 'O print da página só sai na janela do Mac.' }),
    recorteTirar: () => Promise.resolve({ error: 'O recorte de tela só existe na janela do Mac.' }),
    recorteAjustes: () => Promise.resolve({ error: 'Só na janela do Mac.' }),
    chaveMidia: () => Promise.resolve(null),
    /* g1-conversa — recursos da conversa que são só do Mac: aqui respondem "não" sem quebrar a tela
       (o app.js nem mostra os botões no celular: confere window.SEM_ELECTRON antes) */
    // 30/11: a voz clonada do ElevenLabs toca no próprio celular (o Mac prepara o áudio em /voz)
    vozEstado: () => chamar('voz:estado'),
    vozCelular: (o) => chamar('voz:celular', o),
    ouvirFalar: () => Promise.resolve({ ok: false, error: 'Isto só funciona no Mac.' }),
    ouvirParar: () => Promise.resolve({ ok: true, parou: false }),
    ouvirVozes: () => Promise.resolve({ vozes: [], escolhida: '' }),
    onOuvirFim: () => {},
    proximoSugerir: () => Promise.resolve({ itens: [] }),
    proximoCancelar: () => Promise.resolve({ ok: true, cancelou: false }),
    copiarTabela: () => Promise.resolve({ ok: false, error: 'Isto só funciona no Mac.' }),
    exportarResposta: () => Promise.resolve({ ok: false, error: 'Isto só funciona no Mac.' }),
    miniPedido: () => Promise.resolve({ ok: false, erro: 'A mini página só abre no Mac.' }),
    onMini: () => {},
    /* g4-seguranca: no celular a caixa de revisão é só para ver, e o "aprovar de longe" acha e
       responde o pedido de um chat do Mac. O resto (ajustes da trava, rodar ação de robô, abrir
       arquivo, mandar teste do aviso, guardar o plano) é do Mac: responde na hora, sem TypeError. */
    revisaoListar: () => chamar('revisao:listar'),
    longeVer: (o) => chamar('longe:ver', o),
    longeResponder: (o) => chamar('longe:responder', o),
    longeRetrato: () => Promise.resolve(false),
    segurancaLer: () => Promise.resolve({}),
    segurancaGravar: () => Promise.resolve({ ok: false, error: 'Os ajustes de segurança são do Mac.' }),
    travaAbrirLista: () => Promise.resolve({ ok: false, error: 'A lista da trava abre no Mac.' }),
    travaConferir: () => Promise.resolve({ motivo: '' }),
    onSegurancaRecado: () => {},
    revisaoAcao: () => Promise.resolve({ erro: 'Aprovar, rodar e arquivar só no Mac.' }),
    revisaoConcluir: () => Promise.resolve({ erro: 'Aprovar, rodar e arquivar só no Mac.' }),
    revisaoMiniatura: () => Promise.resolve({ erro: 'Só no Mac.' }),
    revisaoImagem: () => Promise.resolve({ erro: 'Só no Mac.' }),
    revisaoAbrir: () => Promise.resolve({ error: 'Só no Mac.' }),
    revisaoLink: () => Promise.resolve({ error: 'Só no Mac.' }),
    revisaoAbrirPasta: () => Promise.resolve({ error: 'Só no Mac.' }),
    onRevisaoMudou: () => {},
    imessageTeste: () => Promise.resolve({ ok: false, error: 'O teste do aviso sai do Mac.' }),
    telegramTeste: () => Promise.resolve({ ok: false, error: 'O teste do aviso sai do Mac.' }),
    telegramEstado: () => Promise.resolve({}),
    planoGuardar: () => Promise.resolve({ ok: false }),
  };
  // as respostas prontas daqui de cima também passam pela limpeza na versão da equipe
  if (TIME) for (const k of Object.keys(window.api)) {
    const f = window.api[k];
    window.api[k] = (...a) => { const r = f(...a); return r && typeof r.then === 'function' ? r.then(limpar) : r; };
  }

  /* ---- rede de seguranca: nunca mais travar por falta de uma funcao ----
     O app.js e o MESMO arquivo no Mac e no telefone. Toda vez que alguem cria uma funcao nova
     la e esquece de acrescentar aqui, o telefone morre num TypeError NO MEIO de uma tarefa, e
     tudo que vinha depois naquela linha nao acontece. Foi assim que o chat ficou preso em
     "trabalhando" pra sempre. Daqui pra frente, funcao que faltar responde "nao deu" e a tela
     segue viva em vez de quebrar.
     Dois cuidados: 'then' fica de fora, senao o window.api passaria por promessa e travaria
     quem esperasse por ele; e a tela as vezes PERGUNTA se a funcao existe para decidir o que
     mostrar no telefone (if (window.api.vozVivo)) — a partir daqui a resposta e sempre sim,
     entao funcao nova que o telefone NAO deve ter e melhor declarar la em cima, respondendo
     'ok: false', do que deixar cair aqui. */
  const FORA_DA_REDE = new Set(['then', 'catch', 'finally', 'toJSON']);
  window.api = new Proxy(window.api, {
    get(alvo, nome) {
      if (typeof nome !== 'string' || nome in alvo) return alvo[nome];
      if (FORA_DA_REDE.has(nome) || !/^[a-z][A-Za-z0-9_]*$/.test(nome)) return undefined;
      console.warn('[cockpit] o web.js nao tem "' + nome + '": respondendo que so funciona no Mac.');
      return () => Promise.resolve(limpar({ ok: false, error: 'Isto só funciona no Mac.' }));
    },
  });
})();
