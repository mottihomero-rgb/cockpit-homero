'use strict';
/* Codex: erro com willRetry é o motor avisando que vai tentar de novo. O turno segue vivo,
   o Parar continua valendo e a tela só diz "Reconectando", uma vez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMain } = require('./main-harness.cjs');

async function chatCodex() {
  const h = loadMain({ directories: ['/projetos/cockpit'] }); h.attachCodex('local');
  await h.call('pane:start', { paneId: 1, engine: 'codex', cwd: '/projetos/cockpit', model: 'gpt-6-astra', approval: 'manual', resumeId: 'thread-local' });
  h.notify('turn/started', { threadId: 'thread-local', turn: { id: 'turn-local' } });
  h.clear();
  return h;
}
const caiu = (willRetry, threadId = 'thread-local') => ({ threadId, turnId: 'turn-local', willRetry, error: { message: 'stream disconnected' } });

test('erro que vai tentar de novo não encerra o turno nem vira erro na tela', async () => {
  const h = await chatCodex();
  h.notify('error', caiu(true));
  h.notify('error', caiu(true));
  h.notify('turn/failed', caiu(true));
  assert.equal(h.paneEvents('turn-end').length, 0);
  assert.equal(h.paneEvents('note').filter((n) => n.error).length, 0);
  assert.equal(h.paneEvents('note').filter((n) => n.reconectando).length, 1);
  await h.call('pane:interrupt', { paneId: 1, engine: 'codex' });
  const pedido = h.wire.filter((m) => m.method === 'turn/interrupt').at(-1);
  assert.ok(pedido, 'o Parar continua chegando no Codex');
  assert.equal(pedido.params.turnId, 'turn-local');
});

test('erro definitivo continua encerrando o turno com o texto do erro', async () => {
  const h = await chatCodex();
  h.notify('error', caiu(false));
  assert.equal(h.paneEvents('turn-end').at(-1).resultado, 'erro');
  assert.ok(h.paneEvents('note').some((n) => n.error && /stream disconnected/.test(n.text)));
});

test('agente filho que vai tentar de novo não é dado como falho', async () => {
  const h = await chatCodex();
  h.evaluate("codexAgentOwners.set('filho', 1)");
  h.notify('error', caiu(true, 'filho'));
  assert.equal(h.paneEvents('agentes').filter((a) => a.ev === 'fim').length, 0);
});
