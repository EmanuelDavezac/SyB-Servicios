"use server";

import { Prisma, type insumo as InsumoModel } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { serializar } from "@/lib/serializar";
import { revalidatePath } from "next/cache";
import { ESTADOS_COMPROBANTE, TIPOS_COMPROBANTE_FACTURABLE, TIPO_REMITO, esTipoFacturable } from "@/lib/estadoComprobante";
import { calcularImportes, alicuotaValida, ALICUOTA_IVA_DEFAULT, type ImportesComprobante } from "@/lib/comprobantes";
import { requerirUsuario } from "@/lib/sesion";
import { fechaActualArgentina } from "@/lib/fechas";

// Mitad de la unidad mas chica que admite stock_actual/cantidad_usada
// (Decimal(10,3)): evita falsos positivos de "falta stock" por ruido de
// redondeo al sumar varias lineas, sin esconder un faltante real.
const TOLERANCIA_STOCK = 0.0005;

export interface StockInsuficienteItem {
  id_insumo: number;
  nombre: string;
  /** insumo.descripcion: unidad de medida en texto libre (ej. "kg", "m") */
  unidad: string | null;
  disponible: number;
  requerido: number;
  faltante: number;
}

// Se tira dentro de la transaccion para abortarla (nada queda escrito) y se
// atrapa en el catch de crearComprobante para devolver la lista estructurada en
// vez de un string: ModalComprobante necesita los numeros para armar la tabla de
// confirmacion, no solo un mensaje.
class StockInsuficienteParaFacturar extends Error {
  constructor(public readonly detalle: StockInsuficienteItem[]) {
    super(`Stock insuficiente para ${detalle.length} insumo(s)`);
    this.name = "StockInsuficienteParaFacturar";
  }
}

export async function getComprobantes() {
  try {
        await requerirUsuario();
    const comprobantes = await prisma.comprobante.findMany({
      include: {
        orden_trabajo: {
          include: {
            cliente: true,
          },
        },
      },
      orderBy: [
        { fecha_emision: "desc" },
        { id_comprobante: "desc" }
      ],
    });

    // JSON stringify/parse convierte los Decimal para poder pasarlos a Client Components
    return serializar(comprobantes);
  } catch (error) {
    console.error("Error fetching comprobantes:", error);
    return [];
  }
}

// Remitos: viven en la tabla comprobante (tipo = "Remito") pero tienen su
// propia seccion /remitos. No llevan saldo ni estado de pago (NO_APLICA, o
// ANULADA si se anularon) y no mueven stock.
export async function getRemitos() {
  try {
    await requerirUsuario();
    const remitos = await prisma.comprobante.findMany({
      where: { tipo: TIPO_REMITO },
      include: {
        orden_trabajo: {
          include: { cliente: true },
        },
      },
      orderBy: [
        { fecha_emision: "desc" },
        { id_comprobante: "desc" },
      ],
    });
    return serializar(remitos);
  } catch (error) {
    console.error("Error fetching remitos:", error);
    return [];
  }
}

// Ordenes a las que se les puede emitir un remito: cualquier estado (el remito
// puede salir con la entrega, antes de finalizar o de facturar), siempre que
// el cliente siga activo (crearComprobante rechaza clientes dados de baja).
export async function getOrdenesParaRemito() {
  try {
    await requerirUsuario();
    const ordenes = await prisma.orden_trabajo.findMany({
      where: {
        // estado es Boolean? : un NULL cuenta como activo (NOT false lo excluiria)
        OR: [
          { id_cliente: null },
          { cliente: { estado: true } },
          { cliente: { estado: null } },
        ],
      },
      select: {
        id_orden: true,
        estado_trabajo: true,
        cliente: { select: { id_cliente: true, nombre: true, apellido: true } },
      },
      orderBy: [
        { fecha_creacion: "desc" },
        { id_orden: "desc" },
      ],
    });
    return ordenes;
  } catch (error) {
    console.error("Error fetching ordenes para remito:", error);
    return [];
  }
}

export async function getOrdenesPendientesFacturacion() {
  try {
        await requerirUsuario();
    // Órdenes Finalizado que todavía no tienen una Comprobante vigente
    const ordenes = await prisma.orden_trabajo.findMany({
      where: {
        estado_trabajo: "Finalizado",
        // excluye órdenes con una Comprobante vigente; una anulada o un Remito no cuentan
        comprobante: {
          none: {
            tipo: { in: [...TIPOS_COMPROBANTE_FACTURABLE] },
            estado_pago: { not: ESTADOS_COMPROBANTE.ANULADA },
          },
        },
      },
      include: {
        cliente: true,
        comprobante: true,
      },
      orderBy: {
        fecha_creacion: "desc",
      },
    });

    // JSON stringify/parse convierte los Decimal para poder pasarlos a Client Components
    return JSON.parse(JSON.stringify(ordenes));
  } catch (error) {
    console.error("Error fetching ordenes pendientes de facturación:", error);
    return [];
  }
}

// Solo los comprobantes eligen si se cargan en ARCA o son internas; el resto de
// los comprobantes (ej. Remito) queda siempre con fiscal = true.
const TIPO_CON_OPCION_FISCAL = "Factura";

export async function crearComprobante(data: {
  id_orden: number;
  num_comprobante: string;
  tipo: string;
  /** true = se carga en ARCA; false = comprobante interno (se cobra igual, lleva IVA igual) */
  fiscal: boolean;
  punto_venta?: number | null;
  descripcion?: string;
  fecha_vencimiento?: Date;
  insumos?: { id_insumo: number; cantidad: number; alicuota_iva?: number }[];
  tipo_descuento?: "PORCENTAJE" | "EQUIPO" | null;
  descuento_porcentaje?: number | null;
  descuento_monto_equipo?: number | null;
  equipo_descripcion?: string | null;
}) {
  try {
    await requerirUsuario();
    const facturable = esTipoFacturable(data.tipo);
    const fiscal = data.tipo === TIPO_CON_OPCION_FISCAL ? data.fiscal : true;
    const conPuntoVenta = fiscal && data.tipo === TIPO_CON_OPCION_FISCAL;

    const puntoVenta = conPuntoVenta ? (data.punto_venta ?? null) : null;
    if (puntoVenta !== null && (!Number.isInteger(puntoVenta) || puntoVenta < 1 || puntoVenta > 99999)) {
      throw new Error("El punto de venta debe ser un número entero entre 1 y 99999.");
    }

    for (const item of data.insumos ?? []) {
      if (!Number.isFinite(item.cantidad) || item.cantidad <= 0) {
        throw new Error("La cantidad de cada insumo debe ser mayor a 0.");
      }
      if (item.alicuota_iva !== undefined && !alicuotaValida(item.alicuota_iva)) {
        throw new Error("La alícuota de IVA debe estar entre 0 y 100.");
      }
    }

    const numComprobante = data.num_comprobante.trim();
    if (!numComprobante) {
      throw new Error("Completá el número del comprobante.");
    }

    const nuevaComprobante = await prisma.$transaction(async (tx) => {
      // Serializa la emision de comprobantes: con READ COMMITTED, dos
      // crearComprobante simultaneas (dos usuarios o dos pestañas) pasaban las dos
      // los chequeos de "ya facturada" y "numero repetido" antes de que
      // cualquiera commiteara, y se emitian dos comprobantes descontando stock dos
      // veces. El lock se libera solo al terminar la transaccion; las
      // siguientes leen lo que commiteo la anterior.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('emision_comprobante'))`;

      const orden = await tx.orden_trabajo.findUnique({
        where: { id_orden: data.id_orden },
        include: { cliente: true },
      });
      if (!orden) {
        throw new Error(`La orden #${data.id_orden} no existe.`);
      }
      // Mismo criterio que crearOrden: no se emiten comprobantes nuevos a un
      // cliente dado de baja (hay que reactivarlo primero).
      if (orden.cliente && orden.cliente.estado === false) {
        throw new Error("El cliente de la orden está dado de baja: reactivalo para poder facturar.");
      }
      // /comprobantes?orden=X abre el modal con cualquier id de la URL: el
      // estado se valida aca y no solo en el listado de ordenes del modal.
      if (facturable && orden.estado_trabajo !== "Finalizado") {
        throw new Error(`La orden #${data.id_orden} no está Finalizado: solo se comprobanten órdenes terminadas.`);
      }

      // Un numero anulado sigue consumido (no se reusa). Comprobantes fiscales de
      // distinto punto de venta pueden compartir numero.
      const numeroRepetido = await tx.comprobante.findFirst({
        where: {
          tipo: data.tipo,
          fiscal,
          punto_venta: puntoVenta,
          num_comprobante: { equals: numComprobante, mode: "insensitive" },
        },
        select: { id_comprobante: true },
      });
      if (numeroRepetido) {
        throw new Error(`Ya existe un comprobante con el número "${numComprobante}".`);
      }

      // 0. Evitar doble facturación de la misma orden.
      //    Solo una Comprobante vigente por orden; los Remitos no tienen limite.
      if (facturable) {
        const comprobanteExistente = await tx.comprobante.findFirst({
          where: {
            id_orden: data.id_orden,
            tipo: { in: [...TIPOS_COMPROBANTE_FACTURABLE] },
            estado_pago: { not: ESTADOS_COMPROBANTE.ANULADA },
          },
        });
        if (comprobanteExistente) {
          throw new Error(`La orden #${data.id_orden} ya tiene un comprobante registrada (#${comprobanteExistente.id_comprobante})`);
        }
      }

      // 1. Calcular vencimiento por default si no se cargo a mano
      //    (fecha_emision + condicion_pago_dias del cliente). El campo manual
      //    manda si vino cargado: esto no se recalcula sobre comprobantes existentes.
      const fechaEmision = fechaActualArgentina();
      let fechaVencimiento = facturable ? data.fecha_vencimiento : null;
      if (facturable && !fechaVencimiento) {
        const dias = orden.cliente?.condicion_pago_dias ?? 30;
        fechaVencimiento = new Date(fechaEmision);
        // Usamos setUTCDate para evitar corrimientos si el server está en UTC y fechaEmision en 00:00Z
        fechaVencimiento.setUTCDate(fechaVencimiento.getUTCDate() + dias);
      }

      // 2. Insumos ya registrados en la ORDEN (agregados desde ModalOrden
      //    durante el trabajo) + insumos adicionales que llegan de ModalComprobante.
      //    El stock se mueve solo con la Comprobante: un Remito no descuenta.
      const insumosDeOrden = await tx.detalle_orden_insumo.findMany({
        where: { id_orden: data.id_orden },
        include: { insumo: true },
      });

      // Se valida que cada insumo adicional exista (y se trae junto con su
      // precio_venta para la linea nueva) antes de escribir nada.
      const insumosAdicionales: { item: NonNullable<typeof data.insumos>[number]; insumo: InsumoModel }[] = [];
      for (const item of data.insumos ?? []) {
        const insumo = await tx.insumo.findUnique({ where: { id_insumo: item.id_insumo } });
        if (!insumo) {
          throw new Error(`Insumo con ID ${item.id_insumo} no encontrado`);
        }
        insumosAdicionales.push({ item, insumo });
      }

      // 2.1 Calcular cuanto se va a descontar de cada insumo (sumando todas
      //     las lineas que lo usan, de la orden y adicionales) y compararlo
      //     contra el stock disponible. Es el mismo numero que se descuenta
      //     mas abajo: no se duplica el calculo. Si no alcanza, no se comprobante:
      //     el stock nunca queda en negativo.
      const requeridoPorInsumo = new Map<number, { insumo: InsumoModel; requerido: Prisma.Decimal }>();
      if (facturable) {
        const acumular = (id_insumo: number | null, cantidad: Prisma.Decimal.Value, insumo: InsumoModel | null) => {
          if (id_insumo === null || !insumo) return;
          const existente = requeridoPorInsumo.get(id_insumo);
          if (existente) {
            existente.requerido = existente.requerido.plus(cantidad);
          } else {
            requeridoPorInsumo.set(id_insumo, { insumo, requerido: new Prisma.Decimal(cantidad) });
          }
        };

        for (const detalle of insumosDeOrden) {
          acumular(detalle.id_insumo, detalle.cantidad_usada, detalle.insumo);
        }
        for (const { item, insumo } of insumosAdicionales) {
          acumular(item.id_insumo, item.cantidad, insumo);
        }

        const stockInsuficiente: StockInsuficienteItem[] = [];
        for (const { insumo, requerido } of requeridoPorInsumo.values()) {
          const disponible = new Prisma.Decimal(insumo.stock_actual ?? 0);
          const faltante = requerido.minus(disponible);
          if (faltante.greaterThan(TOLERANCIA_STOCK)) {
            stockInsuficiente.push({
              id_insumo: insumo.id_insumo,
              nombre: insumo.nombre,
              unidad: insumo.descripcion,
              disponible: disponible.toNumber(),
              requerido: requerido.toNumber(),
              faltante: faltante.toNumber(),
            });
          }
        }

        if (stockInsuficiente.length > 0) {
          stockInsuficiente.sort((a, b) => a.id_insumo - b.id_insumo);
          throw new StockInsuficienteParaFacturar(stockInsuficiente);
        }
      }

      // 3. Descontar stock de los insumos ya registrados en la orden
      for (const detalle of facturable ? insumosDeOrden : []) {
        if (detalle.id_insumo === null) continue; // id_insumo is nullable in schema; skip if missing
        await tx.insumo.update({
          where: { id_insumo: detalle.id_insumo },
          data: {
            stock_actual: {
              decrement: detalle.cantidad_usada,
            },
          },
        });
      }

      // 3.1 Descontar stock de los adicionales y registrarlos en el detalle
      //     de la orden (compatibilidad con ModalComprobante). Se registran
      //     siempre, facturable o no; lo que depende del tipo es si mueven
      //     stock.
      for (const { item, insumo } of insumosAdicionales) {
        if (facturable) {
          await tx.insumo.update({
            where: { id_insumo: item.id_insumo },
            data: {
              stock_actual: {
                decrement: item.cantidad,
              },
            },
          });
        }

        await tx.detalle_orden_insumo.create({
          data: {
            id_orden: data.id_orden,
            id_insumo: item.id_insumo,
            cantidad_usada: item.cantidad,
            precio_aplicado: insumo.precio_venta,
            alicuota_iva: item.alicuota_iva ?? ALICUOTA_IVA_DEFAULT,
          },
        });
      }

      // 3.2 Re-chequeo despues de descontar: si otro comprobante simultanea
      //     consumio el mismo insumo entre la lectura de 2.1 y el update, el
      //     stock real puede haber quedado negativo. Se aborta la transaccion.
      if (facturable && requeridoPorInsumo.size > 0) {
        const trasDescontar = await tx.insumo.findMany({
          where: { id_insumo: { in: [...requeridoPorInsumo.keys()] } },
        });
        const stockInsuficiente: StockInsuficienteItem[] = [];
        for (const insumo of trasDescontar) {
          const stockFinal = new Prisma.Decimal(insumo.stock_actual ?? 0);
          if (stockFinal.lessThan(-TOLERANCIA_STOCK)) {
            const requerido = requeridoPorInsumo.get(insumo.id_insumo)!.requerido;
            stockInsuficiente.push({
              id_insumo: insumo.id_insumo,
              nombre: insumo.nombre,
              unidad: insumo.descripcion,
              disponible: stockFinal.plus(requerido).toNumber(),
              requerido: requerido.toNumber(),
              faltante: stockFinal.negated().toNumber(),
            });
          }
        }
        if (stockInsuficiente.length > 0) {
          stockInsuficiente.sort((a, b) => a.id_insumo - b.id_insumo);
          throw new StockInsuficienteParaFacturar(stockInsuficiente);
        }
      }

      // 4. Calcular importes a partir de las lineas guardadas en la orden
      //    (incluye los insumos adicionales recien agregados). No se usa
      //    ningun monto que venga del cliente.
      let importes: ImportesComprobante | null = null;
      if (facturable) {
        const [serviciosOrden, insumosOrden] = await Promise.all([
          tx.detalle_orden_servicio.findMany({ where: { id_orden: data.id_orden } }),
          tx.detalle_orden_insumo.findMany({ where: { id_orden: data.id_orden } }),
        ]);
        const lineas = [
          ...serviciosOrden.map((s) => ({
            neto: (s.cantidad || 1) * Number(s.precio_acordado),
            alicuota: Number(s.alicuota_iva),
          })),
          ...insumosOrden.map((i) => ({
            neto: Number(i.cantidad_usada) * Number(i.precio_aplicado),
            alicuota: Number(i.alicuota_iva),
          })),
        ];
        importes = calcularImportes({
          lineas,
          tipoDescuento: data.tipo_descuento,
          descuentoPorcentaje: data.descuento_porcentaje,
          descuentoMontoEquipo: data.descuento_monto_equipo,
          equipoDescripcion: data.equipo_descripcion,
          facturable,
        });
        if (importes.netoBruto <= 0) {
          throw new Error("La orden no tiene servicios ni insumos con precio para facturar.");
        }
      }

      // 5. Crear el comprobante y su IVA discriminado por alicuota
      const alicuotaUnica = importes && importes.desglose.length === 1 ? importes.desglose[0].alicuota : null;
      const comprobante = await tx.comprobante.create({
        data: {
          id_orden: data.id_orden,
          num_comprobante: numComprobante,
          tipo: data.tipo,
          fiscal,
          punto_venta: puntoVenta,
          fecha_emision: fechaEmision,
          fecha_vencimiento: fechaVencimiento,
          neto: importes ? importes.netoGravado : null,
          alicuota_iva: alicuotaUnica,
          tipo_descuento: facturable ? (data.tipo_descuento ?? null) : null,
          descuento_porcentaje: facturable && data.tipo_descuento === "PORCENTAJE" ? (data.descuento_porcentaje ?? null) : null,
          descuento_monto: importes ? importes.descuentoMonto : null,
          equipo_descripcion: facturable && data.tipo_descuento === "EQUIPO" ? (data.equipo_descripcion?.trim() ?? null) : null,
          monto_total: importes ? importes.montoTotal : 0,
          saldo_pendiente: importes ? importes.montoTotal : 0,
          estado_pago: facturable ? ESTADOS_COMPROBANTE.IMPAGA : ESTADOS_COMPROBANTE.NO_APLICA,
          descripcion: data.descripcion,
          comprobante_iva: importes
            ? {
                create: importes.desglose.map((d) => ({
                  alicuota: d.alicuota,
                  neto_gravado: d.netoGravado,
                  monto_iva: d.montoIva,
                })),
              }
            : undefined,
        },
        include: { comprobante_iva: true },
      });

      return comprobante;
    });

    revalidatePath("/comprobantes");
    revalidatePath("/remitos");
    revalidatePath("/insumos");
    revalidatePath("/ordenes");
    return { success: true, comprobante: JSON.parse(JSON.stringify(nuevaComprobante)) };
  } catch (error) {
    if (error instanceof StockInsuficienteParaFacturar) {
      return { success: false, stockInsuficiente: error.detalle, error: error.message };
    }
    console.error("Error creating comprobante:", error);
    return { success: false, error: error instanceof Error ? error.message : "Error al crear el comprobante" };
  }
}

export async function getComprobanteCompleto(id_comprobante: number) {
  try {
        await requerirUsuario();
    const comprobante = await prisma.comprobante.findUnique({
      where: { id_comprobante },
      include: {
        comprobante_iva: { orderBy: { alicuota: "desc" } },
        orden_trabajo: {
          include: {
            cliente: true,
            detalle_orden_servicio: {
              include: { servicio: true }
            },
            detalle_orden_insumo: {
              include: { insumo: true }
            },
          },
        },
      },
    });

    if (!comprobante) return null;
    return JSON.parse(JSON.stringify(comprobante));
  } catch (error) {
    console.error("Error fetching comprobante completa:", error);
    return null;
  }
}

export async function getSiguienteNumeroComprobante(tipo: string, fiscal: boolean) {
  try {
    await requerirUsuario();
    const prefix = tipo === "Factura" ? (fiscal ? "A-" : "X-") : "R-";
    
    // Solo buscamos comprobantes del mismo tipo general (Comprobante vs Remito) y subtipo (fiscal vs interna)
    const comprobantes = await prisma.comprobante.findMany({
      where: {
        tipo,
        fiscal: tipo === "Factura" ? fiscal : true,
      },
      select: { num_comprobante: true },
    });

    let maxNum = 0;
    for (const f of comprobantes) {
      if (f.num_comprobante) {
        // Extraemos los ultimos digitos, pej de "Comprobante A-0005" o "X-0012"
        const match = f.num_comprobante.match(/\d+$/);
        if (match) {
          const n = parseInt(match[0], 10);
          if (n > maxNum) maxNum = n;
        }
      }
    }

    const nextNum = maxNum + 1;
    return `${prefix}${nextNum.toString().padStart(4, "0")}`;
  } catch (error) {
    console.error("Error generating siguiente numero:", error);
    return tipo === "Factura" ? (fiscal ? "A-0001" : "X-0001") : "R-0001";
  }
}
