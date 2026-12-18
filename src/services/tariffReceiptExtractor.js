// src/services/tariffReceiptExtractor.js
// Lee un recibo de luz (imagen o PDF) con OpenAI Vision y devuelve los datos
// que necesita el Análisis Tarifario. La IA SOLO transcribe: todos los cálculos
// se hacen después en tariffAnalysis.calculator.js.

import openai from "../config/openai.js";
import sharp from "sharp";
import { pdf } from "pdf-to-img";
import { TIPOS_CONCEPTO } from "./tariffAnalysis.calculator.js";

const MODEL =
  process.env.OPENAI_TARIFF_MODEL || process.env.OPENAI_BILL_MODEL || "gpt-4o";

// scale 3 ≈ 216 dpi (igual que bill.controller.js)
const PDF_SCALE = Number(process.env.RECIBO_PDF_SCALE) || 3;
// Lado mayor máximo de la imagen que se envía a OpenAI
const MAX_LADO = 2600;

// ── PDF -> PNG (página 1) ──
const pdfAImagen = async (buffer) => {
  const doc = await pdf(buffer, { scale: PDF_SCALE });
  if (typeof doc.getPage === "function") {
    return Buffer.from(await doc.getPage(1));
  }
  for await (const page of doc) {
    return Buffer.from(page);
  }
  throw new Error("El PDF no tiene páginas");
};

// Normaliza la imagen: respeta la orientación EXIF, reduce si es muy grande y la pasa a JPEG
const prepararImagen = async (buffer) => {
  const img = sharp(buffer).rotate();
  const { width = 0, height = 0 } = await img.metadata();
  let pipeline = img;
  if (Math.max(width, height) > MAX_LADO) {
    pipeline = pipeline.resize({
      width: width >= height ? MAX_LADO : null,
      height: height > width ? MAX_LADO : null,
      fit: "inside",
    });
  }
  const out = await pipeline.jpeg({ quality: 90 }).toBuffer();
  return `data:image/jpeg;base64,${out.toString("base64")}`;
};

// Los números del JSON de ejemplo son 0 a propósito para que la IA no copie valores.
const PROMPT = `Eres un transcriptor de recibos de luz peruanos (Luz del Sur, Enel, Hidrandina, etc.).
Tu trabajo es COPIAR datos del recibo, NO calcular. Copia los números tal cual aparecen; quita solo las comas de miles.
Si un dato no se ve o no existe en el recibo, pon null. No inventes valores ni repitas uno en otra posición.

1) DATOS GENERALES (cabecera del recibo):
   - razonSocial, ruc, direccion (dirección del suministro), suministro (N° de suministro), distribuidora
   - tarifa: opción tarifaria tal cual (ej. "BT3", "BT4", "BT5B", "MT3")
   - tension: tensión / tipo de conexión tal cual (ej. "220 V Trifásico")
   - potenciaContratadaKw: potencia contratada en kW (número)
   - modalidadPotencia: texto de la modalidad si aparece (ej. "Facturación Variable"), si no null
   - mesFacturado: mes y año del consumo facturado en formato "Mmm-AA" (ej. "Set-26")
   - fechaLecturaAnterior y fechaLecturaActual (DD/MM/AAAA), fechaEmision, fechaVencimiento

2) CONCEPTOS: transcribe CADA fila de la tabla "Detalle de los importes facturados" (de arriba hacia abajo),
   desde el cargo fijo hasta "Electrificación Rural" y "Redondeo". Por cada fila:
   descripcion (texto tal cual), tipo (uno de: ${TIPOS_CONCEPTO.join(", ")}),
   cantidad (kWh, kW o kVARh si figura), unidad ("kWh" | "kW" | "kVARh" | null),
   precioUnitario (si figura) e importe (en soles).
   Guía de tipos: "Cargo Fijo" -> cargo_fijo; "Mantenimiento y Reposición de la Conexión" -> mantenimiento_conexion;
   "Alumbrado Público" -> alumbrado_publico; "Consumo de Energía Hora Punta" -> energia_hp;
   "Consumo de Energía Fuera de Punta" -> energia_fp; "Consumo de Energía" de un solo bloque -> energia_activa;
   "Potencia Generación ..." / "Potencia Activa de Generación" -> potencia_generacion;
   "Potencia Uso Redes Distribución ..." / "Potencia Distribución" -> potencia_distribucion;
   "Energía Reactiva" -> energia_reactiva; "I.G.V." -> igv; "Electrificación Rural (Ley 28749)" -> electrificacion_rural;
   "Redondeo" -> redondeo; cualquier otra fila (intereses, recargos, deuda anterior, etc.) -> otro.
   No incluyas filas de subtotal o total como conceptos.

3) TOTALES:
   - subtotalMes: "SUBTOTAL DEL MES" (antes de IGV) si aparece
   - totalMes: total del mes (consumo del mes con IGV), "TOTAL LUZ DEL SUR" o similar
   - totalPagar: "TOTAL A PAGAR S/" (sin asteriscos)
   - deudaAnterior: si aparece deuda anterior, si no null

4) ENERGÍA REACTIVA (sección de lecturas del medidor, columna "Consumo"):
   - reactivaInductivaKvarh: consumo de energía reactiva inductiva en kVARh
   - reactivaCapacitivaKvarh: consumo de energía reactiva capacitiva en kVARh

5) HISTORIAL: tabla "Historia de Consumos y Demandas" (una columna por mes, normalmente 12).
   Tiene las filas "kW.h - FP" (enteros), "kW.h - HP" (enteros) y "Max - kW" (con decimales).
   Devuelve una entrada por columna, de IZQUIERDA a DERECHA, sin saltarte ninguna:
   mes (abreviatura tal cual, ej. "Oc"), kwhFP, kwhHP, maxKw.
   Si el recibo solo trae un historial de kWh en barras, usa kwhFP para el total y deja kwhHP y maxKw en null.

Devuelve ÚNICAMENTE este JSON (los 0 y textos son solo marcadores de formato):
{
  "razonSocial": "", "ruc": "", "direccion": "", "suministro": "", "distribuidora": "",
  "tarifa": "", "tension": "", "potenciaContratadaKw": 0, "modalidadPotencia": null,
  "mesFacturado": "Mmm-AA", "fechaLecturaAnterior": "DD/MM/AAAA", "fechaLecturaActual": "DD/MM/AAAA",
  "fechaEmision": "DD/MM/AAAA", "fechaVencimiento": "DD/MM/AAAA",
  "conceptos": [ { "descripcion": "", "tipo": "otro", "cantidad": 0, "unidad": null, "precioUnitario": 0, "importe": 0 } ],
  "subtotalMes": 0, "totalMes": 0, "totalPagar": 0, "deudaAnterior": null,
  "reactivaInductivaKvarh": 0, "reactivaCapacitivaKvarh": 0,
  "historial": [ { "mes": "", "kwhFP": 0, "kwhHP": 0, "maxKw": 0 } ]
}`;

const callVision = async (dataUrl) => {
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: PROMPT },
          { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
        ],
      },
    ],
    response_format: { type: "json_object" },
    temperature: 0,
  });
  return JSON.parse(response.choices[0]?.message?.content || "{}");
};

/**
 * Extrae los datos del recibo.
 * @param {Buffer} buffer  contenido del archivo
 * @param {string} mimetype
 * @returns {Promise<object>} JSON crudo de la IA
 */
export const extractTariffReceipt = async (buffer, mimetype) => {
  const imagen =
    mimetype === "application/pdf" ? await pdfAImagen(buffer) : buffer;
  const dataUrl = await prepararImagen(imagen);
  return callVision(dataUrl);
};