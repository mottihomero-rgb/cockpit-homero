'use strict';
/* "Abrir no Mac" nunca executa o que o agente escreveu.

   O shell.openPath segue o app padrão do macOS (LaunchServices). Para um PDF isso é o Preview;
   para um .command é o Terminal RODANDO o script; para um .py baixado do python.org é o
   Python Launcher RODANDO o arquivo; para um .app é o próprio programa. E o caminho que chega
   aqui pode vir de qualquer texto do agente (a conversa vira link sozinha), inclusive de um
   arquivo plantado por conteúdo externo. Por isso a regra é uma LISTA DE PERMITIDOS: só abre
   o que sabemos que abre num leitor/editor; o resto aparece selecionado no Finder, e quem
   decide o que fazer com ele é o dono.

   Porte do src/abrir-seguro.js da versão Windows, com as extensões que o Mac executa.
   Este arquivo é a regra PURA (não toca no disco): quem olha o disco (pasta, pacote, bit de
   execução) é o main, que passa o que viu. */
// a regra do \\servidor\… e //servidor/… mora no link-cockpit.js (ele não depende deste arquivo): uma regra só, sem cópia
const { ehCaminhoDeRede: ehRedeUNC } = require('./link-cockpit');

// Nunca vão para o openPath: o Mac (ou um interpretador instalado) RODA em vez de mostrar.
const EXT_REVELAR = new Set([
  /* Office com MACRO: o app padrão (Word/Excel/PowerPoint) pode rodar o código do arquivo. Os formatos antigos
     (.doc .dot .xls .xlt .xla .ppt .pot .pps .ppa) carregam macro sem a extensão avisar; os novos com "m" ou "b" no
     fim (.docm .xlsm .xlsb .pptm...) dizem que têm. Sem macro (.docx .xlsx .pptx .ppsx .dotx) segue abrindo direto. */
  'doc', 'dot', 'xls', 'xlt', 'xla', 'ppt', 'pot', 'pps', 'ppa',
  'docm', 'dotm', 'xlsm', 'xlsb', 'xltm', 'xlam', 'pptm', 'potm', 'ppsm', 'ppam', 'sldm',
  // programas, pacotes e instaladores do Mac (o .app e o .workflow são PASTAS por dentro)
  'app', 'pkg', 'mpkg', 'dmg', 'ipa', 'prefpane', 'kext', 'bundle', 'plugin', 'osax', 'saver',
  'qlgenerator', 'mdimporter', 'xpc', 'appex', 'service', 'action', 'workflow', 'wflow',
  // scripts que o Terminal, o Editor de Scripts ou o Automator rodam com um duplo clique
  'command', 'tool', 'sh', 'bash', 'zsh', 'csh', 'tcsh', 'ksh', 'fish', 'terminal',
  'scpt', 'scptd', 'applescript', 'shortcut',
  // interpretadores: com Python/Node/PHP instalados, o app padrão pode ser o que executa
  'py', 'pyw', 'pyc', 'pyo', 'pyz', 'rb', 'pl', 'pm', 'php', 'js', 'mjs', 'cjs', 'jse', 'lua', 'tcl', 'r', 'jar', 'jnlp',
  // atalhos: apontam para qualquer coisa (inclusive um programa) e o Finder segue o atalho
  'webloc', 'inetloc', 'fileloc', 'afploc', 'ftploc', 'mailloc', 'newsloc', 'atloc', 'vncloc', 'url', 'desktop', 'lnk',
  // perfis e certificados: abrir já leva para "instalar" no Ajustes do Sistema / Chaveiro
  'mobileconfig', 'configprofile', 'mobileprovision', 'provisionprofile', 'cer', 'crt', 'pem', 'der', 'p12', 'pfx',
  // coisa do Windows: com Wine/CrossOver instalados, o Mac também executa
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'hta', 'cpl', 'reg',
]);

/* DOCUMENTO: o que o dono quer ver no app padrão do Mac quando clica na conversa (pedido dele:
   "sempre que tiver um documento, abra o app padrão local"). Tudo daqui também abre pelo botão.

   html e svg, com o mesmo critério da versão Windows: ABREM normal. Quem abre é o navegador,
   que roda a página presa na caixa de areia dele (file:// não lê os outros arquivos do disco
   nem chama programa nenhum) — mostrar a página é exatamente o que ele quer de um .html
   entregue pelo agente. Não é o sistema executando o arquivo, como num .command. */
const EXT_DOCUMENTO = new Set([
  // texto e escritório
  'pdf', 'txt', 'md', 'markdown', 'rtf', 'rtfd', 'csv', 'tsv', 'epub',
  // leva 19 (monitor dos funcionários): xlsm e xlsb saíram; depois (auditoria de segurança) também os Office antigos
  // .doc .dot .xls .ppt .pps (podem trazer macro sem a extensão avisar). Só os formatos sem macro abrem direto;
  // os outros só aparecem selecionados na pasta (EXT_REVELAR), como os tipos que rodam alguma coisa.
  'docx', 'dotx', 'xlsx', 'pptx', 'ppsx',
  'key', 'pages', 'numbers', 'odt', 'ods', 'odp', 'odg',
  'html', 'htm',
  // imagem
  'png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'ico', 'icns', 'svg',
  'psd', 'ai', 'eps', 'cr2', 'cr3', 'nef', 'dng', 'arw',
  // som e vídeo
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'caf',
  'mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mpg', 'mpeg', 'wmv', '3gp',
]);

/* Não são "documento" (no clique da conversa ficam no visor de dentro, que mostra o código e
   as edições), mas abrem num editor/visualizador sem rodar nada se ele pedir pelo botão. */
const EXT_ABRE_DIRETO = new Set([
  ...EXT_DOCUMENTO,
  'json', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'log', 'xml', 'plist',
  'css', 'scss', 'sass', 'less', 'sql', 'graphql', 'gql', 'diff', 'patch', 'lock', 'gitignore', 'bak',
  'ts', 'tsx', 'jsx', 'vue', 'svelte', 'astro', 'mdx', 'rst', 'tex', 'ipynb',
  'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cpp', 'cc', 'hpp', 'm', 'mm', 'cs', 'dart', 'scala',
  'gradle', 'properties', 'proto', 'cmake', 'mk', 'gs', 'code-workspace',
  'srt', 'vtt', 'ass', 'ics', 'vcf', 'ofx', 'indd',
  'ttf', 'otf', 'woff', 'woff2',
  // compactado: o Utilitário de Arquivo só descompacta, não roda o que está dentro
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
]);

/* Pacotes: no disco são PASTAS, mas o Finder abre como programa (ou instala). Pasta comum com
   nome de script ("next.js", "site.com") não roda nada e abre normal no Finder. */
const EXT_PACOTE = new Set(['app', 'pkg', 'mpkg', 'prefpane', 'kext', 'bundle', 'plugin', 'osax', 'saver',
  'qlgenerator', 'mdimporter', 'xpc', 'appex', 'service', 'action', 'workflow', 'wflow', 'scptd']);
// arquivo oculto de configuração conhecido: abre no editor (sem isto, ".env" contaria como sem extensão)
const OCULTOS_OK = new Set(['.env', '.gitignore', '.gitattributes', '.gitmodules', '.dockerignore', '.editorconfig',
  '.npmrc', '.nvmrc', '.node-version', '.python-version', '.prettierrc', '.eslintrc', '.zshrc', '.bashrc', '.profile']);

/* leva 19: caminho do Windows (C:\pasta\a.bat) separa por "\" também. Antes o nome era o caminho inteiro e a
   extensão saía certa por acaso (a de "C:\joao.silva\LEIAME" virava "silva\leiame"). No Mac a "\" é letra
   comum de nome de arquivo e continua sem separar (o Mac nunca escreve C:\). */
const PARECE_WINDOWS = /^[A-Za-z]:[\\/]/;
function nomeDe(caminho) {
  const s = String(caminho == null ? '' : caminho);
  if (process.platform === 'win32' || PARECE_WINDOWS.test(s)) return s.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return s.replace(/\/+$/, '').split('/').pop();
}

/* leva 19: caminho de REDE nunca é aberto, nem olhado (stat, realpath, existe?). No Windows, só tocar em
   \\servidor\pasta já faz o computador se apresentar ao servidor com o login do usuário (NTLM): um texto
   plantado ("abra \\atacante\x.pdf") entregaria a credencial a quem escreveu. Recusa antes de qualquer acesso
   ao disco: \\servidor\…, //servidor/…, \\?\UNC\…, \\.\… (dispositivo), \??\… (caminho cru do Windows) e o
   fluxo alternativo do NTFS (C:\a.exe:b.pdf, o ":" depois da letra do disco), que se faria passar por outro tipo.

   DE PROPÓSITO NÃO bloqueia (auditoria de 09/11/2026; não reabrir):
   - unidade de rede MAPEADA (Z:\…): quem ligou o servidor foi o próprio usuário e ele confia nele; não é um
     servidor escolhido por quem escreveu o texto (e não dá para distinguir Z: de rede de D: local sem olhar o disco);
   - atalho simbólico local que aponta para a rede: criar atalho no Windows exige administrador ou o modo
     desenvolvedor, ou seja, é o usuário (não um texto plantado) quem teria de ter feito isso. */
function ehCaminhoDeRede(caminho, ctx) {
  const win = ctx && typeof ctx.windows === 'boolean' ? ctx.windows : process.platform === 'win32';
  const s = String(caminho == null ? '' : caminho).trim();
  if (ehRedeUNC(s)) return true;   // \\servidor, //servidor, \\?\… e \??\… (aspas na frente também): a regra mora no link-cockpit.js
  if (/^file:/i.test(s)) return true;   // file://servidor/… é o mesmo \\servidor\…
  const sa = s.replace(/^"+/, '');   // aspas na frente ("C:\x") não escondem nem criam o ":"
  if (PARECE_WINDOWS.test(sa)) return sa.indexOf(':', 2) >= 0;   // C:\a.exe:b.pdf: fluxo alternativo do NTFS
  if (!win) return false;
  /* "vps:/x" (a pasta remota do app) e qualquer "esquema:" não são caminho do Windows: só o caminho SEM esquema
     (a.exe:b.pdf) cai na regra do ":" abaixo. O esquema não leva ponto: "a.exe:b.pdf" é nome com fluxo, não esquema. */
  if (/^[a-z][a-z0-9+-]+:/i.test(sa)) return false;
  return sa.indexOf(':', 2) >= 0;
}

/* file:///C:/pasta/a.pdf (arquivo solto na janela) -> caminho do SO, pelo próprio Node (fileURLToPath):
   no Windows dá C:\pasta\a.pdf; com host (file://servidor/x) dá \\servidor\x. Devolve '' quando é rede,
   quando tem host ou quando a URL não vira caminho; quem chama só olha o disco se vier algo. Sem a opção
   {windows} o Node usa o SO de verdade (é o que o app faz); a opção só existe para simular nos testes. */
function caminhoDeUrlFile(url, ctx) {
  const win = ctx && typeof ctx.windows === 'boolean' ? ctx.windows : process.platform === 'win32';
  try {
    const u = String(url == null ? '' : url);
    const host = (/^file:\/\/([^/]*)/i.exec(u) || [])[1] || '';
    if (host && host.toLowerCase() !== 'localhost') return '';
    const alvo = require('url').fileURLToPath(u, { windows: win });
    return ehCaminhoDeRede(alvo, { windows: win }) ? '' : alvo;
  } catch { return ''; }
}

/* A extensão como o Finder enxerga, puxando para o lado seguro: ponto e espaço no fim não
   escondem a extensão ("a.py." e "a.py " contam como .py), e ".bash" sozinho vale como .bash. */
function extensaoDe(caminho) {
  const nome = nomeDe(caminho).replace(/[. ]+$/, '');
  const ponto = nome.lastIndexOf('.');
  return ponto < 0 ? '' : nome.slice(ponto + 1).toLowerCase();
}

/* Office no formato antigo ou com macro: fica só selecionado na pasta (EXT_REVELAR), mas NÃO é um programa nem um
   script: a tela dá um recado calmo e específico, em vez do aviso de "pode rodar um programa". */
const EXT_OFFICE_ANTIGO_OU_MACRO = new Set([
  'doc', 'dot', 'xls', 'xlt', 'xla', 'ppt', 'pot', 'pps', 'ppa',
  'docm', 'dotm', 'xlsm', 'xlsb', 'xltm', 'xlam', 'pptm', 'potm', 'ppsm', 'ppam', 'sldm',
]);
function ehOfficeAntigoOuMacro(caminho) {
  return EXT_OFFICE_ANTIGO_OU_MACRO.has(extensaoDe(caminho));
}

function ehDocumento(caminho) {
  return EXT_DOCUMENTO.has(extensaoDe(caminho));
}

/* 'abrir' (shell.openPath) ou 'revelar' (shell.showItemInFolder).
   info vem do disco, lido pelo main: pasta, pacote (pasta com Contents/MacOS, ou seja, um
   programa disfarçado de pasta) e executavel (bit de execução ligado). Sem info, o lado
   seguro: arquivo sem extensão só abre se soubermos que não é executável. */
function decidirAbertura(caminho, info) {
  const i = info || {};
  const ext = extensaoDe(caminho);
  if (i.pasta) return (i.pacote || EXT_PACOTE.has(ext)) ? 'revelar' : 'abrir';
  if (EXT_REVELAR.has(ext)) return 'revelar';
  const nome = nomeDe(caminho).toLowerCase();
  if (OCULTOS_OK.has(nome)) return 'abrir';
  // sem extensão: com o bit de execução o Finder manda para o Terminal, que RODA
  if (!ext || (nome.startsWith('.') && nome.lastIndexOf('.') === 0)) return i.executavel === false ? 'abrir' : 'revelar';
  return EXT_ABRE_DIRETO.has(ext) ? 'abrir' : 'revelar';
}

// a frase que TODO ponto do main devolve ao recusar caminho de rede (uma só, para a tela e para os testes)
const RECADO_REDE_ARQUIVO = 'Caminho de rede: o Cockpit não abre daqui.';

module.exports = { ehOfficeAntigoOuMacro, EXT_OFFICE_ANTIGO_OU_MACRO, RECADO_REDE_ARQUIVO, caminhoDeUrlFile, decidirAbertura, ehDocumento, extensaoDe, nomeDe, ehCaminhoDeRede, EXT_REVELAR, EXT_DOCUMENTO };
