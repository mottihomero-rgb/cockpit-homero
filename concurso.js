'use strict';
/* ================= concurso de agentes (leva 9, 3d — 14/10/2026) =================
   Pedido do dono: a MESMA tarefa para o Claude e o Codex, lado a lado, cada um na sua branch,
   e no fim ele escolhe a melhor. Aqui mora a parte do git; a tela (renderer/app.js) abre os dois
   chats, manda a mensagem e mostra o Comparar.

   Decisão (justificada): cada lado ganha um worktree PRÓPRIO criado pelo Cockpit — o "-w" do
   Claude (leva 10.5) não serve, porque o Codex não tem nada igual e os dois precisam partir do
   MESMO commit para a comparação ser justa. Os dois moram onde o Claude já põe os dele
   (<repo>/.claude/worktrees/concurso-<id>-<motor>, branch concurso-<id>-<motor>), e a pasta
   .claude/worktrees/ entra no .git/info/exclude do repositório (arquivo local, fora do commit)
   para a pasta principal não aparecer "suja" no git dele.
   Pasta sem git: não há como isolar nem separar quem mexeu em quê; a tela pergunta antes e os
   dois rodam na mesma pasta (bom para pergunta e texto).

   Tudo que vem da tela é conferido aqui: o número da rodada tem formato fixo, o caminho a
   resumir ou apagar tem de ser EXATAMENTE um worktree de concurso dentro do repositório, e a
   branch tem de ser a daquele caminho. Nada passa por shell (rodar = spawn com lista de
   argumentos). Este arquivo não fala com o IPC: o main registra os canais só para a janela
   do Mac (fora do HANDLERS do celular).

   Worktree órfã (pendência da auditoria da leva 9): fechar um chat do concurso no meio deixava
   pasta e branch para trás. Cada lado criado entra num REGISTRO (concursos.json na pasta de
   dados, via dep.lerRegistro/gravarRegistro). Fechar o chat (fecharLado) ou abrir o app com o
   lado sem nenhum chat que o use (limparOrfaos): sem mudança nenhuma (nem commit novo, nem
   arquivo alterado ou novo, e a branch ainda no commit de partida), a pasta e a branch saem em
   silêncio; com mudança, ficam e a tela deixa um recado dizendo onde. O lado sai do registro
   nos dois casos (o que ficou passou a ser dele) e também quando é descartado ou escolhido no
   "Ficar com este". Só o registro é limpo sozinho: worktree que não nasceu aqui nunca é tocada. */
const path = require('path');
const { ehCaminhoDeRede, RECADO_REDE_ARQUIVO } = require('./debate-rede');

const RE_ID = /^\d{8}-\d{4}-[a-z0-9]{1,3}$/;
/* Windows: o git devolve "C:/Users/..." (barra normal) e o disco não diferencia maiúscula de
   minúscula ("c:\" e "C:\" são a mesma pasta). Sem isto o caminho que veio do git nunca batia
   com o montado pelo path.join e TODO lado era "fora do concurso". No Mac nada muda: lá o
   path.resolve não mexe num caminho absoluto já limpo e a comparação continua exata. */
const EH_WIN = process.platform === 'win32';
const chaveCaminho = (p) => { const r = path.resolve(String(p || '')); return EH_WIN ? r.toLowerCase() : r; };
const mesmoCaminho = (a, b) => chaveCaminho(a) === chaveCaminho(b);
const MOTORES = ['claude', 'codex'];
const PASTA_WT = path.join('.claude', 'worktrees');
/* leva 11 (3): o Time de agentes reaproveita tudo isto para dar a cada ajudante a sua cópia.
   Lá o lado não é o motor (dois ajudantes podem ser Claude), é a parte: p1, p2, p3; e o nome
   começa com "time-" em vez de "concurso-". As mesmas conferências valem para os dois tipos. */
const TIPOS = { concurso: MOTORES, time: ['p1', 'p2', 'p3'] };
const nomeDoLado = (id, motor, tipo = 'concurso') => (tipo === 'time' ? 'time-' : 'concurso-') + id + '-' + motor;

/* dep: { rodar(bin, args, ms) → { err, out, errout }, ehRemoto(cwd), lerArquivo, gravarArquivo,
   existe(caminho), lerRegistro() → [lados], gravarRegistro([lados]), agora() → ms,
   pastaEmUso(caminho, sessaoId?) → Promise<bool> (um claude/codex de FORA do Cockpit — o
   Terminal — trabalhando dentro da pasta) } */
const RECENTE_MS = 10 * 60 * 1000;   // cópia criada há menos disto nunca é sobra (o chat pode estar nascendo)
function criarConcurso(dep) {
  /* pasta de REDE (\\servidor\x) nunca chega ao git -C: no Windows só encostar já entrega o hash NTLM. Vale para toda
     função daqui (repo/caminho vêm da tela e do celular); sem rodar processo e sem tocar o disco. */
  const git = (args, ms = 20000) => (args[0] === '-C' && ehCaminhoDeRede(args[1])
    ? Promise.resolve({ err: new Error(RECADO_REDE_ARQUIVO), out: '', errout: RECADO_REDE_ARQUIVO })
    : dep.rodar('git', args, ms));
  const linhas = (t) => String(t || '').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
  const RE_BASE = /^[0-9a-f]{7,64}$/i;

  /* ---- o registro dos lados criados aqui ---- */
  function lerRegistro() {
    try { const r = dep.lerRegistro ? dep.lerRegistro() : []; return Array.isArray(r) ? r.filter((x) => x && typeof x === 'object') : []; }
    catch { return []; }
  }
  function gravarRegistro(lista) { try { if (dep.gravarRegistro) dep.gravarRegistro(lista.slice(-200)); } catch {} }
  const agora = () => (dep.agora ? dep.agora() : Date.now());
  // um claude/codex do Terminal ainda trabalha nesta pasta? Na dúvida (a conferência falhou), sim
  async function emUsoNoTerminal(caminho, sessaoId) {
    if (!dep.pastaEmUso) return false;
    try { return (await dep.pastaEmUso(caminho, sessaoId)) !== false; } catch { return true; }
  }
  function registrar(lado) {
    const lista = lerRegistro().filter((x) => !mesmoCaminho(x.caminho, lado.caminho));
    lista.push(lado);
    gravarRegistro(lista);
  }
  function tirarDoRegistro(caminho) {
    const lista = lerRegistro();
    const resto = lista.filter((x) => !mesmoCaminho(x.caminho, caminho));
    if (resto.length !== lista.length) gravarRegistro(resto);
  }

  async function raizDoRepo(cwd) {
    const r = await git(['-C', cwd, 'rev-parse', '--show-toplevel'], 8000);
    // path.resolve: no Windows "C:/x/y" vira "C:\\x\\y", igual ao que o path.join monta
    const raiz = r.err ? '' : String(r.out || '').trim();
    return raiz ? path.resolve(raiz) : '';
  }
  // o caminho é um dos worktrees de concurso deste repositório? devolve { id, motor } ou null
  function ladoDoCaminho(repo, caminho) {
    if (typeof repo !== 'string' || typeof caminho !== 'string' || !path.isAbsolute(repo) || !path.isAbsolute(caminho)) return null;
    const pasta = path.join(path.resolve(repo), PASTA_WT);
    if (!mesmoCaminho(path.dirname(path.resolve(caminho)), pasta)) return null;
    const m = /^(concurso|time)-(\d{8}-\d{4}-[a-z0-9]{1,3})-(claude|codex|p[1-3])$/.exec(path.basename(caminho));
    if (!m || !TIPOS[m[1]].includes(m[3])) return null;
    return { tipo: m[1], id: m[2], motor: m[3] };
  }
  const branchDoLado = (lado) => nomeDoLado(lado.id, lado.motor, lado.tipo);
  function excluirDoGit(repo) {
    try {
      const arq = path.join(repo, '.git', 'info', 'exclude');
      const atual = dep.lerArquivo ? (dep.lerArquivo(arq) || '') : '';
      if (/^\/?\.claude\/worktrees\/?$/m.test(atual)) return;
      dep.gravarArquivo && dep.gravarArquivo(arq, atual + (atual && !atual.endsWith('\n') ? '\n' : '')
        + '# Cockpit: worktrees dos concursos e do "Abrir em worktree"\n.claude/worktrees/\n');
    } catch { /* sem o exclude a pasta só aparece como não rastreada: não impede nada */ }
  }

  /* tipo 'time' + lados (['p1','p2'] ou ['p1','p2','p3']): uma cópia por ajudante do Time */
  async function criar({ cwd, id, tipo, lados: pedidos } = {}) {
    if (!RE_ID.test(String(id || ''))) return { error: 'número de concurso inválido' };
    const ehTime = tipo === 'time';
    const nomes = ehTime ? TIPOS.time.slice(0, Array.isArray(pedidos) ? pedidos.length : 0) : MOTORES;
    if (ehTime && (nomes.length < 2 || pedidos.some((x, i) => x !== TIPOS.time[i]))) return { error: 'partes do time inválidas' };
    if (typeof cwd === 'string' && ehCaminhoDeRede(cwd)) return { error: RECADO_REDE_ARQUIVO };
    if (!cwd || typeof cwd !== 'string' || (dep.ehRemoto && dep.ehRemoto(cwd))) return { error: ehTime ? 'O time só ganha cópias em pasta deste Mac.' : 'O concurso só roda em pasta deste Mac.' };
    const repo = await raizDoRepo(cwd);
    if (!repo) return { semGit: true };
    const base = await git(['-C', repo, 'rev-parse', 'HEAD'], 8000);
    if (base.err) return { error: 'O repositório desta pasta ainda não tem nenhum commit: ' + (ehTime ? 'as cópias' : 'os dois') + ' não teriam de onde partir.' };
    const commit = String(base.out || '').trim();
    const sujo = linhas((await git(['-C', repo, 'status', '--porcelain'], 10000)).out).length > 0;
    excluirDoGit(repo);
    const lados = {};
    for (const motor of nomes) {
      const branch = nomeDoLado(id, motor, ehTime ? 'time' : 'concurso');
      const caminho = path.join(repo, PASTA_WT, branch);
      const r = await git(['-C', repo, 'worktree', 'add', '-b', branch, caminho, commit], 60000);
      if (r.err) {
        // o primeiro lado já nasceu: desfaz para não deixar meio concurso para trás
        for (const feito of Object.values(lados)) await desfazerLado(repo, feito.caminho, feito.branch);
        const quem = ehTime ? 'da parte ' + motor.slice(1) : 'do ' + (motor === 'claude' ? 'Claude' : 'Codex');
        return { error: 'Não consegui criar a branch ' + quem + ': '
          + (String(r.errout || r.err.message || r.err).trim().split('\n').pop() || 'erro do git').slice(0, 200) };
      }
      lados[motor] = { caminho, branch };
    }
    for (const motor of nomes) registrar({ repo, caminho: lados[motor].caminho, branch: lados[motor].branch, base: commit, id, motor, tipo: ehTime ? 'time' : undefined, criadoEm: agora() });
    return { repo, base: commit, sujo, lados };
  }

  async function desfazerLado(repo, caminho, branch) {
    await git(['-C', repo, 'worktree', 'remove', '--force', caminho], 30000);
    return git(['-C', repo, 'branch', '-D', branch], 10000);
  }

  /* o que o lado mudou desde o commit de partida: o que foi commitado E o que está só na pasta,
     mais os arquivos novos que o git ainda não conhece */
  async function resumo({ repo, caminho, base } = {}) {
    const lado = ladoDoCaminho(repo, caminho);
    if (!lado) return { error: 'caminho fora do concurso' };
    if (!/^[0-9a-f]{7,64}$/i.test(String(base || ''))) return { error: 'commit de partida inválido' };
    // --no-renames: renomear vira "apagou um + criou outro", e cada linha tem um caminho só
    const ns = await git(['-C', caminho, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--numstat', base], 20000);
    if (ns.err) return { error: 'Não consegui ler o que mudou nesta branch (a pasta dela ainda existe?).' };
    const st = await git(['-C', caminho, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-status', base], 20000);
    const estados = new Map();
    for (const l of linhas(st.out)) { const i = l.indexOf('\t'); if (i > 0) estados.set(l.slice(i + 1), l.charAt(0)); }
    const arquivos = [];
    for (const l of linhas(ns.out)) {
      const [mais, menos, ...resto] = l.split('\t');
      const nome = resto.join('\t');
      // binário vem com "-" no lugar dos números
      arquivos.push({ estado: estados.get(nome) || 'M', nome, mais: Number(mais) || 0, menos: Number(menos) || 0 });
    }
    const novos = await git(['-C', caminho, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'], 20000);
    for (const nome of linhas(novos.out)) arquivos.push({ estado: 'A', nome, mais: 0, menos: 0, novo: true });
    return { motor: lado.motor, branch: branchDoLado(lado), arquivos: arquivos.slice(0, 500), total: arquivos.length };
  }

  // "Ficar com este": o OUTRO lado sai (pasta e branch). Só depois do OK dele, na tela.
  async function descartar({ repo, caminho, branch } = {}) {
    const lado = ladoDoCaminho(repo, caminho);
    if (!lado || branch !== branchDoLado(lado)) return { error: 'branch fora do concurso' };
    const r = await desfazerLado(path.resolve(repo), path.resolve(caminho), branch);
    if (r.err && !/not found|não encontrad/i.test(String(r.errout || ''))) {
      return { error: 'A pasta saiu, mas a branch ficou: ' + String(r.errout || r.err.message || '').trim().split('\n').pop().slice(0, 200) };
    }
    tirarDoRegistro(caminho);
    return { ok: true };
  }

  // "Ficar com este": o vencedor agora é trabalho dele, não um lado órfão a limpar
  function escolhido({ caminho } = {}) {
    if (typeof caminho === 'string' && caminho) tirarDoRegistro(caminho);
    return { ok: true };
  }

  /* o lado mudou alguma coisa desde o commit de partida? Na dúvida (git falhou, branch trocada,
     HEAD solto) conta como mudou: apagar é o que não tem volta. */
  async function mudancaDoLado(caminho, branch, base) {
    const head = await git(['-C', caminho, 'rev-parse', 'HEAD'], 8000);
    if (head.err) return 'não consegui ler a pasta';
    if (String(head.out || '').trim().toLowerCase() !== String(base).toLowerCase()) return 'tem commit novo';
    const ramo = await git(['-C', caminho, 'symbolic-ref', '--short', '-q', 'HEAD'], 8000);
    if (ramo.err || String(ramo.out || '').trim() !== branch) return 'a pasta está em outra branch';
    const ref = await git(['-C', caminho, 'rev-parse', '--verify', '-q', 'refs/heads/' + branch], 8000);
    if (ref.err || String(ref.out || '').trim().toLowerCase() !== String(base).toLowerCase()) return 'a branch andou';
    // arquivo alterado, apagado ou novo (os ignorados pelo .gitignore, como node_modules, não contam)
    const st = await git(['-C', caminho, 'status', '--porcelain', '--untracked-files=all'], 15000);
    if (st.err) return 'não consegui ler o que mudou';
    if (linhas(st.out).length) return 'tem arquivo mudado';
    return '';
  }

  /* fechou o chat de um lado (ou ele ficou órfão): sem mudança → pasta e branch saem em
     silêncio; com mudança → ficam, e quem chamou deixa o recado. Devolve
     { removido } | { mantido, caminho, branch, motivo } | { sumiu } | { error }. */
  async function fecharLado({ repo, caminho, branch, base, conferirTerminal, sessaoId } = {}) {
    const lado = ladoDoCaminho(repo, caminho);
    if (!lado || branch !== branchDoLado(lado)) return { error: 'branch fora do concurso' };
    if (!RE_BASE.test(String(base || ''))) return { error: 'commit de partida inválido' };
    const r = path.resolve(repo), c = path.resolve(caminho);
    const existe = dep.existe ? dep.existe(c) : true;
    /* auditoria leva 11: chat fechado enquanto estava no Terminal. O claude/codex de lá pode estar
       trabalhando DENTRO da cópia: com ele vivo, nada sai (nem do registro: a limpeza tenta de novo
       depois). Sem ninguém lá, segue o caminho de sempre. */
    if (conferirTerminal && existe && await emUsoNoTerminal(c, typeof sessaoId === 'string' ? sessaoId : '')) return { emUso: true, caminho: c, branch };
    if (!existe) {
      // a pasta já não existe (apagada à mão): só arruma o git, e a branch só sai se ainda
      // estiver no commit de partida (update-ref confere e apaga de uma vez)
      await git(['-C', r, 'worktree', 'prune'], 15000);
      await git(['-C', r, 'update-ref', '-d', 'refs/heads/' + branch, base], 8000);
      tirarDoRegistro(c);
      return { sumiu: true };
    }
    const motivo = await mudancaDoLado(c, branch, base);
    if (motivo) { tirarDoRegistro(c); return { mantido: true, caminho: c, branch, repo: r, motivo }; }
    // sem --force: se algo mudou entre a conferência e agora, o próprio git recusa
    const rm = await git(['-C', r, 'worktree', 'remove', c], 30000);
    if (rm.err) {
      tirarDoRegistro(c);
      return { mantido: true, caminho: c, branch, repo: r, motivo: 'o git não deixou apagar a pasta' };
    }
    await git(['-C', r, 'update-ref', '-d', 'refs/heads/' + branch, base], 8000);
    tirarDoRegistro(c);
    return { removido: true };
  }

  /* abertura do app: lado registrado que nenhum chat usa (emUso = pastas dos chats abertos e
     guardados, e os caminhos de concurso deles). Devolve o que sobrou com trabalho dentro. */
  /* auditoria leva 11: três casos que NÃO são sobra, mesmo sem chat aberto usando a pasta:
       - cópia criada há menos de 10 minutos (o "Começar" do time ou o concurso ainda abrindo os
         chats; o config com eles pode não ter sido gravado ainda);
       - cópia de um time ou concurso ainda ativo no config (idsAtivos: o líder vai juntar a
         resposta do ajudante que fechou);
       - pasta com um claude/codex do Terminal trabalhando dentro. */
  async function limparOrfaos({ emUso, idsAtivos } = {}) {
    const usados = (Array.isArray(emUso) ? emUso : []).filter((x) => typeof x === 'string' && x).map(chaveCaminho);
    const usa = (c) => { const k = chaveCaminho(c); return usados.some((u) => u === k || u.startsWith(k + path.sep)); };
    const ativos = new Set((Array.isArray(idsAtivos) ? idsAtivos : []).filter((x) => typeof x === 'string' && RE_ID.test(x)));
    const sobrou = [];
    let removidos = 0, mantidos = 0;
    for (const x of lerRegistro()) {
      const c = path.resolve(String(x.caminho || ''));
      if (!x.caminho || usa(c)) continue;
      if (dep.ehRemoto && dep.ehRemoto(String(x.repo || ''))) continue;
      const criado = Number(x.criadoEm) || 0;
      if (criado && agora() - criado < RECENTE_MS) { mantidos++; continue; }
      if (typeof x.id === 'string' && ativos.has(x.id)) { mantidos++; continue; }
      if (dep.existe && dep.existe(c) && await emUsoNoTerminal(c, '')) { mantidos++; continue; }
      let r;
      try { r = await fecharLado({ repo: x.repo, caminho: x.caminho, branch: x.branch, base: x.base }); } catch (e) { r = { error: String((e && e.message) || e) }; }
      if (r.error) { tirarDoRegistro(c); continue; }   // registro estragado: sai, e a pasta (se houver) fica
      if (r.removido || r.sumiu) removidos++;
      if (r.mantido) sobrou.push({ caminho: r.caminho, branch: r.branch, repo: r.repo, motivo: r.motivo });
    }
    return { removidos, sobrou, ...(mantidos ? { mantidos } : {}) };
  }

  return { criar, resumo, descartar, escolhido, fecharLado, limparOrfaos, ladoDoCaminho };
}

module.exports = { criarConcurso, RE_ID, nomeDoLado, PASTA_WT, RECENTE_MS };
