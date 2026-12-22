import { CompraPagoRef, indicesComprasCubiertas } from './pagos-urgencia.util';

function compra(
  cuentaId: number,
  fechaCompra: string,
  pago: Date,
  monto: number,
): CompraPagoRef {
  return { cuentaId, fechaCompra, fechaPago: pago, monto };
}

describe('indicesComprasCubiertas', () => {
  const hoy = new Date(2026, 11, 22, 12, 0, 0);
  const pagoDidi = new Date(2026, 11, 22, 12, 0, 0);
  const pagoDidiAnterior = new Date(2026, 10, 22, 12, 0, 0);
  const pagoDidiSiguiente = new Date(2027, 0, 22, 12, 0, 0);

  it('el abono de este corte cubre las compras de Didi que vencen hoy, no las de meses atrás', () => {
    const compras: CompraPagoRef[] = [
      compra(7, '2026-10-10', pagoDidiAnterior, 862),
      compra(7, '2026-11-08', pagoDidi, 285),
      compra(7, '2026-11-13', pagoDidi, 402),
      compra(7, '2026-12-05', pagoDidi, 158.91),
      compra(7, '2026-12-08', pagoDidiSiguiente, 449),
    ];
    const cubiertos = indicesComprasCubiertas(
      compras,
      new Map([[7, 845.91]]),
      { hoy, pagoCicloPorCuenta: new Map([[7, pagoDidi]]) },
    );
    expect([...cubiertos].sort()).toEqual([1, 2, 3]);
  });

  it('si el corte ya quedó en 0, oculta todas las compras de ese pago aunque el FIFO no cuadre', () => {
    const compras: CompraPagoRef[] = [
      compra(16, '2026-09-14', new Date(2026, 8, 23, 12), 1938),
      compra(16, '2026-12-01', new Date(2026, 11, 23, 12), 349),
      compra(16, '2026-12-15', new Date(2027, 0, 23, 12), 210),
    ];
    const cubiertos = indicesComprasCubiertas(
      compras,
      new Map([[16, 0]]),
      {
        hoy,
        pagoCicloPorCuenta: new Map([[16, new Date(2026, 11, 23, 12)]]),
        cicloCubiertoPorCuenta: new Set([16]),
      },
    );
    expect([...cubiertos]).toEqual([1]);
  });
});
