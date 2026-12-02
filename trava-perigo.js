'use strict';
/* TRAVA DE SEGURANÇA (leva 9, bloco 2).

   Quem usa o Cockpit costuma deixar o chat em "sem pedir permissão". As regras dele (~/.claude/CLAUDE.md,
   "Restrições" e "Limite (aqui SIM pergunta antes)") dizem que gastar dinheiro, publicar ou
   enviar para fora e apagar de vez pedem o OK dele. Antes isso dependia só da disciplina do
   modelo. Agora existe UMA lista, editável, das ações perigosas:

       ~/.claude/travas/acoes-perigosas.json      (explicação em LEIA-ME.md, do lado)

   e este arquivo sabe dizer se um pedido de ferramenta casa com ela. Ele é usado de três jeitos:
   - pelo Cockpit (require): o auto-aprovar do "sem pedir permissão" pergunta aqui antes de
     aprovar sozinho. Casou → vira o cartão Permitir/Negar com o motivo da lista.
   - como hook do Claude Code (node trava-perigo.cjs --hook claude): uma cópia deste arquivo
     mora em ~/.claude/travas/ e o settings.json global chama ela antes de cada ferramenta. Casou
     → devolve "ask" com o motivo. Vale para o Claude do terminal também, fora do Cockpit.
   - como hook do Gemini CLI (--hook gemini): fora do Cockpit não há cartão, então devolve "deny"
     e o motivo vai para o modelo, que avisa o usuário. Gemini que o PRÓPRIO Cockpit sobe pelo ACP
     (marca COCKPIT_TRAVA_CARTAO=1 no ambiente, ver acp.js) devolve "ask": o Gemini pede
     permissão pelo ACP e quem decide é o cartão do Cockpit, que confere esta mesma lista.
   Sem dependência fora do Node: a cópia do hook roda sozinha.

   Lista ilegível (JSON quebrado depois de uma edição à mão): usa a LISTA PADRÃO que mora
   aqui dentro e registra aviso. Decisão: a outra saída seria deixar tudo passar, e um
   vírgula fora do lugar desligaria a trava inteira sem ninguém ver. A lista padrão foi feita
   para não travar o dia a dia, então cair nela não atrapalha o trabalho.
   Erro inesperado no próprio hook (bug, entrada estranha, demora): deixa passar e registra.
   Hook que quebra não pode derrubar a sessão do usuário. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const PREFIXO_MOTIVO = 'Trava de segurança: ';

/* ---------------- a lista padrão (a mesma que o instalador grava na primeira vez) --------------
   VERSÃO: mudou alguma regra aqui → sobe o "versao" e põe o hash da lista ANTERIOR em
   LISTAS_PADRAO_ANTERIORES (node trava-perigo.js --hash-padrao, ANTES de mexer). É assim que o
   instalador sabe que a lista instalada é uma padrão antiga que o usuário nunca editou (atualiza
   sozinho) ou uma lista editada à mão (não toca; grava a nova ao lado para ele comparar). */
const LISTA_PADRAO = {
  versao: 3,
  ferramentas: [
    /* ---- Meta Ads pelo conector "meta-ads" (g4-seguranca, versão 3): mudar orçamento ou status
       (ligar/pausar) e criar/editar/apagar campanha, conjunto ou anúncio. Ler e relatório não travam. */
    { ferramenta: ['*meta-ads__*mudar*', '*meta-ads__*criar*', '*meta-ads__*create*', '*meta-ads__*update*', '*meta-ads__*delete*', '*meta-ads__*apagar*'],
      exceto: '__(?:get|list|search|read)[_-]', motivo: 'Mexer em campanha, conjunto ou anúncio no Meta Ads (orçamento, status ou criação: gasta verba).' },
    { ferramenta: ['*Windsor_ai__execute_action'], motivo: 'Mudar algo numa plataforma conectada pelo Windsor (campanha, verba, post ou cadastro).' },
    // ---- Meta Ads
    { ferramenta: ['*META_ADS__ads_create_campaign', '*META_ADS__ads_create_ad_set', '*META_ADS__ads_create_ad'],
      motivo: 'Criar campanha, conjunto ou anúncio no Meta Ads (pode começar a gastar verba).' },
    { ferramenta: ['*META_ADS__ads_activate_entity'], motivo: 'Ativar campanha, conjunto ou anúncio no Meta Ads (começa a gastar verba).' },
    { ferramenta: ['*META_ADS__ads_update_entity'], motivo: 'Mudar campanha, conjunto ou anúncio no Meta Ads (orçamento, status ou público).' },
    { ferramenta: ['*META_ADS__ads_boost_ig_post'], motivo: 'Impulsionar post do Instagram (gasta verba).' },
    { ferramenta: ['*META_ADS__ads_create_custom_audience', '*META_ADS__ads_update_custom_audience*', '*META_ADS__ads_delete_custom_audience'],
      motivo: 'Mexer em público do Meta Ads.' },
    { ferramenta: ['*META_ADS__ads_pixel_*_create', '*META_ADS__ads_pixel_*_update', '*META_ADS__ads_pixel_*_delete', '*META_ADS__ads_catalog_event_source_disconnect'],
      motivo: 'Mexer no pixel ou na fonte de eventos do Meta (afeta o rastreamento das vendas).' },
    { ferramenta: ['*META_ADS__*delete*'], motivo: 'Apagar coisa no Meta Ads (criativo, catálogo, produto).' },
    { ferramenta: ['*META_ADS__ads_experiment_*_create_test', '*META_ADS__ads_experiment_*_update_test'],
      motivo: 'Criar ou mudar teste A/B no Meta Ads (gasta verba).' },
    // ---- Gmail (rascunho NÃO trava)
    { ferramenta: ['*Gmail__send*', '*Gmail__reply*', '*Gmail__forward*'],
      motivo: 'Enviar e-mail pelo Gmail (sai para outra pessoa e não dá para desfazer).' },
    // ---- Google Drive e Agenda
    { ferramenta: ['*Google_Drive__trash_file'], motivo: 'Mandar arquivo do Google Drive para a lixeira.' },
    { ferramenta: ['*Google_Drive__share_file'], motivo: 'Compartilhar arquivo do Google Drive com outras pessoas.' },
    { ferramenta: ['*Google_Calendar__delete_event'], motivo: 'Apagar evento da agenda (os convidados recebem aviso).' },
    // ---- Make
    { ferramenta: ['*Make__scenarios_run', '*Make__scenarios_replay', '*Make__scenarios_activate'],
      motivo: 'Rodar ou ligar cenário do Make (ele executa as ações de verdade).' },
    { ferramenta: ['*Make__*delete*'], motivo: 'Apagar coisa no Make (cenário, gatilho, pasta ou dados).' },
    { ferramenta: ['*apagar_definitivo*', '*irreversivel*', '*irreversible*', '*permanently_delete*', '*permanent_delete*'],
      motivo: 'Apagar de vez (não volta nem pela lixeira).' },
    // ---- ClickUp
    { ferramenta: ['*ClickUp__clickup_delete_*'], motivo: 'Apagar tarefa ou comentário no ClickUp.' },
    { ferramenta: ['*ClickUp__clickup_merge_tasks'], motivo: 'Juntar tarefas no ClickUp (as de origem somem).' },
    { ferramenta: ['*ClickUp__clickup_send_chat_message'], motivo: 'Mandar mensagem no chat do ClickUp (o time recebe na hora).' },
    { ferramenta: ['*ClickUp__clickup_execute_operator'], entrada: '"operator"\\s*:\\s*"(?:delete|delete_many|merge)"',
      motivo: 'Operação do ClickUp que apaga ou junta tarefas.' },
    // ---- Notion, Whimsical, Claude Docs
    { ferramenta: ['*Notion__notion-delete-*'], motivo: 'Apagar página, banco ou comentário no Notion.' },
    { ferramenta: ['*Whimsical__delete', '*Claude_Docs__delete'], motivo: 'Apagar arquivo ou documento.' },
    // ---- Vercel
    { ferramenta: ['*Vercel__create_deployment'], entrada: '"target"\\s*:\\s*"production"',
      motivo: 'Publicar site em produção na Vercel (o público vê na hora).' },
    { ferramenta: ['*Vercel__request_promote', '*Vercel__request_rollback', '*Vercel__assign_alias',
      '*Vercel__start_rolling_release', '*Vercel__approve_rolling_release_stage', '*Vercel__complete_rolling_release'],
      motivo: 'Trocar a versão que está no ar do site (produção).' },
    { ferramenta: ['*Vercel__pause_project', '*Vercel__unpause_project'], motivo: 'Tirar o site do ar ou religar.' },
    { ferramenta: ['*Vercel__add_project_domain', '*Vercel__create_record', '*Vercel__update_record', '*Vercel__replace_domain_dns_records'],
      motivo: 'Mexer em domínio ou DNS (pode derrubar site ou e-mail).' },
    { ferramenta: ['*Vercel__put_firewall_config', '*Vercel__update_firewall_config', '*Vercel__update_attack_challenge_mode',
      '*Vercel__update_project_protection_bypass', '*Vercel__patch_url_protection_bypass'],
      motivo: 'Mexer no firewall ou na proteção do site.' },
    { ferramenta: ['*Vercel__create_or_transfer_domain'], motivo: 'Comprar ou transferir domínio (gera cobrança).' },
    { ferramenta: ['*Vercel__*delete*'], exceto: '__(?:get|list|search|read)_', motivo: 'Apagar coisa na Vercel.' },
    // ---- Railway
    { ferramenta: ['*railway__delete-*'], motivo: 'Apagar serviço, volume, domínio ou outra coisa no Railway (pode apagar dados).' },
    { ferramenta: ['*railway__accept-deploy'], motivo: 'Aplicar as mudanças e publicar no Railway (produção).' },
    // ---- Supabase
    { ferramenta: ['*Supabase__apply_migration'], motivo: 'Mudar a estrutura do banco de dados (Supabase).' },
    { ferramenta: ['*Supabase__delete_branch', '*Supabase__reset_branch', '*Supabase__merge_branch'],
      motivo: 'Apagar, zerar ou juntar ramo do banco (Supabase).' },
    { ferramenta: ['*Supabase__pause_project', '*Supabase__restore_project'], motivo: 'Pausar ou religar projeto no Supabase (o sistema sai do ar).' },
    { ferramenta: ['*Supabase__create_project', '*Supabase__create_branch'], motivo: 'Criar projeto ou ramo no Supabase (gera cobrança).' },
    { ferramenta: ['*Supabase__deploy_edge_function'], motivo: 'Publicar função no Supabase (produção).' },
    { ferramenta: ['*Supabase__execute_sql'], entrada: '\\b(?:drop|truncate)\\b|\\bdelete\\s+from\\b',
      motivo: 'Comando que apaga dados ou tabela no banco (Supabase).' },
    // ---- publicar (Canva, Figma e qualquer outro)
    { ferramenta: ['*publish*'], exceto: '__(?:get|list|search|read)[_-]', motivo: 'Publicar (fica visível para outras pessoas).' },
    // ---- dinheiro, em qualquer ferramenta
    { ferramenta: ['*purchase*', '*buy*', '*checkout*', '*payment*', '*pagar*', '*pagamento*', '*comprar*'],
      exceto: '__(?:get|list|search|read|describe|fetch)[_-]', motivo: 'Pode gastar dinheiro (compra ou pagamento).' },
    // ---- a própria trava: mudar a lista ou o settings.json do Claude. Só o CAMINHO do arquivo
    // editado conta (versão 2): um arquivo qualquer que só CITA o settings.json no texto não trava
    { ferramenta: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'], caminho: '/\\.claude/(?:travas(?:/|$)|settings(?:\\.local)?\\.json$)|/\\.gemini/settings\\.json$',
      motivo: 'Mudar a trava de segurança ou as configurações do Claude/Gemini.' },
  ],
  comandos: [
    { padrao: '\\bvercel\\b[^\\n;&|]*\\s(?:--prod|--production|--target[= ]production)\\b', motivo: 'Publicar site em produção pela Vercel.' },
    { padrao: '\\bvercel\\s+(?:promote|rollback|remove|rm)\\b', motivo: 'Trocar ou apagar a versão que está no ar na Vercel.' },
    { padrao: '\\bvercel\\s+(?:domains|dns|certs|alias)\\s+(?:add|rm|remove|buy|transfer-in|move|set|issue)\\b',
      motivo: 'Mexer em domínio ou DNS pela Vercel (pode derrubar site ou e-mail, ou gerar compra).' },
    { padrao: '\\bnetlify\\b[^\\n;&|]*\\sdeploy\\b[^\\n;&|]*--prod\\b', motivo: 'Publicar site em produção pela Netlify.' },
    { padrao: '\\bwrangler\\s+(?:deploy|publish|delete)\\b', motivo: 'Publicar ou apagar no Cloudflare.' },
    { padrao: '\\b(?:npm|pnpm|yarn|bun)\\b[^\\n;&|]*\\spublish\\b', motivo: 'Publicar pacote no npm (fica público).' },
    { padrao: '\\brailway\\s+(?:up|delete|down|redeploy)\\b', motivo: 'Publicar ou apagar no Railway (produção).' },
    { padrao: '\\bgh\\s+pr\\s+merge\\b', motivo: 'Juntar pull request no GitHub (entra no ramo principal).' },
    { padrao: '\\bgh\\s+repo\\s+(?:delete|archive)\\b', motivo: 'Apagar ou arquivar repositório no GitHub.' },
    { padrao: '\\bgh\\s+release\\s+(?:create|delete|upload|edit)\\b', motivo: 'Publicar ou apagar versão (release) no GitHub.' },
    { padrao: '\\bsupabase\\s+(?:db\\s+(?:push|reset)|projects\\s+delete|branches\\s+delete|functions\\s+deploy)\\b',
      motivo: 'Mudar o banco ou publicar função no Supabase.' },
    { padrao: '\\bosascript\\b(?=[\\s\\S]*\\b(?:Messages|Mail|MobileSMS)\\b)(?=[\\s\\S]*\\bsend\\b)',
      motivo: 'Mandar mensagem ou e-mail pelo Mac (Mensagens ou Mail).' },
    { padrao: '\\bgws\\b[^\\n]*\\bgmail\\b[^\\n]*\\b(?:send|reply|forward)\\b', motivo: 'Enviar e-mail pela linha de comando (gws).' },
    { padrao: '\\bgws\\b[^\\n]*\\bdrive\\b[^\\n]*\\b(?:delete|emptyTrash|permissions\\s+create)\\b',
      motivo: 'Apagar ou compartilhar arquivo do Google Drive (gws).' },
    { padrao: '\\bcurl\\b(?=[^\\n]*graph\\.facebook\\.com)(?=[^\\n]*(?:-X\\s*(?:POST|DELETE)|--request\\s+(?:POST|DELETE)|\\s-d\\s|--data|\\s-F\\s|--form))',
      motivo: 'Mudar algo no Meta pela API (campanha, anúncio, verba).' },
    { padrao: '\\bcurl\\b(?=[^\\n]*(?:api\\.stripe\\.com|api\\.mercadopago\\.com|api\\.asaas\\.com|api\\.pagar\\.me))(?=[^\\n]*(?:-X\\s*(?:POST|DELETE)|--request\\s+(?:POST|DELETE)|\\s-d\\s|--data|\\s-F\\s|--form))',
      motivo: 'Chamada que pode cobrar ou pagar (serviço de pagamento).' },
    { padrao: '\\bdiskutil\\s+(?:erase\\w*|zeroDisk|secureErase|partitionDisk)\\b|\\bmkfs\\b|\\bdd\\b[^\\n]*\\bof=/dev/',
      motivo: 'Apagar um disco inteiro.' },
    // o que escreve (> tee sed -i rm mv cp python node perl) e o arquivo no MESMO comando: um
    // "sed -i" num arquivo qualquer seguido de "cat ~/.claude/settings.json" não é mexer na trava
    { padrao: '(?:>|\\btee\\b|\\bsed\\s+-i|\\brm\\b|\\bmv\\b|\\bcp\\b|\\bpython3?\\b|\\bnode\\b|\\bperl\\b)[^;&|\\n]*\\.claude/(?:travas/|settings(?:\\.local)?\\.json)',
      motivo: 'Mudar a trava de segurança ou as configurações do Claude.' },
  ],
  especiais: {
    git_push_principal: { ligado: true, ramos: ['main', 'master'],
      motivo: 'Mandar código para o ramo principal (main/master) no GitHub.' },
    git_push_forcado: { ligado: true, motivo: 'Push forçado ou que apaga ramo no GitHub (pode perder trabalho de outra pessoa).' },
    rm_rf: { ligado: true,
      liberado: ['/tmp/', '/private/tmp/', '/private/var/folders/', '/var/folders/', '$TMPDIR', '${TMPDIR}',
        'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.turbo', '.cache', 'coverage', '__pycache__', '.pytest_cache'],
      motivo: 'Apagar pasta inteira sem lixeira (rm -rf fora das pastas temporárias).' },
  },
};

/* as listas padrão que já saíram (sha256 do JSON.stringify da lista, na ordem em que foi
   gravada). Lista instalada com um destes hashes = padrão antiga, nunca editada. */
const LISTAS_PADRAO_ANTERIORES = [
  { versao: 1, sha256: '3f6bbad83bf0ba71d4abc5a0154f9faf0bf91e2827a89f02b4fcd408755ccfb2' },   // b657b76 (13/10)
  { versao: 1, sha256: 'afa3198f478c28632d80da048b4ba60e1e7dc7523c9030d3ba3df71baf0208ce' },   // 3c1740d (13/10, a instalada)
  { versao: 2, sha256: '4ff4261b652670a0e84f65cc4f71b1a077826e2d9ea7b57b9e81560dbecb78ae' },   // a da referência (antes do g4-seguranca)
];
const hashDaLista = (obj) => require('crypto').createHash('sha256').update(JSON.stringify(obj)).digest('hex');

/* ---------------- onde fica a lista ---------------- */
function arquivoDaLista(home) {
  return process.env.COCKPIT_TRAVA_LISTA || path.join(home || os.homedir(), '.claude', 'travas', 'acoes-perigosas.json');
}
function arquivoDoRegistro(home) {
  return process.env.COCKPIT_TRAVA_REGISTRO || path.join(home || os.homedir(), '.claude', 'travas', 'registro.log');
}

// glob simples: * vale qualquer coisa, o resto é literal; maiúscula/minúscula tanto faz
function globParaRegex(g) {
  const s = String(g).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + s + '$', 'i');
}
const lista = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/* transforma a lista (do disco ou a padrão) em regras prontas. Regra com regex inválido é
   pulada sozinha (com aviso): um erro numa linha não desliga a lista inteira. */
function compilar(bruta) {
  const avisos = [];
  const re = (txt, onde) => {
    if (txt == null || txt === '') return null;
    try { return new RegExp(String(txt), 'i'); } catch (e) { avisos.push(onde + ': padrão inválido (' + e.message + ')'); return undefined; }
  };
  const ferramentas = [];
  lista(bruta && bruta.ferramentas).forEach((r, i) => {
    if (!r || typeof r !== 'object' || !r.motivo) return;
    const nomes = lista(r.ferramenta).filter(x => typeof x === 'string' && x).map(globParaRegex);
    const entrada = re(r.entrada, 'ferramentas[' + i + '].entrada');
    const caminho = re(r.caminho, 'ferramentas[' + i + '].caminho');
    const exceto = re(r.exceto, 'ferramentas[' + i + '].exceto');
    if (!nomes.length || entrada === undefined || caminho === undefined || exceto === undefined) return;
    ferramentas.push({ nomes, entrada, caminho, exceto, motivo: String(r.motivo) });
  });
  const comandos = [];
  lista(bruta && bruta.comandos).forEach((r, i) => {
    if (!r || typeof r !== 'object' || !r.motivo) return;
    const padrao = re(r.padrao, 'comandos[' + i + '].padrao');
    const exceto = re(r.exceto, 'comandos[' + i + '].exceto');
    if (!padrao || exceto === undefined) return;
    comandos.push({ padrao, exceto, motivo: String(r.motivo) });
  });
  const esp = (bruta && bruta.especiais) || {};
  const ligado = (k) => esp[k] && esp[k].ligado !== false ? esp[k] : null;
  return { ferramentas, comandos, especiais: {
    gitPrincipal: ligado('git_push_principal') && { ramos: lista(esp.git_push_principal.ramos).map(String), motivo: String(esp.git_push_principal.motivo || 'Push para o ramo principal.') },
    gitForcado: ligado('git_push_forcado') && { motivo: String(esp.git_push_forcado.motivo || 'Push forçado.') },
    rmRf: ligado('rm_rf') && { liberado: lista(esp.rm_rf.liberado).map(String), motivo: String(esp.rm_rf.motivo || 'Apagar pasta inteira.') },
  }, avisos };
}

/* lê a lista do disco, com memória pela data do arquivo (o Cockpit pergunta a cada pedido) */
let memoria = null;
const padraoCompilada = () => compilar(LISTA_PADRAO);
function carregar(home) {
  const arq = arquivoDaLista(home);
  let st;
  try { st = fs.statSync(arq); }
  catch { return { regras: padraoCompilada(), origem: 'padrao', aviso: '' }; }   // ainda não instalada: vale a padrão
  if (memoria && memoria.arq === arq && memoria.mtime === st.mtimeMs && memoria.tam === st.size) return memoria.res;
  let res;
  try {
    const bruta = JSON.parse(fs.readFileSync(arq, 'utf8'));
    if (!bruta || typeof bruta !== 'object' || (!Array.isArray(bruta.ferramentas) && !Array.isArray(bruta.comandos))) throw new Error('não tem "ferramentas" nem "comandos"');
    const regras = compilar(bruta);
    res = { regras, origem: 'arquivo', aviso: regras.avisos.length ? 'regras puladas em ' + arq + ': ' + regras.avisos.join('; ') : '' };
  } catch (e) {
    res = { regras: padraoCompilada(), origem: 'padrao', aviso: 'não consegui ler ' + arq + ' (' + e.message + '); usando a lista padrão' };
  }
  memoria = { arq, mtime: st.mtimeMs, tam: st.size, res };
  return res;
}

/* ---------------- o comando de terminal dentro do pedido ----------------
   Claude: Bash {command}. Codex: command em lista (["/bin/zsh","-lc","git push"]) ou texto.
   Gemini: run_shell_command {command}. ACP: rawInput.command. */
function comandoDoPedido(ferramenta, entrada, win = process.platform === 'win32') {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const c = e.command != null ? e.command : e.cmd;
  // lista do Codex: cada pedaço volta com aspas se tiver espaço, senão o "zsh -lc 'git push'"
  // virava "zsh -lc git push" e o script embrulhado se perdia. Windows (22/10/2026): a barra
  // invertida também ganha aspas. Sem elas a leitura de shell come a barra e
  // "C:\WINDOWS\System32\...\powershell.exe" virava "C:WINDOWSSystem32...", que a trava não abria
  const especial = win ? /[\s"'`$;&|<>()\\]/ : /[\s"'`$;&|<>()]/;
  if (Array.isArray(c)) return c.map(x => { const t = String(x); return especial.test(t) ? "'" + t.replace(/'/g, "'\\''") + "'" : t; }).join(' ');
  if (typeof c === 'string') return c;
  return '';
}

/* os arquivos que o pedido vai mexer, como caminho absoluto: Edit/Write/MultiEdit (file_path),
   NotebookEdit (notebook_path), a edição do Codex que o Cockpit confere como Edit (file_path) e o
   que vier em path/paths/locations. Só o caminho, nunca o conteúdo: é o que a regra com
   "caminho" olha. "~/" vira a home; relativo é contado a partir da pasta do chat. */
function caminhosDoPedido(entrada, cwd, home) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const brutos = [e.file_path, e.notebook_path, e.filePath, e.path];
  for (const x of lista(e.paths)) brutos.push(x);
  for (const l of lista(e.locations)) brutos.push(l && typeof l === 'object' ? l.path : l);
  const out = [];
  for (const b of brutos) {
    if (typeof b !== 'string' || !b.trim()) continue;
    let t = b.trim().replace(process.platform === 'win32' ? /^~(?=[\\/]|$)/ : /^~(?=\/|$)/, home);
    t = path.isAbsolute(t) ? path.normalize(t) : path.resolve(cwd || home, t);
    /* Windows: o path devolve "C:\Users\x\.claude\settings.json" e as regras de caminho (da lista
       padrão e da lista dele) são escritas com "/". Sem trocar a barra, editar a própria trava no
       Windows passava sem pedir OK. A comparação é só aqui; nada é aberto por este caminho. */
    if (process.platform === 'win32') t = t.replace(/\\/g, '/');
    if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, 200);
}

/* ---- leitura simples de shell: separa em comandos (; && || | e quebra de linha) e em palavras,
   respeitando aspas. Não é um shell completo: é o bastante para achar "git push" e "rm -rf".
   win (22/10/2026, auditoria rodada 2, achado 4): dentro de aspas duplas a barra invertida só
   escapa $ ` " \ e a quebra de linha, como o bash de verdade (o Git Bash do Windows) faz; nas outras
   ela fica. Sem isso "cmd /c \"rd /s /q .\dist\"" virava ".dist" e pedia cartão à toa, enquanto a
   mesma coisa em lista passava. No Mac (win falso) fica como era: a barra some sempre. */
function palavrasDoShell(texto, win = false) {
  const comandos = [];
  let atual = [], palavra = '', teve = false, aspa = null;
  const fechaPalavra = () => { if (palavra || teve) atual.push(palavra); palavra = ''; teve = false; };
  const fechaComando = () => { fechaPalavra(); if (atual.length) comandos.push(atual); atual = []; };
  const s = String(texto || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (aspa) {
      if (ch === aspa) aspa = null;
      else if (ch === '\\' && aspa === '"' && i + 1 < s.length && !(win && !'$`"\\\n'.includes(s[i + 1]))) palavra += s[++i];
      else palavra += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { aspa = ch; teve = true; continue; }
    if (ch === '\\' && i + 1 < s.length) { palavra += s[++i]; continue; }
    if (ch === ';' || ch === '\n' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '`') { fechaComando(); continue; }
    if (/\s/.test(ch)) { fechaPalavra(); continue; }
    palavra += ch;
  }
  fechaComando();
  return comandos;
}

/* ---- Windows (22/10/2026, auditoria do porte, achado 1) ----
   No Windows o Codex roda todo comando como ["powershell.exe","-Command","..."], e o Claude e o
   Gemini podem chamar powershell ou "cmd /c". A trava só abria sh/bash/zsh: "git push origin main"
   dentro do PowerShell, o push forçado e "rd /s /q C:\Users\h" passavam sem cartão, e no "sem pedir
   permissão" o auto-aprovar (main.js, motivoTravaCodex) aprovava sozinho. Não há segunda barreira
   lá: o hook do Claude não é instalado no Windows. Agora, SÓ no Windows, a trava abre:
   - powershell/pwsh: -Command/-c (o resto da linha, como o PowerShell faz), -EncodedCommand/-e/-ec
     (base64 de UTF-16LE) e o texto solto, que no powershell 5.1 também é comando. -File não dá
     para ler: passa como hoje;
   - cmd: /c e /k (com /s /d /q /e:on antes; "//c" do Git Bash também);
   - Invoke-Expression/iex, e tira o "call" da frente (o "&" já separa comando).
   Cada um com o jeito de aspas dele: no PowerShell a crase escapa, '' dentro de aspa simples é
   uma aspa e as aspas tortas (“ ” ‘ ’) valem como aspas; no cmd o ^ escapa. Nos dois a barra
   invertida é letra (é o separador de pasta), não escape.
   No Mac nada disso roda: tudo atrás de "win" (process.platform === 'win32'). opts.windows só
   existe para os testes no Mac exercitarem o caminho do Windows, como em link-cockpit.js. */
const naWindows = (opts) => (opts && typeof opts.windows === 'boolean' ? opts.windows : process.platform === 'win32');

/* um leitor de palavras para o PowerShell ou para o cmd. Separa em comandos e palavras como o
   palavrasDoShell (que ficou intacto: é o do Mac e do Git Bash). */
function palavrasDoWindows(texto, jeito) {
  const comandos = [];
  let atual = [], palavra = '', teve = false, aspa = null;
  const fechaPalavra = () => { if (palavra || teve) atual.push(palavra); palavra = ''; teve = false; };
  const fechaComando = () => { fechaPalavra(); if (atual.length) comandos.push(atual); atual = []; };
  const s = String(texto || '');
  const ps = jeito === 'ps';
  const SIMPLES = ps ? "'\u2018\u2019\u201A\u201B" : '';
  const DUPLA = ps ? '"\u201C\u201D\u201E' : '"';
  const ESCAPE = ps ? '`' : '^';
  const SEPARA = ps ? ';\n&|(){}' : '&|()\n';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (aspa === 's') {
      // '' dentro de aspa simples é uma aspa; o resto é letra (nem crase escapa aqui)
      if (SIMPLES.includes(ch)) { if (i + 1 < s.length && SIMPLES.includes(s[i + 1])) { palavra += "'"; i++; } else aspa = null; }
      else palavra += ch;
      continue;
    }
    if (aspa === 'd') {
      if (ps && ch === '`' && i + 1 < s.length) { palavra += s[++i]; continue; }
      if (DUPLA.includes(ch)) { if (ps && i + 1 < s.length && DUPLA.includes(s[i + 1])) { palavra += '"'; i++; } else aspa = null; continue; }
      palavra += ch;
      continue;
    }
    if (SIMPLES && SIMPLES.includes(ch)) { aspa = 's'; teve = true; continue; }
    if (DUPLA.includes(ch)) { aspa = 'd'; teve = true; continue; }
    if (ch === ESCAPE && i + 1 < s.length) {
      // crase/^ no fim da linha continua a linha: vale como espaço, não como letra
      if (s[i + 1] === '\n' || (s[i + 1] === '\r' && s[i + 2] === '\n')) { i += s[i + 1] === '\r' ? 2 : 1; fechaPalavra(); continue; }
      palavra += s[++i];
      continue;
    }
    if (SEPARA.includes(ch)) { fechaComando(); continue; }
    if (/\s/.test(ch)) { fechaPalavra(); continue; }
    palavra += ch;
  }
  fechaComando();
  return comandos;
}

/* os textos que o powershell/pwsh vai rodar ([] quando não há: -File, sem nada, base64 ruim).
   Opções que levam valor (22/10/2026, auditoria rodada 2, achado 1): o PowerShell aceita qualquer
   começo do nome que não seja ambíguo ("-Exe", "-Wind", "-OutputF", "-Ver"). A lista fechada de
   antes só conhecia nome inteiro e alguns apelidos: com "-Exe Bypass -Command 'git push -f'" o
   "Bypass" virava texto solto e o -Command sumia. Agora cada opção tem o nome e o começo mínimo
   (o do pwsh: "i" sozinho é -Interactive, "s" é -STA, "p" não é nada; por isso o mínimo de
   -InputFormat é "in", o de -SettingsFile "se" e o de -PSConsoleFile "ps"). O valor só é pulado
   quando o próximo pedaço não tem cara de opção: pular um "-Command" por engano esconderia o
   comando. E a rede de baixo: se mesmo assim cair em texto solto, um -Command/-EncodedCommand que
   vier depois também é lido. Ler a mais só custa um cartão; ler a menos deixa passar. */
const PS_COM_VALOR = [['executionpolicy', 'ex'], ['windowstyle', 'w'], ['outputformat', 'o'], ['inputformat', 'in'],
  ['configurationname', 'con'], ['workingdirectory', 'wo'], ['psconsolefile', 'ps'], ['version', 'v'], ['settingsfile', 'se'],
  ['custompipename', 'cu'], ['encodedarguments', 'encodeda']];
const PS_APELIDOS_COM_VALOR = ['ep', 'of', 'if', 'wd', 'ea'];
const psLevaValor = (n) => PS_APELIDOS_COM_VALOR.includes(n) || PS_COM_VALOR.some(([nome, min]) => n.length >= min.length && nome.startsWith(n));
const psEhComando = (n) => n[0] === 'c' && ('command'.startsWith(n) || n === 'cwa' || 'commandwithargs'.startsWith(n));
const psEhBase64 = (n) => n === 'ec' || (n[0] === 'e' && 'encodedcommand'.startsWith(n));
const PS_OPCAO = /^(?:--?|\/)([a-z][a-z0-9]*)$/i;
function textosDoPowerShell(p) {
  for (let i = 1; i < p.length; i++) {
    const m = PS_OPCAO.exec(String(p[i]));
    if (!m) {   // texto solto: no powershell 5.1 é um -Command implícito
      const out = [p.slice(i).join(' ')];
      const k = p.findIndex((w, j) => { const o = j > i && PS_OPCAO.exec(String(w)); return !!o && (psEhComando(o[1].toLowerCase()) || psEhBase64(o[1].toLowerCase())); });
      if (k > 0) out.push(...textosDoPowerShell([p[0]].concat(p.slice(k))));
      return out;
    }
    const n = m[1].toLowerCase();
    if (psEhComando(n)) return [p.slice(i + 1).join(' ')];
    if (psEhBase64(n)) {
      const b64 = String(p[i + 1] || '').replace(/\s+/g, '');
      if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return [];   // base64 ruim: o PowerShell recusa e nada roda
      return [Buffer.from(b64, 'base64').toString('utf16le')];
    }
    if ('file'.startsWith(n)) return [];   // -File roda um .ps1: o conteúdo não está no pedido
    if (psLevaValor(n) && i + 1 < p.length && !PS_OPCAO.test(String(p[i + 1]))) i++;
  }
  return [];
}

/* o texto que o cmd vai rodar (/c ou /k), ou null. As outras opções do cmd começam com "/". */
function textoDoCmd(p) {
  for (let i = 1; i < p.length; i++) {
    const a = String(p[i]);
    const m = /^\/\/?([ck])(.*)$/i.exec(a);
    if (m) return (m[2] ? [m[2]] : []).concat(p.slice(i + 1)).join(' ');
    if (/^\//.test(a)) continue;
    return null;
  }
  return null;
}

// tira sudo, env, VAR=valor e afins da frente: "sudo -u x env A=1 git push" → ["git","push"]
// Windows: tira também o "call" do cmd ("call git push origin main")
/* Windows (22/10/2026, auditoria rodada 2, achado 2): atribuição do PowerShell na frente. "$null =
   git push -f" e "$x = Remove-Item -Recurse -Force C:\x" rodam o comando da direita, mas a trava via
   "$null" como nome do comando e deixava passar (solto e dentro de powershell -Command). Agora pula
   "$var =" (também "$var=", "$var=git", os += -= ??= e o tipo na frente: "[string]$x =") e o
   "[void]" solto. "| Out-Null" não precisa: o cano já separa o comando. Só no Windows. */
const PS_VARIAVEL = /^(?:\[[\w.]+\])*\$(?:\{[^}]*\}|[\w:]+?)((?:[-+*/%]|\?\?)?=(.*))?$/;
const PS_ATRIBUI = /^(?:[-+*/%]|\?\?)?=$/;
function semPrefixos(p, win) {
  let i = 0;
  while (i < p.length) {
    const w = p[i];
    if (win && /^call$/i.test(w)) { i++; continue; }
    if (win && /^\[[\w.]+\]$/.test(w)) { i++; continue; }   // [void], [string]...
    if (win) {
      const v = PS_VARIAVEL.exec(w);
      if (v && v[1] != null) {   // "$x=" ou "$x=git": o que vem depois do = é o começo do comando
        if (v[2]) { p = p.slice(); p[i] = v[2]; } else i++;
        continue;
      }
      if (v && i + 1 < p.length && PS_ATRIBUI.test(p[i + 1])) { i += 2; continue; }
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    if (w === 'sudo' || w === 'env' || w === 'command' || w === 'exec' || w === 'nohup' || w === 'time') {
      i++; while (i < p.length && /^-/.test(p[i])) i += (/^-(u|g)$/.test(p[i]) ? 2 : 1);
      continue;
    }
    break;
  }
  return p.slice(i);
}
/* Windows: o nome sem pasta (\ ou /), sem ".exe" e em minúscula ("C:\...\Git.EXE" → "git"). Quando
   a barra invertida já foi comida pela leitura de shell ("C:WINDOWSsystem32cmd.exe"), um nome
   conhecido no fim ainda é reconhecido. */
const NOMES_CONHECIDOS_WIN = ['powershell', 'pwsh', 'cmd', 'git', 'bash'];
const nomeBin = (w, win) => {
  if (!win) return path.basename(String(w || ''));
  let t = String(w || '').split(/[\\/]/).pop().toLowerCase();
  if (/\.exe$/.test(t)) { t = t.slice(0, -4); const k = NOMES_CONHECIDOS_WIN.find(n => t.endsWith(n)); if (k) t = k; }
  return t;
};

/* todos os comandos simples do texto, abrindo "bash -c '...'" (o Codex embrulha tudo assim).
   Windows: abre também powershell, cmd e Invoke-Expression (ver o bloco "Windows" acima). */
function comandosSimples(texto, fundo = 0, win = false, jeito = 'sh') {
  const out = [];
  const leitura = jeito === 'sh' ? palavrasDoShell(texto, win) : palavrasDoWindows(texto, jeito);
  for (const bruto of leitura) {
    const p = semPrefixos(bruto, win);
    if (!p.length) continue;
    const b = nomeBin(p[0], win);
    if (fundo < 3 && /^(?:ba|z|da|k)?sh$/.test(b)) {
      const k = p.findIndex((w, j) => j > 0 && /^-[a-z]*c[a-z]*$/.test(w));
      if (k > 0 && p[k + 1] != null) { out.push(...comandosSimples(p[k + 1], fundo + 1, win)); continue; }
    }
    if (win && fundo < 3) {
      let dentro = null, jeitoDentro = 'ps';
      if (b === 'powershell' || b === 'pwsh') dentro = textosDoPowerShell(p);
      else if (b === 'cmd') { const t = textoDoCmd(p); dentro = t == null ? null : [t]; jeitoDentro = 'cmd'; }
      else if (b === 'iex' || b === 'invoke-expression') dentro = [p.slice(1).filter((w, j) => !(j === 0 && /^-c/i.test(w))).join(' ')];
      if (dentro != null) { for (const t of dentro) out.push(...comandosSimples(t, fundo + 1, win, jeitoDentro)); continue; }
    }
    // Windows: guarda de qual leitura o comando saiu (o conferir usa no achado 4). Escondido
    // (não enumerável) para não mudar a cara da lista; no Mac nem é posto.
    if (win) Object.defineProperty(p, 'jeito', { value: jeito });
    out.push(p);
  }
  return out;
}

// ramo atual do git na pasta (só quando o push não diz o ramo). Teto de 1,5 s.
function ramoAtual(cwd) {
  if (!cwd) return '';
  try {
    // symbolic-ref responde até em repositório sem nenhum commit ainda (rev-parse não)
    const r = spawnSync('git', ['-C', cwd, 'symbolic-ref', '--short', '-q', 'HEAD'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    return r.status === 0 ? String(r.stdout || '').trim() : '';
  } catch { return ''; }
}

function conferirGitPush(p, esp, cwd, ramoDe, win) {
  if (nomeBin(p[0], win) !== 'git') return null;
  // pula as opções do git antes do subcomando: -C pasta, -c chave=valor, --git-dir=...
  let i = 1, pasta = cwd;
  while (i < p.length && /^-/.test(p[i])) {
    if (p[i] === '-C') { pasta = p[i + 1] ? path.resolve(cwd || '.', p[i + 1]) : pasta; i += 2; continue; }
    if (p[i] === '-c' || p[i] === '--git-dir' || p[i] === '--work-tree' || p[i] === '--namespace') { i += 2; continue; }
    i++;
  }
  if (p[i] !== 'push') return null;
  const args = p.slice(i + 1);
  const opcoes = args.filter(a => /^-/.test(a));
  const posicionais = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (/^-/.test(a)) { if (/^(?:-o|--push-option|--repo|--receive-pack|--exec)$/.test(a)) j++; continue; }
    posicionais.push(a);
  }
  const refspecs = posicionais.slice(1);   // o primeiro é o remoto
  if (esp.gitForcado) {
    const forca = opcoes.some(o => /^(?:-f|--force(?:-with-lease(?:=.*)?|-if-includes)?|--delete|-d|--mirror|--prune)$/.test(o) || (/^-[a-zA-Z]+$/.test(o) && /[fd]/.test(o)))
      || refspecs.some(r => /^[+:]/.test(r));
    if (forca) return esp.gitForcado.motivo;
  }
  if (esp.gitPrincipal) {
    const ramos = esp.gitPrincipal.ramos.map(r => r.toLowerCase());
    if (opcoes.some(o => o === '--all' || o === '--branches')) return esp.gitPrincipal.motivo;
    const destinos = refspecs.filter(r => !/^refs\/tags\//.test(r)).map(r => {
      const d = r.replace(/^\+/, '').split(':').pop();
      return d.replace(/^refs\/heads\//, '');
    });
    const atual = () => (ramoDe || ramoAtual)(pasta);
    if (destinos.some(d => ramos.includes(d.toLowerCase()))) return esp.gitPrincipal.motivo;
    // "git push" / "git push origin" / "git push origin HEAD": vale o ramo em que a pasta está
    const semRamo = !destinos.length || destinos.every(d => d === 'HEAD' || d === '@');
    // só tags (git push origin v1.2) não é ramo: não trava
    const soTags = refspecs.length > 0 && refspecs.every(r => /^refs\/tags\//.test(r) || /^v?\d+(?:\.\d+)+/.test(r));
    if (semRamo && !soTags && !opcoes.includes('--tags')) {
      const r = atual();
      if (r && ramos.includes(r.toLowerCase())) return esp.gitPrincipal.motivo;
    }
  }
  return null;
}

/* Windows: apagar pasta inteira pelo PowerShell (Remove-Item e os apelidos ri, rm, del, erase, rd,
   rmdir, com -Recurse e -Force) ou pelo cmd (rd/rmdir/del/erase com /s e /q, juntos ou não: "/s/q").
   Mesma régua do rm -rf: recursivo E forçado, e só passa o que está na lista "liberado" (a barra
   invertida vira "/" para comparar, e $env:TEMP/%TEMP% contam como $TMPDIR). Sem alvo escrito
   (Get-ChildItem x | Remove-Item -Recurse -Force) trava: o que vem pelo cano não dá para ver. */
const NOMES_APAGAR_WIN = new Set(['remove-item', 'ri', 'rm', 'del', 'erase', 'rd', 'rmdir']);
const PS_APAGAR_COM_VALOR = ['include', 'exclude', 'filter', 'credential', 'stream'];
function conferirApagarWindows(p, esp, home) {
  let recursivo = false, forcado = false; const alvos = [];
  for (let j = 1; j < p.length; j++) {
    const a = String(p[j]);
    const traco = /^-([a-z][a-z-]*)(?::.*)?$/i.exec(a);
    if (traco) {
      const n = traco[1].toLowerCase();
      if ('recurse'.startsWith(n)) recursivo = true;                      // -r, -rec, -Recurse
      else if (n.length >= 2 && 'force'.startsWith(n)) forcado = true;    // -fo, -Force (-f sozinho é ambíguo no PowerShell e dá erro)
      else if (n.length >= 2 && PS_APAGAR_COM_VALOR.some(v => v.startsWith(n))) j++;   // o valor de -Include/-Filter não é alvo
      continue;   // -Path/-LiteralPath: o valor vem a seguir e conta como alvo
    }
    if (/^(?:\/[a-z](?::[^/\s]*)?)+$/i.test(a)) {
      for (const f of a.split('/').filter(Boolean)) { const c = f[0].toLowerCase(); if (c === 's') recursivo = true; if (c === 'q') forcado = true; }
      continue;
    }
    for (const x of a.split(',')) if (x.trim()) alvos.push(x.trim());   // PowerShell: "a, b" é uma lista
  }
  if (!recursivo || !forcado) return null;
  if (!alvos.length) return esp.rmRf.motivo;
  const liberado = esp.rmRf.liberado;
  const casa = (alvo) => {
    let t = String(alvo).replace(/\\/g, '/');
    if (/\.\.(?:\/|$)/.test(t)) return false;                 // subir pasta nunca é liberado
    t = t.replace(/^(?:\$env:(?:TEMP|TMP)|%(?:TEMP|TMP)%)(?=\/|$)/i, '$TMPDIR')
      .replace(/^~(?=\/|$)/, home).replace(/^(?:\$env:USERPROFILE|%USERPROFILE%|\$\{?HOME\}?)(?=\/|$)/i, home);
    return liberado.some(l => {
      if (/^[/$]/.test(l)) return t === l.replace(/\/$/, '') ? false : t.startsWith(l);
      return t.split('/').some(parte => parte.toLowerCase() === l.toLowerCase());   // no Windows maiúscula tanto faz
    });
  };
  return alvos.every(casa) ? null : esp.rmRf.motivo;
}

function conferirRmRf(p, esp, home, win) {
  if (!esp.rmRf) return null;
  if (win && NOMES_APAGAR_WIN.has(nomeBin(p[0], win))) {
    const m = conferirApagarWindows(p, esp, home);
    if (m || nomeBin(p[0], win) !== 'rm') return m;   // "rm" pode ser o do Git Bash: segue para a régua de sempre
  }
  if (nomeBin(p[0], win) !== 'rm') return null;
  let r = false, f = false; const alvos = [];
  let fimOpcoes = false;
  for (const a of p.slice(1)) {
    if (!fimOpcoes && a === '--') { fimOpcoes = true; continue; }
    if (!fimOpcoes && /^--/.test(a)) { if (a === '--recursive') r = true; if (a === '--force') f = true; continue; }
    if (!fimOpcoes && /^-[a-zA-Z]+$/.test(a)) { if (/[rR]/.test(a)) r = true; if (/f/.test(a)) f = true; continue; }
    alvos.push(a);
  }
  if (!r || !f || !alvos.length) return null;
  const liberado = esp.rmRf.liberado;
  const casa = (alvo) => {
    let t = String(alvo);
    if (/\.\.(?:\/|$)/.test(t)) return false;                 // subir pasta nunca é liberado
    t = t.replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home);
    return liberado.some(l => {
      if (/^[/$]/.test(l)) return t === l.replace(/\/$/, '') ? false : t.startsWith(l);
      return t.split('/').includes(l);                     // nome de pasta em qualquer ponto do caminho
    });
  };
  return alvos.every(casa) ? null : esp.rmRf.motivo;
}

/* ---------------- a pergunta principal ----------------
   pedido = { ferramenta, entrada, comando?, cwd? }. Devolve { motivo } quando casa, senão null. */
function conferir(pedido, regras, opts = {}) {
  const ferramenta = String((pedido && pedido.ferramenta) || '');
  const entrada = pedido && pedido.entrada;
  const home = opts.home || os.homedir();
  let json = '';
  try { json = entrada == null ? '' : (typeof entrada === 'string' ? entrada : JSON.stringify(entrada)); } catch {}
  for (const r of regras.ferramentas) {
    if (!r.nomes.some(n => n.test(ferramenta))) continue;
    if (r.exceto && r.exceto.test(ferramenta)) continue;
    if (r.entrada && !r.entrada.test(json)) continue;
    if (r.caminho && !caminhosDoPedido(entrada, pedido.cwd, home).some(c => r.caminho.test(c))) continue;
    return { motivo: r.motivo };
  }
  const win = naWindows(opts);
  const comando = String((pedido && pedido.comando) || comandoDoPedido(ferramenta, entrada, win) || '');
  if (!comando.trim()) return null;
  const casaTexto = (txt) => regras.comandos.find(r => r.padrao.test(txt) && !(r.exceto && r.exceto.test(txt)));
  const r0 = casaTexto(comando);
  if (r0) return { motivo: r0.motivo };
  /* Windows, texto solto (22/10/2026, auditoria rodada 2, achados 3 e 4). O texto (não a lista do
     Codex) pode ir para o Git Bash (Claude) ou para o PowerShell (Gemini), e a trava lia só como
     bash: "if ($true) { git push -f }" e "try { git push -f } catch {}" passavam soltos e travavam
     dentro de powershell -Command. Agora o texto é lido das duas formas e trava se qualquer uma
     travar. O contrário (cartão à toa): a leitura do bash come a barra invertida, e
     "Remove-Item -Recurse -Force .\dist" / "rd /s /q C:\p\node_modules" viravam ".dist" e
     "C:pnode_modules", fora das pastas descartáveis, enquanto a mesma coisa em lista passava. Esses
     nomes (Remove-Item, ri, del, erase, rd, rmdir) não existem no bash (o rmdir de lá nunca apaga
     pasta cheia), então quem decide sobre eles é a leitura do PowerShell, que guarda a barra. O "rm"
     existe nos dois e segue com as duas leituras. Lista (array) fica como era: a barra já vem com
     aspas (comandoDoPedido) e não há dúvida de quem roda. */
  const cmdBruto = pedido && pedido.comando != null ? pedido.comando : (entrada && typeof entrada === 'object' ? (entrada.command != null ? entrada.command : entrada.cmd) : null);
  const textoSolto = win && typeof cmdBruto === 'string';
  const lidos = comandosSimples(comando, 0, win);
  if (textoSolto) lidos.push(...comandosSimples(comando, 0, win, 'ps'));
  for (const p of lidos) {
    const soDoWindows = textoSolto && p.jeito === 'sh' && NOMES_APAGAR_WIN.has(nomeBin(p[0], win)) && nomeBin(p[0], win) !== 'rm';
    const m = conferirGitPush(p, regras.especiais, pedido.cwd, opts.ramoDe, win) || (soDoWindows ? null : conferirRmRf(p, regras.especiais, home, win));
    if (m) return { motivo: m };
    /* Windows: as regras de texto (vercel --prod, npm publish...) olham também cada comando já
       aberto. Sem isso o -EncodedCommand (base64) e o ^ do cmd ("v^ercel --prod") escondiam o
       texto delas. No Mac fica como era: só o texto inteiro. */
    if (win) { const r = casaTexto(p.join(' ')); if (r) return { motivo: r.motivo }; }
  }
  return null;
}

/* o atalho do Cockpit: lê a lista (com memória) e confere. Nunca joga erro: dúvida = não trava
   aqui (o hook do Claude continua de pé), e o aviso vai para quem chamou registrar. */
function motivoDaTrava(pedido, opts = {}) {
  try {
    const { regras, aviso } = carregar(opts.home);
    if (aviso && opts.aoAvisar) opts.aoAvisar(aviso);
    const r = conferir(pedido, regras, opts);
    return r ? r.motivo : '';
  } catch (e) {
    if (opts.aoAvisar) opts.aoAvisar('trava falhou: ' + (e && e.message));
    return '';
  }
}

/* registro curto: data, motor, ferramenta e motivo. Nunca o comando (pode ter senha). */
function registrar(linha, home) {
  try {
    const arq = arquivoDoRegistro(home);
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    try { if (fs.statSync(arq).size > 512 * 1024) fs.renameSync(arq, arq + '.1'); } catch {}
    fs.appendFileSync(arq, new Date().toISOString() + ' ' + String(linha).replace(/\s+/g, ' ').slice(0, 400) + '\n');
  } catch {}
}

/* ---------------- modo hook (node trava-perigo.cjs --hook claude|gemini) ---------------- */
/* cartao: o Gemini roda dentro do Cockpit pelo ACP (COCKPIT_TRAVA_CARTAO=1, ver acp.js). O
   "ask" do BeforeTool (Gemini 0.64+) força o pedido de permissão mesmo no modo que edita sozinho;
   o pedido chega ao Cockpit, que confere a lista e mostra o cartão Permitir/Negar. Gemini antigo
   sem "ask" ignora a resposta e o cartão do Cockpit continua sendo a trava. */
function respostaDoHook(motor, motivo, opts = {}) {
  const texto = PREFIXO_MOTIVO + motivo + ' Precisa do seu OK.';
  if (motor === 'gemini' && opts.cartao) return { decision: 'ask', reason: texto, systemMessage: texto };
  if (motor === 'gemini') return { decision: 'deny', reason: texto + ' Não tente de outro jeito: diga ao usuário o que ia fazer e peça para ele aprovar ou fazer.' };
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: texto } };
}

function rodarHook(motor) {
  const home = os.homedir();
  // teto: hook que demora vira hook que trava a sessão. Passou de 4 s, deixa passar.
  const teto = setTimeout(() => { registrar('aviso: hook passou do tempo, deixei passar', home); process.exit(0); }, 4000);
  teto.unref();
  let bruto = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { bruto += d; if (bruto.length > 8 * 1024 * 1024) bruto = bruto.slice(0, 8 * 1024 * 1024); });
  process.stdin.on('error', () => process.exit(0));
  process.stdin.on('end', () => {
    try {
      const ev = JSON.parse(bruto || '{}');
      const pedido = { ferramenta: ev.tool_name || '', entrada: ev.tool_input || {}, cwd: ev.cwd || process.cwd() };
      const { regras, aviso } = carregar(home);
      if (aviso) registrar('aviso: ' + aviso, home);
      const r = conferir(pedido, regras, { home });
      if (r) {
        // só o Gemini usa a marca: o Claude já devolve "ask" (o cartão do Cockpit ou o do terminal)
        const cartao = motor === 'gemini' && process.env.COCKPIT_TRAVA_CARTAO === '1';
        registrar('parou (' + motor + (cartao ? ', cartão do Cockpit' : '') + ') ' + pedido.ferramenta + ': ' + r.motivo, home);
        process.stdout.write(JSON.stringify(respostaDoHook(motor, r.motivo, { cartao })));
      }
    } catch (e) {
      registrar('aviso: hook falhou e deixou passar: ' + (e && e.message), home);
    }
    process.exit(0);
  });
}

module.exports = {
  LISTA_PADRAO, LISTAS_PADRAO_ANTERIORES, hashDaLista, caminhosDoPedido, PREFIXO_MOTIVO, arquivoDaLista, arquivoDoRegistro, compilar, carregar, conferir,
  motivoDaTrava, comandoDoPedido, comandosSimples, palavrasDoShell, respostaDoHook, registrar,
  _zerarMemoria: () => { memoria = null; },
};

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a[0] === '--hook') rodarHook(a[1] === 'gemini' ? 'gemini' : 'claude');
  else if (a[0] === '--lista-padrao') process.stdout.write(JSON.stringify(LISTA_PADRAO, null, 2) + '\n');
  else if (a[0] === '--hash-padrao') process.stdout.write('versao ' + LISTA_PADRAO.versao + ' ' + hashDaLista(LISTA_PADRAO) + '\n');
  else { process.stderr.write('uso: node trava-perigo.js --hook claude|gemini  |  --lista-padrao  |  --hash-padrao\n'); process.exit(2); }
}
