'use strict';
/* O que conta como "trabalhando" (aviso ao fechar e sono de 1 hora): o turno, o turno que o
   Claude começa sozinho, o Resumir e os ajudantes em segundo plano (servidor ligado não).
   E o Parar não vira cartão de erro. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMain } = require('./main-harness.cjs');

async function chatClaude() {
  const h = loadMain({ directories: ['/projeto'] });
  await h.call('pane:start', { paneId: 3, engine: 'claude', cwd: '/projeto', approval: 'manual', resumeId: 'sessao' });
  const p = h.spawned[0];
  const diz = (m) => p.proc.stdout.emit('data', Buffer.from(JSON.stringify(m) + '\n'));
  const acabou = (extra) => diz({ type: 'result', subtype: 'success', is_error: false, session_id: 'sessao', usage: {}, ...extra });
  const lista = (...tasks) => diz({ type: 'system', subtype: 'background_tasks_changed', tasks });
  const comecou = (pai) => diz({ type: 'stream_event', parent_tool_use_id: pai || null, event: { type: 'message_start', message: { id: 'm' + Math.random(), usage: {} } } });
  const n = () => h.evaluate('agentesTrabalhando()');
  const podeDormir = () => h.evaluate('podeAdormecer(3, claudePanes.get(3))');
  await h.call('pane:send', { paneId: 3, engine: 'claude', text: 'oi' });
  return { h, p, diz, acabou, lista, comecou, n, podeDormir };
}

test('ajudante em segundo plano conta como trabalho; servidor e tarefa de fundo do CLI não', async () => {
  const c = await chatClaude();
  c.lista({ task_id: 'a', task_type: 'local_agent' }); c.acabou();
  assert.equal(c.n(), 1);
  assert.equal(c.h.evaluate("claudeTrabalhando(claudePanes.get(3))"), true);
  c.lista({ task_id: 'b', task_type: 'local_bash' });
  assert.equal(c.n(), 0);
  c.lista({ task_id: 'c', task_type: 'local_agent', ambient: true });
  assert.equal(c.n(), 0);
  c.lista({ task_id: 'a', task_type: 'local_workflow' });
  assert.equal(c.n(), 1);
  c.lista();
  assert.equal(c.n(), 0);
});

test('turno que o Claude começa sozinho e o Resumir contam, e o sono não corta', async () => {
  const c = await chatClaude();
  c.acabou();
  assert.equal(c.n(), 0);
  c.comecou('ferramenta-de-um-ajudante');
  assert.equal(c.n(), 0);
  c.comecou();
  assert.equal(c.n(), 1);
  assert.equal(c.podeDormir(), false);
  c.acabou();
  assert.equal(c.n(), 0);
  await c.h.call('pane:compactar', { paneId: 3, engine: 'claude' });
  assert.equal(c.n(), 1);
  assert.equal(c.podeDormir(), false);
});

test('Parar não vira cartão de erro; erro de verdade continua aparecendo', async () => {
  const c = await chatClaude();
  const erro = { subtype: 'error_during_execution', is_error: true };
  await c.h.call('pane:interrupt', { paneId: 3, engine: 'claude' });
  c.h.clear(); c.acabou(erro);
  assert.equal(c.h.paneEvents('note').filter((x) => x.error).length, 0);
  assert.equal(c.h.paneEvents('turn-end').length, 1);
  await c.h.call('pane:send', { paneId: 3, engine: 'claude', text: 'de novo' });
  c.h.clear(); c.acabou(erro);
  assert.equal(c.h.paneEvents('note').filter((x) => x.error).length, 1);
});
