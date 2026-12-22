import { getComprobantes, getOrdenesPendientesFacturacion } from "@/actions/comprobantes";
import { obtenerClientesConDeuda, obtenerCobros } from "@/actions/cobros";
import { ESTADOS_COMPROBANTE, TIPO_REMITO } from "@/lib/estadoComprobante";
import FiltrosComprobantes from "@/components/FiltrosComprobantes";
import ModalComprobante from "@/components/ModalComprobante";
import ModalCobro from "@/components/ModalCobro";
import BotonImprimirComprobante from "@/components/BotonImprimirComprobante";
import BotonImprimirRecibo from "@/components/BotonImprimirRecibo";
import BotonAnularCobro from "@/components/BotonAnularCobro";
import BotonAnularComprobante from "@/components/BotonAnularComprobante";

type FilaComprobante = {
    key: string;
    origen: "comprobante" | "recibo";
    id: number;
    tipo: string | null;
    fecha: string | Date;
    fecha_vencimiento: string | Date | null;
    comprobante: string | null;
    nombreCliente: string;
    textoBusqueda: string;
    total: number | null;
    saldo: number | null;
    estado_pago: string | null;
    /** solo comprobantes: true = cargada en ARCA, false = interna; null en recibos */
    fiscal: boolean | null;
};

export default async function ComprobantesPage({
    searchParams,
}: {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await searchParams;
    const ordenIdQuery = typeof params.orden === "string" ? params.orden : undefined;
    const comprobanteResaltado = typeof params.comprobante === "string" ? Number(params.comprobante) : null;
    const fechaInicioStr = typeof params.fechaInicio === "string" ? params.fechaInicio : "";
    const fechaFinStr = typeof params.fechaFin === "string" ? params.fechaFin : "";
    const filtroCliente = typeof params.cliente === "string" ? params.cliente.toLowerCase() : "";
    const filtroTipo = typeof params.tipo === "string" ? params.tipo : "";
    const filtroEstado = typeof params.estado === "string" ? params.estado.toUpperCase() : "";
    const soloConSaldo = params.conSaldo === "1";
    const filtroFiscal = params.fiscal === "1" ? true : params.fiscal === "0" ? false : null;

    const [comprobantesOriginales, ordenesPendientes, clientesConDeuda, recibosOriginales] = await Promise.all([
        getComprobantes(),
        getOrdenesPendientesFacturacion(),
        obtenerClientesConDeuda(),
        obtenerCobros(),
    ]);

    // Los informes técnicos y los remitos no se cobran ni generan deuda:
    // tienen su propia sección (/informes-tecnicos, /remitos) y no aparecen acá.
    const filasComprobante: FilaComprobante[] = comprobantesOriginales
        .filter((f) => f.tipo !== "Informe Tecnico" && f.tipo !== TIPO_REMITO)
        .map((f) => {
        const cliente = f.orden_trabajo?.cliente;
        const nombreCliente = cliente
            ? `${cliente.nombre} ${cliente.apellido}`
            : (f.descripcion || "Desconocido");
        return {
            key: `comprobante-${f.id_comprobante}`,
            origen: "comprobante",
            id: f.id_comprobante,
            tipo: f.tipo,
            fecha: f.fecha_emision,
            fecha_vencimiento: f.fecha_vencimiento,
            comprobante: f.num_comprobante,
            nombreCliente,
            textoBusqueda: `${nombreCliente} ${f.descripcion || ""}`.toLowerCase(),
            total: f.monto_total !== null ? Number(f.monto_total) : null,
            saldo: f.saldo_pendiente !== null ? Number(f.saldo_pendiente) : null,
            estado_pago: f.estado_pago,
            // ARCA / interna solo aplica a comprobantes (los remitos no eligen)
            fiscal: f.tipo === "Factura" ? f.fiscal : null,
        };
    });

    const filasRecibo: FilaComprobante[] = recibosOriginales.map((r) => {
        const nombreCliente = r.cliente ? `${r.cliente.nombre} ${r.cliente.apellido}` : "Desconocido";
        return {
            key: `recibo-${r.id_recibo}`,
            origen: "recibo",
            id: r.id_recibo,
            tipo: null,
            fecha: r.fecha_pago,
            fecha_vencimiento: null,
            comprobante: r.fecha_anulacion ? `Recibo #${r.id_recibo} (anulado)` : `Recibo #${r.id_recibo}`,
            nombreCliente,
            textoBusqueda: `${nombreCliente} ${r.observacion || ""}`.toLowerCase(),
            total: Number(r.monto_total),
            saldo: null,
            estado_pago: null,
            fiscal: null,
        };
    });

    const todasLasFilas = [...filasComprobante, ...filasRecibo];

    // Filtramos en memoria (o podrías pasarlo a Prisma)
    const comprobantes = todasLasFilas.filter((fila) => {
        if (fechaInicioStr) {
            const fi = new Date(`${fechaInicioStr}T00:00:00`);
            if (new Date(fila.fecha) < fi) return false;
        }

        if (fechaFinStr) {
            const ff = new Date(`${fechaFinStr}T23:59:59.999`);
            if (new Date(fila.fecha) > ff) return false;
        }

        if (filtroCliente) {
            if (!fila.textoBusqueda.includes(filtroCliente)) return false;
        }

        if (filtroTipo === "Recibo") {
            if (fila.origen !== "recibo") return false;
        } else if (filtroTipo) {
            if (fila.origen !== "comprobante" || fila.tipo !== filtroTipo) return false;
        }

        // Estado y saldo solo tienen sentido para comprobantes facturables;
        // un filtro de estado/saldo activo excluye naturalmente los recibos,
        // que no tienen valor en esas columnas.
        if (filtroEstado) {
            if (fila.estado_pago !== filtroEstado) return false;
        }

        if (soloConSaldo) {
            if (!(fila.saldo !== null && fila.saldo > 0)) return false;
        }

        // Fiscal/interna es un eje de los comprobantes: con el filtro activo los
        // recibos y remitos (fiscal = null) quedan afuera.
        if (filtroFiscal !== null) {
            if (fila.fiscal !== filtroFiscal) return false;
        }

        return true;
    });

    const formatCurrency = (amount: number) => {
        return new Intl.NumberFormat("es-AR", {
            style: "currency",
            currency: "ARS",
        }).format(amount);
    };

    const formatDate = (date: string | Date | null) => {
        if (!date) return "-";
        const d = new Date(date);
        return d.toLocaleDateString("es-AR", { timeZone: "UTC" });
    };

    return (
        <div className="p-8 pb-20 font-sans max-w-7xl mx-auto">
            <div className="flex justify-between items-center mb-6">
                <h1 className="text-3xl font-bold text-gray-800">Comprobantes</h1>
                <div className="flex gap-3">
                    <ModalCobro clientes={clientesConDeuda} />
                    <ModalComprobante ordenes={ordenesPendientes} openWithOrdenId={ordenIdQuery} />
                </div>
            </div>

            <FiltrosComprobantes />

            <div className="bg-white rounded shadow text-black overflow-hidden">
                <div className="hidden md:grid grid-cols-7 font-bold bg-gray-50 border-b p-4 text-sm text-gray-700">
                    <div>Fecha / Venc.</div>
                    <div>Comprobante</div>
                    <div>Cliente</div>
                    <div>Total</div>
                    <div>Saldo</div>
                    <div>Estado</div>
                    <div className="text-right">Acciones</div>
                </div>

                {comprobantes.length === 0 ? (
                    <div className="p-8 text-center text-gray-500">
                        No se encontraron comprobantes con los filtros actuales.
                    </div>
                ) : (
                    comprobantes.map((fila) => {
                        // Un comprobante no facturable (ej. un recibo) no tiene estado
                        // de pago ni saldo: la columna va vacía, nunca en $0,00 ni con
                        // el badge NO_APLICA.
                        const esFacturable = fila.origen === "comprobante" && fila.estado_pago !== ESTADOS_COMPROBANTE.NO_APLICA;

                        let badgeColor = "bg-gray-200 text-gray-800";
                        switch (fila.estado_pago) {
                            case "PAGADA": badgeColor = "bg-green-100 text-green-800 border border-green-200"; break;
                            case "IMPAGA": badgeColor = "bg-red-100 text-red-800 border border-red-200"; break;
                            case "PARCIAL": badgeColor = "bg-yellow-100 text-yellow-800 border border-yellow-200"; break;
                            case "ANULADA": badgeColor = "bg-gray-200 text-gray-500 border border-gray-300"; break;
                        }

                        // Calcular si vencio
                        let vencioTag = null;
                        if (esFacturable && fila.fecha_vencimiento && fila.estado_pago !== "PAGADA" && fila.estado_pago !== "ANULADA") {
                            const venc = new Date(fila.fecha_vencimiento);
                            const hoy = new Date();
                            if (venc < hoy) {
                                vencioTag = <div className="text-xs text-red-600 font-semibold mt-1">Venció {formatDate(venc)}</div>;
                            }
                        }

                        const badgeFiscal = fila.fiscal === null ? null : (
                            <span className="inline-flex items-center mt-1">
                                {fila.fiscal ? (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-800 border border-sky-200">ARCA</span>
                                ) : (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">Interna</span>
                                )}
                            </span>
                        );

                        const acciones = fila.origen === "recibo" ? (
                            <>
                                <BotonImprimirRecibo idRecibo={fila.id} />
                                <BotonAnularCobro idRecibo={fila.id} />
                            </>
                        ) : (
                            <>
                                <BotonImprimirComprobante idComprobante={fila.id} />
                                {fila.estado_pago !== ESTADOS_COMPROBANTE.ANULADA && (
                                    <BotonAnularComprobante idComprobante={fila.id} />
                                )}
                            </>
                        );

                        return (
                            <div
                                key={fila.key}
                                id={fila.key}
                                className={`border-b text-sm scroll-mt-24 ${
                                    fila.origen === "comprobante" && fila.id === comprobanteResaltado
                                        ? "bg-blue-100 ring-2 ring-blue-500 ring-inset"
                                        : "hover:bg-gray-50"
                                }`}
                            >
                                {/* Tarjeta móvil */}
                                <div className="p-4 md:hidden">
                                    <div className="flex justify-between items-start gap-2">
                                        <div>
                                            <div className="font-semibold text-gray-800">{fila.comprobante}</div>
                                            {badgeFiscal}
                                            <div className="text-gray-600">{fila.nombreCliente}</div>
                                        </div>
                                        <div className="text-right">
                                            <div className="font-bold text-blue-800">
                                                {fila.total !== null ? formatCurrency(fila.total) : "-"}
                                            </div>
                                            {esFacturable && (
                                                <div className="font-bold text-red-700 text-xs mt-0.5">
                                                    Saldo: {formatCurrency(fila.saldo ?? 0)}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    <div className="flex justify-between items-center mt-3">
                                        <div>
                                            <div className="text-gray-900">{formatDate(fila.fecha)}</div>
                                            {vencioTag || <div className="text-xs text-gray-400 mt-1">{esFacturable && fila.fecha_vencimiento ? `Vence ${formatDate(fila.fecha_vencimiento)}` : ""}</div>}
                                        </div>
                                        {esFacturable ? (
                                            <span className={`px-2 py-1 rounded text-xs font-bold ${badgeColor}`}>
                                                {fila.estado_pago}
                                            </span>
                                        ) : (
                                            <span className="text-gray-400">-</span>
                                        )}
                                    </div>
                                    <div className="flex justify-end gap-4 text-lg opacity-70 mt-3">
                                        {acciones}
                                    </div>
                                </div>

                                {/* Fila escritorio */}
                                <div className="hidden md:grid grid-cols-7 items-center p-4">
                                    <div>
                                        <div className="text-gray-900">{formatDate(fila.fecha)}</div>
                                        {vencioTag || <div className="text-xs text-gray-400 mt-1">{esFacturable && fila.fecha_vencimiento ? `Vence ${formatDate(fila.fecha_vencimiento)}` : ""}</div>}
                                    </div>
                                    <div>
                                        <div className="font-semibold text-gray-800">{fila.comprobante}</div>
                                        {badgeFiscal}
                                    </div>
                                    <div className="text-gray-600">{fila.nombreCliente}</div>
                                    <div className="font-bold text-blue-800">
                                        {fila.total !== null ? formatCurrency(fila.total) : "-"}
                                    </div>
                                    <div className="font-bold text-red-700">
                                        {esFacturable ? formatCurrency(fila.saldo ?? 0) : <span className="text-gray-400 font-normal">-</span>}
                                    </div>
                                    <div>
                                        {esFacturable ? (
                                            <span className={`px-2 py-1 rounded text-xs font-bold ${badgeColor}`}>
                                                {fila.estado_pago}
                                            </span>
                                        ) : (
                                            <span className="text-gray-400">-</span>
                                        )}
                                    </div>
                                    <div className="text-right flex justify-end gap-3 text-lg opacity-70">
                                        {acciones}
                                    </div>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
}
