import { useState, useEffect } from "react";
import { supabase } from "../supabase.js";
import { S, BLUE } from "../constants.js";
import { fmt, fmtDate, today, mapInmueble, toInmuebleRow, mapArrendatario, mapPago, toPagoRow, limpiarDescuentos, MAX_DESCUENTOS_PAGO, totalDescuentos, valorNeto, mapArrendador, toArrendadorRow, mapCuentaCobro, toCuentaCobroRow, mapHistorial, toHistorialRow } from "../helpers.js";
import { generarComprobante, generarCuentaCobro, generarDocumentoFinalizacion, siguienteNumeroComprobante, calcularEstadoCuentaCobro, METODOS_LABEL } from "../pdfComprobante.js";
import Icon from "../components/Icon.jsx";
import Modal from "../components/Modal.jsx";

const TABS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "inmuebles", label: "Inmuebles" },
  { id: "arrendatarios", label: "Arrendatarios" },
  { id: "pagos", label: "Pagos" },
  { id: "alertas", label: "Alertas" },
  { id: "arrendadores", label: "Arrendadores" },
  { id: "historico", label: "Histórico" },
  { id: "cuadre", label: "Cuadre Alejandro" },
];

const INMUEBLE_INIT = { nombre: "", direccion: "", valorCanonBase: "", diaVencimientoPago: 5, activo: true, arrendatarioId: "", arrendadorId: "", tieneAdministracion: false, valorAdministracion: "", fechaInicioArriendo: "" };
const ARRENDATARIO_INIT = { nombre: "", telefono: "", documento: "", inmuebleId: "", activo: true, fechaInicioArriendo: "" };
const PAGO_INIT = { inmuebleId: "", arrendatarioId: "", fechaPago: today(), periodoInicio: "", periodoFin: "", valor: "", valorAdministracion: "", metodo: "efectivo", estado: "pagado", descuentos: [] };
const ARRENDADOR_INIT = { nombre: "", documento: "", telefono: "", direccion: "", cuentaBancaria: "", responsableIva: false };

// Las tablas de columnas fijas (grid) se aplastan en pantallas angostas —
// mismo umbral que usa App.jsx para su propio layout mobile. Por debajo,
// cada tab con tabla cambia a una lista de tarjetas apiladas.
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);
  return isMobile;
}

const cardS = { background: "#fff", borderRadius: 12, padding: "14px 16px", marginBottom: 10, border: `1px solid ${BLUE.border}`, boxShadow: "0 1px 6px rgba(15,23,42,0.06)" };
const cardRowS = { display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 };
const cardLabelS = { fontSize: 11, color: "#9aa8c7" };

// Un inmueble está "al día" del mes en curso si existe un pago cuyo período
// cubre el día de vencimiento de este mes. Si no, según cuánto falte/pasó
// esa fecha, el inmueble está "en mora" o "próximo a vencer".
function calcularEstadoPago(inmueble, pagos) {
  if (!inmueble.arrendatarioId) return null;
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);

  const pagosInmueble = pagos.filter((p) => p.inmuebleId === inmueble.id && p.periodoFin);
  let fechaVence, ultimoPago = null;
  if (pagosInmueble.length > 0) {
    // Ya pagó alguna vez: lo próximo que vence es el día en que se acaba la
    // cobertura del pago más reciente (no un día fijo del calendario).
    ultimoPago = pagosInmueble.reduce((max, p) => (p.periodoFin > max.periodoFin ? p : max), pagosInmueble[0]);
    fechaVence = new Date(ultimoPago.periodoFin + "T00:00:00");
  } else if (inmueble.fechaInicioArriendo) {
    // Nunca ha pagado pero sabemos desde cuándo arrienda: el primer
    // vencimiento es un mes después de esa fecha (mismo criterio que
    // calcularEstadoCuentaCobro). Sin esto, un arrendatario recién llegado
    // se marcaba como atrasado apenas pasaba el día de pago del mes en curso.
    fechaVence = new Date(inmueble.fechaInicioArriendo + "T00:00:00");
    fechaVence.setDate(fechaVence.getDate() - 1);
    fechaVence.setMonth(fechaVence.getMonth() + 1);
  } else {
    // Sin fecha de inicio y sin pagos: no hay forma de saber desde cuándo
    // debe. Usa el día de pago del mes en curso, pero nunca uno que ya
    // pasó, para no marcar como atrasado un arriendo que quizás ni ha
    // empezado.
    const anio = hoy.getFullYear(), mes = hoy.getMonth();
    const diaVence = Math.min(inmueble.diaVencimientoPago, new Date(anio, mes + 1, 0).getDate());
    fechaVence = new Date(anio, mes, diaVence);
    if (fechaVence < hoy) {
      const diaVenceSig = Math.min(inmueble.diaVencimientoPago, new Date(anio, mes + 2, 0).getDate());
      fechaVence = new Date(anio, mes + 1, diaVenceSig);
    }
  }

  const diasDiff = Math.round((fechaVence - hoy) / 86400000);
  if (diasDiff < 0) {
    const dias = -diasDiff;
    // Cada 30 días de atraso suma un mes más de canon a la mora total.
    const meses = Math.max(1, Math.ceil(dias / 30));
    return { tipo: "mora", dias, meses, valorTotal: meses * (inmueble.valorCanonBase || 0), fechaVence, ultimoPago };
  }
  if (diasDiff <= 5) return { tipo: "proximo", dias: diasDiff, fechaVence, ultimoPago };
  return null;
}

// ─── Inmuebles ────────────────────────────────────────────────────────────
const InmueblesTab = ({ inmuebles, arrendatarios, arrendadores, onAdd, onEdit, onDelete }) => {
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [delItem, setDelItem] = useState(null);
  const [form, setForm] = useState(INMUEBLE_INIT);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const nombreArrendatario = (id) => arrendatarios.find((a) => a.id === id)?.nombre || "";
  const nombreArrendador = (id) => arrendadores.find((a) => a.id === id)?.nombre || "";

  const abrirNuevo = () => { setEditItem(null); setForm(INMUEBLE_INIT); setShowForm(true); };
  const abrirEditar = (i) => {
    setEditItem(i);
    setForm({ nombre: i.nombre, direccion: i.direccion, valorCanonBase: i.valorCanonBase, diaVencimientoPago: i.diaVencimientoPago, activo: i.activo, arrendatarioId: i.arrendatarioId || "", arrendadorId: i.arrendadorId || "", tieneAdministracion: i.tieneAdministracion, valorAdministracion: i.valorAdministracion || "", fechaInicioArriendo: i.fechaInicioArriendo || "" });
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) return;
    setSaving(true);
    // La fecha de inicio del arriendo se edita desde Arrendatarios, no aquí.
    // Si desde este formulario cambian a un arrendatario distinto del que
    // ya tenía, no tiene sentido arrastrar la fecha del inquilino anterior.
    const fechaInicioArriendo = (editItem && form.arrendatarioId === editItem.arrendatarioId) ? form.fechaInicioArriendo : "";
    const payload = { ...form, fechaInicioArriendo, valorCanonBase: Number(form.valorCanonBase) || 0, diaVencimientoPago: Number(form.diaVencimientoPago), valorAdministracion: Number(form.valorAdministracion) || 0 };
    if (editItem) await onEdit({ id: editItem.id, ...payload });
    else await onAdd(payload);
    setSaving(false);
    setShowForm(false);
    setEditItem(null);
  };

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Inmuebles</div>
          <div style={S.pageSub}>{inmuebles.length} inmuebles registrados</div>
        </div>
        <button style={S.btn("primary")} onClick={abrirNuevo}>
          <Icon name="plus" size={16} />Nuevo inmueble
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 14 }}>
        {inmuebles.map((i, idx) => (
          <div key={i.id} style={{ background: "#fff", borderRadius: 12, padding: 18, boxShadow: "0 1px 6px rgba(15,23,42,0.08)", border: `1px solid ${BLUE.border}`, borderTop: `3px solid ${BLUE.primary}` }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14, color: BLUE.text }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{i.nombre}</div>
                {i.direccion && <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>{i.direccion}</div>}
              </div>
              <div style={{ display: "flex", gap: 4 }}>
                <button style={S.btn("ghost")} onClick={() => abrirEditar(i)}><Icon name="edit" size={14} /></button>
                <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(i)}><Icon name="trash" size={14} /></button>
              </div>
            </div>
            <div style={{ marginTop: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: BLUE.primary }}>{fmt(i.valorCanonBase)}</div>
                <div style={{ fontSize: 11, color: "#64748b" }}>Paga el día {i.diaVencimientoPago}</div>
                {i.tieneAdministracion && <div style={{ fontSize: 11, color: "#7c3aed" }}>+ administración {fmt(i.valorAdministracion)}</div>}
              </div>
              <span style={S.chip(i.activo ? "#16a34a" : "#6b7280")}>{i.activo ? "Activo" : "Inactivo"}</span>
            </div>
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${BLUE.border}`, display: "flex", flexWrap: "wrap", gap: 6 }}>
              {i.arrendatarioId ? (
                <span style={S.chip(BLUE.primary)}>Arrendado a {nombreArrendatario(i.arrendatarioId)}</span>
              ) : (
                <span style={S.chip("#6b7280")}>Vacante</span>
              )}
              {i.arrendadorId ? (
                <span style={S.chip("#7c3aed")}>Arrendador: {nombreArrendador(i.arrendadorId)}</span>
              ) : (
                <span style={S.chip("#dc2626")}>Sin arrendador</span>
              )}
            </div>
          </div>
        ))}
        {inmuebles.length === 0 && (
          <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>No hay inmuebles. Agrega el primero.</div>
        )}
      </div>

      {showForm && (
        <Modal
          title={editItem ? "Editar inmueble" : "Nuevo inmueble"}
          onClose={() => { setShowForm(false); setEditItem(null); }}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => { setShowForm(false); setEditItem(null); }}>Cancelar</button>
              <button style={{ ...S.btn("primary"), opacity: saving ? 0.6 : 1 }} onClick={handleSave} disabled={saving}>
                {saving ? "Guardando…" : "Guardar"}
              </button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Nombre *</label>
            <input style={S.input} value={form.nombre} onChange={(e) => set("nombre", e.target.value)} placeholder="Ej. Local 1, Piso 2" autoFocus />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Dirección</label>
            <input style={S.input} value={form.direccion} onChange={(e) => set("direccion", e.target.value)} placeholder="Ej. Cra 5 # 10-20" />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div style={S.formGroup}>
              <label style={S.label}>Canon base *</label>
              <input style={S.input} type="number" value={form.valorCanonBase} onChange={(e) => set("valorCanonBase", e.target.value)} placeholder="0" />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Día de pago *</label>
              <input style={S.input} type="number" min={1} max={31} value={form.diaVencimientoPago} onChange={(e) => set("diaVencimientoPago", e.target.value)} />
            </div>
          </div>
          <div style={{ ...S.formGroup, display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" id="tieneAdministracion" checked={form.tieneAdministracion} onChange={(e) => set("tieneAdministracion", e.target.checked)} />
            <label htmlFor="tieneAdministracion" style={{ ...S.label, marginBottom: 0 }}>¿Tiene administración?</label>
          </div>
          {form.tieneAdministracion && (
            <div style={S.formGroup}>
              <label style={S.label}>Valor administración *</label>
              <input style={S.input} type="number" value={form.valorAdministracion} onChange={(e) => set("valorAdministracion", e.target.value)} placeholder="0" />
            </div>
          )}
          <div style={S.formGroup}>
            <label style={S.label}>Arrendador</label>
            <select style={S.select} value={form.arrendadorId} onChange={(e) => set("arrendadorId", e.target.value)}>
              <option value="">— Sin asignar —</option>
              {arrendadores.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
            </select>
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Arrendatario</label>
            <select style={S.select} value={form.arrendatarioId} onChange={(e) => set("arrendatarioId", e.target.value)}>
              <option value="">— Vacante —</option>
              {arrendatarios.filter((a) => a.activo).map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
            </select>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={form.activo} onChange={(e) => set("activo", e.target.checked)} style={{ width: 16, height: 16, accentColor: BLUE.primary }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: BLUE.text }}>Inmueble activo</span>
          </div>
        </Modal>
      )}

      {delItem && (
        <Modal
          title="Eliminar inmueble"
          onClose={() => setDelItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setDelItem(null)}>Cancelar</button>
              <button style={S.btn("danger")} onClick={async () => { await onDelete(delItem.id); setDelItem(null); }}>Eliminar</button>
            </>
          }
        >
          <p style={{ fontSize: 14, color: "#555" }}>¿Eliminar <strong>{delItem.nombre}</strong>? Esto solo es posible si no tiene contratos asociados.</p>
        </Modal>
      )}
    </div>
  );
};

// ─── Arrendatarios ────────────────────────────────────────────────────────
const ArrendatariosTab = ({ arrendatarios, inmuebles, pagos, arrendadores, cuentasCobro, historial, onAdd, onEdit, onDelete, onAsignarInmueble, onToggleActivo, onAgregarCuentaCobro, onFinalizarArriendo, onReactivar }) => {
  const isMobile = useIsMobile();
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [delItem, setDelItem] = useState(null);
  const [form, setForm] = useState(ARRENDATARIO_INIT);
  const [saving, setSaving] = useState(false);
  const [finalizarItem, setFinalizarItem] = useState(null);
  const [fechaFinalizar, setFechaFinalizar] = useState("");
  const [finalizando, setFinalizando] = useState(false);
  // Reactivar un arrendatario inactivo NO crea un contrato nuevo: abre su
  // cierre para corregir la fecha de terminación (y la de inicio / el
  // inmueble si hace falta) y recalcula en vivo el saldo hasta esa fecha,
  // con el mismo cálculo de las cuentas de cobro y de "Finalizar".
  const [reactivarItem, setReactivarItem] = useState(null);
  const [reactInmueble, setReactInmueble] = useState("");
  const [reactInicio, setReactInicio] = useState("");
  const [reactFin, setReactFin] = useState("");
  const [reactivando, setReactivando] = useState(false);
  const abrirReactivar = (a) => {
    const h = historialDe(a.id);
    const actual = inmuebleDe(a.id);
    setReactivarItem(a);
    setReactInmueble(h?.inmuebleId || actual?.id || "");
    setReactInicio(h?.fechaInicio || actual?.fechaInicioArriendo || "");
    setReactFin(h?.fechaFin || today());
  };
  const confirmarReactivar = async () => {
    const inm = inmuebles.find((i) => i.id === reactInmueble);
    if (!inm || !reactInicio || !reactFin) return;
    setReactivando(true);
    const { periodosAdeudados } = calcularEstadoCuentaCobro({ ...inm, fechaInicioArriendo: reactInicio }, reactivarItem.id, pagos, new Date(reactFin + "T00:00:00"));
    const totalPagado = pagos.filter((p) => p.arrendatarioId === reactivarItem.id).reduce((x, p) => x + valorNeto(p), 0);
    await onReactivar({
      historialId: historialDe(reactivarItem.id)?.id || null,
      datos: {
        arrendatarioId: reactivarItem.id, arrendatarioNombre: reactivarItem.nombre,
        inmuebleId: inm.id, inmuebleNombre: inm.nombre,
        fechaInicio: reactInicio, fechaFin: reactFin, totalPagado,
        saldoFinal: periodosAdeudados.reduce((x, p) => x + p.valor, 0), detalleAdeudado: periodosAdeudados,
      },
    });
    setReactivando(false);
    setReactivarItem(null);
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const inmuebleDe = (arrendatarioId) => inmuebles.find((i) => i.arrendatarioId === arrendatarioId);
  // Último registro de historial de este arrendatario (si ya finalizó un
  // arriendo antes) — se usa para reimprimir el documento de cierre y para
  // mostrar el saldo pendiente de la última vez, incluso sin inmueble activo.
  const historialDe = (arrendatarioId) =>
    historial.filter((h) => h.arrendatarioId === arrendatarioId).sort((a, b) => b.fechaFin.localeCompare(a.fechaFin))[0];
  const deudaPendiente = (arrendatarioId) => historial.find((h) => h.arrendatarioId === arrendatarioId && h.saldoFinal > 0);

  // Genera (o reutiliza, si ya existe para ese período) la cuenta de cobro:
  // número consecutivo propio y saldo anterior = todo lo facturado a este
  // arrendatario menos todo lo que ha pagado, antes de sumar el cobro nuevo.
  const generarCuenta = async (a) => {
    const inmueble = inmuebleDe(a.id);
    // Un solo barrido: `periodoActual` (el que se cobra ahora) y
    // `periodosAdeudados` (lo que ya venció sin pagar) salen del mismo
    // recorrido continuo, así que nunca pueden coincidir en el mismo mes.
    // Siempre en vivo contra los pagos reales, para que la cuenta muestre la
    // deuda de hoy (no un saldo congelado de cuando se generó la primera vez).
    const { periodosAdeudados, periodoActual: periodo } = calcularEstadoCuentaCobro(inmueble, a.id, pagos);
    const valorAdministracion = inmueble?.tieneAdministracion ? (inmueble.valorAdministracion || 0) : 0;
    const valor = (inmueble?.valorCanonBase || 0) + valorAdministracion;
    const saldoAnterior = periodosAdeudados.reduce((s, p) => s + p.valor, 0);

    let cuenta = cuentasCobro.find((c) => c.arrendatarioId === a.id && c.periodoInicio === periodo.inicio && c.periodoFin === periodo.fin);
    if (!cuenta) {
      const numero = Math.max(0, ...cuentasCobro.map((c) => c.numero)) + 1;
      cuenta = await onAgregarCuentaCobro({
        numero, arrendatarioId: a.id, inmuebleId: inmueble?.id || "",
        periodoInicio: periodo.inicio, periodoFin: periodo.fin,
        valor, valorAdministracion, saldoAnterior, fechaEmision: today(), fechaVencimiento: periodo.fin,
      });
    }
    if (!cuenta) return;

    generarCuentaCobro({
      numero: cuenta.numero, arrendatario: a, inmueble,
      arrendador: arrendadores.find((ar) => ar.id === inmueble?.arrendadorId),
      periodo: { inicio: cuenta.periodoInicio, fin: cuenta.periodoFin },
      valor: cuenta.valor, valorAdministracion: cuenta.valorAdministracion, periodosAdeudados, fechaEmision: cuenta.fechaEmision,
    });
  };

  // Abre el modal de finalización con la fecha de hoy por defecto — editable,
  // por si el cierre es con otra fecha (ej. se registra unos días después).
  const abrirFinalizar = (a) => { setFinalizarItem(a); setFechaFinalizar(today()); };

  // Reimprime el documento de cierre (Paz y Salvo o Cuenta de cobro final) de
  // un arrendatario que ya finalizó su arriendo antes — a partir de lo que
  // quedó guardado en Histórico, no de un recálculo nuevo (ese arriendo ya
  // terminó, el inmueble puede incluso tener otro arrendatario ahora).
  const reimprimirDocumentoFinal = (a) => {
    const h = historialDe(a.id);
    if (!h) return;
    const inmueble = inmuebles.find((i) => i.id === h.inmuebleId) || { nombre: h.inmuebleNombre };
    const arrendador = arrendadores.find((ar) => ar.id === inmueble?.arrendadorId);
    const totalPagado = pagos.filter((p) => p.arrendatarioId === a.id).reduce((s, p) => s + valorNeto(p), 0);
    generarDocumentoFinalizacion({
      arrendatario: a, inmueble, arrendador,
      fechaInicio: h.fechaInicio, fechaFin: h.fechaFin, totalPagado,
      periodosAdeudados: h.saldoFinal > 0 ? [{ periodoInicio: h.fechaInicio, periodoFin: h.fechaFin, valor: h.saldoFinal }] : [],
    });
  };

  // Calcula el saldo pendiente hasta la fecha de finalización elegida (mismo
  // cálculo en vivo que la cuenta de cobro, cortado en esa fecha en vez de
  // hoy), guarda el registro en Histórico, libera el inmueble y marca al
  // arrendatario Inactivo — y genera el documento de cierre correspondiente.
  const confirmarFinalizar = async () => {
    const a = finalizarItem;
    const inmueble = inmuebleDe(a?.id);
    if (!a || !inmueble || !fechaFinalizar) return;
    setFinalizando(true);
    const fechaFinDate = new Date(fechaFinalizar + "T00:00:00");
    const { periodosAdeudados } = calcularEstadoCuentaCobro(inmueble, a.id, pagos, fechaFinDate);
    const totalPagado = pagos.filter((p) => p.arrendatarioId === a.id).reduce((s, p) => s + valorNeto(p), 0);
    const saldoFinal = periodosAdeudados.reduce((s, p) => s + p.valor, 0);
    const arrendador = arrendadores.find((ar) => ar.id === inmueble.arrendadorId);
    await onFinalizarArriendo({
      arrendatarioId: a.id, arrendatarioNombre: a.nombre,
      inmuebleId: inmueble.id, inmuebleNombre: inmueble.nombre,
      fechaInicio: inmueble.fechaInicioArriendo || "", fechaFin: fechaFinalizar,
      totalPagado, saldoFinal, detalleAdeudado: periodosAdeudados,
    });
    generarDocumentoFinalizacion({
      arrendatario: a, inmueble, arrendador,
      fechaInicio: inmueble.fechaInicioArriendo, fechaFin: fechaFinalizar, totalPagado, periodosAdeudados,
    });
    setFinalizando(false);
    setFinalizarItem(null);
  };

  const abrirNuevo = () => { setEditItem(null); setForm(ARRENDATARIO_INIT); setShowForm(true); };
  const abrirEditar = (a) => {
    setEditItem(a);
    const inm = inmuebleDe(a.id);
    setForm({ nombre: a.nombre, telefono: a.telefono, documento: a.documento, inmuebleId: inm?.id || "", activo: a.activo, fechaInicioArriendo: inm?.fechaInicioArriendo || "" });
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) return;
    setSaving(true);
    const { inmuebleId, fechaInicioArriendo, ...datos } = form;
    let id = editItem?.id;
    if (editItem) await onEdit({ id: editItem.id, ...datos });
    else id = await onAdd(datos);
    if (id) await onAsignarInmueble(id, inmuebleId, fechaInicioArriendo);
    setSaving(false);
    setShowForm(false);
    setEditItem(null);
  };

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Arrendatarios</div>
          <div style={S.pageSub}>{arrendatarios.length} arrendatarios registrados</div>
        </div>
        <button style={S.btn("primary")} onClick={abrirNuevo}>
          <Icon name="plus" size={16} />Nuevo arrendatario
        </button>
      </div>

      {isMobile ? (
        <div>
          {arrendatarios.map((a, idx) => (
            <div key={a.id} style={cardS}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{a.nombre}</div>
                <button
                  onClick={() => onToggleActivo(a)}
                  style={{ ...S.chip(a.activo ? "#16a34a" : "#9ca3af"), border: "none", cursor: "pointer", fontWeight: 700, flexShrink: 0 }}
                >
                  {a.activo ? "Activo" : "Inactivo"}
                </button>
              </div>
              {(a.telefono || a.documento) && (
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 4 }}>
                  {[a.telefono, a.documento].filter(Boolean).join(" · ")}
                </div>
              )}
              <div style={{ marginTop: 8 }}>
                {inmuebleDe(a.id) ? <span style={S.chip(BLUE.primary)}>{inmuebleDe(a.id).nombre}</span> : <span style={{ fontSize: 12.5, color: "#ccc" }}>Sin inmueble</span>}
                {!inmuebleDe(a.id) && deudaPendiente(a.id) && (
                  <span style={S.chip("#dc2626")}>Debe {fmt(deudaPendiente(a.id).saldoFinal)}</span>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12, paddingTop: 10, borderTop: `1px solid ${BLUE.border}` }}>
                {inmuebleDe(a.id) && (
                  <>
                    <button style={{ ...S.btn("secondary"), flex: 1 }} onClick={() => generarCuenta(a)}>Generar</button>
                    <button style={{ ...S.btn("secondary"), color: "#dc2626" }} onClick={() => abrirFinalizar(a)}>Finalizar</button>
                  </>
                )}
                {!inmuebleDe(a.id) && historialDe(a.id) && (
                  <button style={{ ...S.btn("secondary"), flex: 1 }} onClick={() => reimprimirDocumentoFinal(a)}>Generar</button>
                )}
                {!a.activo && <button style={{ ...S.btn("secondary"), color: "#16a34a" }} onClick={() => abrirReactivar(a)}>Reactivar</button>}
                <button style={S.btn("ghost")} onClick={() => abrirEditar(a)}><Icon name="edit" size={14} /></button>
                <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(a)}><Icon name="trash" size={14} /></button>
              </div>
            </div>
          ))}
          {arrendatarios.length === 0 && (
            <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>No hay arrendatarios. Agrega el primero.</div>
          )}
        </div>
      ) : (
      <div style={S.tableWrap}>
        <div style={{ ...S.tableHead, gridTemplateColumns: "40px 1.3fr 0.9fr 0.9fr 1.1fr 320px" }}>
          <div>#</div><div>Nombre</div><div>Teléfono</div><div>Documento</div><div>Inmueble</div><div></div>
        </div>
        {arrendatarios.map((a, idx) => (
          <div key={a.id} style={{ ...S.tableRow, gridTemplateColumns: "40px 1.3fr 0.9fr 0.9fr 1.1fr 320px" }}>
            <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
            <div style={{ fontWeight: 600, color: BLUE.text }}>{a.nombre}</div>
            <div style={{ color: a.telefono ? "inherit" : "#ccc" }}>{a.telefono || "—"}</div>
            <div style={{ color: a.documento ? "inherit" : "#ccc" }}>{a.documento || "—"}</div>
            <div>
              {inmuebleDe(a.id) ? <span style={S.chip(BLUE.primary)}>{inmuebleDe(a.id).nombre}</span> : <span style={{ color: "#ccc" }}>Sin inmueble</span>}
              {!inmuebleDe(a.id) && deudaPendiente(a.id) && (
                <span style={S.chip("#dc2626")}>Debe {fmt(deudaPendiente(a.id).saldoFinal)}</span>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
              <button
                onClick={() => onToggleActivo(a)}
                title={a.activo ? "Clic para desactivar" : "Clic para activar"}
                style={{ ...S.chip(a.activo ? "#16a34a" : "#9ca3af"), border: "none", cursor: "pointer", fontWeight: 700 }}
              >
                {a.activo ? "Activo" : "Inactivo"}
              </button>
              {inmuebleDe(a.id) && <button style={S.btn("secondary")} onClick={() => generarCuenta(a)}>Generar</button>}
              {inmuebleDe(a.id) && <button style={{ ...S.btn("secondary"), color: "#dc2626" }} onClick={() => abrirFinalizar(a)}>Finalizar</button>}
              {!inmuebleDe(a.id) && historialDe(a.id) && <button style={S.btn("secondary")} onClick={() => reimprimirDocumentoFinal(a)}>Generar</button>}
              {!a.activo && <button style={{ ...S.btn("secondary"), color: "#16a34a" }} onClick={() => abrirReactivar(a)}>Reactivar</button>}
              <button style={S.btn("ghost")} onClick={() => abrirEditar(a)}><Icon name="edit" size={14} /></button>
              <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(a)}><Icon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
        {arrendatarios.length === 0 && (
          <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>No hay arrendatarios. Agrega el primero.</div>
        )}
      </div>
      )}

      {showForm && (
        <Modal
          title={editItem ? "Editar arrendatario" : "Nuevo arrendatario"}
          onClose={() => { setShowForm(false); setEditItem(null); }}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => { setShowForm(false); setEditItem(null); }}>Cancelar</button>
              <button style={{ ...S.btn("primary"), opacity: saving ? 0.6 : 1 }} onClick={handleSave} disabled={saving}>
                {saving ? "Guardando…" : "Guardar"}
              </button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Nombre *</label>
            <input style={S.input} value={form.nombre} onChange={(e) => set("nombre", e.target.value)} placeholder="Nombre completo" autoFocus />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Teléfono</label>
            <input style={S.input} value={form.telefono} onChange={(e) => set("telefono", e.target.value)} placeholder="Ej. 3001234567" />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Documento</label>
            <input style={S.input} value={form.documento} onChange={(e) => set("documento", e.target.value)} placeholder="Cédula / NIT" />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Inmueble que arrienda</label>
            <select style={S.select} value={form.inmuebleId} onChange={(e) => set("inmuebleId", e.target.value)}>
              <option value="">— Ninguno —</option>
              {inmuebles.map((i) => <option key={i.id} value={i.id}>{i.nombre}{i.direccion ? ` — ${i.direccion}` : ""}</option>)}
            </select>
          </div>
          {form.inmuebleId && (
            <div style={S.formGroup}>
              <label style={S.label}>Fecha de inicio del arriendo</label>
              <input style={S.input} type="date" value={form.fechaInicioArriendo} onChange={(e) => set("fechaInicioArriendo", e.target.value)} />
              <div style={{ fontSize: 11, color: "#9aa8c7", marginTop: 4 }}>Evita que se marque como atrasado si todavía no hace su primer pago.</div>
            </div>
          )}
        </Modal>
      )}

      {delItem && (
        <Modal
          title="Eliminar arrendatario"
          onClose={() => setDelItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setDelItem(null)}>Cancelar</button>
              <button style={S.btn("danger")} onClick={async () => { await onDelete(delItem.id); setDelItem(null); }}>Eliminar</button>
            </>
          }
        >
          <p style={{ fontSize: 14, color: "#555" }}>¿Eliminar <strong>{delItem.nombre}</strong>? Esto solo es posible si no tiene contratos asociados.</p>
        </Modal>
      )}

      {reactivarItem && (() => {
        const inm = inmuebles.find((i) => i.id === reactInmueble);
        const valido = inm && reactInicio && reactFin && reactFin >= reactInicio;
        const calculo = valido ? calcularEstadoCuentaCobro({ ...inm, fechaInicioArriendo: reactInicio }, reactivarItem.id, pagos, new Date(reactFin + "T00:00:00")) : null;
        const adeudados = calculo?.periodosAdeudados || [];
        const totalDeuda = adeudados.reduce((x, p) => x + p.valor, 0);
        const totalPagado = pagos.filter((p) => p.arrendatarioId === reactivarItem.id).reduce((x, p) => x + valorNeto(p), 0);
        return (
          <Modal
            title={`Reactivar — ${reactivarItem.nombre}`}
            onClose={() => setReactivarItem(null)}
            footer={
              <>
                <button style={S.btn("secondary")} onClick={() => setReactivarItem(null)}>Cancelar</button>
                <button style={{ ...S.btn("primary"), opacity: reactivando || !valido ? 0.6 : 1 }} onClick={confirmarReactivar} disabled={reactivando || !valido}>
                  {reactivando ? "Guardando…" : "Guardar y recalcular"}
                </button>
              </>
            }
          >
            <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 12, lineHeight: 1.5 }}>
              No es un contrato nuevo: corrige la fecha de terminación de su arriendo y recalcula lo que debe hasta esa fecha.
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Inmueble que arrendaba</label>
              <select style={S.select} value={reactInmueble} onChange={(e) => setReactInmueble(e.target.value)}>
                <option value="">— Elige —</option>
                {inmuebles.map((i) => <option key={i.id} value={i.id}>{i.nombre}{i.direccion ? ` — ${i.direccion}` : ""}</option>)}
              </select>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div style={S.formGroup}>
                <label style={S.label}>Inicio del arriendo</label>
                <input style={S.input} type="date" value={reactInicio} onChange={(e) => setReactInicio(e.target.value)} />
              </div>
              <div style={S.formGroup}>
                <label style={S.label}>Fecha de terminación</label>
                <input style={S.input} type="date" value={reactFin} onChange={(e) => setReactFin(e.target.value)} autoFocus />
              </div>
            </div>
            <div style={{ fontWeight: 700, fontSize: 13, color: BLUE.text, margin: "6px 0" }}>Recálculo de saldos</div>
            {!calculo && <div style={{ fontSize: 12.5, color: "#94a3b8" }}>{reactFin && reactInicio && reactFin < reactInicio ? "La terminación no puede ser antes del inicio." : "Elige el inmueble y las fechas para calcular."}</div>}
            {calculo && (
              <div style={{ background: "#f8faff", border: `1px solid ${BLUE.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Total pagado</span><strong>{fmt(totalPagado)}</strong></div>
                {adeudados.map((p) => (
                  <div key={p.periodoFin} style={{ display: "flex", justifyContent: "space-between", color: "#dc2626", marginTop: 4 }}>
                    <span>Debe {fmtDate(p.periodoInicio)} a {fmtDate(p.periodoFin)}</span><span>{fmt(p.valor)}</span>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, paddingTop: 8, borderTop: `1px solid ${BLUE.border}` }}>
                  <span style={{ fontWeight: 700 }}>Saldo pendiente al {fmtDate(reactFin)}</span>
                  <strong style={{ color: totalDeuda > 0 ? "#dc2626" : "#16a34a" }}>{totalDeuda > 0 ? fmt(totalDeuda) : "Paz y salvo"}</strong>
                </div>
                <div style={{ fontSize: 11.5, color: "#9aa8c7", marginTop: 6 }}>Canon de {inm.nombre}: {fmt((inm.valorCanonBase || 0) + (inm.tieneAdministracion ? (inm.valorAdministracion || 0) : 0))} al mes.</div>
              </div>
            )}
          </Modal>
        );
      })()}

      {finalizarItem && (
        <Modal
          title={`Finalizar arriendo — ${finalizarItem.nombre}`}
          onClose={() => setFinalizarItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setFinalizarItem(null)}>Cancelar</button>
              <button style={{ ...S.btn("danger"), opacity: finalizando ? 0.6 : 1 }} onClick={confirmarFinalizar} disabled={finalizando}>
                {finalizando ? "Procesando…" : "Finalizar y generar documento"}
              </button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Fecha de finalización *</label>
            <input style={S.input} type="date" value={fechaFinalizar} onChange={(e) => setFechaFinalizar(e.target.value)} autoFocus />
          </div>
          <p style={{ fontSize: 12.5, color: "#64748b", lineHeight: 1.5 }}>
            Se calculará el saldo pendiente hasta esta fecha y se generará el documento de cierre: <strong>Paz y Salvo</strong> si no debe nada, o <strong>Cuenta de cobro final</strong> si todavía debe algo.
            El inmueble <strong>{inmuebleDe(finalizarItem.id)?.nombre}</strong> quedará vacante y este arrendatario pasará a <strong>Inactivo</strong>. Este período quedará guardado en Histórico.
          </p>
        </Modal>
      )}
    </div>
  );
};

// ─── Pagos ────────────────────────────────────────────────────────────────
// Helpers de fecha en hora local (nunca `new Date(isoString)` directo: en
// UTC-5 eso corre la fecha un día para atrás al leer getMonth()/getDate()).
const parseISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const toISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const sumarDias = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
// Fin de un período que arranca en `iso` y dura exactamente un mes calendario.
// OJO con setMonth()+setDate(-1) a secas: para días 29-31 que no existen en
// el mes siguiente, el desborde de setMonth() ya avanza más de lo debido
// (ej. 31 ene: setMonth(feb) desborda a marzo porque feb solo tiene 28,
// y restar 1 día después no alcanza a corregirlo — daba 2 mar en vez de
// 28 feb). Si el día no existe en el mes siguiente, el fin del período es
// directamente el último día de ese mes, sin restar nada más.
const finDeUnMes = (iso) => {
  const d = parseISO(iso);
  const anio = d.getFullYear(), mes = d.getMonth(), dia = d.getDate();
  const mesSig = mes + 1;
  const ultimoDiaMesSig = new Date(anio, mesSig + 1, 0).getDate();
  if (dia > ultimoDiaMesSig) return toISO(new Date(anio, mesSig, ultimoDiaMesSig));
  const fin = new Date(anio, mesSig, dia);
  fin.setDate(fin.getDate() - 1);
  return toISO(fin);
};

const PagosTab = ({ pagos, inmuebles, arrendatarios, arrendadores, onAdd, onEdit, onDelete, onAsignarNumero }) => {
  const isMobile = useIsMobile();
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [delItem, setDelItem] = useState(null);
  const [form, setForm] = useState(PAGO_INIT);
  const [saving, setSaving] = useState(false);
  const [errForm, setErrForm] = useState("");
  const [ordenFecha, setOrdenFecha] = useState("desc");
  const [filtroArrendatario, setFiltroArrendatario] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const pagosOrdenados = [...pagos]
    .filter((p) => !filtroArrendatario || p.arrendatarioId === filtroArrendatario)
    .sort((a, b) =>
      ordenFecha === "desc" ? b.fechaPago.localeCompare(a.fechaPago) : a.fechaPago.localeCompare(b.fechaPago)
    );

  const arrendatariosOrdenados = [...arrendatarios].sort((a, b) => a.nombre.localeCompare(b.nombre));

  const nombreInmueble = (id) => inmuebles.find((i) => i.id === id)?.nombre || "—";
  const nombreArr = (id) => arrendatarios.find((a) => a.id === id)?.nombre || "—";

  const abrirNuevo = () => { setEditItem(null); setForm(PAGO_INIT); setErrForm(""); setShowForm(true); };
  const abrirEditar = (p) => {
    setEditItem(p);
    setForm({
      inmuebleId: p.inmuebleId, arrendatarioId: p.arrendatarioId, fechaPago: p.fechaPago,
      periodoInicio: p.periodoInicio, periodoFin: p.periodoFin, valor: p.valor, valorAdministracion: p.valorAdministracion || "", metodo: p.metodo, estado: p.estado,
      descuentos: (p.descuentos || []).map((d) => ({ monto: d.monto, concepto: d.concepto })),
    });
    setErrForm("");
    setShowForm(true);
  };

  // Al elegir el arrendatario: si ya tiene pagos registrados, sugiere el
  // período siguiente al del último (el que cubre la fecha más reciente),
  // sin importar el orden en que se hayan capturado. Si es su primer pago,
  // usa el día de vencimiento del inmueble para armar el período del mes en
  // curso, como antes. Todo queda editable, incluido el monto.
  const seleccionarArrendatario = (arrendatarioId) => {
    const inm = inmuebles.find((i) => i.arrendatarioId === arrendatarioId);
    const pagosArr = pagos.filter((p) => p.arrendatarioId === arrendatarioId);
    const ultimoPago = pagosArr.length
      ? pagosArr.reduce((mas, p) => (p.periodoFin > mas.periodoFin ? p : mas))
      : null;

    let periodoInicio = "", periodoFin = "";
    if (ultimoPago) {
      periodoInicio = sumarDias(ultimoPago.periodoFin, 1);
      periodoFin = finDeUnMes(periodoInicio);
    } else if (inm?.diaVencimientoPago) {
      const hoy = new Date();
      const ultimoDiaMes = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
      const diaVence = Math.min(inm.diaVencimientoPago, ultimoDiaMes);
      const fin = new Date(hoy.getFullYear(), hoy.getMonth(), diaVence);
      const inicio = new Date(fin.getFullYear(), fin.getMonth() - 1, fin.getDate() + 1);
      periodoInicio = toISO(inicio);
      periodoFin = toISO(fin);
    }
    const admin = inm?.tieneAdministracion ? (inm.valorAdministracion || 0) : 0;
    const valorSugerido = (inm?.valorCanonBase || 0) + admin;
    setForm((f) => ({ ...f, arrendatarioId, inmuebleId: inm?.id || "", valor: valorSugerido || "", valorAdministracion: admin || "", periodoInicio, periodoFin }));
  };

  const handleSave = async () => {
    if (!form.arrendatarioId) { setErrForm("Elige el arrendatario"); return; }
    if (!form.inmuebleId) { setErrForm("Este arrendatario no tiene un inmueble asignado. Asígnalo primero en Arrendatarios."); return; }
    if (!form.periodoInicio || !form.periodoFin) { setErrForm("Elige la fecha de inicio y fin del período"); return; }
    if (form.periodoFin < form.periodoInicio) { setErrForm("La fecha fin no puede ser antes que la fecha inicio"); return; }
    if (form.periodoFin < finDeUnMes(form.periodoInicio)) { setErrForm("El período no puede ser menor a un mes"); return; }
    const seCruza = pagos.some((p) =>
      p.arrendatarioId === form.arrendatarioId &&
      (!editItem || p.id !== editItem.id) &&
      form.periodoInicio <= p.periodoFin && p.periodoInicio <= form.periodoFin
    );
    if (seCruza) { setErrForm("Ese período se cruza con un pago que ya está registrado para este arrendatario"); return; }
    if (!form.valor) { setErrForm("Escribe el valor"); return; }
    const filasDescuento = form.descuentos || [];
    for (let i = 0; i < filasDescuento.length; i++) {
      const d = filasDescuento[i];
      const tieneMonto = Number(d.monto) > 0;
      const tieneConcepto = String(d.concepto || "").trim() !== "";
      if (tieneMonto !== tieneConcepto) { setErrForm(`Descuento ${i + 1}: escribe el monto y el concepto, o quita la fila`); return; }
    }
    const descuentos = limpiarDescuentos(filasDescuento);
    setSaving(true);
    setErrForm("");
    if (editItem) await onEdit({ id: editItem.id, ...form, descuentos, conservarDescuentos: (editItem.descuentos || []).length > 0 });
    else await onAdd({ ...form, descuentos });
    setSaving(false);
    setShowForm(false);
    setEditItem(null);
  };

  const generar = async (pago) => {
    let numeroComprobante = pago.numeroComprobante;
    if (!numeroComprobante) {
      numeroComprobante = siguienteNumeroComprobante(pagos, pago.fechaPago);
      await onAsignarNumero(pago.id, numeroComprobante);
    }
    const inmueble = inmuebles.find((i) => i.id === pago.inmuebleId);
    generarComprobante({
      pago,
      numeroComprobante,
      inmueble,
      arrendatario: arrendatarios.find((a) => a.id === pago.arrendatarioId),
      arrendador: arrendadores.find((a) => a.id === inmueble?.arrendadorId),
    });
  };

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Pagos</div>
          <div style={S.pageSub}>
            {filtroArrendatario ? `${pagosOrdenados.length} de ${pagos.length} pagos` : `${pagos.length} pagos registrados`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={S.btn("secondary")} onClick={() => setOrdenFecha((o) => (o === "desc" ? "asc" : "desc"))}>
            Fecha de pago {ordenFecha === "desc" ? "↓ recientes primero" : "↑ antiguos primero"}
          </button>
          <button style={S.btn("primary")} onClick={abrirNuevo}>
            <Icon name="plus" size={16} />Registrar pago
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 16, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "#64748b" }}>Arrendatario:</span>
        <select style={{ ...S.select, width: 220 }} value={filtroArrendatario} onChange={(e) => setFiltroArrendatario(e.target.value)}>
          <option value="">Todos</option>
          {arrendatariosOrdenados.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
        {filtroArrendatario && (
          <button style={S.btn("ghost")} onClick={() => setFiltroArrendatario("")}>Quitar filtro</button>
        )}
      </div>

      {isMobile ? (
        <div>
          {pagosOrdenados.map((p, idx) => (
            <div key={p.id} style={cardS}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{nombreInmueble(p.inmuebleId)}</div>
                  <div style={{ fontSize: 12.5, color: "#64748b" }}>{nombreArr(p.arrendatarioId)}</div>
                </div>
                <div style={{ fontWeight: 700, color: BLUE.primary, fontSize: 15 }}>{fmt(p.valor)}</div>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Fecha de pago</span>
                <span style={{ fontSize: 12.5 }}>{fmtDate(p.fechaPago)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Período</span>
                <span style={{ fontSize: 12.5 }}>{fmtDate(p.periodoInicio)} – {fmtDate(p.periodoFin)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Medio de pago</span>
                <span style={{ fontSize: 12.5 }}>{METODOS_LABEL[p.metodo] || p.metodo}</span>
              </div>
              {(p.descuentos || []).map((d, k) => (
                <div key={k} style={cardRowS}>
                  <span style={cardLabelS}>Descuento</span>
                  <span style={{ fontSize: 12.5, color: "#b45309" }}>{d.concepto}: −{fmt(d.monto)}</span>
                </div>
              ))}
              <div style={{ display: "flex", gap: 8, marginTop: 12, paddingTop: 10, borderTop: `1px solid ${BLUE.border}` }}>
                <button style={{ ...S.btn("secondary"), flex: 1 }} onClick={() => generar(p)}>Generar</button>
                <button style={S.btn("ghost")} onClick={() => abrirEditar(p)}><Icon name="edit" size={14} /></button>
                <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(p)}><Icon name="trash" size={14} /></button>
              </div>
            </div>
          ))}
          {pagosOrdenados.length === 0 && (
            <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>
              {filtroArrendatario ? "Este arrendatario no tiene pagos registrados." : "No hay pagos registrados todavía."}
            </div>
          )}
        </div>
      ) : (
      <div style={{ ...S.tableWrap, overflowX: "auto" }}>
        <div style={{ ...S.tableHead, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 1.2fr 0.9fr 0.9fr 170px", minWidth: 900 }}>
          <div>#</div><div>Inmueble</div><div>Arrendatario</div><div>Fecha de pago</div><div>Período</div><div>Valor</div><div>Medio</div><div></div>
        </div>
        {pagosOrdenados.map((p, idx) => (
          <div key={p.id} style={{ ...S.tableRow, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 1.2fr 0.9fr 0.9fr 170px", minWidth: 900 }}>
            <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
            <div style={{ fontWeight: 600, color: BLUE.text }}>{nombreInmueble(p.inmuebleId)}</div>
            <div>{nombreArr(p.arrendatarioId)}</div>
            <div style={{ fontSize: 12.5 }}>{fmtDate(p.fechaPago)}</div>
            <div style={{ fontSize: 12.5 }}>{fmtDate(p.periodoInicio)} – {fmtDate(p.periodoFin)}</div>
            <div>
              {fmt(p.valor)}
              {(p.descuentos || []).length > 0 && (
                <div style={{ fontSize: 11, color: "#b45309" }} title={p.descuentos.map((d) => `${d.concepto}: ${fmt(d.monto)}`).join(" · ")}>
                  − desc. {fmt(p.descuentos.reduce((t, d) => t + (d.monto || 0), 0))}
                </div>
              )}
            </div>
            <div>{METODOS_LABEL[p.metodo] || p.metodo}</div>
            <div style={{ display: "flex", gap: 4 }}>
              <button style={S.btn("secondary")} onClick={() => generar(p)}>Generar</button>
              <button style={S.btn("ghost")} onClick={() => abrirEditar(p)}><Icon name="edit" size={14} /></button>
              <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(p)}><Icon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
        {pagosOrdenados.length === 0 && (
          <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>
            {filtroArrendatario ? "Este arrendatario no tiene pagos registrados." : "No hay pagos registrados todavía."}
          </div>
        )}
      </div>
      )}

      {showForm && (
        <Modal
          title={editItem ? "Editar pago" : "Registrar pago"}
          onClose={() => { setShowForm(false); setEditItem(null); }}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => { setShowForm(false); setEditItem(null); }}>Cancelar</button>
              <button style={{ ...S.btn("primary"), opacity: saving ? 0.6 : 1 }} onClick={handleSave} disabled={saving}>
                {saving ? "Guardando…" : "Guardar"}
              </button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Arrendatario *</label>
            <select style={S.select} value={form.arrendatarioId} onChange={(e) => seleccionarArrendatario(e.target.value)}>
              <option value="">Selecciona…</option>
              {arrendatarios.filter((a) => a.activo).map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
            </select>
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Inmueble</label>
            {form.arrendatarioId ? (
              form.inmuebleId ? (
                <div style={{ ...S.input, background: "#f8faff", color: BLUE.text, fontWeight: 600, display: "flex", alignItems: "center" }}>
                  {nombreInmueble(form.inmuebleId)}
                </div>
              ) : (
                <div style={{ ...S.input, background: "#fef2f2", color: "#dc2626", fontSize: 12.5, display: "flex", alignItems: "center", border: "1px solid #fecaca" }}>
                  Este arrendatario no tiene inmueble asignado
                </div>
              )
            ) : (
              <div style={{ ...S.input, background: "#f8faff", color: "#aaa", display: "flex", alignItems: "center" }}>
                Elige primero el arrendatario
              </div>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div style={S.formGroup}>
              <label style={S.label}>Período — inicio *</label>
              <input style={S.input} type="date" value={form.periodoInicio} onChange={(e) => set("periodoInicio", e.target.value)} />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Período — fin *</label>
              <input style={S.input} type="date" value={form.periodoFin} onChange={(e) => set("periodoFin", e.target.value)} />
            </div>
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Fecha de pago *</label>
            <input style={S.input} type="date" value={form.fechaPago} onChange={(e) => set("fechaPago", e.target.value)} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div style={S.formGroup}>
              <label style={S.label}>Valor *</label>
              <input style={S.input} type="number" value={form.valor} onChange={(e) => set("valor", e.target.value)} placeholder="0" />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Medio de pago</label>
              <select style={S.select} value={form.metodo} onChange={(e) => set("metodo", e.target.value)}>
                <option value="efectivo">Efectivo</option>
                <option value="transferencia">Transferencia</option>
                <option value="pse">PSE</option>
              </select>
            </div>
          </div>
          {inmuebles.find((i) => i.id === form.inmuebleId)?.tieneAdministracion && (
            <div style={S.formGroup}>
              <label style={S.label}>De los cuales, administración</label>
              <input style={S.input} type="number" value={form.valorAdministracion} onChange={(e) => set("valorAdministracion", e.target.value)} placeholder="0" />
            </div>
          )}
          <div style={{ ...S.formGroup, display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              id="conDescuento"
              checked={(form.descuentos || []).length > 0}
              onChange={(e) => set("descuentos", e.target.checked ? [{ monto: "", concepto: "" }] : [])}
            />
            <label htmlFor="conDescuento" style={{ ...S.label, marginBottom: 0 }}>Aplicar descuento</label>
          </div>
          {(form.descuentos || []).length > 0 && (
            <div style={S.formGroup}>
              {form.descuentos.map((d, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr auto", gap: 10, alignItems: "end", marginBottom: 8 }}>
                  <div>
                    <label style={S.label}>{`Descuento ${i + 1} — monto`}</label>
                    <input
                      style={S.input}
                      type="number"
                      value={d.monto}
                      placeholder="0"
                      onChange={(e) => set("descuentos", form.descuentos.map((x, j) => (j === i ? { ...x, monto: e.target.value } : x)))}
                    />
                  </div>
                  <div>
                    <label style={S.label}>Concepto</label>
                    <input
                      style={S.input}
                      type="text"
                      value={d.concepto}
                      placeholder="Ej. reparación, pronto pago…"
                      onChange={(e) => set("descuentos", form.descuentos.map((x, j) => (j === i ? { ...x, concepto: e.target.value } : x)))}
                    />
                  </div>
                  <button
                    type="button"
                    style={{ ...S.btn("ghost"), color: "#dc2626", marginBottom: 2 }}
                    title="Quitar este descuento"
                    onClick={() => set("descuentos", form.descuentos.filter((_, j) => j !== i))}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              ))}
              {form.descuentos.length < MAX_DESCUENTOS_PAGO && (
                <button type="button" style={S.btn("secondary")} onClick={() => set("descuentos", [...form.descuentos, { monto: "", concepto: "" }])}>
                  <Icon name="plus" size={14} />Agregar otro descuento
                </button>
              )}
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 8 }}>
                Total descuentos: {fmt(form.descuentos.reduce((t, d) => t + (Number(d.monto) || 0), 0))}
              </div>
            </div>
          )}
          <div style={S.formGroup}>
            <label style={S.label}>Estado</label>
            <select style={S.select} value={form.estado} onChange={(e) => set("estado", e.target.value)}>
              <option value="pagado">Pagado</option>
              <option value="parcial">Pago parcial</option>
              <option value="pendiente">Pendiente</option>
            </select>
          </div>
          {errForm && <p style={{ color: "#dc2626", fontSize: 13 }}>{errForm}</p>}
        </Modal>
      )}

      {delItem && (
        <Modal
          title="Eliminar pago"
          onClose={() => setDelItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setDelItem(null)}>Cancelar</button>
              <button style={S.btn("danger")} onClick={async () => { await onDelete(delItem.id); setDelItem(null); }}>Eliminar</button>
            </>
          }
        >
          <p style={{ fontSize: 14, color: "#555" }}>¿Eliminar este pago de {nombreInmueble(delItem.inmuebleId)}?</p>
        </Modal>
      )}
    </div>
  );
};

// ─── Arrendadores ─────────────────────────────────────────────────────────
const ArrendadoresTab = ({ arrendadores, inmuebles, onAdd, onEdit, onDelete }) => {
  const isMobile = useIsMobile();
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [delItem, setDelItem] = useState(null);
  const [form, setForm] = useState(ARRENDADOR_INIT);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const cantidadInmuebles = (arrendadorId) => inmuebles.filter((i) => i.arrendadorId === arrendadorId).length;

  const abrirNuevo = () => { setEditItem(null); setForm(ARRENDADOR_INIT); setShowForm(true); };
  const abrirEditar = (a) => {
    setEditItem(a);
    setForm({ nombre: a.nombre, documento: a.documento, telefono: a.telefono, direccion: a.direccion, cuentaBancaria: a.cuentaBancaria, responsableIva: a.responsableIva });
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) return;
    setSaving(true);
    if (editItem) await onEdit({ id: editItem.id, ...form });
    else await onAdd(form);
    setSaving(false);
    setShowForm(false);
    setEditItem(null);
  };

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Arrendadores</div>
          <div style={S.pageSub}>{arrendadores.length} registrados — cada inmueble elige a cuál pertenece</div>
        </div>
        <button style={S.btn("primary")} onClick={abrirNuevo}>
          <Icon name="plus" size={16} />Nuevo arrendador
        </button>
      </div>

      {isMobile ? (
        <div>
          {arrendadores.map((a, idx) => (
            <div key={a.id} style={cardS}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{a.nombre}</div>
                  {(a.telefono || a.documento) && <div style={{ fontSize: 12.5, color: "#64748b" }}>{[a.telefono, a.documento].filter(Boolean).join(" · ")}</div>}
                </div>
                <span style={S.chip(BLUE.primary)}>{cantidadInmuebles(a.id)} inmueble{cantidadInmuebles(a.id) === 1 ? "" : "s"}</span>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12, paddingTop: 10, borderTop: `1px solid ${BLUE.border}` }}>
                <button style={{ ...S.btn("secondary"), flex: 1 }} onClick={() => abrirEditar(a)}><Icon name="edit" size={14} />Editar</button>
                <button style={{ ...S.btn("danger"), flex: 1 }} onClick={() => setDelItem(a)}><Icon name="trash" size={14} />Eliminar</button>
              </div>
            </div>
          ))}
          {arrendadores.length === 0 && (
            <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>No hay arrendadores. Agrega el primero.</div>
          )}
        </div>
      ) : (
      <div style={S.tableWrap}>
        <div style={{ ...S.tableHead, gridTemplateColumns: "40px 1.2fr 0.9fr 0.9fr 100px 100px" }}>
          <div>#</div><div>Nombre</div><div>Teléfono</div><div>Documento</div><div>Inmuebles</div><div></div>
        </div>
        {arrendadores.map((a, idx) => (
          <div key={a.id} style={{ ...S.tableRow, gridTemplateColumns: "40px 1.2fr 0.9fr 0.9fr 100px 100px" }}>
            <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
            <div style={{ fontWeight: 600, color: BLUE.text }}>{a.nombre}</div>
            <div style={{ color: a.telefono ? "inherit" : "#ccc" }}>{a.telefono || "—"}</div>
            <div style={{ color: a.documento ? "inherit" : "#ccc" }}>{a.documento || "—"}</div>
            <div><span style={S.chip(BLUE.primary)}>{cantidadInmuebles(a.id)}</span></div>
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <button style={S.btn("ghost")} onClick={() => abrirEditar(a)}><Icon name="edit" size={14} /></button>
              <button style={{ ...S.btn("ghost"), color: "#dc2626" }} onClick={() => setDelItem(a)}><Icon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
        {arrendadores.length === 0 && (
          <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>No hay arrendadores. Agrega el primero.</div>
        )}
      </div>
      )}

      {showForm && (
        <Modal
          title={editItem ? "Editar arrendador" : "Nuevo arrendador"}
          onClose={() => { setShowForm(false); setEditItem(null); }}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => { setShowForm(false); setEditItem(null); }}>Cancelar</button>
              <button style={{ ...S.btn("primary"), opacity: saving ? 0.6 : 1 }} onClick={handleSave} disabled={saving}>
                {saving ? "Guardando…" : "Guardar"}
              </button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Nombre *</label>
            <input style={S.input} value={form.nombre} onChange={(e) => set("nombre", e.target.value)} placeholder="Nombre completo" autoFocus />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Documento</label>
            <input style={S.input} value={form.documento} onChange={(e) => set("documento", e.target.value)} placeholder="Cédula / NIT" />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Teléfono</label>
            <input style={S.input} value={form.telefono} onChange={(e) => set("telefono", e.target.value)} placeholder="Ej. 3001234567" />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Dirección</label>
            <input style={S.input} value={form.direccion} onChange={(e) => set("direccion", e.target.value)} placeholder="Dirección de contacto" />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Cuenta bancaria</label>
            <input style={S.input} value={form.cuentaBancaria} onChange={(e) => set("cuentaBancaria", e.target.value)} placeholder="Ej. cuenta de ahorros Bancolombia No. 123456 o llave @usuario" />
          </div>
          <div style={{ ...S.formGroup, display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" id="responsableIva" checked={form.responsableIva} onChange={(e) => set("responsableIva", e.target.checked)} />
            <label htmlFor="responsableIva" style={{ ...S.label, marginBottom: 0 }}>Responsable de IVA</label>
          </div>
        </Modal>
      )}

      {delItem && (
        <Modal
          title="Eliminar arrendador"
          onClose={() => setDelItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setDelItem(null)}>Cancelar</button>
              <button style={S.btn("danger")} onClick={async () => { await onDelete(delItem.id); setDelItem(null); }}>Eliminar</button>
            </>
          }
        >
          <p style={{ fontSize: 14, color: "#555" }}>¿Eliminar <strong>{delItem.nombre}</strong>? Los inmuebles que le pertenecen quedarán sin arrendador asignado.</p>
        </Modal>
      )}
    </div>
  );
};

// ─── Alertas ──────────────────────────────────────────────────────────────
const AlertasTab = ({ inmuebles, arrendatarios, pagos }) => {
  const isMobile = useIsMobile();
  const nombreArr = (id) => arrendatarios.find((a) => a.id === id)?.nombre || "—";

  const calculadas = inmuebles
    .map((i) => ({ inmueble: i, estado: calcularEstadoPago(i, pagos) }))
    .filter((x) => x.estado);

  const enMora = calculadas.filter((x) => x.estado.tipo === "mora").sort((a, b) => b.estado.dias - a.estado.dias);
  const proximos = calculadas.filter((x) => x.estado.tipo === "proximo").sort((a, b) => a.estado.dias - b.estado.dias);

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Alertas</div>
          <div style={S.pageSub}>En mora y próximos vencimientos, calculado contra el día de pago de cada inmueble</div>
        </div>
      </div>

      <div style={{ fontSize: 13, fontWeight: 700, color: "#dc2626", marginBottom: 10 }}>En mora ({enMora.length})</div>
      {isMobile ? (
        <div style={{ marginBottom: 24 }}>
          {enMora.map(({ inmueble, estado }, idx) => (
            <div key={inmueble.id} style={{ ...cardS, borderLeft: "3px solid #dc2626" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{inmueble.nombre}</div>
                  <div style={{ fontSize: 12.5, color: "#64748b" }}>{nombreArr(inmueble.arrendatarioId)}</div>
                </div>
                <span style={S.chip("#dc2626")}>{estado.dias} día{estado.dias === 1 ? "" : "s"}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Canon mensual</span>
                <span style={{ fontSize: 12.5, color: "#888" }}>{fmt(inmueble.valorCanonBase)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Mora total{estado.meses > 1 ? ` (${estado.meses} meses)` : ""}</span>
                <span style={{ fontWeight: 700, color: "#dc2626" }}>{fmt(estado.valorTotal)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Fecha último pago</span>
                <span style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</span>
              </div>
              {estado.ultimoPago && (
                <div style={cardRowS}>
                  <span style={cardLabelS}>Período del último pago</span>
                  <span style={{ fontSize: 12.5 }}>{fmtDate(estado.ultimoPago.periodoInicio)} – {fmtDate(estado.ultimoPago.periodoFin)}</span>
                </div>
              )}
            </div>
          ))}
          {enMora.length === 0 && <div style={{ ...cardS, color: "#aaa", fontSize: 13 }}>Nadie en mora ahora mismo.</div>}
        </div>
      ) : (
      <div style={{ ...S.tableWrap, marginBottom: 24, overflowX: "auto" }}>
        <div style={{ ...S.tableHead, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 0.9fr 0.9fr 1fr 1.2fr", minWidth: 1000 }}>
          <div>#</div><div>Inmueble</div><div>Arrendatario</div><div>Canon mensual</div><div>Mora total</div><div>Días en mora</div><div>Fecha último pago</div><div>Período del último pago</div>
        </div>
        {enMora.map(({ inmueble, estado }, idx) => (
          <div key={inmueble.id} style={{ ...S.tableRow, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 0.9fr 0.9fr 1fr 1.2fr", minWidth: 1000 }}>
            <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
            <div style={{ fontWeight: 600, color: BLUE.text }}>{inmueble.nombre}</div>
            <div>{nombreArr(inmueble.arrendatarioId)}</div>
            <div style={{ color: "#888" }}>{fmt(inmueble.valorCanonBase)}</div>
            <div style={{ fontWeight: 700, color: "#dc2626" }}>{fmt(estado.valorTotal)}</div>
            <div>
              <span style={S.chip("#dc2626")}>{estado.dias} día{estado.dias === 1 ? "" : "s"}</span>
              {estado.meses > 1 && <span style={{ marginLeft: 6, fontSize: 11, color: "#888" }}>({estado.meses} meses)</span>}
            </div>
            <div style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</div>
            <div style={{ fontSize: 12.5 }}>{estado.ultimoPago ? `${fmtDate(estado.ultimoPago.periodoInicio)} – ${fmtDate(estado.ultimoPago.periodoFin)}` : "—"}</div>
          </div>
        ))}
        {enMora.length === 0 && <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>Nadie en mora ahora mismo.</div>}
      </div>
      )}

      <div style={{ fontSize: 13, fontWeight: 700, color: "#f59e0b", marginBottom: 10 }}>Próximos vencimientos — 5 días o menos ({proximos.length})</div>
      {isMobile ? (
        <div>
          {proximos.map(({ inmueble, estado }, idx) => (
            <div key={inmueble.id} style={{ ...cardS, borderLeft: "3px solid #f59e0b" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}><span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{inmueble.nombre}</div>
                  <div style={{ fontSize: 12.5, color: "#64748b" }}>{nombreArr(inmueble.arrendatarioId)}</div>
                </div>
                <span style={S.chip("#f59e0b")}>{estado.dias === 0 ? "Hoy" : `${estado.dias} día${estado.dias === 1 ? "" : "s"}`}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Valor</span>
                <span style={{ fontSize: 12.5 }}>{fmt(inmueble.valorCanonBase)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Fecha último pago</span>
                <span style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</span>
              </div>
              {estado.ultimoPago && (
                <div style={cardRowS}>
                  <span style={cardLabelS}>Período del último pago</span>
                  <span style={{ fontSize: 12.5 }}>{fmtDate(estado.ultimoPago.periodoInicio)} – {fmtDate(estado.ultimoPago.periodoFin)}</span>
                </div>
              )}
            </div>
          ))}
          {proximos.length === 0 && <div style={{ ...cardS, color: "#aaa", fontSize: 13 }}>Nada por vencer en los próximos 5 días.</div>}
        </div>
      ) : (
      <div style={{ ...S.tableWrap, overflowX: "auto" }}>
        <div style={{ ...S.tableHead, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 0.9fr 1fr 1.2fr", minWidth: 900 }}>
          <div>#</div><div>Inmueble</div><div>Arrendatario</div><div>Valor</div><div>Vence en</div><div>Fecha último pago</div><div>Período del último pago</div>
        </div>
        {proximos.map(({ inmueble, estado }, idx) => (
          <div key={inmueble.id} style={{ ...S.tableRow, gridTemplateColumns: "36px 1.1fr 0.9fr 0.9fr 0.9fr 1fr 1.2fr", minWidth: 900 }}>
            <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
            <div style={{ fontWeight: 600, color: BLUE.text }}>{inmueble.nombre}</div>
            <div>{nombreArr(inmueble.arrendatarioId)}</div>
            <div>{fmt(inmueble.valorCanonBase)}</div>
            <div><span style={S.chip("#f59e0b")}>{estado.dias === 0 ? "Hoy" : `${estado.dias} día${estado.dias === 1 ? "" : "s"}`}</span></div>
            <div style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</div>
            <div style={{ fontSize: 12.5 }}>{estado.ultimoPago ? `${fmtDate(estado.ultimoPago.periodoInicio)} – ${fmtDate(estado.ultimoPago.periodoFin)}` : "—"}</div>
          </div>
        ))}
        {proximos.length === 0 && <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>Nada por vencer en los próximos 5 días.</div>}
      </div>
      )}
    </div>
  );
};

// ─── Dashboard ────────────────────────────────────────────────────────────
const StatCard = ({ label, value, color, sub }) => (
  <div style={{ background: "#fff", borderRadius: 12, padding: "14px 16px", border: `1px solid ${BLUE.border}`, boxShadow: "0 1px 6px rgba(15,23,42,0.06)" }}>
    <div style={{ fontSize: 11, color: "#9aa8c7", marginBottom: 4 }}>{label}</div>
    <div style={{ fontSize: 18, fontWeight: 700, color: color || BLUE.text }}>{value}</div>
    {sub && <div style={{ fontSize: 11, color: "#9aa8c7", marginTop: 3 }}>{sub}</div>}
  </div>
);

const MESES_ARR = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
// "AAAA-MM" (lo que produce un <input type="month">) -> "Julio 2026"
function fmtMesAnio(ym) {
  const [y, m] = ym.split("-");
  return `${MESES_ARR[Number(m) - 1] || m} ${y}`;
}

// Mismo color/etiqueta para "necesita atención" en todo el Dashboard —
// usa calcularEstadoPago (arriba), el mismo cálculo por ciclo de pago que
// ya usan Alertas y Cartera en mora. Antes había una segunda lógica propia
// del Dashboard (calendario fijo del mes) que podía no coincidir con esta
// cuando el período de un arrendatario no caía en el día de corte del mes:
// alguien al día según su ciclo real podía salir "no ha pagado" en el
// Dashboard. Se unificó todo en una sola fuente de verdad.
const ESTADO_CICLO_INFO = {
  mora: { color: "#dc2626", label: (e) => `En mora · ${e.dias} d` },
  proximo: { color: "#f59e0b", label: (e) => (e.dias === 0 ? "Vence hoy" : `Vence en ${e.dias} d`) },
};

// "AAAA-MM" del mes calendario actual — arranca acá por defecto el filtro
// de recaudo, pedido explícito del usuario.
function mesEnCursoStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const DashboardTab = ({ inmuebles, arrendatarios, pagos }) => {
  const isMobile = useIsMobile();
  const [filtroArrendatario, setFiltroArrendatario] = useState("");
  // Período de recaudo (input type="month", formato "AAAA-MM") — pedido
  // explícito del usuario: poder elegir un rango (ej. Julio 2026 a Agosto
  // 2026) para ver el recaudo total de esos meses, no solo "este mes".
  const [filtroDesde, setFiltroDesde] = useState(mesEnCursoStr);
  const [filtroHasta, setFiltroHasta] = useState(mesEnCursoStr);

  const nombreArr = (id) => arrendatarios.find((a) => a.id === id)?.nombre || "—";

  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);

  const inmueblesActivos = inmuebles.filter((i) => i.activo);
  const inmueblesOcupados = inmueblesActivos.filter((i) => i.arrendatarioId);
  const vacantes = inmueblesActivos.length - inmueblesOcupados.length;
  const canonMensual = inmueblesActivos.reduce((s, i) => s + (i.valorCanonBase || 0) + (i.tieneAdministracion ? (i.valorAdministracion || 0) : 0), 0);

  // Si el usuario deja "Hasta" antes que "Desde", se intercambian solos en
  // vez de mostrar un total vacío o negativo.
  const periodoDesde = filtroDesde <= filtroHasta ? filtroDesde : filtroHasta;
  const periodoHasta = filtroDesde <= filtroHasta ? filtroHasta : filtroDesde;
  const recaudadoPeriodo = pagos
    .filter((p) => { const ym = (p.fechaPago || "").slice(0, 7); return ym && ym >= periodoDesde && ym <= periodoHasta; })
    .reduce((s, p) => s + valorNeto(p), 0);
  const labelPeriodo = periodoDesde === periodoHasta ? fmtMesAnio(periodoDesde) : `${fmtMesAnio(periodoDesde)} – ${fmtMesAnio(periodoHasta)}`;
  const esPeriodoPorDefecto = filtroDesde === mesEnCursoStr() && filtroHasta === mesEnCursoStr();

  const estadosCiclo = inmueblesOcupados.map((i) => ({ inmueble: i, estado: calcularEstadoPago(i, pagos) }));
  const carteraMora = estadosCiclo.filter((x) => x.estado?.tipo === "mora").reduce((s, x) => s + (x.estado.valorTotal || 0), 0);

  // Solo los que de verdad necesitan seguimiento (en mora o por vencer en
  // los próximos días) — el resto de inmuebles ya se ven en la pestaña
  // Inmuebles, no hace falta repetirlos aquí. Mora primero (peor atraso
  // primero); dentro de "por vencer", el más próximo primero.
  const necesitanAtencion = estadosCiclo
    .filter((x) => x.estado)
    .sort((a, b) => {
      if (a.estado.tipo !== b.estado.tipo) return a.estado.tipo === "mora" ? -1 : 1;
      return a.estado.tipo === "mora" ? b.estado.dias - a.estado.dias : a.estado.dias - b.estado.dias;
    });

  // El inmueble que arrienda el arrendatario elegido, para mostrar su
  // tarjeta (canon, día de pago, estado) junto con sus pagos.
  const inmuebleDelArrendatario = filtroArrendatario ? inmuebles.find((i) => i.arrendatarioId === filtroArrendatario) : null;
  const estadoFiltroCiclo = inmuebleDelArrendatario ? calcularEstadoPago(inmuebleDelArrendatario, pagos) : null;

  const pagosFiltrados = pagos
    .filter((p) => !filtroArrendatario || p.arrendatarioId === filtroArrendatario)
    .sort((a, b) => b.fechaPago.localeCompare(a.fechaPago));
  const totalFiltrado = pagosFiltrados.reduce((s, p) => s + valorNeto(p), 0);
  const LIMITE = 20;

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Dashboard</div>
          <div style={S.pageSub}>Resumen general de arriendos</div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={S.label}>Recaudo desde</label>
          <input type="month" style={{ ...S.input, width: "auto" }} value={filtroDesde} onChange={(e) => setFiltroDesde(e.target.value)} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={S.label}>Hasta</label>
          <input type="month" style={{ ...S.input, width: "auto" }} value={filtroHasta} onChange={(e) => setFiltroHasta(e.target.value)} />
        </div>
        {!esPeriodoPorDefecto && (
          <button style={S.btn("ghost")} onClick={() => { setFiltroDesde(mesEnCursoStr()); setFiltroHasta(mesEnCursoStr()); }}>Mes en curso</button>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 24 }}>
        <StatCard label={`Recaudado — ${labelPeriodo}`} value={fmt(recaudadoPeriodo)} color={BLUE.primary} />
        <StatCard label="Cartera en mora" value={fmt(carteraMora)} color={carteraMora > 0 ? "#dc2626" : "#16a34a"} sub="acumulado, ciclos vencidos" />
        <StatCard
          label="Ocupación"
          value={`${inmueblesOcupados.length}/${inmueblesActivos.length}`}
          color={vacantes > 0 ? "#f59e0b" : "#16a34a"}
          sub={vacantes > 0 ? `${vacantes} vacante${vacantes === 1 ? "" : "s"}` : "sin vacantes"}
        />
        <StatCard label="Canon mensual esperado" value={fmt(canonMensual)} sub="si todo estuviera ocupado y al día" />
      </div>

      <div style={{ fontSize: 13, fontWeight: 700, color: BLUE.text, marginBottom: 4 }}>Qué necesita tu atención</div>
      <div style={{ fontSize: 12, color: "#9aa8c7", marginBottom: 10 }}>
        Inmuebles ocupados en mora o a punto de vencer — el resto ya está al día
      </div>

      {necesitanAtencion.length === 0 ? (
        <div style={{ ...cardS, borderLeft: "3px solid #16a34a", color: "#166534", fontSize: 13, marginBottom: 24 }}>
          Todo al día. Ningún inmueble ocupado está en mora ni por vencer en los próximos días.
        </div>
      ) : isMobile ? (
        <div style={{ marginBottom: 24 }}>
          {necesitanAtencion.map(({ inmueble, estado }) => (
            <div key={inmueble.id} style={{ ...cardS, borderLeft: `3px solid ${ESTADO_CICLO_INFO[estado.tipo].color}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}>{inmueble.nombre}</div>
                  <div style={{ fontSize: 12.5, color: "#64748b" }}>{nombreArr(inmueble.arrendatarioId)}</div>
                </div>
                <span style={S.chip(ESTADO_CICLO_INFO[estado.tipo].color)}>{ESTADO_CICLO_INFO[estado.tipo].label(estado)}</span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Último pago</span>
                <span style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</span>
              </div>
              {estado.tipo === "mora" && (
                <div style={cardRowS}>
                  <span style={cardLabelS}>Monto en mora</span>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "#dc2626" }}>{fmt(estado.valorTotal)}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ ...S.tableWrap, marginBottom: 24, overflowX: "auto" }}>
          <div style={{ ...S.tableHead, gridTemplateColumns: "1.2fr 1fr 1fr 1fr 1fr", minWidth: 700 }}>
            <div>Inmueble</div><div>Arrendatario</div><div>Estado</div><div>Último pago</div><div>Monto en mora</div>
          </div>
          {necesitanAtencion.map(({ inmueble, estado }) => (
            <div key={inmueble.id} style={{ ...S.tableRow, gridTemplateColumns: "1.2fr 1fr 1fr 1fr 1fr", minWidth: 700 }}>
              <div style={{ fontWeight: 600, color: BLUE.text }}>{inmueble.nombre}</div>
              <div>{nombreArr(inmueble.arrendatarioId)}</div>
              <div><span style={S.chip(ESTADO_CICLO_INFO[estado.tipo].color)}>{ESTADO_CICLO_INFO[estado.tipo].label(estado)}</span></div>
              <div style={{ fontSize: 12.5 }}>{estado.ultimoPago ? fmtDate(estado.ultimoPago.fechaPago) : "Nunca ha pagado"}</div>
              <div style={{ fontSize: 12.5, fontWeight: estado.tipo === "mora" ? 700 : 400, color: estado.tipo === "mora" ? "#dc2626" : "#9aa8c7" }}>
                {estado.tipo === "mora" ? fmt(estado.valorTotal) : "—"}
              </div>
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 13, fontWeight: 700, color: BLUE.text, marginBottom: 10 }}>Buscar pagos por arrendatario</div>
      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <select style={{ ...S.select, maxWidth: 240 }} value={filtroArrendatario} onChange={(e) => setFiltroArrendatario(e.target.value)}>
          <option value="">Filtrar por arrendatario…</option>
          {arrendatarios.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
        {filtroArrendatario && (
          <button style={S.btn("ghost")} onClick={() => setFiltroArrendatario("")}>Limpiar filtro</button>
        )}
      </div>

      {filtroArrendatario && (
        <>
          {inmuebleDelArrendatario ? (
            <div style={{ ...cardS, marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 15 }}>{inmuebleDelArrendatario.nombre}</div>
                  {inmuebleDelArrendatario.direccion && <div style={{ fontSize: 12.5, color: "#64748b" }}>{inmuebleDelArrendatario.direccion}</div>}
                </div>
                <span style={S.chip(estadoFiltroCiclo ? ESTADO_CICLO_INFO[estadoFiltroCiclo.tipo].color : "#16a34a")}>
                  {estadoFiltroCiclo ? ESTADO_CICLO_INFO[estadoFiltroCiclo.tipo].label(estadoFiltroCiclo) : "Al día"}
                </span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Canon</span>
                <span style={{ fontSize: 12.5 }}>
                  {fmt(inmuebleDelArrendatario.valorCanonBase)}
                  {inmuebleDelArrendatario.tieneAdministracion ? ` + ${fmt(inmuebleDelArrendatario.valorAdministracion)} admin.` : ""}
                </span>
              </div>
              <div style={cardRowS}>
                <span style={cardLabelS}>Día de pago</span>
                <span style={{ fontSize: 12.5 }}>Día {inmuebleDelArrendatario.diaVencimientoPago}</span>
              </div>
            </div>
          ) : (
            <div style={{ ...cardS, color: "#aaa", fontSize: 13, marginBottom: 16 }}>Este arrendatario no tiene inmueble asignado.</div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 16 }}>
            <StatCard label="Total recaudado" value={fmt(totalFiltrado)} />
            <StatCard label="Pagos registrados" value={pagosFiltrados.length} />
          </div>

          {pagosFiltrados.slice(0, LIMITE).map((p) => (
            <div key={p.id} style={{ ...cardS, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 12.5, color: BLUE.text }}>{fmtDate(p.periodoInicio)} – {fmtDate(p.periodoFin)}</span>
              <span style={{ fontWeight: 700, color: BLUE.primary, fontSize: 13, whiteSpace: "nowrap" }}>
                {fmt(valorNeto(p))} <span style={{ fontWeight: 400, color: "#9aa8c7", fontSize: 11.5 }}>· {fmtDate(p.fechaPago)}{totalDescuentos(p) > 0 ? ` · incl. desc. −${fmt(totalDescuentos(p))}` : ""}</span>
              </span>
            </div>
          ))}
          {pagosFiltrados.length === 0 && <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>No hay pagos para este filtro.</div>}
          {pagosFiltrados.length > LIMITE && (
            <div style={{ fontSize: 12, color: "#999", marginTop: 8 }}>Mostrando los {LIMITE} más recientes de {pagosFiltrados.length}.</div>
          )}
        </>
      )}
    </div>
  );
};

// ─── Histórico ──────────────────────────────────────────────────────────
// Arriendos ya finalizados (ver "Finalizar" en Arrendatarios) — cada uno con
// su total pagado durante el arriendo y, si quedó algo sin cobrar, el saldo
// final. "Ver pagos" abre el detalle período por período de ese arrendatario
// (no cambia aunque después vuelva a arrendar otro inmueble, porque se
// filtra por arrendatarioId, no por el arriendo puntual que se finalizó).
const filaLabelS = { fontSize: 11, color: "#9aa8c7" };
const filaValorS = { display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 };

const HistoricoTab = ({ historial, pagos }) => {
  const isMobile = useIsMobile();
  const [verPagos, setVerPagos] = useState(null);
  const pagosDe = (h) => pagos.filter((p) => p.arrendatarioId === h.arrendatarioId).sort((a, b) => a.periodoInicio.localeCompare(b.periodoInicio));
  const totalPagadoDe = (h) => pagosDe(h).reduce((s, p) => s + valorNeto(p), 0);

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Histórico</div>
          <div style={S.pageSub}>{historial.length} arriendos finalizados</div>
        </div>
      </div>

      {isMobile ? (
        <div>
          {historial.map((h, idx) => (
            <div key={h.id} style={cardS}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700, color: BLUE.text, fontSize: 14 }}>
                    <span style={{ color: "#aaa", fontWeight: 400 }}>{idx + 1}. </span>{h.arrendatarioNombre}
                  </div>
                  <div style={{ fontSize: 12.5, color: "#64748b" }}>{h.inmuebleNombre}</div>
                </div>
                <span style={S.chip(h.saldoFinal > 0 ? "#dc2626" : "#16a34a")}>{h.saldoFinal > 0 ? "Con saldo" : "Paz y salvo"}</span>
              </div>
              <div style={filaValorS}>
                <span style={filaLabelS}>Período</span>
                <span style={{ fontSize: 12.5 }}>{fmtDate(h.fechaInicio)} – {fmtDate(h.fechaFin)}</span>
              </div>
              <div style={filaValorS}>
                <span style={filaLabelS}>Total pagado</span>
                <span style={{ fontSize: 12.5 }}>{fmt(totalPagadoDe(h))}</span>
              </div>
              {h.saldoFinal > 0 && (
                <div style={filaValorS}>
                  <span style={filaLabelS}>Saldo final</span>
                  <span style={{ fontWeight: 700, color: "#dc2626" }}>{fmt(h.saldoFinal)}</span>
                </div>
              )}
              <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${BLUE.border}` }}>
                <button style={{ ...S.btn("secondary"), width: "100%" }} onClick={() => setVerPagos(h)}>Ver pagos</button>
              </div>
            </div>
          ))}
          {historial.length === 0 && <div style={{ color: "#aaa", fontSize: 13, padding: 20 }}>Todavía no hay arriendos finalizados.</div>}
        </div>
      ) : (
        <div style={{ ...S.tableWrap, overflowX: "auto" }}>
          <div style={{ ...S.tableHead, gridTemplateColumns: "36px 1.1fr 1fr 1.2fr 0.9fr 0.9fr 140px", minWidth: 950 }}>
            <div>#</div><div>Arrendatario</div><div>Inmueble</div><div>Período</div><div>Total pagado</div><div>Saldo final</div><div></div>
          </div>
          {historial.map((h, idx) => (
            <div key={h.id} style={{ ...S.tableRow, gridTemplateColumns: "36px 1.1fr 1fr 1.2fr 0.9fr 0.9fr 140px", minWidth: 950 }}>
              <div style={{ color: "#aaa", fontSize: 12 }}>{idx + 1}</div>
              <div style={{ fontWeight: 600, color: BLUE.text }}>{h.arrendatarioNombre}</div>
              <div>{h.inmuebleNombre}</div>
              <div style={{ fontSize: 12.5 }}>{fmtDate(h.fechaInicio)} – {fmtDate(h.fechaFin)}</div>
              <div>{fmt(totalPagadoDe(h))}</div>
              <div style={{ fontWeight: h.saldoFinal > 0 ? 700 : 400, color: h.saldoFinal > 0 ? "#dc2626" : "#16a34a" }}>
                {h.saldoFinal > 0 ? fmt(h.saldoFinal) : "Paz y salvo"}
              </div>
              <div><button style={S.btn("secondary")} onClick={() => setVerPagos(h)}>Ver pagos</button></div>
            </div>
          ))}
          {historial.length === 0 && <div style={{ padding: 20, color: "#aaa", fontSize: 13 }}>Todavía no hay arriendos finalizados.</div>}
        </div>
      )}

      {verPagos && (
        <Modal title={`Pagos de ${verPagos.arrendatarioNombre} — ${verPagos.inmuebleNombre}`} onClose={() => setVerPagos(null)}>
          {pagosDe(verPagos).map((p) => (
            <div key={p.id} style={{ ...filaValorS, paddingBottom: 8, marginBottom: 8, borderBottom: `1px solid ${BLUE.border}` }}>
              <div>
                <div style={{ fontSize: 13, color: BLUE.text }}>{fmtDate(p.periodoInicio)} – {fmtDate(p.periodoFin)}</div>
                <div style={{ fontSize: 11, color: "#9aa8c7" }}>Pagado el {fmtDate(p.fechaPago)} · {METODOS_LABEL[p.metodo] || p.metodo}</div>
              </div>
              <span style={{ fontWeight: 700, color: BLUE.primary, textAlign: "right" }}>
                {fmt(valorNeto(p))}
                {totalDescuentos(p) > 0 && <div style={{ fontSize: 11, fontWeight: 400, color: "#b45309" }}>incl. desc. −{fmt(totalDescuentos(p))}</div>}
              </span>
            </div>
          ))}
          {pagosDe(verPagos).length === 0 && <div style={{ color: "#aaa", fontSize: 13, padding: 10 }}>Este arrendatario no tiene pagos registrados.</div>}
        </Modal>
      )}
    </div>
  );
};

// ─── Página raíz del módulo ───────────────────────────────────────────────
// ─── Cuadre Alejandro ─────────────────────────────────────────────────────
// Solo Piso 1A y Piso 2A: los pagos con estado "pagado" son el ingreso, los
// egresos se registran aparte (tabla cuadre_egresos) y el subtotal de
// disponible es ingresos menos egresos del período elegido.
const normalizarNombre = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const NOMBRES_CUADRE = ["piso1a", "piso2a"];

const CuadreAlejandroTab = ({ inmuebles, arrendatarios, pagos }) => {
  const [egresos, setEgresos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errTabla, setErrTabla] = useState("");
  // Por defecto el cuadre arranca en el mes del primer arriendo pagado de
  // estos pisos (pedido del usuario) y llega hasta el mes en curso.
  const primerMes = () => {
    const ids = new Set(inmuebles.filter((i) => NOMBRES_CUADRE.includes(normalizarNombre(i.nombre))).map((i) => i.id));
    const fechas = pagos.filter((p) => ids.has(p.inmuebleId) && p.estado === "pagado" && p.fechaPago).map((p) => p.fechaPago.slice(0, 7)).sort();
    return fechas[0] || mesEnCursoStr();
  };
  const [filtroDesde, setFiltroDesde] = useState(primerMes);
  const [filtroHasta, setFiltroHasta] = useState(mesEnCursoStr);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ fecha: today(), concepto: "", valor: "" });
  const [errForm, setErrForm] = useState("");
  const [saving, setSaving] = useState(false);
  const [delItem, setDelItem] = useState(null);

  useEffect(() => {
    let vivo = true;
    supabase.from("cuadre_egresos").select("*").order("fecha", { ascending: false }).then(({ data, error }) => {
      if (!vivo) return;
      if (error) setErrTabla("Falta crear la tabla de egresos en Supabase (archivo supabase_cuadre_alejandro.sql).");
      else setEgresos((data || []).map((r) => ({ id: r.id, fecha: r.fecha, concepto: r.concepto, valor: Number(r.valor) || 0 })));
      setCargando(false);
    });
    return () => { vivo = false; };
  }, []);

  const inmueblesCuadre = inmuebles.filter((i) => NOMBRES_CUADRE.includes(normalizarNombre(i.nombre)));
  const idsCuadre = new Set(inmueblesCuadre.map((i) => i.id));
  const nombreInm = (id) => inmuebles.find((i) => i.id === id)?.nombre || "—";
  const nombreArr = (id) => arrendatarios.find((a) => a.id === id)?.nombre || "—";

  const desde = filtroDesde <= filtroHasta ? filtroDesde : filtroHasta;
  const hasta = filtroDesde <= filtroHasta ? filtroHasta : filtroDesde;
  const enPeriodo = (f) => { const ym = (f || "").slice(0, 7); return ym && ym >= desde && ym <= hasta; };

  const pagosCuadre = pagos
    .filter((p) => idsCuadre.has(p.inmuebleId) && p.estado === "pagado" && enPeriodo(p.fechaPago))
    .sort((a, b) => b.fechaPago.localeCompare(a.fechaPago));
  const egresosPeriodo = egresos.filter((e) => enPeriodo(e.fecha)).sort((a, b) => b.fecha.localeCompare(a.fecha));
  // Arriendos pagados = lo cobrado antes de descuentos; los descuentos de cada
  // pago se restan aparte, así el subtotal disponible ya los incluye.
  const totalIngresos = pagosCuadre.reduce((s, p) => s + (p.valor || 0), 0);
  const totalDesc = pagosCuadre.reduce((s, p) => s + totalDescuentos(p), 0);
  const totalEgresos = egresosPeriodo.reduce((s, e) => s + e.valor, 0);
  const disponible = totalIngresos - totalDesc - totalEgresos;

  // Lista única en orden cronológico (los más antiguos primero), con el
  // saldo acumulado después de cada movimiento; el último saldo es el
  // subtotal disponible. A igual fecha, el ingreso va antes que el egreso.
  const ordenados = [
    ...pagosCuadre.map((p) => ({ key: "p" + p.id, fecha: p.fechaPago, orden: 0, detalle: `Arriendo ${nombreInm(p.inmuebleId)} · ${nombreArr(p.arrendatarioId)}`, sub: `Período ${fmtDate(p.periodoInicio)} a ${fmtDate(p.periodoFin)} · ${METODOS_LABEL[p.metodo] || p.metodo}`, ingreso: p.valor || 0, egreso: 0 })),
    ...pagosCuadre.flatMap((p) => (p.descuentos || []).map((d, i) => ({ key: "d" + p.id + "-" + i, fecha: p.fechaPago, orden: 0.5, detalle: `Descuento · ${d.concepto}`, sub: `${nombreInm(p.inmuebleId)} · ${nombreArr(p.arrendatarioId)}`, ingreso: 0, egreso: Number(d.monto) || 0 }))),
    ...egresosPeriodo.map((e) => ({ key: "e" + e.id, fecha: e.fecha, orden: 1, detalle: e.concepto, sub: "Egreso", ingreso: 0, egreso: e.valor, egresoRef: e })),
  ]
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.orden - b.orden);
  const movimientos = ordenados.map((m, i) => ({ ...m, saldo: ordenados.slice(0, i + 1).reduce((s, x) => s + x.ingreso - x.egreso, 0) }));
  const labelPeriodo = desde === hasta ? fmtMesAnio(desde) : `${fmtMesAnio(desde)} – ${fmtMesAnio(hasta)}`;
  const esPorDefecto = filtroDesde === primerMes() && filtroHasta === mesEnCursoStr();

  const guardarEgreso = async () => {
    const valor = Number(form.valor);
    if (!form.fecha) { setErrForm("Elige la fecha"); return; }
    if (!form.concepto.trim()) { setErrForm("Escribe el concepto"); return; }
    if (!valor || valor <= 0) { setErrForm("Escribe un valor mayor a cero"); return; }
    setSaving(true);
    setErrForm("");
    const { data, error } = await supabase.from("cuadre_egresos").insert({ fecha: form.fecha, concepto: form.concepto.trim(), valor }).select().single();
    setSaving(false);
    if (error) { setErrForm("No se pudo guardar: " + error.message); return; }
    setEgresos((p) => [{ id: data.id, fecha: data.fecha, concepto: data.concepto, valor: Number(data.valor) || 0 }, ...p]);
    setShowForm(false);
    setForm({ fecha: today(), concepto: "", valor: "" });
  };

  const eliminarEgreso = async () => {
    const { error } = await supabase.from("cuadre_egresos").delete().eq("id", delItem.id);
    if (!error) setEgresos((p) => p.filter((e) => e.id !== delItem.id));
    setDelItem(null);
  };

  const tarjeta = (titulo, valor, color) => (
    <div style={{ ...cardS, marginBottom: 0, flex: 1, minWidth: 180 }}>
      <div style={cardLabelS}>{titulo}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color, marginTop: 4 }}>{fmt(valor)}</div>
    </div>
  );

  return (
    <div>
      <div style={S.pageHeader}>
        <div>
          <div style={S.pageTitle}>Cuadre Alejandro</div>
          <div style={S.pageSub}>Arriendos pagados de Piso 1A y Piso 2A, menos descuentos y egresos</div>
        </div>
        <button style={S.btn("primary")} onClick={() => { setErrForm(""); setShowForm(true); }}>
          <Icon name="plus" size={14} /> Agregar egreso
        </button>
      </div>

      {inmueblesCuadre.length < 2 && (
        <div style={{ ...cardS, background: "#fffbeb", borderColor: "#fde68a", color: "#92400e", fontSize: 13 }}>
          {inmueblesCuadre.length === 0 ? "No encontré inmuebles llamados «Piso 1A» ni «Piso 2A»." : `Solo encontré ${inmueblesCuadre.map((i) => i.nombre).join(", ")}; falta el otro piso.`} Revisa el nombre en la pestaña Inmuebles.
        </div>
      )}
      {errTabla && <div style={{ ...cardS, background: "#fef2f2", borderColor: "#fecaca", color: "#dc2626", fontSize: 13 }}>{errTabla}</div>}

      <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={S.label}>Desde</label>
          <input type="month" style={{ ...S.input, width: "auto" }} value={filtroDesde} onChange={(e) => setFiltroDesde(e.target.value)} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={S.label}>Hasta</label>
          <input type="month" style={{ ...S.input, width: "auto" }} value={filtroHasta} onChange={(e) => setFiltroHasta(e.target.value)} />
        </div>
        {!esPorDefecto && <button style={S.btn("ghost")} onClick={() => { setFiltroDesde(primerMes()); setFiltroHasta(mesEnCursoStr()); }}>Desde el primer arriendo</button>}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
        {tarjeta(`Arriendos pagados · ${labelPeriodo}`, totalIngresos, BLUE.primary)}
        {tarjeta("Descuentos", totalDesc, "#b45309")}
        {tarjeta("Egresos", totalEgresos, "#dc2626")}
        {tarjeta("Subtotal disponible", disponible, disponible < 0 ? "#dc2626" : "#16a34a")}
      </div>

      <div style={{ fontWeight: 700, fontSize: 14, color: BLUE.text, marginBottom: 8 }}>Movimientos</div>
      {cargando && <div style={{ color: "#94a3b8", fontSize: 13 }}>Cargando…</div>}
      {movimientos.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "92px 1fr 110px 110px 120px 34px", gap: 8, padding: "0 16px 6px", fontSize: 11, fontWeight: 700, color: "#9aa8c7", textTransform: "uppercase", letterSpacing: 0.4 }}>
          <div>Fecha</div><div>Detalle</div><div style={{ textAlign: "right" }}>Ingreso</div><div style={{ textAlign: "right" }}>Egreso</div><div style={{ textAlign: "right" }}>Saldo</div><div />
        </div>
      )}
      {movimientos.map((m) => (
        <div key={m.key} style={{ ...cardS, marginBottom: 6, padding: "10px 16px", display: "grid", gridTemplateColumns: "92px 1fr 110px 110px 120px 34px", gap: 8, alignItems: "center", fontSize: 13 }}>
          <div style={{ color: "#64748b" }}>{fmtDate(m.fecha)}</div>
          <div>
            <div style={{ fontWeight: 600 }}>{m.detalle}</div>
            {m.sub && <div style={cardLabelS}>{m.sub}</div>}
          </div>
          <div style={{ textAlign: "right", fontWeight: 600, color: "#16a34a" }}>{m.ingreso ? fmt(m.ingreso) : ""}</div>
          <div style={{ textAlign: "right", fontWeight: 600, color: "#dc2626" }}>{m.egreso ? fmt(m.egreso) : ""}</div>
          <div style={{ textAlign: "right", fontWeight: 700, color: m.saldo < 0 ? "#dc2626" : BLUE.text }}>{fmt(m.saldo)}</div>
          <div>{m.egresoRef && <button style={{ ...S.btn("ghost"), color: "#dc2626", padding: 4 }} onClick={() => setDelItem(m.egresoRef)}><Icon name="trash" size={14} /></button>}</div>
        </div>
      ))}
      {!cargando && movimientos.length === 0 && <div style={{ padding: "10px 4px", color: "#aaa", fontSize: 13 }}>No hay movimientos en el período.</div>}

      {showForm && (
        <Modal
          title="Agregar egreso"
          onClose={() => setShowForm(false)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setShowForm(false)}>Cancelar</button>
              <button style={{ ...S.btn("primary"), opacity: saving ? 0.6 : 1 }} onClick={guardarEgreso} disabled={saving}>{saving ? "Guardando…" : "Guardar"}</button>
            </>
          }
        >
          <div style={S.formGroup}>
            <label style={S.label}>Fecha *</label>
            <input style={S.input} type="date" value={form.fecha} onChange={(e) => setForm((f) => ({ ...f, fecha: e.target.value }))} />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Concepto *</label>
            <input style={S.input} value={form.concepto} onChange={(e) => setForm((f) => ({ ...f, concepto: e.target.value }))} placeholder="Ej. Reparación, servicios, retiro" autoFocus />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Valor *</label>
            <input style={S.input} type="number" value={form.valor} onChange={(e) => setForm((f) => ({ ...f, valor: e.target.value }))} placeholder="0" />
          </div>
          {errForm && <p style={{ color: "#dc2626", fontSize: 13 }}>{errForm}</p>}
        </Modal>
      )}

      {delItem && (
        <Modal
          title="Eliminar egreso"
          onClose={() => setDelItem(null)}
          footer={
            <>
              <button style={S.btn("secondary")} onClick={() => setDelItem(null)}>Cancelar</button>
              <button style={S.btn("danger")} onClick={eliminarEgreso}>Eliminar</button>
            </>
          }
        >
          <p style={{ fontSize: 14, color: "#555" }}>¿Eliminar el egreso «{delItem.concepto}» por {fmt(delItem.valor)}?</p>
        </Modal>
      )}
    </div>
  );
};

const ArriendosPage = () => {
  const [tab, setTab] = useState("dashboard");
  const [inmuebles, setInmuebles] = useState([]);
  const [arrendatarios, setArrendatarios] = useState([]);
  const [pagos, setPagos] = useState([]);
  const [arrendadores, setArrendadores] = useState([]);
  const [cuentasCobro, setCuentasCobro] = useState([]);
  const [historial, setHistorial] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      supabase.from("inmuebles").select("*").order("nombre"),
      supabase.from("arrendatarios").select("*").order("nombre"),
      supabase.from("pagos").select("*").order("periodo_inicio", { ascending: false }),
      supabase.from("arrendador_config").select("*").order("nombre"),
      supabase.from("cuentas_cobro").select("*").order("numero", { ascending: false }),
      supabase.from("historial_arrendatarios").select("*").order("fecha_fin", { ascending: false }),
    ]).then(([{ data: inm }, { data: arr }, { data: pgs }, { data: arrd }, { data: cc }, { data: hist }]) => {
      if (inm) setInmuebles(inm.map(mapInmueble));
      if (arr) setArrendatarios(arr.map(mapArrendatario));
      if (pgs) setPagos(pgs.map(mapPago));
      if (arrd) setArrendadores(arrd.map(mapArrendador));
      if (cc) setCuentasCobro(cc.map(mapCuentaCobro));
      if (hist) setHistorial(hist.map(mapHistorial));
      setLoading(false);
    });

    const channel = supabase.channel("arriendos-all")
      .on("postgres_changes", { event: "*", schema: "public", table: "inmuebles" }, (payload) => {
        if (payload.eventType === "INSERT") setInmuebles((p) => p.some((x) => x.id === payload.new.id) ? p : [...p, mapInmueble(payload.new)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
        if (payload.eventType === "UPDATE") setInmuebles((p) => p.map((x) => x.id === payload.new.id ? mapInmueble(payload.new) : x));
        if (payload.eventType === "DELETE") setInmuebles((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "arrendatarios" }, (payload) => {
        if (payload.eventType === "INSERT") setArrendatarios((p) => p.some((x) => x.id === payload.new.id) ? p : [...p, mapArrendatario(payload.new)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
        if (payload.eventType === "UPDATE") setArrendatarios((p) => p.map((x) => x.id === payload.new.id ? mapArrendatario(payload.new) : x));
        if (payload.eventType === "DELETE") setArrendatarios((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pagos" }, (payload) => {
        if (payload.eventType === "INSERT") setPagos((p) => p.some((x) => x.id === payload.new.id) ? p : [mapPago(payload.new), ...p]);
        if (payload.eventType === "UPDATE") setPagos((p) => p.map((x) => x.id === payload.new.id ? mapPago(payload.new) : x));
        if (payload.eventType === "DELETE") setPagos((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "arrendador_config" }, (payload) => {
        if (payload.eventType === "INSERT") setArrendadores((p) => p.some((x) => x.id === payload.new.id) ? p : [...p, mapArrendador(payload.new)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
        if (payload.eventType === "UPDATE") setArrendadores((p) => p.map((x) => x.id === payload.new.id ? mapArrendador(payload.new) : x));
        if (payload.eventType === "DELETE") setArrendadores((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "cuentas_cobro" }, (payload) => {
        if (payload.eventType === "INSERT") setCuentasCobro((p) => p.some((x) => x.id === payload.new.id) ? p : [mapCuentaCobro(payload.new), ...p]);
        if (payload.eventType === "UPDATE") setCuentasCobro((p) => p.map((x) => x.id === payload.new.id ? mapCuentaCobro(payload.new) : x));
        if (payload.eventType === "DELETE") setCuentasCobro((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "historial_arrendatarios" }, (payload) => {
        if (payload.eventType === "INSERT") setHistorial((p) => p.some((x) => x.id === payload.new.id) ? p : [mapHistorial(payload.new), ...p]);
        if (payload.eventType === "UPDATE") setHistorial((p) => p.map((x) => x.id === payload.new.id ? mapHistorial(payload.new) : x));
        if (payload.eventType === "DELETE") setHistorial((p) => p.filter((x) => x.id !== payload.old.id));
      })
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, []);

  const addInmueble = async (f) => {
    const { data, error } = await supabase.from("inmuebles").insert([toInmuebleRow(f)]).select().single();
    if (error) { console.error("addInmueble error:", error); return; }
    if (data) setInmuebles((p) => [...p, mapInmueble(data)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
  };
  const editInmueble = async (f) => {
    const { error } = await supabase.from("inmuebles").update(toInmuebleRow(f)).eq("id", f.id);
    if (error) { console.error("editInmueble error:", error); return; }
    setInmuebles((p) => p.map((x) => x.id === f.id ? { ...x, ...f } : x));
  };
  const deleteInmueble = async (id) => {
    const { error } = await supabase.from("inmuebles").delete().eq("id", id);
    if (error) { console.error("deleteInmueble error:", error); return; }
    setInmuebles((p) => p.filter((x) => x.id !== id));
  };

  const addArrendatario = async (f) => {
    const { data, error } = await supabase.from("arrendatarios").insert([f]).select().single();
    if (error) { console.error("addArrendatario error:", error); return null; }
    if (data) setArrendatarios((p) => [...p, mapArrendatario(data)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
    return data?.id || null;
  };

  // Liga/libera el inmueble de un arrendatario. Solo toca arrendatario_id (y
  // fecha_inicio_arriendo al ligar) — no usa toInmuebleRow, para no
  // arriesgar pisar el resto de campos del inmueble con un objeto a medias.
  const setInmuebleArrendatario = async (inmuebleId, arrendatarioId, fechaInicioArriendo) => {
    const cambios = { arrendatario_id: arrendatarioId || null };
    if (arrendatarioId) cambios.fecha_inicio_arriendo = fechaInicioArriendo || null;
    const { error } = await supabase.from("inmuebles").update(cambios).eq("id", inmuebleId);
    if (error) { console.error("setInmuebleArrendatario error:", error); return; }
    setInmuebles((p) => p.map((x) => x.id === inmuebleId ? { ...x, arrendatarioId: arrendatarioId || "", ...(arrendatarioId ? { fechaInicioArriendo: fechaInicioArriendo || "" } : {}) } : x));
  };

  const asignarInmuebleAArrendatario = async (arrendatarioId, nuevoInmuebleId, fechaInicioArriendo) => {
    const inmuebleAnterior = inmuebles.find((i) => i.arrendatarioId === arrendatarioId);
    if (inmuebleAnterior && inmuebleAnterior.id !== nuevoInmuebleId) {
      await setInmuebleArrendatario(inmuebleAnterior.id, "");
    }
    if (nuevoInmuebleId) await setInmuebleArrendatario(nuevoInmuebleId, arrendatarioId, fechaInicioArriendo);
  };
  const editArrendatario = async (f) => {
    const { error } = await supabase.from("arrendatarios").update({ nombre: f.nombre, telefono: f.telefono, documento: f.documento, activo: f.activo !== false }).eq("id", f.id);
    if (error) { console.error("editArrendatario error:", error); return; }
    setArrendatarios((p) => p.map((x) => x.id === f.id ? { ...x, ...f, activo: f.activo !== false } : x));
  };
  const deleteArrendatario = async (id) => {
    const { error } = await supabase.from("arrendatarios").delete().eq("id", id);
    if (error) { console.error("deleteArrendatario error:", error); return; }
    setArrendatarios((p) => p.filter((x) => x.id !== id));
  };
  const toggleActivoArrendatario = async (arrendatario) => {
    const { error } = await supabase.from("arrendatarios").update({ activo: !arrendatario.activo }).eq("id", arrendatario.id);
    if (error) { console.error("toggleActivoArrendatario error:", error); return; }
    setArrendatarios((p) => p.map((x) => x.id === arrendatario.id ? { ...x, activo: !arrendatario.activo } : x));
  };

  // Corrige el cierre de un arriendo ya finalizado (fecha de terminación,
  // saldo recalculado). Si el arrendatario nunca tuvo registro de cierre, lo crea.
  const reactivarArrendatario = async ({ historialId, datos }) => {
    const fila = toHistorialRow(datos);
    if (historialId) {
      const { data, error } = await supabase.from("historial_arrendatarios").update(fila).eq("id", historialId).select().single();
      if (error) { console.error("reactivarArrendatario update error:", error); return; }
      if (data) setHistorial((p) => p.map((x) => (x.id === historialId ? mapHistorial(data) : x)));
    } else {
      const { data, error } = await supabase.from("historial_arrendatarios").insert([fila]).select().single();
      if (error) { console.error("reactivarArrendatario insert error:", error); return; }
      if (data) setHistorial((p) => [mapHistorial(data), ...p]);
    }
  };

  const addPago = async (f) => {
    const { data, error } = await supabase.from("pagos").insert([toPagoRow(f)]).select().single();
    if (error) { console.error("addPago error:", error); return; }
    if (data) setPagos((p) => [mapPago(data), ...p]);
  };
  const editPago = async (f) => {
    const { error } = await supabase.from("pagos").update(toPagoRow(f)).eq("id", f.id);
    if (error) { console.error("editPago error:", error); return; }
    setPagos((p) => p.map((x) => x.id === f.id ? { ...x, ...f } : x));
  };
  const deletePago = async (id) => {
    const { error } = await supabase.from("pagos").delete().eq("id", id);
    if (error) { console.error("deletePago error:", error); return; }
    setPagos((p) => p.filter((x) => x.id !== id));
  };
  const asignarNumeroComprobante = async (pagoId, numeroComprobante) => {
    const { error } = await supabase.from("pagos").update({ numero_comprobante: numeroComprobante }).eq("id", pagoId);
    if (error) { console.error("asignarNumeroComprobante error:", error); return; }
    setPagos((p) => p.map((x) => x.id === pagoId ? { ...x, numeroComprobante } : x));
  };

  const addArrendador = async (f) => {
    const { data, error } = await supabase.from("arrendador_config").insert([toArrendadorRow(f)]).select().single();
    if (error) { console.error("addArrendador error:", error); return; }
    if (data) setArrendadores((p) => [...p, mapArrendador(data)].sort((a, b) => a.nombre.localeCompare(b.nombre)));
  };
  const editArrendador = async (f) => {
    const { error } = await supabase.from("arrendador_config").update(toArrendadorRow(f)).eq("id", f.id);
    if (error) { console.error("editArrendador error:", error); return; }
    setArrendadores((p) => p.map((x) => x.id === f.id ? { ...x, ...f } : x));
  };
  const deleteArrendador = async (id) => {
    const { error } = await supabase.from("arrendador_config").delete().eq("id", id);
    if (error) { console.error("deleteArrendador error:", error); return; }
    setArrendadores((p) => p.filter((x) => x.id !== id));
  };

  const addCuentaCobro = async (f) => {
    const { data, error } = await supabase.from("cuentas_cobro").insert([toCuentaCobroRow(f)]).select().single();
    if (error) { console.error("addCuentaCobro error:", error); return null; }
    if (!data) return null;
    const cuenta = mapCuentaCobro(data);
    setCuentasCobro((p) => [cuenta, ...p]);
    return cuenta;
  };

  // Cierra un arriendo: guarda el período en Histórico, libera el inmueble
  // (queda vacante, sin fecha de inicio) y marca al arrendatario Inactivo.
  // Los 3 pasos van en este orden porque si algo falla a mitad de camino es
  // preferible que el historial ya haya quedado guardado (no se pierde el
  // registro) antes que el inmueble o el arrendatario queden en un estado
  // a medias sin rastro de por qué.
  const finalizarArriendo = async (datos) => {
    const { data, error } = await supabase.from("historial_arrendatarios").insert([toHistorialRow(datos)]).select().single();
    if (error) { console.error("finalizarArriendo historial error:", error); return; }
    if (data) setHistorial((p) => [mapHistorial(data), ...p]);

    const { error: errInmueble } = await supabase.from("inmuebles").update({ arrendatario_id: null, fecha_inicio_arriendo: null }).eq("id", datos.inmuebleId);
    if (errInmueble) { console.error("finalizarArriendo inmueble error:", errInmueble); return; }
    setInmuebles((p) => p.map((x) => x.id === datos.inmuebleId ? { ...x, arrendatarioId: "", fechaInicioArriendo: "" } : x));

    const { error: errArrendatario } = await supabase.from("arrendatarios").update({ activo: false }).eq("id", datos.arrendatarioId);
    if (errArrendatario) { console.error("finalizarArriendo arrendatario error:", errArrendatario); return; }
    setArrendatarios((p) => p.map((x) => x.id === datos.arrendatarioId ? { ...x, activo: false } : x));
  };

  if (loading) return <div style={{ padding: 40, color: "#64748b", fontSize: 13 }}>Cargando…</div>;

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 20, flexWrap: "wrap" }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => !t.proximamente && setTab(t.id)}
            disabled={t.proximamente}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "9px 18px", borderRadius: 8, border: "none", fontWeight: 600, fontSize: 13, cursor: t.proximamente ? "default" : "pointer",
              background: tab === t.id ? BLUE.primary : t.proximamente ? "transparent" : "#fff",
              color: tab === t.id ? "#fff" : t.proximamente ? "#bbb" : "#555",
              boxShadow: t.proximamente ? "none" : "0 1px 4px rgba(15,23,42,0.08)",
            }}
          >
            {t.label}
            {t.proximamente && (
              <span style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: "#c7ccd6", border: "1px solid #e2e5ea", borderRadius: 20, padding: "1px 6px" }}>
                Pronto
              </span>
            )}
          </button>
        ))}
      </div>

      {tab === "dashboard" && <DashboardTab inmuebles={inmuebles} arrendatarios={arrendatarios} pagos={pagos} />}
      {tab === "inmuebles" && <InmueblesTab inmuebles={inmuebles} arrendatarios={arrendatarios} arrendadores={arrendadores} onAdd={addInmueble} onEdit={editInmueble} onDelete={deleteInmueble} />}
      {tab === "arrendatarios" && <ArrendatariosTab arrendatarios={arrendatarios} inmuebles={inmuebles} pagos={pagos} arrendadores={arrendadores} cuentasCobro={cuentasCobro} historial={historial} onAdd={addArrendatario} onEdit={editArrendatario} onDelete={deleteArrendatario} onAsignarInmueble={asignarInmuebleAArrendatario} onToggleActivo={toggleActivoArrendatario} onAgregarCuentaCobro={addCuentaCobro} onFinalizarArriendo={finalizarArriendo} onReactivar={reactivarArrendatario} />}
      {tab === "pagos" && <PagosTab pagos={pagos} inmuebles={inmuebles} arrendatarios={arrendatarios} arrendadores={arrendadores} onAdd={addPago} onEdit={editPago} onDelete={deletePago} onAsignarNumero={asignarNumeroComprobante} />}
      {tab === "alertas" && <AlertasTab inmuebles={inmuebles} arrendatarios={arrendatarios} pagos={pagos} />}
      {tab === "arrendadores" && <ArrendadoresTab arrendadores={arrendadores} inmuebles={inmuebles} onAdd={addArrendador} onEdit={editArrendador} onDelete={deleteArrendador} />}
      {tab === "historico" && <HistoricoTab historial={historial} pagos={pagos} />}
      {tab === "cuadre" && <CuadreAlejandroTab inmuebles={inmuebles} arrendatarios={arrendatarios} pagos={pagos} />}
    </div>
  );
};

export default ArriendosPage;
