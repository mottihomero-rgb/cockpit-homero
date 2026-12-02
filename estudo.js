'use strict';
/* Leva 14 (25/10/2026): o lado do MAIN do "Estudar" (o pop-up que estuda um trecho de uma resposta).

   Três coisas moram aqui, todas sem Electron e sem tocar no main.js, para dar para testar com
   uma pasta de mentira:
   1) o REGISTRO dos estudos (userData/estudos.json): qual sessão de estudo nasceu de qual texto.
      O config.json não serve: o renderer regrava o config inteiro e apagaria uma chave que só o
      main conhece (mesma razão de o catálogo de modelos e o ligacoes.json viverem em arquivo
      próprio). É também o que esconde as sessões de estudo da lista lateral de conversas.
   2) o BARALHO de cartões de revisão (userData/estudo-cartoes.json) e o registro de cada revisão
      (userData/estudo-revisoes.jsonl, uma linha por resposta, para um repetidor melhor no futuro).
   3) o CADERNO: a pasta onde "Salvar no caderno" grava a nota em .md, sem nunca sobrescrever.

   Os textos e a validação dos cartões e o nome do arquivo vêm do renderer/instrucao-estudo.js e do
   exportar-resposta.js: aqui não se repete nada deles.
   Leva 15 (E2): o AGENDAMENTO dos cartões não é mais o das caixas 1/7/30/90/180 dias. Quem agenda é o FSRS
   (biblioteca ts-fsrs 5.4.2 em renderer/vendor/ts-fsrs.cjs, MIT), com 4 notas: 1 Errei, 2 Difícil, 3 Bom, 4 Fácil.
   Tudo que toca o disco recebe fs/path por parâmetro. */
const fsPadrao = require('fs');
const pathPadrao = require('path');
const crypto = require('crypto');
const InstrucaoEstudo = require('./renderer/instrucao-estudo');
/* O nome do arquivo da nota ("AAAA-MM-DD Título.md", sem sobrescrever). Na origem vinha de outro módulo
   (exportar-resposta.js); aqui fica a mesma regra embutida, para o Estudar não depender dele. */
const RE_CONTROLE_NOME = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const RE_INVISIVEL_NOME = /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;
function limparTituloDoArquivo(t) {
  let s = String(t == null ? '' : t).replace(RE_CONTROLE_NOME, ' ').replace(RE_INVISIVEL_NOME, '')
    .replace(/[\\/]+/g, '-').replace(/[:*?"<>|#`]+/g, ' ').replace(/[*_~]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[.\s-]+/, '').replace(/[.\s-]+$/, '');
  if (s.length > 60) {
    const corte = s.slice(0, 60);
    const esp = corte.lastIndexOf(' ');
    s = (esp > 30 ? corte.slice(0, esp) : corte.replace(/[\ud800-\udbff]$/, '')).replace(/[\s,.;-]+$/, '');
  }
  return s || 'Resposta';
}
const dd2 = (n) => String(n).padStart(2, '0');
const exportarResposta = {
  nomeDoArquivo(titulo, quando, ext, existe = () => false) {
    const d = new Date(quando);
    const base = d.getFullYear() + '-' + dd2(d.getMonth() + 1) + '-' + dd2(d.getDate()) + ' ' + limparTituloDoArquivo(titulo);
    let nome = base + '.' + ext;
    for (let i = 2; existe(nome) && i < 1000; i++) nome = base + ' (' + i + ').' + ext;
    return nome;
  },
};
/* ts-fsrs 5.4.2 (renderer/vendor/ts-fsrs.cjs, MIT): arquivo único, sem dependência, sem rede. Carregado só quando o
   baralho é usado (o main sobe sem ele). */
let fsrsCarregado = null;
const FSRS = new Proxy({}, { get: (_alvo, nome) => (fsrsCarregado || (fsrsCarregado = require('./renderer/vendor/ts-fsrs.cjs')))[nome] });

const LIMITES = {
  registros: 500,        // estudos guardados (saem os menos usados)
  ocultas: 2000,         // sessões de estudos apagados que a lista lateral continua escondendo (saem as mais velhas)
  trechos: 30,           // trechos por estudo
  quote: 8000,           // um trecho
  contexto: 100,         // prefix e suffix da âncora do trecho
  pergunta: 2000,        // a 1ª pergunta do estudo (leva 14, acabamento: onde o estudo começa numa sessão que nasceu por ramo)
  campo: 200,            // título, motor, modelo, sessão...
  caminho: 2000,         // cwd
  cartoes: 5000,         // cartões no baralho
  revisoesBytes: 5 * 1024 * 1024,   // acima disto o registro de revisões gira para .1
  notaTitulo: 120,
  notaBytes: 2 * 1024 * 1024,
};
const ID_OK = /^[A-Za-z0-9_-]{1,80}$/;
const CONTEXTOS = ['texto', 'ramo', 'resumo'];
const ID_CARTAO = /^[0-9a-f]{12}$/;
const PASTA_PADRAO = 'Caderno de Estudos';

/* ---------------- leva 15 (E2): o agendador FSRS ---------------- */
/* Parâmetros do Cockpit:
   - retenção desejada 0,9 (a pessoa lembra 9 de cada 10 cartões no dia em que ele volta);
   - enable_short_term: false → SEM passos curtos de minutos ("de novo em 10 min"): todo prazo é em DIAS. O Estudar
     guarda o baralho e mostra "amanhã", "3 dias"; um cartão que volta em minutos não combinaria com a tela;
   - enable_fuzz: false → sem sorteio no prazo: a mesma resposta no mesmo dia dá sempre a mesma data (testável);
   - teto de 3650 dias (10 anos) por prazo.
   O RELÓGIO DO FSRS é um relógio de DIAS: a data local da pessoa ("2026-10-27") vira 12:00 UTC desse dia
   (relogioDoDia). Assim a conta de dias que a biblioteca faz (por data UTC) bate com a data local, em qualquer
   fuso, e o `due` guardado é sempre "AAAA-MM-DDT12:00:00.000Z", de onde sai o venceEm sem ambiguidade. */
const PARAMETROS_FSRS = { request_retention: 0.9, enable_short_term: false, enable_fuzz: false, maximum_interval: 3650 };
const LOTE_PREVIA = 20;   // quantos vencidos saem do cartoes:listar com a prévia dos prazos (o painel revisa até 20 por vez)
let agendadorFsrs = null;
const agendador = () => agendadorFsrs || (agendadorFsrs = FSRS.fsrs(FSRS.generatorParameters(PARAMETROS_FSRS)));
const DATA_OK = /^\d{4}-\d{2}-\d{2}$/;
const relogioDoDia = (aaaammdd) => new Date(aaaammdd + 'T12:00:00.000Z');
const dataDoDue = (iso) => new Date(iso).toISOString().slice(0, 10);

// cartão do ts-fsrs (datas Date) → o que vai para o disco (datas ISO)
function fsrsParaDisco(c) {
  return {
    due: c.due.toISOString(), stability: c.stability, difficulty: c.difficulty, elapsed_days: c.elapsed_days,
    scheduled_days: c.scheduled_days, reps: c.reps, lapses: c.lapses, learning_steps: c.learning_steps || 0,
    state: c.state, last_review: c.last_review ? c.last_review.toISOString() : null,
  };
}
const dataValida = (v) => typeof v === 'string' && !isNaN(new Date(v).getTime());
const naoNegativo = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/* O estado do disco serve? Campo que falta ou número torto devolve false e o cartão é tratado como cartão antigo
   (volta a ser novo no FSRS, na data que o venceEm diz). Cartão que JÁ foi revisto precisa de estabilidade,
   dificuldade e última revisão, senão a conta da biblioteca dá NaN. */
function fsrsValido(f) {
  if (!ehObjeto(f) || !dataValida(f.due)) return false;
  if (![f.stability, f.difficulty, f.elapsed_days, f.scheduled_days, f.reps, f.lapses].every(naoNegativo)) return false;
  if (f.learning_steps !== undefined && !naoNegativo(f.learning_steps)) return false;
  if (!Number.isInteger(f.state) || f.state < 0 || f.state > 3) return false;
  if (f.last_review !== undefined && f.last_review !== null && !dataValida(f.last_review)) return false;
  if (f.state !== FSRS.State.New && (!(f.stability > 0) || !(f.difficulty > 0) || !f.last_review)) return false;
  return true;
}
// cartão novo do FSRS que vence na data dada (AAAA-MM-DD)
const fsrsNovoParaData = (aaaammdd) => fsrsParaDisco(FSRS.createEmptyCard(relogioDoDia(aaaammdd)));
// estado do disco → cartão do ts-fsrs
function fsrsDaBiblioteca(f) {
  return {
    due: new Date(f.due), stability: f.stability, difficulty: f.difficulty, elapsed_days: f.elapsed_days,
    scheduled_days: f.scheduled_days, reps: f.reps, lapses: f.lapses, learning_steps: f.learning_steps || 0,
    state: f.state, last_review: f.last_review ? new Date(f.last_review) : undefined,
  };
}

/* "amanhã", "3 dias", "2 semanas", "4 meses", "1 ano": o prazo em texto curto, para o botão da nota.
   Até 13 dias conta em dias; de 14 a 29, em semanas; a partir de 30, em meses; a partir de 12 meses, em anos. */
function textoDoPrazo(dias) {
  const d = Math.max(0, Math.round(Number(dias) || 0));
  if (d === 0) return 'hoje';
  if (d === 1) return 'amanhã';
  if (d < 14) return d + ' dias';
  if (d < 30) return Math.round(d / 7) + ' semanas';
  const meses = Math.round(d / 30.4375);
  if (meses < 12) return meses + (meses === 1 ? ' mês' : ' meses');
  const anos = Math.max(1, Math.round(d / 365.25));
  return anos + (anos === 1 ? ' ano' : ' anos');
}
/* As quatro respostas possíveis (1 a 4) de um estado do FSRS se a pessoa responder HOJE (hojeStr), já no formato do
   disco. A biblioteca corta cada prazo em 3650, mas DEPOIS ainda garante Bom > Difícil e Fácil > Bom somando 1 dia
   (conferido no código dela: com tudo no teto, Difícil sai 3650, Bom 3651 e Fácil 3652). Aqui o teto vale para
   valer: passou de 3650, o prazo e o due voltam para 3650 dias. */
function agendarTodas(f, hojeStr) {
  const hoje = relogioDoDia(hojeStr);
  const rec = agendador().repeat(fsrsDaBiblioteca(f), hoje);
  const saida = {};
  for (const g of [1, 2, 3, 4]) {
    const c = fsrsParaDisco(rec[g].card);
    if (c.scheduled_days > PARAMETROS_FSRS.maximum_interval) {
      c.scheduled_days = PARAMETROS_FSRS.maximum_interval;
      c.due = new Date(hoje.getTime() + c.scheduled_days * 86400000).toISOString();
    }
    saida[g] = c;
  }
  return saida;
}
/* Os quatro prazos de um estado do FSRS se a pessoa responder HOJE (hojeStr): { 1: 'amanhã', 2: ..., 3: ..., 4: ... }
   e os mesmos em dias ({ dias: {1: n, ...} }) para os testes. */
function previaDosPrazos(f, hojeStr) {
  const todas = agendarTodas(f, hojeStr);
  const texto = {}, dias = {};
  for (const g of [1, 2, 3, 4]) { dias[g] = todas[g].scheduled_days; texto[g] = textoDoPrazo(dias[g]); }
  return { texto, dias };
}

// tira controles invisíveis (menos \n e \t); o resto do texto fica como veio
const semControle = (s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
const ehObjeto = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/* Texto que começa com a marca do contexto escondido do Estudar. É o jeito de reconhecer uma
   sessão de estudo pela 1ª fala quando ela não está no registro (a lista lateral usa isto). */
/* Leva 14 auditoria (11): no esforço Máximo do Claude o app cola o recado do ULTRACODE (ULTRACODE_MSG, termina
   em "---") na FRENTE de tudo, antes da marca. Esse prefixo não impede o reconhecimento. */
const PREFIXO_ULTRACODE = 'MODO ULTRACODE LIGADO PELO USUÁRIO';
const FIM_PREFIXO_ULTRACODE = '\n\n---\n\n';
function semPrefixoUltracode(t) {
  const s = t.trimStart();
  if (!s.startsWith(PREFIXO_ULTRACODE)) return s;
  const i = s.indexOf(FIM_PREFIXO_ULTRACODE);
  return i >= 0 ? s.slice(i + FIM_PREFIXO_ULTRACODE.length).trimStart() : s;
}
function ehTextoDeEstudo(t) {
  return typeof t === 'string' && semPrefixoUltracode(t).startsWith(InstrucaoEstudo.MARCA);
}
/* A sessão aparece na lista lateral? Não, se o id dela está no registro de estudos OU se a 1ª
   fala (o que a lista já lê) abre com a marca. `s.estudo === true` é a marca já lida da ficha. */
function ehSessaoDeEstudo(s, ids) {
  if (!s || typeof s !== 'object') return false;
  if (s.estudo === true) return true;
  if (ids && ids.has(String(s.id || ''))) return true;
  return ehTextoDeEstudo(s.title);
}

/* O que ACP e o Gemini antigo (sem campo de sistema) recebem: a instrução do estudo colada na
   frente da 1ª mensagem de cada partida do motor, com um aviso de que NÃO é pedido da pessoa.
   Nunca vai para o arquivo de conversa em disco (o título e o balão ao reabrir ficam limpos). */
function preambuloDoEstudo(instrucao) {
  const t = typeof instrucao === 'string' ? instrucao.trim() : '';
  if (!t) return '';
  return '[Instruções do Cockpit para esta conversa de estudo. Valem para a conversa toda. Não responda a elas, apenas siga.]\n'
    + t + '\n[Fim das instruções do Cockpit.]\n\n';
}

/* O nome da sessão do Claude no estudo ("Estudo · começo do trecho", o --name do CLI). A tela
   manda o texto; aqui vira uma linha só, sem controle, com o prefixo certo e no máximo 80 letras. */
const PREFIXO_NOME = 'Estudo · ';
function nomeDaSessaoDeEstudo(v) {
  let t = typeof v === 'string' ? semControle(v).replace(/\s+/g, ' ').trim() : '';
  if (t.startsWith(PREFIXO_NOME)) t = t.slice(PREFIXO_NOME.length).trim();
  else if (/^Estudo\s*:/i.test(t)) t = t.replace(/^Estudo\s*:/i, '').trim();
  t = t.replace(/^-+/, '').trim();   // nome que começa com traço seria lido como opção do CLI
  /* leva 14 checagem (D7): corte de 80 que cai no meio de um emoji (par substituto) recua um caractere;
     meio-emoji no --name do CLI virava caractere quebrado na lista e no título da sessão. */
  return InstrucaoEstudo.semMeioPar((PREFIXO_NOME + (t || 'sem título')).slice(0, 80)).trim();
}
const ehNomeDeEstudo = (v) => typeof v === 'string' && v.startsWith(PREFIXO_NOME) && v.length <= 80 && !/[\u0000-\u001f\u007f]/.test(v) && v.trim() === v && v.length > PREFIXO_NOME.length;

// o caminho REAL na grafia do disco (no Mac "á" composto e decomposto são o mesmo arquivo)
const realNoDisco = (fs, p) => (fs.realpathSync && typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p));

function criarEstudos({ pasta, fs = fsPadrao, path = pathPadrao, agora = () => Date.now(), log = () => {} } = {}) {
  const dir = () => (typeof pasta === 'function' ? pasta() : pasta);
  const arq = (nome) => path.join(dir(), nome);
  const anota = (...a) => { try { log(...a); } catch {} };
  const hoje = () => InstrucaoEstudo.dataLocal(new Date(agora()));

  /* gravação atômica: temporário + rename (o rename troca o arquivo inteiro de uma vez; se o app
     morrer no meio, fica o antigo inteiro ou o novo inteiro, nunca um pedaço) */
  function gravarAtomico(alvo, texto) {
    const tmp = alvo + '.tmp';
    try {
      fs.mkdirSync(path.dirname(alvo), { recursive: true });
      fs.writeFileSync(tmp, texto);
      fs.renameSync(tmp, alvo);
      return true;
    } catch (e) {
      anota('estudo: não consegui gravar', alvo, e && e.message);
      try { fs.unlinkSync(tmp); } catch {}
      return false;
    }
  }

  /* Lê {v:1, <chave>:[...]}. Arquivo que não existe (ENOENT) = vazio de verdade. Arquivo de JSON
     inválido ou de outro formato: guarda uma cópia ao lado (.quebrado-<data>) ANTES de a próxima
     gravação escrever por cima, e começa vazio. Nada é apagado.
     Leva 14 auditoria (3): LEITURA que falha por outro motivo (EMFILE, EIO, EACCES...) NÃO é arquivo
     vazio. Antes devolvia [] e a gravação seguinte escrevia só os itens novos por cima do baralho ou
     do registro inteiro. Agora quem GRAVA (estrito) recebe um ErroDeLeitura e aborta sem escrever
     nada; quem só LÊ (a lista lateral, o painel) continua vendo "vazio" e não quebra. */
  class ErroDeLeitura extends Error {}
  /* O arquivo {v:1, <chave>:[...]} inteiro (o objeto), ou null quando não existe / não presta. É o que o lerLista usa; as
     ocultas leem por aqui porque guardam também a lista de estudos apagados (leva 15 auditoria P2-2) e quem regrava o
     arquivo não pode derrubar o campo que não é dele. */
  function lerArquivoV1(nome, chave, estrito) {
    const alvo = arq(nome);
    let bruto;
    try { bruto = fs.readFileSync(alvo, 'utf8'); }
    catch (e) {
      if (e && e.code === 'ENOENT') return null;
      anota('estudo: não consegui ler', path.basename(alvo), e && e.message);
      if (estrito) throw new ErroDeLeitura(String((e && e.code) || (e && e.message) || e));
      return null;
    }
    let obj = null;
    try { obj = JSON.parse(bruto); } catch (e) { guardarCopia(alvo, e, bruto); return null; }
    if (!ehObjeto(obj) || obj.v !== 1 || !Array.isArray(obj[chave])) { guardarCopia(alvo, new Error('formato inesperado'), bruto); return null; }
    return obj;
  }
  function lerLista(nome, chave, estrito) {
    const obj = lerArquivoV1(nome, chave, estrito);
    return obj ? obj[chave] : [];
  }
  /* Leva 14 auditoria (29): arquivo ilegível gerava uma cópia NOVA a cada leitura (a lista lateral lê a
     cada abertura). Agora: nenhuma cópia nova se alguma das já guardadas tem o MESMO conteúdo, e no
     máximo 3 cópias por arquivo (as mais antigas ficam; nada é apagado). */
  const COPIAS_POR_ARQUIVO = 3;
  function guardarCopia(alvo, motivo, bruto) {
    try {
      if (!fs.existsSync(alvo)) return;
      const nomeBase = path.basename(alvo) + '.quebrado-';
      const existentes = fs.readdirSync(path.dirname(alvo)).filter((n) => n.startsWith(nomeBase));
      const conteudo = typeof bruto === 'string' ? bruto : fs.readFileSync(alvo, 'utf8');
      for (const n of existentes) {
        let igual = false;
        try { igual = fs.readFileSync(path.join(path.dirname(alvo), n), 'utf8') === conteudo; } catch { /* cópia que não abre não vale como "já guardada" */ }
        if (igual) return;
      }
      if (existentes.length >= COPIAS_POR_ARQUIVO) return;
      const carimbo = new Date(agora()).toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(alvo, alvo + '.quebrado-' + carimbo);
      anota('estudo: ' + path.basename(alvo) + ' ilegível, cópia guardada:', motivo && motivo.message);
    } catch (e) { anota('estudo: nem a cópia do arquivo ilegível saiu:', e && e.message); }
  }
  // quem grava roda a conta dentro disto: leitura que falhou vira {ok:false, erro} e nada é escrito
  function aoGravar(fazer) {
    try { return fazer(); }
    catch (e) {
      if (e instanceof ErroDeLeitura) return { ok: false, erro: 'Não consegui ler o que já estava guardado (' + e.message + '). Não gravei nada para não apagar o que existe. Tente de novo.' };
      throw e;
    }
  }

  /* Leva 14 checagem (D6): quem só LÊ (listar estudos, listar cartões) também não pode tratar leitura que
     falhou como "vazio": a tela apagava as marcas e o botão Estudos, e o idsDeSessao guardava o vazio no
     cache e a lista lateral voltava a mostrar as sessões de estudo. Leitura com erro (que não seja ENOENT)
     devolve {ok:false, erro}; a tela já mantém o que tinha quando vem ok:false. */
  function aoLer(fazer, oQue) {
    try { return fazer(); }
    catch (e) {
      if (e instanceof ErroDeLeitura) return { ok: false, erro: 'Não consegui ler ' + oQue + ' (' + e.message + '). Tente de novo.' };
      throw e;
    }
  }

  /* ---------------- 1) registro dos estudos ---------------- */
  function falta(nome) { return { ok: false, erro: 'O campo "' + nome + '" do estudo está num formato inválido.' }; }
  // string opcional: ausente vira '', número ou objeto é erro; passa do teto, corta
  function str(v, max, nome, saida, cortarNoFim) {
    if (v === undefined || v === null) { saida.valor = ''; return true; }
    if (typeof v !== 'string') { saida.erro = falta(nome); return false; }
    const s = semControle(v);
    saida.valor = s.length > max ? (cortarNoFim ? s.slice(s.length - max) : s.slice(0, max)) : s;
    return true;
  }
  function numero(v, nome, saida) {
    if (v === undefined || v === null) { saida.valor = undefined; return true; }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) { saida.erro = falta(nome); return false; }
    saida.valor = Math.floor(v);
    return true;
  }

  /* registro cru → registro limpo, ou {ok:false, erro}. Os tetos cortam (não recusam): o estudo
     de uma resposta enorme vale mais guardado cortado do que perdido. */
  function normalizarRegistro(r) {
    if (!ehObjeto(r)) return { ok: false, erro: 'O registro do estudo precisa ser um objeto.' };
    if (typeof r.id !== 'string' || !ID_OK.test(r.id)) return { ok: false, erro: 'O identificador do estudo é inválido (letras, números, _ e -, até 80).' };
    const s = {};
    const out = { id: r.id };
    const campos = [['fonteId', LIMITES.campo], ['titulo', LIMITES.campo], ['engine', 40], ['model', LIMITES.campo], ['effort', 40], ['sessao', LIMITES.campo]];
    for (const [nome, max] of campos) { if (!str(r[nome], max, nome, s)) return s.erro; out[nome] = s.valor; }
    // de onde o estudo nasceu: o chat de origem
    if (r.origem !== undefined && r.origem !== null && !ehObjeto(r.origem)) return falta('origem');
    const o = r.origem || {};
    out.origem = {};
    for (const [nome, max] of [['engine', 40], ['sessao', LIMITES.campo], ['cwd', LIMITES.caminho], ['titulo', LIMITES.campo]]) {
      if (!str(o[nome], max, 'origem.' + nome, s)) return s.erro;
      out.origem[nome] = s.valor;
    }
    if (r.trechos !== undefined && r.trechos !== null && !Array.isArray(r.trechos)) return falta('trechos');
    const trechos = [];
    for (const t of (r.trechos || [])) {
      if (!ehObjeto(t)) return falta('trechos');
      if (!str(t.quote, LIMITES.quote, 'trechos.quote', s)) return s.erro;
      const quote = s.valor;
      if (!quote.trim()) continue;   // trecho vazio não marca nada
      if (!str(t.prefix, LIMITES.contexto, 'trechos.prefix', s, true)) return s.erro;   // o prefixo guarda o FIM (o que fica colado no trecho)
      const prefix = s.valor;
      if (!str(t.suffix, LIMITES.contexto, 'trechos.suffix', s)) return s.erro;
      trechos.push({ quote, prefix, suffix: s.valor });
    }
    // passou de 30: ficam os mais novos (o trecho que acabou de entrar é o do fim)
    out.trechos = trechos.length > LIMITES.trechos ? trechos.slice(trechos.length - LIMITES.trechos) : trechos;
    /* leva 14 (T4): o que a sessão do estudo sabe ('texto' = só o texto, 'ramo' = a conversa toda por
       fork, 'resumo' = a conversa de origem em texto). Campo opcional: ausente fica de fora; valor
       que não é um destes é recusado (o rótulo do pop-up reaberto não pode mentir). */
    if (r.contexto !== undefined && r.contexto !== null) {
      if (typeof r.contexto !== 'string' || !CONTEXTOS.includes(r.contexto)) return falta('contexto');
      out.contexto = r.contexto;
    }
    /* leva 14 (acabamento): a 1ª pergunta do estudo, do jeito que a sessão a guarda (com a citação "Sobre
       este trecho do texto:" quando houve). Num estudo por ramo (fork do Claude, thread/fork do Codex) a sessão
       traz a conversa de origem inteira antes do estudo; ao reabrir, a tela desenha só a partir da 1ª fala da
       pessoa igual a esta. Campo opcional: ausente ou vazio fica de fora; passou de 2000, corta (como os outros
       tetos); o que não é texto é recusado. */
    if (!str(r.primeiraPergunta, LIMITES.pergunta, 'primeiraPergunta', s)) return s.erro;
    if (s.valor.trim()) out.primeiraPergunta = s.valor;
    if (!numero(r.criadoEm, 'criadoEm', s)) return s.erro;
    out.criadoEm = s.valor;
    if (!numero(r.usadoEm, 'usadoEm', s)) return s.erro;
    out.usadoEm = s.valor;
    return { ok: true, registro: out };
  }

  function estudosNoDisco(estrito) {
    const bons = [];
    for (const e of lerLista('estudos.json', 'estudos', estrito)) {
      const n = normalizarRegistro(e);
      if (n.ok && n.registro.criadoEm !== undefined && n.registro.usadoEm !== undefined) bons.push(n.registro);
    }
    return bons;
  }

  let cacheIds = null;   // { chave, ids } : a lista lateral pergunta a cada abertura
  const esquecerCache = () => { cacheIds = null; };

  /* grava (upsert por id). Devolve {ok, estudo} ou {ok:false, erro}.
     Leva 14 auditoria (26): uma sessão que SAI do registro continua escondida da lista lateral. Saem
     dois jeitos: a poda dos 500 (os menos usados) e o upsert que troca o número da sessão (o fork do
     Codex que vira outro id, o resumeId que muda). Antes, essas sessões voltavam à lista como se
     fossem conversas comuns (a do fork é cópia da origem). Vão para as ocultas ANTES de o registro ser
     regravado: se a gravação das ocultas falhar nada muda. */
  /* Leva 15 auditoria (P2-2): o MESMO estudo aberto em duas telas (o Mac e o celular) grava o registro inteiro com os
     trechos que AQUELA tela conhece, e quem gravava por último vencia: o trecho marcado na outra tela sumia. Agora, quando o id
     já existe no disco, os trechos são a UNIÃO dos que estavam lá com os que chegaram: sem repetir `quote` (o que chegou vale
     para o prefixo e o sufixo do mesmo trecho), na ordem antiga e depois os novos; passou de 30 ficam os mais novos. Não
     existe jeito de tirar um trecho só do estudo (só apagar o estudo inteiro), então unir não desfaz nenhuma ação da pessoa. */
  function uniaoDeTrechos(doDisco, chegaram) {
    const chegou = new Map(chegaram.map((t) => [t.quote, t]));
    const antigos = new Set(doDisco.map((t) => t.quote));
    const uniao = doDisco.map((t) => chegou.get(t.quote) || t).concat(chegaram.filter((t) => !antigos.has(t.quote)));
    return uniao.length > LIMITES.trechos ? uniao.slice(uniao.length - LIMITES.trechos) : uniao;
  }
  /* `opcoes.aceitaSessao(id)` (leva 15 auditoria P2-3): quem grava de FORA do Mac (o celular, pelo servidor web) só pode
     citar uma conversa que o main viu nascer de um pane de estudo, ou a que o registro com esse mesmo id já tem no disco.
     Sem isto, um `sessao` qualquer escondia uma conversa comum da lista lateral para sempre. */
  function gravarEstudo(reg, opcoes) {
    const n = normalizarRegistro(reg);
    if (!n.ok) return n;
    return aoGravar(() => {
      const novo = n.registro;
      const lista = estudosNoDisco(true);
      const i = lista.findIndex((e) => e.id === novo.id);
      /* leva 15 auditoria (P2-2): estudo apagado numa tela não ressuscita quando a outra grava. O id do registro apagado fica na
         lista `apagados` das ocultas; id que está lá e não existe mais no disco é recusado. Quem manda (o `apagado: true`)
         marca o estudo como apagado na tela e relê o registro. */
      if (i < 0 && apagadosDoDisco(true).includes(novo.id)) return { ok: false, apagado: true, erro: 'Este estudo foi apagado em outra tela.' };
      /* leva 15 checagem (C4): `sessao` vazia também é recusada (a tela nunca grava registro sem sessão: o estudoMontarRegistro devolve
         null). Antes o vazio passava direto, e cada registro novo vindo do celular entrava na poda dos 500 e podia expulsar estudos
         de verdade. O registro que já está no disco com a mesma sessão (vazia ou não) continua podendo ser atualizado. */
      if (opcoes && typeof opcoes.aceitaSessao === 'function' && !(i >= 0 && lista[i].sessao === novo.sessao) && !(novo.sessao && opcoes.aceitaSessao(novo.sessao))) {
        return { ok: false, erro: 'Esse número de conversa não é de um estudo deste aparelho.' };
      }
      if (i >= 0) novo.trechos = uniaoDeTrechos(lista[i].trechos, novo.trechos);
      const agoraMs = agora();
      if (novo.usadoEm === undefined) novo.usadoEm = agoraMs;
      if (novo.criadoEm === undefined) novo.criadoEm = i >= 0 ? lista[i].criadoEm : agoraMs;
      const saindo = [];   // sessões de registros que saem ou trocam de número
      if (i >= 0) { if (lista[i].sessao && lista[i].sessao !== novo.sessao) saindo.push(lista[i].sessao); lista[i] = novo; } else lista.push(novo);
      // passou de 500: saem os menos usados (o que acabou de ser gravado nunca sai)
      if (lista.length > LIMITES.registros) {
        const ordem = lista.filter((e) => e.id !== novo.id).sort((a, b) => (a.usadoEm - b.usadoEm) || (a.criadoEm - b.criadoEm));
        const sai = new Set(ordem.slice(0, lista.length - LIMITES.registros).map((e) => e.id));
        for (let k = lista.length - 1; k >= 0; k--) if (sai.has(lista[k].id)) { if (lista[k].sessao) saindo.push(lista[k].sessao); lista.splice(k, 1); }
      }
      esquecerCache();
      if (saindo.length && !ocultarSessoes(saindo)) return { ok: false, erro: 'Não consegui gravar o registro dos estudos.' };
      if (!gravarAtomico(arq('estudos.json'), JSON.stringify({ v: 1, estudos: lista }))) return { ok: false, erro: 'Não consegui gravar o registro dos estudos.' };
      return { ok: true, estudo: novo };
    });
  }

  /* listar({origem}): origem opcional {engine, sessao, fonteId}: só os estudos daquele texto/chat.
     Mais usado primeiro. */
  function listarEstudos(pedido) {
    const o = ehObjeto(pedido) && ehObjeto(pedido.origem) ? pedido.origem : null;
    const lido = aoLer(() => estudosNoDisco(true), 'os estudos guardados');
    if (!Array.isArray(lido)) return lido;
    let lista = lido;
    if (o) {
      lista = lista.filter((e) => (typeof o.engine !== 'string' || e.origem.engine === o.engine)
        && (typeof o.sessao !== 'string' || e.origem.sessao === o.sessao)
        && (typeof o.fonteId !== 'string' || e.fonteId === o.fonteId));
    }
    lista.sort((a, b) => (b.usadoEm - a.usadoEm) || (b.criadoEm - a.criadoEm));
    return { ok: true, estudos: lista };
  }

  /* A conversa do motor de um estudo apagado continua no disco (o Cockpit não mexe nos arquivos do
     Claude e do Codex). Num fork (--fork-session, thread/fork) a 1ª fala é a do chat de origem, sem
     a marca do Estudar: só o registro escondia a sessão da lista lateral. Apagado o registro, o id
     da sessão vai para esta lista de ocultas (estudos-ocultos.json) e o idsDeSessao continua
     devolvendo ele. Até 2000; passou disso saem as mais velhas. */
  const idsValidos = (lista) => (Array.isArray(lista) ? lista : []).filter((id) => typeof id === 'string' && id && id.length <= LIMITES.campo);
  function sessoesOcultas(estrito) {
    const obj = lerArquivoV1('estudos-ocultos.json', 'sessoes', estrito);
    return obj ? idsValidos(obj.sessoes) : [];
  }
  /* leva 15 auditoria (P2-2): a lápide dos estudos apagados. É o campo OPCIONAL `apagados` do mesmo arquivo (arquivo de antes,
     sem o campo, vale como lista vazia), até 2000, saem os mais velhos. Guarda o ID DO REGISTRO apagado, não a sessão: o fork do
     Codex esconde a sessão antes do 1º registro e seria recusado. A poda dos 500 não vira lápide. */
  function apagadosDoDisco(estrito) {
    const obj = lerArquivoV1('estudos-ocultos.json', 'sessoes', estrito);
    return obj ? idsValidos(obj.apagados) : [];
  }
  const cortarOcultas = (ids) => (ids.length > LIMITES.ocultas ? ids.slice(ids.length - LIMITES.ocultas) : ids);
  // grava as duas listas juntas: quem muda uma não pode derrubar a outra
  const gravarOcultas = (sessoes, apagados) => gravarAtomico(arq('estudos-ocultos.json'), JSON.stringify({ v: 1, sessoes: cortarOcultas(sessoes), apagados: cortarOcultas(apagados) }));
  // esconde várias sessões numa gravação só (leva 14 auditoria 26: a poda pode soltar muitas de uma vez)
  function ocultarSessoes(novas) {
    const lista = (Array.isArray(novas) ? novas : []).filter((id) => typeof id === 'string' && id);
    if (!lista.length) return true;
    const entram = new Set(lista);
    const ids = sessoesOcultas(true).filter((x) => !entram.has(x));
    for (const id of entram) ids.push(id);
    return gravarOcultas(ids, apagadosDoDisco(true));
  }
  const ocultarSessao = (id) => ocultarSessoes([id]);
  // o estudo apagado: a sessão dele fica escondida (se tiver) e o id do registro vai para a lápide, numa gravação só
  // auditoria R2 (3): vários de uma vez (o estudo e os descendentes), numa gravação só
  function ocultarApagados(alvos) {
    const sessoes = sessoesOcultas(true);
    let apagados = apagadosDoDisco(true);
    for (const alvo of alvos) {
      if (alvo.sessao) { const k = sessoes.indexOf(alvo.sessao); if (k >= 0) sessoes.splice(k, 1); sessoes.push(alvo.sessao); }
      apagados = apagados.filter((x) => x !== alvo.id);
      apagados.push(alvo.id);
    }
    return gravarOcultas(sessoes, apagados);
  }

  /* Leva 14 auditoria (9): esconde uma sessão da lista lateral SEM ter registro de estudo. É o caso do fork
     do Codex ("a conversa toda"): o thread/fork nasce com a conversa de origem inteira, sem a marca do
     Estudar na 1ª fala, e antes do 1º envio (que pode falhar) já existe no disco. Guardada nas ocultas na
     hora, ela nunca aparece na lista como se fosse uma cópia da origem. Devolve {ok} ou {ok:false, erro}. */
  function esconderSessao(id) {
    if (typeof id !== 'string' || !id.trim() || id.length > LIMITES.campo) return { ok: false, erro: 'O número da sessão é inválido.' };
    return aoGravar(() => {
      esquecerCache();
      return ocultarSessao(id.trim()) ? { ok: true } : { ok: false, erro: 'Não consegui gravar a lista de sessões escondidas.' };
    });
  }

  /* Leva 16, auditoria R2 (3): um estudo pode nascer de dentro do pop-up de outro (a origem dele é a SESSÃO do estudo pai).
     Apagar um estudo apaga junto os descendentes (filhos, netos...), no mesmo padrão: cada um vira lápide (`apagados`) e a
     sessão dele vai para as ocultas. Sem isto o neto ficava no registro apontando para uma conversa que nenhuma tela abre.
     Vale para o "Estudos (n)" (estudo:apagar) e para a Lixeira (o main apaga os estudos da conversa, e cada um leva os seus). */
  function descendentesDe(alvo, lista) {
    const fora = new Set([alvo.id]), fila = [alvo], achados = [];
    while (fila.length) {
      const pai = fila.shift();
      if (!pai.sessao) continue;
      for (const e of lista) {
        if (fora.has(e.id) || !e.origem || e.origem.sessao !== pai.sessao || e.origem.engine !== pai.engine) continue;
        fora.add(e.id); achados.push(e); fila.push(e);
      }
    }
    return achados;
  }
  function apagarEstudo(pedido) {
    const id = ehObjeto(pedido) ? pedido.id : pedido;
    if (typeof id !== 'string' || !ID_OK.test(id)) return { ok: false, erro: 'O identificador do estudo é inválido.' };
    return aoGravar(() => {
      const lista = estudosNoDisco(true);
      const alvo = lista.find((e) => e.id === id);
      if (!alvo) return { ok: true, apagou: false };
      const saem = [alvo, ...descendentesDe(alvo, lista)];
      const ids = new Set(saem.map((e) => e.id));
      const resto = lista.filter((e) => !ids.has(e.id));
      esquecerCache();
      // a sessão (e, desde a leva 15, o id do registro: a lápide) vai para as ocultas ANTES de o registro sair: se esta gravação falhar nada foi apagado
      if (!ocultarApagados(saem)) return { ok: false, erro: 'Não consegui gravar o registro dos estudos.' };
      if (!gravarAtomico(arq('estudos.json'), JSON.stringify({ v: 1, estudos: resto }))) return { ok: false, erro: 'Não consegui gravar o registro dos estudos.' };
      return { ok: true, apagou: true, descendentes: saem.slice(1).map((e) => e.id) };
    });
  }

  /* os ids das sessões de estudo (o campo `sessao` de cada registro mais as ocultas dos estudos
     apagados; o da ORIGEM não entra: o chat de onde o estudo nasceu continua na lista). Guardado
     por tamanho+data dos dois arquivos. */
  function idsDeSessao() {
    const chaveDe = (nome) => { try { const st = fs.statSync(arq(nome)); return st.size + ':' + st.mtimeMs; } catch { return 'sem'; } };
    const chave = chaveDe('estudos.json') + '|' + chaveDe('estudos-ocultos.json');
    if (cacheIds && cacheIds.chave === chave) return cacheIds.ids;
    const ids = new Set();
    try {
      for (const e of estudosNoDisco(true)) if (e.sessao) ids.add(e.sessao);
      for (const id of sessoesOcultas(true)) ids.add(id);
    } catch (e) {
      /* leva 14 checagem (D6): leitura que falhou NÃO vira "nenhuma sessão de estudo" no cache. Devolve o
         que se sabia da última vez (ou vazio, se nunca se soube) e deixa o cache como está: a próxima
         pergunta lê de novo. */
      if (!(e instanceof ErroDeLeitura)) throw e;
      return cacheIds ? cacheIds.ids : ids;
    }
    cacheIds = { chave, ids };
    return ids;
  }

  /* ---------------- 2) baralho ---------------- */
  const forma = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();   // "mesma pergunta": sem caixa e sem espaço repetido
  /* Lê o baralho e deixa TODO cartão com o estado do FSRS (leva 15, E2). Cartão antigo (guardado com
     caixa/venceEm, sem `fsrs`) migra sem perder a data: vira cartão NOVO do FSRS vencendo na data que já tinha
     (venceEm inválido ou ausente: vence hoje). Cartão com `fsrs` válido manda: o venceEm é refeito a partir do
     due. `fsrs` torto também cai no caso do cartão antigo. A migração fica na memória e vai para o disco na
     próxima gravação (guardar, responder ou apagar); ler não escreve nada. */
  function baralhoNoDisco(estrito) {
    const bons = [];
    for (const c of lerLista('estudo-cartoes.json', 'cartoes', estrito)) {
      if (!ehObjeto(c) || !ID_CARTAO.test(String(c.id)) || typeof c.pergunta !== 'string' || typeof c.resposta !== 'string') continue;
      if (fsrsValido(c.fsrs)) {
        c.fsrs = { ...c.fsrs, learning_steps: c.fsrs.learning_steps || 0, last_review: c.fsrs.last_review || null };
        c.venceEm = dataDoDue(c.fsrs.due);
      } else {
        const venceEm = typeof c.venceEm === 'string' && DATA_OK.test(c.venceEm) && !isNaN(relogioDoDia(c.venceEm).getTime()) ? c.venceEm : hoje();
        c.venceEm = venceEm;
        c.fsrs = fsrsNovoParaData(venceEm);
      }
      bons.push(c);
    }
    return bons;
  }
  const gravarBaralho = (lista) => gravarAtomico(arq('estudo-cartoes.json'), JSON.stringify({ v: 1, cartoes: lista }));
  function idNovoDeCartao(usados) {
    for (let i = 0; i < 20; i++) { const id = crypto.randomBytes(6).toString('hex'); if (!usados.has(id)) return id; }
    return null;
  }

  /* Leva 15 auditoria (P2-5): quantos vencem hoje e quantos há no baralho, o MESMO cálculo do listarCartoes. Guardar,
     responder e apagar devolvem isto junto, e a tela repinta a lateral sem baixar o baralho inteiro de novo (no celular,
     5000 cartões eram 6 MB por nota). */
  const contagemDoBaralho = (cartoes, h) => ({ vencidos: cartoes.filter((c) => c.venceEm <= h).length, total: cartoes.length, hoje: h });

  /* guardar({titulo, origem, cartoes}) → {ok, novos, repetidos, vencidos, total, hoje}. Pergunta que já está
     no baralho (ou repetida no mesmo pedido) não entra de novo. */
  function guardarCartoes(pedido) {
    const p = ehObjeto(pedido) ? pedido : {};
    const v = InstrucaoEstudo.validarCartoes({ titulo: p.titulo, cartoes: p.cartoes });
    if (!v.ok) return { ok: false, erro: v.erro };
    return aoGravar(() => {
    const baralho = baralhoNoDisco(true);
    const vistas = new Set(baralho.map((c) => forma(c.pergunta)));
    const usados = new Set(baralho.map((c) => c.id));
    const origem = typeof p.origem === 'string' ? semControle(p.origem).trim().slice(0, LIMITES.campo) : '';
    const hojeStr = hoje();
    const amanha = InstrucaoEstudo.somarDias(hojeStr, 1);
    let repetidos = 0;
    const novos = [];
    for (const c of v.spec.cartoes) {
      const f = forma(c.pergunta);
      if (vistas.has(f)) { repetidos++; continue; }
      if (baralho.length + novos.length >= LIMITES.cartoes) return { ok: false, erro: 'O baralho chegou ao limite de ' + LIMITES.cartoes + ' cartões. Apague alguns para guardar mais.' };
      const id = idNovoDeCartao(usados);
      if (!id) return { ok: false, erro: 'Não consegui criar o cartão.' };
      vistas.add(f); usados.add(id);
      // cartão novo: ainda não foi revisto (estado Novo do FSRS) e vence amanhã, como sempre
      novos.push({
        id, pergunta: c.pergunta, resposta: c.resposta, titulo: v.spec.titulo, origem, criadoEm: agora(),
        venceEm: amanha, fsrs: fsrsNovoParaData(amanha), acertos: 0, erros: 0, revisadoEm: 0,
      });
    }
    const todos = baralho.concat(novos);
    if (novos.length && !gravarBaralho(todos)) return { ok: false, erro: 'Não consegui gravar o baralho.' };
    return { ok: true, novos: novos.length, repetidos, ...contagemDoBaralho(todos, hojeStr) };
    });
  }

  /* Cartões por data de vencimento (e, no empate, os mais antigos primeiro); vencidos = os de hoje ou de antes.
     Leva 15 (E2): os vencidos que vão aparecer no painel (os primeiros 20, na mesma ordem em que o painel os
     pega) levam `previa` = { 1: 'amanhã', 2: '3 dias', 3: '8 dias', 4: '3 semanas' }, o prazo de cada nota. */
  function listarCartoes() {
    const h = hoje();
    const lido = aoLer(() => baralhoNoDisco(true), 'o baralho');
    if (!Array.isArray(lido)) return lido;
    const cartoes = lido.sort((a, b) => (a.venceEm < b.venceEm ? -1 : a.venceEm > b.venceEm ? 1 : (a.criadoEm || 0) - (b.criadoEm || 0)));
    let comPrevia = 0;
    for (const c of cartoes) {
      if (c.venceEm > h || comPrevia >= LOTE_PREVIA) continue;
      try { c.previa = previaDosPrazos(c.fsrs, h).texto; comPrevia++; } catch (e) { anota('estudo: não calculei a prévia do cartão', c.id, e && e.message); }
    }
    return { ok: true, cartoes, hoje: h, vencidos: contagemDoBaralho(cartoes, h).vencidos };
  }

  // o registro de revisões gira para .1 quando passa de 5 MB (o .1 anterior é descartado)
  function anotarRevisao(linha) {
    const alvo = arq('estudo-revisoes.jsonl');
    try {
      let tamanho = 0;
      try { tamanho = fs.statSync(alvo).size; } catch {}
      if (tamanho > LIMITES.revisoesBytes) { try { fs.renameSync(alvo, alvo + '.1'); } catch (e) { anota('estudo: não girei o registro de revisões:', e && e.message); } }
      fs.mkdirSync(path.dirname(alvo), { recursive: true });
      fs.appendFileSync(alvo, JSON.stringify(linha) + '\n');
      return true;
    } catch (e) { anota('estudo: não anotei a revisão:', e && e.message); return false; }
  }

  /* Responde um cartão. O pedido leva a nota do FSRS ({id, nota: 1 a 4}: 1 Errei, 2 Difícil, 3 Bom, 4 Fácil) ou,
     no formato antigo da leva 14, {id, acertou: true|false} (true = Bom, false = Errei). Se vierem os dois, vale a
     nota. Contadores: Errei soma em `erros`; Difícil, Bom e Fácil somam em `acertos` (acertou = nota > 1). */
  function notaDoPedido(p) {
    if (p.nota !== undefined && p.nota !== null) return Number.isInteger(p.nota) && p.nota >= 1 && p.nota <= 4 ? p.nota : 0;
    if (typeof p.acertou === 'boolean') return p.acertou ? 3 : 1;
    return 0;
  }
  /* Leva 15 auditoria (P2-4): trava otimista. O carimbo de um cartão é o que muda a cada resposta dada a ele: quantas vezes foi
     revisto (reps), a data da última revisão e a hora em que foi respondido (revisadoEm). O painel manda o carimbo do cartão
     COMO ELE O LEU (`antes`) junto da nota; se o cartão já está noutro carimbo (a primeira tentativa chegou ao Mac, mas a resposta
     se perdeu na queda do Wi-Fi, ou o Revisar está aberto em duas telas), a nota NÃO é aplicada de novo. Cartão antigo, migrado
     na leitura sem estado, tem carimbo estável (reps 0, sem última revisão, o revisadoEm que já tinha). */
  const carimboDoCartao = (c) => ({ reps: c.fsrs.reps, ultima: c.fsrs.last_review || null, revisadoEm: Number(c.revisadoEm) || 0 });
  function carimboDoPedido(a) {
    if (a === undefined || a === null) return { ok: true, antes: null };
    if (!ehObjeto(a) || !Number.isInteger(a.reps) || a.reps < 0 || !(a.ultima === null || a.ultima === undefined || typeof a.ultima === 'string') || typeof a.revisadoEm !== 'number' || !Number.isFinite(a.revisadoEm)) return { ok: false };
    return { ok: true, antes: { reps: a.reps, ultima: a.ultima || null, revisadoEm: a.revisadoEm } };
  }
  function responderCartao(pedido) {
    const p = ehObjeto(pedido) ? pedido : {};
    const nota = notaDoPedido(p);
    const trava = carimboDoPedido(p.antes);
    if (typeof p.id !== 'string' || !ID_CARTAO.test(p.id) || !nota || !trava.ok) return { ok: false, erro: 'Pedido de revisão inválido.' };
    return aoGravar(() => {
    const baralho = baralhoNoDisco(true);
    const c = baralho.find((x) => x.id === p.id);
    if (!c) return { ok: false, erro: 'Esse cartão não está mais no baralho.' };
    if (trava.antes) {
      const atual = carimboDoCartao(c);
      if (atual.reps !== trava.antes.reps || atual.ultima !== trava.antes.ultima || atual.revisadoEm !== trava.antes.revisadoEm) {
        return { ok: true, jaRespondido: true, cartao: c, ...contagemDoBaralho(baralho, hoje()) };
      }
    }
    const antes = c.fsrs, venceEmAntes = c.venceEm;
    let depois;
    try { depois = agendarTodas(antes, hoje())[nota]; }
    catch (e) { anota('estudo: o FSRS não conseguiu agendar', c.id, e && e.message); return { ok: false, erro: 'Não consegui calcular a próxima revisão.' }; }
    const quando = agora();
    c.fsrs = depois; c.venceEm = dataDoDue(depois.due); c.revisadoEm = quando;
    delete c.caixa;   // a caixa de Leitner de antes não vale mais: quem agenda é o FSRS
    if (nota > 1) c.acertos = (Number(c.acertos) || 0) + 1; else c.erros = (Number(c.erros) || 0) + 1;
    if (!gravarBaralho(baralho)) return { ok: false, erro: 'Não consegui gravar a revisão.' };
    /* o registro de revisões é a matéria-prima de um repetidor melhor (otimizar os pesos do FSRS): a nota, o estado
       do FSRS (0 novo, 1 aprendendo, 2 em revisão, 3 reaprendendo) e o due de antes e de depois, mais os dias que
       passaram desde a revisão anterior. `acertou` fica (nota > 1) para quem lia o formato da leva 14. */
    anotarRevisao({
      id: c.id, quando, nota, acertou: nota > 1,
      estadoAntes: antes.state, estadoDepois: depois.state, dueAntes: antes.due, dueDepois: depois.due,
      venceEmAntes, venceEmDepois: c.venceEm, diasDesdeAntes: depois.elapsed_days,
    });
    return { ok: true, cartao: c, ...contagemDoBaralho(baralho, hoje()) };
    });
  }

  function apagarCartao(pedido) {
    const id = ehObjeto(pedido) ? pedido.id : pedido;
    if (typeof id !== 'string' || !ID_CARTAO.test(id)) return { ok: false, erro: 'Cartão inválido.' };
    return aoGravar(() => {
    const baralho = baralhoNoDisco(true);
    const resto = baralho.filter((c) => c.id !== id);
    if (resto.length === baralho.length) return { ok: true, apagou: false, ...contagemDoBaralho(baralho, hoje()) };
    if (!gravarBaralho(resto)) return { ok: false, erro: 'Não consegui gravar o baralho.' };
    return { ok: true, apagou: true, ...contagemDoBaralho(resto, hoje()) };
    });
  }

  return {
    normalizarRegistro, gravarEstudo, listarEstudos, apagarEstudo, idsDeSessao, esconderSessao,
    guardarCartoes, listarCartoes, responderCartao, apagarCartao,
  };
}

/* ---------------- 3) caderno ---------------- */

/* A pasta do caderno: a de Ajustes (cfg.estudo.pastaCaderno) se for absoluta, existir, for uma
   pasta e o caminho REAL ficar dentro da home (atalho que sai da home não vale, nem a própria home);
   senão ~/Documents/Caderno de Estudos, criada se faltar. Devolve {pasta, padrao, aviso?}. */
function pastaDoCaderno(cfg, home, { fs = fsPadrao, path = pathPadrao } = {}) {
  const padrao = path.join(home, 'Documents', PASTA_PADRAO);
  const pedida = cfg && ehObjeto(cfg) && ehObjeto(cfg.estudo) && typeof cfg.estudo.pastaCaderno === 'string' ? cfg.estudo.pastaCaderno.trim() : '';
  let aviso = '';
  if (pedida) {
    try {
      if (!path.isAbsolute(pedida) || /[\u0000-\u001f]/.test(pedida) || /^vps:/i.test(pedida)) throw new Error('caminho');
      const real = realNoDisco(fs, pedida);
      const casa = realNoDisco(fs, home);
      if (!fs.statSync(real).isDirectory()) throw new Error('não é pasta');
      if (real !== casa && real.startsWith(casa + path.sep)) return { pasta: real, padrao: false };
      aviso = 'A pasta do caderno precisa ficar dentro da sua pasta pessoal. Usei a padrão.';
    } catch { aviso = 'Não achei a pasta do caderno escolhida nos Ajustes. Usei a padrão.'; }
  }
  try { fs.mkdirSync(padrao, { recursive: true }); } catch { /* o gravarNota explica se não der */ }
  return { pasta: padrao, padrao: true, ...(aviso ? { aviso } : {}) };
}

/* gravarNota({titulo, conteudo}, {cfg, home, ...}) → {ok, caminho, nome, pasta} ou {ok:false, erro}.
   O nome é "AAAA-MM-DD Título.md" (o mesmo do exportar resposta); se já existe, " (2)", " (3)"...
   O arquivo abre com a flag 'wx': nunca sobrescreve, mesmo se outro processo criar o nome no meio. */
function gravarNota(pedido, { cfg, home, fs = fsPadrao, path = pathPadrao, agora = () => new Date(), revelar, log = () => {} } = {}) {
  const p = ehObjeto(pedido) ? pedido : {};
  if (typeof p.conteudo !== 'string' || !p.conteudo.trim()) return { ok: false, erro: 'A nota está vazia.' };
  if (Buffer.byteLength(p.conteudo, 'utf8') > LIMITES.notaBytes) return { ok: false, erro: 'A nota é grande demais para o caderno (mais de 2 MB).' };
  const titulo = (typeof p.titulo === 'string' ? semControle(p.titulo).trim() : '').slice(0, LIMITES.notaTitulo) || 'Estudo';
  if (!home) return { ok: false, erro: 'Não achei a sua pasta pessoal.' };
  try {
    const { pasta, aviso } = pastaDoCaderno(cfg, home, { fs, path });
    fs.mkdirSync(pasta, { recursive: true });
    const st = fs.lstatSync(pasta);
    if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, erro: 'A pasta "' + path.basename(pasta) + '" não é uma pasta comum (é um atalho ou um arquivo).' };
    for (let tentativa = 0; tentativa < 5; tentativa++) {
      const nome = exportarResposta.nomeDoArquivo(titulo, agora(), 'md', (n) => fs.existsSync(path.join(pasta, n)));
      const caminho = path.join(pasta, nome);
      try {
        fs.writeFileSync(caminho, p.conteudo, { flag: 'wx', mode: 0o644 });
      } catch (e) { if (e && e.code === 'EEXIST') continue; throw e; }
      if (typeof revelar === 'function') { try { revelar(caminho); } catch (e) { try { log('estudo: não abri o Finder', e); } catch {} } }
      return { ok: true, caminho, nome, pasta, ...(aviso ? { aviso } : {}) };
    }
    return { ok: false, erro: 'Não achei um nome livre para a nota.' };
  } catch (e) {
    try { log('estudo: nota não gravada', e); } catch {}
    return { ok: false, erro: 'Não consegui salvar a nota (' + String((e && e.code) || (e && e.message) || e) + ').' };
  }
}

/* Leva 15 auditoria (P2-3): teto por hora para o que o CELULAR guarda no baralho (o Mac não tem teto novo). Quem tem a senha do
   Wi-Fi podia chamar cartoes:guardar em laço e lotar o baralho (5000) em segundos; o teto de 300 cartões novos por hora é
   uma janela deslizante na memória do main (reiniciar o app zera, e isso basta: é guarda de dado, não de segurança).
   `cabe(n)`: cabem mais n cartões agora? `registrar(n)`: n cartões novos entraram (agora). */
function criarLimitePorHora({ max = 300, janelaMs = 60 * 60 * 1000, agora = () => Date.now() } = {}) {
  let entradas = [];   // [{ t, n }]
  const usados = () => {
    const corte = agora() - janelaMs;
    entradas = entradas.filter((x) => x.t > corte);
    return entradas.reduce((soma, x) => soma + x.n, 0);
  };
  return {
    cabe: (n) => usados() + Math.max(0, Number(n) || 0) <= max,
    registrar: (n) => { const k = Math.max(0, Number(n) || 0); if (k) entradas.push({ t: agora(), n: k }); },
    usados,
  };
}

module.exports = { LIMITES, ID_OK, criarLimitePorHora, PASTA_PADRAO, PARAMETROS_FSRS, textoDoPrazo, previaDosPrazos, criarEstudos, pastaDoCaderno, gravarNota, ehTextoDeEstudo, ehSessaoDeEstudo, preambuloDoEstudo, nomeDaSessaoDeEstudo, ehNomeDeEstudo };
