'use strict';
/* Time (PC Windows): cada conta é um arquivo "token". A pasta que ganhou o token entra sozinha na roda,
   token que não responde fica fora, e uma conta volta a ser usada quando o limite dela vira. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-cct-'));
const BASE = path.join(RAIZ, 'base');
process.env.COCKPIT_CONTAS_ARQUIVO = '1';
process.env.COCKPIT_EQUIPE_BASE = BASE;
const { criarContasClaude } = require(path.join(__dirname, '..', 'contas-claude.js'));

let data = 1000;   // cada gravação de token com uma data própria
function gravarToken(arq, token) { fs.writeFileSync(arq, token + '\n'); data += 10; fs.utimesSync(arq, data, data); }

test('Windows com token em arquivo: adota a pasta, pula token ruim e volta à conta quando o limite vira', async (t) => {
  t.after(() => fs.rmSync(RAIZ, { recursive: true, force: true }));
  const pasta = (n) => path.join(BASE, 'contas', n);
  for (const n of ['a-ruim', 'b-boa', 'c-sem-token']) fs.mkdirSync(pasta(n), { recursive: true });
  gravarToken(path.join(BASE, 'token-longo'), 'tok-principal');
  let relogio = Date.now(); const testados = [];
  const c = criarContasClaude({
    HOME: path.join(RAIZ, 'casa'), pastaDados: () => path.join(BASE, 'dados-app'), EH_WIN: true, claudeBin: 'claude', usuario: 'eu',
    buildEnv: () => ({ PATH: '' }), agora: () => relogio,
    buscar: async () => ({ ok: false, status: 403, headers: { get: () => null } }),
    rodarCli: async (args, o) => {
      const tok = o.env.CLAUDE_CODE_OAUTH_TOKEN; testados.push(tok);
      return { out: JSON.stringify(/ruim/.test(tok) ? { is_error: true, result: 'API Error: 401 authentication_error' } : { is_error: false, result: 'pronto' }) };
    },
  });
  assert.deepEqual(c.todas().map((x) => x.id), ['principal'], 'pasta sem token não entra');

  gravarToken(path.join(pasta('a-ruim'), 'token'), 'tok-ruim');
  gravarToken(path.join(pasta('b-boa'), 'token'), 'tok-boa');
  assert.deepEqual(c.todas().map((x) => x.id), ['principal', 'a-ruim', 'b-boa'], 'entram sem reiniciar');
  const registro = JSON.parse(fs.readFileSync(path.join(BASE, 'dados-app', 'contas-claude.json'), 'utf8'));
  assert.deepEqual(registro.extras.map((e) => e.nome), ['a-ruim', 'b-boa'], 'ficam no registro com o nome');

  assert.equal((await c.limiteBateu('principal')).para, 'b-boa', 'o token ruim não recebe o trabalho');
  assert.equal(c.envDaConta(c.contaAtiva(), {}).CLAUDE_CODE_OAUTH_TOKEN, 'tok-boa');

  assert.equal(await c.limiteBateu('b-boa'), null, 'todas cheias: fica onde está');
  relogio += 16 * 60000;
  assert.equal((await c.limiteBateu('b-boa')).para, 'principal', 'o limite da principal virou: volta para ela');
  relogio += 16 * 60000;
  assert.equal((await c.limiteBateu('principal')).para, 'b-boa', 'e depois de novo para a outra');

  // o dono entrou de novo na conta ruim: vale na hora, sem esperar o teste antigo vencer
  await c.limiteBateu('b-boa');
  gravarToken(path.join(pasta('a-ruim'), 'token'), 'tok-novo');
  c.todas();
  assert.equal((await c.avaliar()).para, 'a-ruim');

  assert.ok(!/tok-/.test(JSON.stringify(c.estado()) + fs.readFileSync(path.join(BASE, 'dados-app', 'contas-claude.json'), 'utf8')), 'token nunca vai para o registro nem para a tela');
  assert.match(c.nova().error, /só no Mac/);
});
