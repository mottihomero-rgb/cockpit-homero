'use strict';
/* Aviso no Telegram (leva 10, bloco D — 14/10/2026). Desligado por padrão: liga em
   Ajustes › Segurança, ao lado do iMessage.

   Quem manda NÃO é o Cockpit: é uma ponte do Telegram que já roda no Mac (a pasta dela é o
   ajuste telegramPonte; o padrão é ~/.cockpit/telegram-ponte). Ela tem uma caixa de saída: qualquer programa
   da máquina grava um .txt em avisos/ e, a cada minuto, a ponte entrega o texto no chat de avisos
   dela (cfg.chatAvisos) pelo sendMessage, em ordem de nome, com nova tentativa se a rede cair, e
   apaga o arquivo. O texto passa pelo formatador dela (markdown simples → HTML do Telegram).
   Por que assim:
     - o Cockpit nunca toca no token nem no chat id (nem lê o config.json da ponte);
     - um segundo processo no mesmo bot que chamasse getUpdates daria 409 e derrubaria a ponte;
       aqui ninguém além dela fala com o Telegram.
   Botões Aprovar/Negar dentro do Telegram ficam de fora de propósito: o toque no botão chega
   como callback_query pelo getUpdates, que é só da ponte. O link direto do aviso resolve com um
   toque (abre o cartão no Cockpit do celular).

   O arquivo nasce como .tmp e só vira .txt pronto (rename): a ponte só lê .txt, então nunca pega
   um aviso pela metade. O nome começa com "cockpit-" + hora + sequência (a ponte entrega em ordem
   de nome). Quando, em que ordem e quantos avisos saem é a mesma regra do iMessage
   (aviso-imessage.js: só com a janela fora da frente, 2 min esperando, 1 por pedido, teto/hora). */

const path = require('path');

const pastaPadrao = (home) => path.join(String(home || ''), '.cockpit', 'telegram-ponte');
/* a pasta da ponte: o ajuste telegramPonte (caminho absoluto) ou a de sempre */
function pastaDaPonte(cfg, home) {
  const p = cfg && typeof cfg.telegramPonte === 'string' ? cfg.telegramPonte.trim() : '';
  return p && path.isAbsolute(p) && !/[\u0000-\u001f]/.test(p) ? p : pastaPadrao(home);
}

/* A ponte está ali e rodando? { existe, ligada }. "ligada" vem do bot.lock dela ({ pid }) e de o
   processo estar vivo (kill 0 só pergunta). Nada do config.json da ponte é lido. */
function estadoDaPonte(pasta, opts) {
  const o = opts || {};
  const fs = o.fs || require('fs');
  const vivo = o.vivo || ((pid) => { try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); } });
  let existe = false, ligada = false;
  try { existe = fs.statSync(path.join(pasta, 'avisos')).isDirectory(); } catch {}
  try {
    const dono = JSON.parse(fs.readFileSync(path.join(pasta, 'bot.lock'), 'utf8'));
    const pid = Number(dono && dono.pid);
    ligada = Number.isInteger(pid) && pid > 1 && vivo(pid);
  } catch {}
  return { existe, ligada };
}

/* O formatador da ponte lê markdown: `crase`, *estrela*, _sublinhado_ e [colchete](link) do
   NOME do chat ou do comando virariam negrito, código ou link. O que vem de fora troca esses
   sinais por parecidos que não formatam. O link do Cockpit entra montado por nós (http(s) já
   validado), no formato [texto](url) que a ponte transforma em link tocável. */
function semMarcacao(s) {
  return String(s == null ? '' : s).replace(/`/g, "'").replace(/\*/g, '∗').replace(/_/g, ' ').replace(/\[/g, '(').replace(/\]/g, ')');
}

/* grava o aviso na caixa de saída. fs/agora injetáveis (teste). Devolve o caminho do .txt. */
let seq = 0;
function escreverAviso(pasta, texto, opts) {
  const o = opts || {};
  const fs = o.fs || require('fs');
  const agora = o.agora || Date.now;
  const dir = path.join(pasta, 'avisos');
  if (!fs.statSync(dir).isDirectory()) throw new Error('a pasta avisos/ da ponte não existe');
  seq = (seq + 1) % 1000;
  const base = 'cockpit-' + agora() + '-' + String(seq).padStart(3, '0');
  const tmp = path.join(dir, base + '.tmp');
  const pronto = path.join(dir, base + '.txt');
  /* auditoria leva 10: .tmp que sobrou (disco cheio no meio da escrita, app que caiu entre a
     escrita e o rename) ficava para sempre na caixa da ponte — ela só lê .txt. Falhou aqui: sai
     agora. Sobrou de antes: os nossos (cockpit-*.tmp) com mais de 10 min saem na próxima escrita. */
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!/^cockpit-\d+-\d{3}\.tmp$/.test(n)) continue;
      const velho = path.join(dir, n);
      try { if (agora() - fs.statSync(velho).mtimeMs > 10 * 60 * 1000) fs.unlinkSync(velho); } catch {}
    }
  } catch {}
  try {
    fs.writeFileSync(tmp, String(texto || '').slice(0, 3500), { mode: 0o600 });
    fs.renameSync(tmp, pronto);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  return pronto;
}

/* Recado em português para a tela quando não dá para avisar. */
function motivoDaFalha(e, estado) {
  if (estado && !estado.existe) return 'não achei a ponte do Telegram (a pasta avisos/ dela)';
  const m = String((e && e.message) || e || '');
  if (/EACCES|EPERM/.test(m)) return 'o Mac não deixou gravar na pasta avisos/ da ponte';
  if (/ENOENT|não existe/.test(m)) return 'não achei a pasta avisos/ da ponte do Telegram';
  return 'não consegui deixar o aviso na ponte do Telegram';
}

module.exports = { pastaPadrao, pastaDaPonte, estadoDaPonte, semMarcacao, escreverAviso, motivoDaFalha };
