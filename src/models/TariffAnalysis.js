import mongoose from "mongoose";

const tariffAnalysisSchema = new mongoose.Schema(
  {
    companyPublicCode: { type: String, required: true, index: true },
    companyName: { type: String },
    clientType: { type: String, enum: ["regulado", "libre"], default: "regulado" },
    provider: { type: String, default: "Luz del Sur" },
    notes: { type: String },

    receiptUrl: { type: String, required: true },
    receiptPublicId: { type: String },
    receiptFileName: { type: String },
    receiptMimeType: { type: String },

    // Resumen para listar sin abrir el análisis completo
    eligible: { type: Boolean, default: false },
    recommendation: { type: String },
    period: { type: String },
    currentTariff: { type: String },
    monthlyTotal: { type: Number },
    monthlySavings: { type: Number },
    annualSavings: { type: Number },

    // Datos transcritos del recibo (salida cruda de OpenAI)
    extracted: { type: mongoose.Schema.Types.Mixed },
    // Resultado del cálculo (lo que dibuja el frontend)
    analysis: { type: mongoose.Schema.Types.Mixed },
    // Texto del reporte
    report: { type: String },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

const TariffAnalysis = mongoose.model("TariffAnalysis", tariffAnalysisSchema);

export default TariffAnalysis;