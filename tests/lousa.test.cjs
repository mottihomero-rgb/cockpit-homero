// Lousa: o motor (troca de um trecho, guarda em disco) e as ligações que somem sem avisar
const { test } = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const raiz = path.join(__dirname, '..'), ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8'), M = require('../lousa-motor.js');
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lousa-'));
const base = { antes: 'a ', trecho: 'b', depois: ' c', pedido: 'muda' };

test('a marca que cola o texto na fala é a mesma na tela e no motor, e sai do que ele vê', () => {
  assert.ok(ler('renderer/lousa.js').includes("const LS_MARCA = " + JSON.stringify(M.MARCA).replace(/"/g, "'") + ';'));
  assert.equal(M.semLousa('oi' + M.MARCA + 'texto'), 'oi'); assert.equal(M.semLousa('oi'), 'oi'); assert.equal(M.semLousa(null), null);
});
test('pedido incompleto ou grande demais não chega na IA', () => {
  assert.equal(M.validar(base), '');
  for (const d of [null, {}, { ...base, trecho: ' ' }, { ...base, pedido: '' }, { ...base, trecho: 'x'.repeat(60001) }, { ...base, conversa: 3 }]) assert.notEqual(M.validar(d), '');
});
test('o trecho vai marcado no meio do texto, e a volta entra limpa', () => {
  assert.ok(M.montarPedido(base).includes('a ⁅b⁆ c'));
  assert.equal(M.lerResposta(' ⁅novo⁆\n', 'b'), 'novo'); assert.equal(M.lerResposta('[APAGAR]', 'b'), '');
  assert.equal(M.lerResposta('```markdown\nnovo\n```', 'b'), 'novo'); assert.equal(M.lerResposta('```js\nx\n```', '```js\ny\n```'), '```js\nx\n```');
});
test('a edição do trecho roda sem ferramenta e sem gravar conversa', () => {
  const a = M.args(); assert.equal(a[a.indexOf('--tools') + 1], ''); assert.ok(a.includes('--no-session-persistence') && a.includes('--strict-mcp-config'));
});
test('guarda, acha pelos atalhos e nunca passa de 40 versões', () => {
  const p = pasta(), versoes = Array.from({ length: 50 }, (_, i) => 'v' + i);
  assert.ok(M.gravarLousa(p, { id: 'lousa0001', titulo: 'T', versoes, i: 49, apelidos: ['apelido01'], blocos: ['bloco0001'] }).ok);
  for (const id of ['lousa0001', 'apelido01', 'bloco0001']) { const o = M.lerLousa(p, id); assert.equal(o.versoes.length, 40); assert.equal(o.versoes[o.i], 'v49'); }
  fs.rmSync(p, { recursive: true });
});
test('número de lousa com caminho não lê nem grava fora da pasta', () => {
  const p = pasta(); assert.equal(M.lerLousa(p, '../../segredo'), null);
  assert.ok(M.gravarLousa(p, { id: '../fora0001', versoes: ['x'] }).error); assert.deepEqual(fs.readdirSync(p), []); fs.rmSync(p, { recursive: true });
});
test('o motor vai no app e os canais existem no Mac, no celular e no time', () => {
  assert.ok(JSON.parse(ler('package.json')).build.files.includes('lousa-motor.js'));
  for (const c of ['lousa:ler', 'lousa:gravar']) for (const f of ['main.js', 'preload.js', 'renderer/web.js', 'servidor-web.js', 'equipe-servidor.js'].filter((f) => fs.existsSync(path.join(raiz, f)))) assert.ok(ler(f).includes("'" + c + "'"), c + ' em ' + f);
  for (const f of ['renderer/index.html', 'renderer/index-web.html']) assert.ok(/lousa\.css/.test(ler(f)) && /lousa\.js/.test(ler(f)), f);
});
test('no telefone as regras ficam presas à medida: o time no computador carrega o mesmo celular.css', () => {
  const css = ler('renderer/lousa.css'), i = css.indexOf('@media (max-width: 820px)'), j = css.indexOf('celular.css"');
  assert.ok(i > 0 && j > i);
});
test('selecionar mostra só o ícone; a janelinha abre no clique dele', () => {
  const js = ler('renderer/lousa.js'), olha = js.slice(js.indexOf('function lsOlharSelecao'), js.indexOf('function lsPosicionar'));
  assert.ok(olha.includes('V.icone.hidden = false') && !olha.includes('V.caixa.hidden = false'));
});
