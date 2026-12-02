/* Fatia do app.js — leva 14, T4 (25/10/2026): as MARCAS no texto e REABRIR o estudo.

   O estudo fechado não se perde: ele fica no registro (userData/estudos.json, pelo main) e volta
   pela marca no texto da resposta de onde nasceu. Aqui moram:
   - o registro visto da tela: o id próprio de cada estudo, a gravação quando o motor anuncia a
     sessão dele, a cada trecho novo e a cada fim de turno (no máximo 1 a cada 30 s por estudo, fora
     o trecho novo), e um cache com o que o main guardou (estudoListar) que alimenta as marcas;
   - a âncora de cada trecho ({quote, prefix, suffix}, tirada do texto da fala com os espaços
     normalizados) e o achar de volta no texto: nunca chuta, se não achar não marca;
   - o marca-texto com a CSS Custom Highlight API (um Highlight chamado 'estudo-trecho'; sem a API,
     nada é marcado e nada quebra), o clique na marca e a dica ao passar o mouse;
   - reabrirEstudo: o pane do estudo de novo, com a sessão dele e a conversa de volta na tela;
   - o botão "Estudos (n)" do cabeçalho do chat de origem (abrir e apagar) e o botão "Revisar" do
     cabeçalho do pop-up (o baralho da T5).

   Esta fatia carrega sozinha: no topo só há function e const/let com valor pronto; os ouvintes
   nascem em iniciarMarcasDeEstudo(), que o boot do app.js chama uma vez. Quem chama de fora
   (estudar.js e app.js) usa `typeof`. Decisões: .superpowers/leva14/PLANO.md.

   Leva 16 (29/10/2026, estudos separados): cada estudo tem UM trecho (registros antigos com vários seguem valendo: cada
   marca abre o estudo dela); a marca acha o estudo pelo registro (m.reg.id) e o estudo vivo com esse registroId vem para a
   frente, sem fechar o que estava lá; marcas que se sobrepõem abrem a MAIS CURTA (a de dentro; empate: a usada por
   último); o pane de um estudo também é origem (marcas no texto do pop-up dele); as marcas procuram nas raízes de
   raizesDasMarcas (hoje as falas da IA), pronto para outras origens.

   Leva 15 (E1): tudo isto liga também no celular (antes cada ponto saía com SEM_ELECTRON). Lá o "clique" na marca
   é um TOQUE: o ouvinte mora no #panes (o WebKit do iPhone não conta o ouvinte do document como "clicável" e não
   entrega o toque num texto comum) e a mira aceita uns pixels de folga, porque o dedo é mais largo que o mouse. */

const MARCAS_NOME = 'estudo-trecho';           // o nome do Highlight (::highlight(estudo-trecho) no estudar.css)
const MARCAS_ESPERA = 180;                     // ms de espera antes de refazer as marcas de um chat (vários desenhos seguidos viram um)
const ESTUDO_GRAVAR_ESPERA = 30000;            // no máximo 1 gravação a cada 30 s por estudo (o trecho novo e a sessão não esperam)
const ESTUDO_ANCORA_CONTEXTO = 100;            // letras de prefixo e de sufixo de cada âncora
const ESTUDO_ANCORAS_MAX = 30;                 // o mesmo teto de trechos do registro
const ESTUDO_PRIMEIRA_MAX = 2000;              // o mesmo teto da 1ª pergunta do registro (leva 14, acabamento)
const ESTUDO_ACHADOS_MAX = 300;                // trecho que aparece mais vezes que isto no texto não marca (tende a ser uma palavra solta)
const ESTUDO_DICA_MARCA = 'Abrir o estudo deste trecho';
const ESTUDO_CONTEXTOS = ['texto', 'ramo', 'resumo'];
const ESTUDO_MOTORES = ['claude', 'codex', 'gemini', 'grok', 'acp'];
const MARCAS_RE_ESPACO = /\s/;
// o mesmo que /\s/.test(letra), com o caminho rápido para o ASCII (o texto de um chat tem milhares de letras)
function marcasEhEspaco(d, i) {
  const c = d.charCodeAt(i);
  if (c <= 32) return c === 32 || (c >= 9 && c <= 13);
  return c < 160 ? false : MARCAS_RE_ESPACO.test(d[i]);
}
// o que o texto de uma fala separa em "linhas": entre dois destes entra um espaço (o toString da seleção também separa)
const MARCAS_BLOCOS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY',
  'TFOOT', 'TR', 'TD', 'TH', 'SECTION', 'ARTICLE', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'SUMMARY', 'HEADER', 'FOOTER']);
// o texto destes não é texto da resposta (botão de copiar, imagem, código de script...)
const MARCAS_PULAR = new Set(['BUTTON', 'SCRIPT', 'STYLE', 'SVG', 'TEXTAREA', 'INPUT', 'SELECT', 'NOSCRIPT']);

let estudoRegistros = [];                      // o cache: o que o main guardou (estudoListar), mais usado primeiro
let estudoSelo = '';                            // o cache em texto: a releitura de volta à tela só age se mudou (leva 15 auditoria, P2-2)
let marcasPorPane = new Map();                 // id do pane de origem → [{ range, reg, i, falaEl }]
const marcasTimers = new Map();                // id do pane → timer do debounce
const marcasObservers = new Map();             // id do pane → MutationObserver do chat
let marcasDestaque = null;                     // o Highlight (um só para todos os chats)
let marcasLigadas = false;
let marcasChatDica = null;                     // o chat com a mão e a dica ligadas agora
let marcasQuadro = 0;                          // o requestAnimationFrame do mousemove

/* ---------------- o registro visto da tela ---------------- */
// leva 15 (E1): no celular o renderer/web.js tem os dois (e o estudoApagar), então vale igual ao Mac
const estudoApiOk = () => !!window.api && typeof window.api.estudoListar === 'function' && typeof window.api.estudoGravar === 'function';
// id próprio de cada estudo: ^[A-Za-z0-9_-]{1,80}$ (o main recusa outra coisa)
function novoIdDeEstudo() {
  return 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
// o número da conversa de um chat de origem. Ramo que ainda não falou tem o número da conversa PAI: não serve.
// Leva 16: um estudo também é origem (o trecho do pop-up dele abre outro estudo): vale a conversa do próprio estudo.
function sessaoDeOrigem(P) {
  if (!P) return '';
  if (P.estudo) return sessaoDoEstudo(P);
  if (P.forkPendente && !P.sessaoId) return '';
  return String(P.sessaoId || P.resumeId || '');
}
/* A conversa do estudo: a que o motor anunciou (sessaoId) ou, no estudo reaberto, a do registro (resumeId,
   que fica até o motor subir de novo). No estudo novo o resumeId pode ser o da ORIGEM (a conversa toda por
   fork, antes de o fork nascer): esse nunca vale como sessão do estudo. */
function sessaoDoEstudo(Q) {
  if (!Q || !Q.estudo) return '';
  return String(Q.sessaoId || (Q.estudo.reaberto && !Q.forkPendente ? Q.resumeId : '') || '');
}
function registroBateComPane(r, P) {
  const id = sessaoDeOrigem(P);
  return !!id && !!r && !!r.origem && r.origem.engine === P.engine && r.origem.sessao === id;
}
function registrosDoPane(P) {
  if (!P || !estudoRegistros.length) return [];   // leva 16: o pane de um estudo também tem os estudos nascidos dele
  return estudoRegistros.filter((r) => registroBateComPane(r, P));
}
// o pane de onde o estudo nasceu (um chat da faixa ou, leva 16, um estudo vivo); a faixa ganha no empate
function origemDoRegistro(r) {
  let deEstudo = null;
  for (const P of panes.values()) {
    if (!registroBateComPane(r, P)) continue;
    if (!P.estudo) return P;
    if (!deEstudo) deEstudo = P;
  }
  return deEstudo;
}
// leva 16: o estudo vivo (na frente ou atrás) daquele registro
function estudoVivoDoRegistro(id) {
  if (!id) return null;
  for (const Q of panes.values()) if (Q.estudo && Q.estudo.registroId === id) return Q;
  return null;
}
const registroValido = (r) => !!r && typeof r === 'object' && typeof r.id === 'string' && !!r.origem && Array.isArray(r.trechos);

/* Relê o registro do main e refaz as marcas e o botão "Estudos (n)". Chamado no boot e depois de
   cada gravação e de cada apagamento. Erro de leitura deixa o cache como estava. */
async function estudoRecarregarRegistros(soSeMudou) {
  if (!estudoApiOk()) return estudoRegistros;
  let r = null;
  try { r = await window.api.estudoListar({}); } catch (_) { r = null; }
  if (r && r.ok && Array.isArray(r.estudos)) {
    estudoRegistros = r.estudos.filter(registroValido);
    /* leva 15 auditoria (P2-2): `soSeMudou` é a releitura de quando a tela volta a ficar à vista (outra tela pode ter
       marcado, criado ou apagado um estudo): se o registro é igual ao da leitura anterior, não refaz nada. */
    const selo = JSON.stringify(estudoRegistros), igual = soSeMudou === true && selo === estudoSelo;
    estudoSelo = selo;
    if (!igual) marcasAgendarTodas();
  }
  return estudoRegistros;
}
/* leva 15 auditoria (P2-2): o mesmo estudo pode estar aberto em duas telas (o Mac e o celular) e o registro só era relido
   no boot e depois da própria gravação. Agora as duas telas releem quando voltam a ficar visíveis (visibilitychange); o
   celular também quando a conexão volta (cockpit:conectado) e o Mac quando a janela ganha o foco. Leitura barata (um
   canal, sem efeito se nada mudou) e no máximo uma a cada 2 s, porque o foco e a visibilidade costumam vir juntos. */
const ESTUDO_RELER_ESPERA = 2000;
let estudoUltimaReleitura = 0;
function estudoReler() {
  if (document.hidden || Date.now() - estudoUltimaReleitura < ESTUDO_RELER_ESPERA) return;
  estudoUltimaReleitura = Date.now();
  estudoRecarregarRegistros(true);
}

/* A 1ª pergunta do estudo, do jeito que a sessão a guarda (com a citação "Sobre este trecho do texto:"
   quando houve): a primeira fala da pessoa neste pop-up. Fica guardada no estudo (E.primeiraPergunta) e vai
   para o registro: num estudo por RAMO a sessão traz a conversa de origem antes do estudo, e é por esta fala
   que a tela reaberta sabe onde o estudo começa (carregarHistoricoDoEstudo). No estudo reaberto vale só a do
   registro: o P.hist dele começa por conversas de antes, e a primeira fala dali não é a primeira do estudo. */
function primeiraPerguntaDoEstudo(Q) {
  const E = Q && Q.estudo;
  if (!E) return '';
  if (E.primeiraPergunta || E.reaberto) return E.primeiraPergunta || '';
  const h = (Q.hist || []).find((x) => x && x.quem === 'Você' && typeof x.texto === 'string' && x.texto.trim());
  if (h) E.primeiraPergunta = h.texto.trim().slice(0, ESTUDO_PRIMEIRA_MAX);
  return E.primeiraPergunta || '';
}
/* O registro que vai para o main: o formato do contrato do PLANO. Sem o número da conversa de origem
   (não há como achar de volta) ou sem o da conversa do estudo (o motor ainda não anunciou), não grava. */
function estudoMontarRegistro(Q) {
  const E = Q && Q.estudo;
  const sessao = sessaoDoEstudo(Q);
  if (!E || !sessao) return null;
  const o = panes.get(E.origemId);
  const antes = E.origemInfo || {};
  const origem = {
    engine: (o && o.engine) || antes.engine || '',
    sessao: (o && sessaoDeOrigem(o)) || antes.sessao || '',
    cwd: (o && o.cwd) || antes.cwd || '',
    titulo: (o && o.titulo) || antes.titulo || E.tituloOrigem || '',
  };
  if (!origem.sessao || !origem.engine) return null;
  E.origemInfo = origem;
  const primeira = primeiraPerguntaDoEstudo(Q);
  return {
    id: E.registroId, origem, fonteId: E.fonteId || '', titulo: Q.titulo || '',
    engine: Q.engine, model: Q.model || '', effort: Q.effort || '', sessao,
    trechos: (E.ancoras || []).slice(-ESTUDO_ANCORAS_MAX).map((a) => ({ quote: a.quote, prefix: a.prefix || '', suffix: a.suffix || '' })),
    criadoEm: E.criadoEm || Date.now(), usadoEm: Date.now(),
    contexto: ESTUDO_CONTEXTOS.includes(E.contexto) ? E.contexto : 'texto',
    ...(primeira ? { primeiraPergunta: primeira } : {}),
  };
}
async function estudoGravarRegistro(Q) {
  const E = Q && Q.estudo;
  if (!E || E.apagado || !estudoApiOk()) return null;
  clearTimeout(E.timerGravar); E.timerGravar = 0;
  const reg = estudoMontarRegistro(Q);
  if (!reg) return null;
  E.ultimaGravacao = Date.now();
  let r;
  try { r = await window.api.estudoGravar(reg); } catch (e) { r = { ok: false, erro: String((e && e.message) || e) }; }
  if (r && r.ok) {
    E.sessaoGravada = reg.sessao;
    await estudoRecarregarRegistros();
  } else if (r && r.apagado) {
    /* leva 15 auditoria (P2-2): o estudo foi apagado em outra tela; o `apagado` trava toda gravação daqui pra frente
       (o mesmo sinal do apagar) e o registro é relido para a marca sair do texto */
    E.apagado = true;
    clearTimeout(E.timerGravar); E.timerGravar = 0;
    if (typeof avisoTemp === 'function') { try { avisoTemp(Q, 'Este estudo foi apagado em outra tela. O que for conversado aqui não fica guardado.', true); } catch (_) {} }
    await estudoRecarregarRegistros();
  } else console.warn('Estudar: não consegui gravar o registro do estudo:', r && r.erro);
  return r;
}
/* Pede uma gravação. 'turno' respeita os 30 s (se a última foi há pouco, deixa UMA gravação
   marcada para quando completar, com o que houver até lá); 'sessao' e 'trecho' vão na hora. */
function estudoGravar(Q, motivo) {
  const E = Q && Q.estudo;
  if (!E || E.apagado) return;
  const espera = motivo === 'turno' && E.ultimaGravacao ? E.ultimaGravacao + ESTUDO_GRAVAR_ESPERA - Date.now() : 0;
  if (espera > 0) {
    if (!E.timerGravar) E.timerGravar = setTimeout(() => { E.timerGravar = 0; if (panes.get(Q.id) === Q) estudoGravarRegistro(Q); }, espera);
    return;
  }
  estudoGravarRegistro(Q);
}
// o motor anunciou a conversa do estudo (o evento 'sessao' do receberEventoPane, já com o P.sessaoId preenchido)
function estudoAoAnunciarSessao(Q) {
  const E = Q && Q.estudo;
  if (!E || !Q.sessaoId || Q.sessaoId === E.sessaoGravada) return;
  estudoGravar(Q, 'sessao');
}
// fim de turno: o estudo regrava (usadoEm); o chat de origem refaz as marcas (a fala nova já está na tela). Leva 16: o
// estudo também refaz as dele (os estudos nascidos de dentro do pop-up)
function estudoAoFimDoTurno(P) {
  if (!P) return;
  if (P.estudo) estudoGravar(P, 'turno');
  marcasAgendar(P);
}
// o pane do estudo vai sair: grava o que estava marcado para depois e solta o ouvinte do baralho
function estudoAoFechar(Q) {
  const E = Q && Q.estudo;
  if (!E) return;
  if (E.timerGravar) { clearTimeout(E.timerGravar); E.timerGravar = 0; if (!E.apagado) estudoGravarRegistro(Q); }
  if (typeof Q.desligarBaralho === 'function') { try { Q.desligarBaralho(); } catch (_) {} Q.desligarBaralho = null; }
  marcasSoltarDoPane(Q);   // leva 16: o estudo também tinha marcas (e o ouvinte do chat dele)
  marcasAgendarTodas();
}

/* ---------------- âncora: o trecho no texto da fala ---------------- */
/* O texto da fala como a seleção o enxerga, com os espaços normalizados (qualquer sequência de
   espaços e quebras vira um espaço, sem espaço nas pontas). Entre dois blocos (parágrafo, item de
   lista, linha de tabela) e em cada quebra de linha entra um espaço, senão "primeiro item" e
   "segundo item" virariam "primeirosegundo" e o trecho selecionado não se acharia. Para cada letra
   do texto guarda o nó de texto e a posição nele (-1 = o espaço que a tela não tem). */
function mapaDoTexto(raiz) {
  const partes = [], nos = [], pos = [];
  let espaco = false, bloco = null;
  const blocoDe = (n) => {
    for (let el = n.parentElement; el && el !== raiz; el = el.parentElement) if (MARCAS_BLOCOS.has(el.tagName)) return el;
    return raiz;
  };
  const w = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === 1 && MARCAS_PULAR.has(String(n.tagName).toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const gruposDe = new Map();   // nó de texto → [primeira, última] letra dele no texto normalizado
  let n;
  while ((n = w.nextNode())) {
    if (n.nodeType === 1) { if (n.tagName === 'BR' || n.tagName === 'HR') espaco = true; continue; }
    const b = blocoDe(n);
    if (bloco && b !== bloco) espaco = true;
    bloco = b;
    const d = n.data;
    for (let i = 0; i < d.length; i++) {
      if (marcasEhEspaco(d, i)) { espaco = true; continue; }
      if (espaco && partes.length) { partes.push(' '); nos.push(n); pos.push(-1); }
      espaco = false;
      const k = partes.length;
      partes.push(d[i]); nos.push(n); pos.push(i);
      const g = gruposDe.get(n);
      if (g) g[1] = k; else gruposDe.set(n, [k, k]);
    }
  }
  return { texto: partes.join(''), nos, pos, grupos: gruposDe };
}
/* O pedaço do texto normalizado que a Range cobre: [início, fim) ou null. Nó inteiro dentro da
   Range entra de uma vez; só os nós das pontas conferem letra por letra. */
function intervaloDaRange(m, range) {
  let ini = -1, fim = -1;
  for (const [no, [de, ate]] of m.grupos) {
    const len = no.data.length;
    if (range.comparePoint(no, len) === -1) continue;     // o nó acaba antes da seleção
    if (range.comparePoint(no, 0) === 1) break;           // começa depois dela (os nós vêm em ordem)
    if (range.comparePoint(no, 0) === 0 && range.comparePoint(no, len) === 0) {
      if (ini < 0) ini = de;
      fim = ate + 1;
      continue;
    }
    for (let k = de; k <= ate; k++) {
      const p = m.pos[k];
      if (p < 0 || m.nos[k] !== no) continue;
      if (range.comparePoint(no, p) === 0 && range.comparePoint(no, p + 1) === 0) { if (ini < 0) ini = k; fim = k + 1; }
    }
  }
  return ini >= 0 && fim > ini ? [ini, fim] : null;
}
/* A âncora de um trecho: o que foi selecionado (quote) e até 100 letras antes (prefix) e depois
   (suffix), tudo do texto da fala. Sem a Range ou fora da fala, cai no próprio texto selecionado,
   sem contexto (marca só se ele aparecer uma vez). Leva 16: `onde` é a fala da IA (.msg.bot, o texto vem do
   .msg-body dela) ou qualquer elemento-raiz (o texto vem dele inteiro). */
function ancoraDoTrecho(range, onde, trecho) {
  try {
    if (range && onde && typeof range.comparePoint === 'function') {
      const raiz = (onde.querySelector && onde.querySelector('.msg-body')) || onde;
      const m = mapaDoTexto(raiz);
      const iv = intervaloDaRange(m, range);
      if (iv) {
        const [a, b] = iv, t = m.texto;
        return { quote: t.slice(a, b), prefix: t.slice(Math.max(0, a - ESTUDO_ANCORA_CONTEXTO), a), suffix: t.slice(b, b + ESTUDO_ANCORA_CONTEXTO) };
      }
    }
  } catch (_) {}
  const q = estudoEspacos(trecho);
  return q ? { quote: q, prefix: '', suffix: '' } : null;
}

/* ---------------- achar a âncora de volta ---------------- */
// quantas letras iguais há no FIM de a e no FIM de b / no COMEÇO de a e de b
function comumNoFim(a, b) { let k = 0; while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++; return k; }
function comumNoComeco(a, b) { let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++; return k; }
/* Acha a âncora nas falas (mapas = [{ el, m }]). Toda ocorrência do trecho vira candidata; ganha a
   que casa mais letras do prefixo e do sufixo guardados. Empate no topo, ou nenhuma ocorrência:
   não marca (nunca chuta). Uma ocorrência só vale sozinha. */
function localizarAncora(a, mapas) {
  const q = estudoEspacos(a && a.quote);
  if (!q) return null;
  const pre = String((a && a.prefix) || ''), suf = String((a && a.suffix) || '');
  const achados = [];
  for (const f of mapas) {
    const t = f.m.texto;
    for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) {
      if (achados.length >= ESTUDO_ACHADOS_MAX) return null;
      const antes = t.slice(Math.max(0, i - ESTUDO_ANCORA_CONTEXTO), i);
      const depois = t.slice(i + q.length, i + q.length + ESTUDO_ANCORA_CONTEXTO);
      achados.push({ f, i, len: q.length, nota: comumNoFim(antes, pre) + comumNoComeco(depois, suf) });
    }
  }
  if (!achados.length) return null;
  achados.sort((x, y) => y.nota - x.nota);
  if (achados.length > 1 && achados[0].nota === achados[1].nota) return null;
  return achados[0];
}
function rangeDoAchado(ach) {
  const m = ach.f.m, a = ach.i, b = ach.i + ach.len - 1;
  if (m.pos[a] < 0 || m.pos[b] < 0) return null;
  const r = document.createRange();
  r.setStart(m.nos[a], m.pos[a]);
  r.setEnd(m.nos[b], m.pos[b] + 1);
  return r;
}

/* ---------------- o marca-texto ---------------- */
const marcasDisponivel = () => typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function';
function destaqueDasMarcas() {
  if (!marcasDestaque) { marcasDestaque = new Highlight(); CSS.highlights.set(MARCAS_NOME, marcasDestaque); }
  return marcasDestaque;
}
function marcasSoltarPane(P) {
  if (!P) return;
  const v = marcasPorPane.get(P.id);
  if (v && marcasDestaque) for (const m of v) marcasDestaque.delete(m.range);
  marcasPorPane.delete(P.id);
}
/* Leva 16: onde as marcas de um chat procuram as âncoras. A âncora é tirada do texto da raiz onde a seleção estava
   (ancoraDoTrecho), e o achar de volta procura em todas estas. Tarefa 2 (Estudar em qualquer texto): as raízes são as
   das ORIGENS_DA_SELECAO do app.js (resposta, fala da pessoa, cartão de comando, "Pensou", plano, arquivo no visor), no
   pane inteiro (o painel do plano e o visor moram fora do .pane-chat). O querySelectorAll de uma lista devolve cada
   elemento uma vez só (o corpo do plano pronto é também um .msg.bot .msg-body). Sem o app.js (teste da fatia sozinha),
   vale a resposta da IA. */
const MARCAS_RAIZES = '.msg.bot .msg-body';
function seletorDasRaizes() {
  return typeof ORIGENS_DA_SELECAO !== 'undefined' && Array.isArray(ORIGENS_DA_SELECAO) && ORIGENS_DA_SELECAO.length
    ? ORIGENS_DA_SELECAO.map((o) => o.marca).join(', ') : MARCAS_RAIZES;
}
function raizesDasMarcas(P) { return P && P.el ? [...P.el.querySelectorAll(seletorDasRaizes())] : []; }
// a superfície onde a marca se clica e ganha a mão: o chat, o corpo do visor ou o painel do plano
const MARCAS_SUPERFICIES = '.pane-chat, .p-visor .visor-corpo, .pane-plano, .p-leitor .lt-rolo';   // leva 17: + o Leitor em tela cheia
function paneDaSuperficie(el) {
  const pe = el && el.closest ? el.closest('.pane') : null;
  return pe ? [...panes.values()].find((q) => q.el === pe) || null : null;
}
/* Refaz as marcas de UM chat: tira as de antes, acha cada âncora dos estudos desse chat (mesmo motor
   e mesma conversa) nas raízes e põe no Highlight. Chat sem estudo sai logo no começo. Leva 16: o pane de um
   estudo também (o texto do tutor tem as marcas dos estudos nascidos de dentro do pop-up). */
function marcasRecalcular(P) {
  marcasSoltarPane(P);
  if (!P || panes.get(P.id) !== P) return;
  const regs = registrosDoPane(P);
  pintarBotaoEstudos(P, regs);
  if (typeof leitorPintarEstudos === 'function') { try { leitorPintarEstudos(P); } catch (_) {} }   // leva 17: o "Estudos (n)" do Leitor
  if (!regs.length || !marcasDisponivel() || !P.chat || !P.chat.isConnected) return;
  /* leva 16 (tarefa 2): com cartões de comando de 20 mil letras na conta, só entra no mapa a raiz que tem algum dos
     trechos (sem espaço nenhum dos dois lados: o mapa põe espaço entre blocos, o textContent não; o que o textContent
     tem a mais, como o texto de um botão, só deixa passar raiz a mais, nunca tira uma que serve) */
  const juntos = (t) => String(t || '').replace(/\s+/g, '');
  const quotes = [...new Set(regs.flatMap((r) => r.trechos.map((a) => juntos(a.quote))).filter(Boolean))];
  const corpos = raizesDasMarcas(P).filter((el) => { const t = juntos(el.textContent); return quotes.some((q) => t.includes(q)); });
  if (!corpos.length) return;
  const mapas = corpos.map((el) => ({ el, m: mapaDoTexto(el) }));
  /* leva 17: o Leitor em tela cheia mostra o MESMO texto de uma resposta do chat. Procurando nos dois juntos, as duas
     ocorrências empatariam e a regra "empate não marca" apagaria a marca nos dois lugares. O texto do Leitor é um grupo
     à parte: cada âncora é achada uma vez no chat (e nas outras origens) e uma vez no Leitor. */
  const doLeitor = (x) => !!(x.el.closest && x.el.closest('.p-leitor'));
  const grupos = [mapas.filter((x) => !doLeitor(x)), mapas.filter(doLeitor)].filter((g) => g.length);
  const marcas = [];
  for (const reg of regs) {
    reg.trechos.forEach((a, i) => {
      for (const g of grupos) {
        const ach = localizarAncora(a, g);
        const range = ach && rangeDoAchado(ach);
        if (range) marcas.push({ range, reg, i, falaEl: ach.f.el, len: ach.len });
      }
    });
  }
  if (!marcas.length) return;
  marcasPorPane.set(P.id, marcas);
  const hl = destaqueDasMarcas();
  for (const m of marcas) hl.add(m.range);
}
// com espera curta: vários desenhos seguidos (histórico chegando, fala nova) viram uma conta só
function marcasAgendar(P, ms) {
  if (!P) return;   // leva 16: o estudo também
  clearTimeout(marcasTimers.get(P.id));
  marcasTimers.set(P.id, setTimeout(() => {
    marcasTimers.delete(P.id);
    if (panes.get(P.id) === P) marcasRecalcular(P);
  }, ms == null ? MARCAS_ESPERA : ms));
}
function marcasAgendarTodas() { for (const P of panes.values()) marcasAgendar(P); }
// o pane de origem fechou: as marcas dele saem e o ouvinte também
function marcasSoltarDoPane(P) {
  if (!P) return;
  if (marcasAbrirTimer && marcasAbrirPaneId === P.id) cancelarAberturaDaMarca();   // leva 14 checagem (C6): o clique pendente era numa marca deste chat
  clearTimeout(marcasTimers.get(P.id)); marcasTimers.delete(P.id);
  const o = marcasObservers.get(P.id);
  if (o) { o.disconnect(); marcasObservers.delete(P.id); }
  marcasSoltarPane(P);
}
/* Cada chat avisa quando o desenho dele muda (histórico carregado, fala desenhada de novo, conversa
   trocada). Sem estudo no registro, ou com o chat trabalhando (o fim do turno chama de novo), o
   aviso morre em duas comparações: nenhum custo para quem não tem estudo. */
/* Leva 16 (tarefa 2): o observador olha o pane inteiro (o visor e o painel do plano moram fora do chat), mas só
   reage a mudança no chat, no visor, no painel do plano ou de filho direto do pane (o painel do plano nasce e some).
   Mexer na caixa de escrever, no cabeçalho ou nos números de uso não refaz as marcas. O "Pensou" que abre reescreve o
   texto dele: é uma mudança no chat, e a marca volta. */
/* leva 17 (R2, 5): o "Continuar" do fim do turno nasce 1,5 s depois de o turno acabar, sem texto de origem nenhum: não refaz as
   marcas de um chat parado. Com um documento de 100 mil letras aberto no Leitor, cada conta à toa custa. */
const soRodapeDoTurno = (r) => r.addedNodes.length + r.removedNodes.length > 0
  && [...r.addedNodes, ...r.removedNodes].every((n) => n.nodeType === 1 && n.classList.contains('p-cont'));
function mudancaQueImportaParaAsMarcas(P, regs) {
  for (const r of regs) {
    if (soRodapeDoTurno(r)) continue;
    const t = r.target;
    if (t === P.el) return true;
    if (!t || !t.nodeType) continue;
    const el = t.nodeType === 1 ? t : t.parentElement;
    // leva 17: do Leitor, só o TEXTO: o cabeçalho dele (o "Estudos (n)", o copiar) muda com a própria conta das marcas
    if (el && (P.chat.contains(el) || (el.closest && el.closest('.p-visor, .pane-plano, .lt-texto')))) return true;
  }
  return false;
}
function observarMarcasDoChat(P) {
  if (!P || typeof MutationObserver !== 'function' || !P.chat || marcasObservers.has(P.id)) return;   // leva 15 (E1): o celular observa também
  const o = new MutationObserver((regs) => {
    if (!estudoRegistros.length || P.busy) return;
    if (!mudancaQueImportaParaAsMarcas(P, regs)) return;
    marcasAgendar(P);
  });
  o.observe(P.el && P.el.contains(P.chat) ? P.el : P.chat, { childList: true, subtree: true, characterData: true });
  marcasObservers.set(P.id, o);
}

/* ---------------- clique e mouse sobre a marca ---------------- */
// a marca (do chat) que está sob o ponto, ou null. Confere o caret E o retângulo: o caret de um clique
// no vazio ao lado da linha cairia no fim da marca. `folga` = pixels a mais em volta da marca (1 no mouse; no
// toque, MARCAS_FOLGA_TOQUE: o dedo cobre uns 40 px e a linha de texto tem uns 21).
// Leva 16: marcas que se sobrepõem no ponto: ganha a MAIS CURTA (a de dentro, a mais específica); empate, a que vem
// antes na lista (o registro vem do mais usado para o menos usado: a usada por último).
const MARCAS_FOLGA_TOQUE = 6;
function marcaNoPonto(superficie, x, y, folga) {
  const f = Number.isFinite(folga) ? folga : 1;
  const P = paneDaSuperficie(superficie);   // leva 16 (tarefa 2): o chat, o visor ou o painel do plano do pane
  const marcas = P && marcasPorPane.get(P.id);
  if (!marcas || !marcas.length) return null;
  let no = null, off = 0;
  if (typeof document.caretPositionFromPoint === 'function') {
    const c = document.caretPositionFromPoint(x, y);
    if (c) { no = c.offsetNode; off = c.offset; }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { no = r.startContainer; off = r.startOffset; }
  }
  if (!no) return null;
  let melhor = null;
  for (const m of marcas) {
    try {
      if (!m.range.isPointInRange(no, off)) continue;
      const dentro = [...m.range.getClientRects()].some((r) => x >= r.left - f && x <= r.right + f && y >= r.top - f && y <= r.bottom + f);
      if (dentro && (!melhor || tamanhoDaMarca(m) < tamanhoDaMarca(melhor))) melhor = m;
    } catch (_) {}
  }
  return melhor;
}
function tamanhoDaMarca(m) { return Number.isFinite(m && m.len) ? m.len : String((m && m.range && m.range.toString()) || '').length; }
/* leva 14 auditoria (13): o clique que abre o estudo pela marca espera ~250 ms. Duplo/triplo clique
   (seleciona a palavra/o parágrafo) e clique que só tira uma seleção existente em cima da marca abriam
   o estudo na hora, o pop-up tomava o foco e a seleção da pessoa sumia. Agora o 1º clique só agenda;
   o 2º clique, o dblclick ou uma seleção nova cancelam; e o clique que só tirou uma seleção
   (marcasSelAntes, lida no mousedown, antes de o navegador desfazê-la) nem agenda. */
/* leva 14 checagem (C6): 250 ms era menos que um duplo clique lento (o 2º clique vem aos ~320 ms no macOS e
   ainda é "detail 2"): o estudo abria antes dele. 350 ms cobre isso. O prazo agora também morre se a pessoa
   trocar de aba (esconderEstudosDeOutraAba) ou se o chat da marca fechar (marcasSoltarDoPane): antes o timer
   abria o estudo escondido, na aba que ela já tinha deixado. */
const MARCAS_ESPERA_CLIQUE = 350;
let marcasAbrirTimer = 0;
let marcasAbrirPaneId = '';   // o chat da marca clicada: o timer pendente é dele
let marcasSelAntes = false;
function cancelarAberturaDaMarca() { if (marcasAbrirTimer) { clearTimeout(marcasAbrirTimer); marcasAbrirTimer = 0; } marcasAbrirPaneId = ''; }
function aoApertarNaMarca(e) {
  if (e.button !== 0) return;
  const sel = window.getSelection && window.getSelection();
  marcasSelAntes = !!(sel && !sel.isCollapsed);
}
function aoMudarASelecaoDaMarca() {
  if (!marcasAbrirTimer) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed) cancelarAberturaDaMarca();
}
function aoClicarNaMarca(e) {
  if (e.detail > 1) { cancelarAberturaDaMarca(); return; }   // 2º/3º clique: é seleção de palavra/parágrafo, não abrir
  cancelarAberturaDaMarca();
  const tiroSelecao = marcasSelAntes; marcasSelAntes = false;
  if (!marcasPorPane.size || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
  const alvo = e.target && e.target.closest ? e.target : null;
  const chat = alvo && alvo.closest(MARCAS_SUPERFICIES);   // leva 16 (tarefa 2): também o visor e o painel do plano
  if (!chat) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed) return;   // o clique que fecha uma seleção de texto não abre estudo
  if (tiroSelecao) return;               // o clique que só tirou a seleção que existia também não
  if (alvo.closest('a, button, input, textarea, select, summary, label, [contenteditable="true"], [role="button"]')) return;
  // leva 15 (E1): toque (o click de um dedo vem com pointerType 'touch'; sem essa informação vale o aparelho) tem mais folga
  const dedo = e.pointerType === 'touch' || (!e.pointerType && !!window.SEM_ELECTRON && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const m = marcaNoPonto(chat, e.clientX, e.clientY, dedo ? MARCAS_FOLGA_TOQUE : 1);
  if (!m) return;
  const dono = paneDaSuperficie(chat);
  marcasAbrirPaneId = dono ? dono.id : '';
  marcasAbrirTimer = setTimeout(() => {
    marcasAbrirTimer = 0; marcasAbrirPaneId = '';
    const s2 = window.getSelection && window.getSelection();
    if (s2 && !s2.isCollapsed) return;   // nasceu uma seleção nesse meio tempo
    reabrirEstudo(m.reg, m.range);       // leva 14 (acabamento): a marca clicada diz de onde o pop-up sai
  }, MARCAS_ESPERA_CLIQUE);
}
function soltarDicaDaMarca() {
  const c = marcasChatDica;
  marcasChatDica = null;
  if (!c) return;
  c.classList.remove('sobre-marca-estudo');
  if (c.dataset.dicaEstudo === '1') { c.removeAttribute('title'); delete c.dataset.dicaEstudo; }
}
function atualizarDicaDaMarca(alvo, x, y) {
  const chat = alvo && alvo.closest ? alvo.closest(MARCAS_SUPERFICIES) : null;
  const sobre = chat && marcaNoPonto(chat, x, y) ? chat : null;
  if (marcasChatDica && marcasChatDica !== sobre) soltarDicaDaMarca();
  if (!sobre) return;
  sobre.classList.add('sobre-marca-estudo');
  if (!sobre.title) { sobre.title = ESTUDO_DICA_MARCA; sobre.dataset.dicaEstudo = '1'; }
  marcasChatDica = sobre;
}
function aoPassarNaMarca(e) {
  // leva 15 (E1): no celular não há "passar o mouse". O iOS ainda manda um mousemove antes de cada toque, e mexer no DOM
  // nessa hora (a mão, a dica) pode fazê-lo tratar o toque como "passar" e não entregar o clique na marca
  if (window.SEM_ELECTRON) return;
  if (!marcasPorPane.size) { if (marcasChatDica) soltarDicaDaMarca(); return; }
  if (marcasQuadro) return;
  const alvo = e.target, x = e.clientX, y = e.clientY;
  marcasQuadro = requestAnimationFrame(() => { marcasQuadro = 0; atualizarDicaDaMarca(alvo, x, y); });
}
// o boot do app.js chama uma vez: liga os ouvintes e lê o registro
function iniciarMarcasDeEstudo() {
  if (marcasLigadas) return false;
  marcasLigadas = true;
  document.addEventListener('mousedown', aoApertarNaMarca, true);
  /* leva 15 (E1): no celular o toque só vira "click" se o elemento tocado, ou um ancestral DELE, tem ouvinte de clique;
     o WebKit do iPhone desconsidera o ouvinte do document (e do body) para isso, e o texto comum de uma resposta não
     é nada clicável. Por isso lá o ouvinte mora no #panes, que tem todos os chats dentro. No Mac segue no document. */
  const alvoDoClique = window.SEM_ELECTRON && document.getElementById('panes') ? document.getElementById('panes') : document;
  alvoDoClique.addEventListener('click', aoClicarNaMarca);
  document.addEventListener('dblclick', cancelarAberturaDaMarca);
  document.addEventListener('selectionchange', aoMudarASelecaoDaMarca);
  document.addEventListener('mousemove', aoPassarNaMarca, { passive: true });
  document.addEventListener('visibilitychange', estudoReler);
  if (window.SEM_ELECTRON) window.addEventListener('cockpit:conectado', estudoReler); else window.addEventListener('focus', estudoReler);
  estudoRecarregarRegistros();
  return true;
}

/* ---------------- reabrir o estudo ---------------- */
/* Pelo registro. Leva 16: se esse estudo está vivo (na frente ou atrás), ele vem para a frente com o que respondeu
   enquanto estava atrás. Senão nasce o pane com a sessão do estudo. O estudo que estava na frente vai para trás e segue
   respondendo: nada fecha, nada para, nada pergunta. `onde` (opcional) é a marca que a pessoa clicou (um Range ou um
   retângulo): o pop-up sai da frente dela, como no Estudar (estudoSairDoCaminho). O menu "Estudos (n)" não passa nada.
   Continua async (quem chama espera a promessa), mas não espera nada por dentro. */
async function reabrirEstudo(reg, onde) {
  if (!registroValido(reg) || !window.InstrucaoEstudo) return null;   // leva 15 (E1): o celular reabre também
  const retMarca = estudoRetanguloDe(onde);
  const vivo = estudoVivoDoRegistro(reg.id);
  if (vivo) { mostrarEstudo(vivo); estudoSairDoCaminho(vivo, retMarca); return vivo; }
  const origem = origemDoRegistro(reg);
  if (!origem) return null;
  const Q = criarPaneReaberto(origem, reg);
  if (Q) {
    estudoSairDoCaminho(Q, retMarca);
    if (typeof estudoRespeitarTeto === 'function') estudoRespeitarTeto(Q);
  }
  return Q;
}
function criarPaneReaberto(origem, reg) {
  const ancoras = reg.trechos.map((t) => ({ quote: String(t.quote || ''), prefix: String(t.prefix || ''), suffix: String(t.suffix || '') })).filter((a) => a.quote);
  const marca = (marcasPorPane.get(origem.id) || []).find((m) => m.reg.id === reg.id);
  // o texto estudado e o pedido que o gerou saem da fala onde a marca está (sem ela ficam vazios: a sessão já os conhece)
  let fonte = '', pergunta = '';
  if (marca && ancoras[marca.i]) {
    const msg = marca.falaEl.closest ? marca.falaEl.closest('.msg') : null;
    fonte = textoDaFonte(origem, ancoras[marca.i].quote, '', msg);
    pergunta = perguntaDaFonte(origem, msg, indiceDaFalaNoHist(origem, ancoras[marca.i].quote, msg));
  }
  return criarPaneDeEstudo(origem, { reabrir: reg, trecho: ancoras.length ? ancoras[0].quote : '', fonte, fonteId: reg.fonteId, pergunta, ancoras });
}
/* Onde o estudo começa na conversa lida do disco (índice em `msgs`, as falas como o main devolve:
   { role, text, ... }). Leva 14 (acabamento): num estudo por RAMO (fork do Claude, thread/fork do Codex) a
   sessão do estudo traz a conversa de origem inteira no começo. Vale a primeira fala da PESSOA igual à 1ª
   pergunta do estudo guardada no registro (espaços normalizados; guardada cortada em 2000, vale o começo);
   sem ela, a primeira fala que abre com a citação do estudo ("Sobre este trecho do texto:"); sem nenhuma
   das duas, 0 (mostra tudo, como antes). */
function inicioDoEstudoNoHistorico(msgs, primeira) {
  const lista = Array.isArray(msgs) ? msgs : [];
  const daPessoa = (m) => !!m && typeof m.text === 'string' && (m.role || m.kind || m.type) === 'user';
  const alvo = estudoEspacos(primeira);
  if (alvo) {
    const cortada = String(primeira).length >= ESTUDO_PRIMEIRA_MAX;
    const i = lista.findIndex((m) => daPessoa(m) && (cortada ? estudoEspacos(m.text).startsWith(alvo) : estudoEspacos(m.text) === alvo));
    if (i >= 0) return i;
  }
  const prefixo = CITACAO_ESTUDO_ABRE.trim();
  const j = lista.findIndex((m) => daPessoa(m) && m.text.trimStart().startsWith(prefixo));
  return j >= 0 ? j : 0;
}
// as partes lidas, com a conversa de origem de fora quando o estudo nasceu por ramo (o que fica de fora continua na sessão do motor)
function soOEstudoNasPartes(lidas, reg) {
  if (!reg || reg.contexto !== 'ramo') return lidas;
  return lidas.map((l) => {
    if (!l || l.erro || !Array.isArray(l.msgs)) return l;
    const i = inicioDoEstudoNoHistorico(l.msgs, reg.primeiraPergunta);
    return i > 0 ? { ...l, msgs: l.msgs.slice(i) } : l;
  });
}
/* A conversa do estudo de volta na tela, do jeito que a restauração dos chats faz: lê a sessão do
   disco (lerPartes) e desenha (desenharPartes), com o "Trazendo a conversa de volta…" enquanto isso. */
async function carregarHistoricoDoEstudo(Q, reg, opcoes) {
  /* leva 15 auditoria (P2-1): `reler` é a releitura de um estudo que JÁ está na tela (o celular volta ao app e o turno
     acabou enquanto ele estava fora). Não mostra o "Trazendo…", não trava o envio e só troca o que está na tela se a
     leitura trouxe a conversa: leitura vazia ou com erro deixa o texto como estava. */
  const reler = !!(opcoes && opcoes.reler);
  const revisao = Q.revisaoConversa || 0;
  if (!reler) {
    Q.carregandoHistorico = true;
    note(Q, 'Trazendo a conversa de volta…');
  }
  const parte = { engine: Q.engine, id: reg.sessao, file: '', cwd: Q.cwd };
  try {
    if (!reler && typeof somarTempoDoHistorico === 'function') somarTempoDoHistorico(Q, [parte]);
    const lidas = await lerPartes([parte]);
    if (!painelAindaAtual(Q, revisao)) return;
    if (reler) {
      if (Q.busy || lidas.some((x) => !x || x.erro) || !lidas.some((x) => x && Array.isArray(x.msgs) && x.msgs.length)) return;
      Q.hist.length = 0; Q.blocks.clear(); Q.tools.clear(); Q.execEl = null; Q.rolagem = null;
      Q.chat.replaceChildren();
    }
    const aviso = $('.note', Q.chat); if (aviso) aviso.remove();
    const desenhou = desenharPartes(Q, soOEstudoNasPartes(lidas, reg));
    $$('.tool-st.run', Q.el).forEach((x) => { x.className = 'tool-st ok'; x.innerHTML = ico('check'); });
    if (desenhou) { clearEmpty(Q); note(Q, 'Daqui pra baixo é a conversa de agora.'); }
    scroll(Q, true);
  } catch (_) {
    if (!reler && painelAindaAtual(Q, revisao)) note(Q, 'Não consegui trazer o que já foi conversado. Pode continuar mesmo assim.', true);
  } finally {
    if (!reler && painelAindaAtual(Q, revisao)) Q.carregandoHistorico = false;
    if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);
  }
}

/* ---------------- apagar ---------------- */
async function apagarEstudoDoRegistro(reg) {
  if (!registroValido(reg) || !estudoApiOk() || typeof window.api.estudoApagar !== 'function') return false;
  const origem = origemDoRegistro(reg);
  /* auditoria R2 (3): os estudos nascidos de dentro deste (e os netos) saem junto: o main apaga os descendentes no registro
     (estudo.js, apagarEstudo) e aqui os vivos deles fecham, marcados como apagados (não regravam ao fechar) */
  const familia = [reg, ...descendentesNoCache(reg)];
  const nFilhos = familia.length - 1;
  if (!confirm('Apagar este estudo?' + (nFilhos ? '\n\nOs ' + (nFilhos === 1 ? '1 estudo nascido' : nFilhos + ' estudos nascidos') + ' de dentro dele também saem.' : '') + '\n\nA marca sai do texto e o estudo some da lista. A conversa dele continua guardada no disco da IA.')) return false;
  const vivos = familia.map((x) => estudoVivoDoRegistro(x.id)).filter(Boolean);   // leva 16: na frente ou atrás
  const vivo = estudoVivoDoRegistro(reg.id);
  for (const q of vivos) q.estudo.apagado = true;
  for (const q of vivos) await closePane(q.id, true);
  let r;
  try { r = await window.api.estudoApagar({ id: reg.id }); } catch (e) { r = { ok: false, erro: String((e && e.message) || e) }; }
  if (!r || !r.ok) {
    for (const q of vivos) q.estudo.apagado = false;
    if (origem) avisoTemp(origem, (r && r.erro) || 'Não consegui apagar o estudo.', true);
    return false;
  }
  await estudoRecarregarRegistros();
  if (origem && panes.get(origem.id) === origem) { marcasRecalcular(origem); avisoTemp(origem, 'Apaguei o estudo. A conversa dele continua guardada no disco da IA.'); }
  return true;
}

// auditoria R2 (3): os descendentes de um registro no cache da tela (o filho tem como origem a SESSÃO do estudo pai)
function descendentesNoCache(reg) {
  const fora = new Set([reg.id]), fila = [reg], achados = [];
  while (fila.length) {
    const pai = fila.shift();
    if (!pai.sessao) continue;
    for (const e of estudoRegistros) {
      if (fora.has(e.id) || !e.origem || e.origem.sessao !== pai.sessao || e.origem.engine !== pai.engine) continue;
      fora.add(e.id); achados.push(e); fila.push(e);
    }
  }
  return achados;
}

/* ---------------- o sinal dos estudos de trás (auditoria R2, 5) ----------------
   Um estudo que foi para trás e continua trabalhando, ou que terminou lá atrás (P.nova), não aparecia em lugar nenhum.
   Agora o "Estudos (n)" do chat raiz ganha um pontinho parado (sem animação: leva das animações): cheio = resposta nova,
   anel = respondendo. No menu, o estudo diz "respondendo…" ou "resposta nova" no lugar da data. Abrir o estudo apaga o
   "nova" (o setFocus faz isso), e o sinal se refaz. */
function estadoDeTras(Q) {
  if (!Q || !Q.estudo || panes.get(Q.id) !== Q) return '';
  if (typeof estudoVisivel === 'function' && estudoVisivel(Q)) return '';
  if (Q.busy || (typeof agTrabalhando === 'function' && agTrabalhando(Q))) return 'trabalhando';
  return Q.nova ? 'nova' : '';
}
function pintarSinalDosEstudos(P) {
  if (!P || P.estudo || !P.el || panes.get(P.id) !== P) return;
  const bt = P.el.querySelector('.hd-dir .p-estudos');
  if (!bt) return;
  const deTras = [...panes.values()].filter((q) => q.estudo && (q.estudo.raizId || q.estudo.origemId) === P.id).map(estadoDeTras);
  const trabalhando = deTras.filter((x) => x === 'trabalhando').length, novas = deTras.filter((x) => x === 'nova').length;
  let sinal = bt.querySelector('.pes-sinal');
  if (!sinal) { sinal = document.createElement('span'); sinal.className = 'pes-sinal'; sinal.setAttribute('aria-hidden', 'true'); bt.appendChild(sinal); }
  const estado = novas ? 'nova' : trabalhando ? 'trabalhando' : '';
  sinal.hidden = !estado;
  bt.dataset.sinal = estado;
  const n = $('.pes-n', bt) ? $('.pes-n', bt).textContent.replace(/[()]/g, '') : '';
  const extra = [trabalhando ? trabalhando + ' respondendo' : '', novas ? novas + (novas === 1 ? ' resposta nova' : ' respostas novas') : ''].filter(Boolean).join(', ');
  bt.title = 'Estudos deste chat: ' + n + (extra ? ' · ' + extra : '');
  bt.setAttribute('aria-label', bt.title);
}

/* ---------------- o botão "Estudos (n)" do chat de origem ---------------- */
function quandoDoEstudo(ms) {
  if (!ms) return '';
  const d = new Date(ms), hoje = new Date();
  const dois = (n) => String(n).padStart(2, '0');
  const hora = dois(d.getHours()) + ':' + dois(d.getMinutes());
  const dia = (x) => x.getFullYear() * 400 + x.getMonth() * 31 + x.getDate();
  const ontem = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 1);
  if (dia(d) === dia(hoje)) return 'hoje às ' + hora;
  if (dia(d) === dia(ontem)) return 'ontem às ' + hora;
  return dois(d.getDate()) + '/' + dois(d.getMonth() + 1) + ' às ' + hora;
}
function nomeDoEstudoNoMenu(r) {
  const t = String(r.titulo || '').replace(/^Estudo:\s*/, '').trim() || estudoEspacos((r.trechos[0] && r.trechos[0].quote) || '') || 'Estudo';
  return curtoDoEstudo(t, 70);
}
function pintarBotaoEstudos(P, regs) {
  if (!P || !P.el || P.estudo) return;
  const lista = regs || registrosDoPane(P);
  const hd = P.el.querySelector('.hd-dir');
  if (!hd) return;
  let bt = hd.querySelector('.p-estudos');
  if (!lista.length) { if (bt) bt.hidden = true; return; }
  if (!bt) {
    bt = document.createElement('button');
    bt.type = 'button'; bt.className = 'p-estudos';
    bt.innerHTML = '<span class="pes-ic" aria-hidden="true">' + ico('book') + '</span><span class="pes-nome">Estudos </span><span class="pes-n"></span>';
    bt.addEventListener('click', (e) => { e.stopPropagation(); abrirMenuDeEstudos(P, bt); });
    hd.insertBefore(bt, hd.firstChild);
  }
  bt.hidden = false;
  $('.pes-n', bt).textContent = '(' + lista.length + ')';
  bt.title = 'Estudos deste chat: ' + lista.length;
  bt.setAttribute('aria-label', 'Estudos deste chat: ' + lista.length);
  pintarSinalDosEstudos(P);   // auditoria R2 (5)
}
function abrirMenuDeEstudos(P, botao) {
  const regs = registrosDoPane(P);
  const m = novoMenu(P, botao);
  m.style.width = '320px';   // os títulos dos estudos são frases: 220 cortava quase tudo
  m.appendChild(tituloPopup('Estudos deste chat', 'Cada estudo é uma conversa guardada sobre um trecho. A marca no texto abre o mesmo estudo.'));
  if (!regs.length) { m.appendChild(subPopup('Nenhum estudo guardado neste chat.')); return; }
  for (const r of regs) {
    // auditoria R2 (5): o estudo vivo de trás diz o estado no lugar da data
    const est = estadoDeTras(estudoVivoDoRegistro(r.id));
    const desc = est === 'trabalhando' ? 'respondendo…' : est === 'nova' ? 'resposta nova' : quandoDoEstudo(r.usadoEm);
    const it = elItem({ nome: nomeDoEstudoNoMenu(r), desc }, () => reabrirEstudo(r));
    if (est) it.dataset.estadoEstudo = est;
    it.dataset.estudo = r.id;
    const ap = document.createElement('button');
    ap.type = 'button'; ap.className = 'mi-apagar';
    ap.title = 'Apagar estudo'; ap.setAttribute('aria-label', 'Apagar estudo');
    ap.innerHTML = ico('trash');
    ap.addEventListener('click', (e) => { e.stopPropagation(); fecharMenus(); apagarEstudoDoRegistro(r); });
    it.appendChild(ap);
    m.appendChild(it);
  }
}

/* ---------------- o botão "Revisar" do cabeçalho do pop-up ---------------- */
/* Abre o painel de cartões da T5 (abrirRevisaoCartoes), mostra quantos vencem hoje (só quando há) e
   se repinta quando o baralho muda (aoMudarBaralho). Some com o baralho vazio. */
function montarRevisarDoEstudo(Q, pop) {
  if (!Q || !Q.estudo || !pop || typeof abrirRevisaoCartoes !== 'function' || typeof contarCartoesVencidos !== 'function' || typeof aoMudarBaralho !== 'function') return;
  const top = $('.ep-top', pop);
  if (!top || $('.ep-revisar', top)) return;
  const bt = document.createElement('button');
  bt.type = 'button'; bt.className = 'ep-revisar'; bt.hidden = true;
  bt.innerHTML = '<span class="ep-rev-t">Revisar</span><span class="ep-rev-n" hidden></span>';
  bt.addEventListener('click', () => abrirRevisaoCartoes());
  top.insertBefore(bt, $('.ep-caderno', top) || $('.ep-min', top));
  const pintar = (info) => {
    if (!bt.isConnected) return;
    const total = info && Number(info.total) > 0 ? Number(info.total) : 0;
    const venc = info && Number(info.vencidos) > 0 ? Number(info.vencidos) : 0;
    bt.hidden = !total;
    const n = $('.ep-rev-n', bt);
    n.hidden = !venc; n.textContent = venc ? ' · ' + venc : '';
    bt.title = venc ? 'Revisar os cartões: ' + venc + (venc === 1 ? ' vence hoje' : ' vencem hoje') : 'Revisar os cartões do baralho';
    bt.setAttribute('aria-label', venc ? 'Revisar cartões, ' + venc + ' para hoje' : 'Revisar cartões');
  };
  Q.desligarBaralho = aoMudarBaralho(pintar);
  // a contagem já relê o baralho e põe o total em estudosLateral (estudo-revisar.js)
  Promise.resolve(contarCartoesVencidos()).then(() => { if (typeof estudosLateral === 'object' && estudosLateral) pintar(estudosLateral); }).catch(() => {});
}
