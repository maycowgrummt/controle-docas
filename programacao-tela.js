// Monta o HTML da tela da Programação CIF a partir do que foi publicado. Sem Firebase, para dar para testar.

const FUSO = "America/Sao_Paulo";

// blocos da aba do dia; atraso vem primeiro
const BLOCOS = {
  atraso: { nome: "Atraso", ordem: 0 },
  principal: { nome: "", ordem: 1 },
  extra: { nome: "Extra", ordem: 2 },
  frigorifico: { nome: "Frigorífico", ordem: 3 }
};

const pad = (n) => String(n).padStart(2, "0");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, casas) => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const docaCurta = (d) => { const m = /(\d+)/.exec(d); return m ? pad(Number(m[1])) : d; };
const ordemDoca = (d) => Number((/(\d+)/.exec(d) || [])[1]) || 999;
// tira a data do dia no começo do comentário ("23/12/26 UBIPLASTIC 28/12" -> "UBIPLASTIC 28/12")
const comentarioCurto = (c) => String(c).replace(/^\s*\d{1,2}\/\d{1,2}(\/\d{0,4})?\s*/, "").trim();
const tagBloco = (c) => BLOCOS[c.bloco]?.nome ? ` <span class="cif-tag ${c.bloco}">${BLOCOS[c.bloco].nome}</span>` : "";

// status da coluna STATUS da planilha, com a cor de cada situação
const semAcento = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
function classeStatus(s) {
  const t = semAcento(s);
  if (t.includes("FINALIZ")) return "finalizado";
  if (t.includes("CARREGANDO")) return "carregando";
  if (t.includes("DOCA")) return "na-doca";
  if (t.includes("AGUARD")) return "aguardando";
  return "outro";
}
const finalizada = (c) => classeStatus(c.status) === "finalizado";

function pilulaStatus(c, grande = false) {
  if (!c.status) return grande ? "" : `<span class="cif-status vazio">—</span>`;
  const desde = c.inicio && classeStatus(c.status) === "carregando" ? ` <small>desde ${esc(c.inicio)}</small>` : "";
  return `<span class="cif-status ${classeStatus(c.status)} ${grande ? "grande" : ""}">${esc(c.status)}${desde}</span>`;
}

const ICONE_ALERTA = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;

// Faixa vermelha no topo com um cartão grande por carga atrasada, para ler de longe na TV
function faixaAtrasos(atrasos) {
  if (!atrasos.length) return "";
  const cartao = (c) => `<div class="cif-atraso-card">
    <div class="cif-atraso-num"><b>${esc(c.carga)}</b>${c.doca ? `<span class="cif-doca">${esc(docaCurta(c.doca))}</span>` : ""}</div>
    ${pilulaStatus(c, true)}
    ${c.desalinhada
      ? `<span class="cif-conferir">Linha desalinhada na planilha: conferir</span>`
      : `<span class="cif-atraso-transp">${c.transportadora ? esc(c.transportadora) : "Transportadora a definir"}${c.uf ? ` · ${esc(c.uf)}` : ""}</span>
         ${c.comentarios ? `<small>${esc(comentarioCurto(c.comentarios))}</small>` : ""}`}
  </div>`;
  return `<section class="cif-atrasos" role="alert">
    <div class="cif-atrasos-titulo">${ICONE_ALERTA}<b>${atrasos.length === 1 ? "1 carga em atraso" : `${atrasos.length} cargas em atraso`}</b><span>prioridade no carregamento</span></div>
    <div class="cif-atrasos-lista">${atrasos.map(cartao).join("")}</div>
  </section>`;
}

const linha = (c) => c.desalinhada
  ? `<tr class="cif-${c.bloco}${finalizada(c) ? " cif-ok" : ""}">
      <td><b>${esc(c.carga)}</b>${tagBloco(c)}</td>
      <td colspan="7"><span class="cif-conferir">Linha desalinhada na planilha: conferir os dados desta carga</span></td>
      <td>${pilulaStatus(c)}</td>
    </tr>`
  : `<tr class="cif-${c.bloco}${finalizada(c) ? " cif-ok" : ""}">
      <td><b>${esc(c.carga)}</b>${tagBloco(c)}</td>
      <td class="n">${fmt(c.cubagem, 2)}</td>
      <td class="n">${fmt(c.pedidos, 0)}</td>
      <td class="n">${fmt(c.peso, 0)}</td>
      <td class="cif-coment">${esc(comentarioCurto(c.comentarios))}</td>
      <td>${esc(c.uf)}</td>
      <td>${c.transportadora ? esc(c.transportadora) : `<span class="cif-sem">A definir</span>`}</td>
      <td><span class="cif-doca">${esc(docaCurta(c.doca))}</span></td>
      <td>${pilulaStatus(c)}</td>
    </tr>`;

// Paletizadas não têm coluna STATUS: sai do que já foi preenchido na linha
function statusPaletizada(e) {
  if (e.termino) return { status: "FINALIZADO" };
  if (e.inicio) return { status: "CARREGANDO", inicio: e.inicio };
  // chegada só conta com horário de verdade; "Previsão 13:30" ainda é aguardando
  if (/^\d{2}:\d{2}$/.test(e.chegada) || e.placa) return { status: "NA DOCA" };
  return { status: "AGUARDANDO VEÍCULO" };
}

function secaoPaletizadas(lista) {
  if (!lista.length) return "";
  const paletes = lista.reduce((s, e) => s + (/^\d+$/.test(e.paletes) ? Number(e.paletes) : 0), 0);
  const linhaPal = (e) => {
    const st = statusPaletizada(e);
    return `<tr class="${st.status === "FINALIZADO" ? "cif-ok" : ""}">
      <td class="cif-notas">${e.notas.map((n) => `<b>${esc(n)}</b>`).join(" ")}</td>
      <td>${esc(e.cliente)}</td>
      <td>${e.transportadora ? esc(e.transportadora) : `<span class="cif-sem">A definir</span>`}</td>
      <td class="cif-coment">${esc(e.obs)}</td>
      <td>${esc(e.chegada)}</td>
      <td>${esc(e.placa)}</td>
      <td class="n">${esc(e.paletes)}</td>
      <td>${pilulaStatus(st)}</td>
    </tr>`;
  };
  return `
    <div class="cif-pal-topo">
      <h3>Cargas paletizadas</h3>
      <span>${lista.length === 1 ? "1 entrega" : `${lista.length} entregas`}${paletes ? ` · ${fmt(paletes, 0)} paletes` : ""}</span>
    </div>
    <table class="cif-tabela cif-pal">
      <thead><tr>
        <th>Notas</th><th>Cliente</th><th>Transportadora</th><th>Obs.</th>
        <th>Chegada</th><th>Placa</th><th class="n">Paletes</th><th>Status</th>
      </tr></thead>
      <tbody>${lista.map(linhaPal).join("")}</tbody>
    </table>`;
}

// p = documento publicado; hoje = AAAA-MM-DD
export function htmlProgramacao(p, hoje) {
  if (!p) {
    return `<p class="cif-vazio">Nenhuma programação publicada ainda.<br><small>No Modo operação, use "Carregar programação" com a planilha do mês.</small></p>`;
  }
  const cargas = [...(p.cargas || [])].sort((a, b) =>
    (BLOCOS[a.bloco]?.ordem ?? 9) - (BLOCOS[b.bloco]?.ordem ?? 9) || ordemDoca(a.doca) - ordemDoca(b.doca) || a.carga.localeCompare(b.carga));
  const soma = (k) => cargas.reduce((s, c) => s + (c[k] || 0), 0);
  const [ano, mes, dia] = p.dia.split("-");
  const transportadoras = new Set(cargas.map((c) => c.transportadora).filter(Boolean)).size;
  // atrasada que já finalizou sai do alerta, mas continua na tabela com a etiqueta
  const atrasos = cargas.filter((c) => c.bloco === "atraso" && !finalizada(c));
  const hora = new Date(p.carregadoEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO });

  return `
    <div class="cif-topo">
      <h2>Programação CIF <span>${dia}/${mes}/${ano}</span></h2>
      <small>Atualizada às ${hora}</small>
    </div>
    ${p.dia !== hoje ? `<p class="cif-aviso">Atenção: esta é a programação de ${dia}/${mes}, não a de hoje.</p>` : ""}
    ${faixaAtrasos(atrasos)}
    <div class="cif-kpis ${atrasos.length ? "com-atraso" : ""}">
      ${atrasos.length ? `<div class="cif-kpi-atraso"><span>Em atraso</span><b>${atrasos.length}</b></div>` : ""}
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
        <th>Comentários</th><th>UF</th><th>Transportadora</th><th>Doca</th><th>Status</th>
      </tr></thead>
      <tbody>${cargas.map(linha).join("")}</tbody>
    </table>` : `<p class="cif-vazio">Nenhuma carga CIF nesta programação.</p>`}
    ${secaoPaletizadas(p.paletizadas || [])}`;
}
