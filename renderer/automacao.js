/* g6-automacao — recursos trazidos da versão para clientes (21/11/2026). Só ACRESCENTA.
   Carrega ANTES do app.js nas duas telas (index.html e index-web.html): assim o ouvinte dos
   eventos do chat roda antes do receberEventoPane e ainda vê se o chat estava trabalhando quando
   o motor caiu. Tudo mora dentro desta função (nenhum nome novo solto na página, para não brigar
   com o app.js); o que o app.js e o funcionarios.js chamam fica em window.G6Automacao e
   window.G6Rotinas. As funções do app.js (panes, cfg, note, avisoTemp, newPane…) só são usadas
   quando alguém clica ou chega um evento — nunca na carga.
   O que tem aqui:
     1. Painel "Robôs" (ícone novo na barra da esquerda): todos os robôs deste computador e do
        servidor (só leitura), as rotinas que o Cockpit cria (nascem
        DESLIGADAS), a ficha de cada uma (ligar, desligar, rodar agora, log, apagar) e o
        "Precisa de você" dos funcionários.
     2. Modelo reserva (o aviso discreto quando o Opus caiu e seguiu no Sonnet) e o chat que não
        cai: motor que morre no meio do trabalho religa sozinho uma vez, e o limite de uso que a
        troca de conta não resolveu espera a hora de liberar e manda "continue".
     3. Conectores desta aba e o diagnóstico dos conectores (itens novos no "/").
     4. Continuar no Terminal (item novo no "/").
     5. O que chega de fora: link cockpit:// e pasta solta no ícone do Dock.
     6. Os Ajustes novos (grupo "Automação"). */
(function (raiz) {
  'use strict';
  const api = () => raiz.api || {};
  const noCelular = () => !!raiz.SEM_ELECTRON;
  const q = (s, r) => (r || document).querySelector(s);
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const icone = (n) => (typeof ico === 'function' ? ico(n) : '');
  const aviso = (id, texto, tipo) => { try { mostrarAviso({ id: 'g6-' + id, texto, tipo: tipo || 'info', reseta: Date.now() }); } catch (_) {} };
  const cfgAtual = () => (typeof cfg !== 'undefined' && cfg) || {};
  const gravarCfg = () => { try { return api().setConfig(cfg); } catch (_) { return null; } };

  /* ====================================================================== 1. painel Robôs */
  const est = { itens: [], doCockpit: [], aberta: '', logs: new Map(), ocupadas: new Set(), form: null, modelos: null, lendo: false, erro: '', geracao: 0, outros: null, rodandoNaMao: new Set() };
  raiz.rotinasCockpitCache = { itens: [] };   // o funcionarios.js cruza os funcionários com esta lista
  const PREFIXO = 'com.cockpit.rotina.';        // = PREFIXO de rotinas-cockpit.js
  const visivel = () => { const v = q('.side-view[data-view="robos"]'), lat = q('#sidebar'); return !!v && !v.classList.contains('hidden') && !!lat && !lat.classList.contains('hidden'); };
  function quando(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const n = Math.round((dia(new Date()) - dia(d)) / 86400000);
    if (n === 0) return 'hoje ' + hora;
    if (n === 1) return 'ontem ' + hora;
    if (n === -1) return 'amanhã ' + hora;
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + hora;
  }
  const maiuscula = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  const til = (c) => (typeof comTil === 'function' ? comTil(String(c || '')) : String(c || ''));

  async function ler() {
    const g = ++est.geracao;
    est.lendo = true;
    const [doCockpit, lista] = await Promise.all([
      noCelular() || !api().rotinasDoCockpit ? Promise.resolve({ itens: [] }) : api().rotinasDoCockpit().catch((e) => ({ itens: [], error: String((e && e.message) || e) })),
      api().rotinasListar ? api().rotinasListar().catch((e) => ({ itens: [], error: String((e && e.message) || e) })) : Promise.resolve({ itens: [] }),
      raiz.Funcionarios ? raiz.Funcionarios.buscar().catch(() => {}) : Promise.resolve(),
    ]);
    if (g !== est.geracao) return false;
    est.lendo = false;
    est.doCockpit = (doCockpit && Array.isArray(doCockpit.itens)) ? doCockpit.itens : [];
    est.itens = (lista && Array.isArray(lista.itens)) ? lista.itens : [];
    est.erro = (doCockpit && doCockpit.error) || (lista && lista.error && !est.itens.length ? lista.error : '') || '';
    raiz.rotinasCockpitCache = { itens: est.itens };
    return true;
  }
  async function lerOutros() {
    if (!api().robosOutros) return;
    let r = null;
    try { r = await api().robosOutros(); } catch (_) { return; }   // motor antigo ou sem rede: fica o que já tinha
    if (r && Array.isArray(r.aqui)) {
      // a VPS fica a meio mundo: uma consulta que engasga (já levou 147 s) não é servidor parado.
      // Só conta como mudo com 10 min seguidos sem resposta, a mesma régua dos robôs que piscam.
      const s = r.servidor;
      if (s && s.erro) { if (!est.srvMudoDesde) est.srvMudoDesde = Date.now(); }
      else est.srvMudoDesde = 0;
      est.outros = r; pintar();
    }
  }
  async function atualizar() {
    const servidor = lerOutros();   // o servidor demora: não segura a lista do computador
    if (await ler()) pintar();
    await servidor;
  }
  const semResposta = () => { const s = est.outros && est.outros.servidor; return !!(s && s.erro && est.srvMudoDesde && Date.now() - est.srvMudoDesde >= 600000); };
  // o número vermelho do robozinho: quem parou, servidor mudo e o que um robô mandou para ele decidir
  function selo() {
    const bt = q('.act[data-view="robos"]'), s = bt && q('.act-selo', bt);
    if (!s) return;
    const srv = est.outros && est.outros.servidor;
    const parados = doComputador().concat((srv && srv.itens) || []).filter((r) => r.estado === 'falhou').length
      + est.doCockpit.filter((r) => { const t = est.itens.find((x) => x.nome === r.label); return t && t.falhou && t.estado !== 'rodando'; }).length
      + (semResposta() ? 1 : 0);
    let esperando = 0;
    try { esperando = raiz.CaixaRevisao.itensDoSelo().length; } catch (_) {}
    const n = parados + esperando;
    s.textContent = n > 99 ? '99+' : n ? String(n) : '';
    s.classList.toggle('hidden', !n);
    bt.setAttribute('aria-label', n ? 'Robôs: ' + n + ' com problema ou esperando você' : 'Robôs');
  }
  async function rodarDoCartao(r) {
    if (est.rodandoNaMao.has(r.id) || !api().robosRodar) return;
    if (!confirm('Rodar "' + r.nome + '" agora?\n\nEle trabalha de verdade: se ele manda mensagem ou publica, vai mandar ou publicar.')) return;
    est.rodandoNaMao.add(r.id); pintar();
    let res; try { res = await api().robosRodar({ id: r.id }); } catch (e) { res = { error: String((e && e.message) || e) }; }
    if (res && res.ok && res.rodando) await new Promise((ok) => setTimeout(ok, 3000));
    est.rodandoNaMao.delete(r.id);
    const deuErro = !res || res.error || !res.ok;
    aviso('robo', deuErro ? r.nome + ': ' + ((res && res.error) || 'não consegui rodar') : r.nome + (res.rodando ? ' começou a rodar.' : ' rodou e deu certo.'), deuErro ? 'erro' : 'info');
    pintar();
    await atualizar();
    if (res && res.ok && res.rodando) setTimeout(() => atualizar(), 20000);
  }

  /* todos os robôs (só leitura): os do launchd que são do dono, os de gancho e os do servidor */
  function tituloDaRotina(t) {
    if (t.titulo) return t.titulo;
    const p = String(t.nome).split('.');
    return maiuscula((p.length > 2 ? p.slice(2) : p).join(' ').replace(/-/g, ' '));
  }
  function doComputador() {
    const criadas = new Set(est.doCockpit.map((r) => r.label));
    return est.itens.filter((t) => t.dele && !criadas.has(t.nome)).map((t) => ({
      id: 'mac:' + t.nome, nome: tituloDaRotina(t), rotina: t, motivo: t.motivo, podeRodar: true,
      estado: t.falhou ? 'falhou' : t.estado === 'rodando' ? 'rodando' : t.estado === 'desativada' ? 'desligado' : 'ligado',
      quando: t.residente ? 'Sempre ligado' : t.proxima ? 'Próxima ' + quando(t.proxima) : maiuscula(t.cadencia || ''),
    })).concat(((est.outros && est.outros.aqui) || []).map((r) => Object.assign({}, r, { quando: [r.quando, quando(r.ultima)].filter(Boolean).join(' · ') })));
  }
  function grupoDeRobos(corpo, titulo, robos) {
    if (!robos.length) return;
    const cab = el('div', 'g6-grupo g6-grupo-conta');
    cab.append(el('span', '', titulo), el('span', '', String(robos.length)));
    corpo.appendChild(cab);
    const peso = { falhou: 0, executando: 0, rodando: 1, ligado: 1, desligado: 2 };
    const cls = { falhou: 'espera', executando: 'ocupado trabalhando', rodando: 'ocupado', ligado: 'parado', desligado: 'fora' };
    const texto = { falhou: 'Parou', executando: 'Rodando…', rodando: 'Rodando', ligado: 'Ligado', desligado: 'Desligado' };
    for (const r of robos.slice().sort((a, b) => peso[a.estado] - peso[b.estado] || a.nome.localeCompare(b.nome, 'pt-BR'))) {
      const d = el('div', 'rot-item g6-robo ' + cls[r.estado]);
      const txt = el('span', 'ri-txt');
      txt.appendChild(el('span', 'ri-tit', r.nome));
      txt.appendChild(el('span', 'ri-est', texto[r.estado]));
      if (r.estado === 'falhou' && r.motivo) txt.appendChild(el('span', 'ri-motivo', maiuscula(r.motivo)));
      if (r.quando) txt.appendChild(el('span', 'ri-quando', r.quando));
      d.append(el('span', 'ri-pt'), txt);
      // os botões só existem em quem parou; "Rodar agora" só no computador
      if (r.estado === 'falhou') {
        const linha = el('div', 'ri-botoes');
        if (r.podeRodar && !noCelular() && api().robosRodar) {
          const indo = est.rodandoNaMao.has(r.id);
          const b = el('button', 'rd-bt ri-rodar', indo ? 'Rodando…' : 'Rodar agora');
          b.type = 'button'; b.disabled = indo;
          b.setAttribute('aria-label', 'Rodar ' + r.nome + ' agora');
          b.addEventListener('click', (e) => { e.stopPropagation(); rodarDoCartao(r); });
          linha.appendChild(b);
        }
        // 22/11: a janelinha da IA que explica o erro e recebe o que fazer
        if (api().detalhePerguntar) {
          const x = el('button', 'rd-bt ri-entender');
          x.type = 'button'; x.innerHTML = icone('sparkles') + '<span>Entender</span>';
          x.title = 'A IA explica o que houve e você diz o que fazer';
          x.addEventListener('click', (e) => { e.stopPropagation(); abrirAjudaRobo(r); });
          linha.appendChild(x);
        }
        if (linha.childNodes.length) d.appendChild(linha);
      }
      d.title = r.nome;
      corpo.appendChild(d);
      if (r.rotina && raiz.Funcionarios) { try { corpo.appendChild(raiz.Funcionarios.linhasDaRotina(r.rotina)); } catch (_) {} }
    }
  }

  /* ---------------------------------------------------------------- 1a. janelinha "Entender" (22/11)
     Robô vermelho: a IA (chamada avulsa do "Mais detalhes": sem ferramenta, não vira conversa) lê o
     motivo e o fim do log e explica. Embaixo ele pergunta mais (Enter) ou manda fazer: "Fazer" abre
     um chat novo do Claude em ~ com tudo colado e já envia, para quem tem ferramenta resolver. */
  let ajuda = null;
  function fecharAjudaRobo() {
    const A = ajuda; if (!A) return;
    ajuda = null;
    if (A.pedido && api().detalheCancelar) { try { Promise.resolve(api().detalheCancelar({ requestId: A.pedido })).catch(() => {}); } catch (_) {} }
    A.el.remove();
  }
  function posicionarAjuda() {
    const A = ajuda; if (!A) return;
    const W = window.innerWidth, H = window.innerHeight;
    if (W < 720) { Object.assign(A.el.style, { left: '8px', width: (W - 16) + 'px', top: '56px', height: Math.max(300, H - 72) + 'px' }); return; }
    const lat = q('#sidebar'), r = lat && !lat.classList.contains('hidden') ? lat.getBoundingClientRect() : { right: 0 };
    const w = Math.min(440, W - 24), left = Math.max(8, Math.min(r.right + 10, W - w - 12));
    Object.assign(A.el.style, { left: Math.round(left) + 'px', width: w + 'px', top: '52px', height: Math.round(Math.min(620, Math.max(300, H - 76))) + 'px' });
  }
  function fichaDoRobo(r) {
    const t = r.rotina || {};
    const onde = String(r.id || '').startsWith('mac:') ? 'Mac' : r.id === 'servidor' ? 'Servidor' : ((est.outros && est.outros.servidor && est.outros.servidor.itens || []).some((x) => x.id === r.id) ? ((est.outros.servidor.nome) || 'Servidor') : 'Mac');
    return [
      'Robô: ' + r.nome, 'Onde roda: ' + onde, 'Estado no painel: parou (vermelho)',
      r.motivo ? 'Motivo que o painel mostra: ' + r.motivo : '',
      r.quando ? 'Quando roda: ' + r.quando : '',
      'Identificador: ' + (t.nome || r.id || ''),
      t.caminho ? 'Arquivo do agendamento: ' + t.caminho : '',
      t.cadencia ? 'Cadência: ' + t.cadencia : '',
    ].filter(Boolean).join('\n');
  }
  async function logDoRobo(r) {
    const t = r.rotina;
    if (!t || !t.nome || !api().rotinasLog) return { texto: '', caminhos: [] };
    let res = null; try { res = await api().rotinasLog({ nome: t.nome }); } catch (_) {}
    const arqs = (res && res.arquivos) || [];
    const texto = arqs.filter((a) => a.texto).map((a) => '--- ' + a.caminho + '\n' + String(a.texto).split('\n').slice(-60).join('\n')).join('\n\n');
    return { texto: texto.slice(-7500), caminhos: arqs.map((a) => a.caminho).filter(Boolean) };
  }
  const PRIMEIRA_ROBO = 'Este robô ficou vermelho no painel de robôs. Explique para alguém leigo, curto: '
    + '1) o que ele faz; 2) o que deu errado; 3) a causa provável; 4) o que fazer para resolver, em 1 a 3 passos. '
    + 'Se for algo que volta sozinho na próxima rodada, diga. Não passe comando de Terminal: quem resolve é o Claude, pelo botão Fazer; '
    + 'no item 4 escreva o que pedir a ele. Use só o que está na ficha e no log. Até 120 palavras.';
  async function abrirAjudaRobo(r) {
    fecharAjudaRobo();
    const caixa = el('div');
    caixa.id = 'roboAjuda';
    caixa.setAttribute('role', 'dialog'); caixa.setAttribute('aria-label', 'Entender ' + r.nome);
    caixa.innerHTML = '<div class="md-top"><span class="md-tit"></span>'
      + '<button class="md-x" type="button" title="Fechar (esc)" aria-label="Fechar">' + icone('xmark') + '</button></div>'
      + '<div class="md-corpo"><div class="md-trecho"></div></div>'
      + '<div class="md-pe"><textarea class="md-in" rows="1" placeholder="Pergunte ou diga o que fazer"></textarea>'
      + (noCelular() ? '' : '<button class="ra-fazer" type="button" title="Abre um chat novo do Claude que faz isso">Fazer</button>')
      + '<button class="md-ir" type="button" title="Perguntar (Enter)" aria-label="Perguntar">' + icone('arrow-up') + '</button></div>';
    q('.md-tit', caixa).textContent = r.nome;
    q('.md-trecho', caixa).textContent = maiuscula(r.motivo || 'Parou');
    document.body.appendChild(caixa);
    const A = { el: caixa, r, janela: [], ocupado: false, pedido: null, ficha: fichaDoRobo(r), log: null };
    ajuda = A;
    posicionarAjuda();
    const corpo = q('.md-corpo', caixa), inp = q('.md-in', caixa);
    const bolha = (de, texto) => {
      const b = el('div', 'md-msg ' + (de === 'eu' ? 'md-eu' : 'md-ia'));
      if (de === 'eu' || typeof marked === 'undefined') b.textContent = texto; else b.innerHTML = marked.parse(texto);
      corpo.appendChild(b); corpo.scrollTop = corpo.scrollHeight;
      return b;
    };
    const perguntar = async (pergunta) => {
      if (ajuda !== A || A.ocupado) return;
      A.ocupado = true; caixa.classList.add('ocupado');
      if (pergunta) bolha('eu', pergunta);
      const espera = el('div', 'md-msg md-ia md-pensando');
      espera.innerHTML = '<span class="rd-anel"></span><span>' + (A.log ? 'Pensando' : 'Lendo o log') + '</span>';
      corpo.appendChild(espera); corpo.scrollTop = corpo.scrollHeight;
      let res, requestId = '';
      try {
        if (!A.log) A.log = await logDoRobo(r);
        if (ajuda !== A) return;
        requestId = (typeof novoIdAleatorio === 'function' ? novoIdAleatorio() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100) || ('ra' + Date.now());
        A.pedido = requestId;
        res = await api().detalhePerguntar({
          requestId,
          conversa: [{ quem: 'Painel de robôs do Cockpit (ficha do robô)', texto: A.ficha + (A.log.caminhos.length ? '\nLogs: ' + A.log.caminhos.join(', ') : '') }],
          resposta: A.log.texto ? 'Fim do log do robô:\n' + A.log.texto : 'Sem log disponível para este robô.',
          trecho: (r.nome + ': ' + (r.motivo || 'parou')).slice(0, 1400),
          janela: A.janela,
          pergunta: pergunta || PRIMEIRA_ROBO,
        });
      } catch (e) { res = { error: String((e && e.message) || e) }; }
      finally {
        espera.remove();
        if (A.pedido === requestId) A.pedido = null;
        A.ocupado = false; caixa.classList.remove('ocupado');
      }
      if (ajuda !== A || (res && res.cancelado)) return;
      if (res && res.texto) {
        if (pergunta) A.janela.push({ de: 'eu', texto: pergunta });
        A.janela.push({ de: 'ia', texto: res.texto });
        bolha('ia', res.texto);
      } else bolha('ia', 'Não consegui explicar agora: ' + String((res && res.error) || 'sem resposta').replace(/[.\s]+$/, '') + '. Tente de novo.').classList.add('md-erro');
      inp.focus();
    };
    const enviar = () => {
      const t = inp.value.trim(); if (!t || A.ocupado) return;
      inp.value = ''; inp.style.height = 'auto'; perguntar(t.slice(0, 11000));
    };
    const fazer = async () => {
      if (noCelular()) return;
      const pedido = inp.value.trim() || 'Descubra a causa e conserte. Depois confira que ele roda sem erro.';
      const ult = [...A.janela].reverse().find((m) => m.de === 'ia');
      const texto = 'Robô com problema no painel de robôs do Cockpit.\n\n' + A.ficha
        + (A.log && A.log.caminhos.length ? '\nLogs: ' + A.log.caminhos.join(', ') : '')
        + (ult ? '\n\nO que a IA da janelinha explicou:\n' + ult.texto : '')
        + '\n\nO que eu quero: ' + pedido;
      try {
        let Ab = [...abas.values()].find((x) => x.cwd === HOME) || novaAbaProjeto(HOME);
        ativarAbaProjeto(Ab);
        const P = novoChatNaAba('claude', Ab);
        if (!P) { aviso('ajuda', 'Não consegui abrir o chat novo.', 'erro'); return; }
        const campo = q('.p-input', P.el);
        campo.value = texto; campo.dispatchEvent(new Event('input'));
        fecharAjudaRobo();
        setFocus(P);
        await send(P);
      } catch (e) { aviso('ajuda', 'Não consegui mandar: ' + ((e && e.message) || e), 'erro'); }
    };
    inp.addEventListener('input', () => { inp.style.height = 'auto'; inp.style.height = Math.min(120, inp.scrollHeight) + 'px'; });
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); enviar(); }
      else if (e.key === 'Escape') { e.preventDefault(); fecharAjudaRobo(); }
    });
    q('.md-ir', caixa).onclick = enviar;
    q('.md-x', caixa).onclick = fecharAjudaRobo;
    const bf = q('.ra-fazer', caixa); if (bf) bf.onclick = fazer;
    perguntar('');
    setTimeout(() => { if (ajuda === A) inp.focus(); }, 40);
  }
  window.addEventListener('resize', posicionarAjuda);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ajuda && !e.defaultPrevented && !ajuda.el.contains(e.target)) fecharAjudaRobo(); });
  raiz.abrirAjudaRobo = abrirAjudaRobo;   // para testar pelo depurador

  function linhaDaRotina(r) {
    const t = est.itens.find((x) => x.nome === r.label) || null;
    const rodando = !!(t && t.estado === 'rodando');
    const desligada = !t || t.estado === 'desativada';
    const falhou = !!(t && t.falhou && !rodando);
    const cls = rodando ? 'ocupado trabalhando' : falhou ? 'espera' : desligada ? 'fora' : 'parado';
    const d = el('div', 'rot-item g6-rot ' + cls + (est.aberta === r.label ? ' aberta' : ''));
    d.appendChild(el('span', 'ri-pt'));
    const txt = el('span', 'ri-txt');
    txt.appendChild(el('span', 'ri-tit', r.nome || r.label));
    txt.appendChild(el('span', 'ri-est', rodando ? 'Rodando agora' : falhou ? 'Parou: ' + (t.motivo || 'motivo desconhecido') : desligada ? 'Desligado' : 'Ligado'));
    const ult = r.ultimo ? (r.ultimo.ok ? 'último ' : 'último falhou ') + quando(r.ultimo.quando) : 'ainda não rodou';
    txt.appendChild(el('span', 'ri-quando', maiuscula([r.quando, ult].filter(Boolean).join(' · '))));
    d.appendChild(txt);
    d.title = r.label;
    d.setAttribute('role', 'button'); d.tabIndex = 0;
    const abrir = () => { est.aberta = est.aberta === r.label ? '' : r.label; pintar(); };
    d.addEventListener('click', abrir);
    d.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } });
    const frag = document.createDocumentFragment();
    frag.appendChild(d);
    if (raiz.Funcionarios && t) { try { frag.appendChild(raiz.Funcionarios.linhasDaRotina(t)); } catch (_) {} }
    if (est.aberta === r.label) frag.appendChild(ficha(r, t, desligada));
    return frag;
  }

  function ficha(r, t, desligada) {
    const f = el('div', 'ri-ficha');
    const dl = el('dl', 'ri-dados');
    for (const [rot, val, dica] of [['Quando', r.quando, ''], ['Pasta', til(r.pasta), r.pasta], ['Modelo', r.modelo, ''], ['Arquivo', til(t && t.caminho), t && t.caminho]]) {
      if (!val) continue;
      const dt = el('dt', '', rot), dd = el('dd', '', val);
      if (dica) dd.title = dica;
      dl.append(dt, dd);
    }
    f.appendChild(dl);
    if (r.ultimo) {
      f.appendChild(el('div', 'ri-nota', (r.ultimo.ok ? 'Último resultado' : 'Última vez não terminou') + ' · ' + quando(r.ultimo.quando)));
      f.appendChild(el('div', 'ri-ultimo', r.ultimo.texto || '(sem texto)'));
    }
    if (noCelular()) { f.appendChild(el('div', 'ri-nota', 'Ligar, rodar, log e apagar só funcionam no Mac.')); return f; }
    const acoes = el('div', 'ri-acoes');
    const botao = (txt, cls, fn, dica) => {
      const b = el('button', 'rd-bt' + (cls ? ' ' + cls : ''), txt);
      b.type = 'button';
      if (dica) b.title = dica;
      if (est.ocupadas.has(r.label)) b.disabled = true;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
      acoes.appendChild(b);
      return b;
    };
    botao(desligada ? 'Ligar' : 'Desligar', desligada ? 'rd-principal' : 'rd-destrutivo', () => ligar(r, desligada),
      desligada ? 'Passa a rodar sozinho no horário dele' : 'Para de rodar sozinho. Nada é apagado.');
    const bRodar = botao('Rodar agora', '', () => rodarAgora(r), desligada ? 'Ligue antes: o launchd só roda rotina ligada' : 'Roda agora, como se fosse a hora marcada');
    if (desligada) bRodar.disabled = true;
    botao(est.logs.has(r.label) ? 'Ocultar log' : 'Ver log', '', () => alternarLog(r), 'As últimas linhas que ela escreveu');
    botao('Abrir pasta', '', () => abrirPasta(r), 'A pasta da rotina: Resultados, saida.log e rotina.json');
    botao('Apagar', 'rd-destrutivo', () => apagar(r), 'Tira do launchd e manda o arquivo e a pasta da rotina para a Lixeira');
    f.appendChild(acoes);
    f.appendChild(el('div', 'ri-nota', 'Criado pelo Cockpit. Roda sozinho, sem ninguém para aprovar: o que pedir permissão é negado. O resultado fica na pasta Resultados dele.'));
    const log = est.logs.get(r.label);
    if (log) f.appendChild(caixaDoLog(log));
    return f;
  }
  function caixaDoLog(log) {
    const cx = el('div', 'ri-log');
    const nota = (txt) => cx.appendChild(el('div', 'ri-nota', maiuscula(txt)));
    if (log.carregando) { nota('lendo o log…'); return cx; }
    if (log.erro && !(log.arquivos || []).length) { nota(log.erro + '.'); return cx; }
    for (const a of log.arquivos || []) {
      const cab = el('div', 'ri-log-cab', String(a.caminho || '').split('/').pop() + (a.quando ? ' · ' + quando(a.quando) : ''));
      cab.title = a.caminho || '';
      cx.appendChild(cab);
      if (a.erro) { nota(a.erro + '.'); continue; }
      const pre = el('pre', 'ri-log-txt', a.texto || '(vazio)');
      cx.appendChild(pre);
      requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
    }
    return cx;
  }
  async function comTrava(r, fn) {
    if (est.ocupadas.has(r.label)) return;
    est.ocupadas.add(r.label); pintar();
    try { await fn(); } finally { est.ocupadas.delete(r.label); await atualizar(); }
  }
  async function ligar(r, ligarAgora) {
    const pergunta = ligarAgora
      ? 'Ligar "' + r.nome + '"?\n\nEle passa a rodar sozinho (' + (r.quando || 'no gatilho dele') + '), sem ninguém para aprovar, e gasta a cota do Claude a cada vez.'
      : 'Desligar "' + r.nome + '"?\n\nEle para de rodar sozinho. Nada é apagado: dá para ligar de novo aqui.';
    if (!confirm(pergunta)) return;
    await comTrava(r, async () => {
      let res; try { res = await api().rotinasLigar({ nome: r.label, ligar: !!ligarAgora }); } catch (e) { res = { error: String((e && e.message) || e) }; }
      aviso('rotina', res && res.error ? 'Não consegui ' + (ligarAgora ? 'ligar' : 'desligar') + ' "' + r.nome + '": ' + res.error : '"' + r.nome + '" foi ' + (ligarAgora ? 'ligado.' : 'desligado.'), res && res.error ? 'erro' : 'info');
    });
  }
  async function rodarAgora(r) {
    if (!confirm('Rodar "' + r.nome + '" agora?\n\nO robô trabalha de verdade, na hora, como se fosse o horário marcado.')) return;
    await comTrava(r, async () => {
      let res; try { res = await api().rotinasDisparar({ nome: r.label }); } catch (e) { res = { error: String((e && e.message) || e) }; }
      aviso('rotina', res && res.error ? 'Não consegui rodar "' + r.nome + '": ' + res.error : '"' + r.nome + '" começou agora. O resultado aparece aqui quando terminar.', res && res.error ? 'erro' : 'info');
    });
  }
  async function alternarLog(r) {
    if (est.logs.has(r.label)) { est.logs.delete(r.label); pintar(); return; }
    est.logs.set(r.label, { carregando: true }); pintar();
    let res; try { res = await api().rotinasLog({ nome: r.label }); } catch (e) { res = { error: String((e && e.message) || e) }; }
    if (!est.logs.has(r.label)) return;
    est.logs.set(r.label, { arquivos: (res && res.arquivos) || [], erro: (res && res.error) || '' });
    pintar();
  }
  async function abrirPasta(r) {
    let res; try { res = await api().rotinasAbrirPasta({ nome: r.label }); } catch (e) { res = { error: String((e && e.message) || e) }; }
    if (res && res.error) aviso('rotina', 'Não consegui abrir a pasta: ' + res.error, 'erro');
  }
  async function apagar(r) {
    if (!confirm('Apagar a rotina "' + r.nome + '"?\n\nEla para de rodar e não volta. O arquivo dela e a pasta com os resultados vão para a Lixeira.')) return;
    await comTrava(r, async () => {
      let res; try { res = await api().rotinasApagar({ nome: r.label }); } catch (e) { res = { error: String((e && e.message) || e) }; }
      aviso('rotina', res && res.error ? 'Não consegui apagar "' + r.nome + '": ' + res.error : '"' + r.nome + '" foi apagado.', res && res.error ? 'erro' : 'info');
      if (!(res && res.error) && est.aberta === r.label) est.aberta = '';
    });
  }

  function pintar() {
    const corpo = q('#g6Rotinas');
    if (!corpo) return;
    selo();
    if (raiz.Funcionarios) { try { raiz.Funcionarios.pintar(); } catch (_) {} }
    const rolagem = corpo.scrollTop;
    corpo.replaceChildren();
    const computador = doComputador();
    const srv = est.outros && est.outros.servidor;
    const temOutros = computador.length > 0 || !!srv;
    if (est.lendo && !est.doCockpit.length && !temOutros) { corpo.appendChild(el('div', 'g6-vazio', 'Lendo as rotinas…')); return; }
    if (est.erro) corpo.appendChild(el('div', 'g6-vazio', 'Não consegui ler tudo agora: ' + est.erro));
    if (est.doCockpit.length || !temOutros) corpo.appendChild(el('div', 'g6-grupo', 'Criados pelo Cockpit'));
    if (!est.doCockpit.length && !temOutros) {
      corpo.appendChild(el('div', 'g6-vazio', 'Nenhum robô'));
    } else {
      for (const r of est.doCockpit) corpo.appendChild(linhaDaRotina(r));
    }
    // quem parou sobe para o topo, de qualquer máquina: senão o vermelho do servidor ficava embaixo dos 53 do Mac
    const nomeSrv = (srv && srv.nome) || 'Servidor', doSrv = (srv && srv.itens) || [];
    const ruim = (r) => r.estado === 'falhou';
    const onde = (nome) => (r) => Object.assign({}, r, { quando: [nome, r.quando].filter(Boolean).join(' · ') });
    const mudo = semResposta() ? [{ id: 'servidor', nome: nomeSrv, estado: 'falhou', motivo: 'Não responde há ' + Math.round((Date.now() - est.srvMudoDesde) / 60000) + ' min: a lista dele pode estar velha' }] : [];
    grupoDeRobos(corpo, 'Com problema', mudo.concat(computador.filter(ruim).map(onde('Mac')), doSrv.filter(ruim).map(onde(nomeSrv))));
    grupoDeRobos(corpo, 'Mac', computador.filter((r) => !ruim(r)));
    if (srv) grupoDeRobos(corpo, nomeSrv, doSrv.filter((r) => !ruim(r)));
    // funcionários parados ou sem rotina à vista (a linha de números de cada um vai junto)
    if (raiz.Funcionarios) {
      let lista = [];
      try { lista = raiz.Funcionarios.paradas().concat(raiz.Funcionarios.soltos()); } catch (_) {}
      if (lista.length) {
        corpo.appendChild(el('div', 'g6-grupo', 'Funcionários'));
        for (const a of lista) { try { corpo.appendChild(raiz.Funcionarios.linhaDoFuncionario(a)); } catch (_) {} }
      }
    }
    if (!noCelular()) {
      const pe = el('div', 'g6-rodape');
      const b = el('button', 'rd-bt', 'Abrir ao iniciar…'); b.type = 'button';
      b.title = 'Os apps que abrem quando você entra no Mac (Ajustes do Sistema › Geral › Itens de Início)';
      b.addEventListener('click', async () => { const r = await api().rotinasItensDeInicio().catch(() => null); if (r && r.error) aviso('inicio', r.error, 'erro'); });
      pe.appendChild(b);
      corpo.appendChild(pe);
    }
    corpo.scrollTop = rolagem;
  }

  /* ---------------------------------------------------------------- 1b. a nova rotina (formulário) */
  const DIAS = [['D', 'Domingo'], ['S', 'Segunda'], ['T', 'Terça'], ['Q', 'Quarta'], ['Q', 'Quinta'], ['S', 'Sexta'], ['S', 'Sábado']];
  const formVazio = (m) => ({ nome: '', pasta: (m && m.pastaPadrao) || '', prompt: '', modelo: 'sonnet', tipo: 'horario', hora: '08:00', dias: [], vigiar: '', ligar: false, enviando: false, erro: '' });
  async function abrirNova(modelo) {
    if (noCelular() || !api().rotinasCriar) return;
    if (!est.modelos) { try { est.modelos = await api().rotinasModelos(); } catch (_) { est.modelos = null; } }
    if (!est.form) est.form = formVazio(est.modelos);
    if (modelo === 'resumo') preencherResumo();
    pintarForm(true);
  }
  function fecharForm() { est.form = null; const c = q('#g6Nova'); if (c) { c.replaceChildren(); c.classList.add('hidden'); } }
  function preencherResumo() {
    const r = est.modelos && est.modelos.resumoDaManha;
    if (!r || !est.form) return;
    Object.assign(est.form, { nome: r.nome, pasta: r.pasta, prompt: r.prompt, modelo: r.modelo || 'sonnet', tipo: 'horario', hora: (r.gatilho && r.gatilho.hora) || '07:30', dias: [], erro: '' });
  }
  function pastaProtegida(c) {
    const lista = (est.modelos && Array.isArray(est.modelos.pastasProtegidas)) ? est.modelos.pastasProtegidas : [];
    return c ? lista.find((p) => p && p.caminho && (c === p.caminho || c.startsWith(p.caminho + '/'))) || null : null;
  }
  function pintarForm(focar) {
    const F = est.form;
    const c = q('#g6Nova');
    if (!F || !c) return;
    c.classList.remove('hidden');
    c.replaceChildren();
    const campo = (rotulo, filho, dica) => { const l = el('label', 'rn-campo'); l.appendChild(el('span', 'rn-rot', rotulo)); l.appendChild(filho); if (dica) l.appendChild(el('span', 'rn-dica', dica)); return l; };
    const botao = (html, cls, fn, dica) => { const b = el('button', 'rd-bt' + (cls ? ' ' + cls : '')); b.type = 'button'; b.innerHTML = html; if (dica) b.title = dica; b.addEventListener('click', (e) => { e.preventDefault(); fn(b); }); return b; };
    const comTexto = (ic, txt) => icone(ic) + '<span>' + txt + '</span>';   // txt sempre fixo daqui
    const cab = el('div', 'rn-cab');
    cab.appendChild(el('span', 'rn-tit', 'Nova rotina'));
    cab.appendChild(botao(icone('xmark'), 'rn-fechar', fecharForm, 'Fechar sem criar'));
    c.appendChild(cab);
    c.appendChild(botao(comTexto('sparkles', 'Modelo: Resumo da manhã'), 'rn-modelo', () => { preencherResumo(); pintarForm(); },
      'Todo dia às 07:30: resume o que os chats e robôs fizeram desde ontem. Só lê, não muda nada.'));
    const nome = el('input', 'rn-in'); nome.type = 'text'; nome.maxLength = 60; nome.placeholder = 'Ex.: Relatório de segunda'; nome.value = F.nome;
    nome.addEventListener('input', () => { F.nome = nome.value; });
    c.appendChild(campo('Nome', nome));
    const linhaPasta = (valor, aoEscolher, dica) => {
      const w = el('div', 'rn-pasta');
      const v = el('span', 'rn-pasta-txt', valor ? til(valor) : 'nenhuma escolhida'); v.title = valor || '';
      w.appendChild(v);
      w.appendChild(botao(comTexto('folder', 'Escolher…'), '', async () => {
        let p = null; try { p = await api().pickFolder(valor || F.pasta || undefined); } catch (_) {}
        if (p) { aoEscolher(p); F.erro = ''; pintarForm(); }
      }, dica));
      return w;
    };
    c.appendChild(campo('Pasta', linhaPasta(F.pasta, (p) => { F.pasta = p; }, 'A pasta onde o robô trabalha')));
    const pedido = el('textarea', 'rn-in rn-prompt'); pedido.rows = 5; pedido.maxLength = 8000; pedido.placeholder = 'O que o robô deve fazer, como se fosse uma mensagem no chat'; pedido.value = F.prompt;
    pedido.addEventListener('input', () => { F.prompt = pedido.value; });
    c.appendChild(campo('O que pedir', pedido));
    const modelo = el('select', 'rn-in');
    for (const m of ((est.modelos && est.modelos.modelos) || [{ id: 'sonnet', nome: 'Sonnet (padrão)' }, { id: 'opus', nome: 'Opus' }, { id: 'haiku', nome: 'Haiku' }])) {
      const o = el('option', '', m.nome); o.value = m.id; if (m.id === F.modelo) o.selected = true; modelo.appendChild(o);
    }
    modelo.addEventListener('change', () => { F.modelo = modelo.value; });
    c.appendChild(campo('Modelo', modelo));
    const qd = el('div', 'rn-quando'); qd.setAttribute('role', 'radiogroup');
    for (const [tipo, ic, txt] of [['horario', 'clock', 'Num horário'], ['pasta', 'folder', 'Arquivo novo numa pasta'], ['ligar', 'bolt', 'Ao ligar o Mac']]) {
      const b = botao(comTexto(ic, txt), 'rn-tipo' + (F.tipo === tipo ? ' ativo' : ''), () => { F.tipo = tipo; F.erro = ''; pintarForm(); });
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', F.tipo === tipo ? 'true' : 'false');
      qd.appendChild(b);
    }
    c.appendChild(campo('Quando', qd));
    if (F.tipo === 'horario') {
      const w = el('div', 'rn-horario');
      const h = el('input', 'rn-in rn-hora'); h.type = 'time'; h.value = F.hora; h.setAttribute('aria-label', 'Hora');
      h.addEventListener('input', () => { F.hora = h.value; });
      w.appendChild(h);
      const dias = el('div', 'rn-dias');
      DIAS.forEach(([letra, nomeDia], i) => {
        const on = F.dias.includes(i);
        const d = botao('', 'rn-dia' + (on ? ' ativo' : ''), () => { F.dias = on ? F.dias.filter((x) => x !== i) : F.dias.concat(i); pintarForm(); }, nomeDia);
        d.textContent = letra; d.setAttribute('aria-pressed', on ? 'true' : 'false'); d.setAttribute('aria-label', nomeDia);
        dias.appendChild(d);
      });
      w.appendChild(dias);
      c.appendChild(w);
      c.appendChild(el('div', 'rn-dica', F.dias.length ? 'Só nos dias marcados.' : 'Todo dia. Marque os dias para rodar só neles. Mac dormindo na hora: roda quando acordar.'));
    } else if (F.tipo === 'pasta') {
      c.appendChild(campo('Pasta vigiada', linhaPasta(F.vigiar, (p) => { F.vigiar = p; }, 'Quando um arquivo novo aparecer aqui, o robô roda'),
        'Roda quando aparece um arquivo NOVO (o que chegar enquanto ele trabalha fica para a próxima). O que o robô gravar vai para a pasta Resultados dele.'));
      const prot = pastaProtegida(F.vigiar);
      if (prot) {
        const node = (est.modelos && est.modelos.node) || 'node';
        c.appendChild(el('div', 'rn-erro rn-protegida', 'O macOS protege ' + (prot.nome.startsWith('disco') ? 'o ' : 'a pasta ') + prot.nome
          + ': para o robô enxergar os arquivos novos, dê Acesso Total ao Disco para o node (Ajustes do Sistema › Privacidade e Segurança › Acesso Total ao Disco › + › ' + til(node) + ').'));
      }
    } else {
      c.appendChild(el('div', 'rn-dica', 'Roda uma vez cada vez que você entra no Mac (ligar ou reiniciar). Criar agora não dispara.'));
    }
    const lg = el('label', 'rn-check');
    const cx = el('input'); cx.type = 'checkbox'; cx.checked = !!F.ligar;
    cx.addEventListener('change', () => { F.ligar = cx.checked; });
    lg.appendChild(cx);
    lg.appendChild(el('span', '', 'Já deixar ligada'));
    lg.title = 'Desmarcado (o padrão), a rotina nasce desligada e só roda depois que você tocar em Ligar.';
    c.appendChild(lg);
    c.appendChild(el('div', 'rn-dica rn-regra', 'Roda sozinho, sem ninguém para aprovar: o que pedir permissão é negado e a trava de segurança continua valendo. Nasce desligada, a menos que você marque acima.'));
    if (est.modelos && est.modelos.temNode === false) c.appendChild(el('div', 'rn-erro', 'Não achei o node neste Mac: sem ele o robô não roda.'));
    if (F.erro) { const e = el('div', 'rn-erro', F.erro); e.setAttribute('role', 'alert'); c.appendChild(e); }
    const acoes = el('div', 'rn-acoes');
    const criar = botao(F.enviando ? '<span class="rd-anel"></span><span>Criando…</span>' : comTexto('check', 'Criar rotina'), 'rd-principal', () => criarDoForm());
    if (F.enviando) criar.disabled = true;
    acoes.appendChild(criar);
    acoes.appendChild(botao('<span>Cancelar</span>', '', fecharForm));
    c.appendChild(acoes);
    if (focar) requestAnimationFrame(() => { try { (F.nome ? pedido : nome).focus(); } catch (_) {} });
  }
  async function criarDoForm() {
    const F = est.form;
    if (!F || F.enviando) return;
    const gatilho = F.tipo === 'horario' ? { tipo: 'horario', hora: F.hora, dias: F.dias.slice().sort() } : F.tipo === 'pasta' ? { tipo: 'pasta', vigiar: F.vigiar } : { tipo: 'ligar' };
    const p = { nome: String(F.nome || '').trim(), pasta: F.pasta, prompt: String(F.prompt || '').trim(), modelo: F.modelo, gatilho, avisarCelular: false, ligar: F.ligar === true };
    F.erro = !p.nome ? 'Dê um nome para a rotina.' : !p.pasta ? 'Escolha a pasta onde o robô trabalha.' : !p.prompt ? 'Escreva o que o robô deve fazer.'
      : gatilho.tipo === 'horario' && !/^\d{1,2}:\d{2}$/.test(gatilho.hora || '') ? 'Escolha a hora.'
      : gatilho.tipo === 'pasta' && !gatilho.vigiar ? 'Escolha a pasta que o robô vai vigiar.' : '';
    if (F.erro) { pintarForm(); return; }
    if (p.ligar && !confirm('Criar "' + p.nome + '" já ligado?\n\nEle vai rodar sozinho, sem ninguém para aprovar, e gasta a cota do Claude a cada vez.')) return;
    F.enviando = true; pintarForm();
    let r; try { r = await api().rotinasCriar(p); } catch (e) { r = { error: String((e && e.message) || e) }; }
    if (est.form !== F) return;
    F.enviando = false;
    if (!r || r.error) { F.erro = (r && r.error) || 'Não consegui criar a rotina.'; pintarForm(); return; }
    fecharForm();
    aviso('rotina-criada', '"' + (r.nome || p.nome) + '" criado · ' + (r.quando || '') + (r.ligada ? ' · ligado' : ' · desligado (toque em Ligar quando quiser)'), 'info');
    est.aberta = r.label || '';
    await atualizar();
  }

  /* o painel abre pelo ícone novo; o clique do app.js já mostra a coluna, aqui só se lê e pinta */
  function ligarPainel() {
    const bt = q('.act[data-view="robos"]');
    if (bt) bt.addEventListener('click', () => setTimeout(() => { if (visivel()) { atualizar(); pintar(); } }, 0));
    const mais = q('#g6NovaRotina');
    if (mais) {
      if (noCelular()) mais.classList.add('hidden');
      else mais.addEventListener('click', () => abrirNova());
    }
    const rel = q('#g6Recarregar');
    if (rel) rel.addEventListener('click', async () => {
      if (rel.classList.contains('g6-girando')) return;
      rel.classList.add('g6-girando'); rel.disabled = true;
      const t0 = Date.now();
      try { await atualizar(); } catch (_) {}
      // gira pelo menos uma volta inteira, para dar para ver mesmo quando a leitura é rápida
      const falta = 700 - (Date.now() - t0);
      if (falta > 0) await new Promise((ok) => setTimeout(ok, falta));
      rel.classList.remove('g6-girando'); rel.disabled = false;
    });
    // aberto, relê de minuto em minuto (com o mouse em cima espera: repintar cancelaria o clique)
    setInterval(() => {
      const b = q('.side-view[data-view="robos"]');
      if (!visivel() || document.hidden || (b && b.matches(':hover'))) return;
      atualizar();
    }, 60000);
    // fechado também confere: é assim que o número vermelho aparece sem ninguém abrir a lista
    setInterval(() => { if (!visivel() && (noCelular() ? !document.hidden : true)) atualizar(); }, 180000);
    setTimeout(() => atualizar(), 8000);
  }
  raiz.G6Rotinas = { repintar: () => pintar(), abrirFicha: (label) => { est.aberta = String(label || ''); pintar(); }, abrirNova, atualizar, selo };

  /* ====================================================================== 2. reserva e chat que não cai
     Ligados por padrão; os dois desligam nos Ajustes (Automação). Nada aqui envia texto novo: só o
     "continue" de sempre (enviarContinue, o mesmo da troca de conta), sem mexer no que está na caixa. */
  const naoCaiLigado = () => cfgAtual().chatQueNaoCai === true;   // nasce desligado
  const RE_LOGIN = /not logged in|please run \/login|unauthori[sz]ed|authentication|invalid api key|log ?in again|revoked/i;
  function aoEvento(ev) {
    if (!ev || typeof panes === 'undefined') return;
    const P = panes.get(ev.paneId);
    if (!P) return;
    const k = ev.kind;
    if (k === 'conta-continuar') { P.g6TrocouConta = Date.now(); cancelarEspera(P); return; }
    if (k === 'busy' || k === 'text-delta' || k === 'tool-start') { if (P.g6Espera) cancelarEspera(P); return; }
    if (k === 'note' && ev.error) {
      P.g6UltimoErro = { texto: String(ev.text || ''), em: Date.now() };
      if (ev.limite) armarEsperaDoLimite(P, ev.limite);
      return;
    }
    if (k === 'turn-end') { if (ev.resultado === 'sucesso') P.g6Religou = null; return; }
    if (k === 'engine-down') aoCair(P, !!P.busy);
  }
  // 2a. limite de uso: a troca de conta tem 25 s para resolver; se não resolveu, espera a hora de liberar
  function armarEsperaDoLimite(P, lim) {
    if (!naoCaiLigado() || noCelular()) return;
    const token = {};
    P.g6Limite = { lim, em: Date.now(), token };
    setTimeout(() => {
      if (panes.get(P.id) !== P || !P.g6Limite || P.g6Limite.token !== token) return;
      if (P.g6TrocouConta && Date.now() - P.g6TrocouConta < 60000) return;   // a troca de conta já seguiu o trabalho
      const ms = Number(lim.ms) || 0;
      if (!ms || ms <= Date.now()) return;
      const espera = Math.min(ms - Date.now() + 60000, 26 * 3600 * 1000);
      cancelarEspera(P);
      P.g6Espera = { token, ate: Date.now() + espera, timer: setTimeout(() => {
        if (!P.g6Espera || P.g6Espera.token !== token) return;
        cancelarEspera(P);
        if (panes.get(P.id) !== P || P.busy || P.g6NoTerminal || !naoCaiLigado()) return;
        enviarContinue(P, 'Limite voltou');
      }, espera) };
      // mandar outra mensagem antes também cancela
      P.g6Espera.linha = linhaAuto(P, 'Volta sozinho ' + quandoVolta(ms), () => { P.g6SemVolta = true; cancelarEspera(P); });   // cancelou: nem a troca de conta faz seguir
    }, 25000);
  }
  function cancelarEspera(P) { if (P && P.g6Espera) { clearTimeout(P.g6Espera.timer); if (P.g6Espera.linha) P.g6Espera.linha.remove(); P.g6Espera = null; } }
  // 2b. o motor morreu NO MEIO do trabalho: religa sozinho uma vez, na mesma conversa
  function aoCair(P, estavaTrabalhando) {
    if (!estavaTrabalhando || !naoCaiLigado() || P.g6NoTerminal) return;
    const e = P.g6UltimoErro;
    if (e && Date.now() - e.em < 120000 && (RE_LOGIN.test(e.texto) || /limit|limite/i.test(e.texto))) return;   // login e limite não se resolvem religando
    if (P.g6Limite && Date.now() - P.g6Limite.em < 120000) return;
    const antes = P.g6Religou;
    if (antes && Date.now() - antes < 180000) {
      setTimeout(() => { if (panes.get(P.id) === P) note(P, 'Caiu de novo logo depois de religar: não vou insistir sozinho. Mande "continue" quando quiser seguir.', true); }, 300);
      return;
    }
    P.g6Religou = Date.now();
    setTimeout(() => {
      if (panes.get(P.id) !== P || P.busy || !P.resumeId) return;
      tirarErrosDoFim(P);
      enviarContinue(P, 'Conexão caiu');
    }, 2500);
  }
  if (api().onPaneEvent) api().onPaneEvent((ev) => { try { aoEvento(ev); } catch (e) { console.error('g6', e); } });

  /* ====================================================================== 3. conectores desta aba e diagnóstico */
  const NOME_GRUPO_IC = { conta: 'sparkles', mac: 'server', chatgpt: 'chat' };
  function normalizarLista(v) { const out = []; const visto = new Set(); for (const x of Array.isArray(v) ? v : []) { if (typeof x !== 'string') continue; const n = x.trim(); if (!n || n.length > 200 || visto.has(n)) continue; visto.add(n); out.push(n); if (out.length >= 300) break; } return out; }
  function gravarEscolha(chave, desligados) {
    const c = cfgAtual();
    const mapa = (c.conectoresPorPasta && typeof c.conectoresPorPasta === 'object' && !Array.isArray(c.conectoresPorPasta)) ? { ...c.conectoresPorPasta } : {};
    const lista = normalizarLista(desligados);
    if (lista.length) mapa[chave] = { desligados: lista }; else delete mapa[chave];
    c.conectoresPorPasta = mapa;
    gravarCfg();
  }
  async function janelaConectoresDaAba(P) {
    const A = typeof abaDe === 'function' ? abaDe(P) : null;
    const chave = (A && A.cwd) || P.cwd;
    if (!chave || NA_VPS(chave)) { avisoTemp(P, 'Chat da VPS: a escolha dos conectores vale só para pastas deste Mac.', true); return; }
    try { fecharMenus(); } catch (_) {}
    const cx = abrirModalGlobal();
    cx.classList.add('cx-conectores');
    const marca = 'g6cn' + Date.now() + Math.random();
    cx.dataset.conectores = marca;
    const modal = q('#modalGrupo');
    const aindaAqui = () => cx.dataset.conectores === marca && modal && !modal.classList.contains('hidden');
    const topo = () => '<div class="mo-top"><span class="mo-tit"></span><button class="mo-x" aria-label="Fechar">' + icone('x') + '</button></div>';
    const montarTopo = () => { q('.mo-tit', cx).textContent = 'Conectores · ' + (typeof nomeProjeto === 'function' ? nomeProjeto(chave) : chave); q('.mo-x', cx).onclick = fecharModalGlobal; };
    cx.innerHTML = topo() + '<div class="mo-carregando">Lendo os conectores…</div>';
    montarTopo();
    let r; try { r = await api().conectoresLista({ cwd: chave, chave }); } catch (e) { r = { error: String((e && e.message) || e) }; }
    if (!aindaAqui()) return;
    if (!r || r.error || !Array.isArray(r.itens)) { cx.innerHTML = topo() + '<div class="mo-erro"></div>'; montarTopo(); q('.mo-erro', cx).textContent = (r && r.error) || 'Não consegui ler os conectores.'; return; }
    const itens = r.itens, grupos = Array.isArray(r.grupos) ? r.grupos : [];
    let desligados = new Set(Array.isArray(r.desligados) ? r.desligados : []);
    let mexeu = false;
    cx.innerHTML = topo()
      + '<div class="mo-sub">Os chats desta aba carregam só os conectores ligados. Menos conectores, menos ferramentas para a IA escolher. O padrão é todos ligados.</div>'
      + '<div class="cn-corpo"></div><div class="cn-pe"><div class="mo-dica hidden" id="g6cnRecado"></div>'
      + '<div class="mo-rodape"><button class="mo-btn" id="g6cnTodos">Ligar todos</button>'
      + '<button class="mo-btn" id="g6cnEssencial" title="Liga só o navegador, a memória, o Google do dia a dia e o ClickUp">Só o essencial</button>'
      + '<button class="mo-btn destaque" id="g6cnPronto">Pronto</button></div></div>';
    montarTopo();
    const corpo = q('.cn-corpo', cx);
    const pintarLista = () => {
      corpo.replaceChildren();
      if (!itens.length) { corpo.appendChild(el('div', 'mo-carregando', 'Nenhum conector encontrado neste Mac.')); return; }
      for (const g of grupos) {
        const doGrupo = itens.filter((it) => it.grupo === g.id);
        if (!doGrupo.length) continue;
        const ligados = doGrupo.filter((it) => !desligados.has(it.id)).length;
        const sec = el('div', 'mo-sec');
        sec.append(el('span', '', g.titulo), el('span', 'mo-sec-d', doGrupo.length === 1 ? (ligados ? 'ligado' : 'desligado') : ligados + ' de ' + doGrupo.length + ' ligados'));
        corpo.appendChild(sec);
        const lista = el('div', 'mo-lista');
        for (const it of doGrupo) {
          const ligado = !desligados.has(it.id);
          const linha = el('div', 'co cn' + (ligado ? '' : ' cn-off'));
          linha.title = it.id;
          linha.innerHTML = '<span class="cn-ic"></span><span class="co-txt"><span class="co-n"></span><span class="co-s"></span></span><label class="chave"><input type="checkbox"><span></span></label>';
          q('.cn-ic', linha).innerHTML = icone(NOME_GRUPO_IC[it.grupo] || 'plug');
          q('.co-n', linha).textContent = it.nome;
          const m = (it.motores || []).map((x) => (x === 'claude' ? 'Claude' : x === 'codex' ? 'Codex' : x));
          q('.co-s', linha).textContent = (m.length === 2 ? 'Claude e Codex' : m[0] || 'fora da configuração') + (it.ferramentas ? ' · ' + it.ferramentas + (it.ferramentas === 1 ? ' ferramenta' : ' ferramentas') : '');
          const inp = q('input', linha);
          inp.checked = ligado;
          inp.setAttribute('aria-label', (ligado ? 'Desligar ' : 'Ligar ') + it.nome);
          q('.chave span', linha).textContent = it.nome;
          inp.addEventListener('change', () => { if (inp.checked) desligados.delete(it.id); else desligados.add(it.id); gravar(); });
          lista.appendChild(linha);
        }
        corpo.appendChild(lista);
      }
    };
    const recado = () => {
      const e = q('#g6cnRecado', cx); if (!e) return;
      if (!mexeu) { e.classList.add('hidden'); return; }
      e.textContent = 'Vale para os próximos chats desta aba. O chat já aberto segue com os de antes até religar (troque de modelo ou abra um chat novo).';
      e.classList.remove('hidden');
    };
    const gravar = () => { gravarEscolha(chave, [...desligados]); mexeu = true; pintarLista(); recado(); };
    q('#g6cnTodos', cx).onclick = () => { desligados = new Set(); gravar(); };
    q('#g6cnEssencial', cx).onclick = () => { desligados = new Set(itens.filter((it) => !it.essencial).map((it) => it.id)); gravar(); };
    q('#g6cnPronto', cx).onclick = fecharModalGlobal;
    pintarLista();
  }

  const DG_ESTADO = { ok: 'check', auth: 'warn', falha: 'x', desligado: 'minus' };
  const DG_MOTORES = ['claude', 'codex', 'gemini'];
  const tempoDoTeste = (ms) => (ms == null ? '' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1).replace('.', ',') + ' s');
  const limpoNome = (n) => (typeof nomeLimpo === 'function' ? nomeLimpo(n) : String(n || ''));
  async function janelaDiagnosticoMcp(P) {
    try { fecharMenus(); } catch (_) {}
    const modal = q('.p-modal', P.el);
    const cx = q('.modal-cx', modal);
    cx.className = 'modal-cx cx-diag';
    modal.classList.remove('hidden');
    modal.dataset.codexSurface = 'diagnostico-mcp';
    modal.onclick = (e) => { if (e.target === modal) fecharModal(P); };
    cx.onclick = (e) => e.stopPropagation();
    const geracao = 'g6dg' + Date.now() + Math.random();
    cx.dataset.geracaoDiag = geracao;
    const aindaAqui = () => cx.dataset.geracaoDiag === geracao && !modal.classList.contains('hidden') && modal.dataset.codexSurface === 'diagnostico-mcp';
    let dono = '';   // o e-mail da conta do Claude em uso
    const topo = () => '<div class="mo-top"><span class="mo-tit" title="Abre cada conector como o motor abriria, faz o aperto de mão e fecha. Não chama nenhuma ferramenta.">Diagnóstico dos conectores<span class="mo-dono">' + escHtml(dono) + '</span></span><button class="mo-x">' + icone('x') + '</button></div>';
    cx.innerHTML = topo() + '<div class="mo-carregando">Lendo a configuração dos conectores…</div>';
    if (P.engine === 'claude') emailDaContaEmUso().then((email) => { dono = email; const el = aindaAqui() && q('.mo-dono', cx); if (el) el.textContent = dono; });
    q('.mo-x', cx).onclick = () => fecharModal(P);
    const base = { paneId: P.id, cwd: P.cwd };
    const lista = await api().mcpDiagnostico({ ...base, acao: 'lista' }).catch((e) => ({ error: String((e && e.message) || e) }));
    if (!aindaAqui()) return;
    if (!lista || lista.error) { cx.innerHTML = topo() + '<div class="mo-erro"></div>'; q('.mo-erro', cx).textContent = (lista && lista.error) || 'Não consegui ler a configuração.'; q('.mo-x', cx).onclick = () => fecharModal(P); return; }
    const ordem = [...DG_MOTORES].sort((a, b) => (b === P.engine) - (a === P.engine));
    const motores = ordem.map((m) => lista.motores.find((x) => x.motor === m)).filter(Boolean);
    const resultados = new Map(), doCli = new Map(), noPainel = new Map(), testados = new Set();
    let cliEstado = '';
    const chave = (m, n) => m + '\u0000' + n;
    const podeRecarregar = P.engine === 'claude' || P.engine === 'codex';
    cx.innerHTML = topo() + '<div class="mo-sub">Abre cada conector como o motor abriria e fecha em seguida. Nenhuma ferramenta é chamada.</div><div class="dg-corpo"></div>'
      + '<div class="dg-pe"><div class="mo-dica hidden" id="g6dgRecado"></div><div class="mo-rodape">'
      + (podeRecarregar ? '<button class="mo-btn" id="g6dgRecarregar" title="Religa os conectores que caíram neste painel, sem perder a conversa">Recarregar no painel</button>' : '')
      + '<button class="mo-btn destaque" id="g6dgTodos">Testar todos de novo</button></div></div>';
    q('.mo-x', cx).onclick = () => fecharModal(P);
    const corpo = q('.dg-corpo', cx);
    const estadoFinal = (motor, nome) => {
      const r = resultados.get(chave(motor, nome));
      if (!r || r === 'testando') return r;
      const c = motor === 'claude' ? doCli.get(nome) : null;
      if (!c) return r;
      const out = { ...r };
      if (r.estado === 'auth' && c.estado === 'ok') { out.estado = 'ok'; out.ferramentas = null; out.nota = 'O servidor pede login, e o Claude entra com o login que ele guardou. O teste direto não usa esse login.'; delete out.fazer; }
      else if (r.estado === 'ok' && c.estado === 'falha') out.nota = [r.nota, 'Na verificação do próprio Claude ele falhou: ' + c.detalhe].filter(Boolean).join(' ');
      else if (r.estado === 'ok' && c.estado === 'auth') out.nota = [r.nota, 'O Claude diz que precisa entrar de novo neste conector.'].filter(Boolean).join(' ');
      return out;
    };
    const resumo = (r, item) => {
      if (r === 'testando') return 'testando…';
      if (!r) return item.desligado ? 'desligado' : (item.tipo === 'stdio' ? 'programa local' : 'endereço') + ' · ainda não testado';
      if (r.estado === 'ok') { const partes = [r.ferramentas == null ? 'funcionando' : r.ferramentas + (r.ferramentas === 1 ? ' ferramenta' : ' ferramentas'), tempoDoTeste(r.ms)]; if (noPainel.get(item.nome) === 'failed') partes.push('caiu neste painel'); return partes.filter(Boolean).join(' · '); }
      if (r.estado === 'auth') return 'precisa autorizar';
      if (r.estado === 'desligado') return 'desligado';
      return 'falhou' + (r.ms ? ' · ' + tempoDoTeste(r.ms) : '');
    };
    const linha = (motor, item) => {
      const r = estadoFinal(motor, item.nome);
      const e = el('div', 'co dg');
      const estado = r === 'testando' ? 'testando' : r ? r.estado : (item.desligado ? 'desligado' : '');
      e.innerHTML = '<span class="dg-ic"></span><span class="co-txt"><span class="co-n"></span><span class="co-s"></span></span>';
      const ic = q('.dg-ic', e); ic.dataset.estado = estado; ic.innerHTML = DG_ESTADO[estado] ? icone(DG_ESTADO[estado]) : '';
      q('.co-n', e).textContent = limpoNome(item.nome);
      q('.co-s', e).textContent = resumo(r, item);
      e.title = item.nome + '\n' + (item.alvo || '') + (item.origem ? '\n(' + item.origem + ')' : '');
      const problema = r && r !== 'testando' && (r.estado === 'falha' || r.estado === 'auth');
      if (r && r.estado === 'auth' && motor === P.engine && (motor === 'claude' || motor === 'codex') && api().mcpAcao) {
        const bt = el('button', 'co-bt destaque', 'Entrar');
        bt.onclick = async (ev) => {
          ev.stopPropagation(); if (bt.disabled) return; bt.disabled = true;
          const res = await api().mcpAcao({ engine: P.engine, acao: 'login', nome: item.nome });
          if (res && res.terminal && typeof janelaTerminal === 'function') janelaTerminal(P, res.terminal, res.titulo || limpoNome(item.nome), () => janelaDiagnosticoMcp(P));
          else { bt.disabled = false; if (res && res.error) alert(res.error); }
        };
        e.appendChild(bt);
      }
      if (!item.desligado && r !== 'testando') {
        const bt = el('button', 'co-bt' + (problema ? '' : ' some'), r ? 'Testar de novo' : 'Testar');
        bt.onclick = (ev) => { ev.stopPropagation(); testarUm(motor, item); };
        e.appendChild(bt);
      }
      const det = el('div', 'dg-det' + (problema ? '' : ' hidden'));
      const par = (txt, classe) => { if (!txt) return; det.appendChild(el('p', classe || '', txt)); };
      if (r && r !== 'testando') {
        if (r.estado !== 'ok' && r.motivo) par(r.motivo, 'dg-motivo');
        par(r.fazer && 'O que fazer: ' + r.fazer, 'dg-fazer');
        par(r.dica); par(r.nota); par(r.aviso);
        if (r.servidor && r.servidor.nome) par('Servidor: ' + r.servidor.nome + (r.servidor.versao ? ' ' + r.servidor.versao : ''));
        if (Array.isArray(r.stderr) && r.stderr.length) det.appendChild(el('pre', 'dg-err', r.stderr.join('\n')));
      } else if (item.desligado && item.porque) par(item.porque);
      const painel = noPainel.get(item.nome);
      if (painel) par('Neste painel agora: ' + ({ connected: 'conectado', failed: 'caiu', 'needs-auth': 'precisa entrar', pending: 'abrindo', disabled: 'desligado' }[painel] || painel) + '.');
      par(item.alvo && 'Alvo: ' + item.alvo);
      if (det.childNodes.length) e.onclick = () => det.classList.toggle('hidden');
      return [e, det];
    };
    const pintarDg = () => {
      if (!aindaAqui()) return;
      corpo.replaceChildren();
      for (const m of motores) {
        const sec = el('div', 'mo-sec dg-sec');
        sec.innerHTML = '<span class="mo-logo" data-motor="' + m.motor + '">' + (typeof svgMotor === 'function' ? svgMotor(m.motor) : '') + '</span><span class="dg-sec-n"></span><span class="mo-sec-d"></span>';
        q('.dg-sec-n', sec).textContent = typeof nomeDoMotor === 'function' ? nomeDoMotor(m.motor) : m.motor;
        const contas = { ok: 0, auth: 0, falha: 0 };
        for (const it of m.itens) { const r = estadoFinal(m.motor, it.nome); if (r && r.estado && contas[r.estado] != null) contas[r.estado]++; }
        const n = m.itens.length;
        q('.mo-sec-d', sec).textContent = !n ? '' : testados.has(m.motor) ? [contas.ok && contas.ok + ' ok', contas.auth && contas.auth + ' pede login', contas.falha && contas.falha + ' com falha'].filter(Boolean).join(' · ') || n + ' conector' + (n > 1 ? 'es' : '') : n + ' conector' + (n > 1 ? 'es' : '');
        if (n && !testados.has(m.motor)) { const bt = el('button', 'co-bt', 'Testar estes'); bt.onclick = () => testarMotor(m.motor); sec.appendChild(bt); }
        corpo.appendChild(sec);
        for (const a of m.avisos || []) corpo.appendChild(el('div', 'mo-carregando', a));
        if (!n && !(m.avisos || []).length) corpo.appendChild(el('div', 'mo-carregando', 'Nenhum conector configurado.'));
        if (n) { const l = el('div', 'mo-lista'); for (const it of m.itens) l.append(...linha(m.motor, it)); corpo.appendChild(l); }
        if (m.motor === 'claude' && testados.has('claude')) {
          const deFora = [...doCli.entries()].filter(([nome]) => !m.itens.some((i) => i.nome === nome));
          const sub = el('div', 'mo-sec'); sub.append(el('span', '', 'Da conta claude.ai e de plugins'), el('span', 'mo-sec-d', 'quem testa estes é o próprio Claude'));
          if (cliEstado === 'lendo') { corpo.appendChild(sub); corpo.appendChild(el('div', 'mo-carregando', 'Perguntando ao Claude (leva uns 15 s)…')); }
          else if (cliEstado && cliEstado !== 'ok') { corpo.appendChild(sub); corpo.appendChild(el('div', 'mo-erro', cliEstado)); }
          else if (deFora.length) {
            corpo.appendChild(sub);
            const l = el('div', 'mo-lista');
            for (const [nome, c] of deFora) {
              const r = c.estado === 'ok' ? { estado: 'ok', nota: 'O Claude conectou.' } : c.estado === 'auth' ? { estado: 'auth', motivo: 'Precisa entrar.', fazer: 'Entre pela lista de conectores (ou em claude.ai › Conectores).' }
                : c.estado === 'desligado' ? { estado: 'desligado' } : { estado: 'falha', motivo: c.detalhe || 'Falhou.', fazer: 'Confira em claude.ai › Configurações › Conectores.' };
              resultados.set(chave('claude-cli', nome), r);
              l.append(...linha('claude-cli', { nome, alvo: c.alvo, origem: c.origem || 'claude', desligado: true }));
            }
            corpo.appendChild(l);
          }
        }
      }
    };
    const testarUm = async (motor, item) => {
      if (item.desligado) return;
      resultados.set(chave(motor, item.nome), 'testando'); pintarDg();
      let r; try { r = await api().mcpDiagnostico({ ...base, acao: 'testar', motor, nome: item.nome }); } catch (e) { r = { estado: 'falha', motivo: 'O teste não voltou: ' + e.message }; }
      if (!aindaAqui()) return;
      resultados.set(chave(motor, item.nome), r && r.error ? { estado: 'falha', motivo: r.error } : r);
      pintarDg();
    };
    const testarMotor = async (motor) => {
      const m = motores.find((x) => x.motor === motor); if (!m) return;
      testados.add(motor);
      const fila = m.itens.filter((i) => !i.desligado);
      for (const it of fila) resultados.set(chave(motor, it.nome), 'testando');
      if (motor === 'claude') {
        cliEstado = 'lendo';
        api().mcpDiagnostico({ ...base, acao: 'cli' }).then((r) => {
          if (!aindaAqui()) return;
          doCli.clear();
          if (r && Array.isArray(r.itens)) { for (const c of r.itens) doCli.set(c.nome, c); cliEstado = 'ok'; } else cliEstado = (r && r.error) || 'O Claude não devolveu a lista dele.';
          pintarDg();
        }).catch(() => { cliEstado = 'O Claude não devolveu a lista dele.'; pintarDg(); });
        if (P.engine === 'claude') api().mcpDiagnostico({ ...base, acao: 'painel' }).then((r) => { if (!aindaAqui() || !r || !Array.isArray(r.itens)) return; noPainel.clear(); for (const x of r.itens) noPainel.set(x.nome, x.status); pintarDg(); }).catch(() => {});
      }
      pintarDg();
      let i = 0;
      const vez = async () => { while (i < fila.length) { const it = fila[i++]; await testarUm(motor, it); } };
      await Promise.all([vez(), vez(), vez()]);   // três de cada vez: cada um pode ser um processo de verdade no Mac
    };
    q('#g6dgTodos', cx).onclick = () => { const alvo = testados.size ? [...testados] : motores.filter((m) => m.itens.length).map((m) => m.motor).slice(0, 1); for (const m of alvo) testarMotor(m); };
    if (podeRecarregar) {
      q('#g6dgRecarregar', cx).onclick = async () => {
        const bt = q('#g6dgRecarregar', cx), rec = q('#g6dgRecado', cx);
        if (bt.disabled) return;
        bt.disabled = true; bt.textContent = 'Recarregando…';
        let r; try { r = await api().mcpRecarregar({ engine: P.engine, paneId: P.id }); } catch (e) { r = { error: e.message }; }
        if (!aindaAqui()) return;
        bt.disabled = false; bt.textContent = 'Recarregar no painel';
        rec.className = r && r.error ? 'mo-erro' : 'mo-dica';
        rec.textContent = (r && (r.error || r.aviso)) || 'Pronto.';
        if (r && Array.isArray(r.falharam) && r.falharam.length) rec.textContent += ' Não religou: ' + r.falharam.map((f) => limpoNome(f.nome) + ' (' + f.erro + ')').join(', ') + '.';
        if (r && Array.isArray(r.painel)) { noPainel.clear(); for (const x of r.painel) noPainel.set(x.nome, x.status); pintarDg(); }
      };
    }
    pintarDg();
    if (DG_MOTORES.includes(P.engine)) testarMotor(P.engine);
  }

  /* ====================================================================== 4. Continuar no Terminal
     Abre o Terminal.app na pasta do chat retomando a MESMA conversa. Antes, o motor deste chat
     PARA e a caixa de escrever fica travada (dois escrevendo na mesma conversa estragariam o
     histórico) até ele tocar em "Trazer de volta", que relê a conversa do disco. */
  const podeIrAoTerminal = (P) => !noCelular() && !!api().terminalContinuar && (P.engine === 'claude' || P.engine === 'codex') && !NA_VPS(P.cwd);
  async function continuarNoTerminal(P) {
    if (!P || panes.get(P.id) !== P || P.g6NoTerminal) return false;
    if (!podeIrAoTerminal(P)) { avisoTemp(P, 'Este chat não abre no Terminal do Mac (só Claude e Codex, em pasta deste Mac).', true); return false; }
    if (P.busy || (typeof agTrabalhando === 'function' && agTrabalhando(P))) {
      if (!confirm('O ' + nomeDoMotor(P.engine) + ' está trabalhando neste chat.\n\nLevar ao Terminal agora interrompe o que ele está fazendo. Continuar no Terminal mesmo assim?')) return false;
    }
    const sessao = P.sessaoId || P.resumeId || '';
    let modo = 'bypass'; try { modo = modoDe(P).id; } catch (_) {}
    const pedido = { paneId: P.id, engine: P.engine, cwd: P.cwd, sessaoId: sessao || undefined, model: modeloSemOrigem(P.model) || undefined,
      approval: modo, effort: esforcoDe(P) || undefined, worktree: (P.engine === 'claude' && P.worktree) || undefined };
    if (P.started || P.busy) await desligarMotor(P);
    cancelarEspera(P);
    if (panes.get(P.id) !== P) return false;
    if (sessao) { P.resumeId = sessao; P.sessaoId = null; P.started = false; }
    let r; try { r = await api().terminalContinuar(pedido); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    if (!r || !r.ok) { avisoTemp(P, (r && r.error) || 'Não consegui abrir o Terminal.', true); savePanes(); return false; }
    if (!sessao) { avisoTemp(P, 'Abri o Terminal na pasta deste chat.' + (r.nota ? ' ' + r.nota : '')); return true; }
    P.g6NoTerminal = { engine: P.engine, sessao, desde: Date.now(), nota: r.nota || '' };
    pintarFaixaTerminal(P);
    savePanes();
    return true;
  }
  function pintarFaixaTerminal(P) {
    if (!P || !P.el) return;
    let f = q('.g6-terminal', P.el);
    const inp = q('.p-input', P.el);
    if (!P.g6NoTerminal) {
      if (f) f.remove();
      if (inp && inp.dataset.g6Placeholder != null) { inp.disabled = false; inp.placeholder = inp.dataset.g6Placeholder; delete inp.dataset.g6Placeholder; }
      return;
    }
    if (!f) {
      f = el('div', 'g6-terminal'); f.setAttribute('role', 'status');
      f.innerHTML = icone('terminal') + '<span class="g6t-txt"><b>Continuando no Terminal</b><span class="g6t-sub"></span></span><button class="rd-bt" type="button">Trazer de volta</button>';
      q('button', f).addEventListener('click', (e) => { e.stopPropagation(); P.respostaDoBotao = trazerDoTerminal(P); });
      const cmp = q('.pane-cmp', P.el) || (inp && inp.closest('.pane-cmp, .caixa, form')) || null;
      if (cmp && cmp.parentNode) cmp.parentNode.insertBefore(f, cmp); else P.el.appendChild(f);
    }
    q('.g6t-sub', f).textContent = 'Quando terminar lá, feche o Terminal e traga a conversa de volta para seguir aqui.' + (P.g6NoTerminal.nota ? ' ' + P.g6NoTerminal.nota : '');
    if (inp && inp.dataset.g6Placeholder == null) { inp.dataset.g6Placeholder = inp.placeholder || ''; inp.placeholder = 'A conversa está no Terminal: traga de volta para escrever aqui'; inp.disabled = true; }
  }
  const seguirNoTerminal = (P, t) => { P.g6NoTerminal = t; pintarFaixaTerminal(P); };   // a tela recarregou ou o app reabriu
  async function trazerDoTerminal(P) {
    const t = P && P.g6NoTerminal;
    if (!t || panes.get(P.id) !== P) return false;
    const perguntar = confirm;   // pego antes de esperar: no pedido do celular quem responde é o espelho.js
    if (api().terminalAberto) {
      let r = null; try { r = await api().terminalAberto({ sessaoId: t.sessao }); } catch (_) {}
      if (r && r.aberto && !perguntar('A conversa ainda está aberta no Terminal.\n\nFeche lá primeiro (digite /exit ou feche a janela). Trazendo agora, os dois podem escrever na mesma conversa. Trazer mesmo assim?')) return false;
    }
    if (P.g6NoTerminal !== t) return false;
    P.g6NoTerminal = null;
    pintarFaixaTerminal(P);
    P.resumeId = t.sessao; P.sessaoId = null; P.started = false;
    // relê a conversa do disco (com o que foi feito no Terminal), no MESMO painel
    try {
      if (typeof invalidarConversa === 'function') invalidarConversa(P);
      P.chat.innerHTML = ''; if (P.blocks) P.blocks.clear(); if (P.tools) P.tools.clear(); P.rolagem = null; P.hist = [];
      avisoTemp(P, 'Trazendo a conversa do Terminal…');
      const msgs = await api().sessionHistory({ engine: P.engine, file: P.sessaoFile || '', id: P.resumeId, cwd: P.cwd });
      if (panes.get(P.id) !== P) return false;
      for (const m of (Array.isArray(msgs) ? msgs : [])) renderizarHistorico(P, m);
      if (P.hist && P.hist.length) clearEmpty(P); else voltarVazio(P);
      scroll(P, true);
      avisoTemp(P, 'De volta do Terminal: a próxima mensagem continua a mesma conversa.');
    } catch (e) { avisoTemp(P, 'Não consegui reler a conversa: ' + ((e && e.message) || e), true); }
    savePanes();
    return true;
  }

  /* os itens novos do "/" (o app.js junta no fim da lista dele) */
  function acoesDoSlash(P) {
    if (noCelular() || !P) return [];
    const out = [];
    if (podeIrAoTerminal(P)) out.push({ sec: 'Ferramentas', ic: 'terminal', nome: P.g6NoTerminal ? 'Trazer de volta do Terminal' : 'Continuar no Terminal', desc: P.g6NoTerminal ? 'relê a conversa com o que foi feito lá' : 'abre o Terminal do Mac nesta pasta, na mesma conversa', act: () => (P.g6NoTerminal ? trazerDoTerminal(P) : continuarNoTerminal(P)) });
    if (!NA_VPS(P.cwd) && api().conectoresLista) out.push({ sec: 'Ferramentas', ic: 'plug', nome: 'Conectores desta aba…', desc: 'liga e desliga os conectores que os chats desta aba carregam', act: () => janelaConectoresDaAba(P) });
    if (!NA_VPS(P.cwd) && api().mcpDiagnostico) out.push({ sec: 'Ferramentas', ic: 'warn', nome: 'Diagnosticar conectores', desc: 'abre cada conector de verdade e diz por que não sobe', act: () => janelaDiagnosticoMcp(P) });
    return out;
  }

  /* ====================================================================== 5. o que chega de fora (cockpit:// e Dock) */
  function abrirPastaDeFora(a) {
    if (!a || typeof a !== 'object') return;
    if (a.tipo === 'recado') { aviso('fora', String(a.texto || ''), 'alerta'); return; }
    if (a.tipo !== 'novaEm' && a.tipo !== 'abrirPasta') return;
    const pasta = String(a.pasta || '');
    if (!pasta.startsWith('/')) return;
    if (raiz.Quadro && raiz.Quadro.aberto && raiz.Quadro.aberto()) { aviso('fora', 'Feche o quadro branco para abrir a conversa que chegou de fora.', 'alerta'); return; }
    const sheet = q('#novaAba');
    if (sheet && !sheet.classList.contains('hidden')) sheet.classList.add('hidden');
    let A = [...abas.values()].find((B) => B.cwd === pasta) || abaDoCaminho(pasta, false);
    let P = null;
    if (A) {
      ativarAbaProjeto(A);
      if (a.tipo === 'abrirPasta' && A.ordem.length) {
        const Q = panes.get(A.ativo) || panes.get(A.ordem[0]);
        if (Q) { setFocus(Q); setTimeout(() => { const i = q('.p-input', Q.el); if (i) i.focus(); }, 60); }
        return;
      }
      if (A.cwd === pasta) P = novoChatNaAba(a.motor || undefined, A);
      else {
        const engine = motorVisivel(a.motor || cfgAtual().lastEngine);
        const motivo = motorIndisponivelNaPasta(engine, pasta);
        if (motivo) { if (focusPane) avisoTemp(focusPane, motivo, true); return; }
        P = newPane({ engine, aba: A, cwd: pasta, indice: 0 });
        avisarInstalacaoMotor(P); igualarChats();
      }
    } else {
      A = novaAbaProjeto(pasta);
      P = newPane({ engine: motorVisivel(a.motor || cfgAtual().lastEngine), aba: A });
      avisarInstalacaoMotor(P);
    }
    if (!P) return;
    setFocus(P);
    const inp = q('.p-input', P.el);
    if (inp && a.texto) { inp.value = String(a.texto); try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {} }
    savePanes();
    setTimeout(() => { if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (_) {} } }, 80);
  }
  if (!noCelular() && api().onDeFora) api().onDeFora((a) => { try { abrirPastaDeFora(a); } catch (e) { console.error('g6 de fora', e); } });

  /* ====================================================================== 6. Ajustes novos (grupo Automação) */
  function pintarAjustes() {
    if (noCelular() || q('#g6Ajustes')) return;
    const settings = q('.side-view[data-view="settings"] .settings');
    if (!settings) return;
    const grupos = settings.querySelectorAll('.aj-grupo');
    const g = el('div', 'aj-grupo'); g.id = 'g6Ajustes';
    g.appendChild(el('div', 'aj-gtit', 'Automação'));
    const cartao = el('div', 'aj-cartao');
    const linha = (titulo, dica, id, ligado, aoMudar) => {
      const s = el('section', 'aj');
      const t = el('div', 'aj-tit', titulo);
      const i = el('button', 'info'); i.type = 'button'; i.setAttribute('aria-label', 'Como funciona'); i.dataset.dica = dica;
      // o (i) dos Ajustes ganha o desenho e o balão no app.js só na carga: este nasce depois, então liga aqui
      try {
        if (typeof SVG_INFO !== 'undefined') i.innerHTML = SVG_INFO;
        if (typeof mostrarDica === 'function' && typeof esconderDica === 'function') {
          i.addEventListener('mouseenter', () => mostrarDica(i)); i.addEventListener('mouseleave', esconderDica);
          i.addEventListener('focus', () => mostrarDica(i)); i.addEventListener('blur', esconderDica);
          i.addEventListener('click', (e) => { e.stopPropagation(); mostrarDica(i); });
        }
      } catch (_) {}
      t.appendChild(i);
      const lab = el('label', 'chave');
      const inp = el('input'); inp.type = 'checkbox'; inp.id = id; inp.checked = !!ligado;
      inp.addEventListener('change', () => aoMudar(inp.checked, inp));
      lab.append(inp, el('span', '', titulo));
      s.append(t, lab);
      cartao.appendChild(s);
      return inp;
    };
    const c = cfgAtual();
    linha('Modelo reserva', 'Ligado, se o Opus estiver sobrecarregado ou fora do ar o Claude segue no Sonnet (e depois no Haiku) na MESMA resposta, e volta ao principal na mensagem seguinte. Aparece uma linha discreta no chat quando acontece. Vale para chat novo ou religado.',
      'g6ChkReserva', !!(c.modeloReserva && c.modeloReserva !== false), (v) => { cfg.modeloReserva = v ? true : false; gravarCfg(); });
    linha('Chat que não cai', 'Ligado, o chat que caiu no meio do trabalho religa sozinho uma vez e manda "continue" na mesma conversa. E o limite de uso que a troca de conta não resolveu espera a hora de liberar e manda "continue" sozinho. Escrever qualquer coisa antes cancela.',
      'g6ChkNaoCai', c.chatQueNaoCai === true, (v) => { cfg.chatQueNaoCai = v ? true : false; gravarCfg(); });
    linha('Contas cifradas no Chaveiro', 'Desligado (o padrão), as contas guardadas para trocar sem refazer login ficam como sempre ficaram. Ligado, as novas vão cifradas pelo Chaveiro do Mac, e as antigas em texto puro são convertidas na próxima vez que a lista de contas abrir (a antiga só sai depois de a cifrada conferir). Desligar de novo não decifra as que já foram convertidas.',
      'g6ChkCifra', c.contasCifradas === true, async (v, inp) => {
        if (v) {
          const d = api().contasCifraDisponivel ? await api().contasCifraDisponivel().catch(() => ({ ok: false })) : { ok: false };
          if (!d || !d.ok) { inp.checked = false; aviso('cifra', 'O Chaveiro do Mac não liberou a cifra agora: nada mudou.', 'erro'); return; }
          if (!confirm('Guardar as contas cifradas no Chaveiro do Mac?\n\nAs contas guardadas em texto puro serão convertidas na próxima vez que a lista de contas abrir. A cópia antiga só é apagada depois de a cifrada ler de volta igual.')) { inp.checked = false; return; }
        }
        cfg.contasCifradas = v === true; gravarCfg();
      });
    g.appendChild(cartao);
    const avancado = [...grupos].find((x) => /Avançado/.test((x.querySelector('.aj-gtit') || {}).textContent || ''));
    settings.insertBefore(g, avancado || null);
  }

  /* ====================================================================== carga */
  function iniciar() {
    ligarPainel();
    const bAjustes = q('.act[data-view="settings"]');
    if (bAjustes) bAjustes.addEventListener('click', () => setTimeout(pintarAjustes, 0));
    // a tela avisa que já ouve o que chega de fora (o link que abriu o app sai agora)
    if (!noCelular() && api().deForaPronto) setTimeout(() => { api().deForaPronto().catch(() => {}); }, 2500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();

  raiz.G6Automacao = { acoesDoSlash, continuarNoTerminal, seguirNoTerminal, trazerDoTerminal, janelaConectoresDaAba, janelaDiagnosticoMcp, abrirPastaDeFora, pintarAjustes };
})(typeof window !== 'undefined' ? window : globalThis);
