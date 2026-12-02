'use strict';

/* ================= leva 10 (A2): modelo reserva =================
   Quando o modelo escolhido está sobrecarregado ou indisponível, o chat segue num modelo
   reserva da MESMA IA em vez de parar. Só conta e texto aqui: nada de disco, tela ou motor.
   Quem usa:
     - main.js, no Claude: passa --fallback-model ao CLI (o próprio CLI troca na hora e volta ao
       principal no começo de cada mensagem) e traduz o aviso "model_fallback" do stream;
     - main.js, no Codex: o app-server não tem reserva, então o Cockpit detecta o erro e reenvia
       a MESMA mensagem com o reserva (sem bolha nova na tela). O turno seguinte já leva o
       modelo principal de novo (turnSettings manda o modelo em todo turn/start).
   NÃO é limite de uso (fluxo do quedas.js/esperarLimite) nem conta deslogada: esses dois ficam
   de fora da detecção de propósito, e os testes conferem.
   Amostras reais das mensagens (CLI do Claude 2.1.300 e codex-cli 0.162.1, lidas do binário):
     Claude: "API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually
             temporary. Try again in a moment." / "Opus is experiencing high load, please use
             /model to switch to Sonnet" / "There's an issue with the selected model (x). It may
             not exist or you may not have access to it." (error: model_not_found) /
             system model_fallback: "Switched to Sonnet 5.5 due to high demand for Opus 5.5".
     Codex:  codexErrorInfo "serverOverloaded" + "Selected model is at capacity. Please try a
             different model." / "Unknown model `x`" / HTTP 529 ou 503 em
             responseTooManyFailedAttempts. */

const FAMILIAS = ['opus', 'fable', 'sonnet', 'haiku'];
// Opus cai no Sonnet (o próprio CLI sugere isso); o Fable cai no Opus; Sonnet e Haiku trocam
// entre si para cima/baixo sem perder a família de trabalho do dia a dia.
const RESERVA_FAMILIA = { opus: 'sonnet', fable: 'opus', sonnet: 'opus', haiku: 'sonnet' };

const familiaClaude = (id) => (String(id || '').toLowerCase().match(/(opus|fable|sonnet|haiku)/) || [])[1] || '';
const semJanela = (id) => String(id || '').replace(/\[[^\]]*\]$/, '');
const listaDe = (catalogo, motor) => {
  const c = catalogo && catalogo.modelos ? catalogo.modelos : catalogo;
  const l = c && Array.isArray(c[motor]) ? c[motor] : [];
  return l.map(m => (typeof m === 'string' ? { id: m } : m)).filter(m => m && typeof m.id === 'string' && m.id);
};

/* Claude: o reserva é o modelo da família de reserva no catálogo (sem a janela [1m], que nem
   todo modelo tem). Sem catálogo, o apelido da família ("sonnet"), que o CLI aceita.
   Devolve '' quando não há modelo principal explícito: sem --model o CLI usa o padrão dele, e
   reserva igual ao principal é justamente o que não pode. */
function reservaClaude(modelo, catalogo) {
  const fam = familiaClaude(modelo);
  const alvo = RESERVA_FAMILIA[fam];
  if (!alvo) return '';
  const doCatalogo = listaDe(catalogo, 'claude').find(m => familiaClaude(m.id) === alvo && !/\[/.test(m.id));
  const id = doCatalogo ? doCatalogo.id : alvo;
  return semJanela(id) === semJanela(modelo) ? '' : id;
}

/* ---------- leva 12 (3): até 3 reservas em fila ----------
   O CLI do Claude 2.1.303 aceita lista no --fallback-model ("Accepts a comma-separated list to
   try each in order. Re-tries the primary at the start of each user turn"; o fallbackModel do
   settings também leva "up to three"). A fila sai de dois lugares:
     - a lista que ele escolheu nos Ajustes: cfg.modelosReserva (até 3, em ordem). O
       cfg.modeloReserva continua sendo o liga/desliga (false = desligado); se alguém tiver
       gravado ali um nome (string) ou uma lista, vale como a lista (string vira lista de 1);
     - sem lista: a fila automática da família (Opus → Sonnet → Haiku; Fable → Opus → Sonnet...).
   Da lista, cada IA pega só os modelos dela: o Claude, os nomes com família do Claude; o Codex,
   o resto (e no Codex só o 1º vale, porque o reenvio é uma tentativa por mensagem). */
const MAX_RESERVAS = 3;
const RESERVA_CADEIA = { opus: ['sonnet', 'haiku'], fable: ['opus', 'sonnet'], sonnet: ['opus', 'haiku'], haiku: ['sonnet', 'opus'] };
const RE_ID_MODELO = /^[A-Za-z0-9][A-Za-z0-9._:\-\[\]\/]{0,79}$/;
function listaDoAjuste(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  let bruta = Array.isArray(c.modelosReserva) ? c.modelosReserva : null;
  if (!bruta || !bruta.length) {
    if (typeof c.modeloReserva === 'string') bruta = [c.modeloReserva];
    else if (Array.isArray(c.modeloReserva)) bruta = c.modeloReserva;
  }
  const out = [];
  for (const x of bruta || []) {
    const id = typeof x === 'string' ? x.trim() : '';
    if (id && RE_ID_MODELO.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= MAX_RESERVAS) break;
  }
  return out;
}
const ehDoClaude = (id) => !!familiaClaude(id);
/* A fila do Claude para o --fallback-model (vazia = não passa a opção). Nunca repete o principal
   (nem a mesma família sem a janela [1m]) e nunca leva modelo de outra IA. */
function cadeiaClaude(modelo, catalogo, cfg) {
  if (!familiaClaude(modelo)) return [];
  const doAjuste = listaDoAjuste(cfg).filter(ehDoClaude);
  let ids;
  if (doAjuste.length) ids = doAjuste;
  else {
    const doCatalogo = listaDe(catalogo, 'claude').filter((m) => !/\[/.test(m.id));
    ids = (RESERVA_CADEIA[familiaClaude(modelo)] || []).map((fam) => {
      const m = doCatalogo.find((x) => familiaClaude(x.id) === fam);
      return m ? m.id : fam;
    });
  }
  const out = [];
  for (const id of ids) {
    if (semJanela(id) === semJanela(modelo) || out.some((o) => semJanela(o) === semJanela(id))) continue;
    out.push(id);
    if (out.length >= MAX_RESERVAS) break;
  }
  return out;
}

/* Codex: o próximo modelo da lista do catálogo (a ordem é a da conta). O último volta para o
   primeiro diferente dele. Modelo fora do catálogo: o primeiro da lista. Leva 12 (3): se a lista
   dos Ajustes tem modelo do Codex, vale o primeiro dela diferente do principal. */
function reservaCodex(modelo, catalogo, cfg) {
  const escolhido = listaDoAjuste(cfg).filter((id) => !ehDoClaude(id)).find((id) => id !== modelo);
  if (modelo && escolhido) return escolhido;
  const lista = listaDe(catalogo, 'codex');
  if (!modelo || lista.length < 2) return '';
  const i = lista.findIndex(m => m.id === modelo);
  const prox = i < 0 ? lista[0] : (lista[i + 1] || lista.find(m => m.id !== modelo));
  return prox && prox.id !== modelo ? prox.id : '';
}

/* O esforço do principal pode não existir no reserva (ex.: "ultra"): aí vai o padrão dele. */
function esforcoNoReserva(esforco, reserva, catalogo, motor = 'codex') {
  const m = listaDe(catalogo, motor).find(x => x.id === reserva);
  if (!m || !Array.isArray(m.efforts) || !m.efforts.length) return esforco || '';
  const ids = m.efforts.map(e => (typeof e === 'string' ? e : e && e.id)).filter(Boolean);
  return ids.includes(esforco) ? esforco : (m.padraoEffort || ids[Math.min(1, ids.length - 1)] || '');
}

/* Nome curto para o aviso: no Claude a família ("Opus", "Sonnet"); no Codex o nome do catálogo. */
function nomeCurto(id, catalogo, motor) {
  if (motor === 'claude' || familiaClaude(id)) {
    const fam = familiaClaude(id);
    if (fam) return fam[0].toUpperCase() + fam.slice(1);
  }
  const m = listaDe(catalogo, motor || 'codex').find(x => x.id === id);
  return (m && m.nome) || String(id || 'O modelo');
}

/* ---------- o que NÃO é deste fluxo ----------
   Limite de uso tem fluxo próprio (cartão "volta sozinho às…"); login também. */
const RE_LIMITE = /usage ?limit|usageLimitExceeded|rateLimitExceeded|sessionBudgetExceeded|quota exceeded|you(?:'|’)ve (?:hit|reached) your|out of (?:usage )?credits|limit (?:reached|resets)|resets? (?:at|in)\b/i;
const RE_LOGIN = /unauthori[sz]ed|authentication|not logged in|please run \/login|log ?in again|revoked|sign in/i;
const RE_SOBRECARGA = /\b529\b|overloaded|at capacity|high (?:load|demand)|server ?overloaded|temporarily unavailable/i;
const RE_INDISPONIVEL = /unknown model|model_not_found|model[^.\n]{0,60}(?:does not exist|not found|not available|not supported|is not enabled)|issue with the selected model|may not exist or you may not have access/i;

/* Classifica o erro do Codex (texto ou { message, codexErrorInfo, additionalDetails }).
   Devolve 'sobrecarga', 'indisponivel' ou ''. */
function classificarErroCodex(erro) {
  if (!erro) return '';
  const info = typeof erro === 'object' ? erro.codexErrorInfo : null;
  const texto = typeof erro === 'string' ? erro
    : [erro.message, erro.additionalDetails, typeof info === 'string' ? info : JSON.stringify(info || '')].filter(Boolean).join(' ');
  if (RE_LIMITE.test(texto) || RE_LOGIN.test(texto)) return '';
  if (info === 'usageLimitExceeded' || info === 'rateLimitExceeded' || info === 'unauthorized'
    || info === 'contextWindowExceeded' || info === 'sessionBudgetExceeded') return '';
  if (info === 'serverOverloaded') return 'sobrecarga';
  if (info && typeof info === 'object') {
    const v = info.responseTooManyFailedAttempts || info.httpConnectionFailed || info.responseStreamConnectionFailed;
    const st = v && Number(v.httpStatusCode);
    if (st === 529 || st === 503) return 'sobrecarga';
    if (st === 404) return 'indisponivel';
  }
  if (RE_SOBRECARGA.test(texto)) return 'sobrecarga';
  if (RE_INDISPONIVEL.test(texto)) return 'indisponivel';
  return '';
}

/* O aviso "model_fallback" do CLI do Claude traz o gatilho: overloaded/server_error é
   sobrecarga; model_not_found/permission_denied/model_blocked é indisponível. */
function tipoDoGatilhoClaude(gatilho) {
  if (gatilho === 'overloaded' || gatilho === 'server_error') return 'sobrecarga';
  if (gatilho === 'model_not_found' || gatilho === 'permission_denied' || gatilho === 'model_blocked') return 'indisponivel';
  return 'erro';
}

/* Mesma régua para o texto de erro do Claude (sem a reserva, o CLI devolve isso como texto). */
function classificarErroClaude(texto) {
  const t = String(texto || '');
  if (!t || RE_LIMITE.test(t) || RE_LOGIN.test(t)) return '';
  if (RE_SOBRECARGA.test(t)) return 'sobrecarga';
  if (RE_INDISPONIVEL.test(t)) return 'indisponivel';
  return '';
}

/* "Opus sobrecarregado — segui no Sonnet nesta resposta" (discreto, sem jargão). */
function avisoReserva(principal, reserva, tipo) {
  const estado = tipo === 'indisponivel' ? 'indisponível' : tipo === 'erro' ? 'deu erro' : 'sobrecarregado';
  return principal + ' ' + estado + ' — segui no ' + reserva + ' nesta resposta';
}

/* (antes: ligado por padrão) só desliga com modeloReserva === false nos Ajustes (um nome ou uma lista
   gravados ali contam como ligado: ver listaDoAjuste). */
// 21/11: nasce DESLIGADO (ligado, mudaria o modelo que ele escolhe). Liga em Ajustes › Automação.
const reservaLigada = (cfg) => !!(cfg && cfg.modeloReserva && cfg.modeloReserva !== false);

module.exports = {
  FAMILIAS, RESERVA_FAMILIA, RESERVA_CADEIA, MAX_RESERVAS, listaDoAjuste, cadeiaClaude,
  familiaClaude, reservaClaude, reservaCodex, esforcoNoReserva, nomeCurto,
  classificarErroCodex, classificarErroClaude, tipoDoGatilhoClaude, avisoReserva, reservaLigada,
};
