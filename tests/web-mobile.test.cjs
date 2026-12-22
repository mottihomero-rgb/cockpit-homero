'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { once } = require('node:events');
const WebSocket = require('ws');
const { criar } = require('../servidor-web');

async function servidor(t, extras = {}) {
  const calls = [], term = [], ouvintes = new Set();
  const s = criar({ pastaRenderer: path.resolve(__dirname, '../renderer'), porta: 0,
    senha: 'senha-apenas-de-teste', somenteTailscale: true, ouvintes,
    handlers: {
      'sessions:history': (e, arg) => { calls.push({ e, arg }); return 'mesmo histórico'; },
      'term:run': (e, arg) => { term.push({ e, arg }); return { ok: true }; },
    }, ...extras });
  await s.pronto; t.after(() => s.fechar());
  const origin = 'http://127.0.0.1:' + s.servidor.address().port;
  // a senha vai no CORPO do POST: dentro do endereço ela ficaria no histórico do Safari
  const tentar = (senha, cookie) => fetch(origin + '/entrar', { method: 'POST', redirect: 'manual',
    headers: cookie ? { Cookie: cookie } : {}, body: new URLSearchParams({ s: senha }) });
  const login = async () => {
    const r = await tentar('senha-apenas-de-teste');
    assert.equal(r.status, 302); return r.headers.get('set-cookie').split(';')[0];
  };
  return { s, origin, login, tentar, calls, term, ouvintes };
}

test('Tailscale userspace chega ao login por loopback, sem abrir uma porta na LAN', async t => {
  const { s, origin } = await servidor(t);
  assert.equal(s.servidor.address().address, '127.0.0.1');
  const r = await fetch(origin);
  assert.equal(r.status, 200); assert.match(await r.text(), /Senha do Cockpit/);
  assert.equal(s.endereco, '', 'não inventar endereço da LAN quando o Tailscale estiver desligado');
  const manifest = await (await fetch(origin + '/manifest.json')).json();
  assert.equal(manifest.display, 'standalone'); assert.equal(manifest.start_url, '/');
  const protegido = await (await fetch(origin + '/app.js', { headers: { 'X-Forwarded-For': '100.64.0.1', 'Tailscale-User-Login': 'falso' } })).text();
  assert.match(protegido, /Senha do Cockpit/);
});

test('WebSocket exige sessão e mesma origem; desligar remove todos os telefones', async t => {
  const { s, origin, login, calls, ouvintes } = await servidor(t);
  const cookie = await login(), url = origin.replace('http:', 'ws:') + '/ws';
  for (const headers of [{ Origin: origin }, { Origin: 'http://site-estranho.test', Cookie: cookie }]) {
    const ws = new WebSocket(url, { headers });
    const [code] = await once(ws, 'close'); assert.equal(code, 1008);
  }
  assert.equal(calls.length, 0);
  const ws = new WebSocket(url, { headers: { Origin: origin, Cookie: cookie } });
  await once(ws, 'open');
  const resposta = once(ws, 'message');
  ws.send(JSON.stringify({ tipo: 'chamada', id: 7, nome: 'sessions:history', arg: 'conversa' }));
  assert.equal(JSON.parse(String((await resposta)[0])).resposta, 'mesmo histórico');
  assert.equal(calls[0].e.remoto, true); assert.equal(ouvintes.size, 1);
  const fim = once(ws, 'close'); s.fechar();
  assert.equal((await fim)[0], 1001); assert.equal(ouvintes.size, 0);
});

test('Senha certa nunca fica trancada, senha no endereço não entra e login continua após 8 horas', async t => {
  const { origin, login, tentar, calls } = await servidor(t);
  const cookie = await login();
  for (let i = 0; i < 5; i++) assert.equal((await tentar('errada')).status, 401);
  assert.equal((await tentar('errada')).status, 429, 'insistir no erro continua trancando');
  assert.equal((await tentar('senha-apenas-de-teste')).status, 302, 'o dono entra mesmo depois dos erros');
  const velho = await fetch(origin + '/entrar?s=senha-apenas-de-teste', { redirect: 'manual' });
  assert.equal(velho.status, 302); assert.equal(velho.headers.get('set-cookie'), null, 'senha no endereço não vale');
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers: { Origin: origin, Cookie: cookie } });
  await once(ws, 'open');
  const agora = Date.now(); t.mock.method(Date, 'now', () => agora + 9 * 60 * 60 * 1000);
  const resposta = once(ws, 'message'); ws.send(JSON.stringify({ tipo: 'chamada', id: 1, nome: 'sessions:history' }));
  assert.equal(JSON.parse(String((await resposta)[0])).resposta, 'mesmo histórico');
  assert.equal(calls.length, 1); ws.close();
});

test('Login salvo sobrevive ao reinicio e ao tempo; disco nao guarda senha nem cookie utilizavel', async t => {
  const dir = pastaTemp(t, 'ck-login-');
  const arquivoSessoes = path.join(dir, 'sessoes.json');
  const a = await servidor(t, { arquivoSessoes });
  const entrada = await a.tentar('senha-apenas-de-teste');
  const cookie = entrada.headers.get('set-cookie').split(';')[0];
  assert.match(entrada.headers.get('set-cookie'), /Max-Age=34560000; HttpOnly; SameSite=Strict/);
  const gravado = fs.readFileSync(arquivoSessoes, 'utf8');
  assert.ok(!gravado.includes(cookie.slice(3)) && !gravado.includes('senha-apenas-de-teste'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(arquivoSessoes).mode & 0o777, 0o600);
  a.s.fechar(); await once(a.s.servidor, 'close');
  const b = await servidor(t, { arquivoSessoes });
  t.mock.method(Date, 'now', () => 20000000000000);
  const r = await fetch(b.origin, { headers: { Cookie: cookie } });
  assert.doesNotMatch(await r.text(), /Senha do Cockpit/);
  assert.match(r.headers.get('set-cookie'), /Max-Age=34560000/);
  const roubado = 'ck=' + JSON.parse(gravado).sessoes[0];
  assert.match(await (await fetch(b.origin, { headers: { Cookie: roubado } })).text(), /Senha do Cockpit/);
});

test('Sair revoga so este aparelho, fecha seu WebSocket e nao volta depois de reiniciar', async t => {
  const arquivoSessoes = path.join(pastaTemp(t, 'ck-sair-'), 'sessoes.json');
  const a = await servidor(t, { arquivoSessoes });
  const cookie = await a.login(), outro = await a.login();
  const ws = new WebSocket(a.origin.replace('http:', 'ws:') + '/ws', { headers: { Origin: a.origin, Cookie: cookie } });
  await once(ws, 'open');
  assert.equal((await fetch(a.origin + '/sair', { headers: { Cookie: cookie } })).status, 405);
  assert.equal((await fetch(a.origin + '/sair', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://estranho.test' } })).status, 403);
  assert.doesNotMatch(await (await fetch(a.origin, { headers: { Cookie: cookie } })).text(), /Senha do Cockpit/);
  const fechou = once(ws, 'close');
  const r = await fetch(a.origin + '/sair', { method: 'POST', redirect: 'manual', headers: { Cookie: cookie, Origin: a.origin } });
  assert.equal(r.status, 303); assert.match(r.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await fechou)[0], 1008);
  a.s.fechar(); await once(a.s.servidor, 'close');
  const b = await servidor(t, { arquivoSessoes });
  assert.match(await (await fetch(b.origin, { headers: { Cookie: cookie } })).text(), /Senha do Cockpit/);
  assert.doesNotMatch(await (await fetch(b.origin, { headers: { Cookie: outro } })).text(), /Senha do Cockpit/);
});

test('Trocar senha invalida login salvo e falha ao gravar nunca informa login concluido', async t => {
  const dir = pastaTemp(t, 'ck-senha-'), arquivoSessoes = path.join(dir, 'sessoes.json');
  const a = await servidor(t, { arquivoSessoes }); const cookie = await a.login();
  a.s.fechar(); await once(a.s.servidor, 'close');
  const b = await servidor(t, { arquivoSessoes, senha: 'nova-senha-de-teste' });
  assert.match(await (await fetch(b.origin, { headers: { Cookie: cookie } })).text(), /Senha do Cockpit/);
  const c = await servidor(t, { arquivoSessoes: dir }); // alvo e um diretorio: rename deve falhar
  const falhou = await c.tentar('senha-apenas-de-teste');
  assert.equal(falhou.status, 503); assert.equal(falhou.headers.get('set-cookie'), null);
});

test('Telefone só alcança os comandos da tela dele, e cookie de outro site não derruba a sessão', async t => {
  const { origin, login, term } = await servidor(t);
  // 'track=abc123' tem 'ck=' dentro: a busca solta lia esse valor e pedia senha de novo
  const cookie = 'track=abc123; ' + await login();
  assert.doesNotMatch(await (await fetch(origin, { headers: { Cookie: cookie } })).text(), /Senha do Cockpit/);
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers: { Origin: origin, Cookie: cookie } });
  await once(ws, 'open');
  const pedir = async (nome, arg) => {
    const r = once(ws, 'message'); ws.send(JSON.stringify({ tipo: 'chamada', id: 1, nome, arg }));
    return JSON.parse(String((await r)[0]));
  };
  assert.equal((await pedir('sessions:history', 'conversa')).resposta, 'mesmo histórico');
  assert.match((await pedir('term:run', { linha: 'rm -rf ~' })).resposta.error, /só funciona no Mac/);
  assert.equal(term.length, 0, 'abrir terminal no Mac não passa pelo celular');
  ws.close();
});

// os pedidos de verdade que o navegador mandou (sem a batida que confere o cano)
const pedidos = ws => ws.sent.filter(m => m.nome !== 'cano:batida');

const gavetaFalsa = () => { const g = new Map(); return { getItem: k => g.get(k) ?? null, setItem: (k, v) => g.set(k, v) }; };
function ponte({ versao = '', naTela = {}, gaveta = gavetaFalsa() } = {}) {
  const sockets = [], timers = new Map(), prazos = new Map(), events = [], listeners = {}, urls = [];
  let seq = 0;
  class Socket {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    send(txt) { this.sent.push(JSON.parse(txt)); }
    abrir() { this.readyState = 1; this.onopen(); }
    fechar(code = 1006, reason = '') { this.readyState = 3; this.onclose({ code, reason }); }
    mensagem(m) { this.onmessage({ data: JSON.stringify(m) }); }
  }
  const window = { dispatchEvent: e => events.push(e), addEventListener: (k, f) => { listeners[k] = f; } };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../renderer/web.js'), 'utf8'), {
    window, WebSocket: Socket, CustomEvent: class { constructor(type, x) { this.type = type; this.detail = x?.detail; } },
    document: { body: { classList: { add() {}, remove() {} } }, addEventListener() {},
      documentElement: { dataset: { v: versao }, classList: { contains: () => false } }, querySelector: () => naTela.anexo || null },
    sessionStorage: gaveta,
    location: { protocol: 'http:', host: 'teste', replace: u => urls.push(u) },
    setTimeout: (f, ms) => { const id = ++seq; timers.set(id, f); prazos.set(id, ms); return id; }, clearTimeout: id => timers.delete(id),
  });
  // religa como o iPhone faz quando a internet volta, e o servidor se apresenta
  const voltar = (instancia) => {
    listeners.online(); const ws = sockets.at(-1); ws.abrir();
    if (instancia) ws.mensagem({ tipo: 'ola', instancia });
    return ws;
  };
  return { api: window.api, cano: window.CANO, sockets, timers, prazos, events, urls, listeners, voltar };
}

/* 22/12: antes, queda = pedido jogado fora. Agora ele espera a conexao, vai sozinho e nao roda duas vezes. */
test('Pedido feito sem conexão espera e vai quando volta; o prazo só corre com conexão', async () => {
  const b = ponte(); const p = b.api.paneSend({ text: 'escrito sem internet' });
  assert.ok(![...b.timers.keys()].some(id => b.prazos.get(id) === 120000), 'sem conexão o prazo não conta');
  b.sockets[0].abrir(); b.sockets[0].mensagem({ tipo: 'ola', instancia: 'a' });
  const [pedido] = pedidos(b.sockets[0]);
  assert.equal(pedidos(b.sockets[0]).length, 1); assert.ok(pedido.vez, 'vai com número próprio');
  b.sockets[0].mensagem({ tipo: 'resposta', id: pedido.id, resposta: true });
  assert.equal(await p, true);
});

test('Duas quedas seguidas reenviam com o mesmo número, e sessão expirada volta ao login preservando rascunhos', async () => {
  const b = ponte(); b.sockets[0].abrir(); b.sockets[0].mensagem({ tipo: 'ola', instancia: 'a' });
  const p = b.api.paneSend({ text: 'uma vez' });
  const vez = pedidos(b.sockets[0])[0].vez;
  for (let n = 0; n < 2; n++) {
    b.sockets.at(-1).fechar();
    const ws = b.voltar();
    assert.equal(ws.sent.length, 0, 'primeiro espera saber se o servidor é o mesmo');
    ws.mensagem({ tipo: 'ola', instancia: 'a' });
    assert.deepEqual(pedidos(ws).map(m => m.vez), [vez]);
  }
  const ws = b.sockets.at(-1);
  ws.mensagem({ tipo: 'resposta', id: pedidos(ws)[0].id, resposta: true });
  assert.equal(await p, true);
  ws.fechar(1008, 'sessao expirou');
  assert.equal(b.events.at(-1).type, 'cockpit:salvar-rascunhos'); assert.deepEqual(b.urls, ['/']);
});

test('Servidor reiniciado: o que tinha saído não repete; o que nunca saiu vai', async () => {
  const b = ponte(); b.sockets[0].abrir(); b.sockets[0].mensagem({ tipo: 'ola', instancia: 'a' });
  const saiu = b.api.paneSend({ text: 'saiu' });
  const erro = assert.rejects(saiu, e => e.incerto === true && /Confira a conversa/.test(e.message));
  b.sockets[0].fechar();
  b.api.paneSend({ text: 'nunca saiu' });
  const ws = b.voltar('b'); await erro;
  assert.deepEqual(pedidos(ws).map(m => m.arg.text), ['nunca saiu']);
});

test('Parar com mais de 30 s de queda volta com erro em vez de ir atrasado', async () => {
  const b = ponte(); b.sockets[0].abrir(); b.sockets[0].mensagem({ tipo: 'ola', instancia: 'a' });
  b.sockets[0].fechar();
  const parar = b.api.paneInterrupt({ paneId: 'p1' });
  const erro = assert.rejects(parar, /conexão caiu/);
  const [id] = [...b.timers.keys()].filter(k => b.prazos.get(k) > 20000 && b.prazos.get(k) <= 30000);
  b.timers.get(id)(); await erro;
  assert.equal(pedidos(b.voltar('a')).length, 0);
});

/* 22/12: depois de uma atualização, a página que já estava aberta se troca sozinha, com o texto guardado. */
test('A página diz a versão ao ligar; com algo que não volta, liga sem dizer e fica como está', async () => {
  const b = ponte({ versao: 'a1b2c3' });
  assert.match(b.sockets[0].url, /\/ws\?ola=a1b2c3$/);
  assert.match(ponte({ versao: 'a1b2c3', naTela: { anexo: {} } }).sockets[0].url, /\?ola=$/, 'anexo que ainda não foi enviado');
  b.sockets[0].abrir(); b.sockets[0].mensagem({ tipo: 'ola', instancia: 'a' });
  b.api.paneSend({ text: 'no meio' }).catch(() => {}); b.sockets[0].fechar();
  assert.match(b.voltar().url, /\?ola=$/, 'mensagem no meio do caminho');
});
test('Mandada trocar de versão: guarda o que estava escrito, abre de novo e não entra em roda', () => {
  const gaveta = gavetaFalsa(), b = ponte({ versao: 'velha', gaveta });
  b.sockets[0].abrir(); b.sockets[0].fechar(1008, 'sessao: a tela mudou de versao');
  assert.equal(b.events.at(-1).type, 'cockpit:salvar-rascunhos'); assert.deepEqual(b.urls, ['/']);
  assert.match(ponte({ versao: 'velha', gaveta }).sockets[0].url, /\?ola=$/, 'acabou de trocar: não pede outra vez');
});
test('Servidor: página de outra versão (ou de antes de existir versão) é mandada abrir de novo; a de agora fica', async t => {
  const { origin, login } = await servidor(t); const cookie = await login();
  const v = /<html data-v="([a-f0-9]{12})"/.exec(await (await fetch(origin, { headers: { Cookie: cookie } })).text())[1];
  const navegador = 'Mozilla/5.0 (iPhone)';
  const ligar = async (cauda, ua) => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws' + cauda, { headers: { Origin: origin, Cookie: cookie, ...(ua ? { 'User-Agent': ua } : {}) } });
    const fim = once(ws, 'close').then(([codigo, motivo]) => codigo + ' ' + motivo), r = await Promise.race([fim, new Promise(ok => setTimeout(() => ok('ligada'), 150))]);
    ws.terminate(); return r;
  };
  assert.match(await ligar('', navegador), /^1008 sessao/); assert.match(await ligar('?ola=abcabcabcabc', navegador), /^1008 sessao.*versao/);
  for (const [cauda, ua] of [['?ola=' + v, navegador], ['?ola=', navegador], ['?ola', navegador], ['', '']]) assert.equal(await ligar(cauda, ua), 'ligada', cauda || 'sem navegador');
});

test('Caiu depois de o servidor receber e antes da resposta: o pedido roda uma vez só', async t => {
  let vezes = 0, soltar; const pronto = new Promise(ok => { soltar = ok; });
  const { origin, login } = await servidor(t, { handlers: { 'pane:send': async () => { vezes++; await pronto; return 'feito'; } } });
  const cookie = await login();
  const ligar = async () => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?ola', { headers: { Origin: origin, Cookie: cookie } });
    const fila = [], espera = [];
    ws.on('message', d => { const m = JSON.parse(String(d)); espera.length ? espera.shift()(m) : fila.push(m); });
    const proxima = () => fila.length ? Promise.resolve(fila.shift()) : new Promise(ok => espera.push(ok));
    await once(ws, 'open');
    return { ws, proxima, mandar: m => ws.send(JSON.stringify({ tipo: 'chamada', ...m })) };
  };
  const a = await ligar(); const ola = await a.proxima();
  assert.equal(ola.tipo, 'ola'); assert.ok(ola.instancia);
  a.mandar({ id: 1, nome: 'pane:send', vez: 'n1' });
  while (!vezes) await new Promise(ok => setTimeout(ok, 5));
  a.ws.terminate();
  const b = await ligar(); assert.equal((await b.proxima()).instancia, ola.instancia);
  b.mandar({ id: 2, nome: 'pane:send', vez: 'n1' });
  soltar();
  assert.deepEqual(await b.proxima(), { tipo: 'resposta', id: 2, resposta: 'feito', erro: null });
  b.mandar({ id: 3, nome: 'cano:feito', arg: { vez: 'n1' } });
  assert.equal((await b.proxima()).resposta.feito, true);
  b.mandar({ id: 4, nome: 'cano:feito', arg: { vez: 'nunca' } });
  assert.equal((await b.proxima()).resposta.feito, false);
  b.ws.close();
  assert.equal(vezes, 1);
});

/* ===================== foto e video do celular (rota /upload) ===================== */

const os = require('node:os');
const http = require('node:http');

const pastaTemp = (t, nome) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), nome));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
};
// bytes que PARECEM mesmo o que dizem ser: e assim que o servidor descobre o tipo
const fotoPng = (n = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, 7)]);
const videoMov = (n = 64) => Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(n, 3)]);
// pedido cru, para poder mentir no tamanho e para poder cortar a conexao no meio
const cru = (origin, caminho, { metodo = 'POST', cabecalhos = {}, corpo = null, cortarEm = 0 } = {}) =>
  new Promise((ok, falhou) => {
    const u = new URL(origin + caminho);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: metodo, headers: cabecalhos },
      (res) => { let txt = ''; res.on('data', p => { txt += p; }); res.on('end', () => ok({ status: res.statusCode, txt, req })); });
    req.on('error', () => ok({ status: 0, txt: '', req }));
    if (cortarEm) { req.write(corpo.subarray(0, cortarEm)); return ok({ status: 0, txt: '', req, aberto: true }); }
    req.end(corpo);
  });
const ate = async (cond, quanto = 4000) => {
  const fim = Date.now() + quanto;
  while (Date.now() < fim) { if (cond()) return true; await new Promise(r => setTimeout(r, 25)); }
  return cond();
};

test('Vídeo e foto entram por /upload sem base64, com nome nosso e só dentro de colados/', async t => {
  const colados = pastaTemp(t, 'cockpit-colados-');
  const { origin, login } = await servidor(t, { pastaColados: colados });
  const cookie = await login();
  const raiz = fs.realpathSync(colados);
  const mandar = (corpo, extra = {}) => fetch(origin + '/upload',
    { method: 'POST', headers: { Cookie: cookie, Origin: origin, ...extra }, body: corpo });

  // sem sessao nao passa nada, e o erro vem em JSON (a tela de login em HTML viraria "anexo")
  const semSessao = await fetch(origin + '/upload', { method: 'POST', body: fotoPng() });
  assert.equal(semSessao.status, 401);
  assert.match((await semSessao.json()).error, /sessão/);
  assert.equal((await fetch(origin + '/upload', { headers: { Cookie: cookie } })).status, 405, 'so POST');
  // pagina de outro site nao manda arquivo para o Mac
  assert.equal((await mandar(fotoPng(), { Origin: 'http://site-estranho.test' })).status, 403);

  // o caminho normal: um video de 3 MB atravessa em varios pedacos e chega inteiro
  const video = videoMov(3 * 1024 * 1024);
  const r = await mandar(video);
  assert.equal(r.status, 200);
  const { arquivo, bytes } = await r.json();
  assert.equal(bytes, video.length);
  assert.equal(path.dirname(arquivo), raiz, 'gravou dentro de colados/, e so la');
  assert.match(path.basename(arquivo), /^celular-\d+-[a-f0-9]{8}\.mov$/, 'o nome nasce no Mac');
  assert.deepEqual(fs.readFileSync(arquivo), video, 'chegou byte a byte, sem base64');

  // formulario (multipart) tambem serve, e o nome que vem do telefone e jogado fora:
  // se ele valesse, este aqui escapava da pasta
  const f = new FormData();
  f.append('arquivo', new Blob([fotoPng(300)]), '../../fora-da-pasta.png');
  const rf = await fetch(origin + '/upload', { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: f });
  assert.equal(rf.status, 200);
  const doForm = (await rf.json()).arquivo;
  assert.equal(path.dirname(doForm), raiz);
  assert.match(path.basename(doForm), /^celular-\d+-[a-f0-9]{8}\.png$/);
  assert.equal(fs.readFileSync(doForm).length, 308);
  assert.equal(fs.existsSync(path.join(raiz, '..', '..', 'fora-da-pasta.png')), false);

  // o que nao e foto nem video e recusado pelo CONTEUDO, nao pela extensao, e nao sobra lixo
  const antes = fs.readdirSync(raiz).length;
  const texto = await mandar(Buffer.from('#!/bin/sh\nrm -rf ~\n'), { 'Content-Type': 'image/png' });
  assert.equal(texto.status, 415);
  assert.match((await texto.json()).error, /foto ou vídeo/);
  assert.equal(fs.readdirSync(raiz).length, antes, 'recusado não deixa arquivo para tras');

  // teto existe: um corpo maior que 500 MB e recusado antes de gastar disco
  const enorme = await cru(origin, '/upload', { cabecalhos: { Cookie: cookie, 'Content-Length': String(600 * 1024 * 1024) }, corpo: fotoPng(), cortarEm: 8 });
  assert.equal(await ate(() => fs.readdirSync(raiz).length === antes), true);
  try { enorme.req.destroy(); } catch {}
});

test('Conexão cortada no meio do vídeo não deixa arquivo pela metade em colados/', async t => {
  const colados = pastaTemp(t, 'cockpit-corte-');
  const { origin, login } = await servidor(t, { pastaColados: colados });
  const cookie = await login();
  const raiz = fs.realpathSync(colados);
  // diz que vem 40 MB, manda 1 MB e some (foi o que aconteceu com ele: saiu do app no meio)
  const meio = videoMov(1024 * 1024);
  const p = await cru(origin, '/upload', { cabecalhos: { Cookie: cookie, 'Content-Length': String(40 * 1024 * 1024) }, corpo: meio, cortarEm: meio.length });
  assert.equal(await ate(() => fs.readdirSync(raiz).length === 1), true, 'o servidor começou a gravar');
  p.req.destroy();
  assert.equal(await ate(() => fs.readdirSync(raiz).length === 0), true, 'e apagou o pedaço quando a conexão caiu');
});

test('O celular só rebaixa o que mudou: 304 com etiqueta, e arquivo novo volta a baixar', async t => {
  const pasta = pastaTemp(t, 'cockpit-tela-');
  const tela = path.join(pasta, 'index-web.html');
  fs.writeFileSync(tela, '<h1>versao um</h1>');
  const { origin, login } = await servidor(t, { pastaRenderer: pasta });
  const cookie = await login();
  const pegar = (etiqueta) => fetch(origin + '/', { headers: etiqueta ? { Cookie: cookie, 'If-None-Match': etiqueta } : { Cookie: cookie } });

  const primeira = await pegar();
  assert.equal(primeira.status, 200);
  const etiqueta = primeira.headers.get('etag');
  assert.ok(etiqueta, 'todo arquivo sai com etiqueta');
  // 'no-store' proibia guardar: era por isso que ele rebaixava ~900 KB toda abertura
  assert.equal(primeira.headers.get('cache-control'), 'no-cache');
  assert.match(await primeira.text(), /versao um/);

  const denovo = await pegar(etiqueta);
  assert.equal(denovo.status, 304, 'nao mudou: volta vazio, sem os ~900 KB');
  assert.equal((await denovo.text()).length, 0);

  // e o perigo do 304: ficar com a versao velha para sempre. Mexeu no arquivo, muda a etiqueta.
  fs.writeFileSync(tela, '<h1>versao dois, bem maior que a primeira</h1>');
  const depois = await pegar(etiqueta);
  assert.equal(depois.status, 200, 'arquivo novo NUNCA volta como 304');
  assert.notEqual(depois.headers.get('etag'), etiqueta);
  assert.match(await depois.text(), /versao dois/);
  assert.equal((await pegar(depois.headers.get('etag'))).status, 304);
});
