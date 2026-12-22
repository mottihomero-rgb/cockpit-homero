// A tela acompanha a resposta: quem está no fim continua no fim mesmo quando chegam muitas linhas de uma vez;
// subir um pouco solta; clicar num cartão comprido não arrasta a tela.
const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'), path = require('path'), vm = require('vm');
const app = fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8');
const funcao = (nome) => { const i = app.indexOf('function ' + nome + '('); assert.ok(i >= 0, nome); return app.slice(i, app.indexOf('\n}\n', i) + 3).replace(/^function (atBottom)[^\n]*\n[\s\S]*/, (t) => t.split('\n')[0] + '\n'); };
const chegada = app.match(/window\.api\.onPaneEvent\(\(ev\) => \{[\s\S]*?\n\}\);/)[0];
function tela() {
  const ouve = {}, chat = {
    clientHeight: 500, clientWidth: 700, scrollHeight: 500, _t: 0, isConnected: true, firstElementChild: null, after() {},
    get scrollTop() { return this._t; }, set scrollTop(v) { const n = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); if (n !== this._t) { this._t = n; this.mexeu = true; } },
    addEventListener(n, f) { (ouve[n] = ouve[n] || []).push(f); },
  };
  const P = { id: 'p1', chat }; let chegou; const depois = [];
  const ctx = { panes: new Map([['p1', P]]), abaAtiva: null, abaDe: () => null, console, setTimeout: (f) => depois.push(f), P, window: { api: { onPaneEvent: (f) => { chegou = f; } } },
    document: { createElement: () => ({ set innerHTML(x) { this.firstChild = { classList: { toggle() {} }, addEventListener() {} }; } }) }, ResizeObserver: class { constructor(f) { this.f = f; } observe() { this.f(); } }, MutationObserver: class { observe() {} } };
  vm.createContext(ctx);
  // o motor mandou texto: a conversa cresce e o desenho chama o scroll(P), como no textDelta
  vm.runInContext(['atBottom', 'ligarIrAoFim', 'scroll', 'rolarProFim'].map(funcao).join('\n') + '\nfunction receberEventoPane(ev) { P.chat.scrollHeight += ev.cresce; scroll(P); }\n' + chegada + '\nligarIrAoFim(P);', ctx);
  const quadro = () => { if (chat.mexeu) { chat.mexeu = false; for (const f of ouve.scroll) f(); } };
  return { P, chat, texto: (px) => { chegou({ paneId: 'p1', cresce: px }); quadro(); }, rola: (px) => { chat.scrollTop += px; quadro(); }, clica: (px) => { for (const f of ouve.click) f(); chat.scrollHeight += px; while (depois.length) depois.shift()(); quadro(); }, falta: () => chat.scrollHeight - chat.scrollTop - chat.clientHeight };
}
test('muitas linhas de uma vez: a tela continua no fim', () => { const t = tela(); t.texto(40); t.texto(336); assert.equal(t.falta(), 0); t.texto(900); assert.equal(t.falta(), 0); });
test('subiu um pouco: o texto que chega não puxa de volta; no fim, acompanha de novo', () => {
  const t = tela(); t.texto(900); assert.equal(t.chat.scrollTop, 900); t.rola(-30); const onde = t.chat.scrollTop; t.texto(20); t.texto(400); assert.equal(t.chat.scrollTop, onde);
  t.rola(9999); t.texto(400); assert.equal(t.falta(), 0);
});
test('abriu um cartão comprido no clique: a tela fica onde ele clicou', () => { const t = tela(); t.texto(900); const onde = t.chat.scrollTop; assert.equal(onde, 900); t.clica(600); t.texto(60); t.texto(60); assert.equal(t.chat.scrollTop, onde); });
test('a conversa encolheu (a linha do Pensando saiu): continua no fim', () => { const t = tela(); t.texto(900); t.chat.scrollHeight -= 36; t.chat.scrollTop = t.chat._t; t.rola(0); t.texto(300); assert.equal(t.falta(), 0); });
