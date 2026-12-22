import { getRemitos, getOrdenesParaRemito } from "@/actions/comprobantes";
import { ESTADOS_COMPROBANTE } from "@/lib/estadoComprobante";
import ModalRemito from "@/components/ModalRemito";
import BotonImprimirComprobante from "@/components/BotonImprimirComprobante";
import BotonAnularComprobante from "@/components/BotonAnularComprobante";

export default async function RemitosPage({
    searchParams,
}: {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const params = await searchParams;
    const ordenIdQuery = typeof params.orden === "string" ? params.orden : undefined;
    const remitoResaltado = typeof params.remito === "string" ? Number(params.remito) : null;

    const [remitos, ordenes] = await Promise.all([
        getRemitos(),
        getOrdenesParaRemito(),
    ]);

    const formatDate = (date: string | Date | null) => {
        if (!date) return "-";
        return new Date(date).toLocaleDateString("es-AR", { timeZone: "UTC" });
    };

    return (
        <div className="p-8 pb-20 font-sans max-w-7xl mx-auto">
            <div className="flex justify-between items-center mb-6">
                <div>
                    <h1 className="text-3xl font-bold text-gray-800">Remitos</h1>
                    <p className="text-sm text-gray-500 mt-1">
                        Documentan la entrega: no llevan precios, no descuentan stock ni generan deuda.
                    </p>
                </div>
                <ModalRemito ordenes={ordenes} openWithOrdenId={ordenIdQuery} />
            </div>

            <div className="bg-white rounded shadow text-black overflow-hidden">
                <div className="hidden md:grid grid-cols-6 font-bold bg-gray-50 border-b p-4 text-sm text-gray-700">
                    <div>Fecha</div>
                    <div>Número</div>
                    <div>Cliente</div>
                    <div>Orden</div>
                    <div>Notas</div>
                    <div className="text-right">Acciones</div>
                </div>

                {remitos.length === 0 ? (
                    <div className="p-8 text-center text-gray-500">
                        Todavía no se emitieron remitos.
                    </div>
                ) : (
                    remitos.map((remito) => {
                        const anulado = remito.estado_pago === ESTADOS_COMPROBANTE.ANULADA;
                        const cliente = remito.orden_trabajo?.cliente;
                        const nombreCliente = cliente ? `${cliente.apellido}, ${cliente.nombre}` : "Sin cliente";
                        const orden = remito.id_orden ? `#${String(remito.id_orden).padStart(5, "0")}` : "-";
                        const key = `remito-${remito.id_comprobante}`;

                        const numero = (
                            <>
                                {remito.num_comprobante || `#${remito.id_comprobante}`}
                                {anulado && (
                                    <span className="ml-2 px-2 py-0.5 rounded text-[10px] font-bold bg-gray-200 text-gray-500 border border-gray-300">
                                        ANULADO
                                    </span>
                                )}
                            </>
                        );

                        const acciones = (
                            <>
                                <BotonImprimirComprobante idComprobante={remito.id_comprobante} />
                                {!anulado && <BotonAnularComprobante idComprobante={remito.id_comprobante} esRemito />}
                            </>
                        );

                        return (
                            <div
                                key={key}
                                id={key}
                                className={`border-b text-sm scroll-mt-24 ${anulado ? "opacity-50" : ""} ${
                                    remito.id_comprobante === remitoResaltado
                                        ? "bg-emerald-50 ring-2 ring-emerald-500 ring-inset"
                                        : "hover:bg-gray-50"
                                }`}
                            >
                                {/* Tarjeta móvil */}
                                <div className="p-4 md:hidden">
                                    <div className="flex justify-between items-start gap-2">
                                        <div className="font-semibold text-gray-800">{numero}</div>
                                        <div className="text-gray-900 text-xs">{formatDate(remito.fecha_emision)}</div>
                                    </div>
                                    <div className="text-gray-600 mt-1">{nombreCliente}</div>
                                    <div className="text-gray-500 text-xs mt-1">Orden {orden}</div>
                                    {remito.descripcion && (
                                        <div className="text-gray-500 text-xs mt-1">{remito.descripcion}</div>
                                    )}
                                    <div className="flex justify-end gap-4 text-lg opacity-70 mt-3">{acciones}</div>
                                </div>

                                {/* Fila escritorio */}
                                <div className="hidden md:grid grid-cols-6 items-center p-4">
                                    <div className="text-gray-900">{formatDate(remito.fecha_emision)}</div>
                                    <div className="font-semibold text-gray-800">{numero}</div>
                                    <div className="text-gray-600">{nombreCliente}</div>
                                    <div className="text-gray-600">{orden}</div>
                                    <div className="text-gray-500 text-xs truncate pr-4" title={remito.descripcion || ""}>
                                        {remito.descripcion || "-"}
                                    </div>
                                    <div className="text-right flex justify-end gap-3 text-lg opacity-70">{acciones}</div>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
}
