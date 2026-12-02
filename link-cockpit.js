'use strict';
/* Link cockpit:// e pasta solta no ícone do Dock (leva 9, 4c). Só leitura e validação: quem
   abre a janela e o chat é o main (e a tela). Nada aqui roda comando nem manda mensagem.

   Os dois links:
     cockpit://nova?pasta=<caminho>&texto=<texto>&motor=<claude|codex|gemini|grok>
       abre (ou traz) o Cockpit, abre um chat naquela pasta (na aba que já é dela, ou numa aba
       nova) e ESCREVE o texto no campo. Nunca envia: ele confere e aperta Enter.
     cockpit://abrir?pasta=<caminho>
       só traz a aba daquela pasta (ou abre uma, com um chat vazio).

   Quem chama o link pode ser qualquer programa do Mac (Atalhos, Raycast, uma página da web que
   ele clicou). Por isso tudo é conferido aqui, e o que não passa vira um recado na tela:
     - pasta: obrigatória, caminho absoluto (ou ~/...), que EXISTE e é pasta neste Mac — nada de
       "vps:", de caractere de controle ou de arquivo no lugar de pasta;
     - texto: teto de TETO_TEXTO caracteres (o link passa disso = recusa, não corta calado);
     - motor: só os da lista; sem motor, vale o último usado;
     - qualquer outro parâmetro é ignorado. */
const path = require('path');

const MOTORES_LINK = ['claude', 'codex', 'gemini', 'grok'];
const TETO_TEXTO = 8000;
const TETO_LINK = 40000;
const ACOES = ['nova', 'abrir'];

/* o primeiro valor de cada parâmetro (um segundo "pasta=" não troca o primeiro) */
function primeiro(params, nome) {
  const v = params.getAll(nome);
  return v.length ? v[0] : null;
}

/* No Windows (link e pasta chegam pelo argv): ~\x e %USERPROFILE%\x também viram a pasta x
   dentro da home, e o caminho tem de começar com a letra do disco (C:\…).
   windows: true/false força (os testes do Mac simulam o Windows); sem isso, vale o sistema. */
const ehWindows = (ctx) => (ctx && typeof ctx.windows === 'boolean' ? ctx.windows : process.platform === 'win32');

/* Caminho de rede no Windows (22/10/2026, auditoria do porte, achado 2): \\servidor\pasta,
   //servidor/pasta e os de dispositivo \\?\… e \\.\… (e o \??\… do NT). Antes o link aceitava
   \\servidor\…: uma página com <a href="cockpit://nova?pasta=%5C%5Cservidor%5Cx"> fazia o main
   olhar a pasta com fs.statSync. Só olhar já abre SMB para o servidor de quem fez a página (o
   Windows manda junto o hash NTLM do login) e, por ser síncrono, congela o app até a rede
   desistir. Agora link, pasta solta, argv, Terminal do + e OCR só aceitam LETRA DE DISCO
   (C:\…), e a recusa vem ANTES de qualquer acesso ao disco. Disco de rede mapeado (Z:) passa:
   foi o próprio usuário que ligou, não é um servidor escolhido por quem mandou o link. */
// ESTA é a regra única do \\servidor\…: o abrir-seguro.js (ehCaminhoDeRede, que ainda soma file: e o fluxo do NTFS) usa esta.
const ehCaminhoDeRede = (p) => /^\s*"*(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(String(p == null ? '' : p));
const ehCaminhoLocalWindows = (p) => /^[A-Za-z]:[\\/]/.test(String(p == null ? '' : p));
const RECADO_REDE = 'O Cockpit não abre pasta de rede (\\\\servidor\\…). Use uma pasta deste computador, que começa com a letra do disco (C:\\…).';

/* ~/x vira a pasta x dentro da home; o resto tem de ser absoluto. Devolve '' quando não serve. */
function caminhoLocal(p, home, windows) {
  let c = String(p == null ? '' : p).trim();
  if (!c || c.length > 1024 || /[\u0000-\u001f\u007f]/.test(c) || /^vps:/i.test(c)) return '';
  if (windows === true) {
    const w = path.win32;
    c = c.replace(/^"+|"+$/g, '');
    if (/^%USERPROFILE%(?=$|[\\/])/i.test(c)) c = '~' + c.slice('%USERPROFILE%'.length);
    if (c === '~') c = home || '';
    else if (/^~[\\/]/.test(c)) c = w.join(home || '', c.slice(2));
    if (!c || !ehCaminhoLocalWindows(c)) return '';
    c = w.resolve(c);
    return ehCaminhoLocalWindows(c) ? c : '';
  }
  if (c === '~') c = home || '';
  else if (c.startsWith('~/')) c = path.join(home || '', c.slice(2));
  if (!c || !path.isAbsolute(c)) return '';
  return path.resolve(c);
}

// texto do campo: quebra de linha e tab ficam; o resto dos caracteres de controle sai
const limparTexto = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+$/, '');

/* url: o link inteiro. ctx: { home, ehPasta(caminho) -> bool }.
   Devolve { ok: true, acao, pasta, texto, motor } ou { ok: false, erro } (erro em português,
   pronto para o recado na tela). */
function lerLinkCockpit(url, ctx) {
  const c = ctx || {};
  const s = String(url == null ? '' : url);
  if (s.length > TETO_LINK) return { ok: false, erro: 'O link do Cockpit é grande demais.' };
  let u;
  try { u = new URL(s); } catch { return { ok: false, erro: 'Esse link do Cockpit não está bem escrito.' }; }
  if (u.protocol !== 'cockpit:') return { ok: false, erro: 'Esse link não é do Cockpit.' };
  // cockpit://nova?… (host) e cockpit:nova?… ou cockpit:///nova (caminho) dão no mesmo
  const acao = (u.hostname || u.pathname.replace(/^\/+|\/+$/g, '')).toLowerCase();
  if (!ACOES.includes(acao)) return { ok: false, erro: 'O Cockpit não conhece o link “' + String(acao).slice(0, 30) + '”. Use cockpit://nova ou cockpit://abrir.' };
  const pastaCrua = primeiro(u.searchParams, 'pasta');
  if (pastaCrua == null || !String(pastaCrua).trim()) return { ok: false, erro: 'O link do Cockpit precisa da pasta (pasta=…).' };
  const win = ehWindows(c);
  if (win && ehCaminhoDeRede(pastaCrua)) return { ok: false, erro: RECADO_REDE };
  const pasta = caminhoLocal(pastaCrua, c.home, win);
  if (!pasta) return { ok: false, erro: win ? 'A pasta do link tem de ser um caminho deste computador (começando com C:\\ ou ~\\).'
    : 'A pasta do link tem de ser um caminho deste Mac (começando com / ou ~/).' };
  let ehPasta = false;
  try { ehPasta = !!(c.ehPasta && c.ehPasta(pasta)); } catch { ehPasta = false; }
  if (!ehPasta) return { ok: false, erro: 'A pasta do link não existe neste ' + (win ? 'computador' : 'Mac') + ' (ou não é uma pasta): ' + pasta.slice(0, 200) };
  const r = { ok: true, acao, pasta, texto: '', motor: '' };
  if (acao === 'abrir') return r;   // abrir só traz a aba: texto e motor não valem aqui
  const motor = primeiro(u.searchParams, 'motor');
  if (motor != null && String(motor).trim()) {
    const m = String(motor).trim().toLowerCase();
    if (!MOTORES_LINK.includes(m)) return { ok: false, erro: 'O motor do link tem de ser ' + MOTORES_LINK.join(', ') + '.' };
    r.motor = m;
  }
  const texto = primeiro(u.searchParams, 'texto');
  if (texto != null) {
    const t = limparTexto(texto);
    if (t.length > TETO_TEXTO) return { ok: false, erro: 'O texto do link passa de ' + TETO_TEXTO + ' caracteres. Mande um pedaço menor.' };
    r.texto = t;
  }
  return r;
}

/* Pasta solta no ícone do Dock (open-file): pasta vira "nova conversa nela". Arquivo não é
   pasta de trabalho: recusa (ele soltou o arquivo errado; abrir o chat na pasta-mãe seria
   adivinhar). */
function lerArquivoAberto(caminho, ctx) {
  const c = ctx || {};
  if (ehWindows(c) && ehCaminhoDeRede(caminho)) return { ok: false, erro: RECADO_REDE };
  const pasta = caminhoLocal(caminho, c.home, ehWindows(c));
  let ehPasta = false;
  try { ehPasta = !!(pasta && c.ehPasta && c.ehPasta(pasta)); } catch { ehPasta = false; }
  if (!ehPasta) return { ok: false, erro: 'Solte uma PASTA no ícone do Cockpit para abrir uma conversa nela.' };
  return { ok: true, acao: 'nova', pasta, texto: '', motor: '' };
}

/* Link que chega com o app ainda abrindo (o macOS entrega o open-url antes da janela existir):
   fica guardado e sai quando a tela avisar que está pronta. Teto pequeno: ninguém clica 20
   links durante o arranque, e uma enxurrada não deve virar 20 chats. */
function criarFila(teto) {
  const max = teto || 5;
  let itens = [];
  return {
    guardar(x) { itens.push(x); if (itens.length > max) itens = itens.slice(-max); return itens.length; },
    tirarTudo() { const t = itens; itens = []; return t; },
    tamanho: () => itens.length,
  };
}

module.exports = { lerLinkCockpit, lerArquivoAberto, criarFila, caminhoLocal, ehCaminhoDeRede, ehCaminhoLocalWindows, RECADO_REDE, MOTORES_LINK, TETO_TEXTO };
