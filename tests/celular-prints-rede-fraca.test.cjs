/* Celular em rede fraca (22/12): a janela "Ver mudanças" recebe até uns 5 MB de prints. A resposta demorava mais que a
   batida, a conexão era dada como morta, o pedido repetido voltava sem os dados e a janela abria vazia.
   Aqui roda o renderer/web.js de verdade, com relógio e WebSocket de mentira e a memória de pedidos do servidor. */
const test = require('node:test'); const assert = require('node:assert/strict');
const vm = require('node:vm'); const fs = require('node:fs'); const path = require('node:path');
const servidor = require('../servidor-web.js');
const FONTE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'web.js'), 'utf8').replace('  window.CANO = {', '  window.__chamar = chamar;\n  window.CANO = {');

function telefone(banda, dados) {
  let agora = 0, ids = 0; const fila = new Map(); const feitos = [];
  const depois = (f, ms) => { const id = ++ids; fila.set(id, { em: agora + (ms || 0), f }); return id; };
  const sempre = (f, ms) => { const id = ++ids; const g = () => { f(); fila.set(id, { em: agora + ms, f: g }); }; fila.set(id, { em: agora + ms, f: g }); return id; };
  const folga = async () => { for (let i = 0; i < 20; i++) await null; };
  const passa = async (ate) => {
    for (;;) { await folga(); let m = null; for (const [id, t] of fila) if (t.em <= ate && (!m || t.em < m[1].em)) m = [id, t]; if (!m) break; fila.delete(m[0]); agora = m[1].em; m[1].f(); }
    agora = ate; await folga();
  };
  const memoria = servidor.memoriaDePedidos();
  class WS {
    constructor() { this.readyState = 0; this.livre = 0; this.bufferedAmount = 0; WS.abertas++; depois(() => { if (this.readyState) return; this.readyState = 1; this.onopen(); this.desce({ tipo: 'ola', instancia: 'mac-1' }); }, 100); }
    desce(o) { const txt = JSON.stringify(o); this.livre = Math.max(agora, this.livre) + txt.length / banda * 1000; depois(() => { if (this.readyState === 1) this.onmessage({ data: txt }); }, this.livre - agora); }
    send(t) {
      const m = JSON.parse(t);
      depois(async () => {
        const r = await servidor.atenderPedido(memoria, '', m, async () => { feitos.push(m.args); await new Promise((ok) => depois(ok, 200)); return { resposta: { ok: true, dados }, erro: null }; });
        if (this.readyState === 1) this.desce({ tipo: 'resposta', id: m.id, resposta: r.resposta, erro: r.erro });
      }, 30);
    }
    close() { this.readyState = 3; }
  }
  WS.abertas = 0;
  const el = () => ({ classList: { add() {}, remove() {}, contains: () => false }, addEventListener() {} });
  const window = { addEventListener() {}, dispatchEvent() {} };
  vm.runInNewContext(FONTE, { window, document: { documentElement: el(), body: el(), hidden: false, addEventListener() {}, querySelector: () => null }, WebSocket: WS,
    location: { protocol: 'http:', host: 'x', replace() {} }, setTimeout: depois, clearTimeout: (id) => fila.delete(id), setInterval: sempre, CustomEvent: class { constructor(t) { this.type = t; } }, console });
  return { passa, pede: (o) => window.__chamar('espelho:cmd', o), WS };
}

test('prints pesados chegam inteiros no celular com a rede fraca', async () => {
  const prints = Array.from({ length: 8 }, () => 'data:image/png;base64,' + 'A'.repeat(700000));
  for (const [banda, conexoes] of [[400000, 1], [150000, 2]]) {   // bytes por segundo: 4G ruim (de uma vez) e 3G (pode pedir de novo, mas chega)
    const t = telefone(banda, { prints }); await t.passa(8000);
    let veio = null; t.pede({ tipo: 'pegar', paneId: 'p1' }).then((r) => { veio = r; }, (e) => { veio = { erro: String(e) }; });
    await t.passa(8000 + 90000);
    assert.equal(veio && veio.dados && veio.dados.prints.length, 8, banda + ' B/s: ' + JSON.stringify(veio).slice(0, 120));
    assert.ok(t.WS.abertas <= conexoes, banda + ' B/s: a conexão foi dada como morta no meio (' + t.WS.abertas + ')');
  }
});
