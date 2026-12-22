'use strict';
/* 22/12 (ele: "abri e fechei, e some da conversa os registros do trabalho, fica só os textos"): a conversa reaberta tem de
   voltar com o pensamento, os comandos, os tempos, a linha do fim e os cartões. Aqui se confere o que o motor entrega
   para a tela, com conversas inventadas; o desenho na tela é a prova da bancada (mac-49-reabrir-igual). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMain } = require('./main-harness.cjs');

const SID = 'aaaaaaaa-1111-2222-3333-444444444444', PASTA = '/hist/projeto', ARQ = PASTA + '/' + SID + '.jsonl';
const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const h_ = (s) => new Date(T0 + s * 1000).toISOString();
const limpo = (x) => JSON.parse(JSON.stringify(x));
let n = 0;
const dele = (s, texto, mais) => ({ type: 'user', timestamp: h_(s), message: { role: 'user', content: texto }, ...mais });
const claude = (s, bloco, stop, mais) => ({ type: 'assistant', uuid: 'u' + (++n), timestamp: h_(s), message: { id: 'm' + n, model: 'claude-x', stop_reason: stop || null, content: [bloco] }, ...mais });
const pensa = (s, texto) => claude(s, { type: 'thinking', thinking: texto || '', signature: 'x' });
const usa = (s, id, nome, input) => claude(s, { type: 'tool_use', id, name: nome, input }, 'tool_use');
const volta = (s, id, conteudo, mais = {}) => ({ type: 'user', timestamp: h_(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: conteudo, ...(mais.erro ? { is_error: true } : {}) }] }, ...(mais.r ? { toolUseResult: mais.r } : {}) });
const diz = (s, texto, stop) => claude(s, { type: 'text', text: texto }, stop);
const grava = (h, linhas, arq = ARQ) => h.put(arq, linhas.map((l) => JSON.stringify(l)).join('\n') + '\n');
const abre = async (h, arq = ARQ) => limpo(await h.call('sessions:history', { engine: 'claude', file: arq }));
const passos = async (h, ids, prints) => limpo(await h.call('sessions:passos', { id: SID, ids, prints }));

const CONVERSA = [
  dele(0, 'Abre o sistema de exemplo'),
  pensa(3.9, 'Vou procurar a pasta'),
  usa(4, 't1', 'Bash', { command: 'ls /exemplo' }), volta(6, 't1', 'a.html\nb.html'),
  usa(7, 't2', 'Read', { file_path: '/exemplo/a.html' }), volta(8, 't2', '<h1>Oi</h1>'),
  usa(9, 't3', 'Bash', { command: 'false' }), volta(24, 't3', 'deu errado', { erro: true }),
  diz(26, 'O sistema já está ligado.'),
  usa(27, 't4', 'Edit', { file_path: '/exemplo/a.html', old_string: 'Oi', new_string: 'Olá' }), volta(33, 't4', 'ok'),
  diz(41, 'Pronto, está aberto.', 'end_turn'),
];

test('a conversa volta na ordem do ao vivo: pensou, comandos com conta e tempo, texto e a linha do fim', async () => {
  const h = loadMain(); grava(h, CONVERSA);
  const m = await abre(h);
  assert.deepEqual(m.map((x) => x.role), ['user', 'think', 'passos', 'bot', 'passos', 'bot', 'fim']);
  assert.equal(m[1].ms, 2000, 'do pedido até o fim do pensamento, menos a espera pela primeira palavra');
  assert.equal(m[2].n, 3); assert.equal(m[2].erros, 1); assert.equal(m[2].ate - m[2].de, 20000);
  assert.equal(m[4].n, 1); assert.equal(m[4].ate - m[4].de, 6000);
  assert.equal(m[6].levou, 41000); assert.equal(m[6].ts, T0 + 41000); assert.equal(m[6].arquivos, 1); assert.deepEqual(m[6].edits, ['t4']);
  assert.ok(!JSON.stringify(m).includes('deu errado'), 'o conteúdo dos comandos não viaja junto: só quando o grupo abre');
});

test('o grupo aberto traz comando, saída, erro e a diferença do arquivo; o pensamento traz o texto', async () => {
  const h = loadMain(); grava(h, CONVERSA);
  const m = await abre(h);
  const [a, , c] = await passos(h, m[2].ids);
  assert.deepEqual([a.name, a.arg, a.output, a.error], ['Bash', 'ls /exemplo', 'a.html\nb.html', false]);
  assert.deepEqual([c.output, c.error], ['deu errado', true]);
  const [d] = await passos(h, m[4].ids);
  assert.equal(d.edicao.arquivo, '/exemplo/a.html'); assert.equal(d.edicao.partes[0].depois, 'Olá');
  assert.equal((await passos(h, [m[1].id]))[0].texto, 'Vou procurar a pasta');
  assert.deepEqual(await passos(h, ['nao-existe']), []);
  assert.deepEqual(limpo(await h.call('sessions:passos', { id: '../../etc/passwd', ids: ['t1'] })), []);
});

test('passo que terminou depois da leitura também abre com a saída', async () => {
  const h = loadMain(); grava(h, CONVERSA.slice(0, 3));
  const m = await abre(h);
  grava(h, CONVERSA);
  assert.equal((await passos(h, m[2].ids))[0].output, 'a.html\nb.html');
});

test('criar arquivo mostra o que ele era antes; print do agente só vem quando pedem a imagem', async () => {
  const h = loadMain();
  grava(h, [dele(0, 'Cria'), usa(1, 'w', 'Write', { file_path: '/exemplo/n.html', content: 'novo' }), volta(2, 'w', 'ok', { r: { type: 'update', originalFile: 'velho' } }),
    usa(3, 'p', 'Read', { file_path: '/exemplo/p.png' }), volta(4, 'p', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }]), diz(6, 'Feito', 'end_turn')]);
  const m = await abre(h), g = m.find((x) => x.role === 'passos'), f = m.at(-1);
  const [w, p] = await passos(h, g.ids);
  assert.deepEqual([w.edicao.novo, w.edicao.partes[0].antes, w.edicao.partes[0].depois], [false, 'velho', 'novo']);
  assert.equal(p.prints, 1); assert.ok(!JSON.stringify(p).includes('QUJD'));
  assert.equal(f.prints, 1);
  assert.equal((await passos(h, f.comPrint, true))[0].imagens[0].dados, 'QUJD');
});

test('fala no meio do trabalho não fecha a resposta; Parar fecha na hora', async () => {
  const h = loadMain();
  grava(h, [dele(0, 'Começa'), usa(1, 'a', 'Bash', { command: 'x' }),
    { type: 'attachment', timestamp: h_(2), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'e muda a cor' } },
    volta(3, 'a', 'ok'), diz(5, 'Feito', 'end_turn'),
    dele(10, 'Outra'), usa(11, 'b', 'Bash', { command: 'y' }), dele(14, [{ type: 'text', text: '[Request interrupted by user]' }])]);
  const m = await abre(h);
  assert.deepEqual(m.map((x) => x.role + (x.meio ? '*' : '')), ['user', 'passos', 'user*', 'bot', 'fim', 'user', 'passos', 'fim']);
  assert.equal(m[4].levou, 5000); assert.equal(m[7].levou, 4000);
});

test('o Claude que seguiu depois de um gancho continua na mesma resposta; recado de agente abre outra', async () => {
  const h = loadMain();
  grava(h, [dele(0, 'Vai'), diz(2, 'Parte um', 'end_turn'), dele(3, 'Stop hook feedback: falta testar', { isMeta: true }), diz(8, 'Parte dois', 'end_turn'),
    dele(60, '<task-notification>\n<task-id>x</task-id><status>completed</status></task-notification>'), diz(64, 'O agente terminou', 'end_turn')]);
  const fins = (await abre(h)).filter((x) => x.role === 'fim');
  assert.deepEqual(fins.map((x) => x.levou), [8000, 4000]);
});

test('agente: os comandos dele entram na conta e o cartão do time volta com o tempo; sem fim, volta parado', async () => {
  const h = loadMain();
  grava(h, [dele(0, 'Pesquisa'), usa(1, 'ag', 'Agent', { description: 'Procurar', subagent_type: 'Explore', prompt: 'ache' }),
    volta(9, 'ag', 'achei', { r: { status: 'completed', agentId: 'a1', totalDurationMs: 8000, totalTokens: 10, totalToolUseCount: 1 } }),
    usa(10, 'ag2', 'Agent', { description: 'Outro', prompt: 'fundo' }), volta(11, 'ag2', 'no fundo', { r: { status: 'async_launched', agentId: 'a2' } }), diz(12, 'Achei', 'end_turn')]);
  grava(h, [dele(2, 'ache'), usa(3, 'dentro', 'Grep', { pattern: 'x' }), volta(5, 'dentro', 'y'), diz(6, 'recado do agente', 'end_turn')], PASTA + '/' + SID + '/subagents/agent-a1.jsonl');
  const m = await abre(h);
  assert.equal(m.filter((x) => x.role === 'fim').length, 1, 'o agente acabar não é o fim da resposta'); assert.ok(!JSON.stringify(m).includes('recado do agente'));
  const comandos = m.filter((x) => x.role === 'passos').flatMap((x) => x.ids);
  assert.deepEqual(comandos, ['ag', 'dentro', 'ag2']);
  assert.equal((await passos(h, ['dentro']))[0].output, 'y');
  const ev = m.filter((x) => x.role === 'agentes');
  assert.deepEqual(ev.map((x) => x.ev + ':' + x.id + ':' + (x.estado || '')), ['inicio:a1:', 'fim:a1:completed', 'inicio:a2:', 'fim:a2:killed']);
  assert.equal(ev[1].uso.duration_ms, 8000); assert.ok(ev.every((x) => x.voltou));
});

test('pergunta respondida volta com a resposta; a que ficou aberta volta com a pergunta; o plano volta com o que ele decidiu', async () => {
  const h = loadMain(), q = [{ header: 'Cor', question: 'Qual cor?', options: [] }];
  grava(h, [dele(0, 'Faz'), usa(1, 'q1', 'AskUserQuestion', { questions: q }), volta(31, 'q1', 'ok', { r: { questions: q, answers: { 'Qual cor?': 'Verde' } } }),
    usa(32, 'pl', 'ExitPlanMode', { plan: '1. pintar' }), volta(34, 'pl', 'ok'), diz(36, 'Pintei', 'end_turn'),
    dele(40, 'E agora?'), usa(41, 'q2', 'AskUserQuestion', { questions: q })]);
  const m = await abre(h);
  assert.deepEqual(m.filter((x) => x.role === 'respostas'), [{ role: 'respostas', perguntas: [{ header: 'Cor', question: 'Qual cor?' }], respostas: { 'Qual cor?': 'Verde' } },
    { role: 'respostas', perguntas: [{ question: 'Qual cor?' }], respostas: {} }]);
  assert.deepEqual(m.find((x) => x.role === 'plano'), { role: 'plano', texto: '1. pintar', rotulo: 'Liberado para executar' });
  assert.equal(m.find((x) => x.role === 'fim').levou, 4000, 'esperar ele responder não é trabalho');
});

test('o caderno guarda o que a tela mediu: tempos exatos, a página fotografada e a linha automática', async () => {
  const h = loadMain(); grava(h, CONVERSA);
  const anota = (o) => h.call('registro:anotar', { paneId: 'x', sessao: SID, ...o });
  const CADERNO = h.HOME + '/.cockpit/registros/' + SID + '.jsonl';
  h.put(CADERNO, JSON.stringify({ k: 'turno', em: T0 + 41300, dur: 41300, levou: 40500, detalhe: '12↑ 3↓', pensou: [[T0 + 3000, 1200]] }) + '\n');
  assert.equal(await anota({ k: 'print', id: 'c1', alvo: 'http://localhost:4600', ha: 0, r: { prints: [{ tamanho: 'celular', arquivo: '/p.png', mini: 'data:image/png;base64,QQ==', altura: 10, largura: 5 }] } }), true);
  assert.equal(await anota({ k: 'print', id: 'c2', alvo: 'http://localhost:4601', r: { prints: [] } }), true);
  assert.equal(await anota({ k: 'print-saiu', id: 'c2' }), true);
  assert.equal(await anota({ k: 'linha', texto: 'Conta trocada · mandei "continue"' }), true);
  assert.equal(await anota({ k: 'qualquer' }), false);
  assert.equal(await h.call('registro:anotar', { paneId: 'x', sessao: '../fora', k: 'linha', texto: 'x' }), false);
  const m = await abre(h), f = m.find((x) => x.role === 'fim');
  assert.equal(m.find((x) => x.role === 'think').ms, 1200); assert.equal(f.levou, 40500); assert.equal(f.detalhe, '12↑ 3↓'); assert.equal(f.ts, T0 + 41300);
  assert.deepEqual(m.slice(-2).map((x) => x.role), ['print-pagina', 'linha']);
  assert.equal(m.at(-2).alvo, 'http://localhost:4600'); assert.equal(m.at(-2).r.prints[0].mini, 'data:image/png;base64,QQ==');
  // a tela diz há quanto tempo foi, nunca a hora: no time o relógio é o de outro computador
  await anota({ k: 'linha', texto: 'de antes', ha: 5000 });
  const em = JSON.parse(h.files.get(CADERNO).toString().trim().split('\n').at(-1)).em;
  assert.ok(Math.abs(Date.now() - 5000 - em) < 1000);
});

test('a tela que abriu no meio da resposta não encurta o "Levou"', async () => {
  const h = loadMain(); grava(h, CONVERSA);
  h.put(h.HOME + '/.cockpit/registros/' + SID + '.jsonl', JSON.stringify({ k: 'turno', em: T0 + 41300, dur: 9000, levou: 9000, pensou: [] }) + '\n');
  assert.equal((await abre(h)).find((x) => x.role === 'fim').levou, 41000);
});

test('ao vivo: o que um agente escreve e pensa não aparece como resposta do Claude; os comandos dele seguem', () => {
  const h = loadMain();
  const manda = (m) => h.evaluate('claudeMessage("p1", ' + JSON.stringify(m) + ')');
  manda({ type: 'stream_event', parent_tool_use_id: 'ag', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sou o agente' } } });
  manda({ type: 'assistant', parent_tool_use_id: 'ag', message: { id: 'm', model: 'claude-x', content: [{ type: 'text', text: 'sou o agente' }] } });
  manda({ type: 'assistant', parent_tool_use_id: 'ag', message: { id: 'm', model: 'claude-x', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } });
  manda({ type: 'assistant', message: { id: 'm2', model: 'claude-x', content: [{ type: 'text', text: 'sou o Claude' }] } });
  assert.deepEqual(limpo(h.paneEvents('text-final').map((e) => e.text)), ['sou o Claude']);
  assert.equal(h.paneEvents('text-delta').length, 0); assert.equal(h.paneEvents('tool-start').length, 1);
});

test('arquivo regravado sem o texto de antes: mostra a mudança e não oferece desfazer (deixaria o arquivo vazio)', async () => {
  const h = loadMain(), w = (s, id) => usa(s, id, 'Write', { file_path: '/exemplo/' + id + '.html', content: 'novo' });
  grava(h, [dele(0, 'Cria'), w(1, 'w1'), volta(2, 'w1', 'ok'), w(3, 'w2'), volta(4, 'w2', 'ok', { r: { type: 'update', originalFile: null } }), w(5, 'w3'), volta(6, 'w3', 'ok', { r: { type: 'create', originalFile: null } }),
    w(7, 'w4'), volta(8, 'w4', 'ok', { r: { type: 'update', originalFile: 'velho' } }), diz(9, 'Pronto.', 'end_turn')]);
  await abre(h);
  const e = (await passos(h, ['w1', 'w2', 'w3', 'w4'])).map((x) => [x.edicao.novo, x.edicao.partes[0].antes, !!x.edicao.partes[0].semVolta]);
  assert.deepEqual(e, [[false, '', true], [false, '', true], [true, '', false], [false, 'velho', false]]);
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'app.js'), 'utf8'), /if \(!p\.patch && ed\.arquivo && !p\.semVolta\) \{\n\s*const bt[\s\S]{0,120}Desfazer esta mudança/);
});

test('"Ver print" só conta a imagem que abre: a grande demais fica de fora, e da VPS elas não vêm', async () => {
  const h = loadMain(), foto = (n) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(n) } });
  const linhas = [dele(0, 'Olha'), usa(1, 'a', 'Read', { file_path: '/exemplo/a.png' }), volta(2, 'a', [foto(40)]), usa(3, 'b', 'Read', { file_path: '/exemplo/b.png' }), volta(4, 'b', [foto(h.evaluate('LIM_IMG_PASSO') + 1)]), diz(5, 'Vi.', 'end_turn')];
  grava(h, linhas);
  const f = (await abre(h)).find((x) => x.role === 'fim'); assert.deepEqual([f.prints, limpo(f.comPrint)], [1, ['a']]);
  const v = h.evaluate('claudeHistoryTexto(' + JSON.stringify(linhas.map((l) => JSON.stringify(l)).join('\n')) + ')').find((x) => x.role === 'fim'); assert.equal(v.prints, 0);
  // o caderno da tela vale também para a conversa que rodou na VPS
  await h.call('registro:anotar', { sessao: SID, k: 'linha', texto: 'Conta trocada', ha: 0 });
  assert.ok(h.evaluate('claudeHistoryTexto(' + JSON.stringify(linhas.map((l) => JSON.stringify(l)).join('\n')) + ', 0, 0, "' + SID + '")').some((x) => x.role === 'linha' && x.texto === 'Conta trocada'));
});

test('conversa retomada dias depois: a fala automática do Claude Code não aparece nem vira "Levou 38h"', async () => {
  const h = loadMain(), retomou = diz(140000, 'No response requested.', 'stop_sequence'); retomou.message.model = '<synthetic>';
  grava(h, [dele(0, 'faz'), usa(2, 'b1', 'Bash', { command: 'ls' }), volta(4, 'b1', 'a'), retomou, dele(140001, 'e agora?'), diz(140009, 'Pronto.', 'end_turn')]);
  let m = await abre(h);
  assert.deepEqual(limpo(m.filter((x) => x.role === 'fim').map((x) => x.levou)), [8000]);
  assert.equal(m.some((x) => /No response/.test(x.text || '')), false);
  // resposta que tinha acabado: a linha dela continua lá
  grava(h, [dele(0, 'faz'), diz(5, 'Feito.', 'end_turn'), retomou, dele(140001, 'e agora?'), diz(140009, 'Pronto.', 'end_turn')]); m = await abre(h);
  assert.deepEqual(limpo(m.filter((x) => x.role === 'fim').map((x) => x.levou)), [5000, 8000]);
});

test('agente que nasce como cópia da conversa não conta o comando duas vezes nem troca o resultado', async () => {
  const h = loadMain(), agente = PASTA + '/' + SID + '/subagents/agent-c1.jsonl';
  grava(h, [dele(0, 'faz'), usa(1, 'b1', 'Bash', { command: 'ls' }), volta(3, 'b1', 'resultado de verdade'), usa(4, 'x1', 'Bash', { command: 'pwd' }), volta(9, 'x1', 'casa'), diz(10, 'Pronto.', 'end_turn')]);
  grava(h, [usa(1, 'b1', 'Bash', { command: 'ls' }), volta(3, 'b1', 'cópia provisória'), usa(5, 'c1', 'Bash', { command: 'demora' })], agente);
  const m = await abre(h);
  assert.deepEqual(limpo(m.filter((x) => x.role === 'passos').map((x) => [x.n, x.ids])), [[3, ['b1', 'x1', 'c1']]]);
  assert.equal((await passos(h, ['b1']))[0].output, 'resultado de verdade');
  // o resultado do agente chegou depois, só no arquivo dele
  assert.equal((await passos(h, ['c1']))[0].output, '');
  grava(h, [usa(1, 'b1', 'Bash', { command: 'ls' }), volta(3, 'b1', 'cópia provisória'), usa(5, 'c1', 'Bash', { command: 'demora' }), volta(20, 'c1', 'chegou')], agente);
  assert.equal((await passos(h, ['c1']))[0].output, 'chegou');
});

test('o plano, o tamanho da conversa e a hora de parar voltam junto', async () => {
  const h = loadMain(), uso = { input_tokens: 10, cache_read_input_tokens: 80000, cache_creation_input_tokens: 900, output_tokens: 90 };
  const tarefas = (s, id, estados) => usa(s, id, 'TodoWrite', { todos: estados.map((status, i) => ({ content: 'Tarefa ' + i, status })) });
  const fim = diz(9, 'Pronto.', 'end_turn'); fim.message.usage = uso;
  grava(h, [dele(0, 'faz'), tarefas(1, 't1', ['in_progress', 'pending']), volta(2, 't1', 'ok'), usa(3, 'b1', 'Bash', { command: 'ls' }), volta(4, 'b1', 'a'), tarefas(5, 't2', ['completed', 'in_progress']), volta(6, 't2', 'ok'), fim]);
  let m = await abre(h);
  assert.deepEqual(limpo(m.filter((x) => x.role === 'tarefas')), [{ role: 'tarefas', parou: false, itens: [{ content: 'Tarefa 0', status: 'completed' }, { content: 'Tarefa 1', status: 'in_progress' }] }], 'só a última lista');
  assert.equal(m.filter((x) => x.role === 'passos').length, 1, 'a lista não separa os comandos'); assert.equal(m.find((x) => x.role === 'passos').n, 3);
  assert.deepEqual(limpo(m.at(-1)), { role: 'contexto', total: 81000 }); assert.equal(m.find((x) => x.role === 'fim').parou, false);
  // o Cockpit fechou no meio: a faixa diz onde parou. E o Parar dele também
  grava(h, [dele(0, 'faz'), tarefas(1, 't1', ['in_progress', 'pending']), volta(2, 't1', 'ok')]); m = await abre(h);
  assert.equal(m.find((x) => x.role === 'tarefas').parou, true);
  grava(h, [dele(0, 'faz'), tarefas(1, 't1', ['in_progress', 'pending']), volta(2, 't1', 'ok'), dele(3, '[Request interrupted by user]')]); m = await abre(h);
  assert.equal(m.find((x) => x.role === 'fim').parou, true);
});

/* A conversa comprida trava a tela se cada peça que volta mede a altura de tudo (5 s numa de 450 respostas): enquanto ela
   volta ninguém mede, e quem abriu rola uma vez no fim. */
test('reabrir não mede a tela a cada peça, e um erro no meio não deixa a rolagem presa', () => {
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const pegar = (nome) => { const i = app.indexOf('function ' + nome + '('); assert.ok(i >= 0, nome); return app.slice(i, app.indexOf('\n}\n', i) + 2); };
  let medidas = 0, quebra = false;
  const chat = { get scrollHeight() { medidas++; return 900; }, scrollTop: 0, clientHeight: 100, firstElementChild: null };
  const P = { chat }, ctx = { window: {}, performance, abaAtiva: 1, abaDe: () => 1, P };
  ctx.note = (p) => { if (quebra) throw new Error('peça ruim'); ctx.scroll(p); };
  const vm = require('node:vm'); vm.createContext(ctx);
  vm.runInContext(['atBottom', 'scroll', 'rolarProFim', 'renderizarHistorico'].map(pegar).join('\n') + '\nconst clicouAgora = () => false;', ctx);
  for (let i = 0; i < 50; i++) ctx.renderizarHistorico(P, { role: 'note', text: 'x' });
  assert.equal(medidas, 0);
  quebra = true; assert.throws(() => ctx.renderizarHistorico(P, { role: 'note', text: 'x' }), /peça ruim/);
  ctx.scroll(P, true); assert.ok(medidas > 0); assert.equal(chat.scrollTop, 900);
});
