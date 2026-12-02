'use strict';
/* ======================= leva 11 (2): caixa de revisão (15/10/2026) =======================
   Uma caixa só com o que os robôs deste Mac produziram ou onde falharam. Antes, para saber se o
   robô do canal subiu um vídeo ou se uma rotina quebrou de madrugada, o usuário tinha de perguntar
   ou abrir log. Agora três fontes viram itens na mesma lista:

   1. A PASTA ABERTA ~/.cockpit/revisao/ — qualquer robô grava ali um <nome>.json:
        { id, origem, titulo, resumo, quando, arquivos?: [caminhos], link?,
          acoes?: [{ rotulo, comando: [argv...], pasta?, perigosa?, pedeTexto?, confirmacao? }] }
      (o README do Cockpit tem o exemplo em shell e em Python). Gravar como .tmp e renomear.
   2. AS ROTINAS QUE FALHARAM — o próprio Cockpit monta o item a partir da lista do painel
      Rotinas (a mesma leitura do launchd): "Robô X falhou às 03:12" + o fim do log.
   3. O ROBÔ DO CANAL (só leitura) — vídeo parado em "aguardando_aprovacao" no registro SQLite do
      robô vira "Vídeo WSF-xxxx esperando sua aprovação", com Aprovar e Rejeitar…

   O JSON vem de FORA (qualquer programa pode escrever na pasta). Por isso:
     - tudo é conferido (tipo, tamanho, caminho absoluto, link só http/https); item torto não
       entra: aparece como "arquivo com defeito" com o motivo, para quem escreveu o robô;
     - nada roda sem clique: a tela só manda a CHAVE do item e o número da ação; o comando sai do
       que ESTE arquivo leu do disco, nunca do que a tela mandou;
     - o comando é uma lista de argumentos (execFile, sem shell): texto nenhum vira comando;
     - ação "perigosa" (marcada pelo robô) ou que casa na trava de segurança (trava-perigo.js)
       só roda depois do OK explícito — e quem confere é o main, não só a tela;
     - comando NOVO de um robô da pasta (origem + programa + subcomando) também pede OK, com o
       comando inteiro e a pasta; "Permitir sempre para este robô" guarda a combinação fora da
       pasta aberta (os itens que o próprio Cockpit monta, rotina e canal, ficam como estão);
     - arquivo só abre se existir, pelo "Abrir no Mac" que nunca executa (abrir-seguro.js);
     - texto nunca vira HTML (a tela usa textContent).

   Concluído e Descartar ARQUIVAM: o .json vai para revisao/arquivo/ e 30 dias depois é apagado.
   Item que o Cockpit montou (rotina, canal) não tem arquivo: fica uma cópia no arquivo/ e a
   marca em revisao/.vistas.json — a rotina volta a aparecer só se rodar bem e falhar de novo.

   Sem require('electron'): o main injeta o disco, o executor e a trava (o teste usa os seus). */

const pathPadrao = require('path');
const crypto = require('crypto');
const fsPadrao = require('fs');
const osPadrao = require('os');
/* g4-seguranca: no Mac caminho de rede não é um risco como no Windows; a régua fica aqui (sem
   depender do abrir-seguro.js da referência): \\servidor\x ou //servidor/x contam como "não existe". */
const ehCaminhoDeRede = (p) => /^(?:\\\\|\/\/)[^\\/]/.test(String(p || ''));

const LIMITE = Object.freeze({
  bytes: 64 * 1024, naPasta: 200, id: 80, origem: 60, titulo: 160, resumo: 2000,
  arquivos: 12, caminho: 1024, link: 2000, acoes: 4, rotulo: 40, argv: 32, arg: 4000,
  pedeTexto: 80, confirmacao: 300, texto: 300, saida: 4000,
});
const GUARDAR_DIAS = 30;
const PASTA_ARQUIVO = 'arquivo';
const VISTAS = '.vistas.json';
const ID_OK = /^[A-Za-z0-9._:-]{1,80}$/;
const EXT_IMAGEM = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'avif']);
const PRAZO_ACAO = 5 * 60 * 1000;
const PRAZO_LEITURA = 8000;
const CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/* caracteres que mexem na ORDEM ou escondem texto (a "virada" da direita para a esquerda, os
   invisíveis de largura zero): um robô malicioso faria o comando da confirmação parecer outro */
const ENGANOSOS = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/* Caminhos: no Mac só "/" e absoluto é "/…". No Windows o robô escreve C:\…, \\servidor\… ou
   /… (raiz do disco atual) e a barra pode ser "\" ou "/". No Mac nada muda. */
const EH_WIN = process.platform === 'win32';
const absoluto = (c) => EH_WIN ? /^([A-Za-z]:[\\/]|[\\/])/.test(c) : c.startsWith('/');
const temBarra = (c) => c.includes('/') || (EH_WIN && c.includes('\\'));
const ultimoNome = (c) => String(c).split(EH_WIN ? /[\\/]/ : '/').pop();

/* ---------------------------------------------------------------- texto que vem de fora */
// uma linha: sem quebra nem caractere de controle, com teto
function umaLinha(s, teto) {
  const t = String(s == null ? '' : s).replace(ENGANOSOS, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > teto ? t.slice(0, teto - 1).trimEnd() + '…' : t;
}
// várias linhas: quebra e tab ficam, o resto de controle sai
function variasLinhas(s, teto) {
  const t = String(s == null ? '' : s).replace(ENGANOSOS, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g, '').trim();
  return t.length > teto ? t.slice(0, teto - 1).trimEnd() + '…' : t;
}
const extensao = (c) => { const n = ultimoNome(c); const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; };
const ehImagem = (c) => EXT_IMAGEM.has(extensao(c));
const nomeOk = (n) => typeof n === 'string' && n.length <= 200 && /\.json$/i.test(n) && !n.startsWith('.') && !/[/\\\0]/.test(n);
const caminhoOk = (c) => typeof c === 'string' && absoluto(c) && c.length <= LIMITE.caminho && !CONTROLE.test(c);

function quandoIso(v, reserva) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    const d = new Date(v < 1e12 ? v * 1000 : v);   // segundos (time.time() do Python) ou ms
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof v === 'string' && v.length <= 64) {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(reserva).toISOString();
}

function linkOk(v) {
  if (typeof v !== 'string' || !v || v.length > LIMITE.link || /\s/.test(v) || CONTROLE.test(v)) return false;
  try { const u = new URL(v); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch { return false; }
}

/* ---------------------------------------------------------------- a validação do item
   Devolve { ok: true, item } ou { erro: 'motivo em português' }. Rígida de propósito: um
   campo errado derruba o item inteiro (e o motivo vai para a lista de "com defeito"). Melhor
   o robô descobrir o erro na hora do que uma ação sumir calada. Campo desconhecido é ignorado. */
function validarItem(cru, reservaQuando) {
  const r = (erro) => ({ erro });
  if (!cru || typeof cru !== 'object' || Array.isArray(cru)) return r('o conteúdo não é um objeto JSON');
  if (typeof cru.id !== 'string' || !ID_OK.test(cru.id)) return r('"id" falta ou tem caractere fora de A-Z, 0-9, . _ : - (até 80)');
  if (typeof cru.origem !== 'string' || !umaLinha(cru.origem, LIMITE.origem)) return r('"origem" falta (quem publicou, ex.: "Robô do canal")');
  if (typeof cru.titulo !== 'string' || !umaLinha(cru.titulo, LIMITE.titulo)) return r('"titulo" falta');
  if (cru.resumo != null && typeof cru.resumo !== 'string') return r('"resumo" tem de ser texto');
  if (cru.quando != null && typeof cru.quando !== 'string' && typeof cru.quando !== 'number') return r('"quando" tem de ser data ISO ou número');
  const item = {
    id: cru.id,
    origem: umaLinha(cru.origem, LIMITE.origem),
    titulo: umaLinha(cru.titulo, LIMITE.titulo),
    resumo: variasLinhas(cru.resumo, LIMITE.resumo),
    quando: quandoIso(cru.quando, reservaQuando || Date.now()),
    arquivos: [], link: '', acoes: [],
  };
  if (cru.arquivos != null) {
    if (!Array.isArray(cru.arquivos) || cru.arquivos.length > LIMITE.arquivos) return r('"arquivos" tem de ser uma lista de até ' + LIMITE.arquivos + ' caminhos');
    for (const c of cru.arquivos) {
      if (!caminhoOk(c)) return r(EH_WIN ? '"arquivos" só aceita caminho absoluto (ex.: C:\\Users\\voce\\arquivo.png)' : '"arquivos" só aceita caminho absoluto (começando com /)');
      item.arquivos.push(c);
    }
  }
  if (cru.link != null && cru.link !== '') {
    if (!linkOk(cru.link)) return r('"link" tem de ser um endereço http:// ou https://');
    item.link = cru.link;
  }
  if (cru.acoes != null) {
    if (!Array.isArray(cru.acoes) || cru.acoes.length > LIMITE.acoes) return r('"acoes" tem de ser uma lista de até ' + LIMITE.acoes + ' ações');
    for (const [i, a] of cru.acoes.entries()) {
      const qual = 'ação ' + (i + 1) + ': ';
      if (!a || typeof a !== 'object' || Array.isArray(a)) return r(qual + 'não é um objeto');
      if (typeof a.rotulo !== 'string' || !umaLinha(a.rotulo, LIMITE.rotulo)) return r(qual + '"rotulo" falta');
      if (!Array.isArray(a.comando) || !a.comando.length || a.comando.length > LIMITE.argv) return r(qual + '"comando" tem de ser uma lista de 1 a ' + LIMITE.argv + ' argumentos');
      if (a.comando.some((x) => typeof x !== 'string' || x.length > LIMITE.arg || x.includes('\0'))) return r(qual + '"comando" só aceita texto em cada argumento');
      if (!a.comando[0].trim()) return r(qual + 'o primeiro argumento do "comando" (o programa) está vazio');
      if (a.pasta != null && !caminhoOk(a.pasta)) return r(qual + '"pasta" tem de ser um caminho absoluto');
      if (a.perigosa != null && typeof a.perigosa !== 'boolean') return r(qual + '"perigosa" tem de ser true ou false');
      if (a.pedeTexto != null && (typeof a.pedeTexto !== 'string' || !umaLinha(a.pedeTexto, LIMITE.pedeTexto))) return r(qual + '"pedeTexto" tem de ser a pergunta (texto)');
      if (a.confirmacao != null && typeof a.confirmacao !== 'string') return r(qual + '"confirmacao" tem de ser texto');
      // programa relativo ("./x", ".venv/bin/python") só faz sentido dentro de uma pasta
      if (!absoluto(a.comando[0]) && temBarra(a.comando[0]) && a.pasta == null) return r(qual + 'programa com caminho relativo precisa de "pasta"');
      item.acoes.push({
        rotulo: umaLinha(a.rotulo, LIMITE.rotulo),
        comando: a.comando.slice(),
        pasta: a.pasta || '',
        perigosa: a.perigosa === true,
        pedeTexto: a.pedeTexto ? umaLinha(a.pedeTexto, LIMITE.pedeTexto) : '',
        confirmacao: a.confirmacao ? variasLinhas(a.confirmacao, LIMITE.confirmacao) : '',
      });
    }
  }
  return { ok: true, item };
}

/* A "assinatura" da ação: o que ela roda, onde e como. Vai para a tela junto com o botão e volta
   no clique: se o robô reescreveu o .json entre a lista que ele VIU e o clique (outra leitura no
   meio, do giro ou do celular), o main recusa em vez de rodar um comando que ninguém viu. */
function assinaturaDaAcao(a) {
  return crypto.createHash('sha256').update(JSON.stringify([a.comando, a.pasta || '', !!a.perigosa, a.pedeTexto || ''])).digest('hex').slice(0, 16);
}

/* Auditoria leva 11: a PRIMEIRA vez que um robô roda um comando novo, pede OK. "Comando novo" é
   a combinação origem + programa + subcomando: "git push" e "git pull" do mesmo robô são duas;
   "robo.sh aprovar WSF-1" e "robo.sh aprovar WSF-2" são uma só (o número muda a cada item).
   Em interpretador (python robo.py aprovar, npm run deploy) o script/verbo conta como parte do
   programa: o subcomando é o que vem depois dele. Opção ("-x", "--force") não conta; mas opção
   ANTES do subcomando pode levar um valor ("git -C /x push", "python -m wsf aprovar"), então
   cada uma delas puxa mais um item para a conta (na dúvida, mais perguntas, nunca menos). O
   código de "-c" conta inteiro (sh -c "..." diferente pede de novo). Programa relativo vale a
   partir da pasta da ação (o mesmo de montarExecucao). */
const INTERPRETES = /^(python[0-9.]*|node|ruby|perl|php|bash|sh|zsh|fish|deno|bun|bunx|osascript|npm|npx|pnpm|yarn|uv|uvx)$/;
function combinacaoDaAcao(origem, a, path = pathPadrao) {
  const argv = Array.isArray(a && a.comando) ? a.comando : [];
  let programa = String(argv[0] || '');
  if (!absoluto(programa) && temBarra(programa) && a.pasta) programa = path.join(a.pasta, programa);
  // no Windows o interpretador vem com extensão (python.exe, npm.cmd): conta pelo nome sem ela
  const nome = EH_WIN ? ultimoNome(programa).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase() : programa.split('/').pop();
  let falta = INTERPRETES.test(nome) ? 2 : 1;
  const partes = [];
  for (const x of argv.slice(1)) {
    if (partes.length >= falta) break;
    if (typeof x !== 'string') continue;
    if (x.startsWith('-')) { if (!x.includes('=')) falta++; continue; }
    partes.push(x);
  }
  const sub = partes.join(' ');
  const o = umaLinha(origem, LIMITE.origem);
  const assinatura = crypto.createHash('sha256').update(JSON.stringify([o, programa, sub])).digest('hex').slice(0, 24);
  return { origem: o, programa, sub, assinatura };
}

// o comando como uma linha legível (só para mostrar na confirmação; nunca é executado assim)
function comandoParaLer(argv) {
  return argv.map((x, i) => {
    // o que não se vê (controle, virada de direção) aparece como "�": a pessoa confere o que roda
    const t = (i === 0 ? ultimoNome(x) : x).replace(ENGANOSOS, '\ufffd').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '\ufffd');
    return /[\s"'`$;&|<>()\\]/.test(t) || !t ? "'" + t.replace(/'/g, "'\\''") + "'" : t;
  }).join(' ').slice(0, 300);
}

/* o comando INTEIRO, como roda (programa com o caminho completo, todos os argumentos), para a
   pergunta da primeira vez: ele confere exatamente o que vai rodar */
function comandoInteiro(argv) {
  const t = argv.map((x) => {
    const v = String(x).replace(ENGANOSOS, '\ufffd').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '\ufffd');
    return /[\s"'`$;&|<>()\\*?~#!{}\[\]]/.test(v) || !v ? "'" + v.replace(/'/g, "'\\''") + "'" : v;
  }).join(' ');
  return t.length > 6000 ? t.slice(0, 5999) + '…' : t;
}

/* O que a pessoa digita no "Rejeitar…" vira UM argumento no fim do comando: uma linha, com
   teto, e sem "-" no começo (o robô leria "--force" como opção, não como motivo). */
function limparTexto(t) {
  return umaLinha(t, LIMITE.texto).replace(/^[-\s]+/, '');
}

/* Monta a execução a partir da ação conferida. Programa absoluto tem de existir; relativo é
   contado a partir da pasta da ação; nome solto ("git") fica para o PATH do execFile. */
function montarExecucao(acao, texto, d) {
  const existe = d.existe, ehPasta = d.ehPasta, path = d.path || pathPadrao;
  if (acao.pasta && !ehPasta(acao.pasta)) return { erro: 'a pasta desta ação não existe mais: ' + acao.pasta };
  const cwd = acao.pasta || d.casa;
  let bin = acao.comando[0];
  if (absoluto(bin)) { if (!existe(bin)) return { erro: 'o programa não existe: ' + bin }; }
  else if (temBarra(bin)) {
    bin = path.join(acao.pasta, bin);
    if (!existe(bin)) return { erro: 'o programa não existe: ' + bin };
  }
  const args = acao.comando.slice(1);
  if (acao.pedeTexto) {
    const t = limparTexto(texto);
    if (!t) return { erro: 'escreva o texto antes (' + acao.pedeTexto + ')' };
    args.push(t);
  }
  return { bin, args, cwd };
}

/* ---------------------------------------------------------------- 2: rotinas que falharam
   Só as DELE (o assunto do painel Rotinas): robô de app instalado não vira pendência dele.
   `vistas.rotinas[label] = { desde, fora }`: "desde" segura a hora do item (a rotina residente
   não tem "última execução") e "fora" é o Concluído/Descartar — que vale até ela voltar a rodar
   bem. Quem limpa a marca é esta mesma conta: rotina que não está mais falhando sai das vistas. */
function horaCurta(iso, agora) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dias = Math.round((dia(new Date(agora)) - dia(d)) / 86400000);
  return dias === 0 ? 'às ' + hora : dias === 1 ? 'ontem às ' + hora : 'em ' + d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' + hora;
}

function itensDasRotinas(rotinas, vistas, o = {}) {
  const agora = o.agora || Date.now();
  const logDe = o.logDe || (() => '');
  const marcas = vistas.rotinas || (vistas.rotinas = {});
  const itens = [];
  const falhando = new Set();
  let mudou = false;
  for (const t of Array.isArray(rotinas) ? rotinas : []) {
    // Windows: as do Agendador de Tarefas ('agendador') entram igual às do launchd
    if (!t || t.dele === false || !t.falhou || (t.fonte && t.fonte !== 'launchd' && t.fonte !== 'agendador') || typeof t.nome !== 'string') continue;
    // auditoria leva 12 (3): rotina do Cockpit sem leitura da pasta vigiada: o robô já pôs o item dele
    if (t.jaNaCaixa === true) continue;
    falhando.add(t.nome);
    let m = marcas[t.nome];
    if (!m) { m = marcas[t.nome] = { desde: new Date(agora).toISOString(), fora: false }; mudou = true; }
    if (m.fora) continue;
    const nome = umaLinha(t.titulo || t.nome, 80);
    const quando = t.ultima && !isNaN(new Date(t.ultima).getTime()) ? new Date(t.ultima).toISOString() : m.desde;
    const hora = t.ultima ? horaCurta(t.ultima, agora) : '';
    const titulo = t.residente ? nome + ' parou' : nome + ' falhou' + (hora ? ' ' + hora : '');
    const temLog = Array.isArray(t.logs) && t.logs.length > 0;
    itens.push({
      chave: 'rotina:' + t.nome, fonte: 'rotina', id: t.nome, origem: t.fonte === 'agendador' ? 'Rotinas do Windows' : 'Rotinas do Mac', titulo,
      resumo: t.motivo ? 'Motivo: ' + umaLinha(t.motivo, 200) + '.' : '', quando,
      arquivos: [], link: '', acoes: [],
      log: temLog ? variasLinhas(logDe(t), 2000) : '',
      rotina: { nome: t.nome, titulo: nome, temLog, podeRodar: t.podeDisparar === true && t.estado !== 'desativada' },
    });
  }
  for (const label of Object.keys(marcas)) if (!falhando.has(label)) { delete marcas[label]; mudou = true; }
  return { itens, mudou };
}

/* ---------------------------------------------------------------- 3: o robô do canal
   Achado PELOS DADOS, sem pasta de ninguém cravada no código: a rotina do launchd cujo script é
   <robo>/agendador/rodar-mac.sh, numa pasta que tem robo.py, wsf/registro.py, o registro
   dados/registro.sqlite e o Python do .venv. Sem isso, o adaptador fica quieto. */
function acharRoboCanal(rotinas, existe, path = pathPadrao) {
  for (const t of Array.isArray(rotinas) ? rotinas : []) {
    const alvo = t && typeof t.alvo === 'string' ? t.alvo : '';
    if (!alvo.startsWith('/') || !/\/agendador\/rodar-mac\.sh$/.test(alvo)) continue;
    const robo = path.dirname(path.dirname(alvo));
    const preciso = ['robo.py', 'wsf/registro.py', 'dados/registro.sqlite', '.venv/bin/python'];
    if (preciso.every((f) => existe(path.join(robo, f)))) return { robo, rotina: t.nome || '' };
  }
  return null;
}

/* O registro é lido SEM efeito colateral: o sqlite3 do macOS em modo só leitura, com a consulta
   como argumento. Não roda o robô (o `robo.py status` abriria o registro para escrita e
   gravaria o esquema). Registro em WAL sem o -shm ao lado (o robô fechou limpo) não abre em
   "mode=ro": aí vai "immutable=1", que lê o arquivo como está, sem criar nada na pasta. */
const SQL_CANAL = "SELECT v.id AS id, v.youtube_id AS yt, json_extract(v.receita, '$.titulo') AS titulo, "
  + 'v.atualizado_em AS quando, (SELECT ROUND(SUM(g.brl), 2) FROM gastos g WHERE g.video_id = v.id) AS custo '
  + "FROM videos v WHERE v.etapa = 'aguardando_aprovacao' ORDER BY v.id LIMIT 10";
const uriDoArquivo = (arq, modo) => 'file:' + arq.split('/').map(encodeURIComponent).join('/') + '?' + modo;
async function lerCanal(robo, lerSqlite, path = pathPadrao) {
  const db = path.join(robo, 'dados', 'registro.sqlite');
  let ultimoErro = '';
  for (const modo of ['mode=ro', 'immutable=1']) {
    const r = await lerSqlite(['-readonly', '-json', '-cmd', '.timeout 3000', uriDoArquivo(db, modo), SQL_CANAL]);
    if (r && r.codigo === 0) {
      const txt = String(r.stdout || '').trim();
      if (!txt) return { videos: [] };
      try { const j = JSON.parse(txt); return { videos: Array.isArray(j) ? j : [] }; }
      catch { return { videos: [], erro: 'o registro do robô respondeu algo que não é JSON' }; }
    }
    ultimoErro = umaLinha((r && (r.stderr || r.erro)) || 'o sqlite3 não respondeu', 200);
  }
  return { videos: [], erro: ultimoErro };
}

const ID_VIDEO = /^WSF-\d{1,6}$/;
const ID_YOUTUBE = /^[A-Za-z0-9_-]{6,20}$/;
function itensDoCanal(videos, achado, vistas, existe, path = pathPadrao) {
  const marcas = vistas.canal || (vistas.canal = {});
  const itens = [];
  const esperando = new Set();
  let mudou = false;
  const python = path.join(achado.robo, '.venv', 'bin', 'python');
  for (const v of Array.isArray(videos) ? videos : []) {
    if (!v || typeof v.id !== 'string' || !ID_VIDEO.test(v.id)) continue;
    esperando.add(v.id);
    if (marcas[v.id] && marcas[v.id].fora) continue;
    const capa = path.join(achado.robo, 'dados', 'trabalho', v.id, 'capa.jpg');
    const custo = Number(v.custo);
    const resumo = [
      typeof v.titulo === 'string' ? umaLinha(v.titulo, 200) : '',
      Number.isFinite(custo) && custo > 0 ? 'Custou R$ ' + custo.toFixed(2).replace('.', ',') + '.' : '',
      'Ele está privado no YouTube. Aprovado, publica sozinho às 09:00 (Brasília).',
    ].filter(Boolean).join('\n');
    itens.push({
      chave: 'canal:' + v.id, fonte: 'canal', id: v.id, origem: 'Robô do canal do YouTube',
      titulo: 'Vídeo ' + v.id + ' esperando sua aprovação', resumo,
      quando: quandoIso(v.quando, Date.now()),
      arquivos: existe(capa) ? [capa] : [],
      link: typeof v.yt === 'string' && ID_YOUTUBE.test(v.yt) ? 'https://www.youtube.com/watch?v=' + v.yt : '',
      acoes: [
        { rotulo: 'Aprovar', comando: [python, 'robo.py', 'aprovar', v.id], pasta: achado.robo, perigosa: true, pedeTexto: '',
          confirmacao: 'Aprovar o ' + v.id + '?\n\nEle continua privado e fica agendado para publicar sozinho às 09:00 (Brasília).' },
        { rotulo: 'Rejeitar…', comando: [python, 'robo.py', 'rejeitar', v.id], pasta: achado.robo, perigosa: false,
          pedeTexto: 'Por que rejeitar?', confirmacao: '' },
      ],
    });
  }
  for (const id of Object.keys(marcas)) if (!esperando.has(id)) { delete marcas[id]; mudou = true; }
  return { itens, mudou };
}

/* ---------------------------------------------------------------- a caixa
   opts: { fs, path, pasta: () => dir, casa, agora: () => ms,
           executar(bin, args, { cwd, timeout }) → { codigo, stdout, stderr, erro, sinal },
           lerSqlite(args) → { codigo, stdout, stderr },
           motivoDaTrava(argv, cwd) → '' | motivo,
           lerRotinas() → itens do painel Rotinas, logDaRotina(t) → texto,
           arquivoPermitidos: () => caminho do "Permitir sempre" (fora da pasta aberta) } */
function criarCaixa(opts) {
  const fs = opts.fs || fsPadrao;
  const path = opts.path || pathPadrao;
  const agora = opts.agora || (() => Date.now());
  const casa = opts.casa || osPadrao.homedir();
  const pasta = () => opts.pasta();
  /* leva 19: caminho de rede (\\servidor\...) conta como "não existe" SEM olhar o disco: no Windows, só perguntar se
     existe já manda o login do usuário (NTLM) ao servidor (abrir-seguro.js). O .json vem de qualquer robô. */
  const existe = (p) => { if (ehCaminhoDeRede(p)) return false; try { return fs.existsSync(p); } catch { return false; } };
  const ehPasta = (p) => { if (ehCaminhoDeRede(p)) return false; try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  let ultimos = new Map();            // chave -> item interno (com o comando): a fonte das ações
  let contagem = 0;
  let ultimaLimpeza = 0;
  const emAndamento = new Set();

  /* auditoria leva 11: o .vistas.json torto (lista, ou "rotinas" virando texto) quebrava a caixa
     inteira (atribuir campo em texto é erro no modo estrito) ou fazia o Descartar nunca valer
     (a lista perde os campos ao gravar, e a rotina descartada voltava a cada leitura) */
  const objetoSimples = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  function lerVistas() {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(pasta(), VISTAS), 'utf8')); } catch { return {}; }
    if (!objetoSimples(j)) return {};
    for (const k of ['rotinas', 'canal']) if (k in j && !objetoSimples(j[k])) delete j[k];
    for (const k of ['rotinas', 'canal']) if (j[k]) for (const n of Object.keys(j[k])) if (!objetoSimples(j[k][n])) delete j[k][n];
    return j;
  }
  function gravarAtomico(arq, texto) {
    const tmp = arq + '.' + process.pid + '.tmp';
    try { fs.writeFileSync(tmp, texto); fs.renameSync(tmp, arq); return true; }
    catch { try { fs.unlinkSync(tmp); } catch {} return false; }
  }
  const gravarVistas = (v) => gravarAtomico(path.join(pasta(), VISTAS), JSON.stringify(v));

  /* auditoria leva 11: o "Permitir sempre para este robô" (a combinação origem + programa +
     subcomando, pela assinatura). Mora FORA da pasta aberta (opts.arquivoPermitidos, na pasta de
     dados do Cockpit): a pasta aberta é onde qualquer robô escreve, e um robô não pode se dar
     permissão gravando ali. Sem o arquivo (teste), fica só na memória. */
  const permitidosNaMemoria = {};
  function lerPermitidos() {
    if (!opts.arquivoPermitidos) return permitidosNaMemoria;
    let j;
    try { j = JSON.parse(fs.readFileSync(opts.arquivoPermitidos(), 'utf8')); } catch { return {}; }
    if (!objetoSimples(j)) return {};
    for (const k of Object.keys(j)) if (!/^[0-9a-f]{24}$/.test(k) || !objetoSimples(j[k])) delete j[k];
    return j;
  }
  const permitido = (assinatura) => Object.prototype.hasOwnProperty.call(lerPermitidos(), assinatura);
  function permitirSempre(c) {
    const lista = lerPermitidos();
    lista[c.assinatura] = { origem: c.origem, programa: c.programa, sub: c.sub, em: new Date(agora()).toISOString() };
    if (!opts.arquivoPermitidos) return true;
    try { fs.mkdirSync(path.dirname(opts.arquivoPermitidos()), { recursive: true }); } catch {}
    return gravarAtomico(opts.arquivoPermitidos(), JSON.stringify(lista, null, 1));
  }
  // só a ação de um .json da pasta (de um robô de fora) passa pela primeira vez; as que o Cockpit monta não
  const comboDe = (it, a) => (it && it.fonte === 'pasta' ? combinacaoDaAcao(it.origem, a, path) : null);

  function garantirPasta() {
    // só do dono (vale na criação): o que os robôs dele publicam não é de mais ninguém no Mac
    try { fs.mkdirSync(path.join(pasta(), PASTA_ARQUIVO), { recursive: true, mode: 0o700 }); return true; } catch { return false; }
  }

  // o arquivo/ guarda 30 dias; a limpeza roda no máximo a cada 6 h (a lista é lida a cada minuto)
  function limparArquivo() {
    const t = agora();
    if (t - ultimaLimpeza < 6 * 3600 * 1000) return 0;
    ultimaLimpeza = t;
    const dir = path.join(pasta(), PASTA_ARQUIVO);
    let apagados = 0;
    let nomes = [];
    try { nomes = fs.readdirSync(dir); } catch { return 0; }
    for (const n of nomes) {
      if (!/\.json$/i.test(n)) continue;
      try {
        const f = path.join(dir, n), st = fs.lstatSync(f);
        if (st.isFile() && t - st.mtimeMs > GUARDAR_DIAS * 86400000) { fs.unlinkSync(f); apagados++; }
      } catch {}
    }
    return apagados;
  }

  /* auditoria leva 11: entre o lstat e a leitura o robô pode trocar o arquivo por um atalho ou
     por um "fifo" (pipe com nome): o readFileSync de um fifo espera para sempre e congelava o app
     inteiro (o main é um só). Abre sem seguir atalho e sem esperar, confere de novo no arquivo
     aberto (fstat) e lê no máximo o teto. */
  function lerSeguro(f) {
    const C = fs.constants || {};
    let fd;
    try { fd = fs.openSync(f, (C.O_RDONLY || 0) | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0)); }
    catch { return { erro: 'não é um arquivo comum (atalho ou pasta)' }; }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return { erro: 'não é um arquivo comum (atalho ou pasta)' };
      if (st.size > LIMITE.bytes) return { erro: 'maior que 64 KB' };
      const buf = Buffer.alloc(LIMITE.bytes + 1);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      if (n > LIMITE.bytes) return { erro: 'maior que 64 KB' };
      return { texto: buf.subarray(0, n).toString('utf8') };
    } catch { return { erro: 'não consegui ler o arquivo' }; }
    finally { try { fs.closeSync(fd); } catch {} }
  }

  /* 1: a pasta. Só *.json soltos (nada de atalho, pasta ou arquivo oculto), até 200, cada um até
     64 KB. O .tmp da gravação atômica não termina em .json: nunca é lido pela metade. */
  function lerPasta() {
    const dir = pasta();
    const itens = [], defeituosos = [];
    let nomes = [];
    try { nomes = fs.readdirSync(dir).filter(nomeOk).sort(); } catch { return { itens, defeituosos }; }
    for (const nome of nomes.slice(0, LIMITE.naPasta)) {
      const f = path.join(dir, nome);
      let st;
      try { st = fs.lstatSync(f); } catch { continue; }
      if (!st.isFile()) { defeituosos.push({ nome, erro: 'não é um arquivo comum (atalho ou pasta)' }); continue; }
      if (st.size > LIMITE.bytes) { defeituosos.push({ nome, erro: 'maior que 64 KB' }); continue; }
      let cru;
      const lido = lerSeguro(f);
      if (lido.erro) { defeituosos.push({ nome, erro: lido.erro }); continue; }
      try { cru = JSON.parse(lido.texto); } catch { defeituosos.push({ nome, erro: 'não é um JSON válido' }); continue; }
      const v = validarItem(cru, st.mtimeMs);
      if (!v.ok) { defeituosos.push({ nome, erro: v.erro }); continue; }
      itens.push({ ...v.item, chave: 'arq:' + nome, fonte: 'pasta', nome });
    }
    if (nomes.length > LIMITE.naPasta) defeituosos.push({ nome: '…', erro: 'mais de ' + LIMITE.naPasta + ' itens na pasta: o resto fica de fora até você arquivar alguns' });
    return { itens, defeituosos };
  }

  // o item como a tela recebe: sem o comando (só uma linha para ler), com o que existe no disco
  function paraTela(it) {
    const out = {
      chave: it.chave, fonte: it.fonte, id: it.id, origem: it.origem, titulo: it.titulo, resumo: it.resumo,
      quando: it.quando, link: it.link || '',
      arquivos: (it.arquivos || []).map((c, indice) => ({ indice, nome: ultimoNome(c), caminho: c, imagem: ehImagem(c), existe: existe(c) })),
      acoes: (it.acoes || []).map((a, indice) => {
        let motivo = '';
        try { motivo = opts.motivoDaTrava ? String(opts.motivoDaTrava(a.comando, a.pasta || casa) || '') : ''; } catch {}
        const combo = comboDe(it, a);
        const out = {
          indice, rotulo: a.rotulo, perigosa: a.perigosa, motivo, pedeTexto: a.pedeTexto, confirmacao: a.confirmacao,
          comandoTexto: comandoParaLer(a.comando), assinatura: assinaturaDaAcao(a),
          indisponivel: a.pasta && !ehPasta(a.pasta) ? 'a pasta desta ação não existe mais' : '',
        };
        if (combo && !permitido(combo.assinatura)) {
          out.primeiraVez = true;
          out.comandoInteiro = comandoInteiro(a.comando);
          out.pastaDaAcao = a.pasta || casa;
          out.podePermitirSempre = !a.perigosa && !motivo;
        }
        return out;
      }),
    };
    if (it.log != null) out.log = it.log;
    if (it.rotina) out.rotina = it.rotina;
    if (it.nome) out.nome = it.nome;
    return out;
  }

  async function listar() {
    garantirPasta();
    limparArquivo();
    const { itens, defeituosos } = lerPasta();
    const vistas = lerVistas();
    let mudou = false, avisoCanal = '';
    let rotinas = [];
    try { rotinas = opts.lerRotinas ? (await opts.lerRotinas()) || [] : []; } catch {}
    const rr = itensDasRotinas(rotinas, vistas, { agora: agora(), logDe: (t) => { try { return opts.logDaRotina ? opts.logDaRotina(t) : ''; } catch { return ''; } } });
    itens.push(...rr.itens); mudou = mudou || rr.mudou;
    const achado = acharRoboCanal(rotinas, existe, path);
    if (achado && opts.lerSqlite) {
      try {
        const c = await lerCanal(achado.robo, opts.lerSqlite, path);
        if (c.erro) avisoCanal = 'Não consegui ler o registro do robô do canal: ' + c.erro;
        const rc = itensDoCanal(c.videos, achado, vistas, existe, path);
        itens.push(...rc.itens); mudou = mudou || rc.mudou;
      } catch (e) { avisoCanal = 'Não consegui ler o registro do robô do canal: ' + umaLinha(e && e.message, 200); }
    }
    if (mudou) gravarVistas(vistas);
    itens.sort((a, b) => String(b.quando).localeCompare(String(a.quando)) || a.chave.localeCompare(b.chave));
    ultimos = new Map(itens.map((it) => [it.chave, it]));
    contagem = itens.length;
    return { itens: itens.map(paraTela), defeituosos, pasta: pasta(), aviso: avisoCanal };
  }

  // o arquivo N de um item, como o main leu (a tela nunca manda caminho)
  function arquivoDe({ chave, indice } = {}) {
    const it = ultimos.get(String(chave || ''));
    if (!it) return { erro: 'este item não está mais na caixa: atualize a lista' };
    const c = Number.isInteger(indice) ? (it.arquivos || [])[indice] : undefined;
    if (!c) return { erro: 'arquivo inválido' };
    if (!existe(c)) return { erro: 'o arquivo não existe mais: ' + c };
    return { caminho: c, imagem: ehImagem(c) };
  }
  function linkDe({ chave } = {}) {
    const it = ultimos.get(String(chave || ''));
    if (!it || !linkOk(it.link)) return { erro: 'este item não tem link' };
    return { link: it.link };
  }

  /* Rodar a ação N do item. Só depois do clique (quem chama é o canal da tela do Mac) e, se for
     perigosa ou casar na trava, só com `confirmado: true` — sem isso volta { precisaConfirmar }. */
  async function acao({ chave, indice, texto, confirmado, assinatura, permitirSempre: sempre } = {}) {
    const it = ultimos.get(String(chave || ''));
    if (!it) return { erro: 'este item não está mais na caixa: atualize a lista' };
    const a = Number.isInteger(indice) ? (it.acoes || [])[indice] : undefined;
    if (!a) return { erro: 'ação inválida' };
    if (typeof assinatura !== 'string' || assinatura !== assinaturaDaAcao(a)) return { erro: 'o robô mudou este item depois que a lista foi aberta: confira de novo', mudou: true };
    let motivo = '';
    try { motivo = opts.motivoDaTrava ? String(opts.motivoDaTrava(a.comando, a.pasta || casa) || '') : ''; } catch {}
    // auditoria leva 11: comando novo deste robô pede OK com o comando inteiro e a pasta
    const combo = comboDe(it, a);
    const novo = !!combo && !permitido(combo.assinatura);
    if ((a.perigosa || motivo || novo) && confirmado !== true) {
      const r = { precisaConfirmar: true, motivo, confirmacao: a.confirmacao, comandoTexto: comandoParaLer(a.comando) };
      if (novo) Object.assign(r, { primeiraVez: true, origem: it.origem, comandoInteiro: comandoInteiro(a.comando), pastaDaAcao: a.pasta || casa, podePermitirSempre: !a.perigosa && !motivo });
      return r;
    }
    const m = montarExecucao(a, texto, { existe, ehPasta, path, casa });
    if (m.erro) return { erro: m.erro };
    // "Permitir sempre": só o comando que não é perigoso nem casa na trava (esses perguntam sempre)
    if (novo && sempre === true && !a.perigosa && !motivo) permitirSempre(combo);
    const trava = it.chave + '#' + indice;
    if (emAndamento.has(trava)) return { erro: 'esta ação já está rodando' };
    emAndamento.add(trava);
    try {
      const r = (await opts.executar(m.bin, m.args, { cwd: m.cwd, timeout: PRAZO_ACAO })) || {};
      const saida = [r.stdout, r.stderr].filter((x) => x && String(x).trim()).join('\n').trim();
      const fim = saida.length > LIMITE.saida ? '…' + saida.slice(-LIMITE.saida) : saida;
      const ok = r.codigo === 0;
      return { ok, codigo: r.codigo == null ? null : r.codigo, saida: fim,
        erro: ok ? '' : r.sinal ? 'parou por tempo (' + r.sinal + ')' : r.erro ? umaLinha(r.erro, 200) : 'terminou com erro (código ' + r.codigo + ')' };
    } finally { emAndamento.delete(trava); }
  }

  /* Concluído / Descartar: o .json sai da caixa para arquivo/ (com a data e o jeito no nome) e
     ganha a data de agora — é dela que contam os 30 dias. Arquivo com defeito também pode ser
     descartado (é a faxina de quem escreveu o robô). Item montado pelo Cockpit: cópia + marca. */
  function concluir({ chave, como } = {}) {
    if (como !== 'concluido' && como !== 'descartado') return { erro: 'pedido inválido' };
    const k = String(chave || '');
    garantirPasta();
    const t = agora();
    const carimbo = new Date(t).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const destinoLivre = (base) => {
      let f = path.join(pasta(), PASTA_ARQUIVO, carimbo + '-' + como + '-' + base);
      for (let i = 2; existe(f) && i < 100; i++) f = path.join(pasta(), PASTA_ARQUIVO, carimbo + '-' + como + '-' + i + '-' + base);
      return f;
    };
    if (k.startsWith('arq:')) {
      const nome = k.slice(4);
      if (!nomeOk(nome)) return { erro: 'nome de arquivo inválido' };
      const origem = path.join(pasta(), nome);
      try { const st = fs.lstatSync(origem); if (!st.isFile() && !st.isSymbolicLink()) return { erro: 'não é um arquivo comum' }; } catch { return { ok: true, sumiu: true }; }
      const destino = destinoLivre(nome);
      try {
        fs.renameSync(origem, destino);
        try { fs.utimesSync(destino, new Date(t), new Date(t)); } catch {}
      } catch (e) { return { erro: 'não consegui arquivar: ' + umaLinha(e && e.message, 160) }; }
      ultimos.delete(k); contagem = Math.max(0, contagem - 1);
      return { ok: true };
    }
    const it = ultimos.get(k);
    if (!it || (it.fonte !== 'rotina' && it.fonte !== 'canal')) return { erro: 'este item não está mais na caixa: atualize a lista' };
    const vistas = lerVistas();
    const grupo = it.fonte === 'rotina' ? (vistas.rotinas || (vistas.rotinas = {})) : (vistas.canal || (vistas.canal = {}));
    grupo[it.id] = { ...(grupo[it.id] || {}), desde: (grupo[it.id] && grupo[it.id].desde) || new Date(t).toISOString(), fora: true };
    if (!gravarVistas(vistas)) return { erro: 'não consegui gravar na pasta da caixa' };
    const copia = { id: it.id, origem: it.origem, titulo: it.titulo, resumo: it.resumo, quando: it.quando, arquivos: it.arquivos, link: it.link || undefined, arquivado: { como, em: new Date(t).toISOString(), fonte: it.fonte } };
    gravarAtomico(destinoLivre(it.fonte + '-' + it.id.replace(/[^A-Za-z0-9._-]/g, '_') + '.json'), JSON.stringify(copia, null, 2));
    ultimos.delete(k); contagem = Math.max(0, contagem - 1);
    return { ok: true };
  }

  return { listar, acao, concluir, arquivoDe, linkDe, contagem: () => contagem, pasta, limparArquivo, permitido, _ultimos: () => ultimos };
}

module.exports = {
  criarCaixa, validarItem, montarExecucao, comandoParaLer, comandoInteiro, combinacaoDaAcao, assinaturaDaAcao, limparTexto, itensDasRotinas, acharRoboCanal, lerCanal,
  itensDoCanal, uriDoArquivo, ehImagem, linkOk, nomeOk, LIMITE, GUARDAR_DIAS, SQL_CANAL,
};
