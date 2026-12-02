'use strict';
/* Contas guardadas ("trocar sem refazer login"), agora cifradas pelo Chaveiro do macOS.

   Cada conta guardada é uma cópia da credencial do motor (o auth.json do Codex: token de
   acesso e de renovação). Até aqui ela ficava em texto puro em userData/contas, protegida só
   pelo modo 0600: qualquer programa rodando como o dono — ou um backup, ou uma cópia da pasta —
   levava o token junto. Agora a cópia é cifrada com o safeStorage do Electron, cuja chave mora
   no Chaveiro do Mac.

   Dois formatos na mesma pasta, pelo final do nome:
     <motor>__<apelido>.cifrado  — o novo (bytes do safeStorage)
     <motor>__<apelido>.json     — o antigo, texto puro
   Migração SEGURA, feita na primeira leitura: grava a versão cifrada, lê de volta, confere
   que decifra IGUAL ao texto puro, e só então apaga o texto puro. Qualquer falha no caminho
   deixa o antigo onde está (nada se perde). Sem safeStorage disponível, tudo continua como
   antes, em texto puro 0600 — sem regressão.

   Porte das regras do src/cockpit-credential-store.js do Windows: gravação atômica com
   temporário exclusivo (nunca meio arquivo), arquivo malformado não esconde os outros, motor
   desconhecido não escapa da pasta. A credencial NUNCA sai daqui para a tela: quem chama
   (main.js) só devolve apelido e "é a conta atual".

   Opção exigirCifra (leva 21: chaves de API das IAs por chave, token do Windows): para segredo
   que NUNCA pode ir em texto puro. Com ela, gravar recusa (SEM_CIFRA / CIFRA_FALHOU) em vez de
   cair no .json, e ler só abre o .cifrado — um .json achado na pasta é ignorado e fica onde
   está (nem lê, nem migra, nem apaga). Sem a opção (padrão) nada muda: é o que o Codex usa. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CIFRADO = '.cifrado';
const PURO = '.json';

function gravarAtomico(arquivo, dados) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
  const temp = arquivo + '.' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(temp, dados, { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, arquivo); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}

function criarContasGuardadas({ pasta, safeStorage, valida = (t) => typeof t === 'string' && t.length > 0, log = () => {}, exigirCifra = false }) {
  const registrar = (contexto, erro) => { try { log(contexto, (erro && erro.message) || String(erro)); } catch {} };
  const existe = (f) => { try { return fs.existsSync(f); } catch { return false; } };

  function cifraDisponivel() {
    try { return !!(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()); }
    catch { return false; }
  }
  function arquivo(engine, apelido, fim) {
    if (!/^[a-z][a-z0-9-]*$/.test(String(engine || ''))) throw new Error('Motor desconhecido para contas guardadas.');
    return path.join(pasta(), engine + '__' + encodeURIComponent(String(apelido == null ? '' : apelido)) + fim);
  }
  function decifrar(f) {
    const t = safeStorage.decryptString(fs.readFileSync(f));
    return valida(t) ? t : null;
  }
  /* grava cifrado e só devolve true se ler de volta e decifrar IGUAL. Se a conferência falhar,
     o .cifrado recém-gravado sai (não fica uma cópia que não abre). */
  function gravarCifrado(f, texto) {
    gravarAtomico(f, safeStorage.encryptString(texto));
    let volta = null;
    try { volta = safeStorage.decryptString(fs.readFileSync(f)); } catch (e) { registrar('contas:conferir', e); }
    if (volta === texto) return true;
    try { fs.unlinkSync(f); } catch {}
    return false;
  }

  function migrar(engine, apelido, texto) {
    if (!cifraDisponivel()) return false;
    const cif = arquivo(engine, apelido, CIFRADO), puro = arquivo(engine, apelido, PURO);
    let conferido = false;
    try { conferido = gravarCifrado(cif, texto); } catch (e) { registrar('contas:migrar', e); }
    if (!conferido) { registrar('contas:migrar', 'a cópia cifrada não conferiu; o texto puro fica'); return false; }
    try { fs.unlinkSync(puro); } catch (e) { registrar('contas:migrar', e); }   // a próxima leitura termina
    return true;
  }

  function ler(engine, apelido) {
    const cif = arquivo(engine, apelido, CIFRADO), puro = arquivo(engine, apelido, PURO);
    if (exigirCifra) {
      // só o cifrado vale: sem Chaveiro, decifra que falha ou valida que recusa → null
      if (!existe(cif) || !cifraDisponivel()) return null;
      try { return decifrar(cif); } catch (e) { registrar('contas:decifrar', e); return null; }
    }
    if (existe(cif) && cifraDisponivel()) {
      let t = null;
      try { t = decifrar(cif); } catch (e) { registrar('contas:decifrar', e); }
      if (t !== null) {
        // migração interrompida entre gravar o cifrado e apagar o puro: termina agora
        if (existe(puro)) { try { fs.unlinkSync(puro); } catch (e) { registrar('contas:migrar', e); } }
        return t;
      }
    }
    if (!existe(puro)) return null;
    let t;
    try { t = fs.readFileSync(puro, 'utf8'); } catch { return null; }
    if (valida(t)) migrar(engine, apelido, t);
    return t;
  }

  function erroDeCifra(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  function gravar(engine, apelido, texto) {
    const cif = arquivo(engine, apelido, CIFRADO), puro = arquivo(engine, apelido, PURO);
    if (exigirCifra) {
      // nunca texto puro: sem cifra recusa ANTES de criar pasta ou arquivo
      if (!cifraDisponivel()) throw erroDeCifra('SEM_CIFRA', 'Sem cifra disponível.');
      let ok = false;
      try { ok = gravarCifrado(cif, texto); } catch (e) { registrar('contas:cifrar', e); }
      if (!ok) throw erroDeCifra('CIFRA_FALHOU', 'A cópia cifrada não conferiu.');   // gravarCifrado já tirou o .cifrado ruim
      if (existe(puro)) { try { fs.unlinkSync(puro); } catch (e) { registrar('contas:gravar', e); } }
      return { cifrado: true };
    }
    if (cifraDisponivel()) {
      let ok = false;
      try { ok = gravarCifrado(cif, texto); } catch (e) { registrar('contas:cifrar', e); }
      if (ok) {
        if (existe(puro)) { try { fs.unlinkSync(puro); } catch (e) { registrar('contas:gravar', e); } }
        return { cifrado: true };
      }
    }
    // como sempre foi: texto puro 0600. Um .cifrado velho do mesmo apelido sairia na frente
    // quando o Chaveiro voltasse, com a conta ANTIGA: ele sai junto.
    gravarAtomico(puro, texto);
    if (existe(cif)) { try { fs.unlinkSync(cif); } catch (e) { registrar('contas:gravar', e); } }
    return { cifrado: false };
  }

  function existeConta(engine, apelido) {
    if (exigirCifra) return existe(arquivo(engine, apelido, CIFRADO));
    return existe(arquivo(engine, apelido, CIFRADO)) || existe(arquivo(engine, apelido, PURO));
  }

  function esquecer(engine, apelido) {
    const alvos = [arquivo(engine, apelido, CIFRADO), arquivo(engine, apelido, PURO)].filter(existe);
    if (!alvos.length) throw new Error('Essa conta não está mais guardada.');
    for (const f of alvos) fs.unlinkSync(f);
  }

  /* [{ apelido, texto }] — o texto é para o main comparar com a conta ativa; não vai à tela. */
  function listar(engine) {
    arquivo(engine, '', PURO);   // valida o motor antes de olhar a pasta
    let nomes = [];
    try { nomes = fs.readdirSync(pasta()); } catch { return []; }
    const apelidos = new Set();
    for (const f of nomes) {
      if (!f.startsWith(engine + '__')) continue;
      const fim = f.endsWith(CIFRADO) ? CIFRADO : f.endsWith(PURO) ? PURO : '';
      if (!fim) continue;
      try { apelidos.add(decodeURIComponent(f.slice(engine.length + 2, -fim.length))); } catch {}
    }
    return [...apelidos].sort((a, b) => a.localeCompare(b)).map((apelido) => ({ apelido, texto: ler(engine, apelido) }));
  }

  return { listar, ler, gravar, esquecer, existe: existeConta, cifraDisponivel };
}

module.exports = { criarContasGuardadas, gravarAtomico };
