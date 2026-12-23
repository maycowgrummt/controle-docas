// Leitura da planilha de programação diária (uma aba por dia), sem tela nem Firebase.
// Usa o XLSX (SheetJS) carregado no index.html.

const MESES = ["JANEIRO", "FEVEREIRO", "MARCO", "ABRIL", "MAIO", "JUNHO", "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO", "NOVEMBRO", "DEZEMBRO"];
const pad = (n) => String(n).padStart(2, "0");

export const semAcento = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();

// "42,54" (texto) ou 42.54 (número)
export function numero(v) {
  if (typeof v === "number") return v;
  const t = String(v ?? "").trim();
  if (!t) return 0;
  return parseFloat(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t) || 0;
}

// hora no Excel vem como fração do dia (0,2708 = 06:30); texto "06:30" também vale
export function horaDaCelula(v) {
  if (typeof v === "number" && v >= 0 && v < 1) {
    const min = Math.round(v * 24 * 60);
    return `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
  }
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? "").trim());
  return m ? `${pad(m[1])}:${m[2]}` : "";
}

// abas visíveis com nome de dia ("23", "02", "16.")
export function abasDeDia(wb) {
  return wb.SheetNames
    .map((nome, i) => ({ nome, dia: Number((/^\s*(\d{1,2})\.?\s*$/.exec(nome) || [])[1]), oculta: !!wb.Workbook?.Sheets?.[i]?.Hidden }))
    .filter((a) => !a.oculta && a.dia >= 1 && a.dia <= 31);
}

// Cargas CIF de todos os blocos da aba (principal, atraso, extras, frigoríficos).
// Cada bloco começa numa linha de cabeçalho com CARGA e CIF/FOB; as colunas são achadas pelo nome.
export function lerAba(ws) {
  const linhas = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
  const cargas = [];
  let col = null;
  let bloco = "principal";

  linhas.forEach((linha, i) => {
    const textos = linha.map(semAcento);
    if (textos.includes("CARGA") && textos.includes("CIF/FOB")) {
      const pos = (nome) => textos.indexOf(nome);
      col = {
        carga: pos("CARGA"), cubagem: pos("CUBAGEM"), pedidos: pos("PEDIDOS"), peso: pos("PESO"),
        comentarios: pos("COMENTARIOS"), uf: pos("UF"), transportadora: pos("TRANSPORTADORA"), cif: pos("CIF/FOB"), doca: pos("DOCA"),
        status: pos("STATUS"), inicio: pos("INICIO")  // o primeiro INÍCIO é o da operação; o do faturamento vem depois
      };
      // título do bloco fica logo acima do cabeçalho ("CARGAS EM ATRASO")
      const titulo = [linhas[i - 1], linhas[i - 2]].map((l) => semAcento((l || []).find((c) => String(c).trim()))).find(Boolean) || "";
      bloco = titulo.includes("ATRASO") ? "atraso" : titulo.includes("EXTRA") ? "extra" : titulo.includes("FRIGOR") ? "frigorifico" : "principal";
      return;
    }
    if (!col) return;
    const v = (k) => (col[k] >= 0 ? linha[col[k]] : "");
    const carga = String(v("carga")).trim();
    if (!carga) return;
    const andamento = { status: String(v("status")).trim(), inicio: horaDaCelula(v("inicio")) };
    const cif = semAcento(v("cif"));
    if (cif !== "CIF") {
      // linha com as colunas deslocadas: o "CIF" caiu uma ou duas casas ao lado.
      // Entra só o número da carga, marcado para conferir; os outros valores estariam trocados.
      const vizinhos = [-2, -1, 1, 2].map((d) => semAcento(linha[col.cif + d]));
      if (cif === "FOB" || !vizinhos.includes("CIF") || vizinhos.includes("FOB") || !/^\d+$/.test(carga)) return;
      cargas.push({ bloco, carga, desalinhada: true, cubagem: 0, pedidos: 0, peso: 0, comentarios: "", uf: "", transportadora: "", doca: "", ...andamento });
      return;
    }
    cargas.push({
      bloco,
      carga,
      cubagem: numero(v("cubagem")),
      pedidos: numero(v("pedidos")),
      peso: numero(v("peso")),
      comentarios: String(v("comentarios")).trim(),
      uf: String(v("uf")).trim(),
      transportadora: String(v("transportadora")).trim(),
      doca: String(v("doca")).trim(),
      ...andamento
    });
  });
  return cargas;
}

// mês e ano vêm do nome do arquivo ("12 - PROGRAMAÇÃO DEZEMBRO 2026.xlsx"); se não tiver, usa os de hoje (AAAA-MM-DD)
export function dataDoDia(nomeArquivo, dia, hoje) {
  const nome = semAcento(nomeArquivo);
  const [anoAtual, mesAtual] = hoje.split("-").map(Number);
  const mesNome = MESES.findIndex((m) => nome.includes(m));
  const ano = Number((/\b(20\d{2})\b/.exec(nome) || [])[1]) || anoAtual;
  const mes = mesNome >= 0 ? mesNome + 1 : mesAtual;
  return `${ano}-${pad(mes)}-${pad(dia)}`;
}
