// Mensagem mandada no instante em que o Claude morre vai na frente da próxima; a do "Entra" volta ao reabrir a conversa.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const F = require('../fala-perdida'); const { semColagem } = require('../nomes-conversa'); const { loadMain } = require('./main-harness.cjs');
const txt = (t) => [{ type: 'text', text: t }], iso = (ms) => new Date(ms).toISOString();
const fala = (t, em = Date.now()) => JSON.stringify({ type: 'user', message: { role: 'user', content: txt(t) }, timestamp: iso(em) });
const entra = (t, modo = 'prompt') => JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: txt(t), commandMode: modo }, timestamp: iso(Date.now()) });

test('a normal chega quando ele começa a responder; a do "Entra", quando a resposta acaba e nada vem atrás', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 }); const st = {}, faltam = () => F.semResposta(st).map((f) => F.textoDe(f.content));
  F.mandou(st, txt('a')); assert.deepEqual(faltam(), ['a']); F.respondendo(st); assert.deepEqual(faltam(), []);
  F.mandou(st, txt('b'), true); F.respondendo(st); assert.deepEqual(faltam(), ['b']);
  F.terminou(st); assert.deepEqual(faltam(), ['b']); t.mock.timers.tick(5001); assert.deepEqual(faltam(), []);
  F.mandou(st, txt('c')); assert.deepEqual(faltam(), ['c'], 'a fala nova começa a lista de novo');
});
test('quem diz se chegou é a conversa gravada: vale fala e "Entra", não vale a fila nem o mesmo texto de ontem', () => {
  const f = { content: txt('diga "oi"\nde novo'), em: Date.now() }, g = (l) => F.faltou(f, l + '\n');
  assert.equal(g(''), true); assert.equal(g(fala('diga "oi"\nde novo')), false); assert.equal(g(entra('diga "oi"\nde novo')), false);
  assert.equal(g(fala('diga "oi"\nde novo', Date.now() - 864e5)), true);
  assert.equal(g(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: 'diga "oi"\nde novo', timestamp: iso(Date.now()) })), true);
  assert.equal(F.faltou(f, null), true); assert.equal(F.faltou({ ...f, meio: true }, null), false, 'na VPS não dá para conferir a do "Entra"');
  const para = { content: txt('para'), em: Date.now(), meio: true }, linha = (o) => JSON.stringify({ timestamp: iso(Date.now()), ...o });   // palavra curta está dentro de tudo
  assert.equal(F.faltou(para, linha({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'pronto para publicar' }] } })), true);
  assert.equal(F.faltou(para, linha({ type: 'user', isMeta: true, message: { content: 'texto da skill para ler' } })), true); assert.equal(F.faltou(para, linha({ type: 'attachment', attachment: { type: 'file', content: 'para' } })), true);
  assert.equal(F.faltou(para, entra('para').slice(0, -3)), true, 'linha cortada no meio: o Claude também não lê'); assert.equal(F.faltou(para, entra('para')), false);
});
test('as que faltam vão na frente, com as fotos; ao reabrir cada uma volta a ser um balão, e o nome da conversa sai delas', () => {
  const foto = (d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: d } });
  assert.deepEqual(F.juntar([], txt('só ela')), txt('só ela'));
  const um = F.juntar([{ content: [...txt('primeira'), foto('A')] }], [...txt('segunda'), foto('B')]);
  assert.deepEqual(um.slice(1), [foto('A'), foto('B')]); assert.deepEqual(F.separar(um[0].text), ['primeira', 'segunda']);
  const dois = F.juntar([{ content: um }], txt('terceira'));   // caiu de novo com as duas juntas
  assert.deepEqual(F.separar(dois[0].text), ['primeira', 'segunda', 'terceira']); assert.deepEqual(F.separar('conversa comum'), ['conversa comum']);
  assert.equal(semColagem(dois[0].text), 'primeira\nsegunda\nterceira');
});

async function ligado() {
  const h = loadMain({ directories: ['/projeto'] }), liga = (o) => h.call('pane:start', { paneId: 3, engine: 'claude', cwd: '/projeto', approval: 'bypass', ...o });
  h.liga = async (o) => { await liga(o); h.p = h.spawned.at(-1); h.diz = (m) => h.p.proc.stdout.emit('data', Buffer.from(JSON.stringify(m) + '\n')); h.diz({ type: 'system', subtype: 'init', session_id: 's1' }); };
  h.manda = (text) => h.call('pane:send', { paneId: 3, engine: 'claude', text });
  h.ditas = () => h.p.writes.filter((w) => w.type === 'user').map((w) => F.separar(F.textoDe(w.message.content)));
  h.arquivo = h.evaluate("path.join(CLAUDE_PROJ, encodeCwd('/projeto'), 's1.jsonl')"); h.responde = () => { h.diz({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm' } } }); h.diz({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's1' }); };
  await h.liga(); return h;
}
test('ele morre com a mensagem na mão: ela vai junto da próxima, uma vez só', async () => {
  const h = await ligado(); await h.manda('a que ele respondeu'); h.responde(); await h.manda('a que se perdeu'); h.p.proc.emit('close', 1);
  await h.liga({ resumeId: 's1' }); h.put(h.arquivo, fala('a que ele respondeu') + '\n');
  await h.manda('continue'); assert.deepEqual(h.ditas(), [['a que se perdeu', 'continue']]);
  h.responde(); await h.manda('outra'); assert.deepEqual(h.ditas()[1], ['outra']);
});
test('a que está gravada na conversa não é repetida', async () => {
  const h = await ligado(); await h.manda('chegou sim'); h.p.proc.emit('close', 1); h.put(h.arquivo, fala('chegou sim') + '\n');
  await h.liga({ resumeId: 's1' }); await h.manda('continue'); assert.deepEqual(h.ditas(), [['continue']]);
});
test('comando da barra vai sozinho e não é guardado; a perdida espera a mensagem seguinte', async () => {
  const h = await ligado(); await h.manda('a que se perdeu'); h.p.proc.emit('close', 1); await h.liga({ resumeId: 's1' });
  await h.manda('/compact'); assert.deepEqual(h.ditas(), [['/compact']]); h.p.proc.emit('close', 1);
  await h.liga({ resumeId: 's1' }); await h.manda('e agora?'); assert.deepEqual(h.ditas(), [['a que se perdeu', 'e agora?']]);
});
test('no meio do comando chegou um "Entra" e ele morreu de novo: as duas voltam, na ordem', async () => {
  const h = await ligado(); h.put(h.arquivo, fala('começo', Date.now() - 6e4) + '\n'); await h.manda('primeira'); h.p.proc.emit('close', 1); await h.liga({ resumeId: 's1' }); await h.manda('/compact');
  await h.call('pane:steer', { paneId: 3, engine: 'claude', text: 'segunda' }); h.p.proc.emit('close', 1);
  await h.liga({ resumeId: 's1' }); await h.manda('terceira'); assert.deepEqual(h.ditas(), [['primeira', 'segunda', 'terceira']]);
});
test('a do "Entra" que ele já atendeu não vai de novo, por mais que ele tenha escrito depois', async () => {
  const h = await ligado(), antes = fala('começo', Date.now() - 6e4) + '\n', muito = JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(6e6) } }) + '\n';
  h.put(h.arquivo, antes); await h.manda('trabalha'); h.diz({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm' } } });
  const steer = (text) => h.call('pane:steer', { paneId: 3, engine: 'claude', text }); await steer('atendida'); await steer('a que se perdeu');
  h.put(h.arquivo, antes + fala('trabalha') + '\n' + entra('atendida') + '\n' + muito); h.p.proc.emit('close', 1);
  await h.liga({ resumeId: 's1' }); await h.manda('continue'); assert.deepEqual(h.ditas(), [['a que se perdeu', 'continue']]);
});
test('trocou o modelo, o modo ou a conta depois da queda: ela continua indo junto. Mandou a mesma de novo: vai uma vez só', async () => {
  const caiu = async (fala) => { const h = await ligado(); await h.manda('a que se perdeu'); h.p.proc.emit('close', 1); await h.call('pane:stop', { paneId: 3, engine: 'claude' }); await h.liga({ resumeId: 's1', model: 'claude-sonnet-5-6' }); await h.manda(fala); return h.ditas(); };
  assert.deepEqual(await caiu('continue'), [['a que se perdeu', 'continue']]); assert.deepEqual(await caiu('a que se perdeu'), [['a que se perdeu']]);
});
test('nada foi gravado depois dela: o que já estava na conversa não faz de conta que ela chegou', async () => {
  const h = await ligado(); h.put(h.arquivo, fala('trabalha') + '\n' + fala('responde só para mim') + '\n'); await h.manda('trabalha'); h.diz({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm' } } });
  await h.call('pane:steer', { paneId: 3, engine: 'claude', text: 'para' }); h.p.proc.emit('close', 1); await h.liga({ resumeId: 's1' }); await h.manda('continue'); assert.deepEqual(h.ditas(), [['para', 'continue']]);
});
test('no site do time o chat religado tem outro número: a perdida é da conversa. Aberta de novo muito depois, ela não vai', async () => {
  const noutro = async (h, paneId = 'm2', text = 'continue') => { await h.call('pane:start', { paneId, engine: 'claude', cwd: '/projeto', approval: 'bypass', resumeId: 's1' }); h.p = h.spawned.at(-1); await h.call('pane:send', { paneId, engine: 'claude', text }); return h.ditas(); };
  const caiu = async () => { const h = await ligado(); await h.manda('a que se perdeu'); h.p.proc.emit('close', 1); await h.call('pane:stop', { paneId: 3, engine: 'claude' }); return h; };
  let h = await caiu(); assert.deepEqual(await noutro(h), [['a que se perdeu', 'continue']]); assert.equal(h.evaluate('falasPerdidas.size'), 0);
  h = await caiu(); h.evaluate("falasPerdidas.get('s1').em -= 3600001"); assert.deepEqual(await noutro(h), [['continue']]); assert.equal(h.evaluate('falasPerdidas.size'), 0);
  h = await caiu(); h.evaluate("falasPerdidas.get('s1').em -= 3600001"); await h.liga({ resumeId: 's1' }); await h.manda('continue'); assert.deepEqual(h.ditas(), [['a que se perdeu', 'continue']], 'no mesmo chat ela está na tela: vale sempre');
  // o sócio escreve na conversa da Ana: o pedido dela não sai na fala dele, e continua esperando por ela
  h = await ligado(); await h.call('pane:stop', { paneId: 3, engine: 'claude' }); await noutro(h, 'ana~m1', 'a que se perdeu'); h.p.proc.emit('close', 1); assert.deepEqual(await noutro(h, 'socio~m2'), [['continue']]); h.p.proc.emit('close', 1);
  assert.deepEqual(await noutro(h, 'ana~m3'), [['a que se perdeu', 'continue']]); await h.call('pane:stop', { paneId: 'ana~m3', engine: 'claude' }); assert.deepEqual(await noutro(h, 'socio~m4', 'e aí?'), [['continue', 'e aí?']]);
});
test('Parar ou trocar de conversa: nada volta sozinho', async () => {
  const depois = async (faz) => { const h = await ligado(); await h.manda('a que se perdeu'); await faz(h); await h.manda('nova'); return h.ditas().at(-1); };
  assert.deepEqual(await depois(async (h) => { await h.call('pane:interrupt', { paneId: 3, engine: 'claude' }); h.p.proc.emit('close', 1); await h.liga({ resumeId: 's1' }); }), ['nova']);
  assert.deepEqual(await depois(async (h) => { h.p.proc.emit('close', 1); await h.call('pane:start', { paneId: 3, engine: 'claude', cwd: '/projeto', approval: 'bypass', resumeId: 's1', fork: true }); h.p = h.spawned.at(-1); }), ['nova'], 'o ramo é outra conversa');
  assert.deepEqual(await depois(async (h) => { h.p.proc.emit('close', 1); await h.liga({ resumeId: 's9' }); h.diz({ type: 'system', subtype: 'init', session_id: 's9' }); }), ['nova']);
});
test('ao reabrir: a do "Entra" é uma fala, o aviso do sistema não é, e a que se perdeu vira o balão dela', async () => {
  const h = await ligado(), juntas = F.textoDe(F.juntar([{ content: txt('a que se perdeu') }], txt('continue')));
  const deOutra = JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<cross-session-message from="x">oi</cross-session-message>', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer' } }, timestamp: iso(Date.now()) });   // recado de outra sessão do Claude
  const linhas = [fala('começa'), entra('e faz também isto'), entra('aviso de tarefa', 'task-notification'), deOutra, fala(juntas)].join('\n') + '\n';
  const falas = (ms) => [...ms].filter((m) => m.role === 'user').map((m) => m.text), quero = ['começa', 'e faz também isto', 'a que se perdeu', 'continue'];
  h.put(h.arquivo, linhas); assert.deepEqual(falas(await h.evaluate('claudeHistory')(h.arquivo)), quero); assert.deepEqual(falas(h.evaluate('claudeHistoryTexto')(linhas, 600, 250)), quero);
});
