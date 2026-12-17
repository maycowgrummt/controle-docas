// Conferência de expedição: regras sem tela (leitura do PDF, código de barras, bipagem, pendências, CSV).
// Fica separado do expedicao.js para dar para testar no testes-expedicao.html.

const FUSO = "America/Sao_Paulo";
const pad = (n) => String(n).padStart(2, "0");

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const hm = (ms) => ms ? new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO }) : "";
export const dh = (ms) => ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: FUSO }) : "";
export const fmtN = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
export const hoje = () => new Date().toLocaleDateString("sv-SE", { timeZone: FUSO });

// "12/17/2026 11:59:35" (formato do relatório) -> "17/12/2026 11:59"
export const brData = (s) => {
  const m = /(\d+)\/(\d+)\/(\d+)\s*(.*)/.exec(s || "");
  return m ? `${pad(m[2])}/${pad(m[1])}/${m[3]} ${m[4].slice(0, 5)}` : (s || "");
};

// ----- Relatório de Carga (AJLOADWA) -----
// pages = [[{ x, y, s }], ...], um vetor por página, com o texto e a posição de cada pedaço
export function parseRelatorio(pages, origem) {
  const cargas = {};
  const reItem = /^(\d+\.\d{2})\s+(\S+)\s+(\S+)\s+(.+?)\s+([\d.,]+)\s+([\d.,]+)\s+(\S+)\s+([\d.,]+)\s+([\d.,]+)/;
  const rePed = /^(\S+)\s+([A-Z]{2,}\d{4,})\s+([A-Z]{2,}\d{4,})\s+(.+)$/;
  const num = (v) => parseFloat(String(v).replace(/,/g, "")) || 0;
  let cur = null;
  let ped = null;

  for (const items of pages) {
    // junta os pedaços na mesma altura (tolerância 2,5 pt) para remontar as linhas
    const rows = [];
    for (const it of items.filter((i) => i.s.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
      let r = rows.find((r) => Math.abs(r.y - it.y) < 2.5);
      if (!r) rows.push(r = { y: it.y, c: [] });
      r.c.push(it);
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.c.sort((a, b) => a.x - b.x);
      r.cells = r.c.map((i) => i.s.trim());
      r.t = r.cells.join(" ").replace(/\s+/g, " ").trim();
    }
    const all = rows.map((r) => r.t).join("\n");

    // página de resumo: só completa endereço e comentários dos pedidos já lidos
    const resumo = /RESUMO CARGA\s+(\d+)/.exec(all);
    if (resumo) {
      const c = cargas[resumo[1]];
      let last = null;
      let coment = false;
      for (const r of rows) {
        const m = rePed.exec(r.t);
        const p = m && c && c.pedidos.find((p) => p.pedido === m[2]);
        if (p) {
          last = p;
          coment = false;
          const i = r.cells.indexOf(m[3]);
          const uf = r.cells.findIndex((s, k) => k > i + 1 && /^[A-Z]{2}$/.test(s));
          if (uf > 0) { p.uf = p.uf || r.cells[uf]; p.endereco = r.cells.slice(uf + 1).join(" "); }
        } else if (/^Comentarios:/.test(r.t)) {
          coment = true;
          if (last && !last.comentarios) last._c = [r.t.replace(/^Comentarios:\s*-?\s*/, "")];
        } else if (coment && last && last._c && !/^(Report ID|Run |Operador)/.test(r.t)) {
          last._c.push(r.t);
        } else {
          coment = false;
        }
      }
      if (c) for (const p of c.pedidos) if (p._c) { p.comentarios = p._c.join(" ").trim(); delete p._c; }
      continue;
    }

    const h = /Carga:\s*(\d+)\s+Doca:\s*(\S+)/.exec(all);
    if (!h) continue;
    if (!cur || cur.id !== h[1]) ped = null;
    cur = cargas[h[1]] || (cargas[h[1]] = { id: h[1], doca: h[2], pedidos: [], origem: origem || "" });
    const g = (re) => (re.exec(all) || [])[1] || "";
    cur.ola = cur.ola || g(/Ola No:\s*(\d+)/);
    cur.planejador = cur.planejador || g(/Operador:\s*(\S+)/);
    cur.emissao = cur.emissao || (g(/Run Date:\s*(\S+)/) + " " + g(/Run Time:\s*(\S+)/)).trim();

    // comentários vêm antes do pedido a que pertencem
    let coment = null;
    for (const r of rows) {
      if (/^(Report ID|Operador:|Run |Carga:|Linha Linha)/.test(r.t) || /Relatorio de Carga|Page No/.test(r.t)) {
        if (/^Linha Linha/.test(r.t)) coment = null;
        continue;
      }
      if (/^Comentarios:/.test(r.t)) { coment = [r.t.replace(/^Comentarios:\s*-?\s*/, "")]; continue; }

      let m = reItem.exec(r.t);
      if (m && ped) {
        const linha = String(num(m[1]));
        if (!ped.itens.some((i) => i.linha === linha)) {
          ped.itens.push({ linha, item: m[2], produto: m[3], desc: m[4], prioridade: num(m[5]), qtd: num(m[6]), uom: m[7], qtdEsp: num(m[8]), qtdInv: num(m[9]) });
        }
        coment = null;
        continue;
      }

      m = rePed.exec(r.t);
      if (m && !/^\d+\.\d{2}$/.test(m[1])) {
        ped = cur.pedidos.find((p) => p.pedido === m[2]);
        if (!ped) {
          const i = r.cells.indexOf(m[3]);
          const rest = i >= 0 ? r.cells.slice(i + 1) : m[4].split(" ");
          const uf = rest.findIndex((s, k) => k >= 1 && /^[A-Z]{2}$/.test(s));
          ped = {
            tipo: m[1], pedido: m[2], cliente: m[3], nome: rest[0] || "",
            cidade: uf > 1 ? rest.slice(1, uf).join(" ") : "",
            uf: uf > 0 ? rest[uf] : "",
            endereco: uf > 0 ? rest.slice(uf + 1).join(" ") : rest.slice(1).join(" "),
            comentarios: coment ? coment.join(" ").trim() : "",
            itens: []
          };
          cur.pedidos.push(ped);
        }
        coment = null;
        continue;
      }
      if (coment) coment.push(r.t);
    }
  }
  return Object.values(cargas);
}

// ----- Código de barras Code 128 em SVG -----
// larguras de barra/espaço de cada símbolo (0 a 106; o 106 é o STOP)
export const C128 = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(" ");

// Code C quando é só número com tamanho par (4+), senão Code B. Margem de 10 módulos de cada lado.
export function barcode(txt, alt = 56, mod = 2) {
  txt = String(txt);
  const cods = /^(\d\d)+$/.test(txt) && txt.length >= 4
    ? [105, ...txt.match(/\d\d/g).map(Number)]
    : [104, ...[...txt].map((ch) => ch.charCodeAt(0) - 32)];
  if (cods.slice(1).some((v) => v < 0 || v > 95)) return esc(txt);
  cods.push(cods.reduce((s, v, i) => s + v * (i || 1), 0) % 103, 106);
  let x = 10;
  let r = "";
  for (const c of cods) {
    [...C128[c]].forEach((w, i) => {
      if (i % 2 === 0) r += `M${x} 0h${+w}v1h-${+w}z`;
      x += +w;
    });
  }
  const W = x + 10;
  return `<svg class="bc" role="img" aria-label="Código de barras ${esc(txt)}" viewBox="0 0 ${W} 1" preserveAspectRatio="none" width="${W * mod}" height="${alt}" shape-rendering="crispEdges"><rect width="${W}" height="1" fill="#fff"/><path fill="#000" d="${r}"/></svg>`;
}

// ----- Check-list FO.LOG.004 Rev. 07 -----
export const OK = ["OK", "ÑOK"];
export const SN = ["SIM", "NÃO"];
export const SNA = ["SIM", "N/A", "NÃO"];

export const SECOES = [
  { id: "vei", t: "Check-list do veículo", resp: ["mot", "Motorista / manobrista"], q: [
    [OK, "O compartimento de carga do veículo está limpo? (Livre de sujidades, odores/cheiros, ferrugem, corrosão e molhado)"],
    [OK, "NÃO existem objetos impróprios / indevidos no compartimento de carga do caminhão? (Ex.: pneu, produto químico, alimento…)"],
    [OK, "NÃO apresenta pragas vivas ou mortas (insetos / roedores / pássaros / animais em geral)"],
    [OK, "O veículo NÃO apresenta rachaduras, furos ou frestas na estrutura do compartimento de carga?"],
    [OK, "As portas laterais e traseiras estão em boas condições de vedação? (Proteção contra poeira/umidade)"]] },
  { id: "op", t: "Check-list de carregamento (operação)", resp: ["respCar", "Responsável pelo carregamento"], q: [
    [SNA, "O veículo foi enlonado para o embarque? (Frigorífico: piso, laterais e portas; Outros: piso)"],
    [SN, "O plano de carregamento está completo?"],
    [SN, "O veículo está completamente carregado?", "metros"],
    [SN, "Houve retorno de material para o estoque? (retirada)"],
    [SNA, "Foram anotados os lotes e quantidades (frigoríficos)?"],
    [SN, "Material está conforme, sem abertura, rasgo, avaria, sujidade/poeira e livre de corpo estranho?"],
    [SNA, "Pallets estão em boas condições? (Para carregamento paletizado)"],
    [SN, "Todos os produtos embarcados estavam corretamente etiquetados?"]] },
  { id: "enc", t: "Checklist de carregamento (encarregado)", resp: ["enc", "Encarregado"], q: [
    [SN, "O carregamento finalizou em um único turno?"],
    [SN, "Foram cancelados open picks?"],
    [SN, "Foi realizada a auditoria de docas?"],
    [SNA, "Foi realizada auditoria de filmes PVC/POF no carregamento?"],
    [SN, "Foram embarcadas telhas neste carregamento?"],
    [SNA, "Foi realizada inspeção do enlonamento do veículo? (cargas de frigorífico)"],
    [SNA, "Foi realizado o carregamento com etiqueta mãe?"],
    [SN, "Foi realizada inspeção após realização do carregamento? (carga amarrada ou veículo com espaço)"]] }
];

export const BASICOS = [["data", "Data", "date"], ["doca", "Doca"], ["placa", "Placa do veículo"], ["transp", "Transportadora"], ["doc", "Documento"], ["motorista", "Motorista"], ["tel", "Telefone", "tel"]];
export const FAT = [["eip", "ID controle EIP"], ["embarque", "ID embarque"], ["romaneio", "ID romaneio"], ["nf", "Notas fiscais"], ["lacres", "Lacres"], ["frete", "Frete R$", "text", "decimal"]];
export const OBRIG = [["placa", "Placa do veículo"], ["transp", "Transportadora"], ["motorista", "Motorista"], ["iniCar", "Início do carregamento"], ["fimCar", "Término do carregamento"], ["mot", "Motorista / manobrista (veículo)"], ["respCar", "Responsável pelo carregamento"], ["enc", "Encarregado"]];

// ----- Estado da carga, sempre calculado a partir dos eventos gravados -----
// marcas: { tipo: lido|desmarcado, pedido, linha, t, op, manual }. Vale a primeira leitura.
// conclusoes: { tipo: concluida|reaberta, t, op, justificativa?, pendencias? }. Vale a última.
export function montar(d) {
  const leitura = {};
  for (const m of [...(d.marcas || [])].sort((a, b) => a.t - b.t)) {
    const k = m.pedido + "|" + m.linha;
    if (m.tipo === "lido") leitura[k] ??= m;
    else if (m.tipo === "desmarcado") delete leitura[k];
  }
  const pedidos = (d.pedidos || []).map((p) => ({
    ...p,
    itens: (p.itens || []).map((i) => {
      const m = leitura[p.pedido + "|" + i.linha];
      return { ...i, lidoEm: m ? m.t : null, lidoPor: m ? m.op : "", manual: !!m?.manual };
    })
  }));
  const ultima = [...(d.conclusoes || [])].sort((a, b) => a.t - b.t).at(-1);
  const conc = ultima?.tipo === "concluida" ? ultima : null;
  return {
    ...d,
    pedidos,
    ck: d.ck || {},
    log: [...(d.log || [])].sort((a, b) => b.t - a.t),
    concluidaEm: conc ? conc.t : null,
    concluidaPor: conc ? conc.op : "",
    justificativa: conc?.justificativa || "",
    pendenciasAoConcluir: conc?.pendencias || []
  };
}

export function stats(c) {
  let t = 0;
  let l = 0;
  for (const p of c.pedidos) for (const i of p.itens) { t++; if (i.lidoEm) l++; }
  return { t, l, pct: t ? Math.round((l * 100) / t) : 0 };
}

export const NOME_ST = { aberta: "Não iniciada", andamento: "Em conferência", concluida: "Concluída" };

export function statusCarga(c) {
  if (c.concluidaEm) return "concluida";
  const respondeu = Object.entries(c.ck || {}).some(([k, v]) => !["data", "doca", "doc", "avarias"].includes(k) && v);
  return stats(c).l || respondeu ? "andamento" : "aberta";
}

export const veiculoNok = (ck) => SECOES[0].q.some((_, i) => ck["vei" + (i + 1)] === "ÑOK");

// O faturamento não entra: pode ser preenchido depois por outra equipe
export function pendencias(c) {
  const out = [];
  const s = stats(c);
  const ck = c.ck || {};
  if (s.l < s.t) out.push(`${s.t - s.l} linha(s) não conferida(s)`);
  for (const sec of SECOES) {
    const faltam = sec.q.map((_, i) => i + 1).filter((i) => !ck[sec.id + i]);
    if (faltam.length) out.push(`${sec.t}: pergunta(s) ${faltam.join(", ")} sem resposta`);
  }
  if (veiculoNok(ck)) out.push("Veículo com item ÑOK (não carregar)");
  if (!ck.laudo) out.push("Informar se a carga necessita laudo");
  if (!ck.frig) out.push("Informar se é carga de frigorífico");
  for (const [k, t] of OBRIG) if (!String(ck[k] || "").trim()) out.push(`${t} não preenchido`);
  return out;
}

// ----- Bipagem -----
// Só decide o que fazer com o código lido; quem grava é o expedicao.js.
// Devolve { tipo: ok|wa|er, msg, carga?, abrir?, pedAtivo?, marcar? }
export function interpretarLeitura({ cargas, ativa, pedAtivo }, codigo) {
  const cod = String(codigo || "").trim().toUpperCase();
  if (!cod) return null;
  const c = cargas[ativa];

  // 1. código da carga
  if (cargas[cod]) {
    const k = cargas[cod];
    return ativa === cod
      ? { tipo: "ok", msg: `Carga ${cod} já está aberta`, carga: cod }
      : { tipo: "ok", msg: `Carga ${cod} aberta · Doca ${k.doca}`, carga: cod, abrir: cod };
  }
  if (!c) return { tipo: "er", msg: `Código ${cod} não encontrado. Escaneie primeiro o código da CARGA.` };
  if (c.concluidaEm) return { tipo: "wa", msg: `A carga ${c.id} já foi concluída. Reabra no Resumo para alterar.`, carga: c.id };

  // 2. pedido desta carga
  const p = c.pedidos.find((p) => p.pedido.toUpperCase() === cod);
  if (p) {
    const lidas = p.itens.filter((i) => i.lidoEm).length;
    return { tipo: "ok", msg: `Pedido ${p.pedido} · ${p.nome}: ${lidas}/${p.itens.length} linhas lidas. Escaneie as linhas.`, carga: c.id, pedAtivo: p.pedido };
  }

  // 3. pedido de outra carga: o erro que mais queremos evitar
  const outra = Object.values(cargas).find((k) => k.id !== c.id && k.pedidos.some((p) => p.pedido.toUpperCase() === cod));
  if (outra) return { tipo: "er", msg: `ATENÇÃO: o pedido ${cod} pertence à carga ${outra.id} (doca ${outra.doca}), não à carga ${c.id}!`, carga: c.id };

  // 4. linha (número curto) ou produto/item
  const pa = c.pedidos.find((p) => p.pedido === pedAtivo) || (c.pedidos.length === 1 ? c.pedidos[0] : null);
  let alvo = null;
  let ped = pa;
  if (/^\d{1,4}(\.0+)?$/.test(cod)) {
    if (!pa) return { tipo: "er", msg: `Escaneie o código do PEDIDO antes da linha ${cod}.`, carga: c.id };
    alvo = pa.itens.find((i) => i.linha === String(parseFloat(cod)));
    if (!alvo) return { tipo: "er", msg: `A linha ${cod} não existe no pedido ${pa.pedido} (tem ${pa.itens.length} linhas).`, carga: c.id };
  } else {
    const cands = [];
    for (const q of (pa ? [pa] : c.pedidos)) {
      for (const i of q.itens) if (i.produto.toUpperCase() === cod || i.item.toUpperCase() === cod) cands.push([q, i]);
    }
    const livre = cands.find(([, i]) => !i.lidoEm) || cands[0];
    if (livre) [ped, alvo] = livre;
  }
  if (!alvo) return { tipo: "er", msg: `Código ${cod} não reconhecido nesta carga.`, carga: c.id };
  if (alvo.lidoEm) return { tipo: "wa", msg: `Linha ${alvo.linha} (${alvo.produto}) do pedido ${ped.pedido} já foi lida às ${hm(alvo.lidoEm)}.`, carga: c.id, pedAtivo: ped.pedido };

  // contagem já considerando esta leitura
  const s = stats(c);
  const lidas = s.l + 1;
  const pedidoCompleto = ped.itens.every((i) => i.lidoEm || i === alvo);
  const msg = lidas === s.t
    ? `✓ Linha ${alvo.linha} · ${alvo.desc}. CARGA ${c.id} 100% CONFERIDA. Preencha o check-list.`
    : `✓ Linha ${alvo.linha} · ${alvo.produto} · ${fmtN(alvo.qtd)} ${alvo.uom}${pedidoCompleto ? ` · pedido ${ped.pedido} completo` : ""} (${lidas}/${s.t})`;
  return { tipo: "ok", msg, carga: c.id, pedAtivo: ped.pedido, marcar: { pedido: ped.pedido, linha: alvo.linha } };
}

// ----- CSV (separador ; e BOM para o Excel) -----
const celula = (v) => {
  const t = String(v ?? "");
  return /[;"\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};

export function csv(cargas) {
  const linhas = [["Carga", "Doca", "Ola", "Pedido", "Cliente", "Nome", "Cidade", "UF", "Linha", "Produto", "Descricao", "Qtd", "UM",
    "Lido em", "Lido por", "Manual", "Placa", "Transportadora", "Motorista", "Inicio carreg.", "Fim carreg.", "Concluida em"]];
  for (const c of cargas) {
    for (const p of c.pedidos) {
      for (const i of p.itens) {
        linhas.push([c.id, c.doca, c.ola, p.pedido, p.cliente, p.nome, p.cidade, p.uf, i.linha, i.produto, i.desc,
          String(i.qtd).replace(".", ","), i.uom, dh(i.lidoEm), i.lidoPor || "", i.manual ? "sim" : "",
          c.ck.placa, c.ck.transp, c.ck.motorista, c.ck.iniCar, c.ck.fimCar, dh(c.concluidaEm)]);
      }
    }
  }
  return "﻿" + linhas.map((l) => l.map(celula).join(";")).join("\r\n");
}
