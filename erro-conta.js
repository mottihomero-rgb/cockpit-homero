'use strict';
/* Que erro de conta é este texto do Claude? Um lugar só para o chat ao vivo, a conversa reaberta e o rodízio de contas.
   { tipo, titulo, quando } ou null (não é erro de conta).
   tipo: 'limite' (acabou o uso da conta), 'suspensa' (a Anthropic bloqueou) ou 'login' (só entrando de novo).
   Frases reais: "You've hit your session limit · resets 11pm", "Your account is on hold and can't use Claude Code",
   "Your login has reached its time limit and cannot be renewed", "OAuth session expired and could not be refreshed". */
const quedas = require('./quedas.js');
const SUSPENSA = /account is on hold|account has been (?:disabled|suspended|banned|deactivated)|account (?:is|was) (?:disabled|suspended|banned)|organization (?:has been|is) disabled|claude\.ai\/restricted/i;
const LOGIN = /cannot be renewed|reached its time limit|invalid_grant|not logged in|please run \/login|claude auth login|oauth (?:access )?(?:token|session)[^.\n]{0,60}expired|could not be refreshed|failed to authenticate|authentication_error|invalid api key|token (?:has been )?revoked/i;
const TITULO = { limite: 'Limite da conta', suspensa: 'Conta suspensa', login: 'Entrar de novo na conta' };

function erroDeConta(texto, agora) {
  const s = String(texto == null ? '' : texto);
  if (!s) return null;
  if (SUSPENSA.test(s)) return { tipo: 'suspensa', titulo: TITULO.suspensa, quando: '' };   // antes do login: conta suspensa também falha ao entrar
  const lim = quedas.limiteDeConta(s, agora);
  if (lim) return { tipo: 'limite', titulo: TITULO.limite, quando: lim.quando || '', ms: lim.ms || 0 };
  if (LOGIN.test(s)) return { tipo: 'login', titulo: TITULO.login, quando: '' };
  return null;
}
module.exports = { erroDeConta, SUSPENSA, LOGIN, TITULO };
