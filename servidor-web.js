/* A mesma interface e os mesmos históricos do Mac, pelo Tailscale.
   No modo protegido, só escuta no próprio Mac: o Tailscale entrega a conexão ali. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');

const cacheArq = new Map();
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.ico': 'image/x-icon' };
Object.assign(TIPOS, { '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream' });

/* O que o telefone PODE pedir ao Mac. E a mesma lista que o renderer/web.js usa, ou seja,
   tudo que a tela do celular realmente faz — e nada alem disso. Antes valia qualquer nome de
   comando do app: quem descobrisse a senha nao via so as conversas, rodava o que quisesse aqui.
   Ficaram de fora de proposito os que abrem um terminal de verdade no Mac (term:run, term:input,
   term:resize, term:kill) e o shell:open, que manda o Finder abrir um caminho — e abrir um .app
   e rodar programa. Pelo celular esses cinco agora respondem "so funciona no Mac".
   Mexeu no renderer/web.js? Ponha o nome novo aqui tambem, senao o telefone nao alcanca. */
const PERMITIDOS = new Set([
  // espelho do Mac (16/11): ler o retrato dos chats e pedir que o MAC faca (enviar, parar...)
  'espelho:estado', 'espelho:cmd',
  'cano:feito',   // 22/12: 'aquele numero ja foi feito?' (quem responde e o atenderPedido)
  'voz:estado', 'voz:celular',   // 30/11: ouvir com a voz clonada no celular
  'catalogo:estado',   // 22/12: a lista de modelos do Mac, só leitura
  'tela:erro',   // 22/12: um erro da tela do celular vira uma linha no cockpit.log
  'config:get', 'sys:home', 'sys:pessoal', 'fs:list', 'fs:read', 'fs:buscarArquivos',
  'pane:start', 'pane:send', 'pane:respond', 'pane:perguntas', 'pane:plano', 'sessions:tempo', 'pane:settings', 'pane:steer',
  'pane:compactar', 'pane:interrupt', 'pane:stop', 'pane:approve',
  // so LEITURA (R2-012): o celular usa isso so pra reconciliar no reconnect, nunca muda nada no Mac
  'pane:estado',
  'codex:models', 'codex:api-status', 'codex:apps',
  'sessions:claude', 'sessions:codex', 'sessions:cli', 'sessions:acp', 'sessions:history', 'sessions:passos', 'registro:anotar',
  'sessions:titulo', 'sessions:buscar', 'sessions:claudeRemoto', 'sessions:historyRemoto',
  'sessao:renomear', 'sessao:nomeCurto', 'sessao:donoNome', 'sessao:fork',
  // a costura das conversas quando se troca de IA (ler e gravar; apagar so no Mac)
  'ligacoes:ler', 'ligacoes:gravar',
  'acp:config', 'skills:list', 'prompts:ler', 'prompts:salvar',
  'anexo:ler', 'imagem:salvar', 'ocr:ler',
  // ditar do celular: ele grava pelo microfone DELE e o Mac so passa o texto a limpo,
  // igual ao ocr:ler da foto. Sem este nome aqui o audio era gravado e jogado fora.
  'voz:transcrever',
  'quadro:salvar', 'quadro:rascunhoGravar', 'quadro:rascunhoLer',
  'arquivo:ver', 'arquivo:verVps', 'term:linhaShell',
  'arquivo:revisar', 'arquivo:revisaoConferir',
  'conta:ler', 'uso:ler', 'gemini:modelos', 'agentes:claude', 'agentes:nomes', 'detalhe:perguntar', 'detalhe:cancelar', 'lousa:ler', 'lousa:gravar', 'git:status', 'git:diff',
  'motores:versoes', 'motores:disponiveis', 'rotinas:listar', 'robos:outros',
  'mcp:list', 'mcp:acao', 'auth:acao',
  /* Estes tres a tela do celular OFERECE no menu, e sem eles aqui o toque so respondia
     "so funciona no Mac". Nenhum abre terminal: config:claude so LE e devolve contagem
     (nao volta chave nem senha), arquivo:desfazer volta uma edicao que o agente ja fez e
     recusa se o arquivo mudou depois, e vault:salvar grava a conversa no Obsidian. Quem
     entrou com a senha ja manda o agente escrever arquivo pelo pane:send: estes tres nao
     abrem porta nova nenhuma. */
  'config:claude', 'arquivo:desfazer', 'vault:salvar',
  // g2-estudar: o Estudar (registro dos estudos e baralho de cartões, arquivos do Mac). Apagar e salvar no caderno ficam só no Mac.
  'estudo:listar', 'estudo:gravar', 'cartoes:listar', 'cartoes:guardar', 'cartoes:responder',
  /* g4-seguranca: a caixa de revisão só para VER (sem comando, caminho nem log) e o "aprovar de
     longe": ver o pedido de um chat do Mac (leitura) e responder a ele pelos mesmos pane:approve /
     pane:plano / pane:perguntas que já estão aqui, com a chave e o chat conferidos no main. */
  'revisao:listar', 'longe:ver', 'longe:responder',
  // g6-automacao: o celular VÊ os funcionários (lista sem caminho) e diz "Já resolvi"
  'funcionarios:listar', 'funcionarios:resolvi',
]);

/* A sessao era procurada solta no meio do texto dos cookies: 'ck=' casa dentro de
   'track=abc123', e o servidor lia o valor errado — o telefone ficava pedindo senha mesmo ja
   logado. Agora o nome do cookie tem de comecar de verdade (no inicio ou logo depois do ';')
   e o valor tem o tamanho certo do nosso token. */
const pegarSessao = (cabecalho) =>
  (String(cabecalho || '').match(/(?:^|;\s*)ck=([a-f0-9]{64})(?:;|$)/) || [])[1];

function ipDaRede() {
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return '127.0.0.1';
}

/* ===================== foto e video do telefone (rota /upload) =====================
   Antes TODO anexo do celular ia pelo WebSocket, em base64, e morria de tres jeitos: base64
   engorda o arquivo um terco, o quadro do WebSocket tem teto, e o Mac ainda precisava segurar
   o paredao inteiro na memoria antes de gravar. Video de 1m47 nao passava de jeito nenhum.
   Aqui o arquivo desce direto para o disco enquanto chega. */

const LIMITE_UPLOAD = 500 * 1024 * 1024;   // teto generoso, mas existe: 500 MB

/* Onde o print colado ja mora hoje: userData/colados, a mesma pasta do imagem:salvar do
   main.js, com a mesma faxina automatica de 7 dias. Quem chama criar() pode mandar o caminho
   pronto (os testes mandam); dentro do app a gente pergunta ao Electron, igual o main faz. */
function pastaDeColados(caminho) {
  if (caminho) return String(caminho);
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return path.join(app.getPath('userData'), 'colados');
  } catch {}
  return path.join(os.homedir(), 'Library', 'Application Support', 'cockpit', 'colados');
}

/* O que os primeiros bytes DIZEM que o arquivo e'. O nome e a extensao que vem do telefone
   nao valem nada (num nome cabe "../../" e um ".mov" pode ser qualquer coisa por dentro),
   entao o tipo sai daqui. Cobre o que um iPhone manda: foto (png, jpg, gif, webp, heic) e
   video (mov, mp4, webm). */
/* 16/11: documento tambem entra pelo celular (antes: "outro tipo de arquivo, so pelo Mac").
   O conteudo continua mandando: PDF pela assinatura, Office pelo "PK" do zip, e texto so quando
   o nome diz que e texto E nao ha byte zero no comeco. Script sem nome continua recusado. */
const EXT_OFFICE = new Set(['docx', 'xlsx', 'pptx', 'zip', 'pages', 'numbers', 'key']);
const EXT_TEXTO = new Set(['txt', 'md', 'csv', 'tsv', 'json']);
function tipoDocumento(b, extNome) {
  const txt = (i, f) => b.subarray(i, f).toString('latin1');
  if (b.length >= 5 && txt(0, 5) === '%PDF-') return 'pdf';
  if (b.length >= 4 && txt(0, 4) === 'PK\x03\x04') return EXT_OFFICE.has(extNome) ? extNome : 'zip';
  if (EXT_TEXTO.has(extNome) && b.length && !b.subarray(0, 4096).includes(0)) return extNome;
  return '';
}
function tipoPelosBytes(b) {
  if (b.length < 12) return '';
  const txt = (i, f) => b.subarray(i, f).toString('latin1');
  if (txt(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (txt(0, 4) === 'GIF8') return 'gif';
  if (txt(0, 4) === 'RIFF' && txt(8, 12) === 'WEBP') return 'webp';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (txt(4, 8) === 'ftyp') {            // familia do .mov/.mp4/.heic: a marca vem logo depois
    const marca = txt(8, 12);
    if (marca === 'qt  ') return 'mov';
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heim', 'heis'].includes(marca)) return 'heic';
    return 'mp4';
  }
  return '';
}

/* Quando o navegador manda o arquivo dentro de um formulario (multipart), ele embrulha:
   uma linha de fronteira, os cabecalhos do campo, uma linha em branco, o arquivo, e a
   fronteira de novo no fim. Esta funcao devolve so' o miolo, pedaco por pedaco, sem nunca
   juntar o arquivo inteiro na memoria. Guarda so' o rabinho de cada pedaco, porque a
   fronteira pode chegar partida entre dois. */
function cortadorMultipart(fronteira) {
  if (!fronteira || fronteira.length > 200 || /[\r\n]/.test(fronteira)) throw new Error('fronteira inválida');
  const marca = Buffer.from('\r\n--' + fronteira);
  let fase = 'cabecalho', resto = Buffer.alloc(0), acabou = false;
  const cortar = (entrada) => {
    if (acabou) return Buffer.alloc(0);
    resto = resto.length ? Buffer.concat([resto, entrada]) : entrada;
    if (fase === 'cabecalho') {
      const i = resto.indexOf('\r\n\r\n');                  // a linha em branco abre o arquivo
      if (i < 0) {
        if (resto.length > 16384) throw new Error('formulario estranho');
        return Buffer.alloc(0);
      }
      if (i > 16384 || !resto.subarray(0, i).toString('latin1').startsWith('--' + fronteira + '\r\n')) throw new Error('formulario estranho');
      resto = resto.subarray(i + 4); fase = 'corpo';
    }
    // Bytes parecidos dentro de um vídeo não são uma fronteira. Só termina
    // quando também chegaram os dois bytes que fecham/separam o campo.
    let f = resto.indexOf(marca);
    while (f >= 0 && resto.length >= f + marca.length + 2) {
      const sufixo = resto.subarray(f + marca.length, f + marca.length + 2).toString('latin1');
      if (sufixo === '--' || sufixo === '\r\n') {
        acabou = true; const saida = resto.subarray(0, f); resto = Buffer.alloc(0); return saida;
      }
      f = resto.indexOf(marca, f + 1);
    }
    const guardar = Math.min(resto.length, marca.length + 1);
    const saida = resto.subarray(0, resto.length - guardar);
    resto = resto.subarray(resto.length - guardar);
    return saida;
  };
  cortar.terminou = () => acabou;
  return cortar;
}

// pagina de outro site nao fala com o Cockpit. O cookie ja e' SameSite=Strict; isto e' o
// cinto de seguranca do suspensorio, o mesmo cuidado que o WebSocket ja toma la embaixo.
const mesmaOrigem = (req, endereco = '') => {
  const o = String(req.headers.origin || '');
  if (!o) return true;                   // pedido sem origem nao nasceu na pagina de outro site
  try {
    const origem = new URL(o);
    if (!['http:', 'https:'].includes(origem.protocol)) return false;
    // O Tailscale recebe HTTPS e entrega HTTP no loopback. A origem pública
    // continua HTTPS, mesmo que o proxy reescreva o Host para 127.0.0.1.
    if (origem.host === String(req.headers.host || '')) return true;
    try { return origem.origin === new URL(endereco).origin; } catch { return false; }
  } catch { return false; }
};

/* POST /upload — recebe UM arquivo e grava em colados/, escrevendo enquanto recebe.
   O corpo pode vir dos dois jeitos que o navegador usa: o arquivo cru
   (fetch('/upload', { method: 'POST', body: arquivo })) ou um formulario multipart com o
   arquivo no primeiro campo. Devolve { arquivo: "/caminho/no/mac" } — o mesmo formato do
   imagem:salvar, para o renderer/web.js so' trocar de porta de entrada. */
function receberUpload(req, res, { temSessao, pasta, endereco, prefixo = 'celular', qualquer = false, paraTela = (x) => x }) {
  const responder = (status, corpo, fechar) => {
    if (res.headersSent) return;
    const cab = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (fechar) {
      cab.Connection = 'close';
      cab['Content-Length'] = Buffer.byteLength(JSON.stringify(corpo));
      // fecha a torneira DEPOIS que a resposta sai. Sem isto o Mac continuaria engolindo os
      // 500 MB que ja recusou, e o telefone veria a conexao cair em vez de ler o aviso.
      res.on('finish', () => { try { req.destroy(); } catch {} });
    }
    res.writeHead(status, cab);
    res.end(JSON.stringify(corpo));
  };
  // toda recusa fecha a conexao: o arquivo ja esta subindo e nao adianta deixar o resto chegar
  if (req.method !== 'POST') return responder(405, { error: 'use POST' }, true);
  if (!temSessao) return responder(401, { error: 'sessão expirada, entre de novo no Cockpit' }, true);
  if (!mesmaOrigem(req, endereco)) return responder(403, { error: 'origem inválida' }, true);

  const grande = 'arquivo grande demais (o limite é 500 MB)';
  const soFotoVideo = 'só foto ou vídeo, ou documento (pdf, docx, xlsx, pptx, txt, md, csv)';
  const naoGravou = 'não consegui gravar o arquivo' + (qualquer ? '' : ' no Mac');
  let extNome = '', apelido = '';
  try {
    const nomeDeFora = decodeURIComponent(String(req.headers['x-nome'] || new URL(req.url, 'http://x').searchParams.get('nome') || ''));
    extNome = (nomeDeFora.match(/\.([a-z0-9]{1,8})$/i) || [])[1] || '';
    extNome = extNome.toLowerCase();
    // o nome de fora so empresta um apelido limpo (letras, numeros e hifen): sem barra, sem ponto
    apelido = nomeDeFora.replace(/\.[^.]*$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  } catch {}
  if (Number(req.headers['content-length'] || 0) > LIMITE_UPLOAD) return responder(413, { error: grande }, true);

  const tipo = String(req.headers['content-type'] || '');
  const fronteira = (tipo.match(/boundary=(?:"([^"]+)"|([^;]+))/i) || []).slice(1).find(Boolean);
  if (/^multipart\//i.test(tipo) && !fronteira) return responder(400, { error: 'não entendi o formulário' }, true);
  let cortar; try { cortar = fronteira ? cortadorMultipart(fronteira.trim()) : (p) => p; }
  catch { return responder(400, { error: 'não entendi o formulário' }, true); }

  let fluxo = null, destino = '', cabeca = Buffer.alloc(0), total = 0, falhou = false, pronto = false;
  // conexao cortada no meio (ele saiu do app, o Wi-Fi trocou) nao pode deixar meio video na pasta
  const limpar = () => {
    const f = fluxo; fluxo = null;
    if (f) { try { f.destroy(); } catch {} }
    if (destino) { try { fs.unlinkSync(destino); } catch {} destino = ''; }
  };
  const desistir = (status, msg) => { if (falhou) return; falhou = true; limpar(); responder(status, { error: msg }, true); };

  req.on('data', (parte) => {
    if (falhou || pronto) return;
    let dados; try { dados = cortar(parte); } catch { return desistir(400, 'não entendi o formulário'); }
    total += dados.length;
    if (total > LIMITE_UPLOAD) return desistir(413, grande);
    if (!dados.length) return;
    if (!fluxo) {
      cabeca = cabeca.length ? Buffer.concat([cabeca, dados]) : dados;
      if (cabeca.length < 12) return;                        // ainda nao da para saber o que e'
      if (!abrirDestino(tipoDe(cabeca))) return;
      dados = cabeca; cabeca = Buffer.alloc(0);
    }
    // segura a torneira quando o disco fica para tras (video grande)
    if (!fluxo.write(dados)) { req.pause(); fluxo.once('drain', () => { try { req.resume(); } catch {} }); }
  });
  // `qualquer` (versão da equipe): aceita todo arquivo, com a extensão do nome quando os bytes não dizem
  function tipoDe(b) {
    const t = tipoPelosBytes(b);
    if (!qualquer) return t || tipoDocumento(b, extNome);
    return t && !(t === 'mp4' && extNome === 'm4a') ? t : (extNome || tipoDocumento(b, extNome) || 'bin');
  }
  function abrirDestino(ext) {
      if (!ext) { desistir(415, soFotoVideo); return false; }
      try {
        fs.mkdirSync(pasta, { recursive: true });
        const raiz = fs.realpathSync(pasta);
        // o nome nasce AQUI. Nada do que veio do telefone entra nele: e' por nome de fora que
        // se escapa da pasta com ../../
        const nome = prefixo + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + (apelido ? '-' + apelido : '') + '.' + ext;
        const caminho = path.resolve(raiz, nome);
        // e ainda assim confere DEPOIS de resolver: tem de cair dentro de colados/
        if (path.dirname(caminho) !== raiz) return desistir(400, 'caminho inválido');
        // 'wx' = so' cria arquivo novo; nunca sobrescreve nem segue atalho plantado ali
        // Abre antes de aceitar mais dados: abortar enquanto o open assíncrono
        // ainda estava na fila deixava um arquivo vazio depois da limpeza.
        const fd = fs.openSync(caminho, 'wx');
        destino = caminho;
        fluxo = fs.createWriteStream(destino, { fd });
        fluxo.on('error', () => desistir(500, naoGravou));
      } catch { desistir(500, naoGravou); return false; }
      return true;
  }

  req.on('end', () => {
    if (falhou || pronto) return;
    if (cortar.terminou && !cortar.terminou()) return desistir(400, 'o arquivo chegou incompleto; tente anexar de novo');
    // arquivo de texto pequeno (menos de 12 bytes) so se resolve aqui no fim
    if (!fluxo && cabeca.length) {
      if (!abrirDestino(tipoDe(cabeca))) return;
      fluxo.write(cabeca); cabeca = Buffer.alloc(0);
    }
    if (!fluxo) return desistir(400, 'não chegou nenhum arquivo');
    pronto = true;
    const f = fluxo, caminho = destino; fluxo = null;
    f.end(() => responder(200, paraTela({ arquivo: caminho, bytes: total })));
  });

  const abortou = () => { if (pronto || falhou) return; falhou = true; limpar(); };
  req.on('aborted', abortou);
  req.on('error', abortou);
  res.on('close', abortou);
}

/* ===================== um pedido, uma vez (22/12) =====================
   A tela que cai e volta manda o mesmo pedido com o MESMO numero. Aqui fica guardado o que aquele
   numero deu (ou a espera dele, se ainda esta rodando), e ele nunca executa de novo. Serve ao
   celular (daqui) e ao time (equipe-servidor.js). */
function memoriaDePedidos() {
  const feitos = new Map();   // dono\nvez -> { em, promessa, rodando }
  const TETO = 2000, PRAZO = 12 * 60 * 60 * 1000, GRANDE = 64 * 1024;
  const faxina = () => {
    const velho = Date.now() - PRAZO;
    for (const [chave, item] of feitos) {
      if (feitos.size <= TETO && item.em > velho) break;   // o Map guarda na ordem de chegada
      if (!item.rodando) feitos.delete(chave);
    }
  };
  return {
    ver(chave) { faxina(); const ja = feitos.get(chave); return ja ? ja.promessa : null; },
    rodar(chave, fazer) {
      const ja = this.ver(chave);
      if (ja) return ja;
      const item = { em: Date.now(), rodando: true, promessa: null };
      item.promessa = Promise.resolve().then(fazer).then((r) => {
        item.rodando = false;
        let tamanho = 0; try { tamanho = (JSON.stringify(r.resposta) || '').length; } catch {}
        // resposta grande nao fica na memoria: so a marca de que ja foi
        if (tamanho > GRANDE) item.promessa = Promise.resolve({ resposta: { ok: true, jaFeito: true }, erro: r.erro });
        return r;
      });
      feitos.set(chave, item);
      return item.promessa;
    },
  };
}
// atende um pedido do cano: a batida, o "aquele numero ja foi feito?" e o pedido numerado
async function atenderPedido(memoria, dono, m, fazer) {
  if (m.nome === 'cano:batida') return { resposta: true, erro: null };
  if (m.nome === 'cano:feito') {
    const ja = memoria.ver(dono + '\n' + String(m.arg && m.arg.vez));
    if (!ja) return { resposta: { feito: false }, erro: null };
    const r = await ja;
    return { resposta: { feito: true, resposta: r.resposta, erro: r.erro }, erro: null };
  }
  if (typeof m.vez !== 'string' || !m.vez || m.vez.length > 64) return fazer();
  return memoria.rodar(dono + '\n' + m.vez, fazer);
}

function criar({ pastaRenderer, handlers, ouvintes, rotas = {}, porta, senha, aoLog, somenteTailscale = false, endereco = '', pastaColados = '', arquivoSessoes }) {
  const { WebSocketServer } = require('ws');
  // R2-041: o main.js sobe com endereco placeholder e troca depois (web.endereco = end),
  // ja que o tailscale responde so depois do boot. Antes esse valor ficava preso no
  // PARAMETRO 'endereco' (fechamento fixo): mesmaOrigem() e receberUpload() nunca viam a
  // troca e o celular ficava travado pra sempre com "origem invalida". Agora e uma variavel
  // que o getter/setter do retorno atualiza, calculada uma unica vez aqui na criacao.
  let enderecoAtual = endereco || (somenteTailscale ? '' : ('http://' + ipDaRede() + ':' + porta));
  // O login fica autorizado ate Sair ou trocar a senha, inclusive depois de reabrir o Mac.
  // No disco ficam apenas hashes: copiar este arquivo nao permite entrar no Cockpit.
  if (arquivoSessoes === undefined) {
    try { arquivoSessoes = path.join(require('electron').app.getPath('userData'), 'sessoes-celular.json'); }
    catch { arquivoSessoes = ''; } // testes fora do Electron podem usar memoria ou um arquivo isolado
  }
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
  let senhaHash = hash(senha);
  const sessoes = new Set();
  if (arquivoSessoes) {
    try {
      const salvo = JSON.parse(fs.readFileSync(arquivoSessoes, 'utf8'));
      if (salvo.versao === 1 && salvo.senhaHash === senhaHash && Array.isArray(salvo.sessoes)) {
        for (const h of salvo.sessoes) if (typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)) sessoes.add(h);
      }
    } catch (e) { if (e.code !== 'ENOENT') aoLog && aoLog('Nao consegui ler os logins do celular. Entre novamente.'); }
  }
  const guardarSessoes = () => {
    if (!arquivoSessoes) return;
    fs.mkdirSync(path.dirname(arquivoSessoes), { recursive: true, mode: 0o700 });
    const temporario = arquivoSessoes + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    try {
      fs.writeFileSync(temporario, JSON.stringify({ versao: 1, senhaHash, sessoes: [...sessoes] }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporario, arquivoSessoes);
    } finally { try { fs.unlinkSync(temporario); } catch {} }
  };
  const tentativas = new Map();
  const clientes = new Set();
  let encerrado = false;
  // Navegadores limitam cookies permanentes; cada abertura renova o prazo do aparelho.
  const MAX_AGE_LOGIN = 400 * 24 * 60 * 60;
  const cookieLogin = (token) => 'ck=' + token + '; Path=/; Max-Age=' + MAX_AGE_LOGIN + '; HttpOnly; SameSite=Strict';
  const JANELA_TENTATIVAS = 15 * 60 * 1000;
  const MAX_TENTATIVAS = 5;
  const ip = (req) => String(req.socket && req.socket.remoteAddress || 'desconhecido');
  const ipTailscale = (enderecoIp) => {
    const v = String(enderecoIp || '').replace(/^::ffff:/, '');
    const p = v.split('.').map(Number);
    return p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] <= 127;
  };
  // O Tailscale em userspace (Homebrew no Mac) e o Serve entregam a conexão
  // por loopback. Exigir IP 100.x aqui barrava inclusive o iPhone autorizado.
  // Aceitar loopback SÓ é seguro junto do listen em 127.0.0.1 abaixo: a LAN
  // continua sem conseguir chegar ao servidor. Não confiar em headers de proxy.
  const redePermitida = (req) => !somenteTailscale || ipTailscale(ip(req))
    || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip(req));
  const igual = (a, b) => {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const sessaoValida = (token) => {
    return /^[a-f0-9]{64}$/.test(String(token || '')) && sessoes.has(hash(token));
  };
  const podeTentar = (endereco) => {
    const item = tentativas.get(endereco);
    if (!item || item.inicio + JANELA_TENTATIVAS < Date.now()) return true;
    return item.total < MAX_TENTATIVAS;
  };
  const falhou = (endereco) => {
    const anterior = tentativas.get(endereco);
    const item = (!anterior || anterior.inicio + JANELA_TENTATIVAS < Date.now())
      ? { inicio: Date.now(), total: 0 } : anterior;
    item.total += 1; tentativas.set(endereco, item);
  };
  // Le o corpo do POST da tela de senha. Teto pequeno de proposito: aqui so passa "s=<senha>",
  // e assim ninguem enche a memoria do Mac mandando um corpo gigante.
  const lerCorpo = (req, pronto) => {
    let txt = '';
    req.on('data', (p) => { if (txt.length <= 4096) txt += p; });
    req.on('end', () => pronto(new URLSearchParams(txt.length > 4096 ? '' : txt)));
  };
  const paginaLogin = (res, status, errou, detalhe = '') => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(paginaSenha(errou, detalhe));
  };

  const arquivoDaTela = (nome) => {
    try {
      const raiz = fs.realpathSync(pastaRenderer);
      const alvo = fs.realpathSync(path.join(raiz, nome));
      const relativo = path.relative(raiz, alvo);
      if (!relativo || relativo === '..' || relativo.startsWith('..' + path.sep) || path.isAbsolute(relativo)) return null;
      return fs.statSync(alvo).isFile() ? alvo : null;
    } catch { return null; }
  };
  const servidor = http.createServer((req, res) => {
    if (encerrado) { res.writeHead(503); return res.end('acesso desligado'); }
    let url;
    try { url = new URL(req.url, 'http://x'); }
    catch { res.writeHead(400); return res.end('endereco invalido'); }
    if (!redePermitida(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Abra pelo Tailscale para proteger seu Mac.');
    }
    // entrada com senha
    if (url.pathname === '/entrar') {
      // A senha vinha DENTRO do endereco (/entrar?s=...): ficava no historico do Safari, na
      // sugestao da barra do iPhone, no backup do iCloud e em qualquer log de rede do caminho.
      // Agora ela vem no corpo do POST. Endereco velho com a senha colada nao entra mais:
      // e ignorado e so devolve para a porta de entrada.
      if (req.method !== 'POST') {
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        return res.end();
      }
      // R3-053: /upload e o WebSocket ja conferem a origem; aqui faltava — uma pagina de outro
      // site com um <form> escondido conseguia mandar POST de senha sem passar por isto. Pedido
      // sem cabeçalho Origin continua passando (mesmaOrigem ja trata isso), so a origem ERRADA e barrada.
      if (!mesmaOrigem(req, enderecoAtual)) return paginaLogin(res, 403, true, 'Origem não permitida.');
      const endereco = ip(req);
      const jaDentro = sessaoValida(pegarSessao(req.headers.cookie));
      return lerCorpo(req, (campos) => {
        // A senha certa entra SEMPRE. Antes a trava de 5 erros era conferida ANTES dela: como
        // o Tailscale entrega todo mundo como 127.0.0.1, cinco erros de qualquer um (ou de uma
        // pagina aberta no navegador do Mac) deixavam o dono 15 minutos de fora do proprio Mac.
        if (igual(campos.get('s'), senha)) {
          const t = crypto.randomBytes(32).toString('hex');
          const anterior = jaDentro && hash(pegarSessao(req.headers.cookie));
          sessoes.add(hash(t));
          if (anterior) sessoes.delete(anterior);
          try { guardarSessoes(); }
          catch {
            sessoes.delete(hash(t)); if (anterior) sessoes.add(anterior);
            return paginaLogin(res, 503, true, 'Não consegui salvar o login. Tente novamente.');
          }
          tentativas.delete(endereco);
          res.writeHead(302, { 'Set-Cookie': cookieLogin(t), Location: '/', 'Cache-Control': 'no-store' });
          return res.end();
        }
        // agora a trava so pega quem erra a senha, e nem isso para quem ja tem sessao valida
        if (!jaDentro && !podeTentar(endereco)) {
          return paginaLogin(res, 429, true, 'Muitas senhas erradas. Espere 15 minutos, ou entre com a senha certa.');
        }
        falhou(endereco);
        paginaLogin(res, 401, true);
      });
    }
    // o telefone busca estes sem cookie; sao inofensivos
    if (['/manifest.json', '/icone-180.png', '/icone-512.png', '/favicon.ico'].includes(url.pathname)) {
      const pub = arquivoDaTela(url.pathname.replace(/^\//, ''));
      if (url.pathname === '/favicon.ico' || !pub) { res.writeHead(204); return res.end(); }
      return mandarArquivo(req, res, pub);
    }
    const t = pegarSessao(req.headers.cookie);
    if (url.pathname === '/sair') {
      // POST evita que um pre-carregamento de link deslogue o dono sem ele tocar em Sair.
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end('Use o botão Sair.'); }
      if (!mesmaOrigem(req, enderecoAtual)) { res.writeHead(403); return res.end('Origem não permitida.'); }
      const h = t && hash(t), tinha = h && sessoes.delete(h);
      try { if (tinha) guardarSessoes(); }
      catch {
        sessoes.add(h); res.writeHead(503, { 'Cache-Control': 'no-store' });
        return res.end('Não consegui encerrar o login. Tente novamente.');
      }
      for (const ws of clientes) if (ws.ck === t) { try { ws.close(1008, 'sessao encerrada'); } catch {} }
      res.writeHead(303, { Location: '/', 'Set-Cookie': 'ck=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict', 'Cache-Control': 'no-store' });
      return res.end();
    }
    // Foto e video do celular entram por aqui. Vem ANTES da pagina de senha porque quem perdeu
    // a sessao precisa receber um erro curto em JSON, e nao a tela de login inteira em HTML
    // (o app leria 200 "deu certo" e anexaria a pagina de login no lugar do video).
    if (url.pathname === '/upload') {
      if (t && sessaoValida(t)) res.setHeader('Set-Cookie', cookieLogin(t));
      return receberUpload(req, res, { temSessao: !!t && sessaoValida(t), pasta: pastaDeColados(pastaColados), endereco: enderecoAtual });
    }
    if (!t || !sessaoValida(t)) return paginaLogin(res, 200, false);
    res.setHeader('Set-Cookie', cookieLogin(t));
    // espelho (16/11): o que aparece num chat do Mac. Só mídia e PDF, só arquivo que existe.
    if (url.pathname === '/espelho-arquivo') return mandarMidiaDoMac(req, res, url.searchParams.get('c') || '');
    if (url.pathname === '/mini-casca') return mandarMiniCasca(res);
    // rotas extras do main (30/11: /voz, o áudio da voz clonada), só com sessão válida
    if (rotas && Object.prototype.hasOwnProperty.call(rotas, url.pathname) && typeof rotas[url.pathname] === 'function') {
      try { return rotas[url.pathname](req, res, url); } catch (e) { res.writeHead(500); return res.end(); }
    }
    if (url.pathname.startsWith('/revisao/')) {
      const m = url.pathname.match(/^\/revisao\/([a-f0-9]{48})\/(.+)$/);
      let recurso;
      try { recurso = m && decodeURIComponent(m[2]); } catch {}
      if (!m || !recurso || !handlers['arquivo:revisaoConteudo']) { res.writeHead(404); return res.end('Prévia não encontrada.'); }
      Promise.resolve().then(() => handlers['arquivo:revisaoConteudo']({ remoto: true }, { ticket: m[1], recurso }))
        .then(item => require('./revisao-arquivos').responderArquivo(req, res, item))
        .catch(() => { if (!res.headersSent) res.writeHead(500); res.end('Não consegui abrir esta prévia.'); });
      return;
    }

    let arq;
    try { arq = url.pathname === '/' ? 'index-web.html' : decodeURIComponent(url.pathname).replace(/^\//, ''); }
    catch { res.writeHead(400); return res.end('endereco invalido'); }
    const alvo = arquivoDaTela(arq);
    if (!alvo) { res.writeHead(404); return res.end('nao achei'); }
    if (path.basename(alvo) === 'index-web.html') return mandarPagina(req, res, alvo, 'celular');
    mandarArquivo(req, res, alvo);
  });

  // 256 KB era pouco: o config do Mac tem mais de 2 MB (a foto de perfil em base64 sozinha
  // passa de 2 MB) e a conexao do telefone caia toda vez que uma mensagem grande passava.
  // 8 MB tambem estava errado, por um motivo mais chato: era MENOS que o teto de 9 MB do
  // imagem:salvar (main.js), entao um arquivo entre 8 e 9 MB DERRUBAVA a conexao em vez de
  // voltar o aviso "imagem grande demais". Agora o cano e' maior que o teto de la e quem
  // recusa e' sempre o main, com frase em portugues. Foto e video grandes nem passam por
  // aqui: vao pela rota /upload, que grava direto no disco.
  const wss = new WebSocketServer({ server: servidor, path: '/ws', maxPayload: 12 * 1024 * 1024 });
  /* Desligar e ligar o acesso (ou reabrir o app) zera a memoria dos pedidos: a tela precisa saber
     que e outro servidor. O dono e um so (quem tem a senha), entao a chave e o numero do pedido. */
  const instancia = crypto.randomBytes(6).toString('hex');
  const memoria = memoriaDePedidos();
  wss.on('connection', (ws, req) => {
    const contexto = { remoto: true, ip: ip(req), conexaoId: crypto.randomBytes(16).toString('hex') };
    const detalhes = new Set();
    ws.on('error', (e) => { aoLog && aoLog('erro do telefone: ' + ((e && e.message) || e)); });
    // Navegadores sempre informam a origem. Sem esta checagem, uma página aberta
    // no celular poderia tentar falar com o Cockpit usando a sessão já existente.
    if (!redePermitida(req)) { ws.close(1008, 'fora do Tailscale'); return; }
    if (!mesmaOrigem(req, enderecoAtual)) { ws.close(1008, 'origem invalida'); return; }
    const t = pegarSessao(req.headers.cookie);
    if (!t || !sessaoValida(t)) { ws.close(1008, 'sem sessao'); return; }
    if (paginaVelha(req, pastaRenderer)) { ws.close(1008, 'sessao: a tela mudou de versao'); return; }
    ws.ck = t;                       // guarda a sessao deste telefone para reconferir depois
    clientes.add(ws); ouvintes.add(ws);
    // 22/12: quem pede (?ola) ouve quem e este servidor, para nao repetir pedido depois de um reinicio
    if (String(req.url).includes('?ola')) { try { ws.send(JSON.stringify({ tipo: 'ola', instancia })); } catch {} }
    aoLog && aoLog('telefone conectado');
    ws.on('close', () => {
      for (const requestId of detalhes) {
        try { Promise.resolve(handlers['detalhe:cancelar'] && handlers['detalhe:cancelar'](contexto, { requestId })).catch(() => {}); } catch {}
      }
      detalhes.clear(); clientes.delete(ws); ouvintes.delete(ws); aoLog && aoLog('telefone saiu');
    });
    ws.on('message', async (bruto) => {
      // A sessao era conferida uma unica vez, no aperto de mao. Quem ja estava conectado
      // nunca mais era checado: podia rodar comando no Mac mesmo depois de Sair ou
      // de desligar o acesso pelo Wi-Fi nos Ajustes.
      if (!sessaoValida(ws.ck)) { try { ws.close(1008, 'sessao expirou'); } catch {} return; }
      let m; try { m = JSON.parse(bruto.toString()); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m) || m.tipo !== 'chamada' || typeof m.nome !== 'string'
        || !(Number.isSafeInteger(m.id) || typeof m.id === 'string')) return;
      const r = await atenderPedido(memoria, '', m, async () => {
        // So passa o que esta na lista PERMITIDOS la de cima. O resto nem chega no comando.
        if (!PERMITIDOS.has(m.nome)) {
          aoLog && aoLog('telefone pediu comando fora da lista: ' + m.nome);
          // mesma resposta que o renderer/web.js ja da nos comandos so do Mac: a tela avisa na
          // hora, em vez de o toque ficar dois minutos esperando uma resposta que nao vem
          return { resposta: { error: 'Este comando só funciona no Mac.' }, erro: null };
        }
        const fn = handlers[m.nome];
        let resposta = null, erro = null;
        const requestId = m.nome === 'detalhe:perguntar' && m.arg && m.arg.requestId;
        const jaRastreado = detalhes.has(requestId);
        if (typeof requestId === 'string') detalhes.add(requestId);
        try { resposta = fn ? await fn(contexto, m.arg) : null; if (!fn) erro = 'comando desconhecido: ' + m.nome; }
        catch (e) { erro = String(e && e.message || e); }
        finally { if (typeof requestId === 'string' && !jaRastreado) detalhes.delete(requestId); }
        return { resposta, erro };
      });
      try { ws.send(JSON.stringify({ tipo: 'resposta', id: m.id, resposta: r.resposta, erro: r.erro })); } catch {}
    });
  });

  // Fecha conexoes cujo login foi revogado, mesmo sem o telefone mandar um comando.
  const varredura = setInterval(() => {
    for (const ws of [...clientes]) {
      if (!sessaoValida(ws.ck)) { try { ws.close(1008, 'sessao expirou'); } catch {} ouvintes.delete(ws); }
    }
    for (const [endereco, item] of tentativas) if (item.inicio + JANELA_TENTATIVAS < Date.now()) tentativas.delete(endereco);
  }, 60000);
  if (varredura.unref) varredura.unref();
  servidor.on('close', () => clearInterval(varredura));

  // O listen() e assincrono e nao havia ninguem ouvindo o erro dele. Com a porta 7788 ocupada,
  // criar() voltava dizendo "ligado", a tela mostrava endereco e senha, e o telefone nunca
  // conectava. Agora quem chama espera o "listening" de verdade e o erro vira frase em portugues.
  // A ordem importa: o on('error') generico vem ANTES do once, porque o close() de um servidor
  // que nunca escutou re-emite erro.
  servidor.on('error', (e) => { aoLog && aoLog('erro do servidor do telefone: ' + ((e && e.message) || e)); });
  // o ws se pendura no mesmo servidor e REPASSA o erro para si: sem ouvinte aqui, um
  // "porta ocupada" virava excecao nao tratada e derrubava o processo
  wss.on('error', (e) => { aoLog && aoLog('erro do canal do telefone: ' + ((e && e.message) || e)); });
  let cancelarInicio = () => {};
  const pronto = new Promise((ok, deuErro) => {
    let terminou = false, limite;
    const limparInicio = () => {
      clearTimeout(limite);
      servidor.removeListener('listening', iniciou);
      servidor.removeListener('error', caiu);
      servidor.removeListener('close', fechou);
      wss.removeListener('error', caiu);
    };
    const iniciou = () => {
      if (terminou) return;
      terminou = true; limparInicio(); ok();
    };
    const caiu = (e) => {
      if (terminou) return;
      terminou = true;
      limparInicio();
      try { clearInterval(varredura); } catch {}
      try { wss.close(); } catch {}
      try { servidor.close(); } catch {}
      const erro = new Error(e && e.code === 'EADDRINUSE'
        ? 'a porta ' + porta + ' ja esta sendo usada por outro programa'
        : ((e && e.message) || String(e)));
      if (e && e.code) erro.code = e.code;
      deuErro(erro);
    };
    // close() antes de listening pode emitir apenas close, sem erro. Sem rejeitar aqui,
    // o main fica esperando para sempre e os próximos pedidos de ligar ficam presos.
    const fechou = () => caiu(new Error('A abertura do acesso pelo celular foi cancelada.'));
    cancelarInicio = fechou;
    servidor.once('listening', iniciou);
    servidor.once('error', caiu);
    servidor.once('close', fechou);
    wss.once('error', caiu);
    limite = setTimeout(() => {
      const e = new Error('O acesso pelo celular demorou demais para abrir. Tente ligar novamente.');
      e.code = 'ETIMEDOUT'; caiu(e);
    }, 10000);
    limite.unref?.();
  });
  // O Node corta sozinho qualquer pedido que passe de 5 minutos. Um video de 100 MB subindo
  // pelo 4G leva mais que isso e morria no meio, sem explicacao. Os 15 minutos valem so' para
  // o corpo do pedido; o teto de 60 s para os cabecalhos continua igual, que e' o que segura
  // conexao de araque aberta de proposito.
  servidor.requestTimeout = 15 * 60 * 1000;
  servidor.listen(porta, somenteTailscale ? '127.0.0.1' : '0.0.0.0');

  // Desligar o acesso so parava de aceitar telefone NOVO: quem ja estava dentro continuava
  // com poder total sobre o Mac. Este fechar() derruba tambem as conexoes abertas.
  const fechar = () => {
    if (encerrado) return;
    encerrado = true;
    cancelarInicio();
    sessoes.clear(); tentativas.clear();
    clearInterval(varredura);
    for (const ws of [...clientes]) {
      try { ws.close(1001, 'acesso desligado'); } catch {}
      ouvintes.delete(ws);
      // Um telefone sem rede não responde ao fechamento. Isso não pode
      // manter o servidor antigo ocupando a porta depois de desligar.
      const limite = setTimeout(() => { if (ws.readyState !== 3) ws.terminate(); }, 1000);
      limite.unref?.(); ws.once('close', () => clearTimeout(limite));
    }
    try { wss.close(); } catch {}
    try { servidor.close(); } catch {}
    // Interrompe também um upload em andamento; seu tratador apaga o parcial.
    try { servidor.closeAllConnections(); } catch {}
  };

  // "Desconectar aparelhos": passa a valer a senha nova e nenhum login antigo serve mais
  const trocarSenha = (nova) => {
    senha = nova; senhaHash = hash(nova); sessoes.clear();
    try { guardarSessoes(); } catch { aoLog && aoLog('Nao consegui gravar os logins do celular.'); }
    for (const ws of [...clientes]) { try { ws.close(1008, 'sessao encerrada'); } catch {} ouvintes.delete(ws); }
  };

  return {
    servidor, fechar, pronto, trocarSenha,
    // get/set em vez de campo fixo: main.js faz 'web.endereco = end' quando o tailscale
    // responde, e essa escrita precisa chegar em mesmaOrigem()/receberUpload() acima.
    get endereco() { return enderecoAtual; },
    set endereco(v) { enderecoAtual = v; },
  };
}

/* A casca da mini página (celular e time). Sem dado nenhum; trancada pela CSP: sandbox, sem rede, sem
   formulário, sem quadro dentro. O HTML da página chega por postMessage (mini-pagina.js). */
function mandarMiniCasca(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'" });
  return res.end('<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;color:#888;display:grid;place-items:center;height:100vh">carregando…</body>'
    + '<script>addEventListener("message",function m(e){if(e.source!==parent||!e.data||typeof e.data.miniPagina!=="string")return;removeEventListener("message",m);'
    + 'var h=e.data.miniPagina.replace(/<meta[^>]*viewport[^>]*>/gi,"");document.open();document.write(h);document.close();});</script>');
}

const TIPOS_MIDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.pdf': 'application/pdf' };
function mandarMidiaDoMac(req, res, caminho) {
  const tipo = TIPOS_MIDIA[path.extname(String(caminho)).toLowerCase()];
  if (!tipo || !path.isAbsolute(caminho) || caminho.includes('\0')) { res.writeHead(404); return res.end(); }
  let st; try { st = fs.statSync(caminho); } catch { res.writeHead(404); return res.end(); }
  if (!st.isFile()) { res.writeHead(404); return res.end(); }
  const cab = { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' };
  // PDF só desce como arquivo (botão Baixar): nunca abre como página dentro do endereço do Cockpit
  if (tipo === 'application/pdf') cab['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(caminho));
  // o Safari so toca video se o servidor entregar pedacos (Range)
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && (m[1] || m[2])) {
    let ini = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    let fim = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (ini > fim || ini >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
    res.writeHead(206, { ...cab, 'Content-Range': 'bytes ' + ini + '-' + fim + '/' + st.size, 'Content-Length': fim - ini + 1 });
    return fs.createReadStream(caminho, { start: ini, end: fim }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...cab, 'Content-Length': st.size });
  fs.createReadStream(caminho).on('error', () => res.destroy()).pipe(res);
}

/* 22/12: texto (js, css, html, svg, json) vai compactado, do jeito que o navegador aceitar. Cada arquivo é
   compactado UMA vez, fora da linha principal (zlib assíncrono: o motor é o mesmo processo do app) e fica
   guardado junto da cópia na memória. Imagem, vídeo e PDF seguem como são. */
const COMPACTA = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json']);
function codificacao(req, arq, tamanho) {
  if (!COMPACTA.has(path.extname(arq)) || tamanho < 1024) return '';
  const aceita = String((req && req.headers && req.headers['accept-encoding']) || '').toLowerCase().split(',')
    .filter((x) => !/;\s*q=0(\.0*)?\s*$/.test(x)).map((x) => x.split(';')[0].trim());
  return aceita.includes('br') ? 'br' : aceita.includes('gzip') ? 'gzip' : '';
}
function compactar(item, enc) {
  if (!item[enc]) item[enc] = new Promise((ok) => {
    const fim = (e, dados) => ok(e ? null : dados);
    // qualidade 6: perto do máximo e rápido (o 11 leva segundos no app.js)
    if (enc === 'br') zlib.brotliCompress(item.dados, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: item.dados.length } }, fim);
    else zlib.gzip(item.dados, { level: 9 }, fim);
  });
  return item[enc];
}
// a mesma etiqueta de sempre; a versão compactada leva W/ (mesmo conteúdo, outros bytes)
function cabecalhos(arq, etiqueta, enc) {
  return { ETag: (enc ? 'W/' : '') + etiqueta, 'Cache-Control': 'no-cache', ...(COMPACTA.has(path.extname(arq)) ? { Vary: 'Accept-Encoding' } : {}) };
}
function entregar(res, arq, item, tipo, etiqueta, enc) {
  const vai = (dados, como) => {
    if (res.destroyed) return;   // desistiu enquanto compactava
    res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': dados.length, ...(como ? { 'Content-Encoding': como } : {}), ...cabecalhos(arq, etiqueta, como) });
    res.end(dados);
  };
  if (!enc) return vai(item.dados, '');
  compactar(item, enc).then((z) => vai(z || item.dados, z ? enc : ''));
}

function mandarArquivo(req, res, arq) {
  // guarda em memoria, mas solta a copia velha assim que o arquivo muda,
  // senao o telefone fica vendo a tela antiga depois de atualizar o app
  let st; try { st = fs.statSync(arq); } catch { res.writeHead(404); return res.end('nao achei'); }
  const selo = st.mtimeMs + ':' + st.size;
  /* O mesmo selo (hora da ultima mudanca + tamanho) que solta a copia velha da memoria vira a
     etiqueta que o telefone guarda. Antes ia 'no-store' em tudo: o iPhone rebaixava ~900 KB a
     cada abertura e a tela ficava cinza quase um segundo. Agora ele pergunta "mudou?" e, se
     nao mudou, volta um 304 vazio.
     'no-cache' NAO e' "nao guarde": e' "guarde, mas pergunte antes de usar". Por isso nunca
     fica com versao velha — mexeu no arquivo, muda a hora, muda o selo, e ele baixa na hora. */
  const etiqueta = '"' + selo + '"';
  const trazida = String((req && req.headers && req.headers['if-none-match']) || '');
  const enc = codificacao(req, arq, st.size);
  if (trazida && trazida.split(',').some((x) => x.trim().replace(/^W\//, '') === etiqueta)) {
    res.writeHead(304, cabecalhos(arq, etiqueta, enc));
    return res.end();
  }
  let item = cacheArq.get(arq);
  if (!item || item.selo !== selo) {
    try { item = { selo, dados: fs.readFileSync(arq) }; cacheArq.set(arq, item); }
    catch { res.writeHead(404); return res.end('nao achei'); }
  }
  entregar(res, arq, item, TIPOS[path.extname(arq)] || 'application/octet-stream', etiqueta, enc);
}

/* A MESMA index-web.html serve o celular (espelho do Mac) e o time (Cockpit da Equipe). O que é só de
   um lado mora entre <!--so:celular--> e <!--so:time-->: cada servidor tira o pedaço do outro antes de
   mandar. A classe ck-equipe no <html> é como o app.js sabe, desde a primeira linha, que está no time. */
function paginaDe(html, lado, nome = 'Cockpit') {
  const outro = lado === 'time' ? 'celular' : 'time';
  const s = String(html).replace(new RegExp('<!--so:' + outro + '-->[\\s\\S]*?<!--/so:' + outro + '-->', 'g'), '')
    .replace(/<!--\/?so:\w+-->/g, '').replace(/@NOME@/g, nome);
  return lado === 'time' ? s.replace('<html lang="pt-BR"', '<html lang="pt-BR" class="ck-equipe"') : s;
}
/* O carimbo da tela sai do conteúdo dos arquivos dela. Vai no <html> da página e volta na ligação (/ws?ola=<carimbo>):
   página de outra versão é mandada abrir de novo, já atualizada, com o que estava escrito guardado (web.js). */
const carimbos = new Map();   // pasta -> { v, chave, em }
function carimboDaTela(pasta) {
  const c = carimbos.get(pasta);
  if (c && Date.now() - c.em < 2000) return c.v;
  const lista = [];
  const anda = (d, fundo) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (fundo && e.name !== 'vendor') anda(f, fundo - 1); continue; }
      const st = fs.statSync(f); lista.push({ f, nome: e.name, chave: e.name + ':' + st.size + ':' + st.mtimeMs });
    }
  };
  let v = '', chave = '';
  try {
    anda(pasta, 2); chave = lista.map((a) => a.chave).join('|');
    if (c && c.v && c.chave === chave) { c.em = Date.now(); return c.v; }
    const h = crypto.createHash('sha1');
    for (const a of lista) h.update(a.nome + '|').update(fs.readFileSync(a.f));
    v = h.digest('hex').slice(0, 12);
  } catch { v = ''; }   // pasta no meio da troca: sem carimbo ninguém é mandado recarregar
  carimbos.set(pasta, { v, chave, em: Date.now() });
  return v;
}
function paginaVelha(req, pasta) {
  const m = /[?&]ola(?:=([a-f0-9]*))?(?:&|$)/.exec(String((req && req.url) || ''));
  if (m) { const v = m[1] && carimboDaTela(pasta); return !!v && m[1] !== v; }
  return /Mozilla/.test(String((req && req.headers && req.headers['user-agent']) || ''));   // navegador que não diz nada é página de antes de 22/12
}
const cachePagina = new Map();   // arquivo|lado -> { selo, dados }
function mandarPagina(req, res, arq, lado, nome) {
  let st; try { st = fs.statSync(arq); } catch { res.writeHead(404); return res.end('nao achei'); }
  const v = carimboDaTela(path.dirname(arq)), selo = lado + ':' + v + ':' + st.mtimeMs + ':' + st.size, etiqueta = '"' + selo + '"';
  const trazida = String((req && req.headers && req.headers['if-none-match']) || '');
  const enc = codificacao(req, arq, st.size);
  if (trazida && trazida.split(',').some((x) => x.trim().replace(/^W\//, '') === etiqueta)) {
    res.writeHead(304, cabecalhos(arq, etiqueta, enc));
    return res.end();
  }
  const chave = arq + '|' + lado;
  let item = cachePagina.get(chave);
  if (!item || item.selo !== selo) {
    try { item = { selo, dados: Buffer.from(paginaDe(fs.readFileSync(arq, 'utf8'), lado, nome).replace('<html lang="pt-BR"', '<html data-v="' + v + '" lang="pt-BR"')) }; cachePagina.set(chave, item); }
    catch { res.writeHead(404); return res.end('nao achei'); }
  }
  entregar(res, arq, item, TIPOS['.html'], etiqueta, enc);
}

function paginaSenha(errou, detalhe = '') {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Cockpit">
<meta name="theme-color" content="#161617" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<link rel="manifest" href="/manifest.json"><link rel="apple-touch-icon" href="/icone-180.png">
<script>try{if(/^#(chat=|revisao$)/.test(location.hash))sessionStorage.setItem('cockpit:longe',location.hash)}catch(e){}</script>
<title>Cockpit</title><style>
/* As cores eram cravadas no escuro: quem usa o tema Claro tomava uma tela preta na cara e o
   app saltava para o branco logo depois. Agora a porta de entrada segue o aparelho, com a
   mesma paleta do app (os tokens do redesenho de 25/09, renderer/cockpit-tokens.css).
   O botao de entrar e a acao principal: azul do sistema, e nao mais a cor do Claude. */
:root{--fundo:#161617;--texto:rgba(255,255,255,.92);--tit:rgba(255,255,255,.92);--fraco:rgba(235,235,245,.62);
--campo:rgba(255,255,255,.075);--borda:rgba(255,255,255,.15);--acao:#0A84FF;--erro:#FF6961;--ajuda:rgba(235,235,245,.62)}
@media (prefers-color-scheme: light){
:root{--fundo:#ffffff;--texto:rgba(0,0,0,.88);--tit:rgba(0,0,0,.88);--fraco:rgba(40,40,48,.68);--campo:rgba(0,0,0,.055);
--borda:rgba(0,0,0,.15);--acao:#0071E3;--erro:#D70015;--ajuda:rgba(40,40,48,.68)}
}
body{margin:0;height:100dvh;display:grid;place-items:center;background:var(--fundo);color:var(--texto);
font:15px -apple-system,system-ui,sans-serif}
form{width:min(320px,86%);text-align:center}
h1{font-size:19px;color:var(--tit);margin:0 0 6px}p{color:var(--fraco);font-size:13px;margin:0 0 18px}
input{box-sizing:border-box;width:100%;padding:13px;border-radius:11px;border:1px solid var(--borda);background:var(--campo);
color:var(--texto);font-size:16px;outline:none;text-align:center}
input:focus{border-color:var(--acao)}
button{width:100%;margin-top:10px;padding:13px;border:0;border-radius:11px;background:var(--acao);
color:#fff;font-size:15px;font-weight:600}
.erro{color:var(--erro);font-size:12.5px;margin-top:10px}
details{margin-top:28px;color:var(--ajuda);font-size:13px;line-height:1.6}summary{cursor:pointer}details p{margin-top:10px}
</style></head><body><form action="/entrar" method="post">
<h1>Cockpit</h1><p>Digite a senha que aparece no Mac</p>
<input name="s" type="password" autocomplete="current-password" aria-label="Senha do Cockpit" placeholder="senha mostrada no Mac" required>
<button>Entrar</button>${errou ? '<div class="erro">' + (detalhe || 'Senha errada') + '</div>' : ''}
<details><summary>Instalar no iPhone</summary><p>No Safari, toque em Compartilhar e em Adicionar à Tela de Início. Ative Abrir como App da Web e toque em Adicionar.</p><p>As conversas ficam no Mac. Mantenha o Mac ligado e o Tailscale conectado.</p></details>
</form></body></html>`;
}

// o Cockpit da Equipe (equipe-servidor.js) usa as MESMAS peças do servidor do celular
module.exports = { criar, ipDaRede, mandarMiniCasca, receberUpload, mandarArquivo, mandarPagina, paginaDe, paginaVelha, mesmaOrigem, pastaDeColados, memoriaDePedidos, atenderPedido };
