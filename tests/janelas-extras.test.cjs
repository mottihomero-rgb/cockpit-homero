// Janelas extras: o que delas fica no disco (janelas.json), o que uma janela muda nas preferências e o que o motor faz com elas.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const J = require('../janelas'); const { loadMain } = require('./main-harness.cjs');
const chat = (o) => ({ engine: 'claude', cwd: '/a', sessaoId: 's1', ...o }), aba = (...chats) => ({ cwd: '/a', ativo: 0, chats });

test('do disco voltam só janelas com conversa, uma por número; arquivo quebrado não derruba', () => {
  assert.deepEqual(J.ler('{não é json'), []); assert.deepEqual(J.ler('{"n":2}'), []);
  const boa = { n: 2, abas: [aba(chat())], abaAberta: 0 };
  assert.deepEqual(J.ler(JSON.stringify([boa, { ...boa, abaAberta: 1 }, { n: 1, abas: boa.abas }, { n: 3, abas: [] }, { n: 4, abas: [aba()] }, null, { n: 'x', abas: boa.abas }])), [boa]);
});
test('o texto digitado que viaja com o chat não vai para o disco; janela vazia não é guardada', () => {
  const t = J.texto([{ n: 2, abas: [aba(chat({ rascunho: { texto: 'segredo' } }))] }, { n: 3, abas: [] }]);
  assert.ok(!t.includes('segredo')); assert.deepEqual(JSON.parse(t).map((j) => j.n), [2]);
});
test('o lugar de antes só vale se a barra de cima cai numa tela ligada', () => {
  const tela = { x: 0, y: 25, width: 1470, height: 900 }, l = (o) => ({ x: 40, y: 60, width: 1100, height: 700, ...o });
  assert.equal(J.cabe(l(), [tela]), true); assert.equal(J.cabe(l({ x: -1000 }), [tela]), false);
  assert.equal(J.cabe(l({ x: 1600 }), [tela]), false); assert.equal(J.cabe(l({ x: 1600 }), [tela, { ...tela, x: 1470 }]), true);
  assert.equal(J.cabe(l({ y: 900 }), [tela]), false); assert.equal(J.cabe(l({ x: null }), [tela]), false); assert.equal(J.cabe(undefined, [tela]), false);
});
test('entre duas cópias das preferências, só o que é diferente; abas e foco são de cada janela', () => {
  const a = J.retrato({ tema: 'escura', favoritos: ['x'], abas: [1], foco: true, webToken: 'z' }, ['webToken']);
  assert.deepEqual([...a.keys()], ['tema', 'favoritos']);
  assert.equal(J.mudou(a, J.retrato({ favoritos: ['x'], tema: 'escura', abas: [2], foco: false })), null);
  const m = J.mudou(a, J.retrato({ tema: 'clara', defCwd: '/b' }));
  assert.deepEqual(m, { poe: { tema: 'clara', defCwd: '/b' }, tira: ['favoritos'] });
  assert.equal(J.mudou(J.juntar(a, m), J.retrato({ tema: 'clara', defCwd: '/b' })), null);
});

// a principal (id 1) e duas extras (ids 2 e 3), de mentira
function comJanelas(cfg) {
  const h = loadMain(), CFG = h.HOME + '/app-data/config.json'; h.put(CFG, JSON.stringify(cfg));
  h.recebido = [];
  h.janela = (id) => ({ isDestroyed: () => false, getNormalBounds: () => ({ x: 1, y: 2, width: 1000, height: 700 }), webContents: { id, isDestroyed: () => false, send: (canal, d) => h.recebido.push([id, canal, d]) } });
  const por = h.evaluate('((a, b, c) => { win = a; janelasExtras.set(2, b); janelasExtras.set(3, c); })');
  h.w = [h.janela(1), h.janela(2), h.janela(3)]; por(...h.w);
  h.de = (i) => ({ sender: h.w[i - 1].webContents }); h.disco = () => JSON.parse(h.files.get(CFG).toString());
  h.mudas = () => { const r = h.recebido.filter((x) => x[1] === 'config:mudou').map(([id, , m]) => [id, JSON.parse(JSON.stringify(m))]); h.recebido.length = 0; return r; };
  return h;
}
test('a extra grava só o que ela mudou, avisa as outras e não leva as abas dela para o config', () => {
  const h = comJanelas({ tema: 'escura', favoritos: ['a'], abas: [aba(chat())], abaAberta: 0 });
  const c2 = h.call('config:get', undefined, h.de(2)); h.call('config:get', undefined, h.de(3));
  // enquanto isso a principal mudou outra coisa: as extras ficam sabendo
  assert.equal(h.call('config:set', { ...h.disco(), favoritos: ['a', 'b'] }, h.de(1)).ok, true);
  assert.deepEqual(h.mudas(), [[2, { poe: { favoritos: ['a', 'b'] }, tira: [] }], [3, { poe: { favoritos: ['a', 'b'] }, tira: [] }]]);
  c2.favoritos = ['a', 'b'];   // a tela da extra juntou o aviso
  assert.equal(h.call('config:set', { ...c2, tema: 'clara', abas: [aba(chat({ sessaoId: 'da-extra' }))], abaAberta: 0 }, h.de(2)).ok, true);
  assert.equal(h.disco().tema, 'clara'); assert.deepEqual(h.disco().favoritos, ['a', 'b']); assert.equal(h.disco().abas[0].chats[0].sessaoId, 's1');
  assert.deepEqual(h.mudas(), [[1, { poe: { tema: 'clara' }, tira: [] }], [3, { poe: { tema: 'clara' }, tira: [] }]]);
  assert.deepEqual(JSON.parse(h.files.get(h.HOME + '/app-data/janelas.json').toString()).map((j) => [j.n, j.abas[0].chats[0].sessaoId, j.limites.width]), [[2, 'da-extra', 1000]]);
  // gravar de novo a mesma coisa não escreve nem avisa ninguém
  h.call('config:set', { ...c2, tema: 'clara' }, h.de(2)); assert.deepEqual(h.mudas(), []);
});
test('config do disco ilegível: a extra não grava um arquivo pela metade por cima dele', () => {
  const h = comJanelas({ tema: 'escura' }); const c = h.call('config:get', undefined, h.de(2));
  h.put(h.HOME + '/app-data/config.json', '{cortado'); h.files.delete(h.HOME + '/app-data/config.json.bak');
  h.call('config:set', { ...c, tema: 'clara' }, h.de(2));
  assert.ok(!/"tema":\s*"clara"\s*}$/.test(h.files.get(h.HOME + '/app-data/config.json').toString()) , 'gravou só a chave da extra');
});

test('fechou a principal e depois encerrou: a lista das janelas extras fica como estava', () => {
  const h = comJanelas({ tema: 'escura' }), JAN = h.HOME + '/app-data/janelas.json', c = h.call('config:get', undefined, h.de(2));
  h.call('config:set', { ...c, abas: [aba(chat())], abaAberta: 0 }, h.de(2)); const antes = h.files.get(JAN).toString(); assert.equal(JSON.parse(antes).length, 1);
  h.evaluate('fechandoTudo = true; janelasExtras.clear(); guardarJanelas()'); assert.equal(h.files.get(JAN).toString(), antes);
});
test('a principal já fechou: o que a extra grava continua sendo da extra, sem trocar as abas da principal', () => {
  const h = comJanelas({ tema: 'escura', abas: [aba(chat())], abaAberta: 0 }), c = h.call('config:get', undefined, h.de(2));
  h.evaluate('win = null'); h.call('config:set', { ...c, tema: 'clara', abas: [aba(chat({ sessaoId: 'da-extra' }))] }, h.de(2));
  assert.equal(h.disco().abas[0].chats[0].sessaoId, 's1'); assert.equal(h.disco().tema, 'clara');
});

const doCodex = (h, ...ids) => h.evaluate('(ids) => { for (const p of ids) { codexPaneDest.set(p, "local"); codex.paneToThread.set(p, "t" + p); codex.threadToPane.set("t" + p, p); } }')(ids);
test('conta do Codex trocada numa janela: os chats do Codex das outras ficam sabendo, e o parado sem recado', async () => {
  const h = comJanelas({}); h.attachCodex(); doCodex(h, 'p1', 'p2', 'j2_p1', 'j3_p1'); h.evaluate("codex.paneTurn.set('j3_p1', 'turno'); codex.paneTurn.set('p2', 'turno')");
  h.clear(); const fim = h.call('codex:reiniciar', undefined, h.de(1)).catch(() => {});
  // p1 é da janela que trocou: ela mesma desligou. p2 também é, mas estava no meio de uma resposta
  assert.deepEqual(h.paneEvents('engine-down').map((e) => [e.paneId, e.calado === true]), [['p2', false], ['j2_p1', true], ['j3_p1', false]]);
  for (const f of [...h.timers.values()]) f(); await fim;
});
test('conta do Codex trocada: o debate sabe que foi de propósito, e não fica esperando a fala', async () => {
  const h = comJanelas({}), ouviu = []; h.attachCodex(); doCodex(h, 'debate'); h.evaluate('(f) => debateListeners.set("debate", f)')((...a) => ouviu.push(a));
  const fim = h.call('codex:reiniciar', undefined, h.de(1)).catch(() => {}); assert.equal(ouviu.length, 1); assert.match(JSON.stringify(ouviu), /"deProposito":true/);
  for (const f of [...h.timers.values()]) f(); await fim;
});
