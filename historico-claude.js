/* 22/12: ao fechar e abrir o Cockpit, a conversa voltava só com os textos: o pensamento, os comandos, o tempo de cada
   um e a linha do fim da resposta sumiam. Aqui a conversa gravada pelo Claude (.jsonl) volta a ser a mesma sequência
   que a tela mostrou ao vivo. É UM leitor só: o do disco deste Mac, o da VPS e o do time passam por aqui.

   O que viaja para a tela é leve: o grupo de comandos leva a conta, o tempo e os números (ids) dos passos. O conteúdo
   de cada um (comando, saída, diferença do arquivo, print) só é lido quando a pessoa abre (ver `detalhe`).
   Arquivo puro, sem Electron: o main.js entrega as funções de texto dele em `dep`. */
'use strict';

const HORA = (s) => Date.parse(s || '') || 0;
const LATENCIA_MS = 1900;      // do pedido até o 1º pensamento chegar: a tela conta só o pensamento, o arquivo tem a hora do fim
const MAX_PENSAR = 40000;
const MAX_SAIDA = 20000;       // o mesmo corte do passo ao vivo
const PRINTS_DO_TURNO = 40;    // idem
// o turno não acabou: o próprio Claude Code pediu para ele seguir
const SEGUE_O_TURNO = /^\s*(?:Stop hook feedback|\[?Your (?:previous )?response)/i;
const INTERROMPIDO = /^\s*\[Request interrupted/;
const blocos = (c) => (Array.isArray(c) ? c.filter((x) => x && typeof x === 'object') : typeof c === 'string' ? [{ type: 'text', text: c }] : []);
const textoDe = (c) => blocos(c).filter((x) => x.type === 'text').map((x) => x.text || '').join('\n');

function arquivoDaEdicao(nome, inp) {
  const arq = inp && (inp.file_path || inp.notebook_path);
  if (!arq) return '';
  if ((nome === 'Edit' || nome === 'NotebookEdit') && typeof inp.old_string === 'string') return String(arq);
  if (nome === 'MultiEdit' && Array.isArray(inp.edits)) return String(arq);
  return nome === 'Write' && typeof inp.content === 'string' ? String(arq) : '';
}
// <task-notification>: como cada agente (ou workflow) terminou. Podem vir vários na mesma fala
function dadosDosAvisos(texto) {
  return String(texto || '').split('<task-notification>').slice(1).map((t) => {
    const pega = (tag) => (t.match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>')) || [])[1] || '', n = (tag) => Number(pega(tag)) || 0;
    const uso = t.includes('<usage>') ? { total_tokens: n('subagent_tokens') || n('total_tokens'), tool_uses: n('tool_uses'), duration_ms: n('duration_ms') } : null;
    return { id: pega('task-id').trim(), estado: pega('status').trim() || 'completed', resumo: pega('summary').trim().slice(0, 300), uso };
  }).filter((a) => a.id);
}

// o que a última chamada mandou e recebeu (a mesma conta do main.js ao vivo)
const tamanho = (u) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);

/* dep.falas(texto, hora)   → os balões da fala dele (vazio = texto técnico, não é fala)
   dep.imagens(conteudo)     → as imagens que cabem na tela
   dep.erroDeConta(lista, d) → true quando a fala era erro de conta e virou cartão
   ajudante: o arquivo é o de um agente: dali só saem os passos e os agentes que ele chamou */
function criarLeitor(dep, { ajudante = false } = {}) {
  const itens = [], passos = new Map(), onde = new Map(), agentes = new Map();
  let lista = null, contexto = 0;   // a última lista de tarefas e o tamanho da conversa agora
  let turno = null, fim = null, gatilho = 0, antes = 0, pedido = 0, msgAnterior = '';

  const abrir = (em) => { if (!turno) turno = { ini: gatilho || em, parado: 0 }; };
  // o fim só vale quando se sabe que ele não continuou: entra no lugar onde a resposta acabou
  const confirmar = () => {
    if (fim && turno) itens.splice(fim.i, 0, { role: 'fim', em: fim.em, parou: fim.parou, levou: Math.max(0, fim.em - turno.ini - turno.parado) });
    if (fim) turno = null;
    fim = null;
  };
  const acabaram = (texto, em) => { for (const a of dadosDosAvisos(texto)) { const g = agentes.get(a.id); if (g) g.fim = { ...a, em }; } };

  function resultado(d, x, em, ref) {
    const p = passos.get(x.tool_use_id);
    if (!p) return;
    const r = d.toolUseResult && typeof d.toolUseResult === 'object' ? d.toolUseResult : {};
    p.ate = em; p.erro = !!x.is_error;
    p.prints = dep.imagens(x.content).length;   // só as que dá para mostrar
    const o = onde.get(p.id); if (o) o.r = ref;
    if (p.escondido) {
      if (turno) turno.parado += Math.max(0, em - p.em);   // esperando ele responder não é trabalho
      if (p.perguntas) Object.assign(p.perguntas, { aberta: false, respostas: r.answers || null });
      else if (p.plano) p.plano.rotulo = x.is_error ? 'Ajustando o plano' : 'Liberado para executar';
    }
    if (p.agente && (r.agentId || r.taskId)) {
      const g = p.agente, uso = r.totalDurationMs ? { total_tokens: r.totalTokens || 0, tool_uses: r.totalToolUseCount || 0, duration_ms: r.totalDurationMs } : null;
      g.id = String(r.agentId || r.taskId);
      if (r.runId) { g.rodada = String(r.runId); g.workflow = String(r.workflowName || ''); g.classe = 'local_workflow'; g.desc = String(r.summary || g.desc); }
      if (uso) g.fim = { estado: r.status === 'completed' ? 'completed' : 'failed', resumo: '', uso, em };
      agentes.set(g.id, g);
    }
  }

  function doAssistente(d, em, ref) {
    const c = blocos(d.message.content), sintetica = d.isApiErrorMessage || d.message.model === '<synthetic>';
    // ao retomar uma resposta cortada o Claude Code grava esta fala sozinho: ninguém a viu, e o tempo parado não é trabalho
    if (sintetica && /^\s*No response requested\.?\s*$/.test(textoDe(d.message.content))) { if (!fim) turno = null; return; }
    fim = null; abrir(em);
    if (!ajudante) {
      if (sintetica && dep.erroDeConta && dep.erroDeConta(itens, d)) { const u = itens[itens.length - 1]; if (!u.em) u.em = em; fechaSePreciso(d, em); return; }
      // veio resposta de verdade depois: o erro de conta de antes já passou
      if (!sintetica && c.some((x) => x.type === 'tool_use' || (x.type === 'text' && String(x.text || '').trim())))
        for (let i = itens.length - 1; i >= 0; i--) if (itens[i].role === 'conta') itens.splice(i, 1);
    }
    if (!ajudante && !sintetica && d.message.usage) contexto = tamanho(d.message.usage) || contexto;
    c.forEach((x, i) => {
      if (x.type === 'text') { if (!ajudante && String(x.text || '').trim()) itens.push({ role: 'bot', text: x.text, ts: d.timestamp, em }); return; }
      if (x.type === 'thinking') {
        if (ajudante) return;
        const nova = d.message.id !== msgAnterior || !msgAnterior;
        const id = 'p:' + (d.uuid || em) + ':' + i, tem = !!String(x.thinking || '').trim();
        itens.push({ role: 'think', em, id, tem, ms: antes ? Math.max(0, em - (nova ? Math.max(antes, pedido) + LATENCIA_MS : antes)) : 0 });
        if (tem) onde.set(id, { u: ref, i });
        return;
      }
      if (x.type !== 'tool_use' || !x.id) return;
      const p = { role: 'passo', em, id: x.id, nome: x.name, ate: 0, erro: false, prints: 0, arquivo: arquivoDaEdicao(x.name, x.input) };
      passos.set(x.id, p); onde.set(x.id, { u: ref, i });
      if (x.name === 'AskUserQuestion' || x.name === 'ExitPlanMode') {   // têm tela própria: nunca viram passo
        p.escondido = true;
        const inp = x.input || {};
        if (!ajudante && x.name === 'ExitPlanMode' && inp.plan) itens.push(p.plano = { role: 'plano', em, texto: String(inp.plan), rotulo: '' });
        if (!ajudante && Array.isArray(inp.questions)) itens.push(p.perguntas = { role: 'respostas', em, aberta: true, respostas: null, perguntas: inp.questions.map((q) => ({ header: q.header, question: q.question })) });
        return;
      }
      if (x.name === 'PushNotification' && !ajudante) {
        const texto = [x.input && x.input.title, x.input && x.input.message].filter(Boolean).join(': ').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (texto) itens.push({ role: 'aviso', em, texto });
      }
      itens.push(p);
      if (x.name === 'TodoWrite' && !ajudante && x.input && Array.isArray(x.input.todos)) {   // só a última vale: é a faixa do plano
        if (lista) itens.splice(itens.indexOf(lista), 1);
        itens.push(lista = { role: 'tarefas', em, itens: x.input.todos });
      }
      if (x.name === 'Agent' || x.name === 'Task' || x.name === 'Workflow') {
        const inp = x.input || {};
        itens.push(p.agente = { role: 'agente', em, id: '', toolId: x.id, classe: 'local_agent', desc: String(inp.description || inp.name || ''), tipo: String(inp.subagent_type || ''), prompt: String(inp.prompt || '').slice(0, 400), fim: null });
      }
    });
    msgAnterior = d.message.id || '';
    fechaSePreciso(d, em);
  }
  function fechaSePreciso(d, em) {
    const s = d.message.stop_reason;
    if (!ajudante && s && s !== 'tool_use' && s !== 'pause_turn') fim = { em, i: itens.length };
  }

  function daPessoa(d, em, ref, meio) {
    const c = d.message.content, texto = textoDe(c), res = blocos(c).filter((x) => x.type === 'tool_result');
    for (const x of res) resultado(d, x, em, ref);
    acabaram(texto, em);
    if (ajudante || (!texto && res.length)) return;
    if (INTERROMPIDO.test(texto) && turno) { fim = { em, i: itens.length, parou: true }; confirmar(); }   // ele apertou Parar: acabou aqui
    const falas = texto ? dep.falas(texto, d.timestamp) : [];
    if (falas.length && meio && turno && !fim) { for (const f of falas) itens.push({ ...f, em, meio: true }); return; }
    confirmar(); gatilho = em;   // fala nova, ou recado do próprio sistema (agente que terminou): começa outra resposta
    if (falas.length) turno = null;
    for (const f of falas) itens.push({ ...f, em });
  }

  function linha(d, ref) {
    if (!d || typeof d !== 'object') return;
    if (d.type === 'api-request') { pedido = HORA(d.timestamp); return; }
    const em = HORA(d.timestamp) || antes, a = d.type === 'attachment' && d.attachment;
    if (a && a.type === 'queued_command') {
      const texto = textoDe(a.prompt);
      if (a.commandMode === 'task-notification') { if (fim) { confirmar(); gatilho = em; } acabaram(texto, em); }
      else if (!a.isMeta && !a.origin && a.commandMode === 'prompt') daPessoa({ ...d, message: { content: a.prompt } }, em, ref, true);
      else if (fim) { confirmar(); gatilho = em; }
    } else if (d.isMeta) {
      if (d.type === 'user' && !SEGUE_O_TURNO.test(textoDe(d.message && d.message.content))) {
        if (fim) confirmar();
        if (!turno) gatilho = em;
      }
    } else if (d.isCompactSummary) { confirmar(); contexto = 0; if (!ajudante) itens.push({ role: 'compactou', em }); }
    else if (d.type === 'user' && d.message) daPessoa(d, em, ref, false);
    else if (d.type === 'assistant' && d.message) doAssistente(d, em, ref);
    if (HORA(d.timestamp) && (d.type === 'user' || d.type === 'assistant' || d.type === 'attachment')) antes = em;
  }
  return { linha, itens, onde, fechar() {
    confirmar();
    if (lista && turno) lista.parou = true;   // a resposta não chegou ao fim
    if (contexto) itens.push({ role: 'contexto', em: antes, total: contexto });
    return itens;
  } };
}

/* As linhas em ordem de hora com o que veio de fora (os comandos dos agentes, o caderno): cada um entra antes do
   primeiro item mais novo do que ele. O que já estava na conversa não troca de lugar. */
function encaixar(itens, extras) {
  if (!extras.length) return itens;
  const fila = extras.slice().sort((a, b) => a.em - b.em), saida = [];
  let i = 0;
  for (const it of itens) {
    while (i < fila.length && it.em && fila[i].em < it.em) saida.push(fila[i++]);
    saida.push(it);
  }
  while (i < fila.length) saida.push(fila[i++]);
  return saida;
}

/* O caderno (registros.js) tem o que a tela mediu e o arquivo do Claude não guarda: quanto cada pensamento durou,
   o "Levou" exato e a página fotografada. Conversa de antes dele fica com a conta feita pelas horas do arquivo. */
function comCaderno(itens, caderno) {
  const saiu = new Set(caderno.filter((x) => x.k === 'print-saiu').map((x) => x.id)), extras = [];
  for (const x of caderno) {
    if (x.k === 'print' && !saiu.has(x.id)) extras.push({ role: 'print-pagina', em: x.em, id: x.id, alvo: x.alvo, r: x.r });
    else if (x.k === 'linha') extras.push({ role: 'linha', em: x.em, texto: x.texto });
  }
  for (const t of caderno.filter((x) => x.k === 'turno')) {
    const ini = t.em - t.dur;
    // a resposta que acabou nesse turno: a última antes da hora em que a tela fechou a linha
    let f = null;
    for (const it of itens) { if (it.em > t.em + 1500) break; if (it.role === 'fim' && it.em >= ini) f = it; }
    if (!f || f.medido || t.dur < f.levou - 5000) continue;   // a tela abriu no meio desta resposta: o tempo inteiro é o do arquivo
    Object.assign(f, { medido: true, levou: t.levou, quando: t.em, detalhe: t.detalhe || '' });
    const blocosDoTurno = (t.pensou || []).map(([em, ms]) => ({ em, ms, usado: false }));
    if (!blocosDoTurno.length) continue;
    for (const it of itens) {
      if (it.role !== 'think' || it.em < ini || it.em > t.em) continue;
      let b = null; for (const x of blocosDoTurno) if (x.em <= it.em + 500) b = x;
      if (b) { it.ms = b.usado ? 0 : b.ms; b.usado = true; }   // sem par (a tela abriu no meio): fica a conta do arquivo
    }
  }
  // o tamanho da memória do modelo só a tela sabia
  const c = itens.find((x) => x.role === 'contexto'), j = caderno.filter((x) => x.k === 'turno' && x.janela).pop();
  if (c && j && !c.janela) c.janela = j.janela;
  return encaixar(itens, extras);
}

const DO_CARTAO = ['type', 'index', 'title', 'label', 'phaseTitle', 'phaseIndex', 'state', 'lastToolName', 'tokens', 'toolCalls', 'durationMs', 'agentId'];
const soODoCartao = (x, acabou) => ({ ...Object.fromEntries(DO_CARTAO.filter((k) => x[k] != null).map((k) => [k, x[k]])),
  ...(acabou && /^(start|progress)$/.test(x.state) ? { state: 'espera' } : {}), promptPreview: String(x.promptPreview || '').slice(0, 300) });

/* Itens soltos → o que a tela desenha. Comandos seguidos viram um grupo; o fim da resposta leva os arquivos e os
   prints dela. `workflow(rodada)` lê o time de um workflow, que mora num arquivo à parte. */
function montar(itens, { conversa = '', workflow = () => null, vivo = false, inline = null } = {}) {
  const msgs = [];
  let grupo = null, edits = [], prints = [], nPrints = 0, arquivos = new Set();
  const zerar = () => { edits = []; prints = []; nPrints = 0; arquivos = new Set(); };
  for (const it of itens) {
    const { em, meio, ...m } = it;
    if (it.role === 'passo') {
      if (it.escondido) continue;
      if (!grupo) msgs.push(grupo = { role: 'passos', c: conversa, n: 0, erros: 0, de: em, ate: em, ids: [] });
      grupo.n++; if (it.erro) grupo.erros++;
      grupo.ate = Math.max(grupo.ate, em, it.ate || 0);
      if (inline) (grupo.dados = grupo.dados || []).push(inline(it.id)); else grupo.ids.push(it.id);
      if (it.arquivo) { arquivos.add(it.arquivo); edits.push(it.id); }
      if (it.prints && nPrints < PRINTS_DO_TURNO) { nPrints = Math.min(PRINTS_DO_TURNO, nPrints + it.prints); prints.push(it.id); }
      continue;
    }
    if (it.role === 'agente') {
      if (!it.id) continue;
      const w = it.rodada ? workflow(it.rodada) : null;
      const evs = [{ ev: 'inicio', id: it.id, toolId: it.toolId, desc: it.desc, tipo: it.tipo, classe: it.classe, workflow: it.workflow || '', prompt: it.prompt, em }];
      const f = it.fim || (w && w.status && w.status !== 'running' ? { estado: w.status, em: em + (w.durationMs || 0) } : null);
      if (w && Array.isArray(w.workflowProgress)) evs.push({ ev: 'andamento', id: it.id, fluxo: w.workflowProgress.map((x) => soODoCartao(x, f || !vivo)), em });
      if (f) evs.push({ ev: 'fim', id: it.id, estado: f.estado, resumo: f.resumo || '', uso: f.uso || null, em: f.em });
      else if (!vivo) evs.push({ ev: 'fim', id: it.id, estado: 'killed', em });   // o Cockpit fechou com ele rodando
      for (const e of evs) msgs.push({ role: 'agentes', voltou: true, ...e });
      grupo = null;
      continue;
    }
    // pergunta ou plano ainda esperando ele: com o Claude vivo a janelinha volta sozinha. Pergunta que ele pulou não deixa nada
    if (it.role === 'plano' && !it.rotulo && vivo) continue;
    if (it.role === 'respostas') {
      if (it.aberta ? vivo : !it.respostas) continue;
      grupo = null;
      msgs.push({ role: 'respostas', perguntas: it.respostas ? it.perguntas : it.perguntas.map((q) => ({ question: q.question })), respostas: it.respostas || {} });
      continue;
    }
    if (it.role === 'tarefas') { msgs.push({ role: 'tarefas', itens: it.itens, parou: !!it.parou && !vivo }); continue; }   // mora fora da conversa: não separa os comandos
    grupo = null;
    if (it.role === 'fim') {
      msgs.push({ role: 'fim', c: conversa, ts: it.quando || em, levou: it.levou, detalhe: it.detalhe || '', parou: !!it.parou,
        arquivos: arquivos.size, edits: inline ? edits.map(inline) : edits, prints: inline ? 0 : nPrints, comPrint: inline ? [] : prints });   // da VPS as imagens não vêm
      zerar();
      continue;
    }
    if (it.role === 'think') m.c = conversa;
    if (it.role === 'user') { if (meio) m.meio = true; else zerar(); }
    msgs.push(m);
  }
  return msgs;
}

/* O conteúdo de um passo, do registro do pedido (u) e do resultado (r). O `imagens(content)` é o do main.js. */
function detalhe(id, u, r, dep, soPrints) {
  const x = u && u.message && blocos(u.message.content).find((b) => b.id === id);
  if (!x) return null;
  const res = r && r.message && blocos(r.message.content).find((b) => b.type === 'tool_result' && b.tool_use_id === id);
  const prints = res ? dep.imagens(res.content) : [];
  if (soPrints) return prints;
  const tr = (r && r.toolUseResult && typeof r.toolUseResult === 'object' && r.toolUseResult) || {};
  let saida = res ? (typeof res.content === 'string' ? res.content : textoDe(res.content)) : '';
  if (prints.descartadas) saida = (saida ? saida + '\n' : '') + '(' + (prints.descartadas === 1 ? '1 imagem' : prints.descartadas + ' imagens') + ' grande(s) demais para mostrar)';
  saida = saida.trim();
  let edicao = null;
  if (arquivoDaEdicao(x.name, x.input)) {
    // o "antes" de um Write é o que o arquivo tinha NAQUELA hora, gravado junto do resultado. Às vezes não vem (agente,
    // arquivo grande): aí não dá para desfazer, porque o arquivo ficaria vazio
    const antes = typeof tr.originalFile === 'string' ? tr.originalFile : null, criou = tr.type === 'create';
    edicao = x.name === 'Write'
      ? { arquivo: x.input.file_path, novo: criou, partes: [{ antes: dep.corta(antes || ''), depois: dep.corta(x.input.content), ...(antes == null && !criou ? { semVolta: true } : {}) }] }
      : dep.edicao(x.name, x.input);
  }
  return {
    id, name: x.name, arg: dep.argumento(x.name, x.input), edicao,
    tarefas: x.name === 'TodoWrite' && x.input ? x.input.todos : null,
    output: saida.length > MAX_SAIDA ? saida.slice(0, MAX_SAIDA) + '\n… (cortado)' : saida,
    error: !!(res && res.is_error), prints: prints.length,
  };
}
const pensamento = (d, i) => String((((d && d.message && d.message.content) || [])[i] || {}).thinking || '').slice(-MAX_PENSAR);

module.exports = { criarLeitor, encaixar, comCaderno, montar, detalhe, pensamento, arquivoDaEdicao, dadosDosAvisos };
