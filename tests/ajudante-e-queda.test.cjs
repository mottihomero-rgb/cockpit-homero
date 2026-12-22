// Pedido de um ajudante em segundo plano, pedido que o Claude retirou, e a queda que espera o motivo.
const { test } = require('node:test'); const assert = require('node:assert/strict'); const { loadMain } = require('./main-harness.cjs');
async function ligado(paneId = 3) { const h = loadMain({ directories: ['/projeto'] }); await h.call('pane:start', { paneId, engine: 'claude', cwd: '/projeto', approval: 'manual' }); h.p = h.spawned[0]; h.diz = (o) => h.p.proc.stdout.emit('data', Buffer.from(JSON.stringify(o) + '\n')); return h; }
const pede = (h, id, extra = {}) => h.diz({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls ' + id }, ...extra } });
const fim = (h) => h.diz({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's' });
const respostas = (h) => h.p.writes.filter((w) => w.type === 'control_response').map((w) => [w.response.request_id, w.response.response.behavior]);

test('a resposta principal acabou: o pedido do ajudante continua de pé e a resposta chega nele; o comum morre', async () => {
  const h = await ligado(); pede(h, 'comum'); pede(h, 'dele', { agent_id: 'aj' });
  const [comum, dele] = h.paneEvents('approval'); assert.equal(comum.ajudante, undefined); assert.equal(dele.ajudante, true);
  fim(h); assert.equal(h.evaluate('pendingApprovals.size'), 1);
  await h.call('pane:approve', { key: comum.key, allow: true }); await h.call('pane:approve', { key: dele.key, allow: true });
  assert.deepEqual(respostas(h), [['dele', 'allow']]);
});
test('o Claude caiu: nenhum pedido fica, nem o do ajudante', async () => {
  const h = await ligado(); pede(h, 'dele', { agent_id: 'aj' }); h.p.proc.emit('close', 1); assert.equal(h.evaluate('pendingApprovals.size'), 0);
});
test('o Claude retirou o pedido: some só ele, e a tela é avisada', async () => {
  const h = await ligado(); pede(h, 'um', { agent_id: 'aj' }); pede(h, 'dois', { agent_id: 'aj' }); const [um, dois] = h.paneEvents('approval');
  h.diz({ type: 'control_cancel_request', request_id: 'um' });
  assert.deepEqual(h.paneEvents('pedido-respondido').map((e) => e.key), [um.key]); assert.equal(h.evaluate('[...pendingApprovals.keys()].join()'), dois.key);
  h.diz({ type: 'control_cancel_request', request_id: 'nunca-existiu' }); assert.equal(h.evaluate('pendingApprovals.size'), 1);
});
test('mandou para um Claude que acabou de morrer: o motivo aparece, e a queda é avisada uma vez só', async () => {
  const h = await ligado(); h.clear(); h.p.proc.stderr.emit('data', Buffer.from('Error: o serviço recusou a sua conta\n'));
  h.p.proc.stdin.emit('error', new Error('EPIPE')); assert.equal(h.paneEvents('engine-down').length, 0);
  h.p.proc.emit('close', 1); assert.match(h.paneEvents('note').map((e) => e.text).join(), /recusou a sua conta/); assert.equal(h.paneEvents('engine-down').length, 1);
  for (const f of [...h.timers.values()]) f(); assert.equal(h.paneEvents('engine-down').length, 1);
});
test('o fim do processo não veio: a queda é avisada assim mesmo, e não derruba um Claude novo do mesmo chat', async () => {
  const h = await ligado(); h.clear(); h.p.proc.stdin.emit('error', new Error('EPIPE')); const espera = [...h.timers.values()];
  for (const f of espera) f(); assert.equal(h.paneEvents('engine-down').length, 1);
  const g = await ligado(); g.p.proc.stdin.emit('error', new Error('EPIPE')); const velhos = [...g.timers.values()];
  await g.call('pane:start', { paneId: 3, engine: 'claude', cwd: '/projeto', approval: 'manual' }); g.clear();
  for (const f of velhos) f(); assert.equal(g.paneEvents('engine-down').length, 0); assert.equal(g.evaluate('claudePanes.has(3)'), true);
});
test('Parar com o motor ainda ligando não é queda; com o motor fora do ar, é', async () => {
  const h = loadMain(), parar = () => h.call('pane:interrupt', { paneId: 7, engine: 'claude' }), quedas = () => h.paneEvents('engine-down').length;
  h.evaluate("paneStarts.set(7, { engine: 'claude' })"); await parar(); assert.equal(quedas(), 0);
  h.evaluate('paneStarts.delete(7)'); await parar(); assert.equal(quedas(), 1);
});
test('erro da tela vira uma linha curta no registro do Mac', () => {
  const h = loadMain(); h.call('tela:erro', 'ReferenceError: x\n' + 'a'.repeat(5000)); const log = h.files.get(h.HOME + '/app-data/cockpit.log').toString();
  assert.match(log, /erro na tela: ReferenceError: x \| a+/); assert.ok(log.length < 900); assert.equal(log.trim().split('\n').length, 1);
});
