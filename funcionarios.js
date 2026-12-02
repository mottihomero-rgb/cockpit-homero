'use strict';
/* ======================= leva 19: monitor enxuto dos funcionários (06/11/2026) =======================
   Os funcionários (agentes construídos para o cliente, no PC ou na VPS dele) contam ao Cockpit o que fizeram pelo
   contrato `<marca>-funcionario/1` (o arquivo FORMATO do contrato; NÃO muda daqui):
     - a ficha:      ~/.cockpit/funcionarios/<Nome>.json   (o NOME DO ARQUIVO é a identidade)
     - as entregas:  o arquivo do campo `entregas` da ficha (JSONL, só acrescenta; cada rodada termina numa linha `rodada`)
     - as respostas: ~/.cockpit/funcionarios/<Nome>.respostas.jsonl  (o ÚNICO arquivo que o Cockpit escreve, só acrescenta)

   O dono recusou a tela grande por funcionário ("tenho 35 automações, não quero ver o que cada um vai fazer"). O
   painel Rotinas mostra só a EXCEÇÃO: o que precisa dele (precisa_de_voce sem resolvido) e quem parou, mais uma linha
   de números por funcionário. Este módulo lê e resume; quem cruza com o Agendador/launchd é a tela (renderer/funcionarios.js),
   que já tem a lista das rotinas.

   Tudo o que vem do entregas.jsonl foi escrito por um agente que lê conteúdo de fora (publicações, e-mails): é texto não
   confiável. Por isso:
     - a tela manda só o NOME do arquivo da ficha e o ID da entrega; o caminho e o link saem daqui, relidos do disco;
     - caminho de rede (\\servidor\..., //host/...) nunca é tocado, nem para saber se existe (abrir-seguro.js explica o NTLM);
     - link só https, sem usuário:senha no endereço; o domínio vai em ASCII (punycode) para a tela mostrar ao lado;
     - texto vai limpo (sem caractere de controle nem os invisíveis que viram a ordem do texto) e com teto de tamanho;
     - o entregas.jsonl é lido pelo FIM (512 KB; só as últimas 2.000 linhas são lidas como JSON; 60 dias), aceita BOM e
       pula linha quebrada. Só vale arquivo `.jsonl` COMUM: FIFO, socket e dispositivo nunca são abertos para leitura
       (abre com O_NONBLOCK e confere o tipo no descritor), e caminho de rede nunca é tocado;
     - toda leitura é assíncrona (fs.promises): 80 fichas de 512 KB não seguram o processo principal.

   Sem require('electron'): o main injeta fs, path e a casa (o teste usa uma pasta temporária). */

const fsPadrao = require('fs');
const pathPadrao = require('path');
const { URL } = require('url');
const { ehCaminhoDeRede, nomeDe, decidirAbertura, ehOfficeAntigoOuMacro } = require('./abrir-seguro');

// o campo `formato` da ficha: "<marca>-funcionario/1" (a marca não vai no código do instalador)
const FORMATO_OK = /^[a-z0-9]{2,30}-funcionario\/1$/;
const FORMATO = '<marca>-funcionario/1';
const LIMITE = Object.freeze({
  fichaBytes: 64 * 1024, fichas: 80, fimBytes: 512 * 1024, linhas: 2000, dias: 60,
  respostasBytes: 5 * 1024 * 1024, concorrencia: 6, cartoes: 30, pendentes: 60, numeros: 6, rotulo: 40, id: 200, caminho: 1024, url: 2000,
  titulo: 200, texto: 400, curto: 120,
});
const DIAS_UTEIS_JANELA = 22;
const VELHA_DIAS_UTEIS = 2;
// o nome do arquivo da ficha (sem .json): sem barra, sem controle e sem os proibidos do Windows
const NOME_OK = /^[^\\/\u0000-\u001f:*?"<>|]{1,80}$/;
const CONTROLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
const ENGANOSOS = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const TIPOS = new Set(['arquivo', 'pasta', 'link', 'aviso']);

function limpo(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(ENGANOSOS, '').replace(CONTROLE, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max || LIMITE.texto);
}
const semBom = (t) => String(t || '').replace(/^\uFEFF/, '');

/* JSONL: aceita BOM e \r\n; linha que não é um objeto JSON é pulada e contada (não quebra a tela).
   max: só as ÚLTIMAS `max` linhas não vazias viram JSON (o resto nem é parseado); excedeu diz que sobrou linha. */
function lerJsonl(texto, max) {
  const linhas = []; let quebradas = 0, excedeu = false;
  let brutas = semBom(texto).split(/\r?\n/).filter((l) => l.trim());
  if (max && brutas.length > max) { brutas = brutas.slice(-max); excedeu = true; }
  for (const bruta of brutas) {
    try { const o = JSON.parse(bruta.trim()); if (o && typeof o === 'object' && !Array.isArray(o)) linhas.push(o); else quebradas++; }
    catch { quebradas++; }
  }
  return { linhas, quebradas, excedeu };
}

/* fs.promises; o disco de mentira do teste do main só tem a versão síncrona: embrulha */
function promessas(fs) {
  const emb = (n) => async (...a) => fs[n + 'Sync'](...a);
  // um fs.promises PARCIAL (o disco de mentira do teste só tem o open) não pode esconder o resto: o que faltar vem da versão síncrona
  if (fs.promises && typeof fs.promises.readdir === 'function' && typeof fs.promises.stat === 'function') return fs.promises;
  return { ...(fs.promises || {}), stat: emb('stat'), lstat: emb('lstat'), readFile: emb('readFile'), readdir: emb('readdir'), appendFile: emb('appendFile'),
    open: async (arq, fl) => { const fd = fs.openSync(arq, fl); return { stat: async () => fs.fstatSync(fd),
      read: async (b, o, l, pos) => ({ bytesRead: fs.readSync(fd, b, o, l, pos) }), close: async () => fs.closeSync(fd) }; } };
}

/* o FIM do arquivo: até maxBytes, SÓ se for arquivo comum. Abre sem bloquear (O_NONBLOCK: um FIFO no lugar do
   arquivo abriria esperando um escritor e prenderia tudo) e confere o tipo no descritor já aberto, sem janela entre
   "olhar" e "abrir". FIFO, socket, dispositivo e pasta: erro NAO_ARQUIVO. Cortado no meio, a 1ª linha (pedaço) sai.
   Devolve também o tamanho e o último byte (para quem for acrescentar uma linha). */
async function lerFim(fs, arquivo, maxBytes) {
  const c = fs.constants || {};
  const h = await promessas(fs).open(arquivo, c.O_RDONLY !== undefined ? (c.O_RDONLY | (c.O_NONBLOCK || 0)) : 'r');
  try {
    const st = await h.stat();
    if (!st.isFile()) { const e = new Error('não é um arquivo comum'); e.code = 'NAO_ARQUIVO'; throw e; }
    const tam = st.size;
    const n = Math.min(tam, maxBytes);
    const buf = Buffer.alloc(n);
    let lido = 0;
    while (lido < n) { const r = await h.read(buf, lido, n - lido, tam - n + lido); if (!r.bytesRead) break; lido += r.bytesRead; }
    let texto = buf.slice(0, lido).toString('utf8');
    const cortado = tam > n;
    if (cortado) { const q = texto.indexOf('\n'); texto = q < 0 ? '' : texto.slice(q + 1); }
    return { texto, cortado, tam, ultimoByte: lido ? buf[lido - 1] : -1 };
  } finally { try { await h.close(); } catch {} }
}

/* ------------------------------------------------------------------ datas */
const dois = (n) => String(n).padStart(2, '0');
const diaLocal = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + dois(d.getMonth() + 1) + '-' + dois(d.getDate()); };
const ehUtil = (d) => d.getDay() >= 1 && d.getDay() <= 5;
// os n dias úteis mais recentes, do mais novo para o mais velho, contando hoje (se for útil)
function diasUteis(agora, n) {
  const out = [];
  const d = new Date(agora); d.setHours(12, 0, 0, 0);
  for (let i = 0; out.length < n && i < n * 3; i++) { if (ehUtil(d)) out.push(diaLocal(d.getTime())); d.setDate(d.getDate() - 1); }
  return out;
}
// quantos dias úteis passaram DEPOIS do dia de `desde` até hoje (inclusive)
function diasUteisDesde(desdeMs, agora) {
  const d = new Date(desdeMs); d.setHours(12, 0, 0, 0);
  const hoje = diaLocal(agora);
  let n = 0;
  for (let i = 0; i < 400; i++) { d.setDate(d.getDate() + 1); if (diaLocal(d.getTime()) > hoje) break; if (ehUtil(d)) n++; }
  return n;
}
// "2026-11-06T15:02:00-03:00": a hora local com o fuso, como o contrato pede
function isoComFuso(ms) {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset(), sinal = off >= 0 ? '+' : '-', a = Math.abs(off);
  return diaLocal(ms) + 'T' + dois(d.getHours()) + ':' + dois(d.getMinutes()) + ':' + dois(d.getSeconds()) + sinal + dois(Math.floor(a / 60)) + ':' + dois(a % 60);
}
const quandoMs = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : NaN; };

/* regularidade: rodadas `trabalhou` ÷ dias úteis (seg a sex, os últimos 22). Hoje só entra se já teve rodada (às 8h,
   quem roda às 9h não "faltou" hoje). Funcionário novo conta só desde a 1ª rodada, quando o arquivo foi lido inteiro. */
function regularidade(rodadas, agora, cortado) {
  if (!rodadas.length) return null;
  const trabalhou = new Set(rodadas.filter((r) => r.situacao === 'trabalhou').map((r) => r.dia));
  const comRodada = new Set(rodadas.map((r) => r.dia));
  let dias = diasUteis(agora, DIAS_UTEIS_JANELA + 1);
  if (dias[0] === diaLocal(agora) && !comRodada.has(dias[0])) dias = dias.slice(1);
  dias = dias.slice(0, DIAS_UTEIS_JANELA);
  if (!cortado) { const primeiro = rodadas.map((r) => r.dia).sort()[0]; dias = dias.filter((d) => d >= primeiro); }
  return { trabalhou: dias.filter((d) => trabalhou.has(d)).length, dias: dias.length };
}

/* ------------------------------------------------------------------ link e caminho */
// só https, sem usuário/senha no endereço; devolve o endereço normalizado e o domínio em ASCII (punycode)
function linkHttps(u) {
  if (typeof u !== 'string' || !u || u.length > LIMITE.url || /[\s\u0000-\u001f\u007f]/.test(u)) return null;
  let x;
  try { x = new URL(u); } catch { return null; }
  if (x.protocol !== 'https:' || !x.hostname || x.username || x.password) return null;
  return { url: x.href, dominio: x.hostname };
}

/* o que se sabe do caminho de uma entrega, olhando o disco o MÍNIMO e nunca a rede */
async function olharCaminho(c, tipo, { fs, path }) {
  const P = promessas(fs);
  const r = { rede: false, invalido: false, existe: false, pastaExiste: false, soNaPasta: false };
  if (typeof c !== 'string' || !c || c.length > LIMITE.caminho || c.includes('\0')) { r.invalido = true; return r; }
  if (ehCaminhoDeRede(c)) { r.rede = true; return r; }
  if (!path.isAbsolute(c)) { r.invalido = true; return r; }   // no Mac, um C:\... cai aqui: não é deste computador
  try {
    const st = await P.stat(c);
    r.existe = tipo === 'pasta' ? st.isDirectory() : st.isFile();
    // programa, script, atalho, planilha com macro: o botão já diz a verdade ("Mostrar na pasta"); o main confere de novo ao abrir
    if (r.existe && tipo === 'arquivo') r.soNaPasta = decidirAbertura(c, { executavel: !!((st.mode || 0) & 0o111) }) === 'revelar';
    // Office antigo/com macro não é programa nem script: a tela dá o recado calmo em vez do "pode rodar um programa"
    if (r.soNaPasta && ehOfficeAntigoOuMacro(c)) r.office = true;
  } catch {}
  if (!r.existe) { try { r.pastaExiste = (await P.stat(path.dirname(c))).isDirectory(); } catch {} }
  return r;
}

/* uma entrega como a tela recebe (o caminho vai só para a dica na janela; o celular recebe sem: funcionariosParaCelular) */
async function vistaDaEntrega(l, deps) {
  const tipo = TIPOS.has(l.tipo) ? l.tipo : 'aviso';
  const v = {
    id: limpo(l.id, LIMITE.id), tipo, titulo: limpo(l.titulo, LIMITE.titulo) || 'Sem título', referente: limpo(l.referente, LIMITE.curto),
    resumo: limpo(l.resumo, LIMITE.texto), oQueFazer: limpo(l.o_que_fazer, LIMITE.texto), sistema: limpo(l.sistema, 60),
    quando: Number.isFinite(quandoMs(l.quando)) ? new Date(quandoMs(l.quando)).toISOString() : '',
  };
  if (tipo === 'arquivo' || tipo === 'pasta') {
    Object.assign(v, await olharCaminho(l.caminho, tipo, deps));
    if (!v.rede && !v.invalido) { v.caminho = l.caminho; v.nomeArquivo = limpo(nomeDe(l.caminho), LIMITE.curto); }
  } else if (tipo === 'link') {
    const k = linkHttps(l.url);
    if (k) { v.url = k.url; v.dominio = k.dominio; } else v.linkRecusado = true;
  }
  return v;
}

/* ------------------------------------------------------------------ o módulo */
function criar(opts) {
  const o = opts || {};
  const fs = o.fs || fsPadrao, path = o.path || pathPadrao;
  const agoraDe = typeof o.agora === 'function' ? o.agora : () => Date.now();
  const pasta = () => path.join(o.home, '.cockpit', 'funcionarios');
  const arqFicha = (nome) => path.join(pasta(), nome + '.json');
  const arqRespostas = (nome) => path.join(pasta(), nome + '.respostas.jsonl');

  async function lerFicha(nome) {
    if (typeof nome !== 'string' || !NOME_OK.test(nome) || nome !== nome.trim() || /^\.+$/.test(nome)) return { erro: 'Funcionário inválido.' };
    let r;
    try { r = await lerFim(fs, arqFicha(nome), LIMITE.fichaBytes + 1); }
    catch (e) { return e && e.code === 'NAO_ARQUIVO' ? { erro: 'a ficha não é um arquivo pequeno de texto' } : { erro: 'Não achei a ficha deste funcionário.' }; }
    if (r.tam > LIMITE.fichaBytes) return { erro: 'a ficha não é um arquivo pequeno de texto' };
    let j;
    try { j = JSON.parse(semBom(r.texto)); } catch { return { erro: 'a ficha não é um JSON válido' }; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { erro: 'a ficha não é um JSON válido' };
    if (typeof j.formato !== 'string' || !FORMATO_OK.test(j.formato)) return { erro: 'formato "' + limpo(String(j.formato || ''), 40) + '" (esperado ' + FORMATO + ')' };
    return { ficha: j };
  }

  // o "Já resolvi" do cliente: o respostas.jsonl é pequeno, lido (quase) inteiro. { refs, ultimoByte, tam, erro }
  const chave = (v) => limpo(v, LIMITE.id);   // o id como a tela o recebe: comparar sempre assim
  async function lerRespostas(nome) {
    const refs = new Set();
    let r;
    try { r = await lerFim(fs, arqRespostas(nome), LIMITE.respostasBytes); }
    catch (e) { return { refs, ultimoByte: -1, tam: 0, erro: e && e.code === 'NAO_ARQUIVO' ? 'O arquivo de respostas não é um arquivo comum.' : '' }; }
    for (const l of lerJsonl(r.texto).linhas) if (l.acao === 'resolvido' && typeof l.ref === 'string') refs.add(chave(l.ref));
    return { refs, ultimoByte: r.ultimoByte, tam: r.tam, erro: '' };
  }

  // as linhas das entregas (o fim do arquivo, até 60 dias) e as respostas do cliente
  async function lerEntregas(ficha, nome) {
    const out = { linhas: [], quebradas: 0, cortado: false, semEntregas: '', respondidos: new Set() };
    const c = ficha.entregas;
    if (typeof c !== 'string' || !c) { out.semEntregas = 'a ficha não diz onde ficam as entregas'; return out; }
    if (c.length > LIMITE.caminho || c.includes('\0')) { out.semEntregas = 'o caminho das entregas é inválido'; return out; }
    if (ehCaminhoDeRede(c)) { out.semEntregas = 'as entregas estão numa pasta de rede: o Cockpit não lê de lá'; return out; }
    if (!path.isAbsolute(c)) { out.semEntregas = 'o caminho das entregas não é deste computador'; return out; }
    // a ficha é texto de fora: só um .jsonl, nunca "qualquer arquivo do disco" (id_rsa, .env, .txt...)
    if (!/\.jsonl$/i.test(c)) { out.semEntregas = 'o arquivo das entregas precisa terminar em .jsonl'; return out; }
    let r;
    try { r = await lerFim(fs, c, LIMITE.fimBytes); }
    catch (e) { out.semEntregas = e && e.code === 'NAO_ARQUIVO' ? 'as entregas não estão num arquivo comum' : 'ainda não há entregas'; return out; }
    const j = lerJsonl(r.texto, LIMITE.linhas);
    out.cortado = r.cortado || j.excedeu;
    let linhas = j.linhas;
    const corte = agoraDe() - LIMITE.dias * 86400000;
    // linha sem data válida fica (não dá para saber a idade); a datada de mais de 60 dias sai
    const antes = linhas.length;
    linhas = linhas.filter((l) => { const t = quandoMs(l.quando); return !Number.isFinite(t) || t >= corte; });
    if (linhas.length < antes) out.cortado = true;
    Object.assign(out, { linhas, quebradas: j.quebradas });
    out.respondidos = (await lerRespostas(nome)).refs;
    return out;
  }

  // o que ainda precisa da pessoa: precisa_de_voce sem `resolvido` do funcionário nem resposta do cliente (o id mais novo vale)
  function pendentesDe(linhas, respondidos) {
    const porId = new Map(), resolvidos = new Set([...(respondidos || [])].map(chave));
    for (const l of linhas) {
      if (l.tipo === 'resolvido') { if (typeof l.ref === 'string') resolvidos.add(chave(l.ref)); continue; }
      if (l.tipo === 'rodada' || typeof l.id !== 'string' || !chave(l.id)) continue;
      porId.set(chave(l.id), l);
    }
    return [...porId.values()].filter((l) => l.precisa_de_voce === true && !resolvidos.has(chave(l.id)))
      .sort((a, b) => (quandoMs(b.quando) || 0) - (quandoMs(a.quando) || 0));
  }

  function rodadasDe(linhas) {
    const out = [];
    for (const l of linhas) {
      if (l.tipo !== 'rodada') continue;
      const t = quandoMs(l.quando);
      if (!Number.isFinite(t)) continue;
      const situacao = ['trabalhou', 'tentou', 'parou'].includes(l.situacao) ? l.situacao : 'tentou';
      out.push({ t, dia: diaLocal(t), situacao, texto: limpo(l.texto, LIMITE.texto), numeros: numerosDe(l.numeros) });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  // o campo opcional `numeros` da rodada: { "publicações lidas": 12, ... } → [[rótulo, número]] (até 6)
  function numerosDe(n) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) return [];
    const out = [];
    for (const [k, v] of Object.entries(n)) {
      const rotulo = limpo(k, LIMITE.rotulo).replace(/\n/g, ' ');
      if (!rotulo || typeof v !== 'number' || !Number.isFinite(v)) continue;
      out.push([rotulo, v]);
      if (out.length >= LIMITE.numeros) break;
    }
    return out;
  }

  async function resumo(nome) {
    const base = { arquivo: nome, nome: nome, cargo: '', onde: 'pc', tarefa: '', situacao: '', situacaoTexto: '', atualizado: '',
      fichaVelha: false, ultimaRodada: null, regularidade: null, pendentes: [], pendentesTotal: 0, linhasQuebradas: 0, semEntregas: '', defeito: '' };
    const f = await lerFicha(nome);
    if (f.erro) return { ...base, defeito: f.erro };
    const j = f.ficha, agora = agoraDe();
    const atualizado = quandoMs(j.atualizado);
    Object.assign(base, {
      nome: limpo(j.nome, 60) || nome, cargo: limpo(j.cargo, 60), onde: j.onde === 'vps' ? 'vps' : 'pc',
      tarefa: limpo(j.tarefa, 300).replace(/\n/g, ' '), situacao: ['ok', 'precisa_de_voce', 'parado'].includes(j.situacao) ? j.situacao : '',
      situacaoTexto: limpo(j.situacao_texto, 200),
      atualizado: Number.isFinite(atualizado) ? new Date(atualizado).toISOString() : '',
      fichaVelha: !Number.isFinite(atualizado) || diasUteisDesde(atualizado, agora) > VELHA_DIAS_UTEIS,
    });
    const e = await lerEntregas(j, nome);
    base.semEntregas = e.semEntregas; base.linhasQuebradas = e.quebradas;
    const rodadas = rodadasDe(e.linhas);
    const ult = rodadas[rodadas.length - 1];
    if (ult) base.ultimaRodada = { quando: new Date(ult.t).toISOString(), situacao: ult.situacao, texto: ult.texto, numeros: ult.numeros };
    base.regularidade = regularidade(rodadas, agora, e.cortado);
    const deps = { fs, path };
    const todas = pendentesDe(e.linhas, e.respondidos);
    base.pendentesTotal = todas.length;   // o selo conta todas; a tela recebe só as mais novas
    base.pendentes = (await Promise.all(todas.slice(0, LIMITE.pendentes).map((l) => vistaDaEntrega(l, deps)))).filter((v) => v.id);
    return base;
  }

  async function listar() {
    let nomes = [];
    try { nomes = await promessas(fs).readdir(pasta()); } catch { return { itens: [], pasta: pasta() }; }
    const fichas = nomes.filter((n) => typeof n === 'string' && /\.json$/i.test(n) && !n.startsWith('.')).map((n) => n.slice(0, -5))
      .filter((n) => NOME_OK.test(n)).sort((a, b) => a.localeCompare(b, 'pt-BR')).slice(0, LIMITE.fichas);
    // poucas fichas por vez: cada uma abre até 2 arquivos, e 80 de uma só vez estouram o limite de descritores
    const itens = new Array(fichas.length);
    let prox = 0;
    const trabalhador = async () => { while (prox < fichas.length) { const k = prox++; itens[k] = await resumo(fichas[k]); } };
    await Promise.all(Array.from({ length: Math.min(LIMITE.concorrencia, fichas.length) }, trabalhador));
    return { itens, pasta: pasta() };
  }

  // a entrega pedida pela tela (nome + id), relida do disco agora
  async function entrega(p) {
    const q = p && typeof p === 'object' ? p : {};
    // o id é comparado como a tela o recebe (limpo: sem espaço nas pontas, sem controle, até 200): vistaDaEntrega manda isso
    const id = typeof q.id === 'string' ? chave(q.id) : '';
    if (!id || q.id.length > 4 * LIMITE.id) return { erro: 'Entrega inválida.' };
    const f = await lerFicha(q.nome);
    if (f.erro) return { erro: f.erro };
    const e = await lerEntregas(f.ficha, q.nome);
    let linha = null;
    for (const l of e.linhas) if (typeof l.id === 'string' && chave(l.id) === id && l.tipo !== 'rodada' && l.tipo !== 'resolvido') linha = l;
    if (!linha) return { erro: 'Não achei esta entrega (o funcionário pode ter reescrito o arquivo).' };
    return { linha, ficha: f.ficha, resolvidoPelaFicha: e.linhas.some((l) => l.tipo === 'resolvido' && typeof l.ref === 'string' && chave(l.ref) === id) };
  }

  /* o que abrir: { caminho, revelar? } ou { erro }. como: 'abrir' (o arquivo ou a pasta da entrega), 'mostrar' (o
     arquivo selecionado na pasta) ou 'pasta' (a pasta onde o arquivo estava). Confere tudo de novo no disco. */
  async function alvo(p) {
    const r = await entrega(p);
    if (r.erro) return r;
    const l = r.linha, como = p && p.como;
    if (l.tipo !== 'arquivo' && l.tipo !== 'pasta') return { erro: 'Esta entrega não tem arquivo para abrir.' };
    const c = l.caminho;
    const v = await olharCaminho(c, l.tipo, { fs, path });
    if (v.rede) return { erro: 'Está numa pasta de rede: o Cockpit não abre daqui.' };
    if (v.invalido) return { erro: 'Este caminho não é deste computador.' };
    if (l.tipo === 'pasta') return v.existe && (como === 'abrir' || como === 'pasta' || !como) ? { caminho: c } : { erro: 'A pasta não está mais aqui.' };
    if (como === 'pasta') return v.existe || v.pastaExiste ? { caminho: path.dirname(c) } : { erro: 'A pasta não está mais aqui.' };
    if (!v.existe) return { erro: 'O arquivo não está mais aqui.' };
    if (como === 'mostrar') return { caminho: c, revelar: true };
    if (como === 'abrir' || !como) return { caminho: c };
    return { erro: 'Pedido inválido.' };
  }

  async function link(p) {
    const r = await entrega(p);
    if (r.erro) return r;
    if (r.linha.tipo !== 'link') return { erro: 'Esta entrega não é um link.' };
    const k = linkHttps(r.linha.url);
    return k ? { url: k.url, dominio: k.dominio } : { erro: 'Só abro link https.' };
  }

  /* "Já resolvi": acrescenta { quando, ref, acao: "resolvido" } no <Nome>.respostas.jsonl. Nada mais é escrito.
     Já resolvido (por resposta anterior ou pelo próprio funcionário): não grava de novo (um laço do celular não pode
     inchar o arquivo). Pedidos do mesmo funcionário andam em fila: dois cliques juntos gravam uma linha só. */
  const filas = new Map();
  function resolver(p) {
    const nome = p && typeof p === 'object' ? p.nome : '';
    const anterior = filas.get(nome) || Promise.resolve();
    const atual = anterior.then(() => resolverAgora(p), () => resolverAgora(p));
    const marca = atual.catch(() => {});
    filas.set(nome, marca);
    marca.then(() => { if (filas.get(nome) === marca) filas.delete(nome); });
    return atual;
  }
  async function resolverAgora(p) {
    const r = await entrega(p);
    if (r.erro) return r;
    const arq = arqRespostas(p.nome), id = chave(r.linha.id);
    if (r.resolvidoPelaFicha) return { ok: true, jaResolvido: true };
    const P = promessas(fs);
    try { const st = await P.lstat(arq); if (st.isSymbolicLink() || !st.isFile()) return { erro: 'O arquivo de respostas não é um arquivo comum.' }; } catch {}
    const rr = await lerRespostas(p.nome);
    if (rr.erro) return { erro: rr.erro };
    if (rr.refs.has(id)) return { ok: true, jaResolvido: true };
    // o último registro sem "\n" no fim (gravado à mão) não pode grudar no nosso
    const antes = rr.tam > 0 && rr.ultimoByte !== 10 ? '\n' : '';
    try { await P.appendFile(arq, antes + JSON.stringify({ quando: isoComFuso(agoraDe()), ref: r.linha.id, acao: 'resolvido' }) + '\n', 'utf8'); }
    catch (e) { return { erro: 'Não consegui gravar a resposta: ' + String((e && e.message) || e).slice(0, 160) }; }
    return { ok: true };
  }

  return { listar, entrega, alvo, link, resolver, pasta };
}

module.exports = { criar, FORMATO, LIMITE, lerJsonl, lerFim, linkHttps, olharCaminho, regularidade, diasUteis, diasUteisDesde, isoComFuso, limpo };
