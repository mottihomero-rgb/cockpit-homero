/* ===================== CONCURSO DE AGENTES (a tela) =====================
   Trazido do Cockpit de clientes (1.4.22). "Mandar para Claude e Codex" (menu / do chat): a
   mesma mensagem vai para dois chats novos, lado a lado na aba, cada um na sua branch (worktree
   criado pelo concurso.js a partir do MESMO commit). Quando os dois terminam, o cartão "Os dois
   terminaram · Comparar" aparece nos dois chats; o Comparar mostra, lado a lado, os arquivos que
   cada um mudou e a resposta final, e "Ficar com este" apaga a branch do outro, só depois do OK.
   Pasta sem git: não há como isolar; a tela avisa que os dois mexem na MESMA pasta e pergunta.
   Motor sem conta ou não instalado: avisa e não cria chat quebrado. Só no Mac (cria branch e
   roda IA de verdade). É outra coisa que o debate (renderer/debate.js): lá eles só leem e
   discutem; aqui cada um FAZ a tarefa.

   Recurso separado do "Time de agentes" do app.js (que continua como está). Depende do app.js
   (carregado antes): panes, $, ico, svgMotor, nomeDoMotor, avisoTemp, perguntarTexto, NA_VPS,
   MOTORES_OK, contaCache, abaDe, newPane, pintarNome, igualarChats, savePanes, send, setFocus,
   mostrarAviso, abrirModalGlobal, fecharModalGlobal, closePane, note, scroll, agTrabalhando, cfg.
   Ganchos no app.js (blocos g3-debate): o menu /, o fim do turno, fechar chat/aba, gravar e
   restaurar o P.concurso e a limpeza das sobras na abertura. */
(function () {
  'use strict';
  const LADOS = ['claude', 'codex'];
  const RE_ID = /^\d{8}-\d{4}-[a-z0-9]{1,3}$/;   // o mesmo formato do concurso.js

  /* ---------- peças puras (tests/concurso-tela.test.cjs) ---------- */
  function idConcurso(agora, sorte) {
    const d = new Date(Number(agora) || Date.now());
    const p2 = (n) => String(n).padStart(2, '0');
    const s = String(sorte || Math.random().toString(36).slice(2, 5)).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 3) || 'x';
    return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + '-' + s;
  }
  /* dá para comparar quando os dois lados existem, nenhum está trabalhando e os dois já
     responderam alguma coisa */
  function concursoPronto(a, b) {
    return !!(a && b && !a.ocupado && !b.ocupado && a.respondeu && b.respondeu);
  }
  // o que volta do config: só um concurso com o formato certo
  function concursoValido(c) {
    return !!(c && typeof c === 'object' && RE_ID.test(String(c.id || '')) && LADOS.includes(c.lado));
  }
  const pecas = { idConcurso, concursoPronto, concursoValido, RE_ID, LADOS };
  if (typeof module !== 'undefined' && module.exports) module.exports = pecas;
  if (typeof window === 'undefined') return;

  const noMac = () => !window.SEM_ELECTRON && !!(window.api && window.api.concursoCriar);
  const painelNaTela = (P) => !!P && panes.get(P.id) === P;
  const MAQ = 'Mac';
  const par = (P) => (P && P.concurso)
    ? [...panes.values()].find((q) => q !== P && q.concurso && q.concurso.id === P.concurso.id) || null : null;

  /* Fechar um chat do concurso no meio deixava worktree e branch para trás. Fechou: sem mudança
     nenhuma, o main apaga pasta e branch em silêncio (concurso.js confere caminho e branch); com
     mudança, fica, e sobe um recado na faixa da janela dizendo onde. */
  function recadoSobra(itens) {
    const lista = (itens || []).filter((x) => x && x.caminho);
    if (!lista.length || typeof mostrarAviso !== 'function') return;
    const um = lista[0];
    const texto = lista.length === 1
      ? ['Sobrou trabalho de um concurso em ', { mono: um.caminho }, ' (branch ', { mono: um.branch || '' }, ')']
      : ['Sobrou trabalho de ' + lista.length + ' lados de concurso, o primeiro em ', { mono: um.caminho }];
    mostrarAviso({ id: 'concurso-sobra:' + um.caminho, texto, tipo: 'info', fixo: true,
      acao: 'Abrir a pasta', aoClicar: () => { try { window.api.openPath(um.caminho); } catch {} } });
  }
  /* o motor do chat leva até 1,5 s para parar (o Codex espera o turn/interrupt): a conferência
     do lado espera um pouco. Mesmo cedo, nada que mudou é apagado (o concurso.js confere e o
     git recusa apagar pasta com mudança). */
  function aoFechar(P) {
    const c = P && P.concurso;
    if (!c || c.semGit || !c.caminho || !c.repo || !c.base || !noMac() || !window.api.concursoFecharLado) return;
    setTimeout(async () => {
      let r;
      try { r = await window.api.concursoFecharLado({ repo: c.repo, caminho: c.caminho, branch: c.branch, base: c.base }); } catch { return; }
      if (r && r.mantido) recadoSobra([r]);
    }, 2500);
  }
  /* abertura do app: lado de concurso que nenhum chat usa (nem aberto, nem guardado no config).
     Sem mudança sai calado; com mudança, UM recado só, com o botão para abrir a pasta. */
  async function limparOrfaos() {
    if (!noMac() || !window.api.concursoLimparOrfaos) return;
    const emUso = [], idsAtivos = new Set();
    const anota = (x) => { if (typeof x === 'string' && x) emUso.push(x); };
    const anotaId = (c) => { if (c && c.concurso && typeof c.concurso.id === 'string') idsAtivos.add(c.concurso.id); };
    for (const P of panes.values()) { anota(P.cwd); anota(P.worktree); anota(P.concurso && P.concurso.caminho); anotaId(P); }
    for (const a of (typeof cfg !== 'undefined' && Array.isArray(cfg.abas)) ? cfg.abas : []) {
      anota(a && a.cwd);
      for (const c of (a && Array.isArray(a.chats) ? a.chats : [])) { if (!c) continue; anota(c.cwd); anota(c.worktree); anota(c.concurso && c.concurso.caminho); anotaId(c); }
    }
    let r;
    try { r = await window.api.concursoLimparOrfaos({ emUso, idsAtivos: [...idsAtivos] }); } catch { return; }
    if (r && Array.isArray(r.sobrou) && r.sobrou.length) recadoSobra(r.sobrou);
  }
  // o motor está pronto neste Mac? '' = sim; senão o motivo curto
  async function faltaPara(m) {
    if (typeof MOTORES_OK !== 'undefined' && MOTORES_OK && MOTORES_OK[m] === false) return nomeDoMotor(m) + ' (não instalado)';
    let c = contaCache[m];
    if (!c && window.api.contaLer) { try { c = await window.api.contaLer(m); if (c) contaCache[m] = c; } catch {} }
    return c && c.entrou ? '' : nomeDoMotor(m) + ' (sem conta)';
  }
  async function iniciar(P) {
    if (!P || !noMac()) return null;
    if (NA_VPS(P.cwd)) { avisoTemp(P, 'O concurso só roda em pasta deste ' + MAQ + '.', true); return null; }
    const inp = $('.p-input', P.el);
    let texto = String((inp && inp.value) || '').trim();
    if (texto.startsWith('/') && !texto.includes(' ')) texto = '';   // sobra do "/" que abriu o menu
    if (!texto) {
      texto = String((await perguntarTexto(P, 'Mandar para Claude e Codex',
        'O que os dois devem fazer? Cada um trabalha na sua cópia; no fim você compara e escolhe.', '')) || '').trim();
      if (!texto || !painelNaTela(P)) return null;
    }
    const faltam = (await Promise.all(LADOS.map(faltaPara))).filter(Boolean);
    if (faltam.length) {
      avisoTemp(P, 'Para o concurso os dois precisam estar prontos neste ' + MAQ + '. Falta: ' + faltam.join(', ') + '. Ajustes › Contas.', true);
      return null;
    }
    const id = idConcurso();
    let r;
    try { r = await window.api.concursoCriar({ cwd: P.cwd, id }); } catch (e) { r = { error: (e && e.message) || 'erro' }; }
    if (!painelNaTela(P)) return null;
    if (!r || r.error) { avisoTemp(P, 'Não consegui preparar o concurso: ' + ((r && r.error) || 'erro'), true); return null; }
    let lados;
    if (r.semGit) {
      if (!confirm('Esta pasta não tem git: os dois vão trabalhar na MESMA pasta e podem mexer nos mesmos arquivos.\n\n'
        + 'Bom para perguntas e textos. Para mudar código, use uma pasta com git — aí cada um ganha a sua cópia.\n\nMandar mesmo assim?')) return null;
      lados = { claude: { caminho: P.cwd, branch: '' }, codex: { caminho: P.cwd, branch: '' } };
    } else lados = r.lados;
    const A = abaDe(P);
    if (!A) return null;
    if (inp && String(inp.value || '').trim() === texto) { inp.value = ''; inp.style.height = 'auto'; }
    const novos = LADOS.map((m, i) => {
      const Q = newPane({ engine: m, aba: A, cwd: lados[m].caminho, indice: A.ordem.indexOf(P.id) + 1 + i });
      Q.concurso = { id, lado: m, semGit: !!r.semGit, repo: r.repo || '', base: r.base || '', caminho: r.semGit ? '' : lados[m].caminho, branch: lados[m].branch || '' };
      Q.titulo = 'Concurso · ' + nomeDoMotor(m); Q.nomeManual = true;
      try { pintarNome(Q); } catch {}
      return Q;
    });
    try { igualarChats(); } catch {}
    savePanes();
    if (r.sujo) avisoTemp(novos[0], 'Os dois partem do último commit: o que ainda não foi commitado na pasta principal não vai junto.');
    for (const Q of novos) send(Q, texto);
    setFocus(novos[0]);
    return novos;
  }
  /* fim do turno de um lado: se o outro também acabou e os dois já responderam, aparece o
     cartão com o Comparar nos dois chats (um cartão por chat: o novo troca o anterior) */
  function conferir(P) {
    const Q = par(P);
    if (!Q) return false;
    const ocupado = (X) => !!(X.busy || (typeof agTrabalhando === 'function' && agTrabalhando(X)));
    const estado = (X) => ({ ocupado: ocupado(X), respondeu: (X.hist || []).some((h) => h && h.quem !== 'Você') });
    if (!concursoPronto(estado(P), estado(Q))) return false;
    for (const X of [P, Q]) cartao(X);
    return true;
  }
  function cartao(X) {
    if (X._cartaoConcurso) X._cartaoConcurso.remove();
    const d = document.createElement('div');
    d.className = 'aviso-agente concurso-pronto';
    d.innerHTML = '<span class="ag-ic"></span><span class="ag-txt"></span>';
    $('.ag-ic', d).innerHTML = ico('columns');
    $('.ag-txt', d).textContent = 'Os dois terminaram.';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'cont-chip'; b.innerHTML = '<span>Comparar</span>';
    b.title = 'Ver lado a lado o que cada um mudou e a resposta final, e escolher';
    b.addEventListener('click', (ev) => { ev.stopPropagation(); comparar(X); });
    d.appendChild(b);
    X.chat.appendChild(d);
    if (X.trabEl) X.chat.appendChild(X.trabEl);
    X._cartaoConcurso = d;
    try { scroll(X, true); } catch {}
  }
  const ultimaResposta = (X) => { const h = [...(X.hist || [])].reverse().find((x) => x && x.quem !== 'Você'); return h ? String(h.texto || '') : ''; };
  async function comparar(P) {
    const Q = par(P);
    if (!Q) { avisoTemp(P, 'O outro chat do concurso foi fechado: não há com quem comparar.', true); return null; }
    const lados = [P, Q].sort((a, b) => LADOS.indexOf(a.concurso.lado) - LADOS.indexOf(b.concurso.lado));
    const cx = abrirModalGlobal();
    cx.classList.add('cx-concurso');
    cx.innerHTML = '<div class="mo-top"><span class="mo-tit">Comparar</span><span class="mo-gap"></span>'
      + '<button class="mo-x" title="Fechar">' + ico('x') + '</button></div><div class="cc-grade"></div>';
    $('.mo-x', cx).onclick = () => fecharModalGlobal();
    const grade = $('.cc-grade', cx);
    for (const X of lados) {
      const c = X.concurso;
      const col = document.createElement('section');
      col.className = 'cc-col'; col.dataset.motor = c.lado;
      col.innerHTML = '<div class="cc-cab"><span class="cc-logo"></span><span class="cc-nome"></span><span class="cc-branch"></span></div>'
        + '<div class="mo-sec cc-sec">Arquivos mudados</div><div class="cc-arquivos"><div class="mo-carregando">Lendo…</div></div>'
        + '<div class="mo-sec cc-sec">Resposta final</div><div class="cc-resposta"></div>'
        + '<div class="mo-rodape"><button class="mo-btn destaque cc-ficar" type="button">Ficar com este</button></div>';
      const logo = $('.cc-logo', col); logo.dataset.motor = X.engine; logo.innerHTML = svgMotor(X.engine);
      $('.cc-nome', col).textContent = nomeDoMotor(X.engine);
      $('.cc-branch', col).textContent = c.branch || 'mesma pasta';
      $('.cc-branch', col).title = c.caminho || X.cwd || '';
      // textContent: a resposta vem do motor e nunca vira HTML aqui
      $('.cc-resposta', col).textContent = ultimaResposta(X) || '(sem resposta)';
      $('.cc-ficar', col).onclick = () => ficarCom(X);
      grade.appendChild(col);
      pintarArquivos(col, X);
    }
    return cx;
  }
  async function pintarArquivos(col, X) {
    const caixa = $('.cc-arquivos', col), c = X.concurso;
    const recado = (txt, cls) => { caixa.innerHTML = ''; const d = document.createElement('div'); d.className = cls || 'mo-dica cc-vazio'; d.textContent = txt; caixa.appendChild(d); };
    if (c.semGit) { recado('Sem git: os dois mexeram na mesma pasta, então não dá para separar o que cada um mudou.'); return; }
    let r;
    try { r = await window.api.concursoResumo({ repo: c.repo, caminho: c.caminho, base: c.base }); } catch (e) { r = { error: (e && e.message) || 'erro' }; }
    if (!caixa.isConnected) return;
    if (!r || r.error) { recado((r && r.error) || 'Não consegui ler o que mudou.', 'mo-erro'); return; }
    if (!r.arquivos.length) { recado('Nenhum arquivo mudou.'); return; }
    caixa.innerHTML = '';
    for (const a of r.arquivos) {
      const l = document.createElement('div');
      l.className = 'cc-arq';
      l.innerHTML = '<span class="cc-est"></span><span class="cc-nome-arq"></span><span class="cc-num"></span>';
      const est = $('.cc-est', l); est.textContent = a.estado; est.dataset.estado = a.estado;
      est.title = ({ A: 'novo', M: 'mudou', D: 'apagado' })[a.estado] || '';
      $('.cc-nome-arq', l).textContent = a.nome; $('.cc-nome-arq', l).title = a.nome;
      $('.cc-num', l).textContent = a.novo ? 'novo' : ('+' + a.mais + ' −' + a.menos);
      caixa.appendChild(l);
    }
    if (r.total > r.arquivos.length) {
      const d = document.createElement('div'); d.className = 'mo-dica cc-vazio';
      d.textContent = '… e mais ' + (r.total - r.arquivos.length); caixa.appendChild(d);
    }
  }
  /* "Ficar com este": o outro lado sai — a branch e a pasta dele (com git) ou só o chat (sem
     git) — e só depois do OK. O vencedor continua onde está, na branch dele. */
  async function ficarCom(V) {
    const Q = par(V);
    if (!Q) { fecharModalGlobal(); return false; }
    const nv = nomeDoMotor(V.engine), nq = nomeDoMotor(Q.engine), o = Q.concurso;
    const msg = o.semGit
      ? 'Ficar com o ' + nv + '?\n\nO chat do ' + nq + ' será fechado (a conversa continua na lista).'
      : 'Ficar com o ' + nv + '?\n\nA branch do ' + nq + ' (' + o.branch + ') e a pasta dela serão APAGADAS. Não dá para desfazer.';
    if (!confirm(msg)) return false;
    if (!o.semGit) {
      let r;
      try { r = await window.api.concursoDescartar({ repo: o.repo, caminho: o.caminho, branch: o.branch }); } catch (e) { r = { error: (e && e.message) || 'erro' }; }
      if (!r || r.error) { avisoTemp(V, 'Não consegui apagar a branch do ' + nq + ': ' + ((r && r.error) || 'erro'), true); return false; }
    }
    fecharModalGlobal();
    // o lado do perdedor já saiu (descartar): fechar o chat dele não tem mais o que limpar
    Q.concurso = null;
    if (panes.has(Q.id)) await closePane(Q.id, true);
    const c = V.concurso;
    V.concurso = null;
    // o vencedor virou trabalho dele: sai do registro de lados a limpar
    if (!c.semGit && c.caminho && window.api.concursoEscolhido) window.api.concursoEscolhido({ caminho: c.caminho }).catch(() => {});
    if (V._cartaoConcurso) { V._cartaoConcurso.remove(); V._cartaoConcurso = null; }
    if (c.semGit) avisoTemp(V, 'Você ficou com o ' + nv + '.');
    else mostrarAviso({ id: 'concurso-ficou:' + c.branch, tipo: 'info', fixo: true, acao: 'Levar para a principal',
      texto: ['O trabalho do ' + nv + ' está na branch ', { mono: c.branch }, '. A pasta principal não mudou.'],
      aoClicar: () => { if (!panes.has(V.id)) return; irAoChat(V); send(V, 'Faça o merge desta branch (' + c.branch + ') na principal.'); } });
    savePanes();
    return true;
  }
  /* os itens do menu / do chat (o app.js espalha esta lista dentro da dele) */
  function acoesDoMenu(P) {
    if (!P || !noMac()) return [];
    const itens = [];
    if (!NA_VPS(P.cwd)) itens.push({ sec: 'Conversa', ic: 'columns', nome: 'Mandar para Claude e Codex',
      desc: 'a mensagem do campo vai para os dois, cada um na sua branch; no fim você compara e escolhe', act: () => iniciar(P) });
    if (P.concurso && par(P)) itens.push({ sec: 'Conversa', ic: 'columns', nome: 'Comparar o concurso',
      desc: 'o que cada um mudou e a resposta final, lado a lado', act: () => comparar(P) });
    return itens;
  }

  window.CockpitConcurso = { iniciar, conferir, comparar, aoFechar, limparOrfaos, acoesDoMenu, par, pecas };
})();
