'use strict';
/* O celular abria na "Nova aba" vazia e só uns 3 segundos depois mostrava os chats (22/12).
   Eram três coisas: a tela entrava antes de o Mac responder, cada pergunta da abertura esperava a
   anterior, e o Mac mandava o retrato inteiro duas vezes, com tudo o que estava fechado dentro.
   O caminho na tela de verdade está em bancada/provas/celular-46-abre-direto-nos-chats.cjs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadMain } = require(path.join(__dirname, 'main-harness.cjs'));

const tela = (n) => fs.readFileSync(path.join(__dirname, '..', 'renderer', n), 'utf8');
const plano = (x) => JSON.parse(JSON.stringify(x));

test('as leituras da abertura saem juntas, sem uma esperar a outra', () => {
  const app = tela('app.js');
  const ini = app.indexOf('  const costura = lerLigacoes();'), fim = app.indexOf('    HOME = casa;', ini);
  assert.ok(ini > 0 && fim > ini, 'o começo da abertura mudou de lugar no app.js');
  const pediu = [], nunca = (n) => () => { pediu.push(n); return new Promise(() => {}); };
  const c = vm.createContext({ Promise, lerLigacoes: nunca('ligações'),
    window: { api: { home: nunca('pasta'), pessoal: nunca('pessoal'), getConfig: nunca('config') } } });
  vm.runInContext('(async () => {' + app.slice(ini, fim) + '} finally {} })()', c);
  assert.deepEqual(pediu.sort(), ['config', 'ligações', 'pasta', 'pessoal']);
});

test('o celular pede os chats assim que carrega e só monta quando a tela está pronta', async () => {
  const pediu = [], ouve = {};
  const janela = { SEM_ELECTRON: true, addEventListener: (n, f) => { ouve[n] = f; },
    api: { espelhoEstado: (o) => { pediu.push(plano(o)); return Promise.reject(new Error('sem conexão')); }, espelhoCmd: () => {} } };
  vm.runInNewContext(tela('espelho.js'), { window: janela, document: {}, console, setTimeout, clearTimeout, setInterval() {} });
  await new Promise((r) => setImmediate(r));   // a recusa do pedido adiantado não vira erro solto na tela
  assert.deepEqual(pediu, [{ desde: 0 }]);
  assert.equal(typeof ouve['cockpit:pronto'], 'function');
});

test('o retrato inteiro vai uma vez só, e a zona que esvaziou vai na diferença', async () => {
  const h = loadMain();
  h.evaluate('win = { isDestroyed: () => false, webContents: { send() {} } }; espelhoLigar()');
  const e = { sender: h.evaluate('win.webContents') };
  const lote = (pilha) => ({ tudo: true, meta: { abas: [], panes: { p1: {} } }, zonas: [
    { paneId: 'p1', zona: 'chat', ordem: ['a'], html: { a: '<p>oi</p>' } },
    { paneId: 'p1', zona: 'pilha', ordem: pilha, html: Object.fromEntries(pilha.map((k) => [k, '<div>posso?</div>'])) }] });
  h.clear();
  assert.equal(h.call('espelho:mac', lote(['pede']), e), true);
  assert.deepEqual(h.events.filter((x) => x.canal === 'espelho').map((x) => x.dados), [{ v: 1, antes: -1 }],
    'quem está ligado só recebe o aviso; o retrato ele pede');
  const tudo = plano(await h.call('espelho:estado', { desde: 0 }));
  assert.equal(tudo.tudo, true); assert.equal(tudo.zonas.length, 2);
  // a tela do Mac recarregou e o pedido de permissão já não existe
  h.call('espelho:mac', lote([]), e);
  const dif = plano(await h.call('espelho:estado', { desde: tudo.v }));
  assert.equal(dif.tudo, false);
  assert.deepEqual(dif.zonas.find((z) => z.zona === 'pilha'), { paneId: 'p1', zona: 'pilha', ordem: [], html: {} });
});
