'use strict';

/* ================= leva 12 (ideia 3): a resposta lida em voz alta, com a voz do Mac =================
   De graça: quem fala é o /usr/bin/say do macOS (nada de ElevenLabs, nada de rede). Aqui fica:
     - limparParaFala: o texto da resposta vira fala de gente. Sai bloco de código, tabela, URL
       comprida, marcação de markdown, emoji e a linha final "Use: …" do rodapé de modelo;
     - vozesPtBr: lê a lista do `say -v '?'` e devolve só as vozes em português do Brasil;
     - criarFalador: UM áudio por vez. Falar de novo mata o anterior; parar mata o atual; quando o
       say termina (ou é morto), avisa quem pediu pelo id.
   O texto vai pela entrada padrão (`say -f -`), nunca na lista de argumentos: nada da resposta
   vira opção do comando nem aparece no `ps`. O main.js liga isto num canal só da janela do Mac (fora
   do HANDLERS): o celular não faz o Mac falar. */

const SAY_BIN = '/usr/bin/say';
const VOZ_PADRAO = 'Luciana';
const MAX_ENTRADA = 200000;   // o que a tela pode mandar (uma resposta enorme ainda passa)
const MAX_FALA = 6000;        // o que vira voz (~6 min de fala): o resto fica para ler na tela

const RE_EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu;

// o título do JSON do bloco ```cartoes, sem colchete nem controle, até 80 letras (vazio se não achar)
function tituloDosCartoes(corpo) {
  let t = '';
  try { const o = JSON.parse(corpo); if (o && typeof o === 'object' && typeof o.titulo === 'string') t = o.titulo; } catch {}
  if (!t) { const m = /"titulo"\s*:\s*"([^"\n]{1,200})"/.exec(corpo); if (m) t = m[1]; }
  t = t.replace(/[\u0000-\u001f\u007f[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 79) + '…' : t;
}

function limparParaFala(texto) {
  let t = String(texto == null ? '' : texto).slice(0, MAX_ENTRADA).replace(/\r\n?/g, '\n');
  /* leva 14 (T5): o baralho (```cartoes) não é lido linha a linha (seria uma lista de perguntas e
     respostas soltas): vira "cartões: título", e a pessoa vê os cartões na tela. Antes do corte
     geral de bloco de código, que apagaria tudo sem deixar rastro. */
  t = t.replace(/(^|\n)[ \t]*(```|~~~)[ \t]*cart[oõ]es\b[^\n]*\n([\s\S]*?)(\n[ \t]*\2[ \t]*(?=\n|$)|$)/gi,
    (_m, ini, _c, corpo) => ini + '[cartões' + (tituloDosCartoes(corpo) ? ': ' + tituloDosCartoes(corpo) : '') + ']\n');
  // bloco de código cercado (``` ou ~~~), inclusive um que ficou aberto no fim
  t = t.replace(/(^|\n)[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, '\n');
  // a linha final do rodapé de modelo ("Use: 🪶 S5.5 ◑") e o que vier depois dela em branco
  t = t.replace(/\n?[ \t]*(?:[*_]{1,2})?Use:[^\n]*\s*$/u, '');
  const linhas = [];
  for (let l of t.split('\n')) {
    if (/^\s*\|.*\|\s*$/.test(l) || /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l)) continue;   // tabela
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l)) continue;                                              // régua
    if (/^( {4}|\t)/.test(l) && linhas.length && linhas[linhas.length - 1] === '') continue;             // código recuado
    l = l.replace(/<[^>\n]{1,200}>/g, ' ')                          // marcação HTML
      .replace(/^\s{0,3}#{1,6}\s+/, '')                             // título
      .replace(/^\s{0,3}>\s?/, '')                                  // citação
      .replace(/^\s*(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '');   // item de lista e caixinha
    linhas.push(l.trim());
  }
  t = linhas.join('\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')                          // imagem
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')         // link: fica o texto
    .replace(/`([^`\n]{1,40})`/g, '$1')                             // código curto na linha: fica a palavra
    .replace(/`[^`\n]*`/g, ' ')                                     // código comprido: sai
    .replace(/\bhttps?:\/\/\S+/gi, (u) => (u.length > 30 ? ' ' : u.replace(/^https?:\/\/(www\.)?/i, '').replace(/[/.,;:]+$/, '')))
    .replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, ', ')                          // seta do mini-fluxo vira pausa
    .replace(RE_EMOJI, ' ')
    .replace(/[◔◑◕●○■□▪▫◆◇★☆✓✔✗✘]/g, ' ')
    .replace(/[*#|`~^<>{}\[\]\\]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/\n{2,}/g, '\n')
    .split('\n').map((l) => l.trim()).filter((l) => l && /[\p{L}\p{N}]/u.test(l))
    // linha sem pontuação no fim ganha ponto: a voz faz a pausa entre um tópico e outro
    .map((l) => (/[.!?:;,]$/.test(l) ? l : l + '.'))
    .join('\n');
  if (t.length > MAX_FALA) {
    const corte = t.slice(0, MAX_FALA);
    const fim = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('\n'));
    t = (fim > MAX_FALA / 2 ? corte.slice(0, fim + 1) : corte) + '\nO resto está na tela.';
  }
  return t.trim();
}

/* Cada linha do `say -v '?'`: "Luciana             pt_BR    # Olá, meu nome é Luciana." ou
   "Eddy (Português (Brasil)) pt_BR    # …". O nome é tudo antes do código da língua. */
function vozesPtBr(saida) {
  const vistas = new Set();
  const lista = [];
  for (const linha of String(saida || '').split('\n')) {
    const m = /^(.+?)\s+([a-z]{2,3}[_-][A-Z]{2})\s+#/.exec(linha);
    if (!m || m[2].replace('-', '_') !== 'pt_BR') continue;
    const nome = m[1].trim();
    if (!nome || nome.length > 80 || nome.startsWith('-') || vistas.has(nome)) continue;
    vistas.add(nome); lista.push(nome);
  }
  return lista;
}

// a voz que vale: a escolhida (se existe no Mac), senão a Luciana, senão a primeira em pt-BR
function escolherVoz(lista, preferida) {
  const v = Array.isArray(lista) ? lista : [];
  if (typeof preferida === 'string' && v.includes(preferida)) return preferida;
  if (v.includes(VOZ_PADRAO)) return VOZ_PADRAO;
  return v[0] || '';
}

const RE_ID = /^[A-Za-z0-9_-]{1,80}$/;

function criarFalador(opts) {
  const o = opts || {};
  const spawn = o.spawn || require('child_process').spawn;
  const bin = o.bin || SAY_BIN;
  // Windows (voz-windows.js): outro programa e outros argumentos; o texto continua pela entrada padrão
  const montarArgs = typeof o.args === 'function' ? o.args
    : (voz) => (voz ? ['-v', String(voz), '-f', '-'] : ['-f', '-']);
  const opcoesSpawn = o.opcoesSpawn || {};
  const aoAcabar = typeof o.aoAcabar === 'function' ? o.aoAcabar : () => {};
  let atual = null;   // { id, proc }

  function encerrar(reg) {
    if (!reg || reg.fim) return;
    reg.fim = true;
    if (atual === reg) atual = null;
    try { aoAcabar(reg.id); } catch {}
  }
  function parar() {
    const reg = atual;
    if (!reg) return false;
    try { reg.proc.kill('SIGTERM'); } catch {}
    encerrar(reg);   // a tela volta o botão na hora, sem esperar o say fechar
    return true;
  }
  function falar({ texto, voz, id } = {}) {
    if (!RE_ID.test(String(id || ''))) return { ok: false, error: 'id inválido' };
    const fala = limparParaFala(texto);
    parar();   // um áudio por vez
    if (!fala) return { ok: false, error: 'Não sobrou texto para ler (só código ou tabela).' };
    const args = montarArgs(voz ? String(voz) : '');
    let proc;
    try { proc = spawn(bin, args, { ...opcoesSpawn, stdio: ['pipe', 'ignore', 'ignore'] }); }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    const reg = { id: String(id), proc, fim: false };
    atual = reg;
    proc.on('error', () => encerrar(reg));
    proc.on('close', () => encerrar(reg));
    if (proc.stdin) {
      proc.stdin.on('error', () => {});
      try { proc.stdin.end(fala); } catch {}
    }
    return { ok: true, id: reg.id, caracteres: fala.length };
  }
  const falando = () => (atual ? atual.id : null);
  return { falar, parar, falando };
}

module.exports = { limparParaFala, vozesPtBr, escolherVoz, criarFalador, SAY_BIN, VOZ_PADRAO, MAX_FALA, MAX_ENTRADA, RE_ID };
