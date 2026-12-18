import { Router } from "express";
import multer from "multer";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  analyzeTariffReceipt,
  deleteTariffAnalysis,
  getTariffAnalysesByCompany,
  getTariffAnalysisById,
} from "../controllers/tariffAnalysis.controller.js";

const router = Router();

const MIME_PERMITIDOS = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

// Recibo en memoria (JPG, PNG, WEBP o PDF), máximo 15 MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    MIME_PERMITIDOS.includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error("Formato no admitido. Sube un JPG, PNG, WEBP o PDF.")),
});

// Devuelve los errores de multer (tamaño/formato) como JSON con mensaje legible
const uploadReceipt = (req, res, next) =>
  upload.single("receipt")(req, res, (err) => {
    if (!err) return next();
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "El recibo supera los 15 MB permitidos."
        : err.message || "No se pudo leer el archivo.";
    return res.status(400).json({ message });
  });

router.use(authMiddleware);

router.post("/analyze", uploadReceipt, analyzeTariffReceipt);
router.get("/company/:publicCode", getTariffAnalysesByCompany);
router.get("/:id", getTariffAnalysisById);
router.delete("/:id", deleteTariffAnalysis);

export default router;