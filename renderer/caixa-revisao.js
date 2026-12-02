/* ===================== LEVA 11 (2) — CAIXA DE REVISÃO (15/10/2026) =====================
   g4-seguranca (21/11/2026): aqui ela é uma coluna própria, "Para revisar", com o ícone da bandeja
   na barra da esquerda e o número no selo do ícone (este Cockpit não tem o painel Rotinas da
   referência). Sem nada para revisar, a coluna diz isso e o selo some.
   Mostra o que os robôs deste Mac produziram ou onde falharam: o .json que um robô gravou em
   ~/.cockpit/revisao/, a rotina do painel Rotinas que falhou e o vídeo do robô do canal
   esperando aprovação (o main monta tudo: revisao.js). Cada item: de onde veio, quando, resumo,
   miniaturas dos arquivos, os botões do robô, "Concluído" e "Descartar" (os dois arquivam).

   Regras desta tela:
     - texto do item vem de FORA: entra sempre por textContent, nunca por innerHTML;
     - a tela manda só a CHAVE do item e o número da ação: o comando é o que o main leu do disco;
     - ação perigosa (ou que casa na trava de segurança) pergunta antes, mostrando o comando;
     - no celular a coluna é só para ver (o main nem manda o comando, o caminho ou o log).

   Carregado depois do app.js: usa $, $$, ico, mostrarAviso, focusPane e o painel de Rotinas
   dele. A parte pura (Logica) também é lida pelo teste em Node. */
(function (raiz) {
  'use strict';

  /* ---------------------------------------------------------------- parte pura */
  // a confirmação de uma ação perigosa: o texto do robô (ou um padrão), a trava e o comando
  function textoDaConfirmacao(acao, item) {
    const a = acao || {}, it = item || {};
    const linhas = [a.confirmacao || ('Rodar "' + (a.rotulo || 'ação') + '" de "' + (it.titulo || 'item') + '"?')];
    if (a.motivo) linhas.push('', '⚠️ ' + String(a.motivo).replace(/^Trava de segurança:\s*/, 'Trava de segurança: '));
    else if (a.perigosa) linhas.push('', 'O robô marcou esta ação como importante.');
    if (a.comandoTexto) linhas.push('', 'Comando: ' + a.comandoTexto);
    return linhas.join('\n');
  }
  const precisaConfirmar = (a) => !!(a && (a.perigosa || a.motivo || a.primeiraVez));
  /* auditoria leva 11: a pergunta da PRIMEIRA vez que um robô roda um comando (a combinação
     origem + programa + subcomando que o main ainda não viu): o comando inteiro e a pasta, o
     aviso da trava ou do robô, e o "Permitir sempre para este robô" só quando a ação não é
     perigosa nem casa na trava (essas perguntam sempre). */
  function textosDaPrimeiraVez(acao, item) {
    const a = acao || {}, it = item || {};
    const quem = a.origem || it.origem || 'Este robô';
    const aviso = a.motivo ? '⚠️ ' + String(a.motivo).replace(/^Trava de segurança:\s*/, 'Trava de segurança: ')
      : a.perigosa ? 'O robô marcou esta ação como importante: ela pergunta toda vez.' : '';
    return {
      titulo: 'Comando novo deste robô',
      frase: '“' + quem + '” quer rodar “' + (a.rotulo || 'ação') + '” pela primeira vez. Confira o que vai rodar:',
      comando: a.comandoInteiro || a.comandoTexto || '',
      pasta: a.pastaDaAcao || '',
      confirmacao: a.confirmacao || '',
      aviso,
      podeSempre: a.podePermitirSempre === true,
    };
  }
  // o número do ícone: some com zero, "9+" a partir de 10
  const textoDoSelo = (n) => (!(n > 0) ? '' : n > 9 ? '9+' : String(Math.floor(n)));
  // "hoje 08:15", "ontem 22:00", "14/10 03:12"
  function quandoCurto(iso, agora) {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return '';
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dias = Math.round((dia(new Date(agora || Date.now())) - dia(d)) / 86400000);
    if (dias === 0) return 'hoje ' + hora;
    if (dias === 1) return 'ontem ' + hora;
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + hora;
  }
  // resumo comprido abre recolhido (3 linhas); "Mais" mostra o resto
  const resumoComprido = (t) => String(t || '').length > 220 || String(t || '').split('\n').length > 3;

  const Logica = { textoDaConfirmacao, precisaConfirmar, textosDaPrimeiraVez, textoDoSelo, quandoCurto, resumoComprido };
  if (typeof module !== 'undefined' && module.exports) module.exports = Logica;
  if (typeof window === 'undefined' || !raiz.document) return;

  /* ---------------------------------------------------------------- a coluna */
  const SEM_ELECTRON = !!raiz.SEM_ELECTRON;
  const api = () => raiz.api || {};
  let cache = { itens: [], defeituosos: [], pasta: '', aviso: '', erro: '', quando: 0 };
  let geracao = 0;
  const ocupadas = new Set();      // "chave#indice" rodando agora (trava do duplo clique)
  const saidas = new Map();        // chave -> { ok, titulo, texto }: o resultado da última ação
  const pedindoTexto = new Map();  // chave -> índice da ação que espera o texto (Rejeitar…)
  const rascunho = new Map();      // chave -> o que já foi digitado (o repaint não apaga)
  const miniaturas = new Map();    // "chave#indice" -> data URL | '' (falhou) | null (lendo)
  const abertos = new Set();       // chaves com o resumo aberto inteiro

  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  // leva 18: a caixa mora no painel Rotinas: ela está à vista quando ele está
  const visivel = () => {
    const v = $('.side-view[data-view="robos"]'), lat = $('#sidebar');
    return !!v && !v.classList.contains('hidden') && !!lat && !lat.classList.contains('hidden');
  };
  // há o que mostrar na seção: item, .json com defeito, erro ou aviso de leitura (vazia = a seção some)
  const temAlgo = () => !!(cache.itens.length || cache.defeituosos.length || cache.erro || cache.aviso);
  const aviso = (id, texto, tipo) => { try { mostrarAviso({ id: 'revisao-' + id, texto, tipo: tipo || 'info', reseta: Date.now() }); } catch {} };

  // leva 18: o selo é o do relógio (Rotinas), que soma as paradas e o que revisar
  function pintarSelo() {
    if (raiz.G6Rotinas && raiz.G6Rotinas.selo) raiz.G6Rotinas.selo();   // um selo só, no robozinho
  }

  async function buscar() {
    const g = ++geracao;
    cache.quando = Date.now();
    let r = null, erro = '';
    try { r = api().revisaoListar ? await api().revisaoListar() : { itens: [] }; } catch (e) { erro = String((e && e.message) || e); }
    if (g !== geracao) return false;   // uma busca mais nova já chegou: esta não pinta por cima
    if (erro || !r || r.error) { cache.erro = erro || (r && r.error) || 'não consegui ler a caixa'; return true; }
    // robô que falhou já é cartão vermelho na lista: aqui só o que um robô mandou para ele decidir
    cache = { itens: Array.isArray(r.itens) ? r.itens.filter((it) => it.fonte !== 'rotina') : [], defeituosos: Array.isArray(r.defeituosos) ? r.defeituosos : [],
      pasta: r.pasta || '', aviso: r.aviso || '', erro: '', quando: cache.quando };
    // a saída de uma ação de item que sumiu (aprovado, arquivado) não fica pendurada
    const vivas = new Set(cache.itens.map((it) => it.chave));
    for (const m of [saidas, pedindoTexto, rascunho]) for (const k of [...m.keys()]) if (!vivas.has(k)) m.delete(k);
    for (const k of [...miniaturas.keys()]) if (!vivas.has(k.split('#')[0])) miniaturas.delete(k);
    return true;
  }

  async function pintar(forcar) {
    const box = $('#revisao'), bloco = $('#revBloco');
    if (forcar || Date.now() - cache.quando > 20000) {
      if (!(await buscar())) return;
      pintarSelo();
    }
    if (!box || !visivel()) return;
    // leva 18: sem nada para revisar a seção some (como o "Parou de funcionar" sem rotina parada)
    if (bloco) bloco.classList.toggle('hidden', !temAlgo());
    const n = cache.itens.length;
    const conta = $('#revConta');
    if (conta) { conta.textContent = n ? n + (n === 1 ? ' item' : ' itens') : ''; conta.title = n + ' para revisar'; }
    // a rolagem do painel (a caixa em cima + a lista das rotinas) fica onde estava ao repintar
    const rolador = $('#revRolagem'), rolagem = rolador ? rolador.scrollTop : 0;
    box.replaceChildren();
    const rod = $('#revRodape');
    if (rod && !SEM_ELECTRON && !rod.childNodes.length) rod.appendChild(rodape());
    if (cache.erro) box.appendChild(el('div', 'rev-nota', 'Não consegui ler a caixa: ' + cache.erro));
    if (cache.aviso) box.appendChild(el('div', 'rev-nota', cache.aviso));
    for (const it of cache.itens) box.appendChild(cartao(it));
    if (cache.defeituosos.length) box.appendChild(comDefeito());
    // a lista do celular chega marcada "só ver" (o main tira comando, caminho e log). O "Abrir a pasta" do
    // Mac mora no rodapé do painel Rotinas (rodapeDaCaixa), que existe com a caixa vazia também.
    const soVer = SEM_ELECTRON || cache.itens.some((it) => it.soVer);
    if (soVer && n) box.appendChild(el('div', 'rev-nota', 'Aprovar, rodar e arquivar só no Mac. Aqui é só para ver.'));
    if (rolador) rolador.scrollTop = rolagem;
    const campo = $('.rev-texto input', box);
    if (campo && campo.dataset.foco === '1') { campo.focus(); campo.setSelectionRange(campo.value.length, campo.value.length); }
  }

  function cartao(it) {
    const c = el('article', 'rev-item' + (it.fonte === 'rotina' ? ' falha' : ''));
    c.dataset.chave = it.chave;
    const cab = el('div', 'rev-cab');
    if (it.fonte === 'rotina') { const a = el('span', 'rev-alerta'); a.innerHTML = ico('warn'); cab.appendChild(a); }
    cab.append(el('span', 'rev-origem', it.origem), el('span', 'rev-quando', quandoCurto(it.quando)));
    cab.title = it.id;
    c.append(cab, el('div', 'rev-tit', it.titulo));
    if (it.resumo) {
      const r = el('div', 'rev-resumo', it.resumo);
      const longo = resumoComprido(it.resumo);
      if (longo && !abertos.has(it.chave)) r.classList.add('cortado');
      c.appendChild(r);
      if (longo) {
        const m = el('button', 'rev-mais', abertos.has(it.chave) ? 'Menos' : 'Mais');
        m.type = 'button';
        m.addEventListener('click', () => { if (abertos.has(it.chave)) abertos.delete(it.chave); else abertos.add(it.chave); pintar(false); });
        c.appendChild(m);
      }
    }
    if (it.log) { const pre = el('pre', 'rev-log', it.log); c.appendChild(pre); requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; }); }
    if (it.arquivos && it.arquivos.length) c.appendChild(arquivos(it));
    if (it.soVer || SEM_ELECTRON) {
      if (it.link) c.appendChild(linhaDoLink(it));
      return c;
    }
    if (it.link) c.appendChild(linhaDoLink(it));
    if (pedindoTexto.has(it.chave)) c.appendChild(campoDeTexto(it, it.acoes[pedindoTexto.get(it.chave)]));
    c.appendChild(botoes(it));
    const s = saidas.get(it.chave);
    if (s) {
      const sx = el('div', 'rev-saida ' + (s.ok ? 'ok' : 'erro'));
      sx.appendChild(el('div', 'rev-saida-tit', s.titulo));
      if (s.texto) sx.appendChild(el('pre', 'rev-saida-txt', s.texto));
      c.appendChild(sx);
    }
    return c;
  }

  function arquivos(it) {
    const box = el('div', 'rev-arqs');
    for (const a of it.arquivos) {
      const k = it.chave + '#' + a.indice;
      if (a.imagem && a.existe && !SEM_ELECTRON && !it.soVer) {
        const f = el('div', 'rev-foto');
        const b = el('button', 'rev-mini'); b.type = 'button';
        b.title = a.nome + ' · abrir no app padrão ' + (typeof MAQUINA === 'string' && MAQUINA !== 'Mac' ? 'do computador' : 'do Mac');   // Windows (22/10/2026)
        b.setAttribute('aria-label', 'Abrir ' + a.nome);
        const src = miniaturas.get(k);
        if (src) { const img = el('img'); img.alt = a.nome; img.src = src; b.appendChild(img); }
        else { b.classList.add('lendo'); if (src === undefined) lerMiniatura(it, a); }
        b.addEventListener('click', () => abrirArquivo(it, a));
        f.append(b);
        // "Marcar" só onde existe o marcador de print (renderer/marcar-print.js da referência)
        if (raiz.MarcarPrint && typeof mandarImagemMarcada === 'function') {
          const m = el('button', 'rev-marcar'); m.type = 'button';
          m.innerHTML = ico('pencil'); m.appendChild(el('span', '', 'Marcar'));
          m.title = 'Circular, riscar e comentar em cima desta imagem e mandar ao chat aberto';
          m.addEventListener('click', () => marcar(it, a));
          f.append(m);
        }
        box.appendChild(f);
        continue;
      }
      const b = el('button', 'rev-arq'); b.type = 'button';
      b.innerHTML = ico(a.imagem ? 'photo' : 'doc');
      b.appendChild(el('span', 'rev-arq-nome', a.nome));
      b.title = a.existe ? (a.caminho || a.nome) : 'Este arquivo não existe mais';
      if (!a.existe) b.classList.add('sumiu');
      if (!a.existe || SEM_ELECTRON || it.soVer) b.disabled = true;
      else b.addEventListener('click', () => abrirArquivo(it, a));
      box.appendChild(b);
    }
    return box;
  }

  async function lerMiniatura(it, a) {
    const k = it.chave + '#' + a.indice;
    miniaturas.set(k, null);
    let r = null;
    try { r = await api().revisaoMiniatura({ chave: it.chave, indice: a.indice }); } catch {}
    miniaturas.set(k, (r && r.dados) || '');
    if (visivel()) pintar(false);
  }

  function linhaDoLink(it) {
    const b = el('button', 'rd-bt rd-sem-moldura rev-link'); b.type = 'button';
    b.innerHTML = ico('external'); b.appendChild(el('span', '', 'Abrir link'));
    b.title = it.link;
    if (SEM_ELECTRON || it.soVer) { b.addEventListener('click', () => { try { raiz.open(it.link, '_blank', 'noopener'); } catch {} }); return b; }
    b.addEventListener('click', async () => {
      let r = null;
      try { r = await api().revisaoLink({ chave: it.chave }); } catch (e) { r = { error: String((e && e.message) || e) }; }
      if (r && r.error) aviso('link', 'Não consegui abrir o link: ' + r.error, 'erro');
    });
    return b;
  }

  function botao(txt, cls, fn, dica) {
    const b = el('button', 'rd-bt' + (cls ? ' ' + cls : ''), txt); b.type = 'button';
    if (dica) b.title = dica;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
    return b;
  }

  function botoes(it) {
    const box = el('div', 'rev-acoes');
    if (it.rotina) {
      if (it.rotina.temLog) box.appendChild(botao('Ver log', '', () => verLogDaRotina(it.rotina.nome), 'Abre a rotina no painel Rotinas, com o log'));
      if (it.rotina.podeRodar) box.appendChild(botao('Rodar de novo', '', () => rodarRotina(it), 'Roda esta rotina agora, sem esperar a hora marcada'));
    }
    it.acoes.forEach((a, i) => {
      const k = it.chave + '#' + a.indice;
      const b = botao(a.rotulo, i === 0 ? 'rd-principal' : '', () => rodarAcao(it, a));
      if (precisaConfirmar(a)) { b.classList.add('rev-perigosa'); b.title = a.motivo ? a.motivo : a.primeiraVez && !a.perigosa ? 'Comando novo deste robô: pergunta antes de rodar' : 'Pergunta antes de rodar'; }
      if (a.indisponivel) { b.disabled = true; b.title = a.indisponivel; }
      if (ocupadas.has(k)) { b.disabled = true; b.textContent = ''; b.appendChild(el('span', 'rd-anel')); b.appendChild(el('span', '', a.rotulo)); }
      box.appendChild(b);
    });
    // Concluído e Descartar numa linha própria, sempre no mesmo lugar (a coluna é estreita)
    const fim = el('div', 'rev-fim');
    fim.appendChild(botao('Concluído', '', () => concluir(it, 'concluido'), 'Sai da caixa (fica guardado 30 dias)'));
    fim.appendChild(botao('Descartar', 'rd-sem-moldura', () => concluir(it, 'descartado'), 'Sai da caixa sem fazer nada (fica guardado 30 dias)'));
    const tudo = document.createDocumentFragment();
    if (box.childNodes.length) tudo.appendChild(box);
    tudo.appendChild(fim);
    return tudo;
  }

  /* "Rejeitar…": o robô pede um texto (o motivo). Campo na própria linha — o prompt() não existe
     no Electron. Enter manda, Esc cancela. O texto vira UM argumento no fim do comando. */
  function campoDeTexto(it, a) {
    const box = el('div', 'rev-texto');
    const campo = el('input'); campo.type = 'text'; campo.maxLength = 300;
    campo.placeholder = a.pedeTexto || 'Escreva aqui';
    campo.setAttribute('aria-label', a.pedeTexto || a.rotulo);
    campo.value = rascunho.get(it.chave) || '';
    campo.dataset.foco = '1';
    campo.addEventListener('input', () => rascunho.set(it.chave, campo.value));
    const mandar = () => { const t = campo.value.trim(); if (!t) { campo.focus(); return; } rodarAcao(it, a, t); };
    const cancelar = () => { pedindoTexto.delete(it.chave); rascunho.delete(it.chave); pintar(false); };
    campo.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); mandar(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelar(); }
    });
    box.append(campo, botao(a.rotulo.replace(/…$/, ''), 'rd-principal', mandar), botao('Cancelar', 'rd-sem-moldura', cancelar));
    return box;
  }

  /* a janela da primeira vez (o confirm() do sistema não tem caixa de marcar). Devolve null
     (cancelou) ou { permitirSempre } */
  function perguntarPrimeiraVez(a, it) {
    return new Promise((res) => {
      if (typeof abrirModalGlobal !== 'function') { res(confirm(textoDaConfirmacao(a, it)) ? { permitirSempre: false } : null); return; }
      const t = textosDaPrimeiraVez(a, it);
      let feito = false;
      const fim = (v) => { if (feito) return; feito = true; aoFecharModalGlobal = null; fecharModalGlobal(); res(v); };
      const cx = abrirModalGlobal();
      cx.classList.add('cx-rev-primeira');
      aoFecharModalGlobal = () => { if (!feito) { feito = true; res(null); } };
      // montada por elemento: o texto do robô entra só por textContent (nunca innerHTML)
      const top = el('div', 'mo-top');
      const x = el('button', 'mo-x'); x.type = 'button'; x.title = 'Fechar'; x.innerHTML = ico('x');
      top.append(el('span', 'mo-tit', t.titulo), el('span', 'mo-gap'), x);
      const form = el('div', 'rp-form');   // sem o mo-form: lá todo input vira campo de texto largo
      form.append(el('p', 'rp-frase', t.frase), el('pre', 'rp-cmd', t.comando));
      const onde = el('div', 'rp-pasta'); onde.append(el('span', 'rp-rot', 'Na pasta'), el('code', 'rp-onde', t.pasta));
      form.appendChild(onde);
      if (t.confirmacao) form.appendChild(el('p', 'rp-conf', t.confirmacao));
      if (t.aviso) form.appendChild(el('p', 'rp-aviso', t.aviso));
      const sempre = el('label', 'rp-sempre');
      const caixa = el('input'); caixa.type = 'checkbox';
      sempre.append(caixa, el('span', '', 'Permitir sempre para este robô'));
      if (t.podeSempre) form.appendChild(sempre);
      const rodape = el('div', 'mo-rodape');
      const rodar = el('button', 'mo-btn destaque rp-rodar', 'Rodar'); rodar.type = 'button';
      const cancela = el('button', 'mo-btn rp-cancela', 'Cancelar'); cancela.type = 'button';
      rodape.append(rodar, cancela);
      cx.append(top, form, rodape);
      x.onclick = () => fim(null);
      cancela.onclick = () => fim(null);
      rodar.onclick = () => fim({ permitirSempre: t.podeSempre && caixa.checked });
      setTimeout(() => { try { cancela.focus(); } catch {} }, 0);
    });
  }
  // pergunta (primeira vez ou perigosa/trava) e devolve null ou { permitirSempre }
  async function perguntarAntes(a, it) {
    if (a.primeiraVez) return perguntarPrimeiraVez(a, it);
    return confirm(textoDaConfirmacao(a, it)) ? { permitirSempre: false } : null;
  }

  async function rodarAcao(it, a, texto) {
    const k = it.chave + '#' + a.indice;
    if (ocupadas.has(k) || a.indisponivel) return;
    if (a.pedeTexto && texto === undefined) { pedindoTexto.set(it.chave, a.indice); pintar(false); return; }
    let confirmado = false, sempre = false;
    if (precisaConfirmar(a)) { const ok = await perguntarAntes(a, it); if (!ok) return; confirmado = true; sempre = ok.permitirSempre === true; }
    ocupadas.add(k); pintar(false);
    const pedir = (c, ps) => api().revisaoAcao({ chave: it.chave, indice: a.indice, texto: texto || '', confirmado: c, assinatura: a.assinatura || '', ...(ps ? { permitirSempre: true } : {}) });
    let r = null;
    try {
      r = await pedir(confirmado, sempre);
      // a trava (ou o "permitir sempre") pode ter mudado depois da lista: quem decide é o main, e ele pede o OK aqui
      if (r && r.precisaConfirmar) {
        const ok = await perguntarAntes({ ...a, motivo: r.motivo, confirmacao: r.confirmacao, comandoTexto: r.comandoTexto,
          perigosa: !r.primeiraVez || a.perigosa, primeiraVez: !!r.primeiraVez, origem: r.origem, comandoInteiro: r.comandoInteiro,
          pastaDaAcao: r.pastaDaAcao, podePermitirSempre: r.podePermitirSempre }, it);
        r = ok ? await pedir(true, ok.permitirSempre === true) : { cancelado: true };
      }
    } catch (e) { r = { erro: String((e && e.message) || e) }; }
    ocupadas.delete(k);
    if (r && r.cancelado) { pintar(false); return; }
    // o robô reescreveu o item: mostra a versão nova em vez de rodar o que ninguém viu
    if (r && r.mudou) { aviso(it.chave, 'O robô mudou "' + it.titulo + '" agora há pouco: confira de novo antes de rodar.', 'alerta'); await pintar(true); return; }
    const ok = !!(r && r.ok);
    const titulo = ok ? '"' + a.rotulo.replace(/…$/, '') + '" deu certo.' : '"' + a.rotulo.replace(/…$/, '') + '" não deu certo: ' + ((r && r.erro) || 'erro desconhecido');
    saidas.set(it.chave, { ok, titulo, texto: (r && r.saida) || '' });
    if (ok) { pedindoTexto.delete(it.chave); rascunho.delete(it.chave); }
    // o item pode sumir com a ação (vídeo aprovado sai da fila): a tarja diz o que aconteceu
    aviso(it.chave, titulo + ' · ' + it.titulo, ok ? 'info' : 'erro');
    await pintar(true);
  }

  async function concluir(it, como) {
    let r = null;
    try { r = await api().revisaoConcluir({ chave: it.chave, como }); } catch (e) { r = { erro: String((e && e.message) || e) }; }
    if (!r || r.erro) { aviso('arquivar', 'Não consegui tirar da caixa: ' + ((r && r.erro) || 'erro desconhecido'), 'erro'); return; }
    cache.itens = cache.itens.filter((x) => x.chave !== it.chave);
    cache.defeituosos = cache.defeituosos.filter((d) => 'arq:' + d.nome !== it.chave);
    pintarSelo(); pintar(false);
  }

  async function abrirArquivo(it, a) {
    let r = null;
    try { r = await api().revisaoAbrir({ chave: it.chave, indice: a.indice }); } catch (e) { r = { error: String((e && e.message) || e) }; }
    if (r && r.error) aviso('abrir', 'Não consegui abrir "' + a.nome + '": ' + r.error, 'erro');
  }

  /* Marcar e comentar (o mesmo do "Ver como ficou"): a imagem marcada e o texto vão como
     mensagem sua para o chat que está em foco. */
  async function marcar(it, a) {
    const P = typeof focusPane !== 'undefined' ? focusPane : null;
    if (!P || typeof mandarImagemMarcada !== 'function' || !raiz.MarcarPrint) { aviso('marcar', 'Abra um chat para mandar a imagem marcada.', 'alerta'); return; }
    let r = null;
    try { r = await api().revisaoImagem({ chave: it.chave, indice: a.indice }); } catch (e) { r = { erro: String((e && e.message) || e) }; }
    if (!r || !r.dados) { aviso('marcar', 'Não consegui abrir a imagem: ' + ((r && r.erro) || 'erro desconhecido'), 'erro'); return; }
    raiz.MarcarPrint.abrir({
      src: r.dados, escala: 1, sub: a.nome + ' · ' + it.titulo,
      aoMandar: (png, info) => mandarImagemMarcada(P, png, { ...info, origem: '"' + a.nome + '" (' + it.origem + ': ' + it.titulo + ')', tamanho: '', escala: 1 }),
    });
  }

  // a rotina que falhou: o painel Rotinas já sabe mostrar o log e disparar (com a pergunta dele)
  async function verLogDaRotina(nome) {
    if (typeof abrirRotinas !== 'function' || typeof pintarRotinas !== 'function') return;
    abrirRotinas();
    rotinaAberta = nome;
    await pintarRotinas(true, true);
    const t = (rotinasCache.itens || []).find((x) => x.nome === nome);
    if (t && !rotinasLogs.has(nome)) alternarLogDaRotina(t);
  }
  async function rodarRotina(it) {
    /* g4-seguranca: sem o painel Rotinas, o "Rodar de novo" pergunta aqui e dispara pelo mesmo
       rotinas:disparar do main (que recusa as rotinas que não podem ser disparadas daqui) */
    if (typeof dispararRotina !== 'function') {
      if (!api().rotinasDisparar || !confirm('Rodar "' + (it.rotina.titulo || it.rotina.nome) + '" agora?')) return;
      let r = null;
      try { r = await api().rotinasDisparar({ nome: it.rotina.nome }); } catch (e) { r = { error: String((e && e.message) || e) }; }
      if (r && r.error) aviso('rotina', 'Não consegui rodar: ' + r.error, 'erro');
      else aviso('rotina', '"' + (it.rotina.titulo || it.rotina.nome) + '" foi disparada.', 'info');
      setTimeout(() => pintar(true), 4000);
      return;
    }
    const achar = () => (rotinasCache.itens || []).find((x) => x.nome === it.rotina.nome);
    if (!achar()) await pintarRotinas(true);   // a lista das rotinas ainda não foi lida nesta tela
    const t = achar() || { nome: it.rotina.nome, titulo: it.rotina.titulo || it.rotina.nome };
    await dispararRotina(t);
    pintar(true);
  }

  // os .json que não passaram na conferência: nome, motivo e Descartar (a faxina de quem escreveu o robô)
  function comDefeito() {
    const box = el('div', 'rev-defeitos');
    box.appendChild(el('div', 'rot-grupo', 'Com defeito (' + cache.defeituosos.length + ')'));
    for (const d of cache.defeituosos) {
      const l = el('div', 'rev-defeito');
      const txt = el('div', 'rev-defeito-txt');
      txt.append(el('span', 'rev-defeito-nome', d.nome), el('span', 'rev-defeito-erro', d.erro));
      l.appendChild(txt);
      if (!SEM_ELECTRON && d.nome && d.nome !== '…') l.appendChild(botao('Descartar', 'rd-sem-moldura', () => concluir({ chave: 'arq:' + d.nome }, 'descartado'), 'Tira este arquivo da caixa'));
      box.appendChild(l);
    }
    return box;
  }

  // leva 18: o pedaço da caixa no rodapé do painel Rotinas (rodapeDasRotinas chama; só no Mac)
  function rodape() {
    const r = el('div', 'rev-rodape');
    r.appendChild(botao('Abrir a pasta', 'rd-sem-moldura', async () => {
      let x = null;
      try { x = await api().revisaoAbrirPasta(); } catch (e) { x = { error: String((e && e.message) || e) }; }
      if (x && x.error) aviso('pasta', 'Não consegui abrir a pasta: ' + x.error, 'erro');
    }, cache.pasta || '~/.cockpit/revisao'));
    return r;
  }

  /* Todo caminho que abria a coluna antiga passa por aqui (leva 18): a linha "N para revisar" do Tray, o
     clique no aviso de robô (main → acaoDoMac tipo 'revisao') e o link #revisao do aviso no celular. Abre o
     painel Rotinas (o relógio) já no topo, na seção Para revisar. No celular abre a gaveta também. */
  async function abrir() {
    const bt = $('.act[data-view="robos"]');
    if (bt && !bt.classList.contains('active')) bt.click();
    else if (!bt) {
      $('#sidebar').classList.remove('hidden');
      const drag = $('#dragbar'); if (drag) drag.classList.remove('hidden');
      $$('.act').forEach((x) => x.classList.toggle('active', x.dataset.view === 'rotinas'));
      $$('.side-view').forEach((x) => x.classList.toggle('hidden', x.dataset.view !== 'rotinas'));
    }
    if ($('#btnGaveta')) document.body.classList.add('gaveta');
    await pintar(true);
    const rol = $('#revRolagem');
    if (rol) rol.scrollTop = 0;
  }
  // o selo do relógio pergunta quantos itens há (os de rotina parada contam uma vez só: pintarSeloRotinas)
  const itensDoSelo = () => cache.itens.slice();

  raiz.CaixaRevisao = { pintar, abrir, rodape, itensDoSelo, Logica, _cache: () => cache };

  /* Com a coluna aberta: a cada minuto (parado com o mouse em cima ou digitando, não repinta).
     Fechada: a cada 5 min, só para o número do ícone. Robô que grava na pasta avisa na hora
     (revisao:mudou). No celular não há giro: a lista é lida quando ele abre a coluna. */
  if (!SEM_ELECTRON) {
    setInterval(() => {
      const box = $('#revisao');
      if (!visivel()) return;
      if (box && (box.matches(':hover') || box.contains(document.activeElement))) return;
      pintar(true);
    }, 60000);
    setInterval(() => { if (!visivel()) pintar(true); }, 300000);
    setTimeout(() => pintar(true), 9000);   // a 1ª leitura, depois do boot (e das rotinas, aos 8 s)
    if (api().onRevisaoMudou) api().onRevisaoMudou(() => pintar(true));
  } else if (typeof location !== 'undefined') {
    /* leva 12 (ideia 2): o aviso do robô no celular traz <endereço>/#revisao — a página abre já na
       caixa. O trecho sai do endereço (recarregar não reabre) e pode ter vindo pela senha (gaveta). */
    let veio = location.hash === '#revisao';
    try { if (!veio && sessionStorage.getItem('cockpit:longe') === '#revisao') { veio = true; sessionStorage.removeItem('cockpit:longe'); } } catch (_) {}
    if (veio) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
      setTimeout(abrir, 600);
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
