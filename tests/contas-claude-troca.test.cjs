'use strict';
/* 07/12/2026: a troca automática de conta do Claude parava de funcionar depois de um momento com todas
   as contas cheias, e uma queda de internet marcava conta boa como "entrar de novo". */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { criarContasClaude } = require(path.join(__dirname, '..', 'contas-claude.js'));

const em = (min) => new Date(Date.now() + min * 60000).toISOString();
const usoDe = (sessao, semana) => ({ five_hour: { utilization: sessao, resets_at: em(120) }, seven_day: { utilization: semana, resets_at: em(5000) } });

function montar(t, opcoes = {}) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-cc-'));
  t.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
  fs.mkdirSync(path.join(HOME, '.claude', 'projects', 'proj'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.claude', 'projects', 'proj', 'a.jsonl'), 'conversa');
  fs.writeFileSync(path.join(HOME, '.claude', 'settings.json'), '{}');
  fs.writeFileSync(path.join(HOME, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'principal@x.com' }, mcpServers: { a: { command: 'x' } } }));
  const chaves = new Map();      // "servico|dono" -> json
  const usosPorToken = new Map();// token -> corpo do /usage
  const perfis = new Map();      // token -> e-mail do /profile
  const chamadas = [];
  const cli = [];
  const c = criarContasClaude({
    HOME, pastaDados: () => path.join(HOME, 'dados'), EH_WIN: false, claudeBin: '/bin/claude', usuario: 'eu',
    buildEnv: () => ({ PATH: '/bin' }),
    chaveiro: async (servico, dono) => { const v = chaves.get(servico + '|' + dono); if (!v) throw new Error('nao achei'); return v; },
    buscar: async (url, init) => {
      const tok = String(init.headers.Authorization).replace('Bearer ', '');
      chamadas.push(tok);
      if (String(url).includes('/profile')) { const em = perfis.get(tok); return em ? { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ account: { email: em } }) } : { ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) }; }
      const corpo = usosPorToken.get(tok);
      if (!corpo) return { ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => corpo };
    },
    rodarCli: async (args, o) => { cli.push({ args, env: o.env }); return opcoes.aoRodar ? opcoes.aoRodar(args, o) : { out: '{}' }; },
    ...opcoes.extra,
  });
  const guardarLogin = (conta, token, expiraEmMin = 480) => {
    const j = JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: 'r' + token, expiresAt: Date.now() + expiraEmMin * 60000 } });
    chaves.set(c.servicoDe(conta) + '|eu', j);
  };
  return { HOME, c, chaves, usosPorToken, perfis, chamadas, cli, guardarLogin };
}

// cria uma conta extra já confirmada, como a tela faz: nova() → login → confirmar()
async function adicionar(m, email, token, uso) {
  const n = m.c.nova();
  fs.writeFileSync(path.join(n.dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email }, hasCompletedOnboarding: true }));
  m.guardarLogin({ dir: n.dir }, token);
  if (uso) m.usosPorToken.set(token, uso);
  const r = await m.c.confirmar(n.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  return n;
}

test('depois de um momento com TODAS as contas cheias, a troca automática volta a funcionar', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', usoDe(10, 95));   // principal (ativa) cheia
  const b = await adicionar(m, 'b@x.com', 'tb', usoDe(10, 96));                  // a outra também cheia
  await m.c.rodada();
  assert.equal(m.c.contaAtiva().id, 'principal', 'todas cheias: fica onde está');
  // a semana da outra virou: agora ela está livre
  m.usosPorToken.set('tb', usoDe(1, 2));
  await m.c._.lerUsoDaConta(m.c.achar(b.id), true);
  const r = await m.c.avaliar();
  assert.ok(r, 'devia trocar para a conta livre');
  assert.equal(m.c.contaAtiva().id, b.id);
});
test('renovação que falha por falta de internet não marca a conta como "entrar de novo", e a troca usa ela depois', async (t) => {
  let relogio = Date.now(), internet = false, renovados = 0;
  const emR = (min) => new Date(relogio + min * 60000).toISOString();
  let mm;
  const m = montar(t, { extra: { agora: () => relogio }, aoRodar: (args, o) => {
    if (!internet) return { out: '{"is_error":true,"result":"API Error: Can\'t reach the API server — check your internet or DNS (ENOTFOUND)"}' };
    renovados++; mm.guardarLogin({ dir: o.env.CLAUDE_CONFIG_DIR }, 'tb2', (relogio - Date.now()) / 60000 + 480); mm.usosPorToken.set('tb2', { five_hour: null, seven_day: { utilization: 2, resets_at: emR(5000) } });
    return { out: '{}' };
  } });
  mm = m;
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', { five_hour: null, seven_day: { utilization: 100, resets_at: emR(5000) } });
  const a = await adicionar(m, 'a@x.com', 'ta', { five_hour: null, seven_day: { utilization: 50, resets_at: emR(5000) } });
  const b = await adicionar(m, 'b@x.com', 'tb', { five_hour: null, seven_day: { utilization: 100, resets_at: emR(24 * 60) } });
  m.c.usar(a.id);
  await m.c.rodada();
  relogio += 3 * 3600e3;
  m.guardarLogin({ dir: b.dir }, 'tb', -10);
  await m.c.rodada();
  const eb = () => m.c.estado().contas.find(c => c.id === b.id);
  assert.equal(eb().precisaEntrar, false, 'sem internet não é login morto');
  internet = true; relogio += 24 * 3600e3;
  const r = await m.c.limiteBateu(a.id);
  assert.ok(r, 'trocou');
  assert.equal(m.c.contaAtiva().id, b.id);
  assert.equal(renovados >= 1, true);
});
test('login que o CLI diz que não renova mais não recebe o trabalho', async (t) => {
  const m = montar(t, { aoRodar: () => ({ out: '{"is_error":true,"result":"Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`"}' }) });
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', { five_hour: null, seven_day: { utilization: 95, resets_at: new Date(Date.now() + 3e8).toISOString() } });
  const b = await adicionar(m, 'b@x.com', 'tb', null);
  m.guardarLogin({ dir: b.dir }, 'tb', -10);
  await m.c.rodada();
  assert.equal(m.c.contaAtiva().id, 'principal', 'não troca para conta com login morto');
  assert.equal(m.c.estado().contas.find(c => c.id === b.id).precisaEntrar, true);
});
