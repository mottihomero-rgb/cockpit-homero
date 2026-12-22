/* Fatia do app.js — leva 14 (25/10/2026): o ESTUDAR, o pop-up que é uma sessão completa.

   A pessoa seleciona um trecho de uma resposta, clica em "Estudar" na barrinha e abre um pop-up com
   um PANE DE VERDADE (newPane com `estudo`): o mesmo motor do chat de origem, com ferramentas,
   aprovações, gráficos, mini página, anexos, ditado e parar. A conversa inteira mora dentro do
   pop-up (#estudoPop, no body); o pane NUNCA entra em A.ordem, por isso fica fora da faixa, da
   Torre e do savePanes sem mexer em nenhum deles.

   Aqui mora só o que é do pop-up: achar o texto estudado, criar o pane, montar/mostrar/minimizar/
   fechar, arrastar e redimensionar, e a regra da "conversa toda". Os ganchos no app.js (newPane,
   closePane, fecharAba, setFocus, Esc, barrinha...) chamam estas funções com `typeof`, e esta
   fatia carrega sozinha: no topo só há function e const/let com valor pronto; o ouvinte do resize
   nasce quando o primeiro pop-up abre, nunca na carga.

   O texto escondido da 1ª mensagem, a instrução e os botões vêm do renderer/instrucao-estudo.js
   (window.InstrucaoEstudo): nada daquilo é repetido aqui. Decisões: .superpowers/leva14/PLANO.md.

   Leva 15 (E1): o celular estuda também. Lá o pop-up vira uma FOLHA de tela cheia (redesign/estudar-celular.css): sem arrastar nem
   alça de tamanho, o cabeçalho ganha o "voltar" (minimiza) no lugar do "−", e minimizado a pílula fica logo acima
   da caixa de escrever do chat de origem. Tudo isso só existe com window.SEM_ELECTRON: o Mac não muda.

   Leva 16 (29/10/2026, "estudos separados"): cada seleção + "Estudar" abre um estudo NOVO, com sessão,
   registro e marca próprios, inclusive um trecho de dentro do pop-up de outro estudo (a origem passa a ser aquele
   pane; o contexto escondido é a fala do tutor). Voltar a um estudo = clicar na marca dele. Vários estudos ficam VIVOS
   ao mesmo tempo: abrir um novo não fecha nem para o anterior, que vai para trás (o pane dele mora escondido no
   #estudosFundo e o motor continua escrevendo nele). Um só pop-up à vista: o do estudo EM FOCO (estudoAberto).
   - A mesma seleção de um estudo que existe (mesmo quote, prefix e suffix, no mesmo chat de origem) abre ESSE estudo,
     como o clique na marca (estudoDaMesmaSelecao).
   - Pílula: só a do estudo em foco, quando minimizado. Os de trás voltam pela marca, pelo "Estudos (n)" e, quando
     pedem autorização, pela faixa de avisos (avisarQuemEspera, que já olha só o estudo à vista).
   - Teto: ESTUDO_VIVOS_MAX vivos. Passou, o mais antigo PARADO de trás fecha de verdade (fica no registro e reabre
     pela marca). Todos trabalhando: o novo abre assim mesmo e o aviso vai para o console.
   - Estudo novo que nada mandou (sem sessão, sem marca, sem jeito de voltar) é descartado quando outro abre.
   - Cada aba tem o estudo em foco dela: trocar de aba esconde o de lá e traz o último visto da aba que entra.
   - Fechar o estudo em foco: se a origem dele é outro estudo, esse volta à vista; senão o último visto da mesma aba
     volta como pílula. Fechar o chat de onde tudo saiu (a raiz, E.raizId) fecha a árvore inteira de estudos dele. */

// o estudo EM FOCO (ou null): o único com o pop-up e a pílula montados (à vista, minimizado ou de outra aba).
// Os outros estudos vivos são os panes com .estudo (estudosVivos()); o pane deles mora no #estudosFundo.
let estudoAberto = null;
const ESTUDO_VIVOS_MAX = 6;          // leva 16: teto de estudos vivos ao mesmo tempo (memória do Mac)
let estudoFechandoEmLote = false;    // leva 16: fechar vários de uma vez (aba, origem, teto) não promove ninguém para a frente
// o ouvinte do resize da janela só liga quando o primeiro pop-up abre
let estudoOuvindoJanela = false;
const ESTUDO_GEO = 'cockpit.estudo.geo';        // localStorage: { x, y, w, h } do pop-up
const ESTUDO_LARGURA = 560, ESTUDO_LARGURA_MIN = 400, ESTUDO_ALTURA_MIN = 360;
// menu ou visor aberto DENTRO do pop-up: o Enter do pedido e o Esc do destaque não passam por baixo
const CAMADA_NO_ESTUDO = '#estudoPop:not(.hidden) .p-modal:not(.hidden), #estudoPop:not(.hidden) .p-visor:not(.hidden)';
// itens do menu "/" que criam chat na faixa ou mexem na pasta: não valem no estudo
const ESTUDO_SEM_NO_MENU = ['Perguntar aos outros motores', 'Mandar para Claude e Codex', 'Montar um time…', 'Comparar o concurso',
  'Continuar no Terminal', 'Debater com Codex e Claude', 'Revisar código com os dois', 'Terminal', 'Abrir em worktree…'];

// leva 15 (E1): a MESMA condição do layout de telefone do celular.css. Só vale com SEM_ELECTRON (o Mac nunca vira folha).
const ESTUDO_MQ_FOLHA = '(max-width: 820px), (pointer: coarse) and (max-width: 1100px)';
const ESTUDO_PILULA_FOLGA = 10;      // px entre a pílula e a caixa de escrever do chat de origem (celular)

function ehEstudo(P) { return !!(P && P.estudo); }
/* ---------------- leva 16: vários estudos vivos ---------------- */
function estudosVivos() { return [...panes.values()].filter((q) => q.estudo); }
function estudoNaFrente() { return estudoAberto && panes.get(estudoAberto.id) === estudoAberto ? estudoAberto : null; }
// o chat da faixa de onde a árvore de estudos saiu (a origem de um estudo pode ser outro estudo)
function raizDoEstudo(Q) {
  const E = Q && Q.estudo;
  if (!E) return null;
  const r = panes.get(E.raizId || E.origemId);
  return r && !r.estudo ? r : null;
}
// trabalhando de algum jeito: o teto não fecha este
function estudoOcupado(Q) {
  const E = Q && Q.estudo;
  if (!E) return false;
  let espera = false;
  try { espera = typeof estadoDoPainel === 'function' && estadoDoPainel(Q).cls === 'espera'; } catch (_) {}
  return !!(Q.busy || (typeof agTrabalhando === 'function' && agTrabalhando(Q)) || Q.carregandoHistorico || E.preparando || E.salvando || espera);
}
// nada foi mandado: sem sessão, sem registro e sem marca (não há como voltar a ele)
/* Auditoria R2 (1): nem rascunho. Texto escrito na caixa, anexo esperando, quadro colado ou um trecho citado que não é o
   do próprio estudo (o que nasceu citado sozinho não conta) é trabalho da pessoa: esse estudo vai para trás, não some. */
function estudoTemRascunho(Q) {
  const E = Q && Q.estudo;
  if (!E || !Q.el) return false;
  const inp = $('.p-input', Q.el);
  if (inp && String(inp.value || '').trim()) return true;
  if ((Q.anexos || []).length || Q.quadroColado) return true;
  const citado = String(Q.citacao || '').trim();
  return !!citado && citado !== String((E.trechos && E.trechos[0]) || '').replace(/\n{3,}/g, '\n\n').trim();
}
function estudoVazio(Q) {
  const E = Q && Q.estudo;
  return !!E && !E.reaberto && !(Q.hist && Q.hist.length) && !Q.started && !estudoOcupado(Q) && !Q.sessaoId && !estudoTemRascunho(Q);
}
/* O foco sai de um estudo que some (foi para trás ou fechou): vai para o chat raiz, se ele está na aba à vista; senão
   para o chat ativo da aba à vista. Nunca troca de aba (o setFocus de um chat de outra aba trocaria). Um estudo de trás
   não pode ficar com o foco: o Esc pararia a IA dele (a escada do Esc só minimiza o estudo À VISTA). */
function estudoDevolverFoco(Q) {
  if (typeof leitorReceberFoco === 'function' && leitorReceberFoco()) return;   // leva 17: não é "ir a um chat": o Leitor aberto fica e recebe o foco
  const raiz = raizDoEstudo(Q);
  if (raiz && abaDe(raiz) === abaAtiva) {
    /* leva 15 auditoria (P1-1): origem solta numa janela separada não recebe o foco da principal (o
       Esc, o ⌘W e o ⌘K daqui agiriam no chat da filha): o foco vai para um chat da faixa */
    if (typeof estaSolta === 'function' && estaSolta(raiz) && typeof jsFocoParaAFaixa === 'function') jsFocoParaAFaixa(); else setFocus(raiz);
    return;
  }
  if (typeof jsFocoParaAFaixa === 'function') { jsFocoParaAFaixa(); return; }
  const q = abaAtiva && panes.get(abaAtiva.ativo);
  if (q && !q.estudo) setFocus(q);
}
// onde mora o pane dos estudos de trás: no DOM (as contas de rolagem e as marcas seguem valendo), escondido
function estudoFundo() {
  let f = document.getElementById('estudosFundo');
  if (!f) {
    f = document.createElement('div');
    f.id = 'estudosFundo'; f.hidden = true; f.style.display = 'none'; f.setAttribute('aria-hidden', 'true');
    document.body.appendChild(f);
  }
  return f;
}
/* O estudo em foco vai para trás: o que o pop-up à vista segurava sai (microfone, menus, visor, mini página, o
   ouvinte do baralho), o pane vai para o #estudosFundo e o pop-up e a pílula saem do body. O motor NÃO para.
   `minimizar`: volta como pílula se um dia vier para a frente sem ser pela marca (troca de aba não minimiza). */
function estacionarEstudo(Q, minimizar) {
  const E = Q && Q.estudo;
  if (!E || estudoAberto !== Q) return;
  const pop = document.getElementById('estudoPop');
  if (pop && !pop.classList.contains('hidden')) {
    guardarRolagem(Q);
    const menu = $('.p-modal', Q.el);
    if (menu && menu.classList.contains('como-menu') && !menu.classList.contains('hidden')) fecharMenus();
  }
  vozSoltar(Q, { guardarTexto: true, guardarAudio: true });
  limparFolhasDoEstudo(Q);
  try { Q.fecharMini?.(); } catch (_) {}
  if (typeof Q.desligarBaralho === 'function') { try { Q.desligarBaralho(); } catch (_) {} Q.desligarBaralho = null; }
  if (minimizar) E.minimizado = true;
  estudoFundo().appendChild(Q.el);
  tirarPopDeEstudo(Q);
  if (focusPane === Q) estudoDevolverFoco(Q);
  if (typeof avisarQuemEspera === 'function') avisarQuemEspera();   // pedido de autorização num estudo que foi para trás: a faixa chama
  if (typeof pintarSinalDosEstudos === 'function') pintarSinalDosEstudos(raizDoEstudo(Q));   // auditoria R2 (5)
}
/* Q passa a ser o estudo em foco. O que estava na frente vai para trás (minimizado), ou é descartado se nada
   mandou (`descartarVazio`, só quando quem chega é um estudo novo ou reaberto). */
function trazerEstudoParaFrente(Q, opcoes) {
  if (!Q || !Q.estudo || panes.get(Q.id) !== Q) return;
  const ant = estudoNaFrente();
  if (ant !== Q) {
    /* auditoria R2 (1 e 2): o estudo da frente que é de OUTRA aba nunca é descartado e vai para trás como estava (à vista
       volta à vista quando a pessoa voltar àquela aba): quem chega aqui não tem nada a ver com a aba dele */
    const outraAba = !!ant && ant.aid !== Q.aid;
    if (ant && !outraAba && opcoes && opcoes.descartarVazio && estudoVazio(ant)) {
      estudoFechandoEmLote = true;
      try { closePane(ant.id, true); } finally { estudoFechandoEmLote = false; }
    } else if (ant) estacionarEstudo(ant, !outraAba && !(opcoes && opcoes.manterEstado));
    estudoAberto = Q;
  }
  Q.estudo.vistoEm = Date.now();
  if (typeof pintarSinalDosEstudos === 'function') pintarSinalDosEstudos(raizDoEstudo(Q));   // auditoria R2 (5): veio para a frente
  if (!(opcoes && opcoes.semMontar) && !(document.getElementById('estudoPop') && document.getElementById('estudoPop').contains(Q.el))) montarPopDeEstudo(Q);
}
/* Teto de vivos: passou de ESTUDO_VIVOS_MAX, os mais antigos (vistos há mais tempo) que estão PARADOS e atrás fecham de
   verdade. A sessão fica no registro e o estudo volta pela marca. Devolve os que fechou. */
function estudoRespeitarTeto(novo) {
  const vivos = estudosVivos();
  let sobra = vivos.length - ESTUDO_VIVOS_MAX;
  if (sobra <= 0) return [];
  const parados = vivos.filter((q) => q !== novo && q !== estudoAberto && !estudoOcupado(q))
    .sort((a, b) => (a.estudo.vistoEm || 0) - (b.estudo.vistoEm || 0));
  const fechados = [];
  estudoFechandoEmLote = true;
  try {
    for (const q of parados) {
      if (sobra <= 0) break;
      closePane(q.id, true);
      fechados.push(q); sobra--;
    }
  } finally { estudoFechandoEmLote = false; }
  if (sobra > 0) console.warn('Estudar: ' + estudosVivos().length + ' estudos vivos, acima do teto de ' + ESTUDO_VIVOS_MAX + '. Os que sobram estão trabalhando e ficam abertos.');
  return fechados;
}
/* closePane de um estudo (app.js) chama depois de tirar o pane. Fechou o estudo EM FOCO (e não foi um fechamento em
   lote): se a origem dele é outro estudo vivo da aba à vista, esse volta à vista; senão o último visto da mesma aba
   volta como pílula. O foco vai para a origem à vista ou para o chat raiz. */
function estudoDepoisDeFechar(P, eraAberto, tinhaFoco) {
  const E = P && P.estudo;
  if (!E) return;
  if (typeof pintarSinalDosEstudos === 'function') pintarSinalDosEstudos(panes.get(E.raizId || E.origemId));   // auditoria R2 (5)
  const raiz = panes.get(E.raizId || E.origemId);
  const raizViva = raiz && !raiz.estudo && panes.get(raiz.id) === raiz ? raiz : null;
  if (eraAberto && !estudoFechandoEmLote && !estudoNaFrente()) {
    const origem = panes.get(E.origemId);
    const aba = abas.get(P.aid);
    if (origem && origem.estudo && aba && aba === abaAtiva) { mostrarEstudo(origem); return; }
    const proximo = estudosVivos().filter((q) => q.aid === P.aid).sort((a, b) => (b.estudo.vistoEm || 0) - (a.estudo.vistoEm || 0))[0];
    if (proximo) {
      proximo.estudo.minimizado = true;
      proximo.estudo.abaEscondida = !aba || aba !== abaAtiva;
      trazerEstudoParaFrente(proximo);
    }
  }
  if (tinhaFoco && raizViva) estudoDevolverFoco(P);
}
function estudoEmFolha() { return !!window.SEM_ELECTRON && typeof matchMedia === 'function' && matchMedia(ESTUDO_MQ_FOLHA).matches; }
function acaoForaDoEstudo(nome) {
  return ESTUDO_SEM_NO_MENU.includes(nome) || String(nome || '').startsWith('Sair do worktree');
}

/* ---------------- achar o texto que se estuda ---------------- */
const estudoEspacos = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
// sem as marcas do markdown (negrito, código, lista, link): o que a tela mostra não tem elas, o P.hist tem
function estudoSemMarcas(s) {
  return estudoEspacos(String(s == null ? '' : s)
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]/g, ''));
}
function curtoDoEstudo(texto, n) {
  const s = estudoEspacos(texto);
  return s.length > n ? s.slice(0, n).trim() + '…' : s;
}
/* hash curto e estável (FNV-1a de 32 bits, em hex) do texto normalizado, até 4000 caracteres:
   é o "mesmo texto" da decisão 2 (o mesmo trecho vindo de outra seleção dá o mesmo id) */
function idDaFonte(texto) {
  const s = estudoEspacos(texto).slice(0, 4000);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h >>> 0).toString(16).padStart(8, '0');
}
// as falas da IA do turno de msgEl: da fala "Você" de antes até a "Você" de depois
function falasDoTurno(P, msgEl) {
  const chat = P && P.chat;
  const alvo = msgEl && msgEl.closest ? msgEl.closest('.msg') : null;
  if (!chat || !alvo || alvo.parentElement !== chat) return '';
  const filhos = [...chat.children];
  const i = filhos.indexOf(alvo);
  const ehVoce = (el) => el.classList.contains('msg') && el.classList.contains('user');
  let ini = i, fim = i;
  while (ini > 0 && !ehVoce(filhos[ini - 1])) ini--;
  while (fim < filhos.length - 1 && !ehVoce(filhos[fim + 1])) fim++;
  return filhos.slice(ini, fim + 1)
    .filter((el) => el.classList.contains('msg') && el.classList.contains('bot'))
    .map((el) => { const c = el.querySelector('.msg-body') || el; return (c.innerText || c.textContent || '').trim(); })
    .filter(Boolean).join('\n\n');
}
/* leva 14 auditoria (12): a fala que a pessoa está LENDO. O app.js guarda no corpo de cada fala da IA
   (.msg-body) a entrada dela no P.hist (el.__hist) quando a desenha. Sem isto, a mesma frase dita em
   duas respostas ("a prescrição intercorrente exige...") abria o estudo sobre a resposta MAIS RECENTE,
   não sobre a que estava na tela sob o dedo. */
function corpoDaFala(msgEl) {
  if (!msgEl || msgEl.nodeType !== 1) return null;
  if (msgEl.classList && msgEl.classList.contains('msg-body')) return msgEl;
  return (msgEl.querySelector && msgEl.querySelector('.msg-body')) || (msgEl.closest && msgEl.closest('.msg-body')) || null;
}
// o índice, no P.hist, da fala da IA que contém o trecho, ou -1. Com a fala da tela (msgEl) e a
// entrada dela ainda no P.hist com o trecho dentro, é essa; senão, a mais recente que o contém. Os
// espaços são normalizados e o markdown da fala sai dos dois lados, senão um trecho com negrito
// nunca casaria.
function indiceDaFalaNoHist(P, trecho, msgEl) {
  const alvo = estudoEspacos(trecho), alvoPuro = estudoSemMarcas(trecho);
  const hist = Array.isArray(P && P.hist) ? P.hist : [];
  if (!alvo) return -1;
  const tem = (h) => !!h && h.quem !== 'Você' && typeof h.texto === 'string'
    && (estudoEspacos(h.texto).includes(alvo) || (!!alvoPuro && estudoSemMarcas(h.texto).includes(alvoPuro)));
  const corpo = corpoDaFala(msgEl);
  if (corpo && corpo.__hist) {
    const i = hist.indexOf(corpo.__hist);
    if (i >= 0 && tem(hist[i])) return i;
  }
  for (let i = hist.length - 1; i >= 0; i--) if (tem(hist[i])) return i;
  return -1;
}
/* O texto estudado: 1º a fala do P.hist que contém o trecho; 2º as falas da IA daquele turno, como
   estão na tela (da fala "Você" de antes até a de depois); 3º a resposta que a barrinha entregou. */
function textoDaFonte(P, trecho, resposta, msgEl) {
  const i = indiceDaFalaNoHist(P, trecho, msgEl);
  if (i >= 0) return P.hist[i].texto.trim();
  return falasDoTurno(P, msgEl) || String(resposta || '').trim();
}
/* Leva 14, T3: "mesmo texto = mesmo estudo" mais firme. Duas seleções na MESMA fala podiam cair em
   caminhos diferentes do textoDaFonte (uma achada no P.hist, outra lida da tela) e gerar fonteId
   diferentes: o estudo aberto não era reconhecido e fechava. Agora a 1ª conta fica guardada na
   própria fala (dataset.estudoFonteId + o texto num WeakMap) e as seguintes reaproveitam, pelo mesmo
   caminho. Só vale com o chat parado e enquanto a fala não mudou de tamanho (a resposta ainda
   chegando muda o texto, e aí a conta é refeita). */
const estudoFonteDaFala = new WeakMap();
function fonteDaFala(P, trecho, resposta, msgEl) {
  const el = msgEl && msgEl.nodeType === 1 ? msgEl : null;
  const guardavel = !!el && !(P && P.busy);
  const tam = el ? String((el.textContent || '').length) : '';
  if (guardavel) {
    const g = estudoFonteDaFala.get(el);
    if (g && g.tam === tam && el.dataset.estudoFonteId === g.fonteId) return g;
  }
  const fonte = textoDaFonte(P, trecho, resposta, msgEl);
  const g = { fonte, fonteId: idDaFonte(fonte), tam };
  if (guardavel) { estudoFonteDaFala.set(el, g); el.dataset.estudoFonteId = g.fonteId; }
  return g;
}
/* O pedido que gerou o texto: a fala "Você" de antes da resposta, SEM a citação (separarCitacao).
   Pela tela quando dá (a fala está logo acima), senão pelo P.hist a partir da fala achada. */
function perguntaDaFonte(P, msgEl, indiceHist) {
  const limpa = (t) => { const c = separarCitacao(t); return (c ? c.fala : String(t || '')).trim(); };
  // leva 16: msgEl pode ser outra origem da conversa (cartão de comando, "Pensou", plano): vale o filho do chat que a contém
  let alvo = msgEl && msgEl.closest ? msgEl.closest('.msg') : null;
  if (msgEl && P && P.chat && (!alvo || alvo.parentElement !== P.chat)) {
    let topo = msgEl;
    while (topo && topo.parentElement && topo.parentElement !== P.chat) topo = topo.parentElement;
    if (topo && topo.parentElement === P.chat) alvo = topo;
  }
  if (alvo && P && P.chat && alvo.parentElement === P.chat) {
    for (let el = alvo.previousElementSibling; el; el = el.previousElementSibling) {
      if (el.classList.contains('msg') && el.classList.contains('user')) {
        const i = Number(el.dataset.hist);
        const h = Number.isFinite(i) && P.hist ? P.hist[i] : null;
        if (h && h.quem === 'Você' && typeof h.texto === 'string') return limpa(h.texto);
        const c = el.querySelector('.msg-body');
        return c ? c.textContent.trim() : '';
      }
    }
  }
  const hist = Array.isArray(P && P.hist) ? P.hist : [];
  for (let i = (indiceHist >= 0 ? indiceHist : hist.length) - 1; i >= 0; i--) {
    if (hist[i] && hist[i].quem === 'Você' && typeof hist[i].texto === 'string') return limpa(hist[i].texto);
  }
  return '';
}

/* ---------------- abrir ---------------- */
/* Entrada da barrinha de seleção. Leva 16: cada seleção abre um estudo NOVO, mesmo que o trecho seja da mesma
   resposta de outro estudo ou de dentro do pop-up de um estudo (aí a origem é o pane daquele estudo e o contexto
   escondido é a fala do tutor). O estudo que estava na frente vai para trás e continua respondendo (nada fecha,
   nada para, nada pergunta). Única exceção: a MESMA seleção de um estudo que já existe (estudoDaMesmaSelecao) abre
   esse estudo, como o clique na marca dele.
   A âncora do trecho (quote + prefix + suffix) e o retângulo dele são tirados AGORA: depois a seleção já se foi.

   `sel` (leva 16, item 5: pronto para outras origens além da fala da IA):
   - range: a cópia da seleção (a âncora sai dela);   caixa: o retângulo (se não houver range);
   - msgEl: a fala da IA (.msg.bot) de onde saiu o trecho, quando é uma;
   - raiz: qualquer elemento-raiz onde o trecho mora (mensagem da pessoa, saída de comando, "Pensou", plano, prévia
     de arquivo). Sem msgEl, a âncora é tirada do texto da raiz;
   - fonte / pergunta (opcionais): o texto estudado e o pedido que o gerou, quando quem chama já sabe. Sem eles, saem
     da fala (msgEl) ou do texto da raiz.
   Hoje só a barrinha da resposta da IA chama (com msgEl); as marcas também só procuram nas falas da IA
   (raizesDasMarcas, em estudar-marcas.js). Ligar as outras origens é acrescentar o seletor lá e chamar com `raiz`. */
async function abrirEstudo(P, trecho, resposta, sel) {
  const t = String(trecho || '').replace(/\n{3,}/g, '\n\n').trim();
  if (!P || !t || !window.InstrucaoEstudo) return null;   // leva 15 (E1): o celular estuda também (antes saía aqui com SEM_ELECTRON)
  if (panes.get(P.id) !== P) return null;
  const aba = abaDe(P);
  if (!aba || abas.get(aba.id) !== aba) return null;
  const msgEl = sel && sel.msgEl && sel.msgEl.nodeType === 1 ? sel.msgEl : null;
  const raiz = sel && sel.raiz && sel.raiz.nodeType === 1 ? sel.raiz : null;
  const ancora = typeof ancoraDoTrecho === 'function' ? ancoraDoTrecho(sel && sel.range, msgEl || raiz, t) : null;
  // leva 14 (acabamento): onde o trecho está na tela, tirado AGORA pelo mesmo motivo da âncora (o pop-up sai da frente dele)
  const retTrecho = estudoRetanguloDe(sel && sel.range) || estudoRetanguloDe(sel && sel.caixa);
  // leva 16: a mesma seleção de um estudo que já existe = o clique na marca dele
  const mesmo = estudoDaMesmaSelecao(P, ancora);
  if (mesmo && mesmo.vivo) { mostrarEstudo(mesmo.vivo); estudoSairDoCaminho(mesmo.vivo, retTrecho); return mesmo.vivo; }
  if (mesmo && mesmo.reg && typeof reabrirEstudo === 'function') {
    const R = await reabrirEstudo(mesmo.reg, retTrecho);
    if (R) return R;
  }
  const textoDaRaiz = !msgEl && raiz ? String(raiz.innerText || raiz.textContent || '').trim() : '';
  const { fonte, fonteId } = sel && typeof sel.fonte === 'string' && sel.fonte.trim()
    ? { fonte: sel.fonte.trim(), fonteId: idDaFonte(sel.fonte) }
    : fonteDaFala(P, t, resposta || textoDaRaiz, msgEl);
  const pergunta = sel && typeof sel.pergunta === 'string' ? sel.pergunta
    : msgEl ? perguntaDaFonte(P, msgEl, indiceDaFalaNoHist(P, t, msgEl)) : perguntaDaFonte(P, raiz, -1);
  // leva 16 (tarefa 2): de onde veio o trecho, para o contexto escondido dizer ao tutor (InstrucaoEstudo.contextoDoEstudo)
  const origemDoTrecho = sel && sel.origem && typeof sel.origem.tipo === 'string' ? { tipo: sel.origem.tipo, detalhe: String(sel.origem.detalhe || '') } : null;
  if (panes.get(P.id) !== P || abas.get(aba.id) !== aba) return null;   // a origem saiu enquanto isso (o reabrir acima espera)
  const novo = criarPaneDeEstudo(P, { trecho: t, ancora, fonte, fonteId, pergunta, msgEl, origem: origemDoTrecho });
  estudoSairDoCaminho(novo, retTrecho);
  estudoRespeitarTeto(novo);
  return novo;
}
/* Leva 16: a "mesma seleção". Critério: o mesmo chat de origem (o pane onde se selecionou) e a âncora IGUAL em
   quote, prefix e suffix (as 100 letras de cada lado, do texto da fala com os espaços normalizados). Isso é o
   "mesmo trecho no mesmo lugar da mesma fala": outra seleção do mesmo texto em outro ponto tem outro prefixo ou
   sufixo e vira estudo novo. Procura 1º nos estudos vivos daquela origem, depois no registro dela. Âncora sem
   prefixo nem sufixo (seleção sem Range) só bate com outra também sem: a fala inteira, por exemplo. */
function mesmaAncora(a, b) {
  return !!a && !!b && !!estudoEspacos(a.quote) && estudoEspacos(a.quote) === estudoEspacos(b.quote)
    && String(a.prefix || '') === String(b.prefix || '') && String(a.suffix || '') === String(b.suffix || '');
}
function estudoDaMesmaSelecao(P, ancora) {
  if (!P || !ancora || !ancora.quote) return null;
  for (const Q of estudosVivos()) {
    if (Q.estudo.origemId === P.id && (Q.estudo.ancoras || []).some((a) => mesmaAncora(a, ancora))) return { vivo: Q };
  }
  const regs = typeof registrosDoPane === 'function' ? registrosDoPane(P) : [];
  const reg = regs.find((r) => Array.isArray(r.trechos) && r.trechos.some((a) => mesmaAncora(a, ancora)));
  return reg ? { reg } : null;
}
/* O pane do estudo: herda motor, modelo, esforço (max vira xhigh: ultracode num tutor sai caro e
   lento; a pessoa sobe no menu se quiser), modo (plan vira o de nascença), serviceTier, pasta e
   worktree do chat de origem; título fixo e nome manual (sem nome automático pelo Haiku). O
   contexto escondido da 1ª mensagem vai pelo P.passarContexto (decisão 4). */
function criarPaneDeEstudo(origem, d) {
  const aba = abaDe(origem);
  /* leva 14 (T4): `d.reabrir` = o registro de um estudo que já existe (a marca no texto, o botão
     Estudos, ou a mesma seleção de um estudo guardado: leva 16). Aí o pane volta com a sessão dele
     (resumeId), o motor, o modelo e o esforço do registro, sem contexto escondido (a sessão já o
     tem) e com a conversa lida do disco. Estudo novo ganha o id dele aqui. */
  const reg = d.reabrir || null;
  const quotes = reg ? (d.ancoras || []).map((a) => a.quote) : [d.trecho];
  const E = {
    origemId: origem.id, fonteId: d.fonteId, fonte: d.fonte, pergunta: d.pergunta || '', trechos: quotes,
    // leva 16: o chat da faixa de onde a árvore saiu (a origem pode ser outro estudo: aí vale a raiz dele)
    raizId: origem.estudo ? (origem.estudo.raizId || origem.estudo.origemId) : origem.id,
    vistoEm: Date.now(),               // leva 16: a última vez que foi o estudo em foco (o teto fecha o mais antigo parado)
    origem: d.origem || null,          // leva 16 (tarefa 2): { tipo, detalhe } de onde veio o trecho (resposta, voce, comando, pensou, plano, arquivo)
    tituloOrigem: origem.titulo || '', conversaToda: false,
    preparando: false,                 // a conversa toda do Codex está sendo ramificada (o envio espera)
    minimizado: false, abaEscondida: false,
    contexto: 'texto',                 // o que a sessão sabe: 'texto' | 'ramo' | 'resumo' (a linha de contexto do pop-up)
    salvando: false,                   // o "Salvar no caderno" está gravando
    nomeSessao: 'Estudo · ' + curtoDoEstudo(quotes[0] || d.trecho, 40),
    // leva 14 (T4): o registro do estudo (renderer/estudar-marcas.js)
    registroId: reg ? reg.id : novoIdDeEstudo(),
    ancoras: reg ? (d.ancoras || []).slice() : (d.ancora ? [d.ancora] : []),
    criadoEm: reg ? (reg.criadoEm || Date.now()) : Date.now(),
    origemInfo: { engine: origem.engine, sessao: sessaoDeOrigem(origem), cwd: origem.cwd, titulo: origem.titulo || '' },
    reaberto: !!reg,                   // a sessão já existe: nada de trocar de IA nem de refazer o contexto
    sessaoGravada: reg ? reg.sessao : '',
    // leva 14 (acabamento): a 1ª fala do estudo, a régua para desenhar só o estudo ao reabrir um ramo (renderer/estudar-marcas.js)
    primeiraPergunta: reg ? String(reg.primeiraPergunta || '') : '',
  };
  // leva 21 (F2): estudo aberto num chat de IA por chave roda no Claude (o contexto vai por texto, sem ramo)
  const motorDoReg = reg && ESTUDO_MOTORES.includes(reg.engine) ? reg.engine : (typeof EH_PROVEDOR === 'function' && EH_PROVEDOR(origem.engine) ? 'claude' : origem.engine);
  const esforco = (reg && reg.effort) || origem.effort;
  const Q = newPane({
    estudo: E, aba, engine: motorDoReg, model: (reg && reg.model) || (motorDoReg === origem.engine ? origem.model : undefined),
    effort: esforco === 'max' ? 'xhigh' : esforco,
    mode: origem.mode === 'plan' ? (typeof MODO_NOVO !== 'undefined' ? MODO_NOVO : undefined) : origem.mode,
    serviceTier: origem.serviceTier, cwd: origem.cwd, worktree: origem.worktree,
    collaborationMode: 'default', planejar: false,
    titulo: (reg && reg.titulo) || ('Estudo: ' + curtoDoEstudo(d.trecho, 48)),
  });
  Q.nomeManual = true; Q.nomeCurto = false;
  // leva 16: o que estava na frente vai para trás (e segue respondendo); o vazio, que não tem como voltar, sai
  trazerEstudoParaFrente(Q, { descartarVazio: true, semMontar: true });
  E.abaEscondida = abaAtiva !== aba;
  // leva 16: o estudo também é origem (um trecho do pop-up abre outro estudo): as marcas dele seguem o desenho do chat
  if (typeof observarMarcasDoChat === 'function') observarMarcasDoChat(Q);
  if (reg) {
    // a sessão do estudo continua de onde parou: o próximo envio retoma ela, sem o contexto escondido
    Q.resumeId = reg.sessao; Q.forkPendente = false; Q.passarContexto = null;
    E.contexto = ESTUDO_CONTEXTOS.includes(reg.contexto) ? reg.contexto : 'texto';
    E.conversaToda = E.contexto !== 'texto';
    montarPopDeEstudo(Q);
    E.historico = carregarHistoricoDoEstudo(Q, reg);
    if (estudoVisivel(Q)) setFocus(Q);   // leva 16: o foco não pode ficar no estudo que foi para trás (o Esc pararia a IA dele)
    setTimeout(() => { if (estudoAberto === Q && estudoVisivel(Q)) estudoFocarCaixa(Q); }, 30);
    return Q;
  }
  alternarConversaToda(Q, false);       // o contexto normal: o texto estudado inteiro vai escondido na 1ª mensagem
  montarPopDeEstudo(Q);
  if (cfg.estudo && cfg.estudo.conversaToda === true) alternarConversaToda(Q, true);
  // a caixa já recebe o trecho citado e o cursor (nada é enviado sozinho: decisão 3)
  citarTrecho(Q, d.trecho);
  setTimeout(() => { if (estudoAberto === Q && estudoVisivel(Q)) estudoFocarCaixa(Q); }, 30);
  return Q;
}
function estudoFocarCaixa(Q) {
  const inp = Q && Q.el && $('.p-input', Q.el);
  if (inp) inp.focus({ preventScroll: true });
}

/* ---------------- o contexto: este texto ou a conversa toda (decisão 4) ----------------
   Só ANTES da 1ª mensagem. Claude local com número de sessão: o ramo de verdade (resumeId = a
   sessão de origem + forkPendente, o --fork-session). Codex local: thread/fork, mas só NO 1º ENVIO
   (leva 14 auditoria 9): ligar a chave marca a intenção e nada mais; antes o fork saía na hora e,
   se a pessoa desligasse a chave ou fechasse o pop-up sem escrever, sobrava um thread largado (que
   ainda aparecia na lista de conversas como cópia da origem). O resto, ou se o fork falhar:
   contexto normal com a conversa de origem em texto. */
// o que a sessão ficou sabendo, para o rótulo "Contexto: …" da linha do pop-up depois da 1ª
// mensagem: 'texto' (só este texto), 'ramo' (a conversa de verdade, por fork) ou 'resumo' (a
// conversa de origem colada em texto, quando o ramo não deu)
function definirContextoDoEstudo(Q, modo, comConversa) {
  const E = Q && Q.estudo; if (!E || !window.InstrucaoEstudo) return;
  const origem = panes.get(E.origemId) || null;
  E.contexto = modo === 'ramo' ? 'ramo' : (comConversa ? 'resumo' : 'texto');
  Q.passarContexto = window.InstrucaoEstudo.contextoDoEstudo({
    modo, fonte: E.fonte, pergunta: E.pergunta, titulo: E.tituloOrigem, trecho: E.trechos[0], origem: E.origem || undefined,
    conversa: comConversa && origem ? (origem.hist || []).map((h) => ({ quem: h.quem, texto: h.texto })) : undefined,
  });
  E.contextoEscondido = Q.passarContexto;   // leva 14 auditoria (10): o reenvio depois de um 1º envio com erro leva de novo
}
async function alternarConversaToda(Q, ligar) {
  const E = Q && Q.estudo;
  if (!E || panes.get(Q.id) !== Q || !window.InstrucaoEstudo) return false;
  if (Q.hist.length || Q.started || Q.busy || E.reaberto) return false;   // leva 14 (T4): estudo reaberto já tem a sessão dele
  const origem = panes.get(E.origemId) || null;
  E.pedidoFork = (E.pedidoFork || 0) + 1;   // um fork em voo de antes deixa de valer
  E.conversaToda = !!ligar; E.preparando = false; E.forkAdiado = null;
  Q.resumeId = null; Q.forkPendente = false;
  const repintar = () => { if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q); };
  const contexto = (modo, comConversa) => definirContextoDoEstudo(Q, modo, comConversa);
  if (!ligar || !origem) { contexto('normal', false); repintar(); return true; }
  const id = origem.sessaoId || origem.resumeId;
  const local = !NA_VPS(origem.cwd) && !NA_VPS(Q.cwd);
  const ramoPossivel = !!id && local && origem.engine === Q.engine && !(origem.forkPendente && !origem.sessaoId);
  if (!ramoPossivel) { contexto('normal', true); repintar(); return true; }
  if (Q.engine === 'claude') {
    Q.resumeId = id; Q.forkPendente = true;
    contexto('ramo', false); repintar();
    return true;
  }
  if (Q.engine !== 'codex' || !window.api || typeof window.api.sessaoFork !== 'function') { contexto('normal', true); repintar(); return true; }
  // Codex: só a intenção. O thread/fork sai no 1º envio (prepararForkDoEstudo, chamado pelo send)
  E.forkAdiado = { id, pedido: E.pedidoFork };
  contexto('ramo', false); repintar();
  return true;
}
/* Chamado pelo send() antes de tudo que usa o resumeId. Sem fork adiado, não faz nada. Com ele: faz o
   thread/fork agora, com o estudo "preparando" enquanto espera, e guarda o id novo em resumeId. O
   main esconde o fork da lista (estudo: true). Se o fork falhar, cai no resumo em texto com o aviso.
   Devolve false quando o envio não deve seguir (o pop-up fechou, a escolha mudou ou a pessoa já
   escreveu enquanto o fork vinha): o texto fica na caixa. */
async function prepararForkDoEstudo(Q) {
  const E = Q && Q.estudo;
  if (!E || !E.forkAdiado) return true;
  if (Q.hist.length || Q.resumeId) { E.forkAdiado = null; return true; }
  const { pedido } = E.forkAdiado;
  const origem = panes.get(E.origemId) || null;
  // a sessão de origem pode ter andado desde que a chave foi ligada: vale a de agora
  const id = (origem && (origem.sessaoId || origem.resumeId)) || E.forkAdiado.id;
  E.forkAdiado = null;
  E.preparando = true;
  if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);
  let r = null;
  try { r = await window.api.sessaoFork({ engine: 'codex', id, estudo: true }); } catch (e) { r = { error: String((e && e.message) || e) }; }
  if (panes.get(Q.id) !== Q || E.pedidoFork !== pedido || Q.hist.length) return false;
  E.preparando = false;
  if (r && r.id) {
    Q.resumeId = r.id;
    definirContextoDoEstudo(Q, 'ramo', false);
    if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);
    return true;
  }
  definirContextoDoEstudo(Q, 'normal', true);
  if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);
  avisoTemp(Q, 'Não deu para levar a conversa toda de verdade' + (r && r.error ? ' (' + r.error + ')' : '') + '. Levei o resumo dela.');
  return true;
}

/* ---------------- o pop-up e a pílula ---------------- */
function estudoVisivel(P) {
  const E = P && P.estudo;
  return !!E && estudoAberto === P && !E.minimizado && !E.abaEscondida && !!document.getElementById('estudoPop');
}
function estudoVisivelAgora() { return !!estudoAberto && estudoVisivel(estudoAberto); }

function estadoDoEstudo(Q) {
  const e = estadoDoPainel(Q);
  if (e.cls === 'espera') return { sinal: 'rd-espera', txt: 'precisa de você' };
  if (e.cls === 'ocupado') return { sinal: 'rd-anel', txt: 'trabalhando' };
  if (Q.nova) return { sinal: 'rd-nova', txt: 'pronto' };
  return { sinal: '', txt: '' };
}
// o sinal do cabeçalho e o texto da pílula seguem o estado do pane (chamado pelo pintarPonto)
function pintarEstadoDoEstudo(Q) {
  // auditoria R2 (5): o estudo de trás que trabalha ou respondeu acende o sinal no "Estudos (n)" do chat raiz
  if (Q && Q.estudo && typeof pintarSinalDosEstudos === 'function') pintarSinalDosEstudos(raizDoEstudo(Q));
  if (!Q || !Q.estudo || estudoAberto !== Q) return;
  const est = estadoDoEstudo(Q);
  for (const el of document.querySelectorAll('#estudoPop .ep-sinal, #estudoPilula .ep-sinal')) {
    el.className = 'ep-sinal' + (est.sinal ? ' ' + est.sinal : '');
    el.hidden = !est.sinal;
  }
  const pil = document.getElementById('estudoPilula');
  if (pil) {
    const t = $('.ep-ptxt', pil);
    if (t) t.textContent = 'Estudo' + (est.txt ? ' · ' + est.txt : '');
    pil.dataset.estado = est.sinal.replace('rd-', '');
  }
  // leva 14 (T3): botões de estudo, troca de IA, levar pro chat e a linha de contexto seguem o mesmo estado
  if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);
}
// o logo do motor e o título do cabeçalho (o motor pode trocar antes da 1ª mensagem)
function pintarCabecaDoEstudo(Q) {
  const pop = document.getElementById('estudoPop');
  if (!pop || !Q || !Q.estudo || estudoAberto !== Q) return;   // leva 16: o pop-up é do estudo em foco; um de trás não pinta nele
  const logo = $('.ep-logo', pop);
  if (logo) logo.innerHTML = svgMotor(Q.engine);
  const lp = $('#estudoPilula .ep-logo');
  if (lp) lp.innerHTML = svgMotor(Q.engine);
  const tit = $('.ep-tit', pop);
  const nome = String(Q.titulo || '').replace(/^Estudo:\s*/, '');
  if (tit) { tit.textContent = 'Estudar · ' + nome; tit.title = nome; }
  pop.setAttribute('aria-label', 'Estudar: ' + nome);
  const pil = document.getElementById('estudoPilula');
  if (pil) { pil.title = 'Voltar ao estudo: ' + nome; pil.setAttribute('aria-label', 'Voltar ao estudo: ' + nome); }
  if (typeof pintarControlesDoEstudo === 'function') pintarControlesDoEstudo(Q);   // leva 14 (T3): a IA mudou, a linha de contexto também
}

function montarPopDeEstudo(Q) {
  tirarPopDeEstudo(null);
  const pop = document.createElement('div');
  pop.id = 'estudoPop'; pop.className = 'estudo-pop';
  pop.setAttribute('role', 'dialog');
  pop.innerHTML = '<div class="ep-top"><span class="ep-logo" aria-hidden="true"></span><span class="ep-tit"></span>'
    + '<span class="ep-sinal" hidden></span>'
    + '<button class="ep-min" type="button" title="Minimizar (esc)" aria-label="Minimizar o estudo">' + ico('minus') + '</button>'
    + '<button class="ep-x" type="button" title="Fechar o estudo" aria-label="Fechar o estudo">' + ico('x') + '</button></div>'
    + '<div class="ep-alca" title="Arraste para mudar o tamanho" aria-hidden="true"></div>';
  // o corpo é o pane de verdade, entre o cabeçalho e a alça: ocupa o que sobra do pop-up
  Q.el.style.flex = '1 1 0'; Q.el.style.minHeight = '0'; Q.el.style.minWidth = '0';
  pop.insertBefore(Q.el, $('.ep-alca', pop));
  // leva 15 (E1): no celular não há mouse para puxar o canto: a alça sai (o "voltar" entra mais embaixo, depois da didática)
  if (window.SEM_ELECTRON) $('.ep-alca', pop).remove();
  const pil = document.createElement('button');
  pil.id = 'estudoPilula'; pil.type = 'button'; pil.className = 'estudo-pilula hidden';
  pil.innerHTML = '<span class="ep-logo" aria-hidden="true"></span><span class="ep-ptxt"></span><span class="ep-sinal" hidden></span>';
  document.body.appendChild(pop); document.body.appendChild(pil);

  $('.ep-min', pop).addEventListener('click', () => minimizarEstudo(Q));
  $('.ep-x', pop).addEventListener('click', () => fecharEstudo(Q));
  pil.addEventListener('click', () => mostrarEstudo(Q));
  // clicar em qualquer ponto do pop-up põe o foco nele (o pane já faz isso por conta própria; o cabeçalho não)
  pop.addEventListener('mousedown', () => { if (panes.get(Q.id) === Q) setFocus(Q); });
  $('.ep-top', pop).addEventListener('mousedown', (e) => comecarArrasteDoEstudo(e));
  if ($('.ep-alca', pop)) $('.ep-alca', pop).addEventListener('mousedown', (e) => comecarRedimensionarEstudo(e));
  /* leva 16: no celular o toque na marca é ouvido no #panes (estudar-marcas.js), e o pop-up mora no body, fora dele: a
     marca de um estudo que nasceu de dentro deste pop-up precisa do ouvinte aqui também */
  if (window.SEM_ELECTRON && typeof aoClicarNaMarca === 'function') pop.addEventListener('click', aoClicarNaMarca);
  if (!estudoOuvindoJanela) { window.addEventListener('resize', ajustarEstudoAJanela); estudoOuvindoJanela = true; }

  aplicarGeoDoEstudo(pop, limitarGeoDoEstudo(lerGeoDoEstudo() || {}));
  // leva 14 (T3): botões de estudo, linha de contexto, troca de IA e caderno (renderer/estudar-didatica.js)
  if (typeof montarDidaticaDoEstudo === 'function') montarDidaticaDoEstudo(Q, pop);
  // leva 14 (T4): "Revisar" (o baralho da T5) junto do "Salvar no caderno" (renderer/estudar-marcas.js)
  if (typeof montarRevisarDoEstudo === 'function') montarRevisarDoEstudo(Q, pop);
  /* leva 15 (E1): o "voltar" (minimiza) na ponta de cá do cabeçalho do celular, DEPOIS da didática (ela põe o menu da IA
     na frente do cabeçalho). O "−" do Mac fica no HTML e o estudar-celular.css o esconde na folha; o "voltar" some do Mac e do iPad largo. */
  if (window.SEM_ELECTRON) {
    const voltar = document.createElement('button');
    voltar.type = 'button'; voltar.className = 'ep-voltar';
    voltar.title = 'Voltar para a conversa (o estudo fica minimizado)'; voltar.setAttribute('aria-label', 'Voltar para a conversa');
    voltar.innerHTML = '<svg viewBox="0 0 16 16" class="ic" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.75 4.5L6.25 8l3.5 3.5"></path></g></svg>';   // g2-estudar: este Cockpit não tem o ícone chevron-left
    voltar.addEventListener('click', () => minimizarEstudo(Q));
    const topo = $('.ep-top', pop);
    topo.insertBefore(voltar, topo.firstChild);
  }
  pintarCabecaDoEstudo(Q);
  aplicarVisibilidadeDoEstudo(Q);
  pintarEstadoDoEstudo(Q);
  /* leva 16: o pane acabou de mudar de lugar no DOM (do #estudosFundo para cá) e um Range com as pontas dentro de um nó
     que sai do documento encolhe: as marcas dos estudos nascidos deste pop-up são refeitas */
  if (typeof marcasAgendar === 'function') marcasAgendar(Q);
  return pop;
}

/* Tira o pop-up e a pílula do body. Q = o pane que sai (zera o estudoAberto se for ele); null =
   só limpa sobras antes de montar outro. O pane em si quem remove é o closePane. */
function tirarPopDeEstudo(Q) {
  if (Q && estudoAberto && estudoAberto !== Q) return;
  estudoSoltarPilula();   // leva 15 (E1): o olho que mede a caixa do chat de origem (celular)
  const pop = document.getElementById('estudoPop'), pil = document.getElementById('estudoPilula');
  // o pane sai do pop-up ANTES: quem chama o closePane ainda precisa do P.el para tirar do DOM
  if (pop && Q && Q.el && pop.contains(Q.el)) pop.removeChild(Q.el);
  // leva 16: sobra de outro estudo ainda vivo dentro do pop-up (nunca deveria): vai para o fundo, não morre com o pop-up
  if (pop) for (const el of [...pop.querySelectorAll(':scope > .pane')]) {
    const dono = [...panes.values()].find((q) => q.el === el);
    if (dono && dono.estudo) estudoFundo().appendChild(el);
  }
  if (pop) pop.remove();
  if (pil) pil.remove();
  if (Q) estudoAberto = null;
}

/* leva 14 auditoria (5): o que o estudo abriu por cima do pane (visor com arquivo, site ou mini
   página; a janelinha do pane; o "Mais detalhes") sai junto quando o pop-up some. Antes só os menus
   saíam: trocar de aba e voltar devolvia um visor aberto e vazio por cima do pane, e o "Mais
   detalhes" ficava solto na tela com o pop-up minimizado. */
function limparFolhasDoEstudo(Q) {
  if (!Q || !Q.el) return;
  try { fecharVisor(Q); } catch (_) {}
  try { const m = $('.p-modal', Q.el); if (m && !m.classList.contains('hidden')) fecharModal(Q); } catch (_) {}
  try { if (typeof Q.fecharDetalhes === 'function') Q.fecharDetalhes(); } catch (_) {}
}

/* Quem aparece: pop-up (nem minimizado nem de outra aba), pílula (minimizado, na aba de origem).
   O que some solta o microfone do estudo e guarda o ponto de leitura; o que volta devolve. */
function aplicarVisibilidadeDoEstudo(Q) {
  const E = Q && Q.estudo;
  const pop = document.getElementById('estudoPop'), pil = document.getElementById('estudoPilula');
  if (!E || !pop || estudoAberto !== Q) return;
  const visivel = !E.minimizado && !E.abaEscondida;
  const eraVisivel = !pop.classList.contains('hidden');
  if (eraVisivel && !visivel) {
    guardarRolagem(Q);
    vozSoltar(Q, { guardarTexto: true, guardarAudio: true });   // o microfone do estudo apaga junto com o pop-up
    const menu = $('.p-modal', Q.el);
    if (menu && menu.classList.contains('como-menu') && !menu.classList.contains('hidden')) fecharMenus();
    limparFolhasDoEstudo(Q);
  }
  pop.classList.toggle('hidden', !visivel);
  if (pil) pil.classList.toggle('hidden', !(E.minimizado && !E.abaEscondida));
  // leva 15 (E1): na folha do celular a pílula mede a caixa de escrever do chat de origem e fica logo acima dela
  if (pil && E.minimizado && !E.abaEscondida && estudoEmFolha()) estudoLigarPilula(); else estudoSoltarPilula();
  if (visivel) {
    aplicarGeoDoEstudo(pop, limitarGeoDoEstudo(geoAtualDoEstudo(pop)));
    if (!eraVisivel) requestAnimationFrame(() => {
      if (panes.get(Q.id) !== Q) return;
      if (Q.precisaRolar) { Q.precisaRolar = false; Q.chat.scrollTop = Q.chat.scrollHeight; } else devolverRolagem(Q);
    });
  }
  pintarEstadoDoEstudo(Q);
  avisarQuemEspera();   // minimizado com um pedido de autorização: a faixa de avisos chama a pessoa de volta
}
/* ---------------- a pílula no celular (leva 15, E1) ----------------
   No Mac a pílula fica 100 px acima do chão (estudar.css). No celular a caixa de escrever do chat de origem ocupa o
   rodapé, cresce com o que a pessoa digita e sobe junto com o teclado: 100 px fixos cobririam ela. Aqui a pílula mede
   a caixa (um ResizeObserver, mais o resize da janela e o do visualViewport, que é o que o teclado mexe) e fica
   ESTUDO_PILULA_FOLGA px acima do topo dela. Só roda com o estudo minimizado e na folha do celular. */
let estudoOlhoPilula = null;       // { olho } enquanto a pílula do celular está à vista (o ResizeObserver da caixa de escrever da origem)
function estudoPosicionarPilula() {
  const pil = document.getElementById('estudoPilula'), Q = estudoAberto;
  if (!pil || !Q || !Q.estudo) return;
  if (!estudoEmFolha()) { pil.style.bottom = ''; return; }
  const origem = raizDoEstudo(Q);   // leva 16: a caixa à vista é a do chat raiz (a origem pode ser outro estudo, atrás)
  const caixa = origem && origem.el && $('.pane-cmp', origem.el);
  const r = caixa ? caixa.getBoundingClientRect() : null;
  // sem caixa à vista (a aba da origem está escondida) a pílula fica onde o CSS a pôs
  if (!r || !(r.height > 0)) { pil.style.bottom = ''; return; }
  pil.style.bottom = Math.max(ESTUDO_PILULA_FOLGA, Math.round(window.innerHeight - r.top + ESTUDO_PILULA_FOLGA)) + 'px';
}
function estudoLigarPilula() {
  estudoPosicionarPilula();
  if (estudoOlhoPilula) return;
  const Q = estudoAberto, origem = Q && Q.estudo ? raizDoEstudo(Q) : null;
  const caixa = origem && origem.el && $('.pane-cmp', origem.el);
  const olho = typeof ResizeObserver === 'function' && caixa ? new ResizeObserver(estudoPosicionarPilula) : null;
  if (olho) olho.observe(caixa);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', estudoPosicionarPilula);
  estudoOlhoPilula = { olho };
}
function estudoSoltarPilula() {
  if (!estudoOlhoPilula) return;
  if (estudoOlhoPilula.olho) estudoOlhoPilula.olho.disconnect();
  if (window.visualViewport) window.visualViewport.removeEventListener('resize', estudoPosicionarPilula);
  estudoOlhoPilula = null;
  const pil = document.getElementById('estudoPilula');
  if (pil) pil.style.bottom = '';
}

/* Trocou de aba: o pop-up e a pílula do estudo só aparecem na aba de origem. Na aba que sai, a mini
   página do estudo fecha (é um processo; o mpSincronizar só olha a .espaco.oculta, que o pop-up não tem). */
function esconderEstudosDeOutraAba(A) {
  if (typeof cancelarAberturaDaMarca === 'function') cancelarAberturaDaMarca();   // leva 14 checagem (C6): trocou de aba dentro do prazo do clique na marca: não abre o estudo escondido
  for (const Q of [...panes.values()]) {
    if (!Q.estudo) continue;
    const daqui = !!A && Q.aid === A.id;
    const mudou = !!Q.estudo.abaEscondida === daqui;
    Q.estudo.abaEscondida = !daqui;
    if (!daqui && mudou) { try { Q.fecharMini?.(); } catch (_) {} }
    aplicarVisibilidadeDoEstudo(Q);
  }
  /* leva 16: cada aba tem o estudo em foco dela. O da frente é de outra aba e esta tem estudos vivos: o de lá vai para
     trás como estava (minimizado ou não) e o último visto daqui vem para a frente, também como estava. */
  const frente = estudoNaFrente();
  if (A && (!frente || frente.aid !== A.id)) {
    const daAba = estudosVivos().filter((q) => q.aid === A.id).sort((a, b) => (b.estudo.vistoEm || 0) - (a.estudo.vistoEm || 0))[0];
    if (daAba) trazerEstudoParaFrente(daAba, { manterEstado: true });
  }
  if (typeof marcasAgendarTodas === 'function') marcasAgendarTodas();   // leva 14 (T4): trocou de aba, as marcas do chat que voltou se conferem
}
function minimizarEstudo(Q) {
  const E = Q && Q.estudo;
  if (!E || estudoAberto !== Q) return;
  E.minimizado = true;
  aplicarVisibilidadeDoEstudo(Q);
  // o foco volta para o chat de origem (quem digita depois escreve lá, não num pop-up escondido). Leva 16: o chat raiz
  // (a origem pode ser outro estudo, que está atrás)
  const origem = raizDoEstudo(Q);
  if (focusPane === Q && typeof leitorReceberFoco === 'function' && leitorReceberFoco()) return;   // leva 17: idem o estudoDevolverFoco
  if (focusPane === Q && origem && abaDe(origem) === abaAtiva) {
    /* leva 15 auditoria (P1-1): origem solta numa janela separada não recebe o foco da principal (o Esc, o
       ⌘W e o ⌘K daqui agiriam no chat da filha): o foco vai para um chat da faixa */
    if (typeof estaSolta === 'function' && estaSolta(origem)) jsFocoParaAFaixa(); else setFocus(origem);
  }
}
function mostrarEstudo(Q) {
  const E = Q && Q.estudo;
  if (!E || panes.get(Q.id) !== Q) return;
  E.minimizado = false;
  // leva 16: um estudo de trás (a marca, o "Estudos (n)", a faixa de avisos) vem para a frente; o da frente vai para trás
  if (estudoAberto !== Q) {
    const frente = estudoNaFrente();
    // o da frente é de OUTRA aba (a faixa de avisos chamou daqui): ele fica como estava, para quando a pessoa voltar lá
    trazerEstudoParaFrente(Q, { descartarVazio: true, manterEstado: !!frente && frente.aid !== Q.aid });
  }
  const A = abaDe(Q);
  if (A && abaAtiva !== A) ativarAbaProjeto(A);   // esconderEstudosDeOutraAba(A) devolve o pop-up
  else { E.abaEscondida = false; aplicarVisibilidadeDoEstudo(Q); }
  setFocus(Q);
  estudoFocarCaixa(Q);
}

// fechar o estudo = fechar o pane (o closePane pergunta se estiver trabalhando e tira o pop-up e a pílula)
function fecharEstudo(Q) { return Q && Q.estudo ? closePane(Q.id) : undefined; }
/* o estudo é satélite do chat de origem: sai junto, sem segunda pergunta (o closePane de quem sai já perguntou) */
/* leva 16: todos os estudos da árvore daquele chat (o estudo nascido de dentro de outro estudo também), de uma vez e
   sem promover ninguém para a frente no meio */
function fecharEstudosDe(P) {
  if (!P || P.estudo) return;
  estudoFechandoEmLote = true;
  try { for (const Q of [...panes.values()]) if (Q.estudo && (Q.estudo.raizId || Q.estudo.origemId) === P.id) closePane(Q.id, true); }
  finally { estudoFechandoEmLote = false; }
}
function fecharEstudosDaAba(A) {
  if (!A) return;
  estudoFechandoEmLote = true;
  try { for (const Q of [...panes.values()]) if (Q.estudo && Q.aid === A.id) closePane(Q.id, true); }
  finally { estudoFechandoEmLote = false; }
}

/* ---------------- tamanho e lugar ---------------- */
function lerGeoDoEstudo() {
  try {
    const g = JSON.parse(localStorage.getItem(ESTUDO_GEO) || 'null');
    return g && typeof g === 'object' ? g : null;
  } catch (_) { return null; }
}
function guardarGeoDoEstudo(g) {
  try { localStorage.setItem(ESTUDO_GEO, JSON.stringify({ x: g.x, y: g.y, w: g.w, h: g.h })); } catch (_) {}
}
// a borda de baixo da barra de cima: o pop-up nunca sobe por cima dela
function topoDoEstudo() {
  const area = document.getElementById('panes');
  const t = area ? Math.round(area.getBoundingClientRect().top) : 0;
  return Math.max(8, t || 52);
}
/* Os números moram no style do próprio pop-up (quem os põe é o aplicarGeoDoEstudo): escondido ele
   mede 0x0, e ler o retângulo na hora de voltar jogaria o tamanho de volta para o padrão. */
function geoAtualDoEstudo(pop) {
  return { x: parseFloat(pop.style.left), y: parseFloat(pop.style.top), w: parseFloat(pop.style.width), h: parseFloat(pop.style.height) };
}
/* Largura 560 (mínimo 400, máximo 90% da janela), altura 78% da janela (mínimo 360), encostado à
   direita abaixo da barra de cima; sempre inteiro dentro da janela, inclusive depois de um resize. */
function limitarGeoDoEstudo(g) {
  const W = window.innerWidth, H = window.innerHeight, topo = topoDoEstudo();
  const minW = Math.min(ESTUDO_LARGURA_MIN, W - 16);
  const maxW = Math.max(minW, Math.floor(W * 0.9));
  const w = Math.round(Math.min(maxW, Math.max(minW, Number(g.w) || ESTUDO_LARGURA)));
  const minH = Math.min(ESTUDO_ALTURA_MIN, Math.max(120, H - topo - 8));
  const maxH = Math.max(minH, H - topo - 8);
  const h = Math.round(Math.min(maxH, Math.max(minH, Number(g.h) || Math.round(H * 0.78))));
  const xBase = Number.isFinite(g.x) ? g.x : W - w - 16;
  const yBase = Number.isFinite(g.y) ? g.y : topo + 8;
  const x = Math.round(Math.min(Math.max(8, xBase), Math.max(8, W - w - 8)));
  const y = Math.round(Math.min(Math.max(topo, yBase), Math.max(topo, H - h - 8)));
  return { x, y, w, h };
}
function aplicarGeoDoEstudo(pop, g) {
  pop.style.left = g.x + 'px'; pop.style.top = g.y + 'px';
  pop.style.width = g.w + 'px'; pop.style.height = g.h + 'px';
}
function ajustarEstudoAJanela() {
  const pop = document.getElementById('estudoPop');
  if (estudoOlhoPilula) estudoPosicionarPilula();   // leva 15 (E1): girou o celular: a caixa de escrever mudou de lugar
  if (!pop || pop.classList.contains('hidden')) return;
  aplicarGeoDoEstudo(pop, limitarGeoDoEstudo(geoAtualDoEstudo(pop)));
}
/* Arrastar pelo cabeçalho e redimensionar pelo canto: o mesmo molde do makeSplitter (ouvintes no
   window, cursor no body). Ao soltar, lugar e tamanho vão para o localStorage. */
function estudoGesto(e, cursor, calcular) {
  const pop = document.getElementById('estudoPop');
  // leva 15 (E1): no celular não se arrasta nem se redimensiona (o "mousedown" que o iOS inventa depois de um toque no título
  // não pode virar gesto nem gravar um lugar no localStorage)
  if (!pop || e.button !== 0 || window.SEM_ELECTRON) return;
  e.preventDefault();
  const ini = geoAtualDoEstudo(pop), x0 = e.clientX, y0 = e.clientY;
  pop.classList.add('arrastando');
  document.body.style.cursor = cursor;
  const mover = (ev) => aplicarGeoDoEstudo(pop, limitarGeoDoEstudo(calcular(ini, ev.clientX - x0, ev.clientY - y0)));
  const fim = () => {
    window.removeEventListener('mousemove', mover); window.removeEventListener('mouseup', fim); window.removeEventListener('blur', fim);
    document.body.style.cursor = '';
    pop.classList.remove('arrastando');
    if (pop.isConnected) guardarGeoDoEstudo(geoAtualDoEstudo(pop));
  };
  window.addEventListener('mousemove', mover); window.addEventListener('mouseup', fim); window.addEventListener('blur', fim);
}
function comecarArrasteDoEstudo(e) {
  if (e.target.closest && e.target.closest('button')) return;
  estudoGesto(e, 'grabbing', (g, dx, dy) => ({ x: g.x + dx, y: g.y + dy, w: g.w, h: g.h }));
}
function comecarRedimensionarEstudo(e) {
  estudoGesto(e, 'nwse-resize', (g, dx, dy) => ({ x: g.x, y: g.y, w: g.w + dx, h: g.h + dy }));
}

/* ---------------- sair da frente do trecho ----------------
   Leva 14 (acabamento, 25/10/2026): o pop-up abre no lugar que a pessoa deixou da última vez, e esse
   lugar pode cair exatamente em cima do texto que ela acabou de selecionar para estudar. Ao ABRIR pelo
   Estudar (e ao reabrir pela marca) o pop-up confere isso: se cruza o retângulo do trecho, vai para o lado
   com mais espaço livre (esquerda ou direita dele), com o mesmo tamanho e dentro da janela; se não
   cabe de nenhum lado sem cobrir, fica onde estava. Só acontece na abertura: arrastar é com a pessoa. E
   só mexe na tela (aplicarGeoDoEstudo): o lugar guardado no localStorage continua o que ela arrastou,
   porque só o arrastar e o redimensionar guardam (estudoGesto). */
const ESTUDO_FOLGA = 12;    // px de ar entre o pop-up e o trecho quando ele sai do caminho

// o retângulo (na janela) de um Range/elemento ou de um DOMRect; null se não tem corpo (nó que saiu da tela, seleção vazia)
function estudoRetanguloDe(fonte) {
  try {
    const r = fonte && typeof fonte.getBoundingClientRect === 'function' ? fonte.getBoundingClientRect() : fonte;
    if (!r || typeof r !== 'object') return null;
    const ret = { left: Number(r.left), top: Number(r.top), right: Number(r.right), bottom: Number(r.bottom) };
    return Object.values(ret).every(Number.isFinite) && ret.right > ret.left && ret.bottom > ret.top ? ret : null;
  } catch (_) { return null; }
}
/* Pura. Onde o pop-up g = {x, y, w, h} fica na horizontal para NÃO cobrir `ret`: null se ele já não cobre
   ou se não cabe de nenhum lado; senão { x, lado }. Entre os lados em que a largura inteira cabe (ela não
   muda), ganha o de mais espaço livre (empate: a direita, a casa dele), colado no trecho com ESTUDO_FOLGA
   de ar e com a mesma margem de 8 px da janela que o limitarGeoDoEstudo usa. */
function posicaoSemCobrir(g, ret, larguraDaJanela) {
  const cruza = g.x < ret.right && g.x + g.w > ret.left && g.y < ret.bottom && g.y + g.h > ret.top;
  if (!cruza) return null;
  const minX = 8, maxX = larguraDaJanela - g.w - 8;
  const livreEsq = ret.left - minX, livreDir = (larguraDaJanela - 8) - ret.right;
  const cabeEsq = livreEsq >= g.w, cabeDir = livreDir >= g.w;
  if (!cabeEsq && !cabeDir) return null;
  if (cabeEsq && (!cabeDir || livreEsq > livreDir)) return { x: Math.max(minX, Math.floor(ret.left - ESTUDO_FOLGA - g.w)), lado: 'esquerda' };
  return { x: Math.min(maxX, Math.ceil(ret.right + ESTUDO_FOLGA)), lado: 'direita' };
}
function estudoSairDoCaminho(Q, ret) {
  const pop = document.getElementById('estudoPop');
  if (!ret || !pop || !Q || estudoAberto !== Q) return false;
  if (estudoEmFolha()) return false;   // leva 15 (E1): a folha do celular ocupa a tela toda, não há lado para onde sair
  const g = limitarGeoDoEstudo(geoAtualDoEstudo(pop));
  const novo = posicaoSemCobrir(g, ret, window.innerWidth);
  if (!novo) return false;
  aplicarGeoDoEstudo(pop, limitarGeoDoEstudo({ ...g, x: novo.x }));
  return true;
}
