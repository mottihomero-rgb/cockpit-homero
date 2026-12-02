/* ===================== LEVA 19 — FUNCIONÁRIOS NO PAINEL ROTINAS (06/11/2026) =====================
   O monitor ENXUTO (o dono recusou a tela grande por funcionário: "tenho 35 automações, não quero ver o que cada um vai
   fazer"). O que funcionou fica quieto; aparece só a exceção, no painel Rotinas que já existe:
     1. "Precisa de você" (seção #funBloco, no topo do painel, irmã da "Para revisar"): as entregas precisa_de_voce de
        TODOS os funcionários que não têm resolvido do funcionário nem resposta do cliente. Cada uma com o que fazer, o
        botão do tipo (arquivo: Abrir · Mostrar na pasta; pasta: Abrir pasta; link https: Abrir no navegador (domínio))
        e "Já resolvi". Conta no selo do relógio.
     2. "Parou de funcionar" (a caixa vermelha do pintarRotinas): o funcionário cuja rotina está desligada ou sumiu deste
        computador, que parou na última rodada, cuja ficha não é atualizada há mais de 2 dias úteis ou diz "parado".
        A situação da ficha é autoavaliação: aqui ela é CRUZADA com o Agendador/launchd (a lista das rotinas). Rotina
        do funcionário que falhou já está na caixa como rotina: não conta de novo.
     3. Uma linha de números por funcionário, embaixo da linha da rotina dele (várias fichas podem apontar a mesma
        tarefa): "Clara · hoje 09:12 · 12 publicações lidas · trabalhou 21 de 22 dias úteis (95%) · 1 coisa esperando você".
   Por que seção irmã e não item da caixa "Para revisar": lá Concluído/Descartar arquivam o .json do robô (e o .vistas),
   e os botões são os do robô; aqui o "Já resolvi" escreve no respostas.jsonl do funcionário e os botões são por tipo.

   Regras: texto vem de fora (o entregas.jsonl é escrito por agente que lê publicação e e-mail): só textContent. A tela
   manda ao main só { nome (arquivo da ficha), id (da entrega) }. No celular: sem caminho (o main nem manda), abrir
   arquivo desligado ("Abrir só no computador"), link https abre no navegador do celular, "Já resolvi" funciona.

   Carregado depois do app.js. A leitura acontece junto com a das rotinas (pintarRotinas, rotinas.js): mesmo giro,
   mesmo "abrir o painel relê". A parte pura (Logica) também é lida pelo teste em Node. */
(function (raiz) {
  'use strict';

  /* ---------------------------------------------------------------- parte pura */
  // a tarefa da ficha: no Windows o caminho do Agendador (\Cockpit\Clara), no Mac o label do launchd
  function normTarefa(s) {
    let x = String(s || '').trim().replace(/\//g, '\\');
    if (x.includes('\\') && !x.startsWith('\\')) x = '\\' + x;
    return x.toLowerCase();
  }
  // índice tarefa → rotina, montado UMA vez por lista (a primeira rotina que bate, como o find de antes)
  function indiceDeRotinas(rotinas) {
    const m = new Map();
    for (const t of rotinas || []) {
      if (!t) continue;
      for (const k of [normTarefa(t.tarefa), normTarefa(t.nome)]) if (k && !m.has(k)) m.set(k, t);
    }
    return m;
  }
  function rotinaDoFuncionario(f, rotinas, indice) {
    const alvo = normTarefa(f && f.tarefa);
    if (!alvo) return null;
    if (indice) return indice.get(alvo) || null;
    return (rotinas || []).find((t) => t && (normTarefa(t.tarefa) === alvo || normTarefa(t.nome) === alvo)) || null;
  }
  const grupoDe = (t) => t.grupo || (t.dele === false ? 'apps' : 'dele');
  // a linha da rotina aparece na lista (não está no grupo recolhido dos apps)
  const rotinaVisivel = (t) => !!t && grupoDe(t) !== 'apps';
  // a rotina que falhou e está à vista já está em "Parou de funcionar" como rotina: o funcionário não conta de novo
  const rotinaParadaVisivel = (t) => rotinaVisivel(t) && !!t.falhou && t.estado !== 'rodando';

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
  const dataCurta = (iso) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }); };

  /* por que o funcionário parou ('' = está trabalhando, ou a rotina dele já aparece parada como rotina).
     o: { listaConfiavel (a lista das rotinas foi lida sem erro), maquina ('computador' | 'Mac') } */
  function motivoDeParada(f, rotina, o) {
    const op = o || {};
    if (f.defeito) return 'a ficha está com defeito (' + f.defeito + ')';
    if (rotinaParadaVisivel(rotina)) return '';
    if (rotina) {
      if (rotina.falhou && rotina.estado !== 'rodando') return 'a rotina parou: ' + (rotina.motivo || 'motivo desconhecido');
      if (rotina.estado === 'desativada') return 'a rotina está desligada';
    } else if (f.onde !== 'vps' && op.listaConfiavel) {
      return f.tarefa ? 'a rotina não está ligada neste ' + (op.maquina || 'computador') : 'a ficha não diz qual é a rotina';
    }
    const u = f.ultimaRodada;
    if (u && u.situacao === 'parou') return 'parou na última rodada' + (u.texto ? ': ' + u.texto : '');
    if (f.fichaVelha) return f.atualizado ? 'sem notícia desde ' + dataCurta(f.atualizado) : 'a ficha não diz quando foi atualizada';
    if (f.situacao === 'parado') return f.situacaoTexto || 'a ficha diz que está parado';
    return '';
  }

  /* onde cada funcionário aparece: 'parou' (linha própria na caixa vermelha), 'rotina' (a linha de números embaixo da
     rotina dele) ou 'solto' (sem rotina à vista: um grupo próprio, ex. quem trabalha no servidor do escritório) */
  function analisar(funcionarios, rotinas, o) {
    const indice = indiceDeRotinas(rotinas);
    return (funcionarios || []).map((f) => {
      const rotina = rotinaDoFuncionario(f, rotinas, indice);
      const motivo = motivoDeParada(f, rotina, o);
      return { f, rotina, motivo, lugar: motivo ? 'parou' : rotinaVisivel(rotina) ? 'rotina' : 'solto' };
    });
  }

  // quantas esperam a pessoa: o main manda `pendentesTotal` (a lista vem cortada em 60 por ficha)
  const totalDe = (f) => Math.max((f.pendentes || []).length, Number(f && f.pendentesTotal) || 0);
  const numeroPt = (n) => { try { return Number(n).toLocaleString('pt-BR'); } catch { return String(n); } };
  // "Clara · hoje 09:12 · 12 publicações lidas · trabalhou 21 de 22 dias úteis (95%) · 1 coisa esperando você"
  function linhaDeNumeros(f, agora) {
    const partes = [f.nome || f.arquivo];
    const u = f.ultimaRodada;
    partes.push(u ? quandoCurto(u.quando, agora) : 'ainda sem rodada');
    for (const [rotulo, n] of (u && Array.isArray(u.numeros) ? u.numeros : [])) partes.push(numeroPt(n) + ' ' + rotulo);
    const r = f.regularidade;
    if (r && r.dias > 0) partes.push('trabalhou ' + r.trabalhou + ' de ' + r.dias + (r.dias === 1 ? ' dia útil' : ' dias úteis') + ' (' + Math.round((100 * r.trabalhou) / r.dias) + '%)');
    const p = totalDe(f);
    if (p) partes.push(p + (p === 1 ? ' coisa esperando você' : ' coisas esperando você'));
    return partes.filter(Boolean).join(' · ');
  }

  /* os botões de uma entrega, pelo tipo. celular: abrir arquivo/pasta desligado; o link abre lá mesmo.
     [{ acao: 'abrir'|'mostrar'|'pasta'|'link'|'', rotulo, desligado?, dica? }] */
  function botoesDoItem(it, celular, onde) {
    const b = [];
    if (it.tipo === 'arquivo' || it.tipo === 'pasta') {
      if (it.rede) return [{ acao: '', rotulo: 'Na rede: não abre daqui', desligado: true, dica: 'O Cockpit não abre caminho de rede' }];
      if (it.invalido) return [{ acao: '', rotulo: 'Não está neste computador', desligado: true }];
      if (celular) return [{ acao: '', rotulo: 'Abrir só no computador', desligado: true }];
      if (!it.existe) {
        b.push({ acao: '', rotulo: 'Não está mais aqui', desligado: true });
        if (it.tipo === 'arquivo' && it.pastaExiste) b.push({ acao: 'pasta', rotulo: 'Abrir a pasta' });
        return b;
      }
      if (it.tipo === 'pasta') return [{ acao: 'abrir', rotulo: 'Abrir pasta' }];
      // tipo que pode rodar um programa (script, atalho, planilha com macro): nunca abre direto, só aparece na pasta
      if (it.soNaPasta) {
        const w = onde && onde.explorador ? onde.explorador : 'Finder';
        return [{ acao: 'mostrar', rotulo: 'Mostrar na pasta', dica: it.office
          ? 'Arquivo do Office no formato antigo (ou com macro): o Cockpit só mostra na pasta (' + w + '). Abra por lá se confiar nele.'
          : 'Este tipo de arquivo pode rodar um programa: o Cockpit só mostra na pasta' }];
      }
      return [{ acao: 'abrir', rotulo: 'Abrir' }, { acao: 'mostrar', rotulo: 'Mostrar na pasta' }];
    }
    if (it.tipo === 'link' && it.url && /^https:\/\//i.test(it.url) && it.dominio) return [{ acao: 'link', rotulo: 'Abrir no navegador (' + it.dominio + ')' }];
    return b;   // aviso, ou link que não é https: nenhum botão
  }

  /* o selo do relógio: quantas coisas esperam a pessoa e quais funcionários pararam (as paradas vão como "rotinas"
     com nome próprio, para a tarja de "parou agora" e a conta do vermelho) */
  function contagem(funcionarios, rotinas, o) {
    const an = analisar(funcionarios, rotinas, o);
    return {
      precisa: (funcionarios || []).reduce((s, f) => s + totalDe(f), 0),
      paradas: an.filter((a) => a.lugar === 'parou').map((a) => ({ nome: 'funcionario:' + a.f.arquivo, titulo: a.f.nome || a.f.arquivo, motivo: a.motivo })),
    };
  }

  const TETO_CARTOES = 30;   // cartões de "Precisa de você" na tela (o resto vira "e mais N")
  const Logica = { TETO_CARTOES, indiceDeRotinas, normTarefa, rotinaDoFuncionario, motivoDeParada, analisar, linhaDeNumeros, botoesDoItem, contagem, quandoCurto };
  if (typeof module !== 'undefined' && module.exports) module.exports = Logica;
  if (typeof window === 'undefined' || !raiz.document) return;

  /* ---------------------------------------------------------------- a tela */
  const SEM_ELECTRON = !!raiz.SEM_ELECTRON;
  const api = () => raiz.api || {};
  let cache = { itens: [], erro: '', lido: false };
  let geracao = 0;
  const ocupados = new Set();   // "nome#id" com "Já resolvi" em voo (duplo clique)
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const aviso = (id, texto, tipo) => { try { mostrarAviso({ id: 'funcionario-' + id, texto, tipo: tipo || 'info', reseta: Date.now() }); } catch {} };
  const maquina = () => (typeof rotMaquina === 'function' ? rotMaquina() : 'computador');
  // g6-automacao: a lista das rotinas vem do painel Robôs (renderer/automacao.js)
  const rotinasAgora = () => (raiz.rotinasCockpitCache || { itens: [] });
  /* analisar() de todos os funcionários, UMA vez por pintura: antes rodava por rotina (300 rotinas x 80 fichas, ~480 ms).
     Vale enquanto a lista de funcionários, a das rotinas e as opções forem as mesmas; novaPintura() (rotinas.js) zera. */
  let memo = null;
  function analise() {
    const rc = rotinasAgora(), o = opcoes();
    if (memo && memo.fs === cache.itens && memo.rs === rc.itens && memo.conf === o.listaConfiavel && memo.maq === o.maquina) return memo;
    const todas = analisar(cache.itens, rc.itens, o);
    const porRotina = new Map();
    for (const a of todas) if (a.lugar === 'rotina') { if (!porRotina.has(a.rotina)) porRotina.set(a.rotina, []); porRotina.get(a.rotina).push(a); }
    memo = { fs: cache.itens, rs: rc.itens, conf: o.listaConfiavel, maq: o.maquina, todas, porRotina };
    return memo;
  }
  const novaPintura = () => { memo = null; };
  const opcoes = () => { const rc = rotinasAgora(); return { listaConfiavel: (rc.itens || []).length > 0 && !rc.erro && !rc.velha, maquina: maquina() }; };

  // relê a lista (quem chama é o pintarRotinas, junto com a das rotinas). Nunca lança.
  async function buscar() {
    const g = ++geracao;
    memo = null;
    if (!api().funcionariosListar) { cache = { itens: [], erro: '', lido: true }; return; }
    let r = null, erro = '';
    try { r = await api().funcionariosListar(); } catch (e) { erro = String((e && e.message) || e); }
    if (g !== geracao) return;
    const itens = r && Array.isArray(r.itens) ? r.itens : [];
    const falha = erro || (r && r.error) || '';
    /* um erro passageiro não apaga a lista boa: "Precisa de você", o selo e as paradas seguem com a última leitura boa,
       e o erro fica à parte (cache.erro) para a tela dizer "não consegui atualizar agora" */
    cache = { itens: falha && !itens.length ? cache.itens : itens, erro: falha, lido: true };
  }

  // todas as pendências, a mais nova primeiro
  function pendencias() {
    const out = [];
    for (const f of cache.itens) for (const it of f.pendentes || []) out.push({ f, it });
    const t = (x) => { const v = Date.parse(x.it.quando); return Number.isFinite(v) ? v : 0; };
    return out.sort((a, b) => t(b) - t(a));
  }

  // a seção "Precisa de você" (só aparece com o que fazer)
  function pintar() {
    const bloco = document.getElementById('funBloco'), box = document.getElementById('funPendentes');
    if (!bloco || !box) return;
    const lista = pendencias();
    // o selo e o título contam TODAS (inclusive as que a ficha mandou além do corte); a tela mostra até TETO_CARTOES
    const total = Math.max(lista.length, cache.itens.reduce((s, f) => s + totalDe(f), 0));
    bloco.classList.toggle('hidden', !total);
    box.dataset.erro = cache.erro ? '1' : '';
    const conta = document.getElementById('funConta');
    if (conta) conta.textContent = total ? total + (total === 1 ? ' coisa' : ' coisas') : '';
    box.replaceChildren();
    for (const { f, it } of lista.slice(0, TETO_CARTOES)) box.appendChild(cartao(f, it));
    const mais = total - Math.min(lista.length, TETO_CARTOES);
    if (mais > 0) box.appendChild(el('div', 'fun-mais', 'e mais ' + mais + (mais === 1 ? ' coisa' : ' coisas') + ' esperando você (resolva as de cima e elas aparecem)'));
    if (cache.erro && total) box.appendChild(el('div', 'fun-mais fun-sem-atualizar', 'Não consegui atualizar agora: esta é a última lista que li.'));
  }

  function cartao(f, it) {
    const c = el('article', 'rev-item fun-item');
    c.dataset.funcionario = f.arquivo; c.dataset.id = it.id;
    const cab = el('div', 'rev-cab');
    cab.append(el('span', 'rev-origem', f.nome + (f.cargo ? ' · ' + f.cargo : '')), el('span', 'rev-quando', quandoCurto(it.quando)));
    c.append(cab, el('div', 'rev-tit', it.titulo));
    if (it.referente) c.appendChild(el('div', 'fun-ref', it.referente));
    if (it.oQueFazer) c.appendChild(el('div', 'fun-fazer', it.oQueFazer));
    else if (it.resumo) c.appendChild(el('div', 'rev-resumo', it.resumo));
    const acoes = el('div', 'rev-acoes');
    for (const b of botoesDoItem(it, SEM_ELECTRON, { explorador: typeof rotExplorador === 'function' ? rotExplorador() : 'Finder' })) {
      const bt = el('button', 'rd-bt' + (b.acao === 'abrir' || b.acao === 'link' ? ' rd-principal' : ''), b.rotulo);
      bt.type = 'button';
      if (b.desligado) { bt.disabled = true; bt.classList.add('fun-desligado'); }
      bt.title = b.dica || (b.acao === 'link' ? it.url : it.caminho || it.nomeArquivo || '');
      if (!b.desligado) bt.addEventListener('click', (e) => { e.stopPropagation(); agir(f, it, b.acao); });
      acoes.appendChild(bt);
    }
    if (acoes.childNodes.length) c.appendChild(acoes);
    const fim = el('div', 'rev-fim');
    const ok = el('button', 'rd-bt', 'Já resolvi'); ok.type = 'button';
    ok.title = 'Tira da lista e avisa o funcionário que você já cuidou disso';
    if (ocupados.has(f.arquivo + '#' + it.id)) ok.disabled = true;
    ok.classList.add('fun-ok');
    ok.addEventListener('click', (e) => { e.stopPropagation(); resolvi(f, it, ok); });
    fim.appendChild(ok);
    c.appendChild(fim);
    return c;
  }

  async function agir(f, it, acao) {
    if (acao === 'link') {
      if (SEM_ELECTRON) { try { raiz.open(it.url, '_blank', 'noopener'); } catch {} return; }
      let r = null;
      try { r = await api().funcionariosLink({ nome: f.arquivo, id: it.id }); } catch (e) { r = { error: String((e && e.message) || e) }; }
      if (r && r.error) aviso('link', 'Não consegui abrir o link: ' + r.error, 'erro');
      return;
    }
    if (SEM_ELECTRON || !api().funcionariosAbrir) return;
    let r = null;
    try { r = await api().funcionariosAbrir({ nome: f.arquivo, id: it.id, como: acao }); } catch (e) { r = { error: String((e && e.message) || e) }; }
    if (r && r.error) { aviso('abrir', 'Não consegui abrir "' + it.titulo + '": ' + r.error, 'erro'); atualizar(); }
    else if (r && r.revelado && acao !== 'mostrar') {
      aviso('abrir', r.office || it.office
        ? 'Arquivo do Office no formato antigo (ou com macro): mostrei na pasta. Abra por lá se confiar nele.'
        : '"' + (it.nomeArquivo || it.titulo) + '" não abre direto (pode rodar um programa): ficou selecionado na pasta.', 'info');
    }
  }

  /* a falha reabilita o botão PELO ITEM: se uma repintura trocou o cartão durante a espera, o botão novo nasceu
     desligado (por causa do ocupados) e o antigo já está fora da tela */
  function reabilitar(f, it, bt) {
    if (bt) bt.disabled = false;
    for (const c of document.querySelectorAll('#funPendentes .fun-item')) {
      if (c.dataset.funcionario === f.arquivo && c.dataset.id === it.id) { const b = c.querySelector('.fun-ok'); if (b) b.disabled = false; }
    }
  }

  async function resolvi(f, it, bt) {
    const k = f.arquivo + '#' + it.id;
    if (ocupados.has(k) || !api().funcionariosResolvi) return;
    ocupados.add(k);
    geracao++;   // uma leitura que já estava em voo traz o cartão de volta: a resposta velha é descartada
    if (bt) bt.disabled = true;
    let r = null;
    try { r = await api().funcionariosResolvi({ nome: f.arquivo, id: it.id }); } catch (e) { r = { erro: String((e && e.message) || e) }; }
    ocupados.delete(k);
    if (!r || r.erro || r.error) { aviso('resolvi', 'Não consegui marcar como resolvido: ' + ((r && (r.erro || r.error)) || 'erro desconhecido'), 'erro'); reabilitar(f, it, bt); return; }
    geracao++;   // e a que começou DURANTE a gravação pode ter lido o arquivo antes dela
    const antes = (f.pendentes || []).length;
    f.pendentes = (f.pendentes || []).filter((x) => x.id !== it.id);
    if (f.pendentes.length < antes && Number(f.pendentesTotal) > 0) f.pendentesTotal = Math.max(f.pendentes.length, f.pendentesTotal - 1);
    pintar();
    if (typeof pintarSeloRotinas === 'function') { try { pintarSeloRotinas(); } catch {} }
    if (raiz.G6Rotinas) { try { raiz.G6Rotinas.repintar(); } catch {} }
  }

  function atualizar() { buscar().then(() => { pintar(); if (raiz.G6Rotinas) raiz.G6Rotinas.repintar(); }); }

  /* ---- os pedaços que o pintarRotinas (rotinas.js) põe na lista ---- */
  function linhaNumeros(f) {
    const d = el('div', 'fun-numeros', linhaDeNumeros(f));
    d.title = (f.cargo ? f.cargo + '. ' : '') + (f.situacaoTexto || '');
    return d;
  }
  // embaixo da linha da rotina t: uma linha de números por funcionário dela (os que não pararam)
  function linhasDaRotina(t) {
    const frag = document.createDocumentFragment();
    for (const a of analise().porRotina.get(t) || []) frag.appendChild(linhaNumeros(a.f));
    return frag;
  }
  // a linha de um funcionário (parado ou sem rotina à vista), no desenho da linha de rotina
  function linhaDoFuncionario(a) {
    const d = el('div', 'rot-item fun-linha ' + (a.lugar === 'parou' ? 'espera' : 'parado'));
    const txt = el('span', 'ri-txt');
    const nome = el('span', 'ri-nome');
    const alerta = el('span', 'ri-alerta');
    if (a.lugar === 'parou' && typeof ico === 'function') alerta.innerHTML = ico('warn');   // ícone fixo do app, nunca dado de fora
    nome.append(alerta, el('span', 'ri-tit', a.f.nome + (a.f.cargo ? ' · ' + a.f.cargo : '')));
    const est = el('span', 'ri-est');
    const motivo = a.lugar === 'parou' ? 'Parou: ' + a.motivo : a.f.onde === 'vps' ? 'Trabalha no servidor do escritório' : 'Rotina não aparece nesta lista';
    est.appendChild(el('span', 'ri-est-txt', motivo));
    txt.append(nome, est);
    d.appendChild(txt);
    d.title = a.f.tarefa ? 'Rotina: ' + a.f.tarefa : '';
    // a rotina dele existe na lista: o clique abre a ficha dela (Ver log, Ligar...), no lugar de sempre
    if (a.rotina && rotinaVisivel(a.rotina) && raiz.G6Rotinas) {
      d.setAttribute('role', 'button'); d.tabIndex = 0;
      const abrir = () => { raiz.G6Rotinas.abrirFicha(a.rotina.nome); };
      d.addEventListener('click', abrir);
      d.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } });
    }
    const frag = document.createDocumentFragment();
    frag.append(d, linhaNumeros(a.f));
    return frag;
  }
  // os funcionários que pararam (vão dentro da caixa "Parou de funcionar")
  function paradas() { return analise().todas.filter((a) => a.lugar === 'parou'); }
  function soltos() { return analise().todas.filter((a) => a.lugar === 'solto'); }
  // para o selo do relógio (contarSeloRotinas)
  function contar() {
    const m = analise();
    return { precisa: cache.itens.reduce((s, f) => s + totalDe(f), 0), paradas: m.todas.filter((a) => a.lugar === 'parou').map((a) => ({ nome: 'funcionario:' + a.f.arquivo, titulo: a.f.nome || a.f.arquivo, motivo: a.motivo })) };
  }

  raiz.Funcionarios = { novaPintura, buscar, pintar, linhasDaRotina, linhaDoFuncionario, paradas, soltos, contar, Logica, _cache: () => cache };
})(typeof window !== 'undefined' ? window : globalThis);
