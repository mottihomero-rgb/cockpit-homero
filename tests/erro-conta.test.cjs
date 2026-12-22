const test = require('node:test'); const assert = require('node:assert'); const { erroDeConta } = require('../erro-conta.js');
const t = (s) => (erroDeConta(s, new Date('2026-12-21T20:00:00-03:00')) || {}).tipo || null;
test('erro de conta: reconhece limite, conta suspensa e login vencido', () => {
  assert.equal(t("You've hit your session limit · resets 11pm (America/Sao_Paulo)"), 'limite');
  assert.equal(erroDeConta("You've hit your session limit · resets 11pm", new Date(2026, 11, 21, 20)).quando, '23:00');
  assert.equal(t("Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted"), 'suspensa');
  assert.equal(t('This organization has been disabled'), 'suspensa');
  for (const s of ['Your login has reached its time limit and cannot be renewed', 'OAuth session expired and could not be refreshed', 'Not logged in · Please run /login', 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', 'OAuth access token has expired. Re-authenticate to continue.']) assert.equal(t(s), 'login', s);
});
test('erro de conta: não confunde com outros erros nem com conversa comum', () => {
  for (const s of ['', null, 'Context limit reached', 'Rate limit reached, retrying', 'fetch failed', 'API Error: 529 overloaded', 'Pronto: a página está no ar', 'connect ECONNREFUSED 127.0.0.1:443', 'error_during_execution']) assert.equal(t(s), null, String(s));
});
