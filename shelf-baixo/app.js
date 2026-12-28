"use strict";
/* Shelf Baixo — controle de posições com shelf baixo. 100% offline (IndexedDB). */

const DB_NAME = "shelf-baixo";
const STORE = "posicoes";
let db = null;
let useLocal = false; // reserva: arquivo aberto direto no celular, sem IndexedDB
let records = [];
let filter = "todos";
let editingId = null;
let formPhotos = []; // {id, blob, url}
let listUrls = [];
let installPrompt = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);

/* ---------- Status do material (v1.6) ----------
   Antes: pendente/conferido/retirado. Migração na leitura:
   pendente e conferido viram "armazenado"; retirado vira "vendido".
   Status desconhecido/ausente cai em "armazenado" (nada some nem quebra). */
const STATUS_LABEL = {
  armazenado: "Material armazenado",
  vendido: "Material vendido",
  vencido: "Material vencido",
};
function normalizeStatus(s) {
  if (s === "vendido" || s === "retirado") return "vendido";
  if (s === "vencido") return "vencido";
  return "armazenado"; // armazenado, pendente, conferido, vazio, desconhecido
}
function statusLabel(s) { return STATUS_LABEL[normalizeStatus(s)]; }

/* ---------- Quantidade/caixas (v1.8): 4 dígitos ou mais, padrão BR ----------
   Aceita "1234", "1234,5", "1.234,567", "6.016" (milhar) e "132,342".
   Sem limite de dígitos; exibição sempre com ponto de milhar e vírgula decimal. */
function parseQtyBR(raw) {
  const t = String(raw ?? "").trim().replace(/\s/g, "");
  if (!t) return null;
  let intPart, decPart = "";
  if (t.includes(",")) {
    const i = t.lastIndexOf(",");
    intPart = t.slice(0, i).replace(/\./g, "");
    decPart = t.slice(i + 1);
  } else if (/^\d{1,3}(\.\d{3})+$/.test(t)) {
    intPart = t.replace(/\./g, ""); // só pontos de milhar: 6.016 = 6016
  } else if (t.includes(".")) {
    const i = t.lastIndexOf(".");
    intPart = t.slice(0, i).replace(/\./g, "");
    decPart = t.slice(i + 1);
  } else {
    intPart = t;
  }
  intPart = intPart.replace(/\D/g, "");
  decPart = decPart.replace(/\D/g, "");
  if (!intPart && !decPart) return null;
  return { value: Number((intPart || "0") + (decPart ? "." + decPart : "")), decimals: decPart.length };
}
function formatQtyBR(value, decimals = 0) {
  const fixed = Math.max(0, value).toFixed(decimals);
  const [i, d] = fixed.split(".");
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return d ? grouped + "," + d : grouped;
}
function normalizeQty(raw) {
  const parsed = parseQtyBR(raw);
  return parsed ? formatQtyBR(parsed.value, parsed.decimals) : String(raw ?? "").trim();
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.style.display = "block";
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.style.display = "none"), 3200);
}

/* ---------- IndexedDB ---------- */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}
const LOCAL_KEY = "shelf-baixo-registros";
async function localAll() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(LOCAL_KEY) || "[]"); } catch { list = []; }
  for (const r of list) {
    const photos = [];
    for (const p of r.photos || []) {
      if (p.data) photos.push({ id: p.id || uid(), blob: await (await fetch(p.data)).blob() });
    }
    r.photos = photos;
  }
  return list;
}
async function localSaveAll(list) {
  const out = [];
  for (const r of list) {
    const photos = [];
    for (const p of r.photos || []) if (p.blob) photos.push({ id: p.id, data: await blobToDataUrl(p.blob) });
    out.push({ ...r, photos });
  }
  localStorage.setItem(LOCAL_KEY, JSON.stringify(out));
}
async function dbAll() {
  const list = useLocal ? await localAll() : await new Promise((resolve, reject) => {
    const req = tx("readonly").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  for (const r of list) {
    const st = normalizeStatus(r.status);
    if (st !== r.status) { r.status = st; if (!r.example) r.syncPending = true; }
  }
  return list;
}
async function dbPut(rec) {
  if (useLocal) {
    const list = records.filter((r) => r.id !== rec.id);
    list.push(rec);
    await localSaveAll(list);
    return;
  }
  return new Promise((resolve, reject) => {
    const req = tx("readwrite").put(rec);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
async function dbDelete(id) {
  if (useLocal) {
    await localSaveAll(records.filter((r) => r.id !== id));
    return;
  }
  return new Promise((resolve, reject) => {
    const req = tx("readwrite").delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/* ---------- Datas / shelf ---------- */
function parseDate(v) {
  if (!v) return null;
  const [y, m, d] = v.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}
function fmtDate(v) {
  const d = parseDate(v);
  if (!d) return "—";
  return d.toLocaleDateString("pt-BR");
}
function daysTo(v) {
  const d = parseDate(v);
  if (!d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d - today) / 86400000);
}
function calcShelf(fab, val) {
  const f = parseDate(fab), v = parseDate(val);
  if (!f || !v || v <= f) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const pct = ((v - today) / (v - f)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}
/* Sem fabricação: estima o shelf pelos dias até vencer. A vida útil total
   vem de outro registro do mesmo material com as duas datas; sem isso,
   usa 90 dias como base. Assim validade perto nunca mostra shelf 100%. */
function shelfEstimate(material, val) {
  const d = daysTo(val);
  if (d === null) return null;
  if (d <= 0) return 0;
  const durations = records
    .filter((r) => r.material && r.material === material && !r.deleted)
    .map((r) => {
      const f = parseDate(r.fabricacao), v = parseDate(r.validade);
      return f && v && v > f ? Math.round((v - f) / 86400000) : null;
    })
    .filter(Boolean)
    .sort((a, b) => a - b);
  const total = durations.length ? durations[Math.floor(durations.length / 2)] : 90;
  return Math.max(0, Math.min(100, Math.round((d / total) * 100)));
}
function shelfColor(s) {
  if (s <= 25) return "var(--red)";
  if (s <= 50) return "var(--orange)";
  if (s <= 75) return "var(--amber)";
  return "var(--green)";
}
function diasLabel(v) {
  const d = daysTo(v);
  if (d === null) return "";
  if (d < 0) return `<span class="dias vencido">⛔ vencido há ${-d} dia${d === -1 ? "" : "s"}</span>`;
  if (d === 0) return `<span class="dias vencido">⛔ vence hoje</span>`;
  if (d <= 30) return `<span class="dias perto">⚠️ vence em ${d} dia${d === 1 ? "" : "s"}</span>`;
  return `<span class="dias ok">vence em ${d} dias</span>`;
}

/* ---------- Lista ---------- */
function visibleRecords() {
  const q = $("search").value.trim().toLowerCase();
  let out = records.filter((r) => {
    if (r.deleted) return false;
    if (filter === "critico" && !(r.shelf <= 25 && normalizeStatus(r.status) !== "vendido")) return false;
    if (filter === "baixo" && !(r.shelf <= 50 && normalizeStatus(r.status) !== "vendido")) return false;
    if (filter === "vencido" && !(daysTo(r.validade) !== null && daysTo(r.validade) < 0 && normalizeStatus(r.status) !== "vendido")) return false;
    if (filter === "vence30") { const d = daysTo(r.validade); if (!(d !== null && d >= 0 && d <= 30 && normalizeStatus(r.status) !== "vendido")) return false; }
    if (["armazenado", "vendido"].includes(filter) && normalizeStatus(r.status) !== filter) return false;
    if (q) {
      const hay = [r.posicao, r.material, r.lote, r.ud, r.descricao].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sort = $("sort").value;
  out.sort((a, b) => {
    if (sort === "shelf") return a.shelf - b.shelf || String(a.posicao).localeCompare(String(b.posicao));
    if (sort === "validade") return String(a.validade || "9999").localeCompare(String(b.validade || "9999"));
    if (sort === "posicao") return String(a.posicao).localeCompare(String(b.posicao), "pt-BR", { numeric: true });
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  return out;
}

function renderStats() {
  const active = records.filter((r) => normalizeStatus(r.status) !== "vendido" && !r.deleted);
  $("stTotal").textContent = active.length;
  $("stCrit").textContent = active.filter((r) => r.shelf <= 25).length;
  $("stLow").textContent = active.filter((r) => r.shelf <= 50).length;
  $("stExp").textContent = active.filter((r) => daysTo(r.validade) !== null && daysTo(r.validade) < 0).length;
}

function statusTag(r) {
  if (r.example) return `<span class="tag ex">EXEMPLO</span>`;
  const st = normalizeStatus(r.status);
  if (st === "vendido") return `<span class="tag sold">💰 Material vendido</span>`;
  if (st === "vencido") return `<span class="tag exp">⛔ Material vencido</span>`;
  return `<span class="tag ok">📦 Material armazenado</span>`;
}

function render() {
  renderStats();
  listUrls.forEach((u) => URL.revokeObjectURL(u));
  listUrls = [];
  const list = $("list");
  const items = visibleRecords();
  if (!items.length) {
    list.innerHTML = `<div class="empty-state">Nenhuma posição aqui.<br>Toque em <b>＋ Nova posição</b> para cadastrar<br>a primeira posição com shelf baixo.</div>`;
    return;
  }
  list.innerHTML = items.map((r) => {
    let thumb;
    if (r.photos && r.photos.length && r.photos[0].blob) {
      const url = URL.createObjectURL(r.photos[0].blob);
      listUrls.push(url);
      thumb = `<img class="thumb" src="${url}" alt="Foto da posição ${esc(r.posicao)}" data-photo="${r.id}">`;
    } else {
      thumb = `<div class="thumb empty">📦</div>`;
    }
    const meta = [
      r.material ? `Material <b>${esc(r.material)}</b>` : "",
      r.lote ? `Lote <b>${esc(r.lote)}</b>` : "",
      r.descricao ? esc(r.descricao) : "",
      r.quantidade ? `Qtd <b>${esc(normalizeQty(r.quantidade))}</b>` : "",
      r.caixas ? `Cx <b>${esc(normalizeQty(r.caixas))}</b>` : "",
      r.por ? `por ${esc(r.por)}` : "",
    ].filter(Boolean).join(" · ");
    return `<article class="card ${normalizeStatus(r.status) === "vendido" ? "vendido" : ""}" data-id="${r.id}">
      ${thumb}
      <div class="body">
        <div class="pos">${esc(r.posicao)} ${statusTag(r)}</div>
        ${meta ? `<div class="meta">${meta}</div>` : ""}
        <div class="meta">Validade <b>${fmtDate(r.validade)}</b> ${diasLabel(r.validade)}${r.ud ? ` · UD <b>${esc(r.ud)}</b>` : ""}</div>
        <div class="shelfrow">
          <div class="bar"><i style="width:${r.shelf}%;background:${shelfColor(r.shelf)}"></i></div>
          <div class="shelfnum" style="color:${shelfColor(r.shelf)}">shelf ${r.shelf}%</div>
        </div>
      </div>
    </article>`;
  }).join("");

  list.querySelectorAll(".card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const img = e.target.closest("[data-photo]");
      if (img) {
        e.stopPropagation();
        openViewer(img.src);
        return;
      }
      openForm(card.dataset.id);
    });
  });
}

async function reload() {
  records = await dbAll();
  render();
}

/* ---------- Formulário ---------- */
function setShelf(v, fromCalc) {
  const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  $("fShelf").value = n;
  $("fShelfRange").value = n;
  $("fShelf").style.color = shelfColor(n);
  if (!fromCalc) updateShelfHint();
}
let shelfManual = false;
function updateShelfHint() {
  const calc = calcShelf($("fFabricacao").value, $("fValidade").value);
  const est = calc === null ? shelfEstimate($("fMaterial").value.trim(), $("fValidade").value) : null;
  const d = daysTo($("fValidade").value);
  let txt = "Informe fabricação e validade para calcular automaticamente, ou ajuste o shelf manualmente.";
  if (calc !== null) txt = `Calculado pelas datas: shelf de ${calc}%. Você pode ajustar manualmente se precisar.`;
  else if (est !== null) txt = `Sem fabricação: shelf estimado em ${est}% pelos dias até vencer. Informe a fabricação pra cálculo exato, ou ajuste manualmente.`;
  if (d !== null) txt += d < 0 ? ` Validade vencida há ${-d} dia(s).` : ` Faltam ${d} dia(s) para vencer.`;
  $("shelfHint").textContent = txt;
}
function maybeAutoShelf() {
  const calc = calcShelf($("fFabricacao").value, $("fValidade").value);
  const est = calc === null ? shelfEstimate($("fMaterial").value.trim(), $("fValidade").value) : null;
  if (calc !== null) { shelfManual = false; setShelf(calc, true); }
  else if (est !== null && !shelfManual) setShelf(est, true);
  updateShelfHint();
}

function renderFormPhotos() {
  $("formPhotos").innerHTML = formPhotos.map((p) =>
    `<div class="ph"><img src="${p.url}" alt="Foto da posição" data-view="${p.id}"><button type="button" data-remove="${p.id}" aria-label="Remover foto">✕</button></div>`
  ).join("");
  $("formPhotos").querySelectorAll("[data-remove]").forEach((b) =>
    b.addEventListener("click", () => {
      const p = formPhotos.find((x) => x.id === b.dataset.remove);
      if (p) URL.revokeObjectURL(p.url);
      formPhotos = formPhotos.filter((x) => x.id !== b.dataset.remove);
      renderFormPhotos();
    })
  );
  $("formPhotos").querySelectorAll("[data-view]").forEach((img) =>
    img.addEventListener("click", () => openViewer(img.src))
  );
}

function openForm(id) {
  editingId = id || null;
  const r = id ? records.find((x) => x.id === id) : null;
  $("formTitle").textContent = r ? `Editar — ${r.posicao}` : "Nova posição";
  $("fPosicao").value = r?.posicao || "";
  $("fMaterial").value = r?.material || "";
  $("fLote").value = r?.lote || "";
  $("fDescricao").value = r?.descricao || "";
  $("fFabricacao").value = r?.fabricacao || "";
  $("fValidade").value = r?.validade || "";
  $("fUd").value = r?.ud || "";
  $("fQuantidade").value = r?.quantidade || "";
  $("fCaixas").value = r?.caixas || "";
  $("fStatus").value = normalizeStatus(r?.status);
  $("fObs").value = r?.obs || "";
  shelfManual = !!(r && r.shelfManual);
  setShelf(r ? r.shelf : 50, true);
  maybeAutoShelf();
  $("materialHint").textContent = r && lookupMaterial(r.material) ? `✓ ${lookupMaterial(r.material)}` : "";
  formPhotos.forEach((p) => URL.revokeObjectURL(p.url));
  formPhotos = (r?.photos || []).filter((p) => p.blob).map((p) => ({ id: p.id || uid(), blob: p.blob, url: URL.createObjectURL(p.blob) }));
  renderFormPhotos();
  $("ocrStatus").className = "ocr-status";
  $("ocrStatus").innerHTML = "";
  $("fPosicao").classList.remove("flash");
  $("editActions").style.display = r ? "flex" : "none";
  $("sheet").classList.add("open");
  document.body.style.overflow = "hidden";
  if (!r) setTimeout(() => $("fPosicao").focus(), 150);
}
function closeForm() {
  $("sheet").classList.remove("open");
  document.body.style.overflow = "";
  formPhotos.forEach((p) => URL.revokeObjectURL(p.url));
  formPhotos = [];
  editingId = null;
}

async function saveForm() {
  const posicao = $("fPosicao").value.trim().toUpperCase().replace(/\s+/g, " ");
  if (!posicao) { toast("Informe a posição (ex.: F41 A3 C1)"); $("fPosicao").focus(); return; }
  const ud = $("fUd").value.trim();
  const dup = records.find((r) => r.id !== editingId && r.posicao === posicao && ud && r.ud === ud && normalizeStatus(r.status) !== "vendido");
  if (dup && !confirm(`Já existe a posição ${posicao} com a UD ${ud}. Salvar mesmo assim?`)) return;

  const now = Date.now();
  const old = editingId ? records.find((r) => r.id === editingId) : null;
  const rec = {
    id: editingId || uid(),
    posicao,
    material: $("fMaterial").value.trim(),
    lote: $("fLote").value.trim(),
    descricao: $("fDescricao").value.trim(),
    fabricacao: $("fFabricacao").value,
    validade: $("fValidade").value,
    shelf: Math.max(0, Math.min(100, Math.round(Number($("fShelf").value) || 0))),
    shelfManual,
    ud,
    quantidade: normalizeQty($("fQuantidade").value),
    caixas: normalizeQty($("fCaixas").value),
    status: normalizeStatus($("fStatus").value),
    obs: $("fObs").value.trim(),
    photos: formPhotos.map((p) => ({ id: p.id, blob: p.blob })),
    alerted25: Math.round(Number($("fShelf").value) || 0) > ALERT_LIMIT ? false : (old?.alerted25 || false),
    por: old?.por || appUser(),
    deleted: false,
    syncPending: true,
    example: false,
    createdAt: old?.createdAt || now,
    updatedAt: now,
  };
  await dbPut(rec);
  learnMaterial(rec.material, rec.descricao);
  closeForm();
  await reload();
  toast(`✅ ${posicao} salvo`);
  checkShelfAlerts(false);
  syncNow(false);
}

/* ---------- Fotos ---------- */
async function compressImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const max = 1600;
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.82));
    return blob || file;
  } catch {
    return file;
  }
}
async function addPhotos(fileList, silent) {
  const files = [...fileList].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  if (!silent) toast("Processando foto…");
  for (const f of files) {
    const blob = await compressImage(f);
    formPhotos.push({ id: uid(), blob, url: URL.createObjectURL(blob) });
  }
  renderFormPhotos();
  if (!silent) toast(`📷 ${files.length} foto(s) adicionada(s)`);
}
function openViewer(src) {
  $("viewerImg").src = src;
  $("viewer").classList.add("open");
}

/* ---------- Exportar / backup ---------- */
function download(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}
function exportCsv() {
  const rows = [["Posição", "Material", "Descrição", "Lote", "Fabricação", "Validade", "Dias p/ vencer", "Shelf %", "UD", "Quantidade", "Caixas", "Status", "Observações", "Fotos"]];
  visibleRecords().forEach((r) => rows.push([
    r.posicao, r.material, r.descricao, r.lote, fmtDate(r.fabricacao), fmtDate(r.validade),
    daysTo(r.validade) ?? "", r.shelf, r.ud, normalizeQty(r.quantidade), normalizeQty(r.caixas), statusLabel(r.status), r.obs, (r.photos || []).length,
  ]));
  const csv = "﻿" + rows.map((row) => row.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  download(`shelf-baixo-${stamp()}.csv`, new Blob([csv], { type: "text/csv;charset=utf-8" }));
  toast("📊 Planilha exportada");
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}
async function exportBackup() {
  const out = [];
  for (const r of records) {
    const photos = [];
    for (const p of r.photos || []) if (p.blob) photos.push({ id: p.id, data: await blobToDataUrl(p.blob) });
    out.push({ ...r, photos });
  }
  download(`shelf-baixo-backup-${stamp()}.json`,
    new Blob([JSON.stringify({ app: "shelf-baixo", version: 1, exportedAt: new Date().toISOString(), records: out })], { type: "application/json" }));
  toast("💾 Backup gerado (guarde o arquivo)");
}
async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : data.records;
    if (!Array.isArray(list)) throw new Error("formato");
    if (!confirm(`Restaurar ${list.length} posição(ões) do backup? Registros com o mesmo código serão substituídos.`)) return;
    for (const r of list) {
      const photos = [];
      for (const p of r.photos || []) {
        if (p.data) photos.push({ id: p.id || uid(), blob: await (await fetch(p.data)).blob() });
      }
      await dbPut({ ...r, id: r.id || uid(), status: normalizeStatus(r.status), photos });
    }
    await reload();
    toast("📥 Backup restaurado");
  } catch {
    toast("Arquivo de backup inválido");
  }
}
/* ---------- Relatório para impressão (v2.0) ----------
   Resumo + gráfico de barras (CSS, sem biblioteca, offline) + tabela.
   Base: registros não excluídos e sem o exemplo. "Em estoque" = status
   armazenado ou vencido; vendidos vão em seção separada no fim e fora
   das contagens de shelf/vencimento (não estão mais no estoque). */
const APP_VERSION = "2.2";
function reportData() {
  const base = records.filter((r) => !r.deleted && !r.example);
  const estoque = base.filter((r) => normalizeStatus(r.status) !== "vendido");
  const vendidos = base.filter((r) => normalizeStatus(r.status) === "vendido");
  const byShelf = (x, y) => (x.shelf ?? 0) - (y.shelf ?? 0) || String(x.posicao).localeCompare(String(y.posicao), "pt-BR", { numeric: true });
  estoque.sort(byShelf); vendidos.sort(byShelf);
  const faixas = [
    { label: "🔴 Shelf ≤ 25%", cor: "#d92d20", n: estoque.filter((r) => r.shelf <= 25).length },
    { label: "🟠 Shelf 26–50%", cor: "#e8720c", n: estoque.filter((r) => r.shelf > 25 && r.shelf <= 50).length },
    { label: "🟡 Shelf 51–75%", cor: "#e8a00c", n: estoque.filter((r) => r.shelf > 50 && r.shelf <= 75).length },
    { label: "🟢 Shelf > 75%", cor: "#12805c", n: estoque.filter((r) => r.shelf > 75).length },
  ];
  const status = [
    { label: "📦 Armazenado", cor: "#12805c", n: base.filter((r) => normalizeStatus(r.status) === "armazenado").length },
    { label: "💰 Vendido", cor: "#1463b8", n: vendidos.length },
    { label: "⛔ Vencido (status)", cor: "#d92d20", n: base.filter((r) => normalizeStatus(r.status) === "vencido").length },
  ];
  return {
    base, estoque, vendidos, faixas, status,
    total: estoque.length,
    crit: estoque.filter((r) => r.shelf <= 25).length,
    low: estoque.filter((r) => r.shelf <= 50).length,
    vencidosData: estoque.filter((r) => daysTo(r.validade) !== null && daysTo(r.validade) < 0).length,
    vence30: estoque.filter((r) => { const d = daysTo(r.validade); return d !== null && d >= 0 && d <= 30; }).length,
  };
}
function reportBars(items, total) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return `<div class="rep-chart">${items.map((i) => {
    const pct = total ? Math.round((i.n / total) * 100) : 0;
    const w = Math.round((i.n / max) * 100);
    return `<div class="rep-bar-row"><div class="rep-bar-label">${i.label}</div><div class="rep-bar-track"><div class="rep-bar-fill" style="width:${w}%;background:${i.cor}"></div></div><div class="rep-bar-val">${i.n} (${pct}%)</div></div>`;
  }).join("")}</div>`;
}
function reportTable(items) {
  if (!items.length) return `<p class="rep-legend">Nenhum material nesta seção.</p>`;
  const rows = items.map((r) => {
    const d = daysTo(r.validade);
    const cls = d !== null && d < 0 ? "exp" : (r.shelf <= 25 ? "crit" : "");
    return `<tr class="${cls}"><td><b>${esc(r.posicao)}</b></td><td>${esc(r.material)}</td><td>${esc(r.descricao)}</td><td>${esc(r.lote)}</td><td>${fmtDate(r.fabricacao)}</td><td>${fmtDate(r.validade)}</td><td class="num"><b>${r.shelf}%</b></td><td>${esc(r.ud)}</td><td class="num">${esc(normalizeQty(r.quantidade))}</td><td class="num">${esc(normalizeQty(r.caixas))}</td><td>${esc(statusLabel(r.status))}</td></tr>`;
  }).join("");
  return `<div class="rep-tablewrap"><table><thead><tr><th>Posição</th><th>Material</th><th>Descrição</th><th>Lote</th><th>Fabricação</th><th>Validade</th><th class="num">Shelf</th><th>UD</th><th class="num">Qtd (un)</th><th class="num">Caixas</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function buildReportHtml() {
  const d = reportData();
  const card = (n, label, cls = "") => `<div class="rep-card ${cls}"><b>${n}</b><span>${label}</span></div>`;
  return `<div class="rep">
    <h2>Shelf Baixo — Relatório de materiais</h2>
    <div class="rep-sub">Emitido em ${new Date().toLocaleString("pt-BR")} · ${d.total} posição(ões) em estoque${d.vendidos.length ? ` · ${d.vendidos.length} vendido(s) na seção final` : ""}</div>
    <div class="rep-cards">
      ${card(d.total, "Posições em estoque")}
      ${card(d.crit, "Shelf ≤ 25%", "crit")}
      ${card(d.low, "Shelf ≤ 50%", "warn")}
      ${card(d.vencidosData, "Vencidos (data)", "crit")}
      ${card(d.vence30, "Vence em 30 dias", "warn")}
      ${card(d.status[0].n, "Armazenados")}
      ${card(d.status[1].n, "Vendidos")}
      ${card(d.status[2].n, "Vencidos (status)", "crit")}
    </div>
    <h3>Distribuição por faixa de shelf (em estoque)</h3>
    ${reportBars(d.faixas, d.total)}
    <h3>Posições por status</h3>
    ${reportBars(d.status, d.base.length)}
    <h3>Materiais em estoque — menor shelf primeiro</h3>
    ${reportTable(d.estoque)}
    ${d.vendidos.length ? `<h3>Materiais vendidos (fora do estoque)</h3>${reportTable(d.vendidos)}` : ""}
    <p class="rep-legend">Legenda: linhas em vermelho claro = shelf ≤ 25%; vermelho mais forte = validade vencida. Contagens de shelf e vencimento consideram só o que está em estoque (armazenado + vencido); vendidos aparecem separados no fim. Registro de exemplo e posições excluídas não entram no relatório.</p>
    <div class="rep-foot">Gerado pelo Shelf Baixo v${APP_VERSION} · controle de posições no porta-paletes</div>
  </div>`;
}
function openReport() {
  $("reportContent").innerHTML = buildReportHtml();
  $("reportSheet").classList.add("open");
  $("reportSheet").querySelector(".panel").scrollTop = 0;
}
function printReport() {
  $("printArea").innerHTML = buildReportHtml();
  window.print();
}

/* ---------- Exemplo ---------- */
async function addExample() {
  const val = new Date(); val.setDate(val.getDate() + 45);
  const fab = new Date(); fab.setDate(fab.getDate() - 45);
  const iso = (d) => d.toISOString().slice(0, 10);
  await dbPut({
    id: uid(), posicao: "F41 A3 C1", material: "1000153", lote: "00679", descricao: "",
    fabricacao: iso(fab), validade: iso(val), shelf: 50, ud: "", status: "armazenado",
    obs: "Registro de exemplo — edite ou exclua.", photos: [], example: true,
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  await reload();
  toast("Exemplo carregado: F41 A3 C1");
}

/* ---------- Tabela de materiais (código → descrição) ---------- */
const CATALOG_KEY = "shelf-baixo-catalogo";
const CATALOG_SEED = {"1000002": "QUEIJO MUSSARELA F-500 GR", "1000004": "QUEIJO MUSSARELA F-4 KG LC", "1000005": "QUEIJO PRATO F-3 KG LC", "1000007": "QUEIJO PRATO F-500 GR", "1000012": "IOGURTE MORANGO PCT 180 GR", "1000013": "NATA BD 3,5 KG", "1000018": "REQUEIJAO CREMOSO BD 3,6 KG", "1000023": "REQUEIJAO CULINARIO BIS 400 GR", "1000025": "REQUEIJAO CULINARIO CHEDDAR BIS 400 GR", "1000032": "MANTEIGA EXTRA SEM SAL BLC 20 KG", "1000033": "MANTEIGA EXTRA BLC 5 KG", "1000040": "IOGURTE MORANGO PCT 900 GR", "1000041": "IOGURTE COCO PCT 900 GR", "1000043": "BEBIDA LACTEA MORANGO PCT 900 GR", "1000046": "QUEIJO PRATO EM PEDAÇOS F-2 KG", "1000047": "QUEIJO MUSSARELA EM PEDAÇOS F-2 KG", "1000048": "BEBIDA LACTEA COCO PCT 900 GR", "1000052": "MANTEIGA PRIMEIRA QUALIDADE C/SAL 200G", "1000053": "MANTEIGA PRIMEIRA QUALIDADE S/SAL 200G", "1000054": "NATA PT 300 GR", "1000068": "IOGURTE BICAMADAS DE MORANGO PT 130 GR", "1000069": "BEBIDA LÁCTEA POLPA DE FRUTA BAND 480G", "1000083": "REQUEIJÃO CREMOSO 4 QUEIJOS BIS 400 GR", "1000086": "IOGURTE SEM LACTO MORANGO GAR 170 GR", "1000089": "IOGURTE DESNATADO NATURAL PT 160 GR", "1000092": "IOGURTE LARANJA CENOURA E MEL PT 160 GR", "1000095": "BEBIDA LACTEA MORANGO GAR 170 GR", "1000096": "BEBIDA LACTEA COCO GAR 170 GR", "1000099": "REQUEIJÃO CREMOSO CP 180 GR", "1000100": "REQUEIJÃO CREMOSO LIGHT CP 180 GR", "1000101": "IOGURTE KON FRUTAS PESSEGO PT 500 GR", "1000106": "BEBIDA LACTEA FRUTAS E CEREAIS GAR 170GR", "1000117": "IOGURTE COM AÇÚCAR BD 10 KG", "1000125": "BEBIDA LACTEA FRUTAS E CEREAIS PCT 900GR", "1000131": "QUEIJO MUSSARELA FATIADO ATM 150 GR", "1000132": "QUEIJO PRATO FATIADO ATM 150 GR", "1000141": "IOGURTE SEM LACTO COCO GAR 830 GR", "1000142": "IOGURTE SEM LACTO MORANGO GAR 830 GR", "1000146": "IOGURTE PARCIALM. DESNATADO ACIDO 10 KG", "1000147": "BEBIDA LACTEA COCO GAR 830 GR", "1000148": "BEBIDA LACTEA MORANGO GAR 830 GR", "1000149": "BEBIDA LACTEA FRUTAS E CEREAIS GAR 830GR", "1000152": "IOGURTE DIET MORANGO GAR 830 GR", "1000153": "IOGURTE DIET COCO GAR 830 GR", "1000154": "IOGURTE MORANGO GAR 830 GR", "1000158": "IOGURTE FRUTAS VERMELHAS GAR 830 GR", "1000159": "IOGURTE FRUTAS E CEREAIS GAR 830 GR", "1000160": "IOGURTE COCO GAR 830 GR.", "1000163": "IOGURTE FRUTAS VERMELHAS GAR 170 GR", "1000164": "IOGURTE FRUTAS E CEREAIS GAR 170 GR", "1000166": "IOGURTE COCO GAR 170 GR", "1000174": "IOGURTE SEM LACTO SALADA FRUTA GAR 830GR", "1000179": "QUEIJO MUSSARELA SEM LACTO FAT ATM 150GR", "1000187": "MANTEIGA PRIMEIRA QUALIDADE C/SAL 500GR", "1000197": "REQUEIJÃO CREMOSO SEM LACTOSE 180 GR", "1000304": "BEBIDA LACTEA MORANGO BANDEJA 480G", "1000527": "IOGURTE MORANGO BAND 480G SHREK", "1000848": "QUEIJO MUSSARELA EM PEDAÇOS F-20 KG", "1000866": "LEITE FERMENTADO GAR 170GR", "1000870": "IOGURTE INTEGRAL NATURAL PT 160 GR", "1000911": "MANTEIGA PRIMEIRA QUAL.0%LACT C/SAL 200G", "1001057": "MANTEIGA PRIM QUALI C/ SAL TABLETE 200G", "1001060": "MANTEIGA PRIM QUALI S/ SAL TABLETE 200G", "1001179": "NATA BD 10 KG", "1001186": "CREME DE LEITE PAST BD 10 KG", "1001187": "CREME DE LEITE PAST 35% GORD BD 9,5 KG", "1001284": "LEITE FERMENTADO GAR 830 GR", "1001295": "REQUEIJÃO C/ QUEIJO SABOR CHEDDAR 180GR", "1001651": "REQUEIJÃO TRADICIONAL 400GR", "1001652": "REQUEIJÃO LIGHT 400GR", "1001705": "REQUEIJÃO COPO 180G TRADICIONAL PAULISTA", "1001706": "REQUEIJÃO COPO 180G ZERO LACT PAULISTA", "1001707": "REQUEIJÃO COPO 180G LIGHT PAULISTA", "1001708": "REQUEIJÃO COPO 180G CHEDDAR PAULISTA", "1001709": "REQUEIJÃO POTE 400G TRAD PAULISTA", "1001715": "MANTEIGA PRIM Q.TAB 200G C/SAL PAULISTA", "1001716": "MANTEIGA PRIM Q.TAB 200G S/SAL PAULISTA", "1001717": "MANTEIGA PRIM.Q.POTE 200G S/SAL PAULISTA", "1001718": "MANTEIGA PRIM.Q.POTE 200G C/SAL PAULISTA", "1001721": "MANTEIGA PRIM.Q.POTE 500G C/SAL PAULISTA", "1001730": "QUEIJO MUSSARELA FAT 150G PAULISTA", "1001780": "REQUEIJAO POTE 400G LIGHT PAULISTA", "1001794": "QUEIJO MUSSARELA F9", "1001902": "QUEIJO MUSSARELA RALADO FRESCO 900G", "1001904": "QUEIJO MUSSARELA RALADO FRESCO 100G", "1001907": "QUEIJO PRATO RALADO FRESCO 100G", "1002039": "QUEIJO PRATO FATIADO 300 GR", "1002041": "QUEIJO MUSSARELA FATIADO 300 GR", "1002157": "IOGURTE BATIDO 830 GR", "1002158": "IOGURTE BATIDO 170 GR", "1002161": "REQUEIJAO CULINARIO COM QUEIJO 1,01KG", "1002163": "REQUEIJAO CULINARIO CHEDDAR BIS 1,01 KG", "1002167": "MISTURA DE REQUEIJÃO E AMIDO BIS 1,01KG", "1002170": "COBERTURA CREMOSA REQUEIJAO BIS 1,01 KG", "1002191": "IOGURTE MORANGO GAR 170G SHREK", "1002195": "IOGURTE VITAMINAS GAR 170GR SHREK", "1002198": "NATA PCT 300 GR", "1002212": "IOGURTE KON FRUTAS MORANGO PT 400 GR", "1002213": "IOGURTE KON FRUTAS PESSEGO PT 400 GR", "1002214": "IOGURTE KON FRUTAS COCO PT 400 GR", "1002215": "IOGURTE KON FRUTAS ABACAXI PT 400 GR", "1002266": "IOGURTE MORANGO PT 130GR VIVA ZERO", "1002267": "IOGURTE DESNATADO PT 130GR VIVA ZERO", "1002268": "IOGURTE MORANGO PT 400GR VIVA ZERO", "1002269": "IOGURTE COCO PT 130GR VIVA ZERO", "1002270": "IOGURTE BATIDO GAR 830GR VIVA ZERO", "1002271": "IOGURTE BATIDO GAR 170GR VIVA ZERO", "1002272": "IOGURTE COCO PT 400GR VIVA ZERO", "1002275": "IOGURTE MORANGO GAR 170G VIVA ZERO", "1002277": "IOGURTE COCO GAR 170GR VIVA ZERO", "1002282": "IOGURTE MORANGO POUCH 90G", "1002320": "IOGURTE MORANGO BANDEJA 480G SHREK", "2004723": "LEITE FERMENTADO SABOR UVA 6X80G", "2004725": "LEITE FERMENTADO SABOR MORANGO 6X80G", "2004726": "LEITE FERMENTADO SABOR LARANJA 6X80G", "2004727": "QUEIJO PETIT SUISSE BATAVO MORANGO 320G", "2005263": "QUEIJO REINO LATA MINI 590G", "2005267": "QUEIJO REINO FRACIONADO 180G", "2005271": "QUEIJO PROVOLONE (PROVOLONETE) FRAC 350G", "2005278": "QUEIJO DE COALHO TRAD EM ESPETOS 290G", "2005279": "QUEIJO EMMENTAL FRACIONADO 175G", "2005280": "QUEIJO GOUDA FRACIONADO 175G", "2005283": "QUEIJO GRUYÈRE FRACIONADO 175G", "2005285": "QUEIJO MATURADO COM MOFO AZUL FRAC 160G", "2005286": "QUEIJO MINAS PADRÃO FRACIONADO 325G", "2005288": "QUEIJO MONTANHÊS FRACIONADO 175G", "2005290": "QUEIJO MONTANHÊS PRETO FRACIONADO 175G", "2005291": "QUEIJO PROVOLONE FRESCO FRACIONADO 135G", "2005293": "QUEIJO PARMESÃO FRACIONADO 175G", "2005297": "QUEIJO PARMESÃO PRETO FRACIONADO 175G", "2005301": "QUEIJO PROVOLONE (PROVOLONETE) FRAC 175G"};
let catalog = { ...CATALOG_SEED };
try { catalog = { ...CATALOG_SEED, ...JSON.parse(localStorage.getItem(CATALOG_KEY) || "{}") }; } catch { /* mantém a base */ }

function saveCatalog() {
  try { localStorage.setItem(CATALOG_KEY, JSON.stringify(catalog)); } catch { /* sem espaço: segue em memória */ }
}
function normCode(v) { return String(v ?? "").replace(/\D/g, ""); }
function lookupMaterial(code) {
  const c = normCode(code);
  if (!c) return "";
  return catalog[c] || catalog[c.replace(/^0+/, "")] || "";
}
function onMaterialInput() {
  const code = $("fMaterial").value;
  const desc = lookupMaterial(code);
  const hint = $("materialHint");
  if (desc) {
    $("fDescricao").value = desc;
    hint.textContent = `✓ ${desc}`;
    hint.style.color = "var(--green)";
  } else if (normCode(code).length >= 4) {
    hint.textContent = "Código fora da tabela — escreva a descrição que eu guardo pra próxima.";
    hint.style.color = "var(--orange)";
  } else {
    hint.textContent = "";
  }
}
function learnMaterial(code, desc) {
  const c = normCode(code);
  if (c && desc && catalog[c] !== desc) { catalog[c] = desc; saveCatalog(); }
}

/* Importa a tabela do Excel (.xlsx) ou CSV: acha a coluna do código
   (número) e a da descrição (texto) em cada linha. */
async function unzipEntries(buf) {
  const view = new DataView(buf);
  const entries = {};
  let off = 0;
  while (off + 30 <= buf.byteLength && view.getUint32(off, true) === 0x04034b50) {
    const method = view.getUint16(off + 8, true);
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, off + 30, nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    const comp = new Uint8Array(buf, dataStart, compSize);
    if (method === 0) {
      entries[name] = comp;
    } else if (method === 8 && "DecompressionStream" in window) {
      const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      entries[name] = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    off = dataStart + compSize;
  }
  return entries;
}
function xmlText(bytes) { return new TextDecoder("utf-8").decode(bytes); }
async function parseXlsx(file) {
  const entries = await unzipEntries(await file.arrayBuffer());
  const shared = [];
  if (entries["xl/sharedStrings.xml"]) {
    const doc = new DOMParser().parseFromString(xmlText(entries["xl/sharedStrings.xml"]), "text/xml");
    doc.querySelectorAll("si").forEach((si) => shared.push([...si.querySelectorAll("t")].map((t) => t.textContent).join("")));
  }
  const sheetNames = Object.keys(entries).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (!sheetNames.length) throw new Error("sem planilha");
  const rows = [];
  for (const sheetName of sheetNames) {
  const doc = new DOMParser().parseFromString(xmlText(entries[sheetName]), "text/xml");
  doc.querySelectorAll("row").forEach((row) => {
    const cells = [];
    row.querySelectorAll("c").forEach((c) => {
      const t = c.getAttribute("t");
      let val = "";
      if (t === "s") val = shared[Number(c.querySelector("v")?.textContent)] || "";
      else if (t === "inlineStr") val = [...c.querySelectorAll("t")].map((x) => x.textContent).join("");
      else val = c.querySelector("v")?.textContent || "";
      cells.push(String(val).trim());
    });
    rows.push(cells);
  });
  }
  return rows;
}
function parseCsv(text) {
  const sep = text.includes(";") ? ";" : (text.includes("\t") ? "\t" : ",");
  return text.split(/\r?\n/).map((line) =>
    line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""))
  );
}
async function importCatalog(file) {
  try {
    const rows = /\.xlsx$/i.test(file.name) ? await parseXlsx(file) : parseCsv(await file.text());
    let added = 0;
    for (const cells of rows) {
      const codeCell = cells.find((c) => /^\d{4,10}$/.test(normCode(c)) && normCode(c).length === c.replace(/[.\s]/g, "").length);
      if (!codeCell) continue;
      const descCell = cells.find((c) => c !== codeCell && /[A-Za-zÀ-ÿ]{3,}/.test(c) && c.length >= 3);
      if (!descCell) continue;
      const code = normCode(codeCell);
      if (catalog[code] !== descCell) { catalog[code] = descCell; added++; }
    }
    saveCatalog();
    if (added) toast(`📥 Tabela importada: ${added} material(is) — total ${Object.keys(catalog).length}`);
    else toast("Nenhum código/descrição encontrado nesse arquivo");
  } catch {
    toast("Não consegui ler esse arquivo — tente .xlsx ou .csv");
  }
}

/* ---------- Alerta shelf ≤ 25% (barra de notificações) ---------- */
const ALERT_LIMIT = 25;

async function showSystemNotification(title, body, tag) {
  if (!("Notification" in window) || Notification.permission !== "granted") return false;
  const opts = { body, tag, icon: "icons/icon-192.png", badge: "icons/icon-192.png", vibrate: [200, 100, 200], renotify: true };
  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, opts);
      return true;
    }
  } catch { /* tenta o caminho direto */ }
  try { new Notification(title, opts); return true; } catch { return false; }
}

/* Recalcula o shelf pelas datas (o tempo passa e o shelf cai sozinho). */
async function refreshShelfByDates() {
  let changed = false;
  for (const r of records) {
    const calc = calcShelf(r.fabricacao, r.validade) ??
      (r.shelfManual ? null : shelfEstimate(r.material, r.validade));
    if (calc !== null && calc !== r.shelf) { r.shelf = calc; changed = true; }
    if (r.shelf > ALERT_LIMIT && r.alerted25) { r.alerted25 = false; changed = true; }
  }
  if (changed) for (const r of records) await dbPut(r);
  return changed;
}

async function checkShelfAlerts(announce) {
  await refreshShelfByDates();
  const critical = records.filter((r) => normalizeStatus(r.status) !== "vendido" && !r.deleted && r.shelf <= ALERT_LIMIT);
  renderAlertBanner(critical);
  const fresh = critical.filter((r) => !r.alerted25);
  for (const r of fresh) {
    const body = [
      r.material ? `Material ${r.material}` : "",
      r.lote ? `Lote ${r.lote}` : "",
      `Shelf ${r.shelf}%`,
      r.validade ? `Validade ${fmtDate(r.validade)}` : "",
    ].filter(Boolean).join(" · ");
    const sent = await showSystemNotification(`🔴 Shelf baixo: ${r.posicao}`, body, `shelf-${r.id}`);
    if (sent) { r.alerted25 = true; await dbPut(r); }
  }
  if (announce && critical.length) {
    toast(`🔴 ${critical.length} posição(ões) com shelf ≤ ${ALERT_LIMIT}%`);
  }
  render();
  return critical;
}

let alertPermissionWatcherStarted = false;
let alertActivationFinishing = false;

function alertPermissionState() {
  return "Notification" in window ? Notification.permission : "unsupported";
}

function criticalAlertRecords() {
  return records.filter((r) => normalizeStatus(r.status) !== "vendido" && !r.deleted && r.shelf <= ALERT_LIMIT);
}

function alertHelpRequested() {
  try { return localStorage.getItem("shelf-baixo-alert-help") === "1"; } catch { return false; }
}

function setAlertHelpRequested(value) {
  try {
    if (value) localStorage.setItem("shelf-baixo-alert-help", "1");
    else localStorage.removeItem("shelf-baixo-alert-help");
  } catch { /* sem armazenamento: o aviso continua nesta abertura */ }
}

function updateAlertMenu(state = alertPermissionState()) {
  const item = $("mAlerts");
  if (!item) return;
  item.textContent = state === "granted"
    ? "🔔 Alertas ativados — enviar teste"
    : "🔔 Ativar alertas (shelf ≤ 25%)";
}

function renderAlertBanner(critical = criticalAlertRecords()) {
  const banner = $("alertBanner");
  const state = alertPermissionState();
  updateAlertMenu(state);

  if (state === "granted") {
    setAlertHelpRequested(false);
    banner.classList.remove("show");
    banner.innerHTML = "";
    return;
  }

  const criticalText = critical.length
    ? `🔴 <b>${critical.length} posição(ões) com shelf ≤ ${ALERT_LIMIT}%.</b> `
    : "";
  let message = "";
  let buttonText = "Ativar alertas de shelf";

  if (state === "denied") {
    message = `${criticalText}🔕 <b>As notificações estão bloqueadas para este app/site.</b>
      <small>Se abriu pelo ícone instalado, vá em <b>Configurações do Android → Apps → Shelf Baixo → Notificações</b> e ligue <b>Permitir notificações</b>.
      Se ainda está no Chrome, instale pelo menu <b>⋮ do Chrome → Instalar e criar atalho → Instalar</b>, abra pelo ícone e ative aqui.
      Ao voltar, o app reconhece a liberação e envia um teste.</small>`;
    buttonText = "Já liberei — verificar";
  } else if (state === "default" && alertHelpRequested()) {
    message = `${criticalText}🔔 <b>O Chrome fechou o pedido sem resposta.</b>
      <small>Isso pode acontecer com o pedido discreto do Chrome. Instale pelo menu <b>⋮ do Chrome → Instalar e criar atalho → Instalar</b>, abra pelo ícone instalado e ative aqui.
      Se já está instalado, libere em <b>Configurações do Android → Apps → Shelf Baixo → Notificações</b>. Ao voltar, o app reconhece a liberação e envia um teste.</small>`;
    buttonText = "Pedir permissão de novo";
  } else if (state === "default") {
    message = critical.length
      ? `${criticalText}Ative as notificações para receber o alerta na barra do celular quando uma posição chegar a ${ALERT_LIMIT}%.`
      : `🔔 Quer receber um alerta na barra de notificações quando o shelf chegar a ${ALERT_LIMIT}%?`;
  } else if (critical.length) {
    message = `${criticalText}Este navegador não suporta alerta na barra de notificações — instale o app pelo Chrome.`;
    buttonText = "Entendi";
  }

  if (!message) {
    banner.classList.remove("show");
    banner.innerHTML = "";
    return;
  }
  banner.innerHTML = `${message}<button type="button" id="bannerAlerts">${buttonText}</button>`;
  banner.classList.add("show");
  $("bannerAlerts").addEventListener("click", enableAlerts);
}

async function finishEnableAlerts(sendTest = true) {
  if (alertActivationFinishing || alertPermissionState() !== "granted") return false;
  alertActivationFinishing = true;
  try {
    setAlertHelpRequested(false);
    // Verificação periódica em segundo plano (app instalado no Chrome Android).
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if ("periodicSync" in reg) {
          await reg.periodicSync.register("shelf-check", { minInterval: 12 * 60 * 60 * 1000 });
        }
      }
    } catch { /* sem suporte: a checagem roda ao abrir o app */ }

    if (sendTest) {
      const sent = await showSystemNotification("🔔 Alertas do Shelf Baixo ativados",
        `Você será avisado quando uma posição chegar a ${ALERT_LIMIT}% de shelf.`, "shelf-ativado");
      toast(sent ? "🔔 Alertas ativados — teste enviado" : "Permissão liberada, mas o teste não saiu neste navegador");
    }
    await checkShelfAlerts(false);
    return true;
  } finally {
    alertActivationFinishing = false;
  }
}

function watchAlertPermission() {
  if (alertPermissionWatcherStarted || !navigator.permissions || !navigator.permissions.query) return;
  alertPermissionWatcherStarted = true;
  navigator.permissions.query({ name: "notifications" })
    .then((status) => {
      status.onchange = () => {
        if (status.state === "granted" || alertPermissionState() === "granted") {
          finishEnableAlerts(true);
        } else {
          renderAlertBanner();
        }
      };
    })
    .catch(() => { alertPermissionWatcherStarted = false; });
}

async function enableAlerts() {
  watchAlertPermission();
  const state = alertPermissionState();
  if (state === "unsupported") {
    toast("Este navegador não suporta notificações — instale o app pelo Chrome");
    renderAlertBanner();
    return;
  }
  if (state === "granted") {
    await finishEnableAlerts(true);
    return;
  }
  if (state === "denied") {
    setAlertHelpRequested(true);
    toast("Ainda está bloqueado — libere nas configurações do app instalado");
    renderAlertBanner();
    return;
  }

  let perm;
  try {
    perm = await Notification.requestPermission();
  } catch {
    perm = alertPermissionState();
  }
  if (perm === "granted") {
    await finishEnableAlerts(true);
    return;
  }
  setAlertHelpRequested(true);
  toast(perm === "denied"
    ? "Notificações bloqueadas — siga a liberação mostrada na tela"
    : "O Chrome fechou o pedido sem resposta — siga a liberação mostrada na tela");
  renderAlertBanner();
}

/* ---------- Sincronização entre aparelhos (Supabase) ---------- */
/* Todos que instalam o app veem as mesmas posições. Sem login: a chave
   abaixo é a publishable (pública por design); a tabela guarda só as
   posições da equipe, sem preço nem dado sensível. */
const SYNC = {
  url: "https://bvmshumzmwvzarmhxzjh.supabase.co",
  anonKey: "sb_publishable_YP6tMHgHKpO0b--mIABZEg_8X1TYpAk",
  equipe: "tirol",
  table: "shelf_posicoes",
};
let syncing = false;
let lastSyncAt = Number(localStorage.getItem("shelf-baixo-ultimo-sync") || 0);

function appUser() {
  return localStorage.getItem("shelf-baixo-usuario") || "";
}
function setAppUser() {
  const nome = prompt("Teu nome (aparece nas posições que tu cadastrar):", appUser());
  if (nome === null) return;
  localStorage.setItem("shelf-baixo-usuario", nome.trim());
  toast(nome.trim() ? `👤 Nome salvo: ${nome.trim()}` : "Nome removido");
}
function syncHeaders(extra) {
  return { apikey: SYNC.anonKey, Authorization: `Bearer ${SYNC.anonKey}`, "Content-Type": "application/json", ...(extra || {}) };
}
async function recordToRow(r) {
  const photosData = [];
  for (const p of r.photos || []) {
    if (p.blob) {
      const data = await blobToDataUrl(p.blob);
      if (data.length < 900000) photosData.push({ id: p.id, data });
    }
  }
  const { photos, syncPending, ...dados } = r;
  return { id: r.id, equipe: SYNC.equipe, dados: { ...dados, status: normalizeStatus(r.status), photosData }, updated_at: r.updatedAt || Date.now(), deleted: !!r.deleted };
}
async function rowToRecord(row) {
  const { photosData, ...dados } = row.dados || {};
  const photos = [];
  for (const p of photosData || []) {
    try { photos.push({ id: p.id || uid(), blob: await (await fetch(p.data)).blob() }); } catch { /* foto inválida: ignora */ }
  }
  return { ...dados, status: normalizeStatus(dados.status), id: row.id, photos, deleted: !!row.deleted, updatedAt: row.updated_at, syncPending: false, example: false };
}
async function syncNow(announce) {
  if (syncing || !navigator.onLine) { if (announce && !navigator.onLine) toast("Sem internet — sincroniza quando voltar"); return; }
  syncing = true;
  try {
    // 1) Baixa o que os outros cadastraram/alteraram.
    const res = await fetch(`${SYNC.url}/rest/v1/${SYNC.table}?equipe=eq.${SYNC.equipe}&select=id,dados,updated_at,deleted`, { headers: syncHeaders() });
    if (!res.ok) throw new Error(`sync ${res.status}`);
    const remote = await res.json();
    let changed = false;
    for (const row of remote) {
      const local = records.find((r) => r.id === row.id);
      if (!local || (row.updated_at || 0) > (local.updatedAt || 0)) {
        await dbPut(await rowToRecord(row));
        changed = true;
      }
    }
    if (changed) records = await dbAll();
    // 2) Envia o que este aparelho cadastrou/alterou (inclusive exclusões).
    const pending = records.filter((r) => !r.example && r.syncPending !== false);
    if (pending.length) {
      const rows = [];
      for (const r of pending) rows.push(await recordToRow(r));
      const up = await fetch(`${SYNC.url}/rest/v1/${SYNC.table}`, {
        method: "POST",
        headers: syncHeaders({ Prefer: "resolution=merge-duplicates" }),
        body: JSON.stringify(rows),
      });
      if (!up.ok) throw new Error(`sync ${up.status}`);
      for (const r of pending) { r.syncPending = false; await dbPut(r); }
    }
    lastSyncAt = Date.now();
    localStorage.setItem("shelf-baixo-ultimo-sync", String(lastSyncAt));
    records = await dbAll();
    render();
    if (announce) toast("🔄 Sincronizado — todo mundo vê as mesmas posições");
  } catch {
    if (announce) toast("Sincronização indisponível agora — tenta de novo com internet");
  } finally {
    syncing = false;
  }
}

/* ---------- Rede / instalação ---------- */
function netStatus() {
  const b = $("netBadge");
  b.textContent = navigator.onLine ? "Online" : "Offline";
  b.classList.toggle("off", !navigator.onLine);
}
window.addEventListener("online", netStatus);
window.addEventListener("offline", netStatus);
function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}
function updateInstallUi() {
  const installed = isStandaloneApp();
  $("installBtn").style.display = !installed && installPrompt ? "block" : "none";
  const item = $("mInstall");
  if (item) item.textContent = installed ? "📲 App instalado" : "📲 Instalar app";
}
async function requestInstall() {
  if (isStandaloneApp()) {
    toast("📲 Shelf Baixo já está aberto como app instalado");
    return;
  }
  if (!installPrompt) {
    toast("O Chrome ainda não liberou a instalação — desligue “Site para computador”, atualize a página e use ⋮ do Chrome → Instalar e criar atalho → Instalar");
    return;
  }
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  updateInstallUi();
}
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  updateInstallUi();
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  updateInstallUi();
  toast("📲 Shelf Baixo instalado — abra pelo ícone para ativar os alertas");
});
$("installBtn").addEventListener("click", requestInstall);

/* ---------- Leitura de etiqueta (código de barras + OCR) ---------- */
/* A etiqueta traz material/lote/fabricação/vencimento/UD; a POSIÇÃO não vem
   nela (quando sai "FALTA END" é porque o palete foi gerado sem endereço) —
   a posição a pessoa digita, é onde o palete foi guardado.
   UD: BarcodeDetector nativo (QR/Code 128 contêm só o nº da UD, exato).
   Restante: Tesseract.js (português) carregado SOB DEMANDA do CDN na
   primeira leitura (~2,5 MB uma única vez; o service worker guarda em cache
   e depois funciona offline). Nada é salvo automaticamente. */
const OCR_CDN = "https://cdn.jsdelivr.net/npm";
const OCR_SCRIPT = `${OCR_CDN}/tesseract.js@5.1.1/dist/tesseract.min.js`;
let ocrWorkerPromise = null;
let ocrBusy = false;

function ocrStatus(html, warn) {
  const el = $("ocrStatus");
  el.innerHTML = html;
  el.className = "ocr-status show" + (warn ? " warn" : "");
}

function loadOcrEngine(onProgress) {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      if (!window.Tesseract) {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = OCR_SCRIPT;
          s.onload = resolve;
          s.onerror = () => reject(new Error("sem-rede"));
          document.head.appendChild(s);
        });
      }
      const worker = await window.Tesseract.createWorker("por", 1, {
        workerPath: `${OCR_CDN}/tesseract.js@5.1.1/dist/worker.min.js`,
        corePath: `${OCR_CDN}/tesseract.js-core@5.1.1`,
        langPath: `${OCR_CDN}/@tesseract.js-data/por/4.0.0_best_int`,
        gzip: true,
        logger: (m) => {
          if (m.status === "recognizing text" && onProgress) onProgress(Math.round(m.progress * 100));
        },
      });
      // Etiqueta é texto esparso em blocos: PSM 11 lê os campos muito melhor
      // que o modo página padrão (teste 27/12: só UD vinha, resto sumia).
      await worker.setParameters({ tessedit_pageseg_mode: "11" }).catch(() => {});
      return worker;
    })();
    ocrWorkerPromise.catch(() => { ocrWorkerPromise = null; });
  }
  return ocrWorkerPromise;
}

/* Foto → canvas girado + escala de cinza com contraste esticado (ajuda o OCR). */
function labelCanvas(bmp, rotationDeg, gray = true, crop = false) {
  const rot = ((rotationDeg % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = swap ? h : w;
  canvas.height = swap ? w : h;
  const ctx = canvas.getContext("2d");
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  if (crop) {
    // Recorte central: etiqueta maior no quadro, menos fundo da caixa.
    const cw = bmp.width * 0.84, ch = bmp.height * 0.84;
    ctx.drawImage(bmp, (bmp.width - cw) / 2, (bmp.height - ch) / 2, cw, ch, -w / 2, -h / 2, w, h);
  } else {
    ctx.drawImage(bmp, -w / 2, -h / 2, w, h);
  }
  if (!gray) return canvas;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < px.length; i += 4) {
    const g = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    px[i] = px[i + 1] = px[i + 2] = g;
    hist[g]++;
  }
  const total = canvas.width * canvas.height;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && acc < total * 0.01) acc += hist[lo++];
  acc = 0;
  while (hi > 0 && acc < total * 0.01) acc += hist[hi--];
  if (hi > lo) {
    const f = 255 / (hi - lo);
    for (let i = 0; i < px.length; i += 4) {
      const v = Math.max(0, Math.min(255, Math.round((px[i] - lo) * f)));
      px[i] = px[i + 1] = px[i + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/* UD exata pelo código de barras/QR (Chrome Android). */
async function detectUdFromBarcode(bmp) {
  if (!("BarcodeDetector" in window)) return "";
  try {
    const supported = await BarcodeDetector.getSupportedFormats();
    const formats = ["qr_code", "code_128"].filter((f) => supported.includes(f));
    if (!formats.length) return "";
    const detector = new BarcodeDetector({ formats });
    const sources = [bmp, labelCanvas(bmp, 90), labelCanvas(bmp, 270)];
    for (const src of sources) {
      const codes = await detector.detect(src).catch(() => []);
      for (const c of codes) {
        const digits = String(c.rawValue || "").replace(/\D/g, "");
        if (digits.length >= 8 && digits.length <= 14) return digits;
      }
    }
  } catch { /* sem suporte: o OCR tenta */ }
  return "";
}

/* ----- Parser do texto da etiqueta (tolerante a erros típicos de OCR) ----- */
function fixDigits(s) {
  return String(s || "")
    .replace(/[OoQqDd]/g, "0")
    .replace(/[lI|!]/g, "1")
    .replace(/[Ss]/g, "5")
    .replace(/[Bb]/g, "8")
    .replace(/[^0-9]/g, "");
}
function parseLabelText(text) {
  const flat = String(text || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase();
  const out = { material: "", materialCorrigido: false, lote: "", fabricacao: "", validade: "", ud: "", quantidade: "", caixas: "", faltaEnd: /FALTA|ALTA\s*END/.test(flat) };

  const mMat = flat.match(/MATERIAL[^0-9OIl|]{0,6}([0-9OIl|]{6,8})/);
  if (mMat) out.material = fixDigits(mMat[1]).slice(0, 7);
  if (out.material && !lookupMaterial(out.material)) {
    // Corrige 1 dígito errado se houver um único código do catálogo a 1 de distância.
    const near = Object.keys(catalog).filter((code) =>
      code.length === out.material.length &&
      [...code].filter((ch, i) => ch !== out.material[i]).length === 1);
    if (near.length === 1) { out.material = near[0]; out.materialCorrigido = true; }
  }
  if (!out.material) {
    const token = flat.match(/\b[12][0-9OIl|]{6}\b/g)?.map(fixDigits).find((c) => lookupMaterial(c));
    if (token) out.material = token;
  }

  const mLote = flat.match(/[LT]OTE[^0-9OIl|]{0,6}([0-9OIl|]{3,8})/);
  if (mLote) out.lote = fixDigits(mLote[1]);

  const dateAfter = (labelRe) => {
    const m = flat.match(new RegExp(labelRe + "[^0-9OIl|]{0,6}([0-9OIl|]{2})\\s*[.\\/-]\\s*([0-9OIl|]{2})\\s*[.\\/-]\\s*([0-9OIl|]{4})"));
    if (!m) return "";
    const d = fixDigits(m[1]), mo = fixDigits(m[2]), y = fixDigits(m[3]);
    if (Number(d) < 1 || Number(d) > 31 || Number(mo) < 1 || Number(mo) > 12) return "";
    return `${y}-${mo}-${d}`;
  };
  out.fabricacao = dateAfter("FABRICA\\w*") || dateAfter("FABRIC[\\s\\S]{0,24}?ACAO") || dateAfter("ACAO");
  out.validade = dateAfter("(?:VENCIMENTO|VALIDADE)") || dateAfter("VENC[\\s\\S]{0,24}?NTO") || dateAfter("NTO");

  const qtyAfter = (labelRe) => {
    const m = flat.match(new RegExp(labelRe + "[^0-9OIl|]{0,14}([0-9OIl|][0-9OIl|., ]*[0-9OIl|])"));
    if (!m) return "";
    return normalizeQty(m[1].replace(/\s/g, "").replace(/[OIl|]/g, (c) => ({ O: "0", I: "1", l: "1", "|": "1" }[c])).replace(/[.,]+$/, ""));
  };
  out.quantidade = qtyAfter("[QOC0I]?TDE\\s*UN(?:\\s*PALLE?T)?") || qtyAfter("UN\\s*PALLE?T");
  out.caixas = qtyAfter("[QOC0I]?TDE\\s*CX(?:\\s*PALLE?T)?") || qtyAfter("CX\\s*PALLE?T");

  if (!out.lote) {
    const token = flat.match(/\b0[0-9OIl|]{4}\b/g)?.map(fixDigits).find((c) => c.length === 5);
    if (token) out.lote = token;
  }
  if (!out.fabricacao || !out.validade) {
    const dates = [...flat.matchAll(/([0-9OIl|]{2})\s*[.\/-]\s*([0-9OIl|]{2})\s*[.\/-]\s*([0-9OIl|]{4})/g)]
      .map((m) => `${fixDigits(m[3])}-${fixDigits(m[2])}-${fixDigits(m[1])}`)
      .filter((d) => Number(d.slice(5, 7)) >= 1 && Number(d.slice(5, 7)) <= 12 && Number(d.slice(8)) >= 1 && Number(d.slice(8)) <= 31)
      .sort();
    if (dates.length >= 2) {
      if (!out.fabricacao) out.fabricacao = dates[0];
      if (!out.validade) out.validade = dates[dates.length - 1];
    } else if (dates.length === 1 && !out.validade && out.fabricacao && dates[0] !== out.fabricacao) {
      out.validade = dates[0];
    }
  }

  const mUd = flat.match(/\bUD\b[^0-9OIl|SB]{0,6}([0-9OIl|SB]{8,12})/);
  if (mUd) out.ud = fixDigits(mUd[1]);
  if (out.ud.length !== 10) {
    const token = flat.match(/\b[0-9OIl|SB]{10}\b/g)?.map(fixDigits).find((c) => c.length === 10 && c !== out.material);
    if (token) out.ud = token;
    else if (out.ud.length < 8 || out.ud.length > 12) out.ud = "";
  }
  return out;
}
function labelScore(p) {
  return [p.material, p.lote, p.fabricacao, p.validade, p.quantidade, p.caixas].filter(Boolean).length;
}

async function readLabel(file) {
  if (ocrBusy) return;
  ocrBusy = true;
  $("labelBtn").disabled = true;
  $("labelGalBtn").disabled = true;
  try {
    ocrStatus("📷 Lendo etiqueta…");
    const bmp = await createImageBitmap(file);

    const udBarcode = await detectUdFromBarcode(bmp);

    let worker;
    try {
      worker = await loadOcrEngine((pct) => ocrStatus(`📷 Lendo etiqueta… ${pct}%`));
    } catch {
      if (udBarcode) {
        applyLabelResult({ material: "", lote: "", fabricacao: "", validade: "", ud: udBarcode, quantidade: "", caixas: "", faltaEnd: false }, file, true);
      } else {
        ocrStatus("⚠️ A <b>primeira leitura precisa de internet</b> pra baixar o leitor de etiqueta (uma vez só, depois funciona offline). Conecte e tente de novo — ou preencha os campos na mão.", true);
      }
      return;
    }

    let best = null;
    const merge = (parsed) => {
      if (!best) { best = parsed; return; }
      // Junta os campos de todas as passagens: uma lê o material, outra as datas.
      for (const k of ["material", "lote", "fabricacao", "validade", "ud", "quantidade", "caixas"]) {
        if (!best[k] && parsed[k]) best[k] = parsed[k];
      }
      if (parsed.material && lookupMaterial(parsed.material) && !lookupMaterial(best.material)) best.material = parsed.material;
      if (parsed.lote && /^0+$/.test(best.lote.replace(/^0/, "")) && !/^0+$/.test(parsed.lote)) best.lote = parsed.lote;
      best.faltaEnd = best.faltaEnd || parsed.faltaEnd;
      best.materialCorrigido = best.materialCorrigido || parsed.materialCorrigido;
    };
    // Passagens: cinza PSM11 → cor PSM11 → cinza PSM6, nas 3 rotações,
    // parando assim que os 6 campos principais estiverem lidos.
    // Rápido primeiro: cor recortada lê a maioria. Passagens extras só se
    // faltar campo principal, e para assim que tiver 5 dos 6 campos.
    const passes = [
      { psm: "11", gray: false, crop: true },
      { psm: "11", gray: true, crop: true },
      { psm: "11", gray: false, crop: false },
    ];
    for (const pass of passes) {
      if (best && labelScore(best) >= 5) break;
      await worker.setParameters({ tessedit_pageseg_mode: pass.psm }).catch(() => {});
      for (const rot of [0, 90, 270]) {
        ocrStatus(rot === 0 ? "📷 Lendo etiqueta…" : "📷 Lendo etiqueta… (girando a foto)");
        const { data } = await worker.recognize(labelCanvas(bmp, rot, pass.gray, pass.crop));
        merge(parseLabelText(data.text));
        if (labelScore(best) >= 5) break;
      }
    }
    if (udBarcode) best.ud = udBarcode; // código de barras é exato, vence o OCR
    applyLabelResult(best, file, false);
  } catch {
    ocrStatus("⚠️ Não consegui ler essa foto. Tente de novo, mais de perto e com a etiqueta inteira no quadro — ou preencha na mão.", true);
  } finally {
    ocrBusy = false;
    $("labelBtn").disabled = false;
    $("labelGalBtn").disabled = false;
  }
}

async function applyLabelResult(p, file, onlyUd) {
  const found = [];
  if (p.material) { $("fMaterial").value = p.material; onMaterialInput(); found.push(`material <b>${esc(p.material)}</b>${p.materialCorrigido ? " (corrigido pelo catálogo)" : ""}`); }
  if (p.lote) { $("fLote").value = p.lote; found.push(`lote <b>${esc(p.lote)}</b>`); }
  if (p.fabricacao) { $("fFabricacao").value = p.fabricacao; found.push(`fab. <b>${fmtDate(p.fabricacao)}</b>`); }
  if (p.validade) { $("fValidade").value = p.validade; found.push(`venc. <b>${fmtDate(p.validade)}</b>`); }
  if (p.ud) { $("fUd").value = p.ud; found.push(`UD <b>${esc(p.ud)}</b>`); }
  if (p.quantidade) { $("fQuantidade").value = p.quantidade; found.push(`qtd <b>${esc(p.quantidade)}</b>`); }
  if (p.caixas) { $("fCaixas").value = p.caixas; found.push(`cx <b>${esc(p.caixas)}</b>`); }
  maybeAutoShelf();
  await addPhotos([file], true); // a foto da etiqueta fica anexada à posição

  if (!found.length) {
    ocrStatus("⚠️ Não reconheci os dados nessa foto. Tente de novo, mais de perto, com a etiqueta inteira e sem reflexo — ou preencha os campos na mão. A foto ficou anexada.", true);
    return;
  }
  const faltaPosicao = !$("fPosicao").value.trim();
  let msg = `✅ Etiqueta lida: ${found.join(" · ")}. Confira os campos antes de salvar. Foto anexada à posição.`;
  if (onlyUd) msg += " (Só a UD por enquanto: a primeira leitura completa precisa de internet pra baixar o leitor.)";
  if (faltaPosicao) {
    msg += p.faltaEnd
      ? "<br>⚠️ <b>Etiqueta sem endereço (FALTA END)</b> — agora <b>digite a posição</b> onde o palete foi guardado."
      : "<br>👉 Agora <b>digite a posição</b> onde o palete foi guardado.";
  }
  ocrStatus(msg, faltaPosicao && p.faltaEnd);
  toast("✅ Etiqueta lida — confira e salve");
  if (faltaPosicao) {
    const pos = $("fPosicao");
    pos.classList.add("flash");
    pos.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => pos.focus(), 350);
    pos.addEventListener("input", () => pos.classList.remove("flash"), { once: true });
  }
}

/* ---------- Eventos ---------- */
$("addBtn").addEventListener("click", () => openForm(null));
$("cancelBtn").addEventListener("click", closeForm);
$("saveBtn").addEventListener("click", saveForm);
$("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) closeForm(); });
$("delBtn").addEventListener("click", async () => {
  const r = records.find((x) => x.id === editingId);
  if (!r || !confirm(`Excluir a posição ${r.posicao}? Ela sai pra todo mundo que usa o app.`)) return;
  await dbPut({ ...r, photos: [], deleted: true, syncPending: true, updatedAt: Date.now() });
  closeForm();
  await reload();
  toast("🗑️ Posição excluída");
  syncNow(false);
});
$("dupBtn").addEventListener("click", async () => {
  const r = records.find((x) => x.id === editingId);
  if (!r) return;
  await dbPut({ ...r, id: uid(), example: false, createdAt: Date.now(), updatedAt: Date.now() });
  closeForm();
  await reload();
  toast("⧉ Posição duplicada — edite a cópia");
});
$("fMaterial").addEventListener("input", onMaterialInput);
$("fMaterial").addEventListener("change", onMaterialInput);
$("fShelfRange").addEventListener("input", (e) => { shelfManual = true; setShelf(e.target.value); });
$("fShelf").addEventListener("input", (e) => { shelfManual = true; setShelf(e.target.value); });
$("fFabricacao").addEventListener("change", maybeAutoShelf);
$("fValidade").addEventListener("change", maybeAutoShelf);
/* Ajuste rápido da quantidade conferida no físico (botões −/+). */
function stepQty(id, delta) {
  const el = $(id);
  const parsed = parseQtyBR(el.value) || { value: 0, decimals: 0 };
  el.value = formatQtyBR(Math.max(0, parsed.value + delta), parsed.decimals);
}
$("qMinus").addEventListener("click", () => stepQty("fQuantidade", -1));
$("qPlus").addEventListener("click", () => stepQty("fQuantidade", 1));
$("cxMinus").addEventListener("click", () => stepQty("fCaixas", -1));
$("cxPlus").addEventListener("click", () => stepQty("fCaixas", 1));
for (const id of ["fQuantidade", "fCaixas"]) $(id).addEventListener("blur", (e) => { e.target.value = normalizeQty(e.target.value); });
$("labelBtn").addEventListener("click", () => $("labelCamInput").click());
$("labelGalBtn").addEventListener("click", () => $("labelGalInput").click());
$("labelCamInput").addEventListener("change", (e) => { if (e.target.files[0]) readLabel(e.target.files[0]); e.target.value = ""; });
$("labelGalInput").addEventListener("change", (e) => { if (e.target.files[0]) readLabel(e.target.files[0]); e.target.value = ""; });
$("camBtn").addEventListener("click", () => $("camInput").click());
$("galBtn").addEventListener("click", () => $("galInput").click());
$("camInput").addEventListener("change", (e) => { addPhotos(e.target.files); e.target.value = ""; });
$("galInput").addEventListener("change", (e) => { addPhotos(e.target.files); e.target.value = ""; });
$("viewerClose").addEventListener("click", () => $("viewer").classList.remove("open"));
$("viewer").addEventListener("click", (e) => { if (e.target === $("viewer")) $("viewer").classList.remove("open"); });
$("search").addEventListener("input", render);
$("sort").addEventListener("change", render);
$("chips").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
  chip.classList.add("on");
  filter = chip.dataset.f;
  render();
});
$("menuBtn").addEventListener("click", (e) => { e.stopPropagation(); $("menu").classList.toggle("open"); });
document.addEventListener("click", (e) => { if (!e.target.closest("#menu")) $("menu").classList.remove("open"); });
const menuAction = (fn) => () => { $("menu").classList.remove("open"); fn(); };
$("mCsv").addEventListener("click", menuAction(exportCsv));
$("mPrint").addEventListener("click", menuAction(openReport));
$("reportClose").addEventListener("click", () => $("reportSheet").classList.remove("open"));
$("reportPrint").addEventListener("click", printReport);
$("mBackup").addEventListener("click", menuAction(exportBackup));
$("mRestore").addEventListener("click", menuAction(() => $("restoreInput").click()));
$("mSync").addEventListener("click", menuAction(() => syncNow(true)));
$("mUser").addEventListener("click", menuAction(setAppUser));
$("mCatalog").addEventListener("click", menuAction(() => $("catalogInput").click()));
$("catalogInput").addEventListener("change", (e) => { if (e.target.files[0]) importCatalog(e.target.files[0]); e.target.value = ""; });
$("mAlerts").addEventListener("click", menuAction(enableAlerts));
$("mInstall").addEventListener("click", menuAction(requestInstall));
$("mExample").addEventListener("click", menuAction(addExample));
$("restoreInput").addEventListener("change", (e) => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ""; });

/* ---------- Início ---------- */
(async function init() {
  netStatus();
  updateInstallUi();
  try {
    db = await openDb();
    records = await dbAll();
  } catch {
    useLocal = true;
    try { records = await dbAll(); } catch { records = []; }
  }
  if (!records.length && !localStorage.getItem("shelf-baixo-iniciado")) {
    localStorage.setItem("shelf-baixo-iniciado", "1");
    await addExample();
  } else {
    render();
  }
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("sw.js"); } catch { /* segue sem cache */ }
  }
  watchAlertPermission();
  await checkShelfAlerts(true);
  syncNow(false);
  setInterval(() => checkShelfAlerts(false), 30 * 60 * 1000);
  setInterval(() => syncNow(false), 5 * 60 * 1000);
  window.addEventListener("online", () => syncNow(false));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (alertPermissionState() === "granted" && alertHelpRequested()) finishEnableAlerts(true);
    else checkShelfAlerts(false);
    syncNow(false);
  });
})();
