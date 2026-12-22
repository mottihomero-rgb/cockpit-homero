'use strict';
/* conta suspensa ou sem login: fica marcada no registro, não recebe trabalho e a troca é feita sozinha */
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

const FRASE_SUSPENSA = "Your account is on hold and can't use Claude Code.";
const resposta = (texto, erro = true) => ({ out: JSON.stringify({ type: 'result', is_error: erro, result: texto }) });
const semana = (pct) => ({ five_hour: null, seven_day: { utilization: pct, resets_at: em(5000) } });
const ver = (m, id) => m.c.estado().contas.find((c) => c.id === id);

test('renovação que responde "conta suspensa" marca, grava no registro e não tenta de novo', async (t) => {
  const m = montar(t, { aoRodar: () => resposta(FRASE_SUSPENSA) });
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
  const b = await adicionar(m, 'b@x.com', 'tb', null);
  m.guardarLogin({ dir: b.dir }, 'tb', -10);
  await m.c.rodada();
  assert.equal(ver(m, b.id).estado, 'suspensa');
  assert.equal(ver(m, b.id).sessao, null, 'sem número de uso (0% pareceria a mais livre)');
  assert.match(fs.readFileSync(path.join(m.HOME, 'dados', 'contas-claude.json'), 'utf8'), /"suspensa"/, 'vale depois de reabrir');
  const antes = m.cli.length;
  await m.c.rodada(); await m.c.atualizarTudo();
  assert.equal(m.cli.length, antes, 'conta marcada não é renovada de novo');
});

test('internet caída e limite cheio não marcam a conta', async (t) => {
  for (const texto of ["API Error: Can't reach the API server (ENOTFOUND)", "You've hit your session limit · resets 11pm"]) {
    const m = montar(t, { aoRodar: () => resposta(texto) });
    m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
    const b = await adicionar(m, 'b@x.com', 'tb', null);
    m.guardarLogin({ dir: b.dir }, 'tb', -10);
    await m.c.rodada();
    assert.equal(ver(m, b.id).estado, '', texto);
  }
});

test('leitura de uso recusada (401) na conta em uso não marca: a prova é o erro no chat', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp');   // sem uso cadastrado: o /usage responde 401
  await m.c.rodada();
  assert.equal(ver(m, 'principal').estado, '');
  assert.equal(m.cli.length, 0, 'a conta em uso nunca é renovada por fora');
});

test('a conta em uso cai no chat: troca mesmo abaixo de 90%, também a principal', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
  const b = await adicionar(m, 'b@x.com', 'tb', semana(95));   // acima de 90%, mas viva
  await m.c.contaCaiu('principal', 'login');
  assert.equal(m.c.contaAtiva().id, b.id);
  assert.equal(ver(m, 'principal').precisaEntrar, true);
  // login novo (outra credencial) limpa a marca
  m.guardarLogin({ dir: null }, 'tp-novo'); m.usosPorToken.set('tp-novo', semana(5));
  await m.c.rodada();
  assert.equal(ver(m, 'principal').estado, '');
});

test('com a troca automática desligada a conta é marcada e nada muda', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
  await adicionar(m, 'b@x.com', 'tb', semana(10));
  await m.c.ligarAuto(false);
  await m.c.contaCaiu('principal', 'suspensa');
  assert.equal(m.c.contaAtiva().id, 'principal');
  assert.equal(ver(m, 'principal').suspensa, true);
});

test('"Usar" testa a conta antes: suspensa ou muda não assume o lugar', async (t) => {
  let diz = resposta(FRASE_SUSPENSA);
  const m = montar(t, { aoRodar: () => diz });
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
  const b = await adicionar(m, 'b@x.com', 'tb', semana(10));
  const c = await adicionar(m, 'c@x.com', 'tc', semana(10));
  assert.deepEqual(await m.c.usar(b.id), { error: 'Conta suspensa.' });
  diz = resposta("API Error: Can't reach the API server (ENOTFOUND)");
  assert.deepEqual(await m.c.usar(c.id), { error: 'A conta não respondeu.' });
  assert.equal(ver(m, c.id).estado, '');
  assert.equal(m.c.contaAtiva().id, 'principal');
  diz = resposta('pronto', false);
  assert.deepEqual(await m.c.usar(c.id), { ok: true });
  assert.equal(m.c.contaAtiva().id, c.id);
});

test('conta suspensa é testada de novo a cada 6 horas e volta sozinha quando liberam', async (t) => {
  let hora = Date.now(), diz = resposta(FRASE_SUSPENSA);
  const m = montar(t, { aoRodar: () => diz, extra: { agora: () => hora } });
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(10));
  const b = await adicionar(m, 'b@x.com', 'tb', semana(10));
  await m.c.contaCaiu('principal', 'suspensa');
  assert.equal(m.c.contaAtiva().id, b.id);
  const testes = () => m.cli.filter((c) => c.args[0] === '-p').length; const antes = testes();
  await m.c.rodada(); assert.equal(testes(), antes, 'antes das 6 horas não pergunta');
  hora += 6 * 3600000 + 1000; await m.c.rodada();
  assert.equal(testes(), antes + 1); assert.equal(ver(m, 'principal').suspensa, true, 'continua suspensa');
  await m.c.rodada(); assert.equal(testes(), antes + 1, 'uma vez por período');
  hora += 6 * 3600000 + 1000; diz = resposta('pronto', false); await m.c.rodada();
  assert.equal(ver(m, 'principal').estado, '', 'respondeu: a marca sai');
});

test('vários chats batem o limite juntos: todos ficam sabendo da troca', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp'); m.usosPorToken.set('tp', semana(95));
  const b = await adicionar(m, 'b@x.com', 'tb', semana(10));
  // quem segue o trabalho olha, no fim da promessa, se a conta em uso já é outra
  const chats = await Promise.all([1, 2, 3].map(() => m.c.limiteBateu('principal').then(() => m.c.contaAtiva().id)));
  assert.deepEqual(chats, [b.id, b.id, b.id]);
});

test('conector tirado da principal não volta pela cópia antiga de uma conta extra; o que nasce depois sobe', async (t) => {
  const m = montar(t);
  m.guardarLogin({ dir: null }, 'tp');
  const n = m.c.nova(); const arqP = path.join(m.HOME, '.claude.json'), arqE = path.join(n.dir, '.claude.json');
  const poe = (arq, muda) => { const o = JSON.parse(fs.readFileSync(arq, 'utf8')); muda(o); fs.writeFileSync(arq, JSON.stringify(o)); };
  const nomes = (arq) => Object.keys(JSON.parse(fs.readFileSync(arq, 'utf8')).mcpServers || {}).sort();
  fs.writeFileSync(arqE, JSON.stringify({ oauthAccount: { emailAddress: 'b@x.com' }, hasCompletedOnboarding: true, mcpServers: { a: { command: 'x' }, tirado: { command: 'y' } } }));
  fs.rmSync(path.join(n.dir, 'cockpit-conectores.json'), { force: true });   // versão antiga: não guardava os nomes
  m.guardarLogin({ dir: n.dir }, 'tb'); assert.equal((await m.c.confirmar(n.id)).ok, true);
  m.c.juntarConectores();
  assert.deepEqual(nomes(arqP), ['a']); assert.deepEqual(nomes(arqE), ['a']);
  poe(arqE, (o) => { o.mcpServers.novo = { command: 'z' }; });
  m.c.juntarConectores();
  assert.deepEqual(nomes(arqP), ['a', 'novo']);
  poe(arqP, (o) => { delete o.mcpServers.novo; });
  m.c.juntarConectores();
  assert.deepEqual([nomes(arqP), nomes(arqE)], [['a'], ['a']]);
});
