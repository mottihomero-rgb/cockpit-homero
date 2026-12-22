// A tela acompanha a resposta: quem está no fim continua no fim mesmo quando chegam muitas linhas de uma vez;
// subir um pouco solta; clicar num cartão comprido não arrasta a tela; gráfico e foto que aparecem depois do texto
// também não deixam o fim para trás.
const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'), path = require('path'), vm = require('vm');
const app = fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8');
const funcao = (nome) => { const i = app.indexOf('function ' + nome + '('); assert.ok(i >= 0, nome); return app.slice(i, app.indexOf('\n}\n', i) + 3).replace(/^function (atBottom)[^\n]*\n[\s\S]*/, (t) => t.split('\n')[0] + '\n'); };
const cliqueRecente = app.match(/const clicouAgora = [^\n]*\n/)[0];
const chegada = app.match(/window\.api\.onPaneEvent\(\(ev\) => \{[\s\S]*?\n\}\);/)[0];
function tela() {
  const ouve = {}, chat = {
    clientHeight: 500, clientWidth: 700, scrollHeight: 500, _t: 0, isConnected: true, firstElementChild: null, after() {},
    get scrollTop() { return this._t; }, set scrollTop(v) { const n = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); if (n !== this._t) { this._t = n; this.mexeu = true; } },
    addEventListener(n, f) { (ouve[n] = ouve[n] || []).push(f); },
  };
  const P = { id: 'p1', chat }; let chegou, agora = 0, mexeuNasLinhas; const depois = [], tamanhos = [];
  const linha = { previousElementSibling: null }; chat.lastElementChild = linha;
  const ctx = { panes: new Map([['p1', P]]), abaAtiva: null, abaDe: () => null, console, setTimeout: (f) => depois.push(f), P, performance: { now: () => agora }, window: { api: { onPaneEvent: (f) => { chegou = f; } } },
    document: { createElement: () => ({ set innerHTML(x) { this.firstChild = { classList: { toggle() {} }, addEventListener() {} }; } }) }, ResizeObserver: class { constructor(f) { this.f = f; tamanhos.push(this); } observe(el) { this.de = el; this.f(); } disconnect() { this.de = null; } },
    MutationObserver: class { constructor(f) { mexeuNasLinhas = f; } observe() {} } };
  vm.createContext(ctx);
  // o motor mandou texto: a conversa cresce e o desenho chama o scroll(P), como no textDelta
  vm.runInContext(cliqueRecente + ['atBottom', 'ligarIrAoFim', 'scroll', 'rolarProFim'].map(funcao).join('\n') + '\nfunction receberEventoPane(ev) { P.chat.scrollHeight += ev.cresce; scroll(P); }\n' + chegada + '\nligarIrAoFim(P);', ctx);
  const quadro = () => { if (chat.mexeu) { chat.mexeu = false; for (const f of ouve.scroll) f(); } };
  mexeuNasLinhas();   // entrou uma linha na conversa: a tela passa a medir as últimas
  return { P, chat, janela: ctx.window, solta: () => { for (const f of ouve.touchend) f(); while (depois.length) depois.shift()(); quadro(); }, clicaEChega: (px) => { for (const f of ouve.click) f(); depois.shift()(); chat.scrollHeight += px; while (depois.length) depois.shift()(); quadro(); }, preenche: (px) => { chat.scrollHeight += px; ctx.scroll(P); quadro(); }, passa: (ms) => { agora += ms; }, desenha: (px) => { chat.scrollHeight += px; for (const t of tamanhos) if (t.de === linha) t.f(); quadro(); },
    texto: (px) => { chegou({ paneId: 'p1', cresce: px }); quadro(); }, rola: (px) => { chat.scrollTop += px; quadro(); }, clica: (px) => { for (const f of ouve.click) f(); chat.scrollHeight += px; while (depois.length) depois.shift()(); quadro(); }, falta: () => chat.scrollHeight - chat.scrollTop - chat.clientHeight };
}
test('muitas linhas de uma vez: a tela continua no fim', () => { const t = tela(); t.texto(40); t.texto(336); assert.equal(t.falta(), 0); t.texto(900); assert.equal(t.falta(), 0); });
test('subiu um pouco: o texto que chega não puxa de volta; no fim, acompanha de novo', () => {
  const t = tela(); t.texto(900); assert.equal(t.chat.scrollTop, 900); t.rola(-30); const onde = t.chat.scrollTop; t.texto(20); t.texto(400); assert.equal(t.chat.scrollTop, onde);
  t.rola(9999); t.texto(400); assert.equal(t.falta(), 0);
});
test('abriu um cartão comprido no clique: a tela fica onde ele clicou', () => { const t = tela(); t.texto(900); const onde = t.chat.scrollTop; assert.equal(onde, 900); t.clica(600); t.texto(60); t.texto(60); assert.equal(t.chat.scrollTop, onde); });
test('gráfico ou foto que aparece depois do texto: quem estava no fim continua no fim', () => { const t = tela(); t.passa(5000); t.texto(900); t.desenha(300); assert.equal(t.falta(), 0); });
test('gráfico que aparece depois, com ele lendo mais acima: a tela não se mexe', () => { const t = tela(); t.passa(5000); t.texto(900); t.rola(-200); const onde = t.chat.scrollTop; t.desenha(300); assert.equal(t.chat.scrollTop, onde); });
test('o que cresceu foi o cartão que ele acabou de abrir: a tela não vai para o fim', () => { const t = tela(); t.passa(5000); t.texto(900); t.clica(0); t.passa(200); const onde = t.chat.scrollTop; t.desenha(400); assert.equal(t.chat.scrollTop, onde); });
test('a conversa encolheu (a linha do Pensando saiu): continua no fim', () => { const t = tela(); t.texto(900); t.chat.scrollHeight -= 36; t.chat.scrollTop = t.chat._t; t.rola(0); t.texto(300); assert.equal(t.falta(), 0); });
test('cartão que se preenche depois, sem passar pelo motor (print da página): acompanha quem estava no fim, e não quem subiu', () => {
  const t = tela(); t.passa(5000); t.texto(900); t.preenche(376); assert.equal(t.falta(), 0); t.rola(-200); const onde = t.chat.scrollTop; t.preenche(376); assert.equal(t.chat.scrollTop, onde);
});
test('clicou com a resposta chegando: o texto que cresce é dela, e a tela continua acompanhando', () => { 
  const t = tela(); t.passa(5000); t.texto(900); t.P.busy = true; t.clicaEChega(150); t.passa(700); t.texto(300); assert.equal(t.falta(), 0);
});
test('cresceu com o dedo na tela: a conversa espera ele soltar', () => {
  const t = tela(); let dedo = true; t.janela.MV = { rolando: () => false, tocando: () => dedo }; t.passa(5000); t.texto(900); const onde = t.chat.scrollTop; t.desenha(300); assert.equal(t.chat.scrollTop, onde); dedo = false; t.solta(); assert.equal(t.falta(), 0);
});
