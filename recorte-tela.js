'use strict';
/* ================= recorte de tela (leva 9, 3e — 14/10/2026) =================
   g5-tela (trazido da versão de clientes, só a parte do Mac): um atalho DENTRO do Cockpit (⌘⇧R, menu Painel) que deixa
   escolher um pedaço da tela e o recorte cair como imagem anexada no chat em foco — sem passar
   pela Mesa nem pelo Finder. Quem desenha a seleção é o próprio macOS: `screencapture -i -x`
   (interativo, sem o som), gravando direto num arquivo da pasta colados/ do app (a mesma do
   print colado, com a faxina de 7 dias).

   - execFile com o caminho absoluto do programa e a lista de argumentos: nada passa por shell,
     e o nome do arquivo é montado aqui dentro (nada que vem da tela vira caminho);
   - Esc no meio da seleção: o screencapture sai sem gravar nada → { cancelado: true }, e a tela
     não faz nada (nem aviso);
   - sem a permissão de Gravação de Tela: o macOS só deixa o recorte sair com o fundo da Mesa.
     A conferência vem ANTES (status 'denied'/'restricted' do systemPreferences) e o recado diz
     onde liberar;
   - um recorte por vez: apertar o atalho de novo com a seleção aberta não abre outra por cima.
   Só existe no Mac e só pela janela do app: o main registra o canal direto na janela, fora do
   HANDLERS (o celular não tira print do Mac). Este arquivo não fala com o IPC. */
const path = require('path');

const PROGRAMA = '/usr/sbin/screencapture';
const TETO_MS = 5 * 60 * 1000;   // a seleção aberta esquecida não prende o canal para sempre
const RECADO_PERMISSAO = 'O Mac não deixou o Cockpit gravar a tela. Libere em Ajustes do Sistema › '
  + 'Privacidade e Segurança › Gravação de Tela e Áudio do Sistema (ligue o Cockpit) e abra o Cockpit de novo.';
const AJUSTES_GRAVACAO = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

const nomeDoRecorte = (pasta, agora) => path.join(pasta, 'recorte-' + (Number(agora) || Date.now()) + '.png');

/* dep: { plataforma, pasta (texto ou função), execFile, existe(arq), tamanho(arq), statusTela(), agora() }.
   Tudo injetado: os testes rodam sem tela, sem screencapture e sem permissão. */
function criarRecorte(dep) {
  let emAndamento = false;
  async function tirar() {
    if (dep.plataforma !== 'darwin') return { error: 'O recorte de tela só existe no Mac.' };
    if (emAndamento) return { ocupado: true };
    let status = '';
    try { status = dep.statusTela ? String(dep.statusTela() || '') : ''; } catch { status = ''; }
    if (status === 'denied' || status === 'restricted') return { semPermissao: true, error: RECADO_PERMISSAO };
    emAndamento = true;
    try {
      const pasta = typeof dep.pasta === 'function' ? dep.pasta() : dep.pasta;
      try { dep.criarPasta && dep.criarPasta(pasta); } catch {}
      let arq = nomeDoRecorte(pasta, dep.agora ? dep.agora() : Date.now());
      for (let n = 1; dep.existe(arq) && n < 50; n++) arq = nomeDoRecorte(pasta, (dep.agora ? dep.agora() : Date.now()) + n);
      const r = await new Promise((res) => {
        try {
          dep.execFile(PROGRAMA, ['-i', '-x', arq], { timeout: TETO_MS }, (err, _out, errout) => res({ err, errout: String(errout || '') }));
        } catch (err) { res({ err, errout: '' }); }
      });
      let bytes = 0;
      try { bytes = dep.existe(arq) ? Number(dep.tamanho(arq)) || 0 : 0; } catch { bytes = 0; }
      if (bytes > 0) return { arquivo: arq };
      if (/not authori[sz]ed|permission|could not create image/i.test(r.errout)) return { semPermissao: true, error: RECADO_PERMISSAO };
      if (r.err && r.err.code === 'ENOENT') return { error: 'O programa de recorte do macOS não foi encontrado.' };
      return { cancelado: true };   // Esc (ou clique fora): nada acontece
    } finally { emAndamento = false; }
  }
  return { tirar };
}

module.exports = { criarRecorte, nomeDoRecorte, PROGRAMA, RECADO_PERMISSAO, AJUSTES_GRAVACAO, TETO_MS };
