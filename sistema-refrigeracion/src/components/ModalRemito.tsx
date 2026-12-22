"use client";

import { useState, useEffect } from "react";
import { crearComprobante, getSiguienteNumeroComprobante } from "@/actions/comprobantes";
import { obtenerInsumosDeOrden, obtenerServiciosDeOrden } from "@/actions/ordenes";
import { TIPO_REMITO } from "@/lib/estadoComprobante";

interface Orden {
    id_orden: number;
    estado_trabajo: string | null;
    cliente: { id_cliente: number; nombre: string; apellido: string } | null;
}

interface Props {
    ordenes: Orden[];
    openWithOrdenId?: string;
}

/** Linea de la orden tal como sale en el remito: descripcion y cantidad, sin precio. */
interface LineaRemito {
    key: string;
    descripcion: string;
    cantidad: string;
}

const inputCls =
    "w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400";

// Un remito documenta lo entregado: no tiene precios, IVA, descuentos ni
// vencimiento, no mueve stock y no genera deuda. Se guarda en `comprobante`
// con tipo "Remito" via crearComprobante, que ya aplica esas reglas.
export default function ModalRemito({ ordenes, openWithOrdenId }: Props) {
    // Desde /ordenes (?orden=X) el modal se monta ya abierto con la orden
    // elegida; si la orden no esta entre las disponibles, abre sin seleccion.
    const [abierto, setAbierto] = useState(!!openWithOrdenId);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [idOrden, setIdOrden] = useState(() =>
        openWithOrdenId && ordenes.some((o) => String(o.id_orden) === openWithOrdenId) ? openWithOrdenId : ""
    );
    const [numero, setNumero] = useState("");
    const [descripcion, setDescripcion] = useState("");
    // Lineas guardadas junto con la orden a la que pertenecen: si cambia la
    // orden elegida, las viejas dejan de mostrarse sin tener que vaciarlas.
    const [detalle, setDetalle] = useState<{ idOrden: string; lineas: LineaRemito[] } | null>(null);
    const lineas = detalle && detalle.idOrden === idOrden ? detalle.lineas : [];

    /* Numero sugerido al abrir */
    useEffect(() => {
        if (!abierto) return;
        let vigente = true;
        getSiguienteNumeroComprobante(TIPO_REMITO, true).then((num) => {
            if (vigente) setNumero(num);
        });
        return () => { vigente = false; };
    }, [abierto]);

    /* Lineas de la orden seleccionada (solo para mostrar qué va a salir en el remito) */
    useEffect(() => {
        if (!idOrden) return;
        let vigente = true;
        Promise.all([
            obtenerServiciosDeOrden(Number(idOrden)),
            obtenerInsumosDeOrden(Number(idOrden)),
        ]).then(([servicios, insumos]) => {
            if (!vigente) return;
            setDetalle({ idOrden, lineas: [
                ...servicios.map((s) => ({
                    key: `srv-${s.id_detalle_srv}`,
                    descripcion: s.descripcion_libre || s.servicio?.nombre || "Servicio",
                    cantidad: String(s.cantidad || 1),
                })),
                ...insumos.map((i) => ({
                    key: `ins-${i.id_detalle_ins}`,
                    descripcion: i.descripcion_libre || i.insumo?.nombre || "Insumo",
                    cantidad: `${Number(i.cantidad_usada)}${i.insumo?.descripcion ? ` ${i.insumo.descripcion}` : ""}`,
                })),
            ] });
        });
        return () => { vigente = false; };
    }, [idOrden]);

    const ordenSeleccionada = ordenes.find((o) => String(o.id_orden) === idOrden);

    function resetForm() {
        setIdOrden("");
        setNumero("");
        setDescripcion("");
        setDetalle(null);
        setError(null);
    }

    async function handleGuardar() {
        if (!idOrden) {
            setError("Seleccioná la orden del remito.");
            return;
        }
        if (!numero.trim()) {
            setError("Completá el número del remito.");
            return;
        }

        setCargando(true);
        setError(null);

        const resultado = await crearComprobante({
            id_orden: Number(idOrden),
            tipo: TIPO_REMITO,
            fiscal: true,
            // Mismo formato que se usaba desde ModalComprobante ("Remito R-0001")
            num_comprobante: `${TIPO_REMITO} ${numero.trim()}`,
            descripcion: descripcion.trim() || undefined,
            insumos: [],
        });

        setCargando(false);

        if (resultado.success) {
            setAbierto(false);
            resetForm();
        } else {
            setError(resultado.error || "Error al crear el remito.");
        }
    }

    return (
        <>
            <button
                onClick={() => { resetForm(); setAbierto(true); }}
                className="bg-emerald-600 text-white px-4 py-2 rounded shadow hover:bg-emerald-700 transition font-medium"
            >
                + Nuevo Remito
            </button>

            {abierto && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex justify-center items-stretch md:items-center z-[9999] p-0 md:p-4">
                    <div className="bg-white md:rounded-2xl shadow-2xl w-full max-w-xl flex flex-col text-gray-800 overflow-hidden md:max-h-[calc(100vh-2rem)]">

                        {/* Header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b bg-gradient-to-r from-emerald-600 to-emerald-700 text-white md:rounded-t-2xl shrink-0">
                            <div>
                                <h3 className="text-lg font-bold tracking-wide">Nuevo Remito</h3>
                                <p className="text-emerald-100 text-xs mt-0.5">
                                    Documenta lo entregado. No lleva precios, no descuenta stock ni genera deuda.
                                </p>
                            </div>
                            <button
                                onClick={() => setAbierto(false)}
                                className="text-white/70 hover:text-white text-2xl leading-none transition"
                            >
                                &times;
                            </button>
                        </div>

                        {/* Cuerpo */}
                        <div className="px-6 py-5 space-y-5 overflow-y-auto flex-1 min-h-0">
                            {error && (
                                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-2">
                                    {error}
                                </div>
                            )}

                            <section>
                                <h4 className="text-xs font-bold uppercase tracking-widest text-emerald-700 mb-3 border-b pb-1">
                                    Orden de Trabajo
                                </h4>
                                <label className="block text-xs font-medium text-gray-500 mb-1">Orden *</label>
                                <select
                                    value={idOrden}
                                    onChange={(e) => setIdOrden(e.target.value)}
                                    className={inputCls}
                                >
                                    <option value="">Seleccioná una orden...</option>
                                    {ordenes.map((o) => (
                                        <option key={o.id_orden} value={o.id_orden}>
                                            Orden #{o.id_orden} - {o.cliente ? `${o.cliente.apellido}, ${o.cliente.nombre}` : "Sin cliente"} ({o.estado_trabajo ?? "Pendiente"})
                                        </option>
                                    ))}
                                </select>

                                {ordenSeleccionada && (
                                    <div className="mt-3 flex items-center justify-between bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2 text-xs">
                                        <span className="text-emerald-800 font-semibold">
                                            Cliente: {ordenSeleccionada.cliente
                                                ? `${ordenSeleccionada.cliente.apellido}, ${ordenSeleccionada.cliente.nombre}`
                                                : "Sin cliente asignado"}
                                        </span>
                                        <span className="text-emerald-700 font-bold">
                                            N° Orden: #{String(ordenSeleccionada.id_orden).padStart(5, "0")}
                                        </span>
                                    </div>
                                )}

                                {idOrden && (
                                    <div className="mt-3">
                                        <p className="text-xs font-semibold text-gray-500 mb-1.5">Detalle que sale en el remito:</p>
                                        {lineas.length === 0 ? (
                                            <p className="text-xs text-gray-400">La orden no tiene servicios ni insumos cargados.</p>
                                        ) : (
                                            <div className="space-y-1">
                                                {lineas.map((l) => (
                                                    <div key={l.key} className="flex justify-between bg-gray-50 border rounded-lg px-3 py-1.5 text-sm">
                                                        <span className="text-gray-800">{l.descripcion}</span>
                                                        <span className="text-gray-500 text-xs font-semibold">x{l.cantidad}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        <p className="text-[11px] text-gray-400 mt-1.5">
                                            Para cambiar el detalle, editá la orden antes de emitir el remito.
                                        </p>
                                    </div>
                                )}
                            </section>

                            <section>
                                <h4 className="text-xs font-bold uppercase tracking-widest text-emerald-700 mb-3 border-b pb-1">
                                    Datos del Remito
                                </h4>
                                <div className="space-y-4">
                                    <div>
                                        <label className="block text-xs font-medium text-gray-500 mb-1">Número (Ej: R-0001)</label>
                                        <input
                                            type="text"
                                            value={numero}
                                            onChange={(e) => setNumero(e.target.value)}
                                            placeholder="R-0001"
                                            className={inputCls}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-medium text-gray-500 mb-1">Descripción / Notas</label>
                                        <textarea
                                            value={descripcion}
                                            onChange={(e) => setDescripcion(e.target.value)}
                                            rows={2}
                                            className={`${inputCls} resize-none`}
                                        />
                                    </div>
                                </div>
                            </section>
                        </div>

                        {/* Footer */}
                        <div className="flex justify-end gap-3 px-6 py-4 border-t bg-gray-50 md:rounded-b-2xl shrink-0">
                            <button
                                onClick={() => setAbierto(false)}
                                className="px-5 py-2 text-sm border rounded-lg text-gray-600 hover:bg-gray-100 font-medium transition"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={() => handleGuardar()}
                                disabled={cargando}
                                className="px-5 py-2 text-sm bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                            >
                                {cargando ? (
                                    <>
                                        <span className="animate-spin inline-block w-3 h-3 border-2 border-white border-t-transparent rounded-full" />
                                        Guardando...
                                    </>
                                ) : (
                                    "Guardar Remito"
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
