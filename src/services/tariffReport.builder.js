// src/services/tariffReport.builder.js
// Arma el texto del reporte (campo "report") a partir del análisis calculado.
// El frontend muestra la versión visual con el objeto "analysis"; este texto sirve
// de respaldo, para guardar en BD y para copiar/pegar.

const sol = (n) =>
  n == null
    ? "—"
    : `S/ ${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n, d = 1) => (n == null ? "—" : `${(n * 100).toFixed(d)}%`);
const kw = (n) => (n == null ? "—" : `${Number(n).toFixed(2)} kW`);
const num = (n, d = 2) =>
  n == null ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

const linea = "─".repeat(70);

export const buildTariffReportText = (a, { observaciones } = {}) => {
  const c = a.cliente;
  const s = a.simulacion;
  const out = [];
  const tarifa = c.tarifa || "actual";

  out.push("REPORTE EJECUTIVO DE OPTIMIZACIÓN TARIFARIA Y AHORRO ENERGÉTICO");
  out.push(
    `Evaluación Técnico-Económica del Suministro N° ${c.suministro || "—"} (${c.distribuidora || "—"})`
  );
  if (a.recomendacion === "migrar_bt5b") {
    out.push(`Estrategia de Migración Tarifaria ${tarifa} → BT5B y Optimización de Potencia`);
  }
  out.push(linea);

  if (a.recomendacion === "migrar_bt5b") {
    out.push(`AHORRO MENSUAL PROYECTADO: ${sol(s.ahorroMensual)} (por ciclo de facturación)`);
    out.push(`AHORRO ANUAL PROYECTADO:  ${sol(s.ahorroAnual)} (primeros 12 meses)`);
    out.push(
      `REDUCCIÓN EN FACTURA:     -${pct(s.reduccion)} (costo medio: S/ ${num(s.costoMedioActual)} → S/ ${num(s.costoMedioPropuesta)}/kWh)`
    );
    out.push(linea);
  }

  out.push("RESUMEN PARA LA GERENCIA GENERAL");
  out.push(a.resumen);
  out.push("");
  out.push(`Empresa Cliente:        ${c.razonSocial || "—"}${c.ruc ? ` (RUC: ${c.ruc})` : ""}`);
  out.push(`Ubicación:              ${c.direccion || "—"}`);
  out.push(
    `Suministro:             N° ${c.suministro || "—"} | ${c.distribuidora || "—"} (Tarifa actual: ${tarifa}${c.tension ? ` – ${c.tension}` : ""})`
  );
  out.push(
    `Periodo Evaluado:       ${a.periodo.texto}${a.periodo.historialDesde ? ` (Historial: ${a.periodo.historialDesde} – ${a.periodo.historialHasta})` : ""}`
  );
  out.push("Marco Regulatorio:      Norma de Opciones Tarifarias Osinergmin (Res. N° 206-2013-OS/CD)");
  out.push("Preparado por:          GESENER – Consultoría en Ingeniería Eléctrica y Regulación Tarifaria");
  out.push(linea);

  // 1
  out.push("1. DIAGNÓSTICO DE LA SITUACIÓN ACTUAL");
  out.push(
    `El recibo de ${a.periodo.texto} (${sol(a.kpis.totalMes)}) equivale a un costo medio efectivo de S/ ${num(a.kpis.costoMedio)} por kWh (${sol(a.kpis.totalMes)} ÷ ${num(a.kpis.kwhTotal)} kWh).` +
      (a.kpis.factorCarga != null
        ? ` El factor de carga del mes es ${pct(a.kpis.factorCarga)} (demanda máxima ${kw(a.kpis.maxKwMes)}).`
        : "")
  );
  out.push("");
  out.push("Tabla 1. Estructura del recibo");
  for (const f of a.estructura) {
    const cant = f.cantidad != null ? `${num(f.cantidad)} ${f.unidad}` : "—";
    out.push(`  • ${f.concepto}: ${cant} | ${sol(f.importe)} | ${pct(f.porcentaje, 2)}`);
  }
  out.push(`  TOTAL FACTURADO DEL MES: ${sol(a.kpis.totalMes)} | 100.00%`);
  if (a.hallazgo) {
    out.push("");
    out.push("HALLAZGO CRÍTICO DE AUDITORÍA");
    out.push(a.hallazgo);
  }
  out.push(linea);

  // 2
  out.push("2. ANÁLISIS DE CAMBIO DE OPCIÓN TARIFARIA");
  for (const alt of a.alternativas) {
    out.push(`■ ${alt.titulo}: ${alt.detalle}`);
  }
  if (a.demanda.mesesConDato) {
    out.push("");
    out.push(
      `En ${a.demanda.mesesBajoLimite} de ${a.demanda.mesesConDato} meses la demanda máxima estuvo por debajo de ${a.demanda.limiteBT5BKw} kW` +
        (a.demanda.minHistorica ? ` (mínimo ${kw(a.demanda.minHistorica.maxKw)} en ${a.demanda.minHistorica.mes})` : "") +
        (a.demanda.mesesSobreLimite.length
          ? `; en los meses pico superó el umbral entre ${num(Math.min(...a.demanda.mesesSobreLimite.map((m) => m.exceso)))} y ${num(Math.max(...a.demanda.mesesSobreLimite.map((m) => m.exceso)))} kW (pico de ${kw(a.demanda.maxHistorica.maxKw)} en ${a.demanda.maxHistorica.mes}).`
          : ".")
    );
    if (a.estadoBT5B === "elegible_con_control") {
      out.push(
        `Con un ajuste operativo sencillo (escalonar el arranque de máquinas pesadas o instalar un relé de control de demanda), la operación puede mantenerse bajo los ${a.demanda.limiteBT5BKw} kW.`
      );
    }
  }
  if (a.cliente.tarifa && !/^BT5/.test(a.cliente.tarifa)) {
    out.push("");
    out.push(
      `Tabla 2. Simulación de facturación ${tarifa} vs. BT5B (precio referencial S/ ${num(s.precioKwh, 4)}/kWh antes de IGV)`
    );
    for (const f of s.filas) {
      const v = f.variacion > 0 ? `+${sol(f.variacion)}` : f.variacion < 0 ? `-${sol(-f.variacion)}` : sol(0);
      out.push(`  • ${f.concepto}: ${sol(f.actual)} → ${sol(f.propuesta)} (${v})`);
    }
  }
  out.push(linea);

  // 3
  out.push("3. OPTIMIZACIÓN DE POTENCIA CONTRATADA");
  const pd = a.potenciaDistribucion;
  if (pd && pd.facturadoKw != null) {
    out.push(
      `3.1 ¿Por qué se facturaron ${kw(pd.facturadoKw)} en Distribución si en ${a.periodo.texto} solo se registraron ${kw(pd.demandaMesKw)}?`
    );
    out.push(
      `En la tarifa ${tarifa}, la Potencia de Redes de Distribución se calcula con el promedio de las dos (2) demandas máximas más altas de los últimos seis (6) meses (incluido el mes facturado). Historial: ${pd.ultimosSeisMeses.map((m) => `${m.mes}: ${num(m.maxKw)} kW`).join(", ")}.`
    );
    out.push(
      `Potencia Distribución = (${pd.picos[0].mes} ${num(pd.picos[0].maxKw)} kW + ${pd.picos[1].mes} ${num(pd.picos[1].maxKw)} kW) ÷ 2 = ${num(pd.calculadoExacto, 3)} kW ≈ ${kw(pd.calculadoKw)}` +
        (pd.coincide === false ? ` (el recibo factura ${kw(pd.facturadoKw)}; conviene verificar con la distribuidora)` : "")
    );
    out.push("Impacto: un pico aislado sigue encareciendo la factura hasta cinco meses después.");
    out.push("");
  }
  const pc = a.potenciaContratada;
  if (pc.actualKw && pc.maxHistoricaKw) {
    out.push(
      `La potencia contratada actual de ${kw(pc.actualKw)} ${pc.sobredimension > 0 ? `supera en ${pct(pc.sobredimension, 0)}` : "está por debajo de"} la demanda máxima histórica (${kw(pc.maxHistoricaKw)}, ${pc.mesMaxHistorica}).`
    );
  }
  for (const e of pc.escenarios) out.push(`■ ${e.titulo}: ${e.detalle}`);
  out.push(linea);

  // 4
  const r = a.reactiva;
  out.push("4. CORRECCIÓN DEL FACTOR DE POTENCIA (ENERGÍA REACTIVA)");
  if (r.inductivaKvarh != null) {
    out.push(
      `Se registraron ${num(r.inductivaKvarh)} kVARh de energía reactiva inductiva. La regulación exime de pago hasta el ${pct(r.porcentajeLibre, 0)} de la energía activa (${num(a.kpis.kwhTotal)} kWh × ${pct(r.porcentajeLibre, 0)} = ${num(r.libreKvarh)} kVARh)` +
        (r.importe
          ? `, por lo que se facturó el exceso de ${num(r.excesoKvarh)} kVARh${r.precioKvarh ? ` a S/ ${num(r.precioKvarh, 4)}/kVARh` : ""} (${sol(r.importe)} + IGV = ${sol(r.importeConIgv)}/mes).`
          : "; no hubo cargo por exceso este mes.")
    );
  } else {
    out.push("No se registró cargo por energía reactiva en el recibo.");
  }
  if (a.recomendacion === "migrar_bt5b") {
    out.push("■ Si la empresa migra a BT5B: el recargo desaparece sin inversión, porque la tarifa BT5B no factura energía reactiva.");
  }
  if (r.capacitivaKvarh) {
    out.push(
      `■ Si permanece en ${tarifa}: se registraron además ${num(r.capacitivaKvarh)} kVARh de energía reactiva capacitiva, síntoma típico de condensadores fijos energizados con motores en vacío. Se recomienda un controlador automático de factor de potencia (banco automático escalonado) y el apagado de motores en vacío.`
    );
  } else if (r.importe) {
    out.push(`■ Si permanece en ${tarifa}: se recomienda instalar un banco de condensadores automático para eliminar la penalidad.`);
  }
  out.push(linea);

  // 5
  out.push("5. RESUMEN EJECUTIVO DE AHORRO Y HOJA DE RUTA");
  if (a.recomendacion === "migrar_bt5b") {
    out.push("Tabla 3. Cuadro comparativo de impacto económico");
    out.push(`  • Facturación mensual: ${sol(s.totalActual)} → ${sol(s.totalPropuesta)} | Ahorro ${sol(s.ahorroMensual)}/mes`);
    out.push(`  • Facturación anual: ${sol(s.facturacionAnualActual)} → ${sol(s.facturacionAnualPropuesta)} | Ahorro ${sol(s.ahorroAnual)}/año`);
    out.push(`  • Costo medio: S/ ${num(s.costoMedioActual)}/kWh → S/ ${num(s.costoMedioPropuesta)}/kWh | -${pct(s.reduccion)}`);
    out.push("  • Inversión requerida: mínima (gestión / relé de control de demanda) | Retorno inmediato");
    out.push("");
    out.push("Tabla 4. Hoja de ruta");
    for (const h of a.hojaDeRuta) out.push(`  ${h.etapa}: ${h.actividad} → ${h.entregable}`);
  } else {
    out.push(a.resumen);
  }

  if (observaciones) {
    out.push(linea);
    out.push("OBSERVACIONES DEL SOLICITANTE");
    out.push(observaciones);
  }

  if (a.advertencias?.length) {
    out.push(linea);
    out.push("NOTAS DE LECTURA DEL RECIBO");
    for (const w of a.advertencias) out.push(`• ${w}`);
  }

  out.push(linea);
  out.push(
    `Nota: la simulación BT5B usa un precio referencial de S/ ${num(s.precioKwh, 4)}/kWh (antes de IGV) y la proyección anual repite el mes evaluado 12 veces. Confirmar con el pliego tarifario vigente de la distribuidora.`
  );

  return out.join("\n");
};