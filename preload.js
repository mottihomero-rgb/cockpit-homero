const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  // `origem` diz de onde veio a gravacao. So o fechar de aba feito por ele manda
  // { fechou: true }; sem isso o Mac nao deixa a gravacao diminuir a lista de abas.
  setConfig: (c, origem) => ipcRenderer.invoke('config:set', c, origem),
  home: () => ipcRenderer.invoke('sys:home'),
  pessoal: () => ipcRenderer.invoke('sys:pessoal'),

  pickFolder: (start) => ipcRenderer.invoke('dialog:pickFolder', start),
  listDir: (d) => ipcRenderer.invoke('fs:list', d),
  readFile: (f) => ipcRenderer.invoke('fs:read', f),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  abrirLink: (u) => ipcRenderer.invoke('shell:link', u),
  openUrl: (u) => ipcRenderer.invoke('shell:openUrl', u),

  paneStart: (o) => ipcRenderer.invoke('pane:start', o),
  paneSend: (o) => ipcRenderer.invoke('pane:send', o),
  paneRespond: (o) => ipcRenderer.invoke('pane:respond', o),
  // 26/09: janelinha de perguntas do Claude e o plano pronto do modo Plano
  panePerguntas: (o) => ipcRenderer.invoke('pane:perguntas', o),
  panePlano: (o) => ipcRenderer.invoke('pane:plano', o),
  // 26/09: tempo total de trabalho de uma conversa (lido do arquivo dela)
  sessionTempo: (o) => ipcRenderer.invoke('sessions:tempo', o),
  paneSettings: (o) => ipcRenderer.invoke('pane:settings', o),
  paneInterrupt: (o) => ipcRenderer.invoke('pane:interrupt', o),
  paneSteer: (o) => ipcRenderer.invoke('pane:steer', o),
  paneCompactar: (o) => ipcRenderer.invoke('pane:compactar', o),
  paneStop: (o) => ipcRenderer.invoke('pane:stop', o),
  approve: (o) => ipcRenderer.invoke('pane:approve', o),
  // so leitura: o celular usa isso pra saber se perdeu evento enquanto estava dormindo (R2-012)
  paneEstado: (o) => ipcRenderer.invoke('pane:estado', o),
  codexModels: () => ipcRenderer.invoke('codex:models'),
  catalogoEstado: () => ipcRenderer.invoke('catalogo:estado'),
  catalogoVisto: (ids) => ipcRenderer.invoke('catalogo:visto', ids),
  onCatalogoAtualizado: (cb) => ipcRenderer.on('catalogo:atualizado', (_e, estado) => cb(estado)),
  onSessaoRenomeada: (cb) => ipcRenderer.on('sessao:renomeada', (_e, d) => cb(d)),
  codexApiStatus: () => ipcRenderer.invoke('codex:api-status'),
  codexApiKey: (chave) => ipcRenderer.invoke('codex:api-key:set', chave),
  codexApiTest: () => ipcRenderer.invoke('codex:api-test'),
  codexApiConfig: (o) => ipcRenderer.invoke('codex:api-config:set', o),
  sessionsClaude: (r) => ipcRenderer.invoke('sessions:claude', r),
  sessionsCodex: (r) => ipcRenderer.invoke('sessions:codex', r),
  // leva 12: as conversas do motor ACP (o JSONL que o proprio Cockpit anota por sessao)
  sessionsCli: (engine) => ipcRenderer.invoke('sessions:cli', engine),
  sessionsAcp: () => ipcRenderer.invoke('sessions:acp'),
  acpConfig: (o) => ipcRenderer.invoke('acp:config', o),
  sessionHistory: (o) => ipcRenderer.invoke('sessions:history', o),
  sessionPassos: (o) => ipcRenderer.invoke('sessions:passos', o),       // o conteúdo dos comandos, só quando o grupo abre
  registroAnotar: (o) => ipcRenderer.invoke('registro:anotar', o),
  sessionTitulo: (o) => ipcRenderer.invoke('sessions:titulo', o),
  // a costura das conversas quando se troca de IA no meio (ligacoes.json)
  ligacoesLer: () => ipcRenderer.invoke('ligacoes:ler'),
  ligacoesGravar: (o) => ipcRenderer.invoke('ligacoes:gravar', o),
  // uma vez so: costura as conversas antigas que ja tinham sido partidas numa troca de IA
  ligacoesAntigas: () => ipcRenderer.invoke('ligacoes:antigas'),
  skills: (e) => ipcRenderer.invoke('skills:list', e),
  // prompts salvos com nome (~/.claude/cockpit-prompts.json): reaproveitar pedidos longos
  promptsLer: () => ipcRenderer.invoke('prompts:ler'),
  promptsSalvar: (l) => ipcRenderer.invoke('prompts:salvar', l),
  // lista de arquivos da pasta do painel, para o menu do "@" no campo de escrever
  buscarArquivos: (o) => ipcRenderer.invoke('fs:buscarArquivos', o),
  pickFiles: (k) => ipcRenderer.invoke('dialog:pickFiles', k),
  pickPhoto: () => ipcRenderer.invoke('user:pickPhoto'),
  anexoLer: (f) => ipcRenderer.invoke('anexo:ler', f),
  colados: () => ipcRenderer.invoke('clipboard:anexos'),
  // o Electron novo tirou o File.path; o caminho do arquivo arrastado ou colado vem por aqui
  caminhoDoArquivo: (f) => { try { return webUtils.getPathForFile(f) || ''; } catch { return ''; } },
  // imagem que a tela gerou (foto da webcam) vira arquivo em colados/
  imagemSalvar: (o) => ipcRenderer.invoke('imagem:salvar', o),
  // o texto que está DENTRO de uma imagem (OCR local, pela Vision da Apple)
  ocrLer: (o) => ipcRenderer.invoke('ocr:ler', o),
  // quadro branco: grava o PNG + o JSON da cena, e guarda/le o rascunho do desenho
  quadroSalvar: (o) => ipcRenderer.invoke('quadro:salvar', o),
  quadroRascunhoGravar: (o) => ipcRenderer.invoke('quadro:rascunhoGravar', o),
  quadroRascunhoLer: () => ipcRenderer.invoke('quadro:rascunhoLer'),
  // R2-025: confirma pro main.js se o pedido do Claude pra abrir o quadro realmente abriu na tela
  quadroAbriu: (ok) => ipcRenderer.invoke('quadro:abriuResultado', ok),
  // varias janelas (09/10): abrir uma nova (com abas prontas ou vazia), ler o estado inicial, fechar
  janelaNova: (o) => ipcRenderer.invoke('janela:nova', o),
  janelaInicial: () => ipcRenderer.invoke('janela:inicial'),
  janelaFecharAgora: () => ipcRenderer.invoke('janela:fecharAgora'),
  // "Tela cheia" de uma peça aberta no visor: a janela entra e sai junto
  telaCheia: (sim) => ipcRenderer.invoke('janela:telaCheia', sim),
  onJanelaEncerrar: (cb) => ipcRenderer.on('janela:encerrar', () => cb()),
  // outra janela mudou uma preferência: { poe, tira }
  onConfigMudou: (cb) => ipcRenderer.on('config:mudou', (_e, m) => cb(m)),
  // uso do computador (CPU, memoria, disco) para os aneis do topo
  sistemaUso: () => ipcRenderer.invoke('sistema:uso'),
  sistemaTop: () => ipcRenderer.invoke('sistema:top'),
  verArquivo: (f) => ipcRenderer.invoke('arquivo:ver', f),
  revisarArquivo: (f) => ipcRenderer.invoke('arquivo:revisar', f),
  revisaoConferir: (o) => ipcRenderer.invoke('arquivo:revisaoConferir', o),
  // arquivo que mora NA VPS: mesmo formato do verArquivo, mas o conteudo vem por SSH
  verArquivoVps: (f) => ipcRenderer.invoke('arquivo:verVps', f),
  // conversas do Claude que rodaram dentro da VPS (o .jsonl delas nao existe no Mac)
  sessionsClaudeRemoto: (r) => ipcRenderer.invoke('sessions:claudeRemoto', r),
  sessionHistoryRemoto: (o) => ipcRenderer.invoke('sessions:historyRemoto', o),
  // linha de shell que entra na VPS (host e usuario sao montados no main, nunca na tela)
  termLinhaShell: (cwd) => ipcRenderer.invoke('term:linhaShell', cwd),
  renomear: (o) => ipcRenderer.invoke('sessao:renomear', o),
  nomeCurto: (o) => ipcRenderer.invoke('sessao:nomeCurto', o),
  donoNome: (o) => ipcRenderer.invoke('sessao:donoNome', o),
  // nome simples de cada agente do time (2 palavras + linha curta), num lote so
  agentesNomes: (o) => ipcRenderer.invoke('agentes:nomes', o),
  detalhePerguntar: (o) => ipcRenderer.invoke('detalhe:perguntar', o),
  detalheCancelar: (o) => ipcRenderer.invoke('detalhe:cancelar', o),
  // apagar conversa: manda para a Lixeira. Fora do mapa HANDLERS de proposito (R1) — o iPhone
  // nao pode apagar arquivo do Mac pelo Wi-Fi
  apagarSessao: (o) => ipcRenderer.invoke('sessao:apagar', o),
  // ramificar de verdade (Codex: thread/fork; no Claude o ramo nasce no proprio start)
  sessaoFork: (o) => ipcRenderer.invoke('sessao:fork', o),
  buscarConversas: (o) => ipcRenderer.invoke('sessions:buscar', o),
  auth: (o) => ipcRenderer.invoke('auth:acao', o),
  webEstado: () => ipcRenderer.invoke('web:estado'),
  webLigar: (v) => ipcRenderer.invoke('web:ligar', v),
  webDesconectar: () => ipcRenderer.invoke('web:desconectar'),
  contaLer: (e) => ipcRenderer.invoke('conta:ler', e),
  // IAs de chave (DeepSeek, MiMo, Muse Spark): colar a chave confere e guarda; remover apaga
  geminiModelos: () => ipcRenderer.invoke('gemini:modelos'),
  provedorSalvar: (o) => ipcRenderer.invoke('provedor:salvar', o),
  provedorRemover: (e) => ipcRenderer.invoke('provedor:remover', e),
  usoLer: (e) => ipcRenderer.invoke('uso:ler', e),
  // contas guardadas: alternar entre contas já logadas sem refazer login
  contasListar: (e) => ipcRenderer.invoke('contas:listar', e),
  contasDisponivel: (e) => ipcRenderer.invoke('contas:disponivel', e),
  contasSalvar: (o) => ipcRenderer.invoke('contas:salvar', o),
  contasTrocar: (o) => ipcRenderer.invoke('contas:trocar', o),
  contasEsquecer: (o) => ipcRenderer.invoke('contas:esquecer', o),
  // várias contas do Claude (troca automática perto do limite)
  contasClaudeEstado: (atualizar) => ipcRenderer.invoke('contasClaude:estado', !!atualizar),
  contasClaudeUsar: (id) => ipcRenderer.invoke('contasClaude:usar', id),
  contasClaudeAuto: (ligado) => ipcRenderer.invoke('contasClaude:auto', !!ligado),
  contasClaudeNova: () => ipcRenderer.invoke('contasClaude:nova'),
  contasClaudeConfirmar: (id) => ipcRenderer.invoke('contasClaude:confirmar', id),
  contasClaudeCancelar: (id) => ipcRenderer.invoke('contasClaude:cancelar', id),
  contasClaudeRemover: (id) => ipcRenderer.invoke('contasClaude:remover', id),
  onContasClaude: (cb) => ipcRenderer.on('contas-claude:mudou', (_e, p) => cb(p)),
  // notas do popup (notas.js)
  lousaLer: (o) => ipcRenderer.invoke('lousa:ler', o),
  lousaGravar: (o) => ipcRenderer.invoke('lousa:gravar', o),
  onLousa: (cb) => ipcRenderer.on('lousa:mudou', (_e, p) => cb(p)),
  notasLer: () => ipcRenderer.invoke('notas:ler'),
  notasSalvar: (o) => ipcRenderer.invoke('notas:salvar', o),
  notasMover: (o) => ipcRenderer.invoke('notas:mover', o),
  onNotas: (cb) => ipcRenderer.on('notas:mudou', (_e, p) => cb(p)),
  // derruba o app-server do Codex para ele reler a credencial depois da troca
  codexReiniciar: () => ipcRenderer.invoke('codex:reiniciar'),
  // Apps do ChatGPT (conectores da conta, não os MCP deste Mac)
  codexApps: () => ipcRenderer.invoke('codex:apps'),
  // leva 10: torre de controle, chip do git e radar de versao — as tres sao LEITURA
  agentesClaude: () => ipcRenderer.invoke('agentes:claude'),
  gitStatus: (o) => ipcRenderer.invoke('git:status', o),
  gitDiff: (o) => ipcRenderer.invoke('git:diff', o),
  motoresVersoes: () => ipcRenderer.invoke('motores:versoes'),
  onMotorAtualizado: (cb) => ipcRenderer.on('motores:atualizado', (_e, p) => cb(p)),
  motoresDisponiveis: () => ipcRenderer.invoke('motores:disponiveis'),
  /* leva 11: rotinas do launchd. Listar é LEITURA; disparar roda o robô de verdade e o main o
     mantém fora do mapa servido pelo Wi-Fi (R1). */
  rotinasListar: () => ipcRenderer.invoke('rotinas:listar'),
  robosOutros: () => ipcRenderer.invoke('robos:outros'),
  robosRodar: (o) => ipcRenderer.invoke('robos:rodar', o),
  rotinasDisparar: (o) => ipcRenderer.invoke('rotinas:disparar', o),
  /* g6-automacao: rotinas criadas pelo Cockpit, funcionários, conectores por aba, diagnóstico,
     Continuar no Terminal, cockpit:// e contas cifradas. Todos fora do Wi-Fi no main, menos
     funcionarios:listar e funcionarios:resolvi (só leitura e "Já resolvi"). */
  rotinasCriar: (o) => ipcRenderer.invoke('rotinas:criar', o),
  rotinasApagar: (o) => ipcRenderer.invoke('rotinas:apagar', o),
  rotinasLigar: (o) => ipcRenderer.invoke('rotinas:ligar', o),
  rotinasLog: (o) => ipcRenderer.invoke('rotinas:log', o),
  rotinasModelos: () => ipcRenderer.invoke('rotinas:modelos'),
  rotinasFinder: (o) => ipcRenderer.invoke('rotinas:finder', o),
  rotinasItensDeInicio: () => ipcRenderer.invoke('rotinas:itensDeInicio'),
  rotinasDoCockpit: () => ipcRenderer.invoke('rotinas:doCockpit'),
  rotinasAbrirPasta: (o) => ipcRenderer.invoke('rotinas:abrirPasta', o),
  funcionariosListar: () => ipcRenderer.invoke('funcionarios:listar'),
  funcionariosAbrir: (o) => ipcRenderer.invoke('funcionarios:abrir', o),
  funcionariosLink: (o) => ipcRenderer.invoke('funcionarios:link', o),
  funcionariosResolvi: (o) => ipcRenderer.invoke('funcionarios:resolvi', o),
  mcpDiagnostico: (o) => ipcRenderer.invoke('mcp:diagnostico', o),
  mcpRecarregar: (o) => ipcRenderer.invoke('mcp:recarregar', o),
  conectoresLista: (o) => ipcRenderer.invoke('conectores:lista', o),
  conectoresReligarCodex: () => ipcRenderer.invoke('conectores:religar-codex'),
  terminalContinuar: (o) => ipcRenderer.invoke('terminal:continuar', o),
  terminalAberto: (o) => ipcRenderer.invoke('terminal:aberto', o),
  onDeFora: (cb) => ipcRenderer.on('deFora:acao', (_e, a) => cb(a)),
  deForaPronto: () => ipcRenderer.invoke('deFora:pronto'),
  contasCifraDisponivel: () => ipcRenderer.invoke('contas:cifraDisponivel'),
  mcpList: (e) => ipcRenderer.invoke('mcp:list', e),
  mcpAcao: (o) => ipcRenderer.invoke('mcp:acao', o),
  avisarPronto: (o) => ipcRenderer.invoke('aviso:pronto', o),
  // o agente te chamou no meio do trabalho (PushNotification): aviso do sistema, sem badge
  avisarAgente: (o) => ipcRenderer.invoke('aviso:agente', o),
  copiar: (t) => ipcRenderer.invoke('clipboard:copiar', t),
  desfazerEdicao: (o) => ipcRenderer.invoke('arquivo:desfazer', o),
  abaDoNavegador: () => ipcRenderer.invoke('navegador:aba'),
  configClaude: () => ipcRenderer.invoke('config:claude'),
  salvarNoVault: (o) => ipcRenderer.invoke('vault:salvar', o),
  ditar: (o) => ipcRenderer.invoke('voz:transcrever', o),
  // ditado ao vivo: o texto volta pelo mesmo cano dos outros avisos do painel (pane:event)
  vozPronta: () => ipcRenderer.invoke('voz:pronta'),
  vozVivo: (o) => ipcRenderer.invoke('voz:vivo', o),
  vozParar: (o) => ipcRenderer.invoke('voz:parar', o),
  // atalho global de ditar (⌃⌥Espaço): vale com o Cockpit atrás
  atalhosEstado: () => ipcRenderer.invoke('atalhos:estado'),
  atalhosLigar: (o) => ipcRenderer.invoke('atalhos:ligar', o),
  /* caixa de entrada: o que cair em userData/inbox vira tarja com "usar". Os três canais
     ficam FORA do mapa HANDLERS de propósito (R1) — ver o comentário no main.js */
  inboxConsumir: (o) => ipcRenderer.invoke('inbox:consumir', o),
  inboxPasta: () => ipcRenderer.invoke('inbox:pasta'),
  inboxOuvindo: () => ipcRenderer.invoke('inbox:ouvindo'),
  onInbox: (cb) => ipcRenderer.on('inbox', (_e, p) => cb(p)),

  termRun: (o) => ipcRenderer.invoke('term:run', o),
  termInput: (o) => ipcRenderer.invoke('term:input', o),
  termKill: (o) => ipcRenderer.invoke('term:kill', o),
  termResize: (o) => ipcRenderer.invoke('term:resize', o),
  onTermEvent: (cb) => ipcRenderer.on('term:event', (_e, p) => cb(p)),

  /* g2-estudar: o Estudar. Registro dos estudos, "Salvar no caderno" (arquivo .md) e baralho de cartões de
     revisão. Apagar e salvar no caderno só no Mac (ipcMain.handle direto no main). */
  estudoListar: (o) => ipcRenderer.invoke('estudo:listar', o),
  estudoGravar: (o) => ipcRenderer.invoke('estudo:gravar', o),
  estudoApagar: (o) => ipcRenderer.invoke('estudo:apagar', o),
  estudoSalvarNota: (o) => ipcRenderer.invoke('estudo:salvarNota', o),
  cartoesListar: () => ipcRenderer.invoke('cartoes:listar'),
  cartoesGuardar: (o) => ipcRenderer.invoke('cartoes:guardar', o),
  cartoesResponder: (o) => ipcRenderer.invoke('cartoes:responder', o),
  cartoesApagar: (o) => ipcRenderer.invoke('cartoes:apagar', o),
  onPaneEvent: (cb) => ipcRenderer.on('pane:event', (_e, p) => cb(p)),
  /* g4-seguranca: trava de segurança, caixa de revisão, aprovar de longe e "Planejar primeiro" */
  segurancaLer: () => ipcRenderer.invoke('seguranca:ler'),
  segurancaGravar: (o) => ipcRenderer.invoke('seguranca:gravar', o),
  travaAbrirLista: () => ipcRenderer.invoke('trava:abrirLista'),
  travaConferir: (o) => ipcRenderer.invoke('trava:conferir', o),
  onSegurancaRecado: (cb) => ipcRenderer.on('seguranca:recado', (_e, p) => cb(p)),
  revisaoListar: () => ipcRenderer.invoke('revisao:listar'),
  revisaoAcao: (o) => ipcRenderer.invoke('revisao:acao', o),         // { chave, indice, texto?, confirmado?, assinatura, permitirSempre? }
  revisaoConcluir: (o) => ipcRenderer.invoke('revisao:concluir', o), // { chave, como: 'concluido'|'descartado' }
  revisaoMiniatura: (o) => ipcRenderer.invoke('revisao:miniatura', o),
  revisaoImagem: (o) => ipcRenderer.invoke('revisao:imagem', o),
  revisaoAbrir: (o) => ipcRenderer.invoke('revisao:abrir', o),
  revisaoLink: (o) => ipcRenderer.invoke('revisao:link', o),
  revisaoAbrirPasta: () => ipcRenderer.invoke('revisao:abrirPasta'),
  onRevisaoMudou: (cb) => ipcRenderer.on('revisao:mudou', () => cb()),
  longeRetrato: (r) => ipcRenderer.invoke('longe:retrato', r).catch(() => false),
  longeVer: (o) => ipcRenderer.invoke('longe:ver', o),
  longeResponder: (o) => ipcRenderer.invoke('longe:responder', o),
  imessageTeste: () => ipcRenderer.invoke('imessage:teste'),
  telegramTeste: () => ipcRenderer.invoke('telegram:teste'),
  telegramEstado: () => ipcRenderer.invoke('telegram:estado'),
  planoGuardar: (o) => ipcRenderer.invoke('plano:guardar', o),
  // espelho Mac <-> celular (16/11): a janela principal manda o retrato dos chats e recebe os
  // pedidos que o celular faz (enviar, parar, clique repassado, rascunho)
  espelhoMac: (lote) => ipcRenderer.invoke('espelho:mac', lote).catch(() => false),
  espelhoResposta: (id, r) => ipcRenderer.invoke('espelho:resposta', { id, r }).catch(() => false),
  onEspelhoCmd: (cb) => ipcRenderer.on('espelho:cmd', (_e, c) => cb(c)),
  onCodexEvent: (cb) => ipcRenderer.on('codex:event', (_e, p) => cb(p)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
  // erro interno do processo principal: em vez de o app sumir da tela, aparece um aviso
  onErroApp: (cb) => ipcRenderer.on('app:erro', (_e, p) => cb(p)),
  telaErro: (t) => ipcRenderer.invoke('tela:erro', t),

  /* g3-debate — debate entre motores (Codex e Claude discutem lendo o projeto, só leitura) e
     concurso de agentes (worktree do Claude e do Codex). Rodam IA de verdade e mexem no git:
     canais diretos, só a janela do Mac (no celular o web.js responde que só funciona no Mac). */
  debateStart: (o) => ipcRenderer.invoke('debate:start', o),
  debateGet: (id) => ipcRenderer.invoke('debate:get', id),
  debateList: () => ipcRenderer.invoke('debate:list'),
  debateLeitura: (o) => ipcRenderer.invoke('debate:leitura', o),
  debateContinue: (o) => ipcRenderer.invoke('debate:continue', o),
  debateStop: (id) => ipcRenderer.invoke('debate:stop', id),
  debateReview: (o) => ipcRenderer.invoke('debate:review', o),
  onDebateEvent: (cb) => ipcRenderer.on('debate:event', (_e, p) => cb(p)),
  concursoCriar: (o) => ipcRenderer.invoke('concurso:criar', o),
  concursoResumo: (o) => ipcRenderer.invoke('concurso:resumo', o),
  concursoDescartar: (o) => ipcRenderer.invoke('concurso:descartar', o),
  concursoFecharLado: (o) => ipcRenderer.invoke('concurso:fecharLado', o),
  concursoLimparOrfaos: (o) => ipcRenderer.invoke('concurso:limparOrfaos', o),
  concursoEscolhido: (o) => ipcRenderer.invoke('concurso:escolhido', o),
  /* g5-tela — só a janela do Mac (canais fora do HANDLERS): "Ver como ficou" (print da
     página local), recorte de tela que vira anexo e a chave do player de áudio/vídeo do Mac */
  printPagina: (o) => ipcRenderer.invoke('print:pagina', o),
  recorteTirar: () => ipcRenderer.invoke('recorte:tirar'),
  recorteAjustes: () => ipcRenderer.invoke('recorte:ajustes'),
  chaveMidia: () => ipcRenderer.invoke('midia:chave'),
  /* g1-conversa — recursos da conversa. Todos ipcMain.handle direto no main (fora do mapa do celular):
     fazem o Mac falar, gastam cota, gravam arquivo ou rodam a página da IA. */
  ouvirFalar: (o) => ipcRenderer.invoke('ouvir:falar', o),       // { id, texto, auto }
  ouvirParar: () => ipcRenderer.invoke('ouvir:parar'),
  ouvirVozes: () => ipcRenderer.invoke('ouvir:vozes'),
  onOuvirFim: (cb) => ipcRenderer.on('ouvir:fim', (_e, p) => cb(p)),
  proximoSugerir: (o) => ipcRenderer.invoke('proximo:sugerir', o),   // { paneId, pedido, resposta }
  proximoCancelar: (o) => ipcRenderer.invoke('proximo:cancelar', o),
  copiarTabela: (o) => ipcRenderer.invoke('clipboard:copiarTabela', o),   // { texto (TSV), html }
  exportarResposta: (o) => ipcRenderer.invoke('resposta:exportar', o),
  miniPedido: (acao, paneId, dados) => ipcRenderer.invoke('mini:pedido', acao, paneId, dados),
  onMini: (cb) => ipcRenderer.on('mini:evento', (_e, p) => cb(p)),
});
