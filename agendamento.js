// Agendamento de caminhões: agenda, portaria, liberação, docas e fila do pátio na TV.
// Mesmo esquema do cronômetro: cada clique grava um evento e a situação é calculada a partir deles.
import { collection, doc, setDoc, onSnapshot, query, where, arrayUnion, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, agora, esc, fmtHora, toast, perguntarNome, nomesSugeridos, guardarNome, docaIndisponivel } from "./cronometro.js";

// Regras (valores iniciais, ajustar com o uso)
const COLECAO_AG = "agendamentos";
const LIMITE_POR_HORA = 4;
const TOLERANCIA_MIN = 15;      // até 15 min depois do horário ainda conta como no horário
const FALTOU_MIN = 120;         // 2h sem aparecer = não compareceu
const ESPERA_MEDIA_MIN = 30;    // fila do pátio: verde até 30 min, âmbar até 60, vermelho depois
const ESPERA_LONGA_MIN = 60;
const JANELA_PORTARIA_H = 3;    // portaria vê quem chega nas próximas 3h
const TOTAL_DOCAS = 38;
const MOTIVOS_RECUSA = ["Sem agendamento", "Pedido não faturado", "Documentação pendente", "Fora do horário", "Outro"];

const FUSO = "America/Sao_Paulo";
const MIN = 60000;
const CHAVE_PARTE = "darnel_agendamento_parte"; // cada computador abre na parte que usa (portaria, liberação...)

const SITUACOES = {
  agendado: "Agendado",
  patio: "No pátio",
  liberado: "Liberado",
  doca: "Na doca",
  concluido: "Concluído",
  saiu: "Saiu",
  recusado: "Recusado",
  cancelado: "Cancelado",
  faltou: "Não compareceu"
};
const ATIVOS = ["patio", "liberado", "doca", "concluido"]; // dentro da empresa
const NA_DOCA = ["liberado", "doca", "concluido"];

// Datas no fuso de Brasília (sem horário de verão desde 2019, por isso o -03:00 fixo)
const pad = (n) => String(n).padStart(2, "0");
const diaDe = (ms) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: FUSO });
const fmtHoraSo = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: FUSO });
const horaDe = (ms) => Number(fmtHoraSo.format(ms));
const msDe = (dia, h, m = 0) => new Date(`${dia}T${pad(h)}:${pad(m)}:00-03:00`).getTime();
const diaBr = (dia) => dia.split("-").reverse().join("/");

function somaDias(dia, n) {
  const d = new Date(`${dia}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return diaDe(d.getTime());
}

function duracao(ms) {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${pad(m % 60)}`;
}

// Situação e tempos a partir dos eventos
function calcularAg(a, t) {
  const evs = [...(a.eventos || [])].sort((x, y) => x.t - y.t);
  const r = { situacao: "agendado", chegada: null, liberadoEm: null, liberadoPor: "", doca: "", inicio: null, fim: null, saida: null, motivo: "" };

  for (const e of evs) {
    const s = r.situacao;
    if (e.tipo === "chegada" && s === "agendado") {
      r.situacao = "patio";
      r.chegada = e.t;
    } else if (e.tipo === "liberacao" && s === "patio") {
      r.situacao = "liberado";
      r.liberadoEm = e.t;
      r.liberadoPor = e.op;
      r.doca = e.doca;
    } else if (e.tipo === "recusa" && s === "patio") {
      r.situacao = "recusado";
      r.motivo = e.motivo || "";
    } else if (e.tipo === "inicio" && s === "liberado") {
      r.situacao = "doca";
      r.inicio = e.t;
    } else if (e.tipo === "fim" && s === "doca") {
      r.situacao = "concluido";
      r.fim = e.t;
    } else if (e.tipo === "saida" && (NA_DOCA.includes(s) || s === "recusado")) {
      if (s === "doca") r.fim = e.t; // esqueceram de finalizar
      r.situacao = "saiu";
      r.saida = e.t;
    } else if (e.tipo === "cancelado" && s === "agendado") {
      r.situacao = "cancelado";
      r.motivo = e.motivo || "";
    }
  }

  if (r.situacao === "agendado" && a.horario && t - a.horario > FALTOU_MIN * MIN) r.situacao = "faltou";
  return r;
}

// Estado da tela
let registros = {};
let erroLeitura = "";
let cancelarAssinatura = null;
let desdeAssinado = null;
let diaAgenda = diaDe(agora());
let parte = "agenda";
try { parte = localStorage.getItem(CHAVE_PARTE) || "agenda"; } catch (e) {}

const el = (id) => document.getElementById(id);

function lista() {
  const t = agora();
  return Object.values(registros).map((a) => ({ ...a, c: calcularAg(a, t) }));
}

const conta = (itens, dia, h, ignorarId) =>
  itens.filter((a) => a.dia === dia && a.horario && a.id !== ignorarId && horaDe(a.horario) === h && !["cancelado", "recusado"].includes(a.c.situacao)).length;

function proximaHoraLivre(itens, dia, h) {
  for (let i = 1; i < 24; i++) {
    const x = h + i;
    const d = x >= 24 ? somaDias(dia, 1) : dia;
    if (conta(itens, d, x % 24) < LIMITE_POR_HORA) return { dia: d, hora: x % 24 };
  }
  return null;
}

// Leitura em tempo real (de ontem em diante, ou desde o dia aberto na agenda)
function assinar() {
  const ontem = somaDias(diaDe(agora()), -1);
  const desde = diaAgenda < ontem ? diaAgenda : ontem;
  if (desde === desdeAssinado) return;
  if (cancelarAssinatura) cancelarAssinatura();
  registros = {};
  desdeAssinado = desde;

  cancelarAssinatura = onSnapshot(
    query(collection(db, COLECAO_AG), where("dia", ">=", desde)),
    (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "removed") delete registros[ch.doc.id];
        else registros[ch.doc.id] = { id: ch.doc.id, ...ch.doc.data() };
      });
      erroLeitura = "";
      desenhar();
    },
    (err) => {
      console.error("Erro ao ler agendamentos:", err);
      erroLeitura = err.code === "permission-denied"
        ? "As regras do Firebase ainda não liberam a coleção \"agendamentos\"."
        : "Sem conexão com o banco dos agendamentos.";
      desenhar();
    }
  );
}

// Gravação
async function registrar(a, evento, nome) {
  try {
    await setDoc(
      doc(db, COLECAO_AG, a.id),
      { atualizadoEm: serverTimestamp(), eventos: arrayUnion({ ...evento, t: agora(), op: nome }) },
      { merge: true }
    );
  } catch (e) {
    console.error("Erro ao gravar agendamento:", e);
    toast("Não foi possível gravar. Verifique a conexão e tente de novo.");
  }
}

// Pedaços de tela
const tagTipo = (a) => `<span class="ag-tag ${a.tipo}">${a.tipo === "entrega" ? "Entrega" : "Coleta"}</span>`;

function tagPontualidade(a, t) {
  const c = a.c;
  if (a.semAgendamento) return `<span class="ag-tag ruim">Sem agendamento</span>`;
  if (c.situacao === "faltou") return `<span class="ag-tag ruim">Não compareceu</span>`;
  if (!c.chegada) {
    const atraso = t - a.horario;
    return atraso > TOLERANCIA_MIN * MIN ? `<span class="ag-tag atraso">Atrasado ${duracao(atraso)}</span>` : "";
  }
  const dif = c.chegada - a.horario;
  if (dif > TOLERANCIA_MIN * MIN) return `<span class="ag-tag atraso">Chegou ${duracao(dif)} atrasado</span>`;
  if (dif < -60 * MIN) return `<span class="ag-tag neutra">Chegou ${duracao(-dif)} adiantado</span>`;
  return `<span class="ag-tag ok">No horário</span>`;
}

const placa = (p) => `<span class="ag-placa">${esc(p)}</span>`;
const botao = (acao, a, texto, classe = "") => `<button type="button" class="btn-ag ${classe}" data-ag-acao="${acao}" data-id="${esc(a.id)}">${texto}</button>`;

function linha(a, t, acoes = "", extra = "") {
  const hora = a.horario ? `${a.dia !== diaDe(t) ? diaBr(a.dia).slice(0, 5) + " " : ""}${fmtHora(a.horario)}` : "--:--";
  return `<div class="ag-linha st-${a.c.situacao}">
    <span class="ag-hora">${hora}</span>
    <div class="ag-principal">
      <b>${placa(a.placa)} ${esc(a.transportadora)}</b>
      <div>${esc(a.motorista)}${a.telefone ? " · " + esc(a.telefone) : ""}${a.pedido ? " · Pedido " + esc(a.pedido) : ""}${a.cliente ? " · " + esc(a.cliente) : ""}${a.volume ? ` · ${a.volume} m³` : ""}</div>
      ${a.obs ? `<div class="ag-obs">${esc(a.obs)}</div>` : ""}
    </div>
    <div class="ag-detalhe">${tagTipo(a)} ${tagPontualidade(a, t)} ${extra}</div>
    <div class="ag-acoes">${acoes}</div>
  </div>`;
}

const bloco = (titulo, itens, vazio, html) =>
  `<div class="ag-bloco"><h3>${titulo} <span class="ag-cont">${itens.length}</span></h3>${itens.length ? itens.map(html).join("") : `<p class="ag-vazio">${vazio}</p>`}</div>`;

function filtroBusca(a) {
  const q = (el("agBusca")?.value || "").trim().toLowerCase();
  return !q || `${a.placa} ${a.transportadora} ${a.motorista} ${a.pedido || ""} ${a.cliente || ""}`.toLowerCase().includes(q);
}

// Planilha que a portaria imprime e preenche à mão. Sem cliente, volume e telefone.
function planilhaPortaria() {
  if (!window.XLSX) { toast("A ferramenta de Excel não carregou. Verifique a internet e atualize a página."); return; }
  const doDia = lista()
    .filter((a) => a.dia === diaAgenda && a.horario && a.c.situacao !== "cancelado")
    .sort((x, y) => x.horario - y.horario);
  if (!doDia.length) { toast(`Nenhum agendamento em ${diaBr(diaAgenda)}.`); return; }

  const folha = XLSX.utils.aoa_to_sheet([
    [`Portaria · Agendamentos de ${diaBr(diaAgenda)}`],
    [],
    ["Horário", "Tipo", "Placa", "Transportadora", "Motorista", "Nº do pedido",
     "Hora de chegada", "Liberado (S/N)", "Doca", "Hora de saída", "Observação"],
    ...doDia.map((a) => [
      fmtHora(a.horario), a.tipo === "entrega" ? "Entrega" : "Coleta", a.placa,
      a.transportadora, a.motorista, a.pedido || "", "", "", "", "", ""
    ])
  ]);
  folha["!cols"] = [8, 9, 10, 24, 22, 16, 15, 14, 7, 13, 30].map((wch) => ({ wch }));
  const arquivo = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(arquivo, folha, "Portaria");
  XLSX.writeFile(arquivo, `portaria_${diaAgenda}.xlsx`);
}

// Link de WhatsApp com a mensagem pronta (abre no computador, ninguém envia nada sozinho)
function linkWhats(a) {
  const num = String(a.telefone || "").replace(/\D/g, "");
  if (num.length < 10) return "";
  const msg = `Olá ${a.motorista}, aqui é da Darnel. O caminhão ${a.placa} está liberado para a Doca ${a.c.doca}. Pode entrar.`;
  return `<a class="btn-ag whats" href="https://wa.me/55${num}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a>`;
}

// Agenda
function desenharAgenda(itens, t) {
  const doDia = itens.filter((a) => a.dia === diaAgenda && a.horario);
  const validos = doDia.filter((a) => !["cancelado", "recusado"].includes(a.c.situacao));
  const horas = [...Array(24).keys()];
  const lotadas = horas.filter((h) => conta(itens, diaAgenda, h) > LIMITE_POR_HORA).length;
  const faltas = doDia.filter((a) => a.c.situacao === "faltou").length;
  const hoje = diaDe(t);
  const horaAgora = horaDe(t);

  const resumo = `
    <div class="ag-resumo">
      <div class="ag-kpi"><span>Agendados</span><b>${validos.length}</b></div>
      <div class="ag-kpi"><span>Coletas</span><b>${validos.filter((a) => a.tipo === "coleta").length}</b></div>
      <div class="ag-kpi"><span>Entregas</span><b>${validos.filter((a) => a.tipo === "entrega").length}</b></div>
      <div class="ag-kpi"><span>Vagas livres</span><b>${Math.max(0, 24 * LIMITE_POR_HORA - validos.length)}</b></div>
      <div class="ag-kpi ${lotadas ? "alerta" : ""}"><span>Horas acima do limite</span><b>${lotadas}</b></div>
      <div class="ag-kpi ${faltas ? "alerta" : ""}"><span>Não compareceram</span><b>${faltas}</b></div>
    </div>`;

  const grade = horas.map((h) => {
    const daHora = doDia.filter((a) => horaDe(a.horario) === h).sort((x, y) => x.horario - y.horario);
    const n = conta(itens, diaAgenda, h);
    const nivel = n > LIMITE_POR_HORA ? "cheia" : n === LIMITE_POR_HORA ? "meio" : "";
    const quando = diaAgenda < hoje || (diaAgenda === hoje && h < horaAgora) ? "passada" : diaAgenda === hoje && h === horaAgora ? "agora" : "";
    const chips = daHora.map((a) => `
      <span class="ag-chip st-${a.c.situacao}" title="${esc(SITUACOES[a.c.situacao])} · ${esc(a.motorista)}${a.excecao ? " · agendado acima do limite" : ""}">
        <b>${fmtHora(a.horario)}</b> ${placa(a.placa)} ${esc(a.transportadora)} ${tagTipo(a)}
        ${a.c.situacao === "agendado" ? botao("cancelar", a, "✕", "mini") : ""}
      </span>`).join("");
    return `<div class="ag-hora-linha ${quando}">
      <span class="ag-hora-rotulo">${pad(h)}:00</span>
      <span class="ag-lotacao ${nivel}"><span class="tubo"><i style="width:${Math.min(100, (n / LIMITE_POR_HORA) * 100)}%"></i></span>${n}/${LIMITE_POR_HORA}</span>
      <div class="ag-chips">${chips || `<span class="ag-vazio">livre</span>`}</div>
    </div>`;
  }).join("");

  const legenda = ["agendado", "patio", "liberado", "doca", "concluido", "saiu", "faltou"]
    .map((s) => `<span><i class="st-${s}"></i>${SITUACOES[s]}</span>`).join("");

  return `
    <div class="ag-barra">
      <label>Dia <input type="date" id="agDia" value="${diaAgenda}"></label>
      <button type="button" class="btn-ag" data-ag-dia="-1">‹ Anterior</button>
      <button type="button" class="btn-ag" data-ag-dia="0">Hoje</button>
      <button type="button" class="btn-ag" data-ag-dia="1">Próximo ›</button>
      <button type="button" class="btn-ag verde grande" data-ag-planilha>⬇ Planilha da portaria</button>
      <button type="button" class="btn-ag azul grande" data-ag-novo="agenda">+ Novo agendamento</button>
    </div>
    ${resumo}
    <div class="ag-grade">${grade}</div>
    <div class="ag-legenda">${legenda}</div>`;
}

// Chegadas: a portaria liga e o Faturamento registra aqui
function desenharPortaria(itens, t) {
  const esperados = itens
    .filter((a) => ["agendado", "faltou"].includes(a.c.situacao) && a.horario
      && a.horario - t < JANELA_PORTARIA_H * 60 * MIN && t - a.horario < 12 * 60 * MIN)
    .sort((x, y) => x.horario - y.horario);
  const aguardando = itens.filter((a) => a.c.situacao === "patio").sort((x, y) => x.c.chegada - y.c.chegada);
  const liberados = itens.filter((a) => a.c.situacao === "liberado").sort((x, y) => x.c.liberadoEm - y.c.liberadoEm);
  const dentro = itens.filter((a) => ["doca", "concluido"].includes(a.c.situacao)).sort((x, y) => x.c.chegada - y.c.chegada);
  const recusados = itens.filter((a) => a.c.situacao === "recusado" && diaDe(a.c.chegada) === diaDe(t));

  return `
    <div class="ag-barra">
      <button type="button" class="btn-ag azul grande" data-ag-novo="sem-agenda">Chegou sem agendamento</button>
    </div>
    <p class="ag-dica">Quando a portaria ligar avisando a placa, clique em Chegou. A liberação fica na parte Liberação.</p>
    <div class="ag-colunas">
      <div>
        ${bloco(`Esperados (próximas ${JANELA_PORTARIA_H}h e atrasados)`, esperados.filter(filtroBusca), "Ninguém previsto agora.",
          (a) => linha(a, t, botao("chegou", a, "Chegou", "verde")))}
      </div>
      <div>
        ${bloco("Aguardando liberação do Faturamento", aguardando.filter(filtroBusca), "Nenhum caminhão aguardando.",
          (a) => linha(a, t, "", `<span class="ag-tag atraso">esperando ${duracao(t - a.c.chegada)}</span>`))}
        ${bloco("Liberados para entrar", liberados.filter(filtroBusca), "Nenhum liberado agora.",
          (a) => linha(a, t, `<b class="ag-doca">Doca ${esc(a.c.doca)}</b>${linkWhats(a)}`, `<span class="ag-tag neutra">liberado ${fmtHora(a.c.liberadoEm)} por ${esc(a.c.liberadoPor)}</span>`))}
        ${bloco("Dentro da empresa", dentro.filter(filtroBusca), "Nenhum.",
          (a) => linha(a, t, botao("saiu", a, "Saiu"), `<span class="ag-tag ${a.c.situacao === "concluido" ? "ok" : "neutra"}">${a.c.situacao === "concluido" ? "concluído, pode sair" : "na Doca " + esc(a.c.doca)}</span>`))}
        ${bloco("Recusados hoje", recusados.filter(filtroBusca), "Nenhum.",
          (a) => linha(a, t, "", `<span class="ag-tag ruim">${esc(a.c.motivo)}</span>`))}
      </div>
    </div>`;
}

// Liberação (Faturamento logístico)
function desenharLiberacao(itens, t) {
  const aguardando = itens.filter((a) => a.c.situacao === "patio").sort((x, y) => x.c.chegada - y.c.chegada);
  const naDoca = itens.filter((a) => NA_DOCA.includes(a.c.situacao)).sort((x, y) => x.c.doca.localeCompare(y.c.doca));

  return `
    ${bloco("Aguardando liberação", aguardando.filter(filtroBusca), "Nenhum caminhão aguardando liberação.",
      (a) => linha(a, t,
        botao("liberar", a, "Liberar", "verde") + botao("recusar", a, "Recusar", "vermelho"),
        `<span class="ag-tag ${t - a.c.chegada > ESPERA_LONGA_MIN * MIN ? "ruim" : "atraso"}">chegou ${fmtHora(a.c.chegada)} · esperando ${duracao(t - a.c.chegada)}</span>`))}
    <div class="ag-bloco"><h3>Docas com caminhão <span class="ag-cont">${naDoca.length} de ${TOTAL_DOCAS}</span></h3>
      <div class="ag-docas">${naDoca.map((a) => cardDoca(a, t)).join("") || `<p class="ag-vazio">Nenhuma.</p>`}</div>
    </div>`;
}

function textoNaDoca(a, t) {
  if (a.c.situacao === "liberado") return "indo para a doca";
  if (a.c.situacao === "concluido") return `concluído às ${fmtHora(a.c.fim)}`;
  return `${a.tipo === "entrega" ? "descarregando" : "carregando"} há ${duracao(t - a.c.inicio)}`;
}

const cardDoca = (a, t) => `
  <div class="ag-doca-card st-${a.c.situacao}">
    <b>Doca ${esc(a.c.doca)}</b>${placa(a.placa)}
    <div>${esc(a.transportadora)}</div>
    <div>${textoNaDoca(a, t)}</div>
  </div>`;

// Docas (operação)
function desenharDocas(itens, t) {
  const indo = itens.filter((a) => a.c.situacao === "liberado").sort((x, y) => x.c.liberadoEm - y.c.liberadoEm);
  const na = itens.filter((a) => a.c.situacao === "doca").sort((x, y) => x.c.inicio - y.c.inicio);
  return `
    <p class="ag-dica">O cronômetro de cada cliente continua no Painel. Aqui é o tempo do caminhão na doca.</p>
    <div class="ag-colunas">
      ${bloco("Liberados, indo para a doca", indo.filter(filtroBusca), "Nenhum.",
        (a) => linha(a, t, `<b class="ag-doca">Doca ${esc(a.c.doca)}</b>` + botao("iniciar", a, "Iniciar", "azul")))}
      ${bloco("Carregando / descarregando", na.filter(filtroBusca), "Nenhum.",
        (a) => linha(a, t, `<b class="ag-doca">Doca ${esc(a.c.doca)}</b>` + botao("finalizar", a, "Finalizar", "verde"), `<span class="ag-tag neutra">${duracao(t - a.c.inicio)}</span>`))}
    </div>`;
}

const PARTES = { agenda: desenharAgenda, portaria: desenharPortaria, liberacao: desenharLiberacao, docas: desenharDocas };

// Faixa do pátio na TV (aba Painel)
function desenharPatio(itens, t) {
  const faixa = el("patioTv");
  if (!faixa) return;
  const fila = itens.filter((a) => a.c.situacao === "patio").sort((x, y) => x.c.chegada - y.c.chegada);
  const proximas = itens
    .filter((a) => a.c.situacao === "agendado" && a.horario && a.horario - t < 6 * 60 * MIN)
    .sort((x, y) => x.horario - y.horario)
    .slice(0, 6);

  faixa.hidden = !fila.length && !proximas.length;
  if (faixa.hidden) return;

  const media = fila.length ? fila.reduce((s, a) => s + (t - a.c.chegada), 0) / fila.length : 0;
  el("patioQtd").textContent = String(fila.length);
  el("patioEspera").textContent = fila.length ? `espera média ${duracao(media)}` : "";
  el("patioFila").innerHTML = fila.map((a) => {
    const esp = t - a.c.chegada;
    const nivel = esp > ESPERA_LONGA_MIN * MIN ? "longo" : esp > ESPERA_MEDIA_MIN * MIN ? "medio" : "";
    return `<span class="patio-item ${nivel}">${placa(a.placa)}<span class="patio-nome">${esc(a.transportadora)}</span><b>${duracao(esp)}</b></span>`;
  }).join("") || `<span class="ag-vazio">Pátio vazio</span>`;
  el("patioProximas").innerHTML = proximas.map((a) =>
    `<span class="patio-item proxima"><b>${fmtHora(a.horario)}</b>${placa(a.placa)}<span class="patio-nome">${esc(a.transportadora)}</span>${t - a.horario > TOLERANCIA_MIN * MIN ? `<span class="ag-tag atraso">atrasado</span>` : ""}</span>`
  ).join("") || `<span class="ag-vazio">Nenhuma chegada prevista</span>`;
}

// Caminhão no card da doca e na faixa das livres
function pintarDocas(itens = lista(), t = agora()) {
  const porDoca = {};
  itens.filter((a) => NA_DOCA.includes(a.c.situacao) && a.c.doca).forEach((a) => { porDoca[a.c.doca] = a; });

  document.querySelectorAll("#painel .card[data-doca]").forEach((card) => {
    const a = porDoca[card.dataset.doca];
    let faixa = card.querySelector(".doca-caminhao");
    if (!a) { faixa?.remove(); return; }
    if (!faixa) {
      faixa = document.createElement("div");
      faixa.className = "doca-caminhao";
      card.querySelector(".doca-status")?.after(faixa);
    }
    const html = `${placa(a.placa)}<span>${esc(a.transportadora)} · ${textoNaDoca(a, t)}</span>`;
    if (faixa.innerHTML !== html) faixa.innerHTML = html;
  });

  document.querySelectorAll("#painel .chip-doca").forEach((chip) => {
    chip.classList.toggle("com-caminhao", !!porDoca[chip.dataset.doca]);
  });
}

// Desenho geral
function desenhar() {
  const itens = lista();
  const t = agora();
  desenharPatio(itens, t);
  pintarDocas(itens, t);

  const aba = el("aba-agendamento");
  if (!aba || aba.hidden) return;

  document.querySelectorAll(".ag-partes button").forEach((b) => {
    const ativa = b.dataset.parte === parte;
    b.classList.toggle("ativa", ativa);
    b.setAttribute("aria-selected", String(ativa));
  });
  const msg = el("agMensagem");
  msg.textContent = erroLeitura;
  msg.hidden = !erroLeitura;

  // não redesenha a parte enquanto alguém digita a data na agenda
  if (document.activeElement?.id === "agDia") return;
  el("agConteudo").innerHTML = (PARTES[parte] || desenharAgenda)(itens, t);
}

// Janelas
function opcoesDocas(itens, docaAtual = "") {
  const ocupadas = {};
  itens.filter((a) => NA_DOCA.includes(a.c.situacao) && a.c.doca).forEach((a) => { ocupadas[a.c.doca] = a.placa; });
  // clientes da planilha em cada doca, pra ajudar a escolher onde a coleta vai encostar
  const cargas = {};
  document.querySelectorAll("#painel .cliente[data-doca]").forEach((c) => {
    (cargas[c.dataset.doca] ??= []).push(c.dataset.cliente);
  });
  return [...Array(TOTAL_DOCAS).keys()].map((i) => {
    const d = pad(i + 1);
    const motivo = ocupadas[d] ? `ocupada (${ocupadas[d]})` : docaIndisponivel(d) ? "indisponível" : "";
    const carga = cargas[d] ? ` · carga: ${cargas[d].slice(0, 2).join(", ")}${cargas[d].length > 2 ? "..." : ""}` : "";
    return `<option value="${d}" ${motivo ? "disabled" : ""} ${d === docaAtual ? "selected" : ""}>Doca ${d}${motivo ? " - " + motivo : carga}</option>`;
  }).join("");
}

async function liberar(a) {
  let doca = "";
  const nome = await perguntarNome({
    titulo: `Liberar ${a.placa}`,
    detalhe: `${a.transportadora} · ${a.tipo === "entrega" ? "Entrega" : "Coleta"}${a.cliente ? " · " + a.cliente : ""}`,
    extraHtml: `
      <label class="senha-rotulo" for="agDocaEscolha">Doca</label>
      <select id="agDocaEscolha" class="senha-campo campo-nome ag-select"><option value="">Escolha a doca</option>${opcoesDocas(lista())}</select>`,
    validarExtra: (fundo) => {
      const sel = fundo.querySelector("#agDocaEscolha");
      if (!sel.value) { sel.focus(); return "Escolha a doca."; }
      return "";
    },
    capturar: (fundo) => { doca = fundo.querySelector("#agDocaEscolha").value; }
  });
  if (!nome) return;
  // alguém pode ter liberado outro caminhão pra mesma doca enquanto isso
  const ocupante = lista().find((x) => NA_DOCA.includes(x.c.situacao) && x.c.doca === doca);
  if (ocupante) { toast(`A Doca ${doca} acabou de ser ocupada por ${ocupante.placa}. Escolha outra.`); return; }
  if (docaIndisponivel(doca)) { toast(`A Doca ${doca} ficou indisponível. Escolha outra.`); return; }
  registrar(a, { tipo: "liberacao", doca }, nome);
}

async function comMotivo(a, tipo, titulo, rotulo, opcoes) {
  let motivo = "";
  const campo = opcoes
    ? `<select id="agMotivo" class="senha-campo campo-nome ag-select">${opcoes.map((m) => `<option>${esc(m)}</option>`).join("")}</select>`
    : `<input id="agMotivo" class="senha-campo campo-nome" type="text" maxlength="80" autocomplete="off">`;
  const nome = await perguntarNome({
    titulo,
    detalhe: `${a.placa} · ${a.transportadora}`,
    extraHtml: `<label class="senha-rotulo" for="agMotivo">${rotulo}</label>${campo}`,
    capturar: (fundo) => { motivo = fundo.querySelector("#agMotivo").value.trim(); }
  });
  if (nome) registrar(a, { tipo, ...(motivo ? { motivo } : {}) }, nome);
}

const ACOES = {
  chegou: { evento: "chegada", titulo: "Chegou" },
  iniciar: { evento: "inicio", titulo: "Iniciar na doca" },
  finalizar: { evento: "fim", titulo: "Finalizar na doca" },
  saiu: { evento: "saida", titulo: "Saiu da empresa" }
};

async function executar(acao, a) {
  if (acao === "liberar") return liberar(a);
  if (acao === "recusar") return comMotivo(a, "recusa", `Recusar ${a.placa}`, "Motivo da recusa", MOTIVOS_RECUSA);
  if (acao === "cancelar") return comMotivo(a, "cancelado", `Cancelar agendamento das ${fmtHora(a.horario)}`, "Motivo (opcional)");
  const def = ACOES[acao];
  if (!def) return;
  const nome = await perguntarNome({ titulo: `${def.titulo}: ${a.placa}`, detalhe: `${a.transportadora} · ${a.motorista}` });
  if (nome) registrar(a, { tipo: def.evento }, nome);
}

// Formulário de agendamento (ou de chegada sem agendamento)
function abrirFormulario(semAgenda) {
  if (document.querySelector(".ag-form-fundo")) return;
  const itens = lista();
  const t = agora();
  const transportadoras = [...new Set(itens.map((a) => a.transportadora))].sort();
  const horaSugerida = diaAgenda === diaDe(t) ? Math.min(23, horaDe(t) + 1) : 7;

  const fundo = document.createElement("div");
  fundo.className = "senha-fundo ag-form-fundo";
  fundo.innerHTML = `
    <form class="senha-janela ag-janela" novalidate>
      <h2 class="senha-titulo">${semAgenda ? "Chegou sem agendamento" : "Novo agendamento"}</h2>
      <p class="senha-detalhe">${semAgenda ? "O pedido de liberação vai direto para o Faturamento logístico." : `Limite de ${LIMITE_POR_HORA} caminhões por hora.`}</p>
      <div class="ag-form">
        <div class="ag-tipo">
          <label><input type="radio" name="tipo" value="coleta" checked> Coleta (carregar)</label>
          <label><input type="radio" name="tipo" value="entrega"> Entrega (descarregar)</label>
        </div>
        ${semAgenda ? "" : `
        <label>Dia <input type="date" name="dia" value="${diaAgenda}" required></label>
        <div class="ag-duplo">
          <label>Hora <select name="hora">${[...Array(24).keys()].map((h) => `<option value="${h}" ${h === horaSugerida ? "selected" : ""}>${pad(h)}h</option>`).join("")}</select></label>
          <label>Min <select name="minuto"><option>00</option><option>15</option><option>30</option><option>45</option></select></label>
        </div>`}
        <label>Placa <input name="placa" maxlength="8" autocomplete="off" placeholder="ABC1D23" required></label>
        <label>Transportadora <input name="transportadora" maxlength="60" list="agListaTransp" autocomplete="off" required></label>
        <datalist id="agListaTransp">${transportadoras.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
        <label>Motorista <input name="motorista" maxlength="60" autocomplete="off" required></label>
        <label>Telefone (WhatsApp) <input name="telefone" maxlength="20" inputmode="tel" placeholder="(41) 99999-9999"></label>
        <label>Nº do pedido <input name="pedido" maxlength="60" autocomplete="off" placeholder="vários: separe por vírgula"></label>
        <label>Cliente / fornecedor <input name="cliente" maxlength="60" autocomplete="off"></label>
        <label>Volume (m³) <input name="volume" type="number" min="0" step="0.01" inputmode="decimal"></label>
        <label class="largo">Observação <input name="obs" maxlength="120" autocomplete="off"></label>
        <label class="largo">Seu nome <input name="nome" maxlength="40" list="agListaNomes" autocomplete="off" required></label>
        <datalist id="agListaNomes">${nomesSugeridos().map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
        <div class="ag-aviso largo" hidden></div>
      </div>
      <p class="senha-erro" role="alert"></p>
      <div class="senha-botoes">
        <button type="button" class="btn-senha cancelar">Cancelar</button>
        <button type="submit" class="btn-senha confirmar">${semAgenda ? "Registrar chegada" : "Agendar"}</button>
      </div>
    </form>`;

  const f = fundo.querySelector("form");
  const erro = fundo.querySelector(".senha-erro");
  const aviso = fundo.querySelector(".ag-aviso");
  let excecao = false;

  const conferirLotacao = () => {
    if (semAgenda) return;
    const h = Number(f.hora.value);
    const n = conta(lista(), f.dia.value, h);
    if (n < LIMITE_POR_HORA) { aviso.hidden = true; excecao = false; return; }
    const livre = proximaHoraLivre(lista(), f.dia.value, h);
    aviso.hidden = false;
    aviso.innerHTML = `<b>${pad(h)}h já tem ${n} caminhões (limite ${LIMITE_POR_HORA}).</b>
      ${livre ? `Próximo horário livre: ${livre.dia !== f.dia.value ? diaBr(livre.dia) + " " : ""}${pad(livre.hora)}h.
      <span class="ag-aviso-botoes">
        <button type="button" class="btn-ag verde" data-usar-dia="${livre.dia}" data-usar-hora="${livre.hora}">Usar ${pad(livre.hora)}h</button>
        <button type="button" class="btn-ag" data-excecao>Agendar mesmo assim</button>
      </span>` : ""}
      ${excecao ? `<em>Vai ficar marcado como acima do limite.</em>` : ""}`;
  };

  const fechar = () => fundo.remove();
  fundo.querySelector(".cancelar").addEventListener("click", fechar);
  fundo.addEventListener("keydown", (ev) => { if (ev.key === "Escape") fechar(); });
  f.addEventListener("change", (ev) => { if (["dia", "hora"].includes(ev.target.name)) { excecao = false; conferirLotacao(); } });
  aviso.addEventListener("click", (ev) => {
    const usar = ev.target.closest("[data-usar-hora]");
    if (usar) {
      f.dia.value = usar.dataset.usarDia;
      f.hora.value = usar.dataset.usarHora;
      f.minuto.value = "00";
      excecao = false;
    }
    if (ev.target.closest("[data-excecao]")) excecao = true;
    conferirLotacao();
  });

  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const placaLimpa = f.placa.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const campos = {
      tipo: f.tipo.value,
      placa: placaLimpa,
      transportadora: f.transportadora.value.trim(),
      motorista: f.motorista.value.trim(),
      telefone: f.telefone.value.trim(),
      pedido: f.pedido.value.trim(),
      cliente: f.cliente.value.trim(),
      volume: Math.max(0, parseFloat(String(f.volume.value).replace(",", ".")) || 0),
      obs: f.obs.value.trim()
    };
    const nome = f.nome.value.trim();
    const problema =
      !/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(placaLimpa) ? "Placa inválida. Use o formato ABC1D23 ou ABC1234." :
      !/\p{L}/u.test(campos.transportadora) ? "Preencha a transportadora." :
      !/\p{L}/u.test(campos.motorista) ? "Preencha o nome do motorista." :
      !/\p{L}/u.test(nome) ? "Digite o seu nome, com letras." : "";
    if (problema) { erro.textContent = problema; return; }

    const agoraMs = agora();
    let dados;
    if (semAgenda) {
      const jaAgendado = lista().find((a) => a.placa === placaLimpa && ["agendado", "faltou"].includes(a.c.situacao));
      if (jaAgendado) {
        erro.textContent = `Essa placa está agendada para ${diaBr(jaAgendado.dia)} ${fmtHora(jaAgendado.horario)}. Use o botão Chegou na lista de esperados.`;
        return;
      }
      dados = { ...campos, dia: diaDe(agoraMs), horario: null, semAgendamento: true, eventos: [{ tipo: "chegada", t: agoraMs, op: nome }] };
    } else {
      const dia = f.dia.value;
      const h = Number(f.hora.value);
      if (!dia) { erro.textContent = "Escolha o dia."; return; }
      const horario = msDe(dia, h, Number(f.minuto.value));
      if (horario < agoraMs - 60 * MIN) { erro.textContent = "Esse horário já passou."; return; }
      if (conta(lista(), dia, h) >= LIMITE_POR_HORA && !excecao) {
        erro.textContent = "Essa hora está cheia. Use o próximo horário livre ou clique em Agendar mesmo assim.";
        conferirLotacao();
        return;
      }
      const repetido = lista().find((a) => a.placa === placaLimpa && a.dia === dia && ["agendado", ...ATIVOS].includes(a.c.situacao));
      if (repetido && !confirm(`${placaLimpa} já tem agendamento em ${diaBr(dia)} às ${fmtHora(repetido.horario || agoraMs)}. Agendar de novo?`)) return;
      dados = { ...campos, dia, horario, semAgendamento: false, excecao, eventos: [{ tipo: "agendado", t: agoraMs, op: nome }] };
    }

    const botaoOk = f.querySelector(".confirmar");
    botaoOk.disabled = true;
    try {
      await setDoc(doc(collection(db, COLECAO_AG)), { ...dados, criadoPor: nome, atualizadoEm: serverTimestamp() });
      guardarNome(nome);
      fechar();
      toast(semAgenda ? `${placaLimpa} registrado no pátio. Aguardando liberação do Faturamento.` : `${placaLimpa} agendado para ${diaBr(dados.dia)} às ${fmtHora(dados.horario)}.`);
    } catch (e) {
      console.error("Erro ao gravar agendamento:", e);
      erro.textContent = "Não foi possível gravar. Verifique a conexão e tente de novo.";
      botaoOk.disabled = false;
    }
  });

  document.body.appendChild(fundo);
  const ultimoNome = nomesSugeridos()[0];
  if (ultimoNome) f.nome.value = ultimoNome;
  conferirLotacao();
  f.placa.focus();
}

// Cliques
document.addEventListener("click", (ev) => {
  if (!ev.target.closest("#aba-agendamento")) return;
  if (!document.body.classList.contains("modo-operacao")) return;

  const parteBtn = ev.target.closest(".ag-partes button");
  if (parteBtn) {
    parte = parteBtn.dataset.parte;
    try { localStorage.setItem(CHAVE_PARTE, parte); } catch (e) {}
    desenhar();
    return;
  }

  const diaBtn = ev.target.closest("[data-ag-dia]");
  if (diaBtn) {
    const n = Number(diaBtn.dataset.agDia);
    diaAgenda = n === 0 ? diaDe(agora()) : somaDias(diaAgenda, n);
    assinar();
    desenhar();
    return;
  }

  if (ev.target.closest("[data-ag-planilha]")) { planilhaPortaria(); return; }

  const novo = ev.target.closest("[data-ag-novo]");
  if (novo) { abrirFormulario(novo.dataset.agNovo === "sem-agenda"); return; }

  const b = ev.target.closest("[data-ag-acao]");
  if (!b) return;
  const a = lista().find((x) => x.id === b.dataset.id);
  if (a) executar(b.dataset.agAcao, a);
});

document.addEventListener("change", (ev) => {
  if (ev.target.id !== "agDia" || !ev.target.value) return;
  diaAgenda = ev.target.value;
  ev.target.blur();
  assinar();
  desenhar();
});

el("agBusca")?.addEventListener("input", desenhar);

// redesenha ao abrir a aba
const aba = el("aba-agendamento");
if (aba) new MutationObserver(() => { if (!aba.hidden) desenhar(); }).observe(aba, { attributes: true, attributeFilter: ["hidden"] });

// Início
assinar();
setInterval(() => {
  assinar(); // passou da meia-noite: anda a janela de leitura
  desenhar();
}, 15000);

// usado pelo app.js depois de redesenhar os cards
window.Agendamento = { pintarDocas: () => pintarDocas() };
