// src/services/tariffAnalysis.calculator.js
// Cálculos del Análisis Tarifario a partir de los datos transcritos del recibo.
// Sigue la estructura del "Reporte Ejecutivo de Optimización Tarifaria" de GESENER:
//  1. Diagnóstico (estructura del recibo, costo medio, factor de carga)
//  2. Cambio de opción tarifaria (BT3/BT4/BT5B/MT) + simulación BT5B
//  3. Potencia contratada y explicación de la potencia de distribución facturada
//  4. Energía reactiva
//  5. Resumen económico y hoja de ruta
// Todo es determinista: la IA no hace ninguna cuenta.

// Tipos de concepto que la IA asigna a cada fila del detalle de importes
export const TIPOS_CONCEPTO = [
  "cargo_fijo",
  "mantenimiento_conexion",
  "alumbrado_publico",
  "energia_hp",
  "energia_fp",
  "energia_activa", // tarifas con un solo bloque de energía (BT4, BT5B...)
  "potencia_generacion",
  "potencia_distribucion",
  "energia_reactiva",
  "igv",
  "electrificacion_rural",
  "redondeo",
  "otro",
];

// ── Parámetros (se pueden ajustar por variables de entorno) ──
export const TARIFF_CONFIG = {
  // Precio unitario referencial BT5B (S/ por kWh, sin IGV). Pliego Luz del Sur > 140 kWh.
  bt5bPrecioKwh: Number(process.env.TARIFA_BT5B_PRECIO_KWH) || 0.72,
  // Límite de potencia para BT5B (contratada y demanda máxima)
  bt5bLimiteKw: Number(process.env.TARIFA_BT5B_LIMITE_KW) || 20,
  // Exceso sobre el límite que se considera controlable con escalonamiento / relé de demanda
  bt5bToleranciaKw: Number(process.env.TARIFA_BT5B_TOLERANCIA_KW) || 5,
  igv: 0.18,
  // Energía reactiva libre de pago: 30 % de la energía activa
  reactivaLibre: 0.3,
  // Umbrales a partir de los que se justifica Media Tensión
  mtMinKw: 80,
  mtMinKwh: 15000,
  mtCapexReferencial: 50000,
  // Factor de carga a partir del cual BT3 es adecuada
  bt3FactorCargaMin: 0.4,
};

const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Set", "Oct", "Nov", "Dic"];
const MESES_LARGO = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre",
];
const ETIQUETA_A_MES = {
  ene: 0, en: 0, jan: 0, feb: 1, fe: 1, mar: 2, mr: 2, abr: 3, ab: 3, apr: 3,
  may: 4, my: 4, jun: 5, jn: 5, jul: 6, jl: 6, ago: 7, ag: 7, aug: 7,
  set: 8, sep: 8, se: 8, oct: 9, oc: 9, nov: 10, nv: 10, no: 10, dic: 11, di: 11, dec: 11,
  enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5, julio: 6, agosto: 7,
  setiembre: 8, septiembre: 8, octubre: 9, noviembre: 10, diciembre: 11,
};

const normTxt = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const mesDeEtiqueta = (s) => {
  const k = normTxt(s).replace(/[^a-z]/g, "");
  return Object.prototype.hasOwnProperty.call(ETIQUETA_A_MES, k) ? ETIQUETA_A_MES[k] : null;
};

// Número o null (acepta "1,234.50", "S/ 87.41", "**3,205.33")
const num = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "string") v = v.replace(/[^\d.\-]/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const pos = (v) => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
export const round2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const fmtSol = (n) =>
  `S/ ${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round4 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10000) / 10000);
const sum = (arr) => arr.reduce((a, b) => a + (b || 0), 0);

const parseDMY = (s) => {
  const m = String(s || "").match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return Number.isNaN(d.getTime()) ? null : d;
};

// "Set-26" | "Setiembre 2026" | "09/2026" -> { mes: 8, anio: 2026 }
const parseMesAnio = (s) => {
  const txt = String(s || "").trim();
  if (!txt) return null;
  const num1 = txt.match(/^(\d{1,2})[/-](\d{2,4})$/);
  if (num1) {
    const mes = +num1[1] - 1;
    let anio = +num1[2];
    if (anio < 100) anio += 2000;
    return mes >= 0 && mes < 12 ? { mes, anio } : null;
  }
  const m = normTxt(txt).match(/([a-z]+)[^a-z0-9]*(\d{2,4})/);
  if (!m) return null;
  const mes = mesDeEtiqueta(m[1]);
  let anio = +m[2];
  if (anio < 100) anio += 2000;
  return mes == null ? null : { mes, anio };
};

const etiquetaMes = ({ mes, anio }) => `${MESES[mes]}-${String(anio).slice(-2)}`;
const nombreMes = ({ mes, anio }) => `${MESES_LARGO[mes]} ${anio}`;

// Clasificación de respaldo si la IA no puso un tipo válido
const tipoPorDescripcion = (desc) => {
  const d = normTxt(desc);
  if (/i\.?\s*g\.?\s*v/.test(d)) return "igv";
  if (/electrificacion|rural|28749/.test(d)) return "electrificacion_rural";
  if (/redondeo/.test(d)) return "redondeo";
  if (/cargo fijo/.test(d)) return "cargo_fijo";
  if (/mantenimiento|reposicion/.test(d)) return "mantenimiento_conexion";
  if (/alumbrado/.test(d)) return "alumbrado_publico";
  if (/reactiva/.test(d)) return "energia_reactiva";
  if (/potencia/.test(d) && /distribucion|redes/.test(d)) return "potencia_distribucion";
  if (/potencia/.test(d) && /generacion/.test(d)) return "potencia_generacion";
  if (/energia|consumo/.test(d)) {
    if (/fuera/.test(d)) return "energia_fp";
    if (/punta|\bhp\b/.test(d)) return "energia_hp";
    return "energia_activa";
  }
  return "otro";
};

// ─────────────────────────────────────────────
// 1) Normalización de lo que devolvió la IA
// ─────────────────────────────────────────────
export const normalizeReceipt = (raw = {}) => {
  const conceptos = (Array.isArray(raw.conceptos) ? raw.conceptos : [])
    .map((c) => {
      const tipoIA = TIPOS_CONCEPTO.includes(c?.tipo) ? c.tipo : null;
      const tipoTxt = tipoPorDescripcion(c?.descripcion);
      return {
        descripcion: String(c?.descripcion || "").trim(),
        // Si la IA dijo "otro" pero la descripción es claramente otra cosa, manda la descripción
        tipo: tipoIA && tipoIA !== "otro" ? tipoIA : tipoTxt,
        cantidad: num(c?.cantidad),
        unidad: c?.unidad || null,
        precioUnitario: num(c?.precioUnitario),
        importe: num(c?.importe),
      };
    })
    .filter((c) => c.descripcion || c.importe != null);

  const historialRaw = (Array.isArray(raw.historial) ? raw.historial : []).map((h) => ({
    etiqueta: String(h?.mes || "").trim(),
    kwhFP: pos(h?.kwhFP),
    kwhHP: pos(h?.kwhHP),
    maxKw: pos(h?.maxKw),
  }));

  return {
    razonSocial: raw.razonSocial || null,
    ruc: raw.ruc ? String(raw.ruc).replace(/\D/g, "") || null : null,
    direccion: raw.direccion || null,
    suministro: raw.suministro ? String(raw.suministro).trim() : null,
    distribuidora: raw.distribuidora || null,
    tarifa: raw.tarifa ? String(raw.tarifa).toUpperCase().replace(/\s+/g, "") : null,
    tension: raw.tension || null,
    potenciaContratadaKw: pos(raw.potenciaContratadaKw),
    modalidadPotencia: raw.modalidadPotencia || null,
    mesFacturado: raw.mesFacturado || null,
    fechaLecturaAnterior: raw.fechaLecturaAnterior || null,
    fechaLecturaActual: raw.fechaLecturaActual || null,
    fechaEmision: raw.fechaEmision || null,
    fechaVencimiento: raw.fechaVencimiento || null,
    conceptos,
    subtotalMes: num(raw.subtotalMes),
    totalMes: num(raw.totalMes),
    totalPagar: num(raw.totalPagar),
    deudaAnterior: num(raw.deudaAnterior),
    reactivaInductivaKvarh: pos(raw.reactivaInductivaKvarh),
    reactivaCapacitivaKvarh: pos(raw.reactivaCapacitivaKvarh),
    historialRaw,
  };
};

// Pone mes y año reales a cada columna del historial (la última columna = mes facturado)
const etiquetarHistorial = (historialRaw, ancla) => {
  if (!historialRaw.length) return [];
  const n = historialRaw.length;
  const meses = historialRaw.map((h) => mesDeEtiqueta(h.etiqueta));
  const abreviaturasOk = meses.every((m) => m != null);

  const out = new Array(n);
  if (abreviaturasOk && ancla) {
    // Recorre de derecha a izquierda; cuando el mes "sube" se pasa al año anterior
    let anio = meses[n - 1] <= ancla.mes ? ancla.anio : ancla.anio - 1;
    for (let i = n - 1; i >= 0; i--) {
      if (i < n - 1 && meses[i] >= meses[i + 1]) anio -= 1;
      out[i] = { mes: meses[i], anio };
    }
  } else if (ancla) {
    // Sin abreviaturas legibles: se asume que son meses consecutivos que terminan en el mes facturado
    for (let i = n - 1, k = 0; i >= 0; i--, k++) {
      const total = ancla.anio * 12 + ancla.mes - k;
      out[i] = { mes: ((total % 12) + 12) % 12, anio: Math.floor(total / 12) };
    }
  }

  return historialRaw.map((h, i) => {
    const kwhTotal = h.kwhFP != null || h.kwhHP != null ? (h.kwhFP || 0) + (h.kwhHP || 0) : null;
    return {
      mes: out[i] ? etiquetaMes(out[i]) : h.etiqueta || `M${i + 1}`,
      kwhFP: h.kwhFP,
      kwhHP: h.kwhHP,
      kwhTotal,
      maxKw: h.maxKw,
    };
  });
};

// ─────────────────────────────────────────────
// 2) Análisis
// ─────────────────────────────────────────────
export const computeTariffAnalysis = (raw, opts = {}) => {
  const cfg = { ...TARIFF_CONFIG, ...(opts.config || {}) };
  const r = normalizeReceipt(raw);
  const advertencias = [];

  const deTipo = (t) => r.conceptos.filter((c) => c.tipo === t);
  const importe = (t) => round2(sum(deTipo(t).map((c) => c.importe)));
  const cantidad = (t) => {
    const c = deTipo(t).find((x) => x.cantidad != null);
    return c ? c.cantidad : null;
  };
  const precio = (t) => {
    const c = deTipo(t).find((x) => x.precioUnitario != null);
    return c ? c.precioUnitario : null;
  };

  // ── Periodo ──
  const lectura = parseDMY(r.fechaLecturaActual);
  const ancla =
    parseMesAnio(r.mesFacturado) ||
    (lectura ? { mes: lectura.getUTCMonth(), anio: lectura.getUTCFullYear() } : null);
  const historial = etiquetarHistorial(r.historialRaw, ancla);
  const periodoTexto = ancla ? nombreMes(ancla) : r.mesFacturado || "Mes facturado";
  const periodoCorto = ancla ? etiquetaMes(ancla) : r.mesFacturado || "Mes";

  let dias = null;
  const lAnt = parseDMY(r.fechaLecturaAnterior);
  if (lectura && lAnt) {
    const d = Math.round(Math.abs(lectura - lAnt) / 86400000);
    if (d >= 20 && d <= 40) dias = d;
  }
  if (!dias) dias = 30;
  const horas = dias * 24;

  // ── Energía ──
  const kwhHP = cantidad("energia_hp");
  const kwhFP = cantidad("energia_fp");
  const kwhUnico = cantidad("energia_activa");
  let kwhTotal =
    kwhHP != null || kwhFP != null ? (kwhHP || 0) + (kwhFP || 0) : kwhUnico;
  const ultimoHist = historial[historial.length - 1];
  if (kwhTotal == null && ultimoHist?.kwhTotal) {
    kwhTotal = ultimoHist.kwhTotal;
    advertencias.push("El consumo del mes se tomó del historial porque no se leyó en el detalle de importes.");
  }
  if (!kwhTotal) {
    const e = new Error("No se pudo leer el consumo de energía (kWh) del recibo. Sube una foto más nítida o el PDF.");
    e.status = 422;
    throw e;
  }

  // ── Importes por grupo ──
  const imp = {
    cargoFijo: importe("cargo_fijo"),
    mantenimiento: importe("mantenimiento_conexion"),
    alumbrado: importe("alumbrado_publico"),
    energiaHP: importe("energia_hp"),
    energiaFP: importe("energia_fp"),
    energiaUnica: importe("energia_activa"),
    potenciaGeneracion: importe("potencia_generacion"),
    potenciaDistribucion: importe("potencia_distribucion"),
    reactiva: importe("energia_reactiva"),
    otros: importe("otro"),
    igv: importe("igv"),
    electrificacionRural: importe("electrificacion_rural"),
    redondeo: importe("redondeo"),
  };
  const fijos = round2(imp.cargoFijo + imp.mantenimiento + imp.alumbrado);
  const energia = round2(imp.energiaHP + imp.energiaFP + imp.energiaUnica);
  const potencia = round2(imp.potenciaGeneracion + imp.potenciaDistribucion);
  const subtotalAfecto = round2(fijos + energia + potencia + imp.reactiva + imp.otros);
  const igv = imp.igv || round2(subtotalAfecto * cfg.igv);
  const totalMes = round2(subtotalAfecto + igv + imp.electrificacionRural + imp.redondeo);

  if (r.subtotalMes && Math.abs(r.subtotalMes - subtotalAfecto) > Math.max(1, r.subtotalMes * 0.01)) {
    advertencias.push(
      `La suma de los conceptos leídos (S/ ${subtotalAfecto.toFixed(2)}) no coincide con el subtotal del recibo (S/ ${r.subtotalMes.toFixed(2)}). Revisa que la foto muestre toda la tabla de importes.`
    );
  }
  if (r.totalPagar && Math.abs(r.totalPagar - totalMes) > Math.max(1, r.totalPagar * 0.01)) {
    advertencias.push(
      `El total a pagar del recibo (S/ ${r.totalPagar.toFixed(2)}) difiere del total del mes calculado (S/ ${totalMes.toFixed(2)}); puede incluir deuda anterior u otros cargos.`
    );
  }

  const pct = (v) => (totalMes ? round4(v / totalMes) : null);
  const costoMedio = round4(totalMes / kwhTotal);

  // Tabla 1: estructura del recibo
  const estructura = [
    { concepto: "Potencia Distribución", grupo: "potencia", cantidad: cantidad("potencia_distribucion"), unidad: "kW", importe: imp.potenciaDistribucion },
    { concepto: "Potencia Generación", grupo: "potencia", cantidad: cantidad("potencia_generacion"), unidad: "kW", importe: imp.potenciaGeneracion },
    { concepto: "Energía Activa Fuera de Punta (FP)", grupo: "energia", cantidad: kwhFP, unidad: "kWh", importe: imp.energiaFP },
    { concepto: "Energía Activa Hora Punta (HP)", grupo: "energia", cantidad: kwhHP, unidad: "kWh", importe: imp.energiaHP },
    { concepto: "Energía Activa", grupo: "energia", cantidad: kwhUnico, unidad: "kWh", importe: imp.energiaUnica },
    { concepto: "Energía Reactiva Inductiva", grupo: "reactiva", cantidad: cantidad("energia_reactiva"), unidad: "kVARh", importe: imp.reactiva },
    { concepto: "Cargo Fijo, Mant. Conexión y Alumbrado Público", grupo: "fijos", cantidad: null, unidad: null, importe: fijos },
    { concepto: "Otros cargos", grupo: "otros", cantidad: null, unidad: null, importe: imp.otros },
    { concepto: "Impuestos y Leyes (IGV 18% + Elec. Rural)", grupo: "impuestos", cantidad: null, unidad: null, importe: round2(igv + imp.electrificacionRural) },
    { concepto: "Redondeo", grupo: "otros", cantidad: null, unidad: null, importe: imp.redondeo },
  ]
    .filter((f) => f.importe)
    .map((f) => ({ ...f, porcentaje: pct(f.importe) }));

  const subtotales = {
    potencia: { importe: potencia, porcentaje: pct(potencia), porcentajeAntesIgv: subtotalAfecto ? round4(potencia / subtotalAfecto) : null },
    energia: { importe: energia, kwh: kwhTotal, porcentaje: pct(energia) },
  };

  // ── Demanda ──
  const maxKwMes =
    ultimoHist?.maxKw || cantidad("potencia_generacion") || null;
  const factorCarga = maxKwMes ? round4(kwhTotal / (maxKwMes * horas)) : null;

  const tarifa = r.tarifa || "";
  const esBT5 = /^BT5/.test(tarifa);
  const esMT = /^MT/.test(tarifa);
  const tienePotencia = potencia > 0;

  const ult12 = historial.slice(-12).filter((h) => h.maxKw != null);
  const maxHist = ult12.length
    ? ult12.reduce((a, b) => (b.maxKw > a.maxKw ? b : a))
    : maxKwMes
      ? { mes: periodoCorto, maxKw: maxKwMes }
      : null;
  const minHist = ult12.length ? ult12.reduce((a, b) => (b.maxKw < a.maxKw ? b : a)) : null;
  const mesesBajoLimite = ult12.filter((h) => h.maxKw <= cfg.bt5bLimiteKw);
  const mesesSobreLimite = ult12.filter((h) => h.maxKw > cfg.bt5bLimiteKw);

  // ── 3.1 Potencia de distribución: promedio de las 2 mayores demandas de los últimos 6 meses ──
  let potenciaDistribucion = null;
  const ult6 = historial.slice(-6).filter((h) => h.maxKw != null);
  const kwDistFacturado = cantidad("potencia_distribucion");
  if (ult6.length >= 2) {
    const top2 = [...ult6].sort((a, b) => b.maxKw - a.maxKw).slice(0, 2);
    const calculado = round2((top2[0].maxKw + top2[1].maxKw) / 2);
    potenciaDistribucion = {
      ultimosSeisMeses: ult6.map((h) => ({ mes: h.mes, maxKw: h.maxKw })),
      picos: top2.map((h) => ({ mes: h.mes, maxKw: h.maxKw })),
      calculadoKw: calculado,
      calculadoExacto: round4((top2[0].maxKw + top2[1].maxKw) / 2),
      facturadoKw: kwDistFacturado,
      coincide: kwDistFacturado != null ? Math.abs(kwDistFacturado - calculado) <= 0.05 : null,
      demandaMesKw: maxKwMes,
    };
  }

  // ── 2. Elegibilidad BT5B ──
  let estadoBT5B;
  if (esBT5) estadoBT5B = "ya_en_bt5";
  else if (esMT) estadoBT5B = "media_tension";
  else if (!maxHist) estadoBT5B = "sin_datos";
  else if (maxHist.maxKw <= cfg.bt5bLimiteKw) estadoBT5B = "elegible";
  else if (maxHist.maxKw - cfg.bt5bLimiteKw <= cfg.bt5bToleranciaKw) estadoBT5B = "elegible_con_control";
  else estadoBT5B = "no_elegible";

  // ── Simulación BT5B ──
  const energiaBT5B = round2(kwhTotal * cfg.bt5bPrecioKwh);
  const subtotalBT5B = round2(fijos + imp.otros + energiaBT5B);
  const igvBT5B = round2(subtotalBT5B * cfg.igv);
  const totalBT5B = round2(subtotalBT5B + igvBT5B + imp.electrificacionRural);
  const ahorroMensual = round2(totalMes - totalBT5B);
  const simulacion = {
    precioKwh: cfg.bt5bPrecioKwh,
    filas: [
      { concepto: "Cargo Fijo + Mant. Conexión + Alumbrado", actual: fijos, propuesta: fijos },
      { concepto: `Energía Activa (${kwhTotal.toLocaleString("en-US", { minimumFractionDigits: 2 })} kWh)`, actual: energia, propuesta: energiaBT5B },
      { concepto: "Potencia Generación + Distribución", actual: potencia, propuesta: 0 },
      { concepto: "Energía Reactiva Inductiva", actual: imp.reactiva, propuesta: 0 },
      ...(imp.otros ? [{ concepto: "Otros cargos", actual: imp.otros, propuesta: imp.otros }] : []),
      { concepto: "Subtotal Afecto a IGV", actual: subtotalAfecto, propuesta: subtotalBT5B, destacado: true },
      { concepto: "IGV (18%)", actual: igv, propuesta: igvBT5B },
      { concepto: "Electrificación Rural (Ley N° 28749)", actual: imp.electrificacionRural, propuesta: imp.electrificacionRural },
      ...(imp.redondeo ? [{ concepto: "Redondeo", actual: imp.redondeo, propuesta: 0 }] : []),
      { concepto: "TOTAL ESTIMADO A PAGAR", actual: totalMes, propuesta: totalBT5B, total: true },
    ].map((f) => ({ ...f, variacion: round2(f.propuesta - f.actual) })),
    totalActual: totalMes,
    totalPropuesta: totalBT5B,
    ahorroMensual,
    ahorroAnual: round2(ahorroMensual * 12),
    reduccion: totalMes ? round4(ahorroMensual / totalMes) : null,
    costoMedioActual: costoMedio,
    costoMedioPropuesta: round4(totalBT5B / kwhTotal),
    facturacionAnualActual: round2(totalMes * 12),
    facturacionAnualPropuesta: round2(totalBT5B * 12),
  };

  const conviene = ["elegible", "elegible_con_control"].includes(estadoBT5B) && ahorroMensual > 0;
  const eligible = conviene;

  // ── Alternativas tarifarias (sección 2) ──
  const fcTxt = factorCarga != null ? `${(factorCarga * 100).toFixed(1)}%` : "s/d";
  const alternativas = [];
  if (!esBT5) {
    alternativas.push({
      tarifa: tarifa || "Actual",
      estado: "actual",
      titulo: `Tarifa ${tarifa || "actual"} (Situación actual${conviene ? " – No óptima" : ""})`,
      detalle: tienePotencia
        ? `Diseñada para industrias con alto factor de carga (> ${cfg.bt3FactorCargaMin * 100}%) y operación continua. Con un factor de carga de ${fcTxt}, el cobro fijo por potencia (${fmtSol(potencia)}) eleva el costo medio a S/ ${costoMedio.toFixed(2)}/kWh.`
        : `Opción tarifaria vigente del suministro.`,
    });
  }
  if (tienePotencia && !/^BT4/.test(tarifa)) {
    const pg = precio("potencia_generacion");
    const pd = precio("potencia_distribucion");
    alternativas.push({
      tarifa: "BT4",
      estado: "descartada",
      titulo: "Tarifa BT4 (Descartada)",
      detalle: `Simplifica la energía activa a un solo bloque horario, pero mantiene los cargos por Potencia de Generación${pg ? ` (S/ ${pg.toFixed(2)}/kW)` : ""} y Distribución${pd ? ` (S/ ${pd.toFixed(2)}/kW)` : ""}. La factura se mantendría alrededor de S/ ${Math.round(totalMes).toLocaleString("en-US")}/mes sin generar ahorros relevantes.`,
    });
  }
  const mtJustificada = (maxHist?.maxKw || 0) >= cfg.mtMinKw && kwhTotal >= cfg.mtMinKwh;
  if (!esMT) {
    alternativas.push({
      tarifa: "MT3/MT4",
      estado: mtJustificada ? "evaluar" : "descartada",
      titulo: `Tarifas MT3 / MT4 en Media Tensión (${mtJustificada ? "Evaluar" : "Descartadas"})`,
      detalle: `Exigen una inversión superior a S/ ${cfg.mtCapexReferencial.toLocaleString("en-US")} en subestación particular (transformador, celdas, protecciones y mantenimiento anual). Solo son rentables para demandas mayores a ${cfg.mtMinKw}–100 kW y consumos superiores a ${cfg.mtMinKwh.toLocaleString("en-US")} kWh/mes${mtJustificada ? "; este suministro se acerca a esos valores y conviene un estudio específico." : `; este suministro registra ${maxHist ? maxHist.maxKw.toFixed(2) : "s/d"} kW y ${kwhTotal.toLocaleString("en-US")} kWh/mes.`}`,
    });
  }
  if (!esBT5) {
    const estadoTxt = {
      elegible: "Opción Ganadora – Recomendada",
      elegible_con_control: "Opción Ganadora – Recomendada con control de demanda",
      no_elegible: "No aplicable",
      sin_datos: "Por confirmar",
      media_tension: "No aplicable desde Media Tensión",
    }[estadoBT5B];
    alternativas.push({
      tarifa: "BT5B",
      estado: conviene ? "recomendada" : estadoBT5B === "sin_datos" ? "evaluar" : "descartada",
      titulo: `Tarifa BT5B (${ahorroMensual <= 0 && estadoBT5B.startsWith("elegible") ? "Sin ahorro con el precio referencial" : estadoTxt})`,
      detalle: `Tarifa de energía simple que elimina los cargos por Potencia de Generación, Potencia de Distribución y Energía Reactiva; todo el consumo se liquida con un único precio por kWh. Requiere que la potencia contratada y la demanda máxima no excedan los ${cfg.bt5bLimiteKw} kW.`,
    });
  }

  // ── 3.2 Potencia contratada ──
  const contratada = r.potenciaContratadaKw;
  const potenciaAlternativaKw = maxHist ? Math.ceil((maxHist.maxKw * 1.1) / 5) * 5 : null;
  const potenciaContratada = {
    actualKw: contratada,
    maxHistoricaKw: maxHist?.maxKw ?? null,
    mesMaxHistorica: maxHist?.mes ?? null,
    sobredimension: contratada && maxHist?.maxKw ? round4((contratada - maxHist.maxKw) / maxHist.maxKw) : null,
    recomendadaBT5BKw: cfg.bt5bLimiteKw,
    alternativaKw: potenciaAlternativaKw,
    escenarios: [],
  };
  if (conviene) {
    potenciaContratada.escenarios.push({
      id: "A",
      titulo: "Escenario A – Migración a BT5B (Recomendado)",
      detalle: `Reducir la potencia contratada a ${cfg.bt5bLimiteKw.toFixed(2)} kW. Es el requisito habilitador ante ${r.distribuidora || "la distribuidora"} para acceder a la tarifa BT5B y materializar el ahorro del ${(simulacion.reduccion * 100).toFixed(1)}% mensual.`,
    });
  }
  if (!esBT5 && potenciaAlternativaKw && (!contratada || potenciaAlternativaKw < contratada)) {
    potenciaContratada.escenarios.push({
      id: conviene ? "B" : "A",
      titulo: `Escenario ${conviene ? "B" : "A"} – Permanencia en ${tarifa || "la tarifa actual"}${conviene ? " (solo si existe expansión inmediata)" : ""}`,
      detalle: `${conviene ? `Si se planea incorporar maquinaria que supere los ${cfg.bt5bLimiteKw} kW sostenidos, se` : "Se"} recomienda reducir la potencia contratada a ${potenciaAlternativaKw.toFixed(2)} kW. Alinea el contrato a la realidad operativa (demanda máxima ${maxHist.maxKw.toFixed(2)} kW) y optimiza los costos de mantenimiento de conexión.`,
    });
  }

  // ── 4. Energía reactiva ──
  const kvarhFacturado = cantidad("energia_reactiva");
  const kvarhLibre = round2(kwhTotal * cfg.reactivaLibre);
  const kvarhInductiva =
    r.reactivaInductivaKvarh ?? (kvarhFacturado != null ? round2(kvarhFacturado + kvarhLibre) : null);
  const precioReactiva =
    precio("energia_reactiva") ?? (kvarhFacturado && imp.reactiva ? round4(imp.reactiva / kvarhFacturado) : null);
  const reactiva = {
    inductivaKvarh: kvarhInductiva,
    capacitivaKvarh: r.reactivaCapacitivaKvarh,
    libreKvarh: kvarhLibre,
    excesoKvarh: kvarhInductiva != null ? round2(Math.max(0, kvarhInductiva - kvarhLibre)) : kvarhFacturado,
    facturadoKvarh: kvarhFacturado,
    precioKvarh: precioReactiva,
    importe: imp.reactiva,
    importeConIgv: round2(imp.reactiva * (1 + cfg.igv)),
    porcentajeLibre: cfg.reactivaLibre,
    factorPotencia:
      kvarhInductiva != null ? round4(kwhTotal / Math.sqrt(kwhTotal ** 2 + kvarhInductiva ** 2)) : null,
  };

  // ── Recomendación principal ──
  let recomendacion;
  if (esBT5) recomendacion = "mantener_bt5";
  else if (conviene) recomendacion = "migrar_bt5b";
  else if (mtJustificada && !esMT) recomendacion = "evaluar_mt";
  else recomendacion = "optimizar_actual";

  // ── Resumen para la gerencia ──
  const empresa = r.razonSocial || opts.companyName || "La empresa";
  const sol = fmtSol;
  let resumen;
  if (recomendacion === "migrar_bt5b") {
    resumen = `El presente informe demuestra que ${empresa} destina actualmente el ${(subtotales.potencia.porcentaje * 100).toFixed(1)}% de su factura eléctrica mensual (${sol(potencia)} antes de IGV) a pagar cargos fijos por Potencia de Generación y Distribución que no aprovecha debido a su bajo factor de carga (${fcTxt}). Mediante la reducción de potencia contratada${contratada ? ` (de ${contratada} kW a ${cfg.bt5bLimiteKw} kW)` : ` a ${cfg.bt5bLimiteKw} kW`} y la migración a la tarifa BT5B ante ${r.distribuidora || opts.provider || "la distribuidora"}, la empresa puede reducir su factura mensual de ${sol(totalMes)} a ~${sol(totalBT5B)}, generando un ahorro estimado de ${sol(simulacion.ahorroAnual)} anuales sin inversiones mayores de capital.`;
  } else if (recomendacion === "mantener_bt5") {
    resumen = `${empresa} ya se encuentra en la tarifa ${tarifa}, que no factura cargos por potencia ni energía reactiva. El costo medio actual es de S/ ${costoMedio.toFixed(2)}/kWh (${sol(totalMes)} por ${kwhTotal.toLocaleString("en-US")} kWh). Se recomienda mantener la demanda máxima por debajo de ${cfg.bt5bLimiteKw} kW para conservar esta opción tarifaria.`;
  } else if (estadoBT5B === "no_elegible") {
    resumen = `${empresa} registra una demanda máxima de ${maxHist.maxKw.toFixed(2)} kW (${maxHist.mes}), por encima del límite de ${cfg.bt5bLimiteKw} kW de la tarifa BT5B, por lo que la migración no es aplicable. Los cargos por potencia representan el ${((subtotales.potencia.porcentaje || 0) * 100).toFixed(1)}% de la factura (${sol(potencia)}); el ahorro debe buscarse ajustando la potencia contratada${potenciaAlternativaKw ? ` a ~${potenciaAlternativaKw} kW` : ""}, controlando los picos de demanda y corrigiendo el factor de potencia.`;
  } else {
    resumen = `Con los datos del recibo de ${periodoTexto} (${sol(totalMes)}; ${kwhTotal.toLocaleString("en-US")} kWh), la migración a BT5B no genera ahorro con el precio referencial de S/ ${cfg.bt5bPrecioKwh.toFixed(4)}/kWh. Se recomienda optimizar la tarifa actual: ajustar la potencia contratada, controlar picos de demanda y corregir el factor de potencia.`;
  }

  const hallazgo = tienePotencia
    ? `Más del ${(subtotales.potencia.porcentaje * 100).toFixed(1)}% del recibo total (y el ${(subtotales.potencia.porcentajeAntesIgv * 100).toFixed(1)}% del subtotal antes de IGV) se destina a pagar cargos por Potencia de Generación y Distribución, mientras que la energía efectivamente consumida representa el ${(subtotales.energia.porcentaje * 100).toFixed(1)}% de la factura.${factorCarga != null && factorCarga < cfg.bt3FactorCargaMin ? " La empresa está financiando infraestructura de potencia sobredimensionada para su nivel de consumo." : ""}`
    : null;

  const hojaDeRuta = [
    {
      etapa: "1. Verificación en Planta (Semana 1)",
      actividad: `Auditoría rápida de carga en tablero general para validar el escalonamiento de arranques y garantizar una demanda < ${cfg.bt5bLimiteKw} kW (en intervalos de 15 min).`,
      entregable: "Protocolo operativo de control de demanda máxima.",
    },
    {
      etapa: "2. Solicitud Formal (Semana 2)",
      actividad: `Presentación de carta firmada por el representante legal (vigencia de poder y DNI) vía mesa de partes virtual o agencia de ${r.distribuidora || "la distribuidora"}.`,
      entregable: `Expediente ingresado solicitando reducción a ${cfg.bt5bLimiteKw} kW y cambio a BT5B.`,
    },
    {
      etapa: "3. Evaluación y Medidor (15 a 30 días calendario)",
      actividad: "La distribuidora evalúa la factibilidad y ejecuta la reprogramación o adecuación del medidor electrónico sin cortes prolongados.",
      entregable: "Conformidad técnica y actualización del contrato de suministro.",
    },
    {
      etapa: "4. Vigencia y Permanencia (siguiente ciclo)",
      actividad: "La nueva tarifa entra en vigencia en el siguiente ciclo de facturación. Por norma de Osinergmin, aplica una permanencia mínima de un (1) año.",
      entregable: `Ahorro estimado de ${sol(simulacion.ahorroAnual)} en los primeros 12 meses.`,
    },
  ];

  return {
    eligible,
    recomendacion,
    estadoBT5B,
    config: cfg,
    cliente: {
      razonSocial: r.razonSocial || opts.companyName || null,
      ruc: r.ruc,
      direccion: r.direccion,
      suministro: r.suministro,
      distribuidora: r.distribuidora || opts.provider || null,
      tarifa: r.tarifa,
      tension: r.tension,
      potenciaContratadaKw: contratada,
      modalidadPotencia: r.modalidadPotencia,
    },
    periodo: {
      mesFacturado: periodoCorto,
      texto: periodoTexto,
      historialDesde: historial[0]?.mes || null,
      historialHasta: historial[historial.length - 1]?.mes || null,
      dias,
      fechaLecturaAnterior: r.fechaLecturaAnterior,
      fechaLecturaActual: r.fechaLecturaActual,
      fechaVencimiento: r.fechaVencimiento,
    },
    kpis: {
      totalMes,
      totalPagar: r.totalPagar,
      kwhTotal,
      kwhHP,
      kwhFP,
      costoMedio,
      maxKwMes,
      factorCarga,
      ahorroMensual: simulacion.ahorroMensual,
      ahorroAnual: simulacion.ahorroAnual,
      reduccion: simulacion.reduccion,
    },
    resumen,
    hallazgo,
    estructura,
    subtotales,
    importes: { ...imp, fijos, energia, potencia, subtotalAfecto, igv, totalMes },
    alternativas,
    simulacion,
    historial,
    demanda: {
      limiteBT5BKw: cfg.bt5bLimiteKw,
      maxHistorica: maxHist,
      minHistorica: minHist,
      mesesBajoLimite: mesesBajoLimite.length,
      mesesSobreLimite: mesesSobreLimite.map((h) => ({ mes: h.mes, maxKw: h.maxKw, exceso: round2(h.maxKw - cfg.bt5bLimiteKw) })),
      mesesConDato: ult12.length,
    },
    potenciaDistribucion,
    potenciaContratada,
    reactiva,
    hojaDeRuta,
    conceptos: r.conceptos,
    advertencias,
  };
};