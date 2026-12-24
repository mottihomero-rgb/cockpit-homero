'use strict';
/* Remover conta (23/12/2026): sai a escolhida e só ela, a conversa fica, e a em uso passa para outra viva */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarContasClaude } = require(path.join(__dirname, '..', 'contas-claude.js'));

const em = (min) => new Date(Date.now() + min * 60000).toISOString();
const usoDe = (sessao) => ({ five_hour: { utilization: sessao, resets_at: em(120) }, seven_day: { utilization: 5, resets_at: em(5000) } });
const grava = (dir, email) => fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email }, hasCompletedOnboarding: true }));

function montar(t, { sai = true } = {}) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-rem-'));
  t.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
  fs.mkdirSync(path.join(HOME, '.claude', 'projects', 'proj'), { recursive: true });
  const conversa = path.join(HOME, '.claude', 'projects', 'proj', 'a.jsonl'); fs.writeFileSync(conversa, 'conversa');
  grava(HOME, 'principal@x.com');
  const usos = new Map(), chaves = new Map();
  const criar = () => criarContasClaude({
    HOME, pastaDados: () => path.join(HOME, 'dados'), EH_WIN: false, claudeBin: '/bin/claude', usuario: 'ninguem-teste', buildEnv: () => ({}),
    chaveiro: async (s) => { const v = chaves.get(s); if (!v) throw new Error('nao achei'); return v; },
    buscar: async (_u, i) => { const u = usos.get(String(i.headers.Authorization).slice(7)); return { ok: !!u, status: u ? 200 : 401, headers: { get: () => null }, json: async () => u || {} }; },
    rodarCli: async (args, o) => { if (args[1] === 'logout' && sai) { const f = path.join(o.env.CLAUDE_CONFIG_DIR || HOME, '.claude.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.oauthAccount; fs.writeFileSync(f, JSON.stringify(j)); } return { out: JSON.stringify({ type: 'result', is_error: false, result: 'pronto' }) }; },
  });
  const c = criar();
  const login = (conta, token, uso) => { chaves.set(c.servicoDe(conta), JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: 'r' + token, expiresAt: Date.now() + 8 * 3600e3 } })); usos.set(token, usoDe(uso)); };
  login({ dir: null }, 'tp', 40);
  const nova = async (email, uso) => { const n = c.nova(); grava(n.dir, email); login({ dir: n.dir }, 't' + n.id, uso); assert.equal((await c.confirmar(n.id)).ok, true); return n; };
  return { HOME, c, criar, nova, conversa, emails: (x = c) => x.estado().contas.map((k) => k.email), ativa: () => c.estado().contas.find((k) => k.ativa).email };
}

test('remove a escolhida; as outras, a em uso e as conversas ficam', async (t) => {
  const m = montar(t); const a = await m.nova('a@x.com', 10), b = await m.nova('b@x.com', 20);
  await m.c.usar(b.id);
  assert.equal((await m.c.remover(a.id)).ok, true);
  assert.deepEqual(m.emails(), ['principal@x.com', 'b@x.com']);
  assert.equal(m.ativa(), 'b@x.com');
  assert.equal(fs.existsSync(a.dir), false);
  assert.equal(fs.readFileSync(m.conversa, 'utf8'), 'conversa');
});

test('remover a em uso passa para a viva mais vazia, nunca para uma suspensa', async (t) => {
  const m = montar(t); const a = await m.nova('a@x.com', 10), b = await m.nova('b@x.com', 20), s = await m.nova('s@x.com', 1);
  await m.c.atualizarTudo(); await m.c.usar(a.id); await m.c.contaCaiu(s.id, 'suspensa');
  assert.equal(m.c.marcaDe(s.id), 'suspensa');
  await m.c.remover(a.id);
  assert.equal(m.ativa(), 'b@x.com');
  await m.c.remover(s.id);
  assert.deepEqual(m.emails(), ['principal@x.com', 'b@x.com']);
  assert.equal(m.c.marcaDe(s.id), '', 'a marca vermelha sai junto');
});

test('a principal também sai: some da lista, volta só se entrarem nela de novo', async (t) => {
  const m = montar(t); await m.nova('a@x.com', 10);
  assert.equal(m.ativa(), 'principal@x.com');
  assert.equal((await m.c.remover('principal')).ok, true);
  assert.deepEqual(m.emails(), ['a@x.com']); assert.equal(m.ativa(), 'a@x.com');
  assert.deepEqual(m.emails(m.criar()), ['a@x.com'], 'continua fora depois de reabrir');
  grava(m.HOME, 'nova@x.com'); fs.utimesSync(path.join(m.HOME, '.claude.json'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(m.emails(), ['nova@x.com', 'a@x.com']);
});

test('se o Claude não sair da principal, nada muda e o erro aparece', async (t) => {
  const m = montar(t, { sai: false }); await m.nova('a@x.com', 10);
  assert.match((await m.c.remover('principal')).error, /não saiu/);
  assert.deepEqual(m.emails(), ['principal@x.com', 'a@x.com']); assert.equal(m.ativa(), 'principal@x.com');
});

test('a cópia escondida do mesmo e-mail sai junto, e pasta recriada não ressuscita a conta', async (t) => {
  const m = montar(t); const a = await m.nova('a@x.com', 10), b = await m.nova('b@x.com', 20);
  grava(m.HOME, 'a@x.com'); fs.utimesSync(path.join(m.HOME, '.claude.json'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(m.emails(), ['a@x.com', 'b@x.com'], 'a mesma conta aparece uma vez');
  await m.c.remover('principal');
  assert.deepEqual(m.emails(), ['b@x.com']);
  assert.equal(fs.existsSync(a.dir), false);
  fs.mkdirSync(a.dir, { recursive: true }); grava(a.dir, 'a@x.com');
  assert.deepEqual(m.emails(m.criar()), ['b@x.com']);
  assert.equal(fs.existsSync(a.dir), false);
  assert.ok(fs.existsSync(b.dir));
});

test('conta que não existe devolve erro', async (t) => { assert.match((await montar(t).c.remover('xx')).error, /não encontrada/); });
