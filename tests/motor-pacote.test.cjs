'use strict';
// 15/12/2026: o Claude 2.1.347 passou a vir dentro de um pacote (claude.app). Copiar so o
// arquivo de dentro quebrava a assinatura e o macOS matava o motor (codigo 137): todo chat
// dizia "o motor nao estava no ar". Estes testes guardam a regra nova.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const trecho = (ini, fim) => { const a = SRC.indexOf(ini); const b = SRC.indexOf(fim, a); assert.ok(a >= 0 && b > a, 'trecho ' + ini); return SRC.slice(a, b); };
const helpers = new Function(
  trecho('const pacoteDoClaude', 'const COPIA_DO_PACOTE') + '; return { pacoteDoClaude, precisaCopiar };')();

test('motor em pacote: reconhece o arquivo de dentro do claude.app', () => {
  const p = '/u/.local/share/claude/versions/bundles/2.1.347@x/claude.app/Contents/MacOS/claude';
  assert.strictEqual(helpers.pacoteDoClaude(p), '/u/.local/share/claude/versions/bundles/2.1.347@x/claude.app');
  assert.strictEqual(helpers.pacoteDoClaude('/u/.local/share/claude/versions/2.1.346'), null);
});

test('motor em pacote: copia solta com mesma data e tamanho ainda precisa ser refeita', () => {
  const st = { size: 10, mtimeMs: 1000 };
  assert.strictEqual(!!helpers.precisaCopiar(st, st, '/x/claude.app', false), true, 'a copia quebrada de 14/12 nao pode passar');
  assert.strictEqual(!!helpers.precisaCopiar(st, st, '/x/claude.app', true), false, 'atalho certo: nao recopia');
  assert.strictEqual(!!helpers.precisaCopiar(st, st, null, false), false, 'sem pacote: regra antiga');
  assert.strictEqual(!!helpers.precisaCopiar(null, st, null, false), true);
});

test('motor em pacote: copia o pacote inteiro e confere se abre antes de confiar', () => {
  const sync = trecho('function usarClaudeDeCaminhoFixo()', 'async function usarClaudeDeCaminhoFixoAsync');
  assert.match(sync, /fs\.cpSync\(pacote, meio, COPIA_DO_PACOTE\)/);
  assert.match(sync, /fs\.symlinkSync\(/);
  assert.match(sync, /conferirMotorFixo\(\)/);
  assert.match(sync, /CLAUDE_BIN = CLAUDE_ORIGINAL/, 'falhou: volta pro Claude original');
  const conf = trecho('async function conferirMotorFixo', 'function usarClaudeDeCaminhoFixo()');
  assert.match(conf, /'--version'/);
  assert.match(conf, /CLAUDE_BIN = CLAUDE_ORIGINAL/);
  assert.match(SRC, /preserveTimestamps: true/, 'sem a data igual ele recopiaria 310 MB a cada abertura');
});
