/* Fatia do app.js — leva 14, T5 (25/10/2026): REVISAR OS CARTÕES do baralho do Estudar.

   O baralho nasce quando a pessoa clica em "Guardar no baralho" num bloco ```cartoes (visual-blocos.js)
   e mora no Mac (userData/estudo-cartoes.json, canais cartoesListar/Guardar/Responder/Apagar). Aqui
   moram as três telas de quem REVISA:

   1) o painel "Revisar cartões": uma folha sobre a tela (no padrão das outras folhas, entre as
      janelas de 500 e 600 de z-index) com a contagem do dia, a pergunta, "Mostrar resposta"
      (Espaço), a resposta e as 4 notas do FSRS (leva 15): "Errei" (1), "Difícil" (2), "Bom" (3) e "Fácil" (4),
      cada uma com o prazo da prévia embaixo ("8 dias"), o progresso "3 de 12", até 20 cartões por
      vez (os vencidos primeiro, o mais atrasado antes), "Apagar este cartão" com confirmação dentro
      do painel e o fim "Pronto por hoje" com a data da próxima revisão. Esc fecha e o foco fica
      preso no painel enquanto ele está aberto.
   2) a seção "Estudos" da barra lateral (dentro de Conversas, no padrão do Torre e do Para revisar):
      "N para revisar hoje", "Baralho: total" e o botão Revisar. Some com o baralho vazio. Atualiza ao
      abrir o app, depois de guardar/responder/apagar e a cada 30 minutos (a data vira à meia-noite).
   3) as funções para quem pede de fora (o botão "Revisar" do cabeçalho do pop-up do estudar.js):
      abrirRevisaoCartoes(), contarCartoesVencidos() (promessa com o número) e aoMudarBaralho(fn)
      (+ o evento 'cockpit:baralho' na janela), que avisa quando o baralho muda.

   Mac e celular (leva 15, E1): no celular o renderer/web.js leva os mesmos canais cartoes* ao Mac. Lá a seção
   "Estudos" mora na gaveta (index-web.html) e o painel é a mesma folha. O texto dos cartões vem da IA e entra
   SEMPRE por textContent. Esta fatia carrega sozinha: no topo só há function e const/let com valor
   pronto. O que roda na carga (o relógio de 30 minutos e o clique do botão da lateral) nasce em
   iniciarEstudosLateral(), que o boot do app.js chama uma vez. Usa do app.js, na hora de usar: $, ico. */

const REV_LOTE = 20;                       // cartões por vez (decisão 14 do plano)
const REV_ATUALIZA_MS = 30 * 60 * 1000;    // a lateral confere o baralho de 30 em 30 minutos
// o painel aberto agora (ou null): { veu, fila, i, mostrou, ocupado, apagando, ... }
let revCartoes = null;
// o que a lateral mostra agora, para o contarCartoesVencidos e os testes
let estudosLateral = { vencidos: 0, total: 0, hoje: '' };
let estudosRelogio = 0;
let estudosUltimaLeitura = 0;
const estudosOuvintes = [];

const revDisponivel = () => !!window.api && typeof window.api.cartoesListar === 'function';   // leva 15 (E1): o celular também (web.js tem o cartoesListar)
const revNo = (tag, classe, texto) => {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null) n.textContent = texto;
  return n;
};
const revIco = (nome) => (typeof ico === 'function' ? ico(nome) : '');
const revPlural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
/* leva 15 auditoria (P1-6b): o prazo na dica do botão. "amanhã" e "hoje" não levam "em": "volta amanhã", "volta em 3 dias",
   "volta em 2 semanas" (antes saía "volta em amanhã"). */
const revVoltaEm = (prazo) => (prazo === 'amanhã' || prazo === 'hoje' ? 'volta ' + prazo : 'volta em ' + prazo);
// a mensagem de erro do canal (o Mac devolve `erro`; o celular devolve `error`)
const revErro = (r, padrao) => String((r && (r.erro || r.error)) || padrao).replace(/[.\s]+$/, '') + '.';

/* ---------------- ler o baralho ---------------- */
async function lerBaralho() {
  if (!revDisponivel()) return { ok: false, erro: 'O baralho só funciona no app do computador.' };
  let r;
  try { r = await window.api.cartoesListar(); } catch (e) { r = { ok: false, erro: (e && e.message) || String(e) }; }
  if (!r || !r.ok || !Array.isArray(r.cartoes)) return { ok: false, erro: revErro(r, 'Não consegui abrir o baralho') };
  const hoje = typeof r.hoje === 'string' ? r.hoje : '';
  return { ok: true, cartoes: r.cartoes.filter((c) => c && typeof c.id === 'string'), hoje };
}
const revVencido = (c, hoje) => !!hoje && typeof c.venceEm === 'string' && c.venceEm <= hoje;
// os vencidos, o mais atrasado antes (mesma data: o mais antigo antes)
function revVencidos(cartoes, hoje) {
  return cartoes.filter((c) => revVencido(c, hoje))
    .sort((a, b) => (a.venceEm < b.venceEm ? -1 : a.venceEm > b.venceEm ? 1 : (a.criadoEm || 0) - (b.criadoEm || 0)));
}
function revDiasEntre(de, ate) {
  const p = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN; };
  return Math.round((p(ate) - p(de)) / 86400000);
}
// "amanhã", "em 7 dias (01/11)": a data da PRÓXIMA revisão que ainda não venceu ('' se não há)
function revProxima(cartoes, hoje) {
  const futuros = cartoes.filter((c) => typeof c.venceEm === 'string' && c.venceEm > hoje).map((c) => c.venceEm).sort();
  if (!futuros.length) return '';
  const dias = revDiasEntre(hoje, futuros[0]);
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(futuros[0]);
  if (dias === 1) return 'amanhã';
  return 'em ' + dias + ' dias' + (m ? ' (' + m[2] + '/' + m[1] + ')' : '');
}

/* ---------------- avisos para quem acompanha o baralho ---------------- */
// quem quer repintar um contador quando o baralho muda: devolve a função que desliga o ouvinte
function aoMudarBaralho(fn) {
  if (typeof fn !== 'function') return () => {};
  estudosOuvintes.push(fn);
  return () => { const i = estudosOuvintes.indexOf(fn); if (i >= 0) estudosOuvintes.splice(i, 1); };
}
/* O baralho mudou (guardou, respondeu, apagou): relê, repinta a lateral e avisa os ouvintes e a
   janela ('cockpit:baralho', detail {vencidos, total}). Nunca lança. */
async function avisarBaralhoMudou(contagem) {
  /* leva 15 auditoria (P2-5): quem acabou de guardar, responder ou apagar já recebeu do Mac a contagem ({vencidos, total, hoje}):
     repinta com ela, sem listar o baralho inteiro de novo (no celular, 5000 cartões eram 6 MB por nota). Sem contagem (um
     Mac mais antigo, ou quem só quer reler), lê como sempre. */
  const info = contagem && Number.isFinite(contagem.vencidos) && Number.isFinite(contagem.total) && typeof contagem.hoje === 'string'
    ? usarContagemDoBaralho(contagem) : await atualizarEstudosLateral();
  for (const fn of [...estudosOuvintes]) { try { fn(info); } catch (_) {} }
  try { window.dispatchEvent(new CustomEvent('cockpit:baralho', { detail: info })); } catch (_) {}
  return info;
}
// quantos cartões vencem hoje (0 se o baralho não abriu)
async function contarCartoesVencidos() {
  const info = await atualizarEstudosLateral();
  return info.vencidos;
}

/* ---------------- a seção "Estudos" da lateral ---------------- */
function pintarEstudosLateral(info) {
  const bloco = document.getElementById('estudosBloco');
  if (!bloco) return;
  bloco.classList.toggle('hidden', !(info.total > 0));
  const hoje = document.getElementById('estHoje'), total = document.getElementById('estTotal'), conta = document.getElementById('estConta');
  if (hoje) {
    hoje.textContent = info.vencidos > 0 ? info.vencidos + ' para revisar hoje' : 'Nada para revisar hoje';
    hoje.classList.toggle('est-vazio', !(info.vencidos > 0));
  }
  if (total) total.textContent = 'Baralho: ' + revPlural(info.total, 'cartão', 'cartões');
  if (conta) conta.textContent = info.vencidos > 0 ? String(info.vencidos) : '';
}
// a contagem que veio junto da resposta do Mac (leva 15 auditoria, P2-5), no lugar de uma leitura do baralho
function usarContagemDoBaralho(c) {
  estudosUltimaLeitura = Date.now();
  estudosLateral = { vencidos: c.vencidos, total: c.total, hoje: c.hoje };
  pintarEstudosLateral(estudosLateral);
  return estudosLateral;
}
/* Lê o baralho e repinta a lateral. Se a leitura falhar, fica o que já estava (um erro passageiro
   não esconde o baralho nem zera o contador). */
async function atualizarEstudosLateral() {
  estudosUltimaLeitura = Date.now();
  const b = await lerBaralho();
  if (!b.ok) return estudosLateral;
  estudosLateral = { vencidos: revVencidos(b.cartoes, b.hoje).length, total: b.cartoes.length, hoje: b.hoje };
  pintarEstudosLateral(estudosLateral);
  return estudosLateral;
}
/* Liga a lateral: o botão Revisar, a leitura ao abrir o app, a cada 30 minutos e quando a janela
   volta a ficar à vista depois de um tempo (o Mac dormiu e a data virou). O boot do app.js chama
   uma vez. */
function iniciarEstudosLateral() {
  if (!revDisponivel()) return false;
  const bt = document.getElementById('btnEstudosRevisar');
  if (bt && !bt.dataset.estudoLigado) { bt.dataset.estudoLigado = '1'; bt.addEventListener('click', () => abrirRevisaoCartoes()); }
  atualizarEstudosLateral();
  if (!estudosRelogio) {
    estudosRelogio = setInterval(atualizarEstudosLateral, REV_ATUALIZA_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - estudosUltimaLeitura > 10 * 60 * 1000) atualizarEstudosLateral();
    });
  }
  return true;
}

/* ---------------- o painel "Revisar cartões" ---------------- */
function revFocaveis(raiz) {
  return [...raiz.querySelectorAll('button:not([disabled]), [tabindex="0"]')].filter((n) => !n.closest('[hidden]') && n.getClientRects().length);
}
function revFechar() {
  const R = revCartoes;
  if (!R) return;
  revCartoes = null;
  window.removeEventListener('keydown', R.aoTeclar, true);
  document.removeEventListener('focusin', R.aoFocar, true);
  R.veu.remove();
  // o foco volta para quem abriu (o botão da lateral, o do pop-up), se ele ainda existe
  if (R.volta && R.volta.isConnected && typeof R.volta.focus === 'function') { try { R.volta.focus({ preventScroll: true }); } catch (_) {} }
}
// o cartão da vez, ou null no fim da fila
const revAtual = (R) => (R.fila && R.i < R.fila.length ? R.fila[R.i] : null);

function revContaDoDia(R) {
  const n = revVencidos(R.todos || [], R.hoje).length;
  return n > 0 ? n + ' para revisar hoje' : 'Nada para revisar hoje';
}
function revBotao(classe, texto, titulo, atalho, prazo) {
  const b = revNo('button', classe);
  b.type = 'button';
  b.appendChild(revNo('span', 'rc-bt-txt', texto));
  if (atalho) {
    const k = revNo('kbd', 'rc-tecla', atalho);
    k.setAttribute('aria-hidden', 'true');
    b.appendChild(k);
    b.setAttribute('aria-keyshortcuts', atalho === 'Espaço' ? 'Space' : atalho);
  }
  // leva 15: o prazo da prévia embaixo do nome ("Bom" / "8 dias"); a leitura de tela ouve "Bom · 8 dias"
  if (prazo) { b.appendChild(revNo('span', 'rc-prazo', prazo)); b.setAttribute('aria-label', texto + ' · ' + prazo); }
  if (titulo) b.title = titulo;
  return b;
}

/* desenha o painel inteiro a partir do estado (R): é barato, e cada passo da revisão recomeça daqui */
function revPintar() {
  const R = revCartoes;
  if (!R) return;
  const corpo = R.corpo;
  corpo.replaceChildren();
  R.dia.textContent = R.carregando || R.erro ? '' : revContaDoDia(R);
  R.prog.replaceChildren();
  R.prog.hidden = true;
  let foco = null;

  if (R.carregando) {
    corpo.appendChild(revNo('p', 'rc-aviso', 'Abrindo o baralho…'));
  } else if (R.erro) {
    const p = revNo('p', 'rc-aviso rc-erro', R.erro);
    p.setAttribute('role', 'alert');
    corpo.appendChild(p);
    const fechar = revBotao('rc-primario', 'Fechar', '');
    fechar.addEventListener('click', revFechar);
    corpo.appendChild(revNo('div', 'rc-acoes')).appendChild(fechar);
    foco = fechar;
  } else if (!(R.todos || []).length) {
    corpo.append(revNo('h3', 'rc-fim-tit', 'O baralho está vazio'),
      revNo('p', 'rc-aviso', 'Peça cartões numa resposta e clique em “Guardar no baralho”. Eles aparecem aqui para revisar.'));
    const fechar = revBotao('rc-primario', 'Fechar', '');
    fechar.addEventListener('click', revFechar);
    corpo.appendChild(revNo('div', 'rc-acoes')).appendChild(fechar);
    foco = fechar;
  } else if (!revAtual(R)) {
    foco = revPintarFim(R, corpo);
  } else {
    foco = revPintarCartao(R, corpo);
  }
  if (R.erroAcao) {
    const p = revNo('p', 'rc-aviso rc-erro', R.erroAcao);
    p.setAttribute('role', 'alert');
    corpo.appendChild(p);
  }
  if (R.avisoAcao) {
    const p = revNo('p', 'rc-aviso rc-info', R.avisoAcao);   // leva 15 auditoria (P2-4): "Essa nota já estava guardada."
    p.setAttribute('role', 'status');
    corpo.appendChild(p);
  }
  if (foco && !R.semFoco) foco.focus({ preventScroll: true });
  R.semFoco = false;
}

function revPintarCartao(R, corpo) {
  const c = revAtual(R);
  R.prog.hidden = false;
  const txt = revNo('span', 'rc-prog-txt', (R.i + 1) + ' de ' + R.fila.length);
  const barra = revNo('span', 'rc-barra');
  barra.setAttribute('aria-hidden', 'true');
  const preenche = revNo('i');
  preenche.style.width = Math.round((R.i / R.fila.length) * 100) + '%';
  barra.appendChild(preenche);
  R.prog.append(txt, barra);

  const caixa = revNo('div', 'rc-cartao');
  caixa.append(revNo('span', 'rc-rot', 'Pergunta'), revNo('p', 'rc-pergunta', c.pergunta || ''));
  if (c.titulo) caixa.appendChild(revNo('span', 'rc-de', 'Do baralho: ' + c.titulo));
  corpo.appendChild(caixa);

  let foco;
  const acoes = revNo('div', R.mostrou ? 'rc-acoes rc-acoes-notas' : 'rc-acoes');
  if (!R.mostrou) {
    const mostrar = revBotao('rc-primario rc-mostrar', 'Mostrar resposta', 'Mostrar a resposta (Espaço)', 'Espaço');
    mostrar.addEventListener('click', revMostrar);
    acoes.appendChild(mostrar);
    foco = mostrar;
  } else {
    const resp = revNo('div', 'rc-resposta');
    resp.tabIndex = -1;
    resp.append(revNo('span', 'rc-rot', 'Resposta'), revNo('p', 'rc-resp-txt', c.resposta || ''));
    caixa.appendChild(resp);
    // leva 15: as 4 notas do FSRS, cada uma com o prazo de c.previa (vem do cartoes:listar; sem prévia, sem prazo)
    const prev = c.previa && typeof c.previa === 'object' ? c.previa : {};
    const prazoDe = (n) => (typeof prev[n] === 'string' ? prev[n] : '');
    const notas = [
      [1, 'rc-errei', 'Errei', 'Errei: volto a ver este cartão logo'],
      [2, 'rc-dificil', 'Difícil', 'Difícil: lembrei com esforço'],
      [3, 'rc-bom rc-primario', 'Bom', 'Bom: lembrei'],
      [4, 'rc-facil', 'Fácil', 'Fácil: lembrei sem esforço'],
    ];
    for (const [nota, classe, nome, dica] of notas) {
      const prazo = prazoDe(nota);
      const bt = revBotao('rc-nota ' + classe, nome, dica + (prazo ? ' (' + revVoltaEm(prazo) + ')' : '') + ' (' + nota + ')', String(nota), prazo);
      bt.addEventListener('click', () => revResponder(nota));
      acoes.appendChild(bt);
    }
    // o foco fica na resposta (não num botão de nota): um Espaço a mais não pode dar nota sem querer
    foco = resp;
  }
  if (R.ocupado) acoes.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  corpo.appendChild(acoes);

  const rodape = revNo('div', 'rc-rodape');
  if (!R.apagando) {
    const apagar = revNo('button', 'rc-apagar', 'Apagar este cartão');
    apagar.type = 'button';
    apagar.addEventListener('click', () => { R.apagando = true; R.erroAcao = ''; revPintar(); });
    rodape.appendChild(apagar);
  } else {
    const pergunta = revNo('span', 'rc-apagar-txt', 'Apagar este cartão do baralho?');
    const sim = revNo('button', 'rc-apagar-sim', 'Apagar');
    const nao = revNo('button', 'rc-apagar-nao', 'Cancelar');
    sim.type = 'button'; nao.type = 'button';
    sim.addEventListener('click', revApagarAtual);
    nao.addEventListener('click', () => { R.apagando = false; revPintar(); });
    rodape.append(pergunta, sim, nao);
    foco = nao;                                   // o botão seguro leva o foco
  }
  corpo.appendChild(rodape);
  corpo.appendChild(revNo('p', 'rc-dica', 'Atalhos: Espaço mostra a resposta, 1 Errei, 2 Difícil, 3 Bom, 4 Fácil, Esc fecha.'));
  return foco;
}

// o fim: "Pronto por hoje", o que foi feito e quando vence o próximo
function revPintarFim(R, corpo) {
  R.prog.hidden = false;
  const total = R.fila.length;
  R.prog.append(revNo('span', 'rc-prog-txt', total ? total + ' de ' + total : ''));
  const barra = revNo('span', 'rc-barra');
  barra.setAttribute('aria-hidden', 'true');
  const preenche = revNo('i');
  preenche.style.width = '100%';
  barra.appendChild(preenche);
  if (total) R.prog.appendChild(barra); else R.prog.hidden = true;

  const restam = revVencidos(R.todos, R.hoje).length;
  corpo.appendChild(revNo('h3', 'rc-fim-tit', restam > 0 ? 'Lote terminado' : 'Pronto por hoje'));
  const linhas = [];
  if (R.feitos > 0) linhas.push('Você revisou ' + revPlural(R.feitos, 'cartão', 'cartões') + ': ' + revPlural(R.acertos, 'acerto', 'acertos') + ' e ' + revPlural(R.erros, 'erro', 'erros') + '.');
  if (restam > 0) linhas.push(restam === 1 ? 'Ainda falta 1 para hoje.' : 'Ainda faltam ' + restam + ' para hoje.');
  else {
    const prox = revProxima(R.todos, R.hoje);
    linhas.push(prox ? 'A próxima revisão é ' + prox + '.' : 'Nenhum outro cartão no baralho.');
  }
  for (const l of linhas) corpo.appendChild(revNo('p', 'rc-aviso', l));
  const acoes = revNo('div', 'rc-acoes');
  let foco;
  if (restam > 0) {
    const mais = revBotao('rc-primario rc-mais', 'Revisar mais', '');
    mais.addEventListener('click', () => revComecarLote(true));
    const fechar = revBotao('rc-errei', 'Fechar', '');
    fechar.addEventListener('click', revFechar);
    acoes.append(fechar, mais);
    foco = mais;
  } else {
    const fechar = revBotao('rc-primario', 'Fechar', '');
    fechar.addEventListener('click', revFechar);
    acoes.appendChild(fechar);
    foco = fechar;
  }
  corpo.appendChild(acoes);
  return foco;
}

function revMostrar() {
  const R = revCartoes;
  if (!R || R.carregando || R.erro || !revAtual(R) || R.mostrou || R.apagando) return;
  R.mostrou = true;
  R.erroAcao = '';
  R.avisoAcao = '';
  revPintar();
}

// dá a nota (1 Errei, 2 Difícil, 3 Bom, 4 Fácil) ao cartão da vez (cartoesResponder) e passa para o próximo
async function revResponder(nota) {
  const R = revCartoes;
  const c = R && revAtual(R);
  if (!R || !c || !R.mostrou || R.ocupado || R.apagando || !(nota >= 1 && nota <= 4)) return;
  R.ocupado = true;
  R.erroAcao = '';
  R.avisoAcao = '';
  R.semFoco = true;
  revPintar();
  /* leva 15 auditoria (P2-4): a nota vai com o carimbo do cartão como o painel o leu (`antes`). Se a primeira tentativa já chegou
     ao Mac e só a resposta se perdeu, o Mac não aplica de novo (devolve jaRespondido) e o painel segue sem contar duas vezes. */
  const antes = c.fsrs && typeof c.fsrs === 'object' ? { reps: c.fsrs.reps, ultima: c.fsrs.last_review || null, revisadoEm: Number(c.revisadoEm) || 0 } : null;
  let r;
  try { r = await window.api.cartoesResponder(antes ? { id: c.id, nota, antes } : { id: c.id, nota }); }
  catch (e) { r = { ok: false, erro: (e && e.message) || String(e) }; }
  if (revCartoes !== R) return;                   // fechou enquanto esperava
  R.ocupado = false;
  if (!r || !r.ok) {
    R.erroAcao = 'Não consegui guardar a nota: ' + revErro(r, 'erro desconhecido');
    revPintar();
    return;
  }
  const novo = r.cartao && r.cartao.id === c.id ? r.cartao : null;
  if (novo) {
    const k = R.todos.findIndex((x) => x.id === c.id);
    if (k >= 0) R.todos[k] = { ...R.todos[k], ...novo };
  }
  if (r.jaRespondido === true) R.avisoAcao = 'Essa nota já estava guardada.';   // não conta de novo
  else {
    R.feitos++;
    if (nota > 1) R.acertos++; else R.erros++;   // Difícil, Bom e Fácil contam como acerto (lembrou)
  }
  R.i++;
  R.mostrou = false;
  revPintar();
  avisarBaralhoMudou(r);                          // a lateral e o botão do pop-up repintam (com a contagem que veio na resposta)
}

async function revApagarAtual() {
  const R = revCartoes;
  const c = R && revAtual(R);
  if (!R || !c || R.ocupado) return;
  R.ocupado = true;
  R.erroAcao = '';
  R.avisoAcao = '';
  let r;
  try { r = await window.api.cartoesApagar({ id: c.id }); }
  catch (e) { r = { ok: false, erro: (e && e.message) || String(e) }; }
  if (revCartoes !== R) return;
  R.ocupado = false;
  if (!r || !r.ok) {
    R.apagando = false;
    R.erroAcao = 'Não consegui apagar: ' + revErro(r, 'erro desconhecido');
    revPintar();
    return;
  }
  R.fila.splice(R.i, 1);
  R.todos = R.todos.filter((x) => x.id !== c.id);
  R.apagando = false;
  R.mostrou = false;
  revPintar();
  avisarBaralhoMudou(r);
}

/* monta a fila (até 20, os mais atrasados primeiro) e começa. Leva 15: "Revisar mais" (reler) lê o baralho de
   novo antes, porque o cartoes:listar só calcula a prévia dos prazos dos 20 primeiros vencidos de cada leitura;
   o lote seguinte precisa da leitura nova para os botões terem o prazo. Se a releitura falhar, segue com o que há. */
async function revComecarLote(reler) {
  const R = revCartoes;
  if (!R) return;
  if (reler) {
    const b = await lerBaralho();
    if (revCartoes !== R) return;
    if (b.ok) { R.todos = b.cartoes; R.hoje = b.hoje; }
  }
  R.fila = revVencidos(R.todos, R.hoje).slice(0, REV_LOTE);
  R.i = 0; R.mostrou = false; R.apagando = false; R.erroAcao = ''; R.feitos = 0; R.acertos = 0; R.erros = 0;
  revPintar();
}

// o teclado do painel: Esc, Tab preso, Espaço e as notas 1 a 4. Em CAPTURA na janela, antes de qualquer outro
// atalho do app (o Esc do chat para a IA, a letra solta que joga o foco no campo, o Enter do pedido).
function revAoTeclar(e) {
  const R = revCartoes;
  if (!R) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    if (R.apagando) { R.apagando = false; revPintar(); } else revFechar();
    return;
  }
  if (e.key === 'Tab') {
    const itens = revFocaveis(R.veu);
    if (!itens.length) { e.preventDefault(); return; }
    const primeiro = itens[0], ultimo = itens[itens.length - 1];
    const ativo = document.activeElement;
    if (!R.veu.contains(ativo)) { e.preventDefault(); (e.shiftKey ? ultimo : primeiro).focus(); }
    else if (e.shiftKey && ativo === primeiro) { e.preventDefault(); ultimo.focus(); }
    else if (!e.shiftKey && ativo === ultimo) { e.preventDefault(); primeiro.focus(); }
    e.stopPropagation();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;      // atalho do Mac (⌘W…) segue o caminho dele
  const alvoBotao = e.target && e.target.closest && e.target.closest('button');
  if (e.key === ' ' || e.key === 'Spacebar') {
    e.stopPropagation();
    if (alvoBotao) return;                             // botão focado: o Espaço dele é o clique de sempre
    e.preventDefault();
    revMostrar();
    return;
  }
  if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
    e.stopPropagation(); e.preventDefault();
    if (R.mostrou) revResponder(Number(e.key));
    return;
  }
  // letra solta e Enter não podem chegar nos atalhos de trás (campo do chat, pedido de autorização)
  if (e.key === 'Enter' || (e.key && e.key.length === 1)) e.stopPropagation();
}

/* abre o painel. Devolve uma promessa que termina quando o baralho foi lido e o primeiro cartão
   está na tela. Já aberto: só leva o foco para ele. */
async function abrirRevisaoCartoes() {
  if (!revDisponivel()) return false;
  if (revCartoes) { const f = revFocaveis(revCartoes.veu)[0]; if (f) f.focus(); return true; }
  const veu = revNo('div', '');
  veu.id = 'revCartoes';
  veu.setAttribute('role', 'dialog');
  veu.setAttribute('aria-modal', 'true');
  veu.setAttribute('aria-labelledby', 'rcTitulo');
  const cx = revNo('div', 'rc-cx');
  const topo = revNo('div', 'rc-topo');
  const tit = revNo('h2', 'rc-tit', 'Revisar cartões');
  tit.id = 'rcTitulo';
  const dia = revNo('span', 'rc-dia');
  const x = revNo('button', 'rc-x');
  x.type = 'button'; x.title = 'Fechar (Esc)'; x.setAttribute('aria-label', 'Fechar');
  x.innerHTML = revIco('x');
  topo.append(tit, dia, x);
  const prog = revNo('div', 'rc-prog');
  prog.hidden = true;
  const corpo = revNo('div', 'rc-corpo');
  corpo.setAttribute('aria-live', 'polite');
  cx.append(topo, prog, corpo);
  veu.appendChild(cx);
  const R = {
    veu, corpo, prog, dia, volta: document.activeElement,
    carregando: true, erro: '', erroAcao: '', todos: [], hoje: '', fila: [], i: 0,
    mostrou: false, ocupado: false, apagando: false, semFoco: false, feitos: 0, acertos: 0, erros: 0,
  };
  R.aoTeclar = revAoTeclar;
  // o foco que escapar do painel (um chat que pede o foco, por exemplo) volta para dentro dele
  R.aoFocar = (e) => {
    if (!revCartoes || revCartoes !== R || R.veu.contains(e.target)) return;
    const f = revFocaveis(R.veu)[0];
    if (f) f.focus({ preventScroll: true });
  };
  veu.addEventListener('mousedown', (e) => { if (e.target === veu) revFechar(); });
  x.addEventListener('click', revFechar);
  revCartoes = R;
  document.body.appendChild(veu);
  window.addEventListener('keydown', R.aoTeclar, true);
  document.addEventListener('focusin', R.aoFocar, true);
  revPintar();
  const b = await lerBaralho();
  if (revCartoes !== R) return false;                 // fechou enquanto lia
  R.carregando = false;
  if (!b.ok) R.erro = b.erro;
  else {
    R.todos = b.cartoes; R.hoje = b.hoje;
    estudosLateral = { vencidos: revVencidos(b.cartoes, b.hoje).length, total: b.cartoes.length, hoje: b.hoje };
    pintarEstudosLateral(estudosLateral);
    R.fila = revVencidos(b.cartoes, b.hoje).slice(0, REV_LOTE);
  }
  revPintar();
  return true;
}
