// Aba Expedição: importa o Relatório de Carga (PDF), confere pedidos e linhas bipando e preenche o check-list FO.LOG.004.
// Mesmo esquema do cronômetro: cada leitura vira um evento e o estado da carga é calculado a partir deles (montar).
import {
  collection, doc, setDoc, updateDoc, deleteDoc, getDocs, writeBatch, onSnapshot, arrayUnion, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, agora, toast, pedirSenha, perguntarNome, nomesSugeridos, guardarNome } from "./cronometro.js";
import {
  esc, hm, dh, fmtN, hoje, brData, parseRelatorio, barcode, SECOES, BASICOS, FAT, SN, SNA,
  montar, stats, statusCarga, NOME_ST, veiculoNok, pendencias, interpretarLeitura, csv
} from "./expedicao-logica.js";

const COLECAO_EXP = "expedicao";
const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
const HTML5_QRCODE = "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js";
const CHAVE_CONFERENTE = "darnel_expedicao_conferente";

let cargas = {};          // id -> carga já montada
let pendentes = {};       // campos do check-list digitados e ainda não enviados ("id|campo" -> valor)
let ativa = null;
let pedAtivo = null;      // pedido bipado por último, vale só neste aparelho
let sub = "conf";
let filtro = "todas";
let busca = "";
let assinado = false;
let erroLeitura = "";
let renderPendente = false;
let rolarParaPedido = false;

const el = (id) => document.getElementById(id);
const abaVisivel = () => el("aba-expedicao") && !el("aba-expedicao").hidden;

// ----- Banco -----
// Por enquanto lê todas as cargas (fase de testes). Com uso real, filtrar pelos últimos dias.
function assinar() {
  if (assinado) return;
  assinado = true;
  onSnapshot(collection(db, COLECAO_EXP), (snap) => {
    cargas = {};
    snap.forEach((d) => { cargas[d.id] = montar({ ...d.data(), id: d.id }); });
    for (const [chave, valor] of Object.entries(pendentes)) {
      const [id, campo] = chave.split("|");
      if (cargas[id]) cargas[id].ck[campo] = valor;
    }
    if (ativa && !cargas[ativa]) ativa = null;
    erroLeitura = "";
    desenhar(true);
  }, (e) => {
    console.error("Erro ao ler a expedição:", e);
    assinado = false; // tenta de novo na próxima vez que a aba abrir
    erroLeitura = e.code === "permission-denied"
      ? "As regras do Firebase ainda não liberam a coleção \"expedicao\"."
      : "Sem conexão com o banco da expedição.";
    desenhar();
  });
}

function gravar(id, dados) {
  return updateDoc(doc(db, COLECAO_EXP, id), { ...dados, atualizadoEm: serverTimestamp() }).catch((e) => {
    console.error("Erro ao gravar a expedição:", e);
    toast("Não foi possível gravar. Verifique a conexão e tente de novo.");
  });
}

// Check-list salva sozinho: texto espera a pessoa parar de digitar, botões gravam na hora
const timers = {};
function salvarCampo(id, campo, valor, imediato) {
  const chave = id + "|" + campo;
  if (cargas[id]) cargas[id].ck[campo] = valor;
  pendentes[chave] = valor;
  clearTimeout(timers[chave]);
  const enviar = () => {
    delete pendentes[chave];
    gravar(id, { [`ck.${campo}`]: valor });
  };
  if (imediato) enviar();
  else timers[chave] = setTimeout(enviar, 700);
}

// ----- Retorno de cada leitura: faixa colorida, som e vibração -----
let audio = null;
let timerRetorno = 0;

function som(tipo) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const notas = tipo === "ok" ? [[880, 0, 0.09]] : tipo === "wa" ? [[520, 0, 0.12], [520, 0.16, 0.12]] : [[220, 0, 0.35]];
    for (const [freq, inicio, dur] of notas) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = tipo === "er" ? "square" : "sine";
      o.frequency.value = freq;
      g.gain.value = 0.15;
      o.connect(g);
      g.connect(audio.destination);
      o.start(audio.currentTime + inicio);
      o.stop(audio.currentTime + inicio + dur);
    }
  } catch (e) {}
  try { if (tipo !== "ok") navigator.vibrate?.(tipo === "er" ? [200, 80, 200] : 120); } catch (e) {}
}

function retorno(tipo, msg) {
  const r = el("expRetorno");
  r.className = `exp-retorno ${tipo}`;
  r.textContent = msg;
  r.hidden = false;
  som(tipo);
  clearTimeout(timerRetorno);
  if (tipo === "ok") timerRetorno = setTimeout(() => { r.hidden = true; }, 6000);
}

// ----- Quem está conferindo -----
const nomeConferente = () => (el("expConferente")?.value || "").trim();

async function conferente() {
  const atual = nomeConferente();
  if (/\p{L}/u.test(atual)) return atual;
  const nome = await perguntarNome({ titulo: "Quem está conferindo?", detalhe: "O nome fica gravado em cada leitura deste aparelho." });
  if (nome) lembrarConferente(nome);
  return nome;
}

function lembrarConferente(nome) {
  el("expConferente").value = nome;
  try { localStorage.setItem(CHAVE_CONFERENTE, nome); } catch (e) {}
}

// ----- Leitura de códigos -----
async function ler(codigo) {
  const r = interpretarLeitura({ cargas, ativa, pedAtivo }, codigo);
  if (!r) return;
  if (r.abrir) { ativa = r.abrir; pedAtivo = null; }
  if (r.pedAtivo) { pedAtivo = r.pedAtivo; rolarParaPedido = true; }
  if (r.carga) sub = "conf";

  let op = nomeConferente();
  if (r.marcar) {
    op = await conferente();
    if (!op) { retorno("er", "Leitura não gravada: informe quem está conferindo."); return; }
  }
  retorno(r.tipo, r.msg);

  if (r.carga) {
    const t = agora();
    const dados = { log: arrayUnion({ t, tipo: r.tipo, msg: r.msg, op, cod: String(codigo).trim().toUpperCase() }) };
    if (r.marcar) dados.marcas = arrayUnion({ tipo: "lido", ...r.marcar, t, op, manual: false });
    gravar(r.carga, dados);
  }
  desenhar();
}

async function marcarManual(c, pedido, linha) {
  const item = c.pedidos.find((p) => p.pedido === pedido)?.itens.find((i) => i.linha === linha);
  if (!item) return;
  if (c.concluidaEm) { retorno("wa", `A carga ${c.id} já foi concluída. Reabra no Resumo para alterar.`); return; }
  const op = await conferente();
  if (!op) return;
  const t = agora();

  if (item.lidoEm) {
    if (!confirm(`Desmarcar a linha ${linha} do pedido ${pedido} (${item.produto})? Ela volta a ficar pendente.`)) return;
    const msg = `Linha ${linha} do pedido ${pedido} desmarcada manualmente.`;
    retorno("wa", msg);
    gravar(c.id, { marcas: arrayUnion({ tipo: "desmarcado", pedido, linha, t, op }), log: arrayUnion({ t, tipo: "wa", msg, op, cod: "" }) });
    return;
  }
  pedAtivo = pedido;
  const s = stats(c);
  const msg = `✓ Linha ${linha} do pedido ${pedido} marcada manualmente (${s.l + 1}/${s.t})`;
  retorno("ok", msg);
  gravar(c.id, { marcas: arrayUnion({ tipo: "lido", pedido, linha, t, op, manual: true }), log: arrayUnion({ t, tipo: "ok", msg, op, cod: "" }) });
}

// ----- Importação do PDF -----
let pdfjs = null;
async function carregarPdfjs() {
  if (!pdfjs) {
    pdfjs = await import(PDFJS);
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  }
  return pdfjs;
}

async function lerPdf(arquivo) {
  const lib = await carregarPdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await arquivo.arrayBuffer()) }).promise;
  const paginas = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const texto = await (await pdf.getPage(n)).getTextContent();
    paginas.push(texto.items.map((i) => ({ x: i.transform[4], y: i.transform[5], s: i.str })));
    if (n % 10 === 0) retorno("wa", `Lendo ${arquivo.name}: página ${n} de ${pdf.numPages}…`);
  }
  return paginas;
}

async function importar(arquivos) {
  const op = await conferente();
  if (!op) return;
  const lidas = new Map();   // a mesma carga em dois arquivos: vale a do último
  const erros = [];
  for (const f of arquivos) {
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") { erros.push(`${f.name}: não é PDF`); continue; }
    try {
      retorno("wa", `Lendo ${f.name}…`);
      const achadas = parseRelatorio(await lerPdf(f), f.name);
      if (!achadas.length) erros.push(`${f.name}: nenhuma carga encontrada (é o Relatório de Carga AJLOADWA?)`);
      for (const c of achadas) lidas.set(c.id, c);
    } catch (e) {
      console.error("Erro ao ler o PDF:", e);
      erros.push(`${f.name}: ${e.message || e}`);
    }
  }

  // reimportar só atualiza os dados do relatório; leituras e check-list ficam
  let novas = 0;
  let atualizadas = 0;
  const t = agora();
  for (const n of lidas.values()) {
    const dados = {
      id: n.id, doca: n.doca, ola: n.ola || "", planejador: n.planejador || "", emissao: n.emissao || "",
      origem: n.origem || "", pedidos: n.pedidos, atualizadoEm: serverTimestamp()
    };
    if (cargas[n.id]) atualizadas++;
    else { novas++; Object.assign(dados, { importadaEm: t, importadaPor: op, ck: { data: hoje(), doca: n.doca } }); }
    setDoc(doc(db, COLECAO_EXP, n.id), dados, { merge: true }).catch((e) => {
      console.error("Erro ao gravar a carga:", e);
      toast(`Não foi possível gravar a carga ${n.id}.`);
    });
  }

  const msg = [novas && `${novas} carga(s) nova(s)`, atualizadas && `${atualizadas} atualizada(s), leituras mantidas`].filter(Boolean).join(" · ");
  if (erros.length) retorno("er", (msg ? msg + " · " : "") + erros.join(" | "));
  else retorno(msg ? "ok" : "wa", msg || "Nenhuma carga encontrada nos arquivos.");
}

// ----- Janelas -----
function abrirModal(html, aoFechar) {
  const fundo = document.createElement("div");
  fundo.className = "senha-fundo exp-modal";
  fundo.innerHTML = `<div class="senha-janela exp-janela" role="dialog" aria-modal="true">${html}</div>`;
  let fechada = false;
  const fechar = () => {
    if (fechada) return;
    fechada = true;
    fundo.remove();
    aoFechar?.();
  };
  fundo.addEventListener("click", (ev) => { if (ev.target === fundo || ev.target.closest("[data-fechar]")) fechar(); });
  fundo.addEventListener("keydown", (ev) => { if (ev.key === "Escape") fechar(); });
  document.body.appendChild(fundo);
  return { fundo, fechar };
}

function pedirJustificativa(pend) {
  return new Promise((resolve) => {
    let resposta = null;
    const { fundo, fechar } = abrirModal(`
      <h2 class="senha-titulo">Concluir com ${pend.length} pendência(s)</h2>
      <ul class="exp-pend">${pend.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
      <label class="senha-rotulo" for="expJust">Justificativa (obrigatória)</label>
      <textarea id="expJust" class="exp-just" rows="3" maxlength="400"></textarea>
      <p class="senha-erro" role="alert"></p>
      <div class="senha-botoes">
        <button type="button" class="btn-senha cancelar" data-fechar>Voltar</button>
        <button type="button" class="btn-senha confirmar" data-ok>Concluir com pendências</button>
      </div>`, () => resolve(resposta));
    const campo = fundo.querySelector("#expJust");
    fundo.querySelector("[data-ok]").addEventListener("click", () => {
      if (!campo.value.trim()) {
        fundo.querySelector(".senha-erro").textContent = "Escreva o motivo para concluir com pendências.";
        campo.focus();
        return;
      }
      resposta = campo.value.trim();
      fechar();
    });
    campo.focus();
  });
}

// ----- Câmera (alternativa ao coletor; precisa de https) -----
let stream = null;
let camLoop = 0;
let h5 = null;
let ultimaCamera = ["", 0];

function lidoCamera(valor) {
  const t = Date.now();
  if (valor === ultimaCamera[0] && t - ultimaCamera[1] < 2500) return;
  ultimaCamera = [valor, t];
  ler(valor);
  const msg = el("expCamMsg");
  if (msg) msg.textContent = `Lido: ${valor}`;
}

function pararCamera() {
  clearTimeout(camLoop);
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (h5) { h5.stop().catch(() => {}); h5 = null; }
}

async function abrirCamera() {
  abrirModal(`
    <h2 class="senha-titulo">Leitura pela câmera</h2>
    <video id="expVideo" class="exp-video" playsinline muted></video>
    <div id="expH5"></div>
    <p id="expCamMsg" class="senha-detalhe">Aponte para o código de barras.</p>
    <div class="senha-botoes"><button type="button" class="btn-senha confirmar" data-fechar>Fechar câmera</button></div>`, pararCamera);
  try {
    let nativo = false;
    if ("BarcodeDetector" in window) {
      try { nativo = (await BarcodeDetector.getSupportedFormats()).includes("code_128"); } catch (e) {}
    }
    if (nativo) {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const video = el("expVideo");
      video.srcObject = stream;
      await video.play();
      const detector = new BarcodeDetector({ formats: ["code_128", "code_39", "ean_13", "qr_code"] });
      const procurar = async () => {
        if (!stream) return;
        try { const achados = await detector.detect(video); if (achados[0]) lidoCamera(achados[0].rawValue); } catch (e) {}
        camLoop = setTimeout(procurar, 250);
      };
      procurar();
    } else {
      el("expVideo").remove();
      if (!window.Html5Qrcode) {
        await new Promise((ok, falha) => {
          const s = document.createElement("script");
          s.src = HTML5_QRCODE;
          s.onload = ok;
          s.onerror = falha;
          document.head.append(s);
        });
      }
      const F = window.Html5QrcodeSupportedFormats;
      h5 = new window.Html5Qrcode("expH5", { formatsToSupport: [F.CODE_128, F.CODE_39, F.QR_CODE] });
      await h5.start({ facingMode: "environment" }, { fps: 8, qrbox: { width: 300, height: 120 } }, lidoCamera);
    }
  } catch (e) {
    console.error("Câmera:", e);
    pararCamera();
    const msg = el("expCamMsg");
    if (msg) msg.innerHTML = "<b>Câmera indisponível.</b> Permita o acesso à câmera no navegador (a página precisa estar em https). O coletor continua funcionando.";
  }
}

// ----- Telas -----
const pill = (st) => `<span class="exp-pill ${st}">${NOME_ST[st]}</span>`;
const plural = (n, palavra) => `${n} ${palavra}${n === 1 ? "" : "s"}`;

function telaLista() {
  const todas = Object.values(cargas).sort((a, b) =>
    (a.concluidaEm ? 1 : 0) - (b.concluidaEm ? 1 : 0) || (b.importadaEm || 0) - (a.importadaEm || 0));
  const cont = { todas: todas.length, aberta: 0, andamento: 0, concluida: 0 };
  let lidas = 0;
  let total = 0;
  for (const c of todas) {
    cont[statusCarga(c)]++;
    const s = stats(c);
    lidas += s.l;
    total += s.t;
  }
  const b = busca.trim().toUpperCase();
  const lista = todas.filter((c) => (filtro === "todas" || statusCarga(c) === filtro) && (!b
    || c.id.includes(b) || c.doca.toUpperCase().includes(b)
    || c.pedidos.some((p) => p.pedido.includes(b) || p.nome.toUpperCase().includes(b))));

  return `
    <section class="exp-importar" id="expImportar">
      <div>
        <h2>Importar relatório de carga</h2>
        <p>Arraste aqui o PDF do <b>Relatório de Carga (AJLOADWA)</b>. Pode ser um ou vários arquivos, com muitas cargas.</p>
      </div>
      <input type="file" id="expArquivo" accept=".pdf,application/pdf" multiple hidden>
      <button type="button" class="btn-ag azul grande" data-exp="escolher">Escolher PDF</button>
    </section>
    <div class="exp-kpis">
      <div><b>${cont.todas}</b><span>cargas</span></div>
      <div><b>${cont.andamento}</b><span>em conferência</span></div>
      <div><b>${cont.concluida}</b><span>concluídas</span></div>
      <div><b>${total ? Math.round((lidas * 100) / total) : 0}%</b><span>das linhas conferidas</span></div>
    </div>
    <div class="exp-filtros">
      <input type="search" id="expBusca" class="ag-busca" placeholder="Buscar carga, doca, pedido ou cliente" value="${esc(busca)}">
      ${["todas", "aberta", "andamento", "concluida"].map((f) =>
        `<button type="button" class="exp-chip ${filtro === f ? "on" : ""}" data-exp-filtro="${f}">${f === "todas" ? "Todas" : NOME_ST[f]} · ${cont[f]}</button>`).join("")}
      <span class="exp-espaco"></span>
      <button type="button" class="btn-ag" data-exp="csvTodas" ${todas.length ? "" : "disabled"}>Exportar CSV</button>
      <button type="button" class="btn-ag vermelho" data-exp="apagarTudo" ${todas.length ? "" : "disabled"}>Apagar todas (testes)</button>
    </div>
    ${lista.length
      ? `<div class="exp-grade">${lista.map(cardCarga).join("")}</div>`
      : `<p class="ag-vazio">${todas.length ? "Nenhuma carga com esse filtro." : "Nenhuma carga ainda. Importe o PDF do relatório de carga; depois é só bipar o código da carga para abrir."}</p>`}`;
}

function cardCarga(c) {
  const s = stats(c);
  const st = statusCarga(c);
  const nomes = [...new Set(c.pedidos.map((p) => p.nome))];
  return `<button type="button" class="exp-card ${st}" data-exp-abrir="${esc(c.id)}">
    <span class="exp-card-topo"><b>${esc(c.id)}</b>${pill(st)}</span>
    <span><b>Doca ${esc(c.doca)}</b> · ${plural(c.pedidos.length, "pedido")} · ${plural(s.t, "linha")}</span>
    <span class="exp-card-cli">${esc(nomes.slice(0, 2).join(" · "))}${nomes.length > 2 ? ` +${nomes.length - 2}` : ""}</span>
    <span class="exp-bc">${barcode(c.id, 44, 2)}</span>
    <span class="exp-barra"><i style="width:${s.pct}%"></i></span>
    <small>${s.l}/${s.t} conferidas · Ola ${esc(c.ola)}${c.concluidaEm ? ` · concluída ${dh(c.concluidaEm)}` : ""}</small>
  </button>`;
}

function telaCarga(c) {
  const s = stats(c);
  const st = statusCarga(c);
  const abas = [["conf", `Conferência ${s.l}/${s.t}`], ["ck", "Check-list"], ["res", "Resumo e conclusão"]];
  return `
    <button type="button" class="btn-ag" data-exp="voltar">‹ Cargas</button>
    <div class="exp-cab">
      <div>
        <h2>Carga ${esc(c.id)}</h2>
        <div class="exp-meta">
          <span>Doca <b>${esc(c.doca)}</b></span><span>Ola <b>${esc(c.ola)}</b></span>
          <span>Liberada por <b>${esc(c.planejador)}</b></span><span>${esc(brData(c.emissao))}</span>${pill(st)}
        </div>
      </div>
      <span class="exp-bc">${barcode(c.id, 64, 2.5)}<span>${esc(c.id)}</span></span>
      <div class="exp-pct"><b>${s.pct}%</b><span>${s.l} de ${s.t} linhas</span></div>
    </div>
    <span class="exp-barra grossa"><i style="width:${s.pct}%"></i></span>
    <nav class="ag-partes exp-subabas">${abas.map(([k, t]) => `<button type="button" data-exp-sub="${k}" class="${sub === k ? "ativa" : ""}">${t}</button>`).join("")}</nav>
    ${sub === "ck" ? telaCk(c) : sub === "res" ? telaResumo(c) : telaConf(c)}`;
}

function telaConf(c) {
  const pedidos = c.pedidos.map((p) => {
    const lidas = p.itens.filter((i) => i.lidoEm).length;
    const completo = lidas === p.itens.length;
    return `<section class="exp-ped ${pedAtivo === p.pedido ? "ativo" : ""} ${completo ? "completo" : ""}">
      <header>
        <div>
          <h3>${esc(p.pedido)} · ${esc(p.nome)}</h3>
          <p>${esc(p.tipo)} · ${esc(p.cliente)} · ${esc([p.endereco, p.cidade, p.uf].filter(Boolean).join(", "))}</p>
          <span class="exp-bc">${barcode(p.pedido, 60, 2)}<span>${esc(p.pedido)}</span></span>
        </div>
        <span class="exp-cont ${completo ? "ok" : lidas ? "wa" : ""}">${lidas}/${p.itens.length}</span>
      </header>
      ${p.comentarios ? `<div class="exp-coment">${esc(p.comentarios)}</div>` : ""}
      <div class="exp-tabela-wrap"><table class="exp-tabela">
        <thead><tr><th>Linha</th><th>Código</th><th>Produto</th><th>Descrição</th><th class="n">Qtd ped.</th><th class="n">Qtd esp.</th><th></th></tr></thead>
        <tbody>${p.itens.map((i) => `<tr class="${i.lidoEm ? "lido" : ""}">
          <td data-l="Linha"><b>${esc(i.linha)}</b></td>
          <td data-l="Código"><span class="exp-bc">${barcode(i.linha, 52, 2.5)}</span></td>
          <td data-l="Produto">${esc(i.produto)}</td>
          <td data-l="Descrição">${esc(i.desc)}</td>
          <td data-l="Qtd ped." class="n">${fmtN(i.qtd)} ${esc(i.uom)}</td>
          <td data-l="Qtd esp." class="n">${fmtN(i.qtdEsp)}</td>
          <td><button type="button" class="exp-marcar" data-exp-marcar="${esc(p.pedido)}|${esc(i.linha)}">${i.lidoEm
            ? `✓ ${hm(i.lidoEm)}${i.manual ? " (manual)" : ""}` : "Marcar"}</button></td>
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`;
  }).join("");

  return `
    ${veiculoNok(c.ck) ? `<div class="exp-alerta">Check-list do veículo com item ÑOK: NÃO CARREGAR. Acione o encarregado.</div>` : ""}
    ${c.pedidos.length > 1 && !pedAtivo ? `<p class="ag-dica">Bipe o código de barras de um pedido para começar.</p>` : ""}
    ${pedidos}
    <div class="exp-log">
      <h3>Leituras desta carga</h3>
      ${c.log.length ? `<ul>${c.log.slice(0, 30).map((x) =>
        `<li><span class="t">${hm(x.t)}</span><span class="${x.tipo}">${esc(x.msg)}</span>${x.op ? `<span class="op">· ${esc(x.op)}</span>` : ""}</li>`).join("")}</ul>`
        : `<p class="ag-vazio">Nenhuma leitura ainda.</p>`}
    </div>`;
}

const valorCk = (c, k) => c.ck[k] ?? (k === "data" ? hoje() : k === "doca" ? c.doca : "");

const opcoes = (c, k, lista) => `<div class="exp-opts" data-k="${k}">${lista.map((o) =>
  `<button type="button" data-exp-op="${o}" class="${c.ck[k] === o ? "on" : ""} ${o === "ÑOK" || o === "NÃO" ? "neg" : ""}">${o}</button>`).join("")}</div>`;

const campo = (c, [k, t, tipo, modo]) =>
  `<label>${t}<input data-f="${k}" type="${tipo || "text"}" ${modo ? `inputmode="${modo}"` : ""} maxlength="80" value="${esc(valorCk(c, k))}"></label>`;

const hora = (c, k, t) =>
  `<label>${t}<span class="exp-inline"><input data-f="${k}" type="time" value="${esc(c.ck[k] || "")}"><button type="button" class="btn-ag" data-exp-agora="${k}">Agora</button></span></label>`;

function telaCk(c) {
  const ck = c.ck;
  const avarias = ck.avarias || [];
  return `<div class="exp-ck">
    <section class="exp-painel"><h3>Informações básicas</h3>
      <div class="exp-campos">${BASICOS.map((f) => campo(c, f)).join("")}${hora(c, "iniCar", "Início do carregamento")}${hora(c, "fimCar", "Término do carregamento")}</div>
      <div class="exp-q"><span>Carga necessita LAUDO?</span>${opcoes(c, "laudo", SN)}</div>
      <div class="exp-q"><span>Carga de FRIGORÍFICO? (Envelopamento do veículo com lona)</span>${opcoes(c, "frig", SN)}</div>
    </section>
    ${SECOES.map((sec) => `<section class="exp-painel"><h3>${sec.t}</h3>
      ${sec.q.map(([lista, texto, extra], i) => {
        const k = sec.id + (i + 1);
        const metros = extra && ck[k] === "NÃO"
          ? `<input data-f="${k}m" inputmode="decimal" maxlength="10" placeholder="Quantos metros lineares faltam?" value="${esc(ck[k + "m"] || "")}">` : "";
        return `<div class="exp-q"><span>${i + 1}. ${texto}${metros}</span>${opcoes(c, k, lista)}</div>`;
      }).join("")}
      ${sec.id === "vei" && veiculoNok(ck) ? `<div class="exp-alerta">Algum item ÑOK: NÃO CARREGAR.</div>` : ""}
      <label class="exp-resp">${sec.resp[1]}<input data-f="${sec.resp[0]}" maxlength="60" placeholder="Nome" value="${esc(ck[sec.resp[0]] || "")}"></label>
    </section>`).join("")}
    <section class="exp-painel"><h3>Check-list de faturamento</h3>
      <div class="exp-campos">${FAT.map((f) => campo(c, f)).join("")}${hora(c, "iniFat", "Início do faturamento")}${hora(c, "fimFat", "Término do faturamento")}</div>
      <div class="exp-q"><span>Modalidade de frete</span>${opcoes(c, "modal", ["CIF", "FOB"])}</div>
      <div class="exp-q"><span>Câmbio</span>${opcoes(c, "cambio", SN)}</div>
      <div class="exp-q"><span>Foram emitidos laudos?</span>${opcoes(c, "laudos", SNA)}</div>
      <label class="exp-resp">Responsável pelo faturamento<input data-f="respFat" maxlength="60" placeholder="Nome" value="${esc(ck.respFat || "")}"></label>
    </section>
    <section class="exp-painel"><h3>Descrição da avaria</h3>
      ${avarias.map((a, i) => `<div class="exp-av">${[["cod", "Código"], ["lote", "Lote"], ["qtd", "Quantidade"], ["motivo", "Motivo"]].map(([f, t]) =>
        `<input data-av="${i}" data-avf="${f}" maxlength="80" placeholder="${t}" aria-label="${t}" value="${esc(a[f] || "")}">`).join("")}
        <button type="button" class="btn-ag vermelho" data-exp-avdel="${i}" aria-label="Remover avaria">✕</button></div>`).join("")
        || `<p class="ag-vazio">Nenhuma avaria registrada.</p>`}
      <button type="button" class="btn-ag" data-exp="avadd">+ Registrar avaria</button>
    </section>
    <section class="exp-painel"><h3>Observações</h3>
      <textarea data-f="obs" rows="4" maxlength="1000" placeholder="Lotes, quantidades, ocorrências…">${esc(ck.obs || "")}</textarea>
      <p class="ag-dica">Caso seja carregado em mais de um veículo, anotar a placa em cada linha.</p>
      <p class="ag-dica">Para carregamento de filmes, sempre verificar o prazo de validade. Filmes próximos do vencimento devem ser validados com o supervisor.</p>
    </section>
  </div>`;
}

function telaResumo(c) {
  const s = stats(c);
  const pend = pendencias(c);
  let situacao;
  if (c.concluidaEm) {
    situacao = `<p>Concluída em <b>${dh(c.concluidaEm)}</b> por <b>${esc(c.concluidaPor || "—")}</b>.</p>
      ${c.pendenciasAoConcluir.length ? `<p><b>Concluída com ${c.pendenciasAoConcluir.length} pendência(s).</b> Justificativa: ${esc(c.justificativa)}</p>
        <ul class="exp-pend">${c.pendenciasAoConcluir.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}`;
  } else if (pend.length) {
    situacao = `<p><b>${pend.length} pendência(s)</b> antes de concluir:</p><ul class="exp-pend">${pend.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`;
  } else {
    situacao = `<p class="exp-tudo-ok">Tudo conferido e check-list completo. Pode concluir.</p>`;
  }

  return `<div class="exp-ck">
    <section class="exp-painel"><h3>${c.concluidaEm ? "Carga concluída" : "Conclusão"}</h3>
      ${situacao}
      <div class="exp-botoes">
        ${c.concluidaEm
          ? `<button type="button" class="btn-ag grande" data-exp="reabrir">Reabrir carga</button>`
          : `<button type="button" class="btn-ag verde grande" data-exp="concluir">${pend.length ? "Concluir com pendências…" : "Concluir carga"}</button>`}
        <button type="button" class="btn-ag grande" data-exp="imprimir">Imprimir / PDF</button>
        <button type="button" class="btn-ag grande" data-exp="csvCarga">Exportar CSV</button>
        <button type="button" class="btn-ag vermelho grande exp-excluir" data-exp="excluir">Excluir carga</button>
      </div>
    </section>
    <section class="exp-painel"><h3>Resumo</h3>
      <div class="exp-tabela-wrap"><table class="exp-tabela">
        <thead><tr><th>Pedido</th><th>Cliente</th><th>Cidade</th><th class="n">Linhas</th><th class="n">Conferidas</th></tr></thead>
        <tbody>${c.pedidos.map((p) => `<tr><td><b>${esc(p.pedido)}</b></td><td>${esc(p.nome)}</td><td>${esc(p.cidade)} ${esc(p.uf)}</td>
          <td class="n">${p.itens.length}</td><td class="n">${p.itens.filter((i) => i.lidoEm).length}</td></tr>`).join("")}
          <tr class="total"><td colspan="3">Total</td><td class="n">${s.t}</td><td class="n">${s.l}</td></tr></tbody>
      </table></div>
      <p class="ag-dica">Placa ${esc(c.ck.placa || "—")} · ${esc(c.ck.transp || "—")} · Motorista ${esc(c.ck.motorista || "—")} · Carregamento ${esc(c.ck.iniCar || "--:--")} às ${esc(c.ck.fimCar || "--:--")}</p>
    </section>
  </div>`;
}

// Redesenha a aba. Quando a mudança vem do banco e a pessoa está digitando no check-list, espera ela sair do campo.
function desenhar(doBanco = false) {
  if (!abaVisivel()) return;
  const app = el("expApp");
  const foco = document.activeElement;
  if (doBanco && foco && app.contains(foco) && foco.matches("[data-f], [data-av], textarea")) {
    renderPendente = true;
    return;
  }
  renderPendente = false;

  let seletor = "";
  let selecao = null;
  if (foco && app.contains(foco)) {
    if (foco.id) seletor = "#" + foco.id;
    else if (foco.dataset.f) seletor = `[data-f="${foco.dataset.f}"]`;
    else if (foco.dataset.av) seletor = `[data-av="${foco.dataset.av}"][data-avf="${foco.dataset.avf}"]`;
    try { selecao = foco.selectionStart; } catch (e) {}
  }

  const msg = el("expMensagem");
  msg.hidden = !erroLeitura;
  msg.textContent = erroLeitura;

  const c = cargas[ativa];
  app.innerHTML = c ? telaCarga(c) : telaLista();

  if (seletor) {
    const novo = app.querySelector(seletor);
    if (novo) {
      novo.focus({ preventScroll: true });
      try { if (selecao !== null) novo.setSelectionRange(selecao, selecao); } catch (e) {}
    }
  }
  if (rolarParaPedido && c && sub === "conf") app.querySelector(".exp-ped.ativo")?.scrollIntoView({ block: "nearest" });
  rolarParaPedido = false;
}

// ----- Impressão e arquivos -----
function htmlImpressao(c) {
  const ck = c.ck;
  const s = stats(c);
  const r = (t, v) => `<tr><th>${t}</th><td>${esc(v || "")}</td></tr>`;
  return `
    <div class="imp-topo"><h1>SISTEMA INTEGRADO AJOVER • DARNEL · Check-list de expedição (FO.LOG.004 Rev. 07) · Carga ${esc(c.id)}</h1>${barcode(c.id, 40, 1.5)}</div>
    <h2>Informações básicas</h2><table>${r("Data", ck.data)}${r("Doca", ck.doca || c.doca)}${r("Placa", ck.placa)}${r("Transportadora", ck.transp)}${r("Documento", ck.doc)}
      ${r("Motorista", ck.motorista)}${r("Telefone", ck.tel)}${r("Necessita laudo", ck.laudo)}${r("Frigorífico", ck.frig)}${r("Carregamento", (ck.iniCar || "--:--") + " às " + (ck.fimCar || "--:--"))}</table>
    ${SECOES.map((sec) => `<h2>${sec.t}</h2><table>${sec.q.map(([, t, extra], i) => {
      const k = sec.id + (i + 1);
      return r(`${i + 1}. ${t}`, (ck[k] || "—") + (extra && ck[k + "m"] ? ` (${ck[k + "m"]} m)` : ""));
    }).join("")}${r(sec.resp[1], ck[sec.resp[0]])}</table>`).join("")}
    <h2>Faturamento</h2><table>${FAT.map(([k, t]) => r(t, ck[k])).join("")}${r("Faturamento", (ck.iniFat || "--:--") + " às " + (ck.fimFat || "--:--"))}
      ${r("Modalidade", ck.modal)}${r("Câmbio", ck.cambio)}${r("Laudos emitidos", ck.laudos)}${r("Responsável", ck.respFat)}</table>
    ${(ck.avarias || []).length ? `<h2>Avarias</h2><table><tr><th>Código</th><th>Lote</th><th>Qtd</th><th>Motivo</th></tr>${ck.avarias.map((a) =>
      `<tr><td>${esc(a.cod)}</td><td>${esc(a.lote)}</td><td>${esc(a.qtd)}</td><td>${esc(a.motivo)}</td></tr>`).join("")}</table>` : ""}
    ${ck.obs ? `<h2>Observações</h2><p>${esc(ck.obs)}</p>` : ""}
    <h2>Conferência de pedidos · ${s.l}/${s.t} linhas</h2>
    <table><tr><th>Pedido</th><th>Cliente</th><th>Linha</th><th>Produto</th><th>Descrição</th><th>Qtd</th><th>Lido</th></tr>
      ${c.pedidos.flatMap((p) => p.itens.map((i) => `<tr><td>${esc(p.pedido)}</td><td>${esc(p.nome)}</td><td>${esc(i.linha)}</td><td>${esc(i.produto)}</td>
        <td>${esc(i.desc)}</td><td>${fmtN(i.qtd)} ${esc(i.uom)}</td>
        <td>${i.lidoEm ? dh(i.lidoEm) + (i.lidoPor ? " · " + esc(i.lidoPor) : "") + (i.manual ? " (manual)" : "") : "NÃO"}</td></tr>`)).join("")}</table>
    ${c.concluidaEm ? `<p>Concluída em ${dh(c.concluidaEm)} por ${esc(c.concluidaPor)}${c.pendenciasAoConcluir.length
      ? `. Pendências: ${esc(c.pendenciasAoConcluir.join("; "))}. Justificativa: ${esc(c.justificativa)}` : ""}</p>` : ""}`;
}

function imprimir(c) {
  el("expImpressao").innerHTML = htmlImpressao(c);
  document.body.classList.add("imprimindo-exp");
  window.addEventListener("afterprint", () => document.body.classList.remove("imprimindo-exp"), { once: true });
  window.print();
}

function baixar(nome, conteudo, tipo) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  a.download = nome;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ----- Ações dos botões -----
const ACOES = {
  voltar() { ativa = null; pedAtivo = null; desenhar(); },
  escolher() { el("expArquivo")?.click(); },
  csvTodas() { baixar(`expedicao-${hoje()}.csv`, csv(Object.values(cargas)), "text/csv"); },
  csvCarga(c) { baixar(`carga-${c.id}.csv`, csv([c]), "text/csv"); },
  imprimir(c) { imprimir(c); },

  avadd(c) {
    salvarCampo(c.id, "avarias", [...avariasDaTela(), { cod: "", lote: "", qtd: "", motivo: "" }], true);
    desenhar();
  },

  async concluir(c) {
    const op = await conferente();
    if (!op) return;
    const pend = pendencias(c);
    const t = agora();
    if (!pend.length) {
      const msg = `Carga ${c.id} concluída.`;
      gravar(c.id, { conclusoes: arrayUnion({ tipo: "concluida", t, op }), log: arrayUnion({ t, tipo: "ok", msg, op, cod: "" }) });
      retorno("ok", msg);
      return;
    }
    if (!(await pedirSenha("Concluir com pendências", `Carga ${c.id}: só o encarregado conclui com pendências.`))) return;
    const justificativa = await pedirJustificativa(pend);
    if (!justificativa) return;
    const msg = `Carga ${c.id} concluída com ${pend.length} pendência(s) justificada(s).`;
    gravar(c.id, {
      conclusoes: arrayUnion({ tipo: "concluida", t, op, justificativa, pendencias: pend }),
      log: arrayUnion({ t, tipo: "wa", msg, op, cod: "" })
    });
    retorno("wa", msg);
  },

  async reabrir(c) {
    if (!(await pedirSenha("Reabrir carga", `A carga ${c.id} volta para "Em conferência" e poderá ser alterada.`))) return;
    const op = await conferente();
    if (!op) return;
    const t = agora();
    const msg = `Carga ${c.id} reaberta.`;
    gravar(c.id, { conclusoes: arrayUnion({ tipo: "reaberta", t, op }), log: arrayUnion({ t, tipo: "wa", msg, op, cod: "" }) });
    retorno("wa", msg);
  },

  async excluir(c) {
    if (!(await pedirSenha(`Excluir a carga ${c.id}`, "Apaga de vez as leituras e o check-list desta carga."))) return;
    try {
      await deleteDoc(doc(db, COLECAO_EXP, c.id));
      ativa = null;
      pedAtivo = null;
      toast(`Carga ${c.id} excluída.`);
      desenhar();
    } catch (e) {
      console.error("Erro ao excluir a carga:", e);
      toast("Não foi possível excluir. Verifique a conexão e tente de novo.");
    }
  },

  // só para a fase de testes: limpa a coleção inteira
  async apagarTudo() {
    if (!(await pedirSenha("Apagar todas as cargas", "Apaga de vez todas as cargas, leituras e check-lists da expedição."))) return;
    try {
      const snap = await getDocs(collection(db, COLECAO_EXP));
      if (!confirm(`Apagar ${snap.size} carga(s)? Não dá para desfazer.`)) return;
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const lote = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => lote.delete(d.ref));
        await lote.commit();
      }
      ativa = null;
      pedAtivo = null;
      toast(`${docs.length} carga(s) apagada(s).`);
    } catch (e) {
      console.error("Erro ao apagar as cargas:", e);
      toast("Não foi possível apagar. Verifique a conexão e tente de novo.");
    }
  }
};

function avariasDaTela() {
  return [...document.querySelectorAll("#expApp .exp-av")].map((linha) =>
    Object.fromEntries([...linha.querySelectorAll("[data-avf]")].map((i) => [i.dataset.avf, i.value])));
}

// ----- Eventos -----
const aba = el("aba-expedicao");

aba?.addEventListener("click", (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  const c = cargas[ativa];

  if (b.id === "expCamera") { abrirCamera(); return; }
  if (b.id === "expTeclado") {
    const scan = el("expScan");
    scan.inputMode = scan.inputMode === "none" ? "text" : "none";
    b.textContent = scan.inputMode === "none" ? "Teclado" : "Ocultar teclado";
    scan.blur();
    scan.focus();
    return;
  }
  if (b.dataset.expAbrir) { ativa = b.dataset.expAbrir; pedAtivo = null; sub = "conf"; desenhar(); window.scrollTo(0, 0); return; }
  if (b.dataset.expFiltro) { filtro = b.dataset.expFiltro; desenhar(); return; }
  if (b.dataset.expSub) { sub = b.dataset.expSub; desenhar(); window.scrollTo(0, 0); return; }
  if (b.dataset.exp) { ACOES[b.dataset.exp]?.(c); return; }
  if (!c) return;
  if (b.dataset.expMarcar) { const [p, l] = b.dataset.expMarcar.split("|"); marcarManual(c, p, l); return; }
  if (b.dataset.expOp) {
    const k = b.closest(".exp-opts").dataset.k;
    salvarCampo(c.id, k, c.ck[k] === b.dataset.expOp ? "" : b.dataset.expOp, true);
    desenhar();
    return;
  }
  if (b.dataset.expAgora) { salvarCampo(c.id, b.dataset.expAgora, hm(agora()), true); desenhar(); return; }
  if (b.dataset.expAvdel) {
    const i = Number(b.dataset.expAvdel);
    salvarCampo(c.id, "avarias", avariasDaTela().filter((_, k) => k !== i), true);
    desenhar();
  }
});

aba?.addEventListener("input", (ev) => {
  const t = ev.target;
  if (t.id === "expBusca") { busca = t.value; desenhar(); return; }
  if (!ativa) return;
  if (t.dataset.f) salvarCampo(ativa, t.dataset.f, t.value, false);
  else if (t.dataset.av) salvarCampo(ativa, "avarias", avariasDaTela(), false);
});

aba?.addEventListener("change", (ev) => {
  const t = ev.target;
  if (t.id === "expArquivo" && t.files.length) { importar([...t.files]); t.value = ""; return; }
  if (t.id === "expConferente") {
    const nome = t.value.trim();
    if (/\p{L}/u.test(nome)) { lembrarConferente(nome); guardarNome(nome); }
    return;
  }
  if (!ativa) return;
  if (t.dataset.f) salvarCampo(ativa, t.dataset.f, t.value, true);
  else if (t.dataset.av) salvarCampo(ativa, "avarias", avariasDaTela(), true);
});

// saiu do campo: aplica o que chegou do banco enquanto a pessoa digitava
aba?.addEventListener("focusout", () => {
  setTimeout(() => {
    const foco = document.activeElement;
    const digitando = foco && el("expApp").contains(foco) && foco.matches("[data-f], [data-av], textarea");
    if (renderPendente && !digitando) desenhar();
  }, 0);
});

el("expScan")?.addEventListener("keydown", (ev) => {
  if (ev.key !== "Enter" && ev.key !== "Tab") return;
  ev.preventDefault();
  const valor = ev.target.value;
  ev.target.value = "";
  ler(valor);
});

// Coletor funciona como teclado: pega a leitura mesmo sem nenhum campo selecionado
let buffer = "";
let bufferT = 0;
window.addEventListener("keydown", (ev) => {
  if (!abaVisivel() || document.querySelector(".senha-fundo")) return;
  const a = document.activeElement;
  if ((a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === "Enter") {
    if (buffer) {
      ev.preventDefault();
      const valor = buffer;
      buffer = "";
      el("expScan").value = "";
      ler(valor);
    }
    return;
  }
  if (ev.key.length === 1) {
    if (Date.now() - bufferT > 1500) buffer = "";
    bufferT = Date.now();
    buffer += ev.key;
    el("expScan").value = buffer;
    ev.preventDefault();
  }
});

// arrastar PDF para a aba
for (const tipo of ["dragover", "dragenter"]) {
  aba?.addEventListener(tipo, (ev) => { ev.preventDefault(); el("expImportar")?.classList.add("arrastando"); });
}
aba?.addEventListener("dragleave", (ev) => { if (!aba.contains(ev.relatedTarget)) el("expImportar")?.classList.remove("arrastando"); });
aba?.addEventListener("drop", (ev) => {
  ev.preventDefault();
  el("expImportar")?.classList.remove("arrastando");
  if (ev.dataTransfer.files.length) importar([...ev.dataTransfer.files]);
});

// Início: só liga o banco quando a aba é aberta pela primeira vez
try { el("expConferente").value = localStorage.getItem(CHAVE_CONFERENTE) || nomesSugeridos()[0] || ""; } catch (e) {}
if (aba) {
  new MutationObserver(() => {
    if (aba.hidden) return;
    assinar();
    desenhar();
    el("expScan")?.focus({ preventScroll: true });
  }).observe(aba, { attributes: true, attributeFilter: ["hidden"] });
}
