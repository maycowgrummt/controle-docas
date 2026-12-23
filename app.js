const input = document.getElementById("arquivoExcel");
const btnUploadTrigger = document.getElementById("btnUploadTrigger");
const painel = document.getElementById("painel");

// Elementos de KPI
const kpiDocas = document.getElementById("kpi-docas");
const kpiPedidos = document.getElementById("kpi-pedidos");
const kpiCubagem = document.getElementById("kpi-cubagem");

// Senha de administração (só muda aqui)
const SENHA_ADMIN = "9704";
window.conferirSenhaAdmin = (digitada) => digitada === SENHA_ADMIN;

// Volume no formato 1.522,41
window.formatarM3 = (valor) => valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Número dos indicadores sobe/desce até o valor novo em vez de pular
const MOVIMENTO_REDUZIDO = window.matchMedia("(prefers-reduced-motion: reduce)");
const NUMERO_BR = /\d[\d.]*(?:,\d+)?/g; // 14 · 5 / 38 · 1.522,41
window.mostrarNumero = (el, texto) => {
  if (!el) return;
  texto = String(texto);
  if (el.dataset.alvo === texto) return;
  const anterior = el.dataset.alvo ?? el.textContent;
  el.dataset.alvo = texto;

  const de = anterior.match(NUMERO_BR) || [];
  const para = texto.match(NUMERO_BR) || [];
  const molde = (s) => s.replace(NUMERO_BR, "#");
  // só anima se o formato for igual (ex.: "2 / 8" pra "3 / 8")
  if (MOVIMENTO_REDUZIDO.matches || !para.length || de.length !== para.length || molde(anterior) !== molde(texto)) {
    el.textContent = texto;
    return;
  }

  const ler = (s) => parseFloat(s.replace(/\./g, "").replace(",", "."));
  const casas = (s) => (s.split(",")[1] || "").length;
  const inicio = performance.now();
  const DURACAO_MS = 700;
  const passo = (instante) => {
    if (el.dataset.alvo !== texto) return; // já chegou outro valor
    const p = Math.min(1, (instante - inicio) / DURACAO_MS);
    if (p >= 1) { el.textContent = texto; return; }
    const suave = 1 - Math.pow(1 - p, 3);
    let i = 0;
    el.textContent = texto.replace(NUMERO_BR, (alvo) => {
      const v = ler(de[i]) + (ler(alvo) - ler(de[i])) * suave;
      const c = casas(alvo);
      i++;
      return v.toLocaleString("pt-BR", { minimumFractionDigits: c, maximumFractionDigits: c });
    });
    requestAnimationFrame(passo);
  };
  requestAnimationFrame(passo);
  // com a aba em segundo plano a animação não roda, então garante o valor final
  setTimeout(() => {
    if (el.dataset.alvo === texto) el.textContent = texto;
  }, DURACAO_MS + 100);
};

// Ícones do botão Modo operação
const svgIcone = (caminhos) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${caminhos}</svg>`;
const ROTULO_MODO_DESLIGADO = `${svgIcone('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>')}Modo operação`;
const ROTULO_MODO_LIGADO = `${svgIcone('<path d="M20 6 9 17l-5-5"/>')}Operando`;

// Modo operação e abas
// fica salvo no aparelho, o tablet do encarregado liga uma vez só
const CHAVE_MODO = "darnel_modo_operacao";
const btnModoOperacao = document.getElementById("btnModoOperacao");
let modoOperacao = false;
let abaAtual = "painel";
let precisaSincronizarScroll = false;

try {
  modoOperacao = localStorage.getItem(CHAVE_MODO) === "1";
} catch (e) {
  console.warn("Não foi possível ler o modo salvo:", e);
}

function aplicarModoOperacao() {
  document.body.classList.toggle("modo-operacao", modoOperacao);
  btnModoOperacao.classList.toggle("ativo", modoOperacao);
  btnModoOperacao.setAttribute("aria-pressed", String(modoOperacao));
  btnModoOperacao.innerHTML = modoOperacao ? ROTULO_MODO_LIGADO : ROTULO_MODO_DESLIGADO;
}

btnModoOperacao.addEventListener("click", async () => {
  // pra ligar pede senha, pra desligar não
  if (!modoOperacao) {
    if (!window.Cronometro) {
      alert("Os cronômetros não carregaram. Verifique a internet e abra a página pelo endereço do site.");
      return;
    }
    const liberado = await window.Cronometro.pedirSenha("Modo operação","Libera os botões do cronômetro neste aparelho.");
    if (!liberado) return;
  }

  modoOperacao = !modoOperacao;
  try {
    localStorage.setItem(CHAVE_MODO, modoOperacao ? "1" : "0");
  } catch (e) {
    console.warn("Não foi possível salvar o modo:", e);
  }
  aplicarModoOperacao();
  // desligado não tem abas: fica na CIF se estiver nela, senão volta pro Painel
  if (!modoOperacao) mostrarAba(abaAtual === "cif" ? "cif" : "painel");
});

aplicarModoOperacao();

function mostrarAba(nome) {
  abaAtual = nome;
  document.querySelectorAll(".aba").forEach((el) => {
    el.hidden = el.id !== `aba-${nome}`;
  });
  document.querySelectorAll(".aba-btn").forEach((b) => {
    const ativa = b.dataset.aba === nome;
    b.classList.toggle("ativa", ativa);
    b.setAttribute("aria-selected", String(ativa));
  });
  window.scrollTo(0, 0);
  precisaSincronizarScroll = true;
  telaDesde = Date.now();
  cicloCompleto = false;
}

document.querySelectorAll(".aba-btn").forEach((b) => {
  b.addEventListener("click", () => mostrarAba(b.dataset.aba));
});

// Auto-scroll da TV: só no Painel e na Programação CIF, com o modo operação desligado
// true = para de rolar enquanto tiver cliente carregando
const PARAR_SCROLL_COM_CARREGAMENTO = false;

// TV alterna entre o Painel e a Programação CIF (programacao.js), sempre com a página no topo
const TEMPO_MIN_PAINEL_MS = 60000;
const TEMPO_MIN_CIF_MS = 30000;
let telaDesde = Date.now();
let cicloCompleto = false; // já desceu e voltou ao topo nesta tela

function trocarTelaTv() {
  if (modoOperacao) return false;
  const minimo = abaAtual === "cif" ? TEMPO_MIN_CIF_MS : TEMPO_MIN_PAINEL_MS;
  if (Date.now() - telaDesde < minimo) return false;
  const proxima = abaAtual === "painel" ? "cif" : "painel";
  if (proxima === "cif" && !window.Programacao?.temDadosDeHoje()) return false;
  mostrarAba(proxima);
  return true;
}

function autoScrollPermitido() {
  if (modoOperacao) return false;
  if (abaAtual !== "painel" && abaAtual !== "cif") return false;
  if (PARAR_SCROLL_COM_CARREGAMENTO && window.Cronometro && window.Cronometro.carregando() > 0) return false;
  return true;
}

// JSONBin (planilha do dia)
const JSONBIN_ID = "6aede7adffd5d16053ac4cbb";
const JSONBIN_KEY = "$2a$10$d98ZyQNKNVKa/zBvCLAsr.usUeMJrollgM09XBlJ.Z17RY1l7UoB2"; // Access Key (Read + Update)
const JSONBIN_URL = `https://api.jsonbin.io/v3/b/${JSONBIN_ID}`;
const CHAVE_CACHE = "darnel_dados_docas"; // cópia local pra quando cair a internet

// com a Master Key o cabeçalho seria X-Master-Key
function cabecalhosJsonBin(comCorpo) {
  const h = { "X-Access-Key": JSONBIN_KEY };
  if (comCorpo) h["Content-Type"] = "application/json";
  return h;
}

async function carregarDadosNuvem() {
  const resp = await fetch(`${JSONBIN_URL}/latest`, {
    method: "GET",
    headers: { ...cabecalhosJsonBin(false), "X-Bin-Meta": "false" },
    cache: "no-store"
  });
  if (!resp.ok) throw new Error(`Erro ao ler JSONBin (HTTP ${resp.status})`);

  const json = await resp.json();
  // aceita { dados: [...] } ou o array direto (formato antigo)
  if (Array.isArray(json)) return json;
  mostrarPlanilhaAtualizada(json?.atualizadoEm);
  if (json && Array.isArray(json.dados)) return json.dados;
  return [];
}

async function salvarDadosNuvem(dados) {
  const resp = await fetch(JSONBIN_URL, {
    method: "PUT",
    headers: cabecalhosJsonBin(true),
    body: JSON.stringify({
      dados: dados,
      atualizadoEm: new Date().toISOString()
    })
  });
  if (!resp.ok) throw new Error(`Erro ao gravar no JSONBin (HTTP ${resp.status})`);
}

btnUploadTrigger.addEventListener("click", () => {
  const senhaDigitada = prompt("Digite a senha de administração para carregar a planilha:");
  if (senhaDigitada === null) return;

  if (window.conferirSenhaAdmin(senhaDigitada)) {
    input.click();
  } else {
    alert("Senha incorreta! Acesso negado.");
  }
});

input.addEventListener("change", lerArquivo);

// Relógio e horário da última planilha
const FUSO = "America/Sao_Paulo";
const relogio = document.getElementById("relogio");
const planilhaAtualizada = document.getElementById("planilhaAtualizada");

// planilha mais velha que isso fica destacada no cabeçalho
const LIMITE_PLANILHA_ATRASADA_MIN = 150; // 2h30 (o time recarrega a cada 2 horas)
let planilhaEm = null;

function marcarPlanilhaAtrasada() {
  if (planilhaEm === null) return;
  const atrasada = Date.now() - planilhaEm > LIMITE_PLANILHA_ATRASADA_MIN * 60000;
  const limite = `${Math.floor(LIMITE_PLANILHA_ATRASADA_MIN / 60)}h${String(LIMITE_PLANILHA_ATRASADA_MIN % 60).padStart(2, "0")}`;
  planilhaAtualizada.classList.toggle("atrasada", atrasada);
  planilhaAtualizada.title = atrasada ? `Planilha sem recarga há mais de ${limite}. Carregue a nova ou atualize a página (F5).` : "";
}

function atualizarRelogio() {
  relogio.textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO });
  marcarPlanilhaAtrasada();
}

function mostrarPlanilhaAtualizada(iso) {
  const data = new Date(iso);
  if (!iso || isNaN(data)) return;
  const dia = (d) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: FUSO });
  const hora = data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO });
  planilhaAtualizada.textContent = dia(data) === dia(new Date())
    ? `Planilha atualizada às ${hora}`
    : `Planilha atualizada em ${dia(data)} às ${hora}`;
  planilhaEm = data.getTime();
  marcarPlanilhaAtrasada();
}

atualizarRelogio();
setInterval(atualizarRelogio, 5000);

window.addEventListener("DOMContentLoaded", async () => {
  try {
    const dados = await carregarDadosNuvem();
    // guarda cópia local
    try {
      localStorage.setItem(CHAVE_CACHE, JSON.stringify(dados));
    } catch (e) {
      console.warn("Não foi possível salvar a cópia local:", e);
    }
    gerarPainel(dados);
  } catch (e) {
    console.error("Erro ao carregar dados da nuvem:", e);

    // sem internet ou erro no JSONBin, usa a última cópia
    const dadosSalvos = localStorage.getItem(CHAVE_CACHE);
    if (dadosSalvos) {
      try {
        gerarPainel(JSON.parse(dadosSalvos));
      } catch (err) {
        console.error("Erro ao carregar dados salvos:", err);
        localStorage.removeItem(CHAVE_CACHE);
      }
    }
  }

  // nada pra mostrar: tira o esqueleto e mostra o aviso
  const esqueleto = painel.querySelector(".esqueleto");
  if (esqueleto) {
    esqueleto.remove();
    const vazio = painel.querySelector(".empty-state");
    if (vazio) vazio.hidden = false;
  }
});

function lerArquivo(event) {
  const arquivo = event.target.files[0];
  if (!arquivo) return;

  const reader = new FileReader();

  reader.onload = async function (e) {
    const data = new Uint8Array(e.target.result);
    const workbook = XLSX.read(data, { type: "array" });

    const aba = workbook.Sheets[workbook.SheetNames[0]];
    const dados = XLSX.utils.sheet_to_json(aba);

    try {
      localStorage.setItem(CHAVE_CACHE, JSON.stringify(dados));
    } catch (err) {
      console.warn("Não foi possível salvar a cópia local:", err);
    }

    gerarPainel(dados);

    try {
      await salvarDadosNuvem(dados);
      mostrarPlanilhaAtualizada(new Date().toISOString());
      alert("Planilha enviada com sucesso! Pressione F5 nos demais computadores para atualizar.");
    } catch (err) {
      console.error(err);
      alert("A planilha foi carregada apenas neste computador. Não foi possível enviar para a nuvem. Verifique a internet e a chave do JSONBin.");
    }

    // limpa pra conseguir mandar o mesmo arquivo de novo
    input.value = "";
  };

  reader.readAsArrayBuffer(arquivo);
}

function extrairNumeroDoca(texto) {
  if (!texto) return "";
  const match = String(texto).match(/\d+/);
  if (!match) return "";
  const num = parseInt(match[0], 10);
  if (num >= 1 && num <= 38) {
    return String(num).padStart(2, "0");
  }
  return "";
}

// escapa o texto que vem da planilha
function escHtml(texto) {
  return String(texto).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function criarGrupoDocas(classe) {
  const grupo = document.createElement("div");
  grupo.className = `grupo-docas ${classe}`;
  painel.appendChild(grupo);
  return grupo;
}

function gerarPainel(dados) {
  painel.innerHTML = "";
  const grupoOcupadas = criarGrupoDocas("grupo-ocupadas");
  const grupoLivres = criarGrupoDocas("grupo-livres");

  const docasOcupadasMap = {};
  let totalPedidosGeral = 0;
  let totalCubagemGeral = 0;

  dados.forEach((linha) => {
    let docaBruta = linha["Local Stage"] ? String(linha["Local Stage"]).trim() : "";
    if (!docaBruta) return;

    let doca = extrairNumeroDoca(docaBruta);
    if (!doca) return;

    const clienteBruto =
      linha["Comentario Carga"] ||
      linha["Comentário Carga"] ||
      linha["Cliente"] ||
      "Sem Cliente";

    const clienteLimpo = limparCliente(String(clienteBruto));

    const cubagem =
      parseFloat(
        String(linha["Cubagem"] || "0").replace(",", ".")
      ) || 0;

    if (!docasOcupadasMap[doca]) {
      docasOcupadasMap[doca] = {
        clientes: new Set(),
        porCliente: {}, // cubagem e pedidos por cliente
        cubagem: 0,
        pedidos: 0,
        ocupada: true
      };
    }

    if (clienteLimpo) {
      docasOcupadasMap[doca].clientes.add(clienteLimpo);

      const pc = docasOcupadasMap[doca].porCliente;
      if (!pc[clienteLimpo]) pc[clienteLimpo] = { cubagem: 0, pedidos: 0 };
      pc[clienteLimpo].cubagem += cubagem;
      pc[clienteLimpo].pedidos++;
    }

    docasOcupadasMap[doca].pedidos++;
    docasOcupadasMap[doca].cubagem += cubagem;

    totalPedidosGeral++;
    totalCubagemGeral += cubagem;
  });

  const docasOcupadasCount = Object.keys(docasOcupadasMap).length;

  window.mostrarNumero(kpiDocas, `${docasOcupadasCount} / 38`);
  window.mostrarNumero(kpiPedidos, String(totalPedidosGeral));
  window.mostrarNumero(kpiCubagem, `${window.formatarM3(totalCubagemGeral)} m³`);

  const listaOcupadas = [];
  const listaLivres = [];

  Object.entries(docasOcupadasMap).forEach(([doca, info]) => {
    listaOcupadas.push({ doca, info });
  });

  for (let i = 1; i <= 38; i++) {
    const nomeDoca = String(i).padStart(2, "0");
    if (!docasOcupadasMap[nomeDoca]) {
      listaLivres.push({
        doca: nomeDoca,
        info: {
          clientes: new Set(),
          porCliente: {},
          cubagem: 0,
          pedidos: 0,
          ocupada: false
        }
      });
    }
  }

  // docas com 100 m³ ou mais primeiro, depois pelo número
  listaOcupadas.sort((a, b) => {
    const aCritica = a.info.cubagem >= 100;
    const bCritica = b.info.cubagem >= 100;

    if (aCritica && !bCritica) return -1;
    if (!aCritica && bCritica) return 1;

    return a.doca.localeCompare(b.doca, undefined, { numeric: true });
  });

  listaLivres.sort((a, b) => a.doca.localeCompare(b.doca, undefined, { numeric: true }));

  const listaFinalCards = [...listaOcupadas, ...listaLivres];

  listaFinalCards.forEach(({ doca, info }) => {
    const card = document.createElement("div");

    let classeStatus = "";
    let corStatus = "";

    if (!info.ocupada) {
      classeStatus = "status-card-free";
      corStatus = "var(--status-free)";
    } else if (info.cubagem >= 100) {
      classeStatus = "status-card-critical";
      corStatus = "var(--status-critical)";
    } else {
      classeStatus = "status-card-warning";
      corStatus = "var(--status-warning)";
    }

    card.className = `card ${classeStatus}`;
    card.dataset.doca = doca;

    const listaClientes = Array.from(info.clientes);

    // linha do cliente com os data-* que o cronômetro usa
    const htmlCliente = (c) => {
      const pc = info.porCliente[c] || { cubagem: 0, pedidos: 0 };
      return `
        <div class="cliente" data-doca="${doca}" data-cliente="${escHtml(c)}" data-vol="${pc.cubagem.toFixed(3)}" data-ped="${pc.pedidos}">
          <div class="cli-topo">
            <span class="cli-nome">${escHtml(c)}</span>
            <span class="cli-tempo"></span>
          </div>
          <div class="cli-info"></div>
          <div class="cli-ctrl"></div>
        </div>`;
    };

    card.innerHTML = `
      <div class="card-stripe" style="background-color: ${corStatus}"></div>
      <div class="card-header">
        <div class="doca-titulo-container">
          <span class="status-dot" style="background-color: ${corStatus}; box-shadow: 0 0 10px ${corStatus}"></span>
          <h2><span class="doca-palavra">Doca </span>${doca}</h2>
        </div>
        <div class="cabecalho-direita">
          ${
            info.ocupada
              ? `<span class="badge-pedidos">${info.pedidos} ${info.pedidos === 1 ? 'pedido' : 'pedidos'}</span>
                 <span class="total-topo" style="color: ${corStatus}">${window.formatarM3(info.cubagem)} m³</span>`
              : `<span class="badge-livre">LIVRE</span>`
          }
        </div>
      </div>

      <div class="doca-status" hidden>
        <strong class="doca-status-tipo"></strong>
        <span class="doca-status-detalhe"></span>
      </div>

      <div class="card-body">
        <div class="subtitulo-clientes">${info.ocupada ? `Clientes (${listaClientes.length})` : 'Status'}</div>
        ${
          info.ocupada && listaClientes.length > 0
            ? `<div class="doca-progresso"><div class="barra"><i></i></div><span class="txt"></span></div>`
            : ``
        }
        <div class="lista-clientes">
          ${
            info.ocupada
              ? (listaClientes.length > 0
                  ? listaClientes.map(htmlCliente).join("")
                  : `<div class="cliente">Sem cliente especificado</div>`)
              : `<div class="cliente-livre">Doca livre disponível para estufagem</div>`
          }
        </div>
      </div>

      <div class="doca-acoes">
        <button type="button" class="btn-doca-status" data-doca-status>Alterar status da doca</button>
      </div>

      <div class="card-footer">
        <span class="total-label">Volume Total</span>
        <span class="total-valor" style="color: ${corStatus}">${window.formatarM3(info.cubagem)} m³</span>
      </div>
    `;

    (info.ocupada ? grupoOcupadas : grupoLivres).appendChild(card);
  });

  // docas livres numa faixa só com os números (TV)
  let faixaLivres = null;
  if (listaLivres.length) {
    faixaLivres = document.createElement("div");
    faixaLivres.className = "livres-faixa";
    faixaLivres.innerHTML =
      `<span class="livres-titulo">Docas livres<b class="livres-total">${listaLivres.length}</b></span>` +
      listaLivres.map(({ doca }) => `<span class="chip-doca" data-doca="${escHtml(doca)}">${escHtml(doca)}</span>`).join("");
    painel.insertBefore(faixaLivres, grupoLivres);
  }

  // cards entram um a um (máx. 12 passos pra não demorar)
  const entrando = [...grupoOcupadas.querySelectorAll(".card")];
  if (faixaLivres) entrando.push(faixaLivres);
  entrando.forEach((el, i) => {
    el.style.setProperty("--i", Math.min(i, 12));
    el.classList.add("entrando");
  });
  setTimeout(() => entrando.forEach((el) => el.classList.remove("entrando")), 2000);

  // pinta os cronômetros nos cards novos
  if (window.Cronometro) window.Cronometro.aplicar();
  if (window.Agendamento) window.Agendamento.pintarDocas();

  // o scroll confere sozinho se pode rolar
  setTimeout(iniciarAutoScrollSuave, 1000);
}

function limparCliente(texto) {
  return texto
    .replace(/\d{2}\/\d{2}\/\d{2,4}/g, "")
    .replace(/\b(FOB|CASC)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Auto-scroll: desce até o fim, espera, sobe até o topo
let animacaoId = null;
let pausadoPorInteracao = false;
let timeoutRetomada = null;
let direcaoScroll = 1; // 1 = descendo, -1 = subindo
let tempoPausaScroll = 0;
let posicaoScroll = 0; // guardo aqui porque o scrollY não aceita fração

function obterScrollMaximo() {
  const alturaTotal = Math.max(
    document.documentElement.scrollHeight,
    document.body.scrollHeight
  );
  return Math.max(0, alturaTotal - window.innerHeight);
}

function iniciarAutoScrollSuave() {
  if (animacaoId) cancelAnimationFrame(animacaoId);

  const velocidadeDescida = 2; // px por quadro
  const velocidadeSubida = 2;

  // continua de onde a página está
  posicaoScroll = window.scrollY;

  function passo() {
    if (pausadoPorInteracao) return;

    // não pode rolar agora, fica esperando
    if (!autoScrollPermitido()) {
      precisaSincronizarScroll = true;
      animacaoId = requestAnimationFrame(passo);
      return;
    }

    // voltou a rolar: pega a posição atual pra não dar salto
    if (precisaSincronizarScroll) {
      posicaoScroll = window.scrollY;
      precisaSincronizarScroll = false;
    }

    // no topo depois de uma volta completa: hora de trocar de tela
    if (cicloCompleto && posicaoScroll === 0 && trocarTelaTv()) {
      direcaoScroll = 1;
      tempoPausaScroll = 240;
      animacaoId = requestAnimationFrame(passo);
      return;
    }

    // parado no topo ou no fundo
    if (tempoPausaScroll > 0) {
      tempoPausaScroll--;
      animacaoId = requestAnimationFrame(passo);
      return;
    }

    const maxScroll = obterScrollMaximo();

    // não tem o que rolar
    if (maxScroll <= 0) {
      trocarTelaTv();
      animacaoId = requestAnimationFrame(passo);
      return;
    }

    if (direcaoScroll === 1) {
      // descendo
      posicaoScroll += velocidadeDescida;

      if (posicaoScroll >= maxScroll - 1) {
        posicaoScroll = maxScroll;
        window.scrollTo(0, posicaoScroll);
        direcaoScroll = -1;
        tempoPausaScroll = 240; // ~4s parado no fundo
      } else {
        window.scrollTo(0, posicaoScroll);
      }
    } else {
      // subindo
      posicaoScroll -= velocidadeSubida;

      if (posicaoScroll <= 0) {
        posicaoScroll = 0;
        window.scrollTo(0, 0);
        direcaoScroll = 1;
        tempoPausaScroll = 240; // ~4s parado no topo
        cicloCompleto = true;
      } else {
        window.scrollTo(0, posicaoScroll);
      }
    }

    animacaoId = requestAnimationFrame(passo);
  }

  animacaoId = requestAnimationFrame(passo);
}

// Alguém mexeu na tela: para o scroll e volta depois de 20s
function pausarScrollPorInteracao() {
  pausadoPorInteracao = true;
  if (animacaoId) cancelAnimationFrame(animacaoId);
  if (timeoutRetomada) clearTimeout(timeoutRetomada);

  timeoutRetomada = setTimeout(() => {
    pausadoPorInteracao = false;
    iniciarAutoScrollSuave();
  }, 20000);
}

window.addEventListener("wheel", pausarScrollPorInteracao);
window.addEventListener("touchstart", pausarScrollPorInteracao);