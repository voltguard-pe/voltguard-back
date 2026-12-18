// src/controllers/tariffAnalysis.controller.js
import mongoose from "mongoose";
import cloudinary from "../config/cloudinary.js";
import Company from "../models/Company.js";
import TariffAnalysis from "../models/TariffAnalysis.js";
import { extractTariffReceipt } from "../services/tariffReceiptExtractor.js";
import { computeTariffAnalysis } from "../services/tariffAnalysis.calculator.js";
import { buildTariffReportText } from "../services/tariffReport.builder.js";

const MIME_PERMITIDOS = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

// Sube a Cloudinary con resource_type "auto" (sirve para imágenes y PDF)
const subirRecibo = (buffer, folder) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "auto" },
      (error, result) =>
        error ? reject(error) : resolve({ url: result.secure_url, publicId: result.public_id, resourceType: result.resource_type })
    );
    stream.end(buffer);
  });

// POST /api/v1/tariff-analysis/analyze  (multipart: receipt + campos)
export const analyzeTariffReceipt = async (req, res) => {
  try {
    const file = req.file;
    const {
      companyPublicCode,
      companyName,
      clientType = "regulado",
      provider = "Luz del Sur",
      notes = "",
    } = req.body;

    if (!companyPublicCode) {
      return res.status(400).json({ message: "Falta el código de la empresa (companyPublicCode)." });
    }
    if (!file) {
      return res.status(400).json({ message: "Adjunta el recibo de luz en el campo 'receipt'." });
    }
    if (!MIME_PERMITIDOS.includes(file.mimetype)) {
      return res.status(400).json({ message: "Formato no admitido. Sube un JPG, PNG, WEBP o PDF." });
    }
    if (clientType === "libre") {
      return res.status(400).json({
        message: "Por ahora el análisis tarifario automático solo está disponible para clientes regulados.",
      });
    }

    const company = await Company.findOne({ publicCode: companyPublicCode }).lean();
    if (!company) {
      return res.status(404).json({ message: "No se encontró la empresa indicada." });
    }

    // 1) La IA transcribe el recibo
    let extracted;
    try {
      extracted = await extractTariffReceipt(file.buffer, file.mimetype);
    } catch (err) {
      console.error("[tariff-analysis] Error leyendo el recibo con OpenAI:", err);
      return res.status(502).json({
        message: "No se pudo leer el recibo con OpenAI. Intenta nuevamente en unos segundos.",
      });
    }

    // 2) Cálculos (deterministas)
    let analysis;
    try {
      analysis = computeTariffAnalysis(extracted, {
        companyName: company.name || companyName,
        provider,
      });
    } catch (err) {
      if (err.status === 422) {
        return res.status(422).json({ message: err.message, extracted });
      }
      throw err;
    }

    const report = buildTariffReportText(analysis, { observaciones: notes?.trim() || null });

    // 3) Guardar el recibo en Cloudinary
    const uploaded = await subirRecibo(
      file.buffer,
      `voltguard/tariff-analysis/${companyPublicCode}`
    );

    // 4) Guardar en BD
    const doc = await TariffAnalysis.create({
      companyPublicCode,
      companyName: company.name || companyName,
      clientType,
      provider,
      notes,
      receiptUrl: uploaded.url,
      receiptPublicId: uploaded.publicId,
      receiptFileName: file.originalname,
      receiptMimeType: file.mimetype,
      eligible: analysis.eligible,
      recommendation: analysis.recomendacion,
      period: analysis.periodo.mesFacturado,
      currentTariff: analysis.cliente.tarifa,
      monthlyTotal: analysis.kpis.totalMes,
      monthlySavings: analysis.kpis.ahorroMensual,
      annualSavings: analysis.kpis.ahorroAnual,
      extracted,
      analysis,
      report,
      createdBy: req.user?._id,
    });

    return res.status(201).json({
      eligible: analysis.eligible,
      id: doc._id,
      receiptUrl: uploaded.url,
      report,
      analysis,
      message: "Análisis tarifario generado correctamente.",
      data: doc,
    });
  } catch (error) {
    console.error("[tariff-analysis] analyze:", error);
    return res.status(500).json({ message: "Error al generar el análisis tarifario." });
  }
};

// GET /api/v1/tariff-analysis/company/:publicCode  (lista, sin los JSON pesados)
export const getTariffAnalysesByCompany = async (req, res) => {
  try {
    const items = await TariffAnalysis.find({ companyPublicCode: req.params.publicCode })
      .select("-extracted -analysis -report")
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ data: items });
  } catch (error) {
    console.error("[tariff-analysis] list:", error);
    return res.status(500).json({ message: "Error al obtener los análisis tarifarios." });
  }
};

// GET /api/v1/tariff-analysis/:id  (análisis completo)
export const getTariffAnalysisById = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "ID inválido." });
    }
    const item = await TariffAnalysis.findById(req.params.id).select("-extracted").lean();
    if (!item) return res.status(404).json({ message: "Análisis no encontrado." });
    return res.json({ data: item });
  } catch (error) {
    console.error("[tariff-analysis] getById:", error);
    return res.status(500).json({ message: "Error al obtener el análisis tarifario." });
  }
};

// DELETE /api/v1/tariff-analysis/:id
export const deleteTariffAnalysis = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "ID inválido." });
    }
    const item = await TariffAnalysis.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Análisis no encontrado." });

    if (item.receiptPublicId) {
      // Las imágenes y los PDF subidos con "auto" quedan como resource_type "image"
      await cloudinary.uploader
        .destroy(item.receiptPublicId, { resource_type: "image" })
        .catch((e) => console.warn("[tariff-analysis] No se pudo borrar de Cloudinary:", e?.message));
    }
    await item.deleteOne();
    return res.json({ message: "Análisis eliminado." });
  } catch (error) {
    console.error("[tariff-analysis] delete:", error);
    return res.status(500).json({ message: "Error al eliminar el análisis tarifario." });
  }
};