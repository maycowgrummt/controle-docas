// Aba Programação CIF: lê a planilha de programação diária (uma aba por dia) e mostra na TV só as cargas CIF.
// Quem carrega a planilha grava no Firebase; a TV recebe sozinha e alterna com o Painel (app.js).
import { doc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, agora, esc, toast } from "./cronometro.js";
import { abasDeDia, lerAba, dataDoDia } from "./programacao-leitura.js";

const COLECAO_PROG = "programacao";
const DOC_ATUAL = "atual";  // só a programação publicada por último
const FUSO = "America/Sao_Paulo";

// blocos da aba do dia, pelo título acima do cabeçalho
const BLOCOS = {
  atraso: { nome: "Atraso", ordem: 0 },
  principal: { nome: "", ordem: 1 },
  extra: { nome: "Extra", ordem: 2 },
  frigorifico: { nome: "Frigorífico", ordem: 3 }
};

let programacao = null;   // o que está publicado
let arquivoAberto = null; // planilha carregada neste aparelho, para trocar o dia sem abrir de novo
let erroLeitura = "";

const el = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const hojeIso = () => new Date(agora()).toLocaleDateString("sv-SE", { timeZone: FUSO });
const fmt = (n, casas) => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });

async function abrirArquivo(arquivo) {
  if (!window.XLSX) { toast("A ferramenta de Excel não carregou. Verifique a internet e atualize a página."); return; }
  try {
    const wb = XLSX.read(new Uint8Array(await arquivo.arrayBuffer()), { type: "array" });
    const abas = abasDeDia(wb);
    if (!abas.length) { toast("Não achei abas de dia (01 a 31) nessa planilha."); return; }
    arquivoAberto = { nome: arquivo.name, wb, abas };
    const hoje = Number(hojeIso().slice(8));
    // a mesma data pode ter duas abas ("2" e "02"): fica a que tem mais cargas CIF
    const doDia = abas.filter((a) => a.dia === hoje)
      .map((a) => ({ ...a, n: lerAba(wb.Sheets[a.nome]).length }))
      .sort((x, y) => y.n - x.n)[0];
    desenharBarra(doDia?.nome || "");
    if (doDia) publicar(doDia.nome);
    else toast(`A planilha não tem a aba do dia ${pad(hoje)}. Escolha o dia na lista.`);
  } catch (e) {
    console.error("Erro ao ler a programação:", e);
    toast("Não consegui ler essa planilha. Confira se é o arquivo .xlsx da programação.");
  }
}

async function publicar(nomeAba) {
  const { nome, wb, abas } = arquivoAberto;
  const aba = abas.find((a) => a.nome === nomeAba);
  const cargas = lerAba(wb.Sheets[nomeAba]);
  const dados = { dia: dataDoDia(nome, aba.dia, hojeIso()), aba: nomeAba, arquivo: nome, carregadoEm: agora(), cargas };
  try {
    await setDoc(doc(db, COLECAO_PROG, DOC_ATUAL), dados);
    toast(`Programação do dia ${pad(aba.dia)} publicada: ${cargas.length} carga(s) CIF.`);
  } catch (e) {
    console.error("Erro ao publicar a programação:", e);
    toast(e.code === "permission-denied"
      ? "As regras do Firebase ainda não liberam a coleção \"programacao\"."
      : "Não foi possível publicar. Verifique a conexão e tente de novo.");
  }
}

// ----- Tela -----
function desenharBarra(abaEscolhida = programacao?.aba || "") {
  const sel = el("cifDia");
  if (!sel) return;
  sel.disabled = !arquivoAberto;
  sel.innerHTML = arquivoAberto
    ? arquivoAberto.abas.map((a) => `<option value="${esc(a.nome)}" ${a.nome === abaEscolhida ? "selected" : ""}>Dia ${esc(a.nome)}</option>`).join("")
    : `<option>Carregue a planilha</option>`;
  el("cifArquivo").textContent = arquivoAberto ? arquivoAberto.nome : "";
}

const docaCurta = (d) => { const m = /(\d+)/.exec(d); return m ? pad(Number(m[1])) : d; };
const ordemDoca = (d) => Number((/(\d+)/.exec(d) || [])[1]) || 999;
// tira a data do dia no começo do comentário ("23/12/26 UBIPLASTIC 28/12" -> "UBIPLASTIC 28/12")
const comentarioCurto = (c) => String(c).replace(/^\s*\d{1,2}\/\d{1,2}(\/\d{0,4})?\s*/, "").trim();

function desenhar() {
  const alvo = el("cifConteudo");
  if (!alvo) return;
  const msg = el("cifMensagem");
  msg.hidden = !erroLeitura;
  msg.textContent = erroLeitura;

  if (!programacao) {
    alvo.innerHTML = `<p class="cif-vazio">Nenhuma programação publicada ainda.<br><small>No Modo operação, use "Carregar programação" com a planilha do mês.</small></p>`;
    return;
  }

  const cargas = [...(programacao.cargas || [])].sort((a, b) =>
    BLOCOS[a.bloco].ordem - BLOCOS[b.bloco].ordem || ordemDoca(a.doca) - ordemDoca(b.doca) || a.carga.localeCompare(b.carga));
  const soma = (k) => cargas.reduce((s, c) => s + (c[k] || 0), 0);
  const [ano, mes, dia] = programacao.dia.split("-");
  const outroDia = programacao.dia !== hojeIso();
  const transportadoras = new Set(cargas.map((c) => c.transportadora).filter(Boolean)).size;

  alvo.innerHTML = `
    <div class="cif-topo">
      <h2>Programação CIF <span>${dia}/${mes}/${ano}</span></h2>
      <small>Atualizada às ${new Date(programacao.carregadoEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO })}</small>
    </div>
    ${outroDia ? `<p class="cif-aviso">Atenção: esta é a programação de ${dia}/${mes}, não a de hoje.</p>` : ""}
    <div class="cif-kpis">
      <div><span>Cargas</span><b>${cargas.length}</b></div>
      <div><span>Pedidos</span><b>${fmt(soma("pedidos"), 0)}</b></div>
      <div><span>Cubagem</span><b>${fmt(soma("cubagem"), 2)} m³</b></div>
      <div><span>Peso</span><b>${fmt(soma("peso"), 0)} kg</b></div>
      <div><span>Transportadoras</span><b>${transportadoras}</b></div>
    </div>
    ${cargas.length ? `
    <table class="cif-tabela">
      <thead><tr>
        <th>Carga</th><th class="n">Cubagem</th><th class="n">Pedidos</th><th class="n">Peso</th>
        <th>Comentários</th><th>UF</th><th>Transportadora</th><th>Doca</th>
      </tr></thead>
      <tbody>${cargas.map((c) => `<tr class="cif-${c.bloco}">
        <td><b>${esc(c.carga)}</b>${BLOCOS[c.bloco].nome ? ` <span class="cif-tag ${c.bloco}">${BLOCOS[c.bloco].nome}</span>` : ""}</td>
        <td class="n">${fmt(c.cubagem, 2)}</td>
        <td class="n">${fmt(c.pedidos, 0)}</td>
        <td class="n">${fmt(c.peso, 0)}</td>
        <td class="cif-coment">${esc(comentarioCurto(c.comentarios))}</td>
        <td>${esc(c.uf)}</td>
        <td>${c.transportadora ? esc(c.transportadora) : `<span class="cif-sem">A definir</span>`}</td>
        <td><span class="cif-doca">${esc(docaCurta(c.doca))}</span></td>
      </tr>`).join("")}</tbody>
    </table>` : `<p class="cif-vazio">Nenhuma carga CIF nesta programação.</p>`}`;
}

// ----- Eventos -----
el("btnCifCarregar")?.addEventListener("click", () => el("cifArquivoInput")?.click());
el("cifArquivoInput")?.addEventListener("change", (ev) => {
  const f = ev.target.files[0];
  ev.target.value = "";
  if (f) abrirArquivo(f);
});
el("cifDia")?.addEventListener("change", (ev) => { if (arquivoAberto) publicar(ev.target.value); });

onSnapshot(doc(db, COLECAO_PROG, DOC_ATUAL), (snap) => {
  programacao = snap.exists() ? snap.data() : null;
  erroLeitura = "";
  desenhar();
}, (e) => {
  console.error("Erro ao ler a programação:", e);
  erroLeitura = e.code === "permission-denied"
    ? "As regras do Firebase ainda não liberam a coleção \"programacao\"."
    : "Sem conexão com o banco da programação.";
  desenhar();
});

desenharBarra();
desenhar();
// virou o dia: atualiza o aviso de "não é a de hoje"
setInterval(desenhar, 60000);


// usado pelo app.js para decidir se a TV alterna para esta tela
window.Programacao = {
  temDadosDeHoje: () => !!programacao && programacao.dia === hojeIso() && (programacao.cargas || []).length > 0
};
