// Aba Programação CIF: lê a planilha de programação diária (uma aba por dia) e mostra na TV só as cargas CIF.
// Quem carrega a planilha grava no Firebase; a TV recebe sozinha. Inclui as cargas paletizadas.
import { doc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, agora, esc, toast } from "./cronometro.js";
import { abasDeDia, lerAba, lerPaletizadas, dataDoDia } from "./programacao-leitura.js";
import { htmlProgramacao } from "./programacao-tela.js";

const COLECAO_PROG = "programacao";
const DOC_ATUAL = "atual";  // só a programação publicada por último
const FUSO = "America/Sao_Paulo";

let programacao = null;   // o que está publicado
let arquivoAberto = null; // planilha carregada neste aparelho, para trocar o dia sem abrir de novo
let erroLeitura = "";

const el = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const hojeIso = () => new Date(agora()).toLocaleDateString("sv-SE", { timeZone: FUSO });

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
  const paletizadas = lerPaletizadas(wb.Sheets[nomeAba]);
  const dados = { dia: dataDoDia(nome, aba.dia, hojeIso()), aba: nomeAba, arquivo: nome, carregadoEm: agora(), cargas, paletizadas };
  try {
    await setDoc(doc(db, COLECAO_PROG, DOC_ATUAL), dados);
    toast(`Programação do dia ${pad(aba.dia)} publicada: ${cargas.length} carga(s) CIF e ${paletizadas.length} paletizada(s).`);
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

function desenhar() {
  const alvo = el("cifConteudo");
  if (!alvo) return;
  const msg = el("cifMensagem");
  msg.hidden = !erroLeitura;
  msg.textContent = erroLeitura;
  alvo.innerHTML = htmlProgramacao(programacao, hojeIso());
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

// diz se já tem a programação de hoje publicada
window.Programacao = {
  temDadosDeHoje: () => !!programacao && programacao.dia === hojeIso() && (programacao.cargas || []).length > 0
};
