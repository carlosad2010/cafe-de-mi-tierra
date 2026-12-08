'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import {
  Caja, CuentaCobrar, CuentaCobrarItem, Customer, EstadoCuenta, MetodoPago, Product,
} from '@/lib/types'
import { formatCOP, formatDate, formatDateTime, sendCuentaCobrarWhatsApp } from '@/lib/utils'
import {
  Plus, HandCoins, Eye, Undo2, Receipt, Ban, X, Trash2,
  Package, Clock, AlertTriangle, CheckCircle2, Loader2, MessageCircle,
} from 'lucide-react'
import { useEscKey } from '@/lib/hooks/useEscKey'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchField } from '@/components/ui/SearchField'
import { Pagination } from '@/components/ui/Pagination'
import { useCanWrite } from '@/lib/perfil-context'
import { ActionBtn } from '@/components/ui/ActionBtn'

type CartItem = { product: Product; quantity: number }
type PriceTier = 'precio1' | 'precio2'

const ESTADO_CONFIG: Record<EstadoCuenta, { label: string; color: string; bg: string }> = {
  pendiente: { label: 'Pendiente', color: '#92400e', bg: '#fef3c7' },
  liquidada: { label: 'Liquidada', color: '#065f46', bg: '#d1fae5' },
  anulada:   { label: 'Anulada',   color: '#6b7280', bg: '#f3f4f6' },
}

/**
 * Unidades que siguen en poder del cliente sin cobrar: ni devueltas ni
 * facturadas todavía. Es lo único que puede cobrarse o devolverse.
 */
function vigente(i: CuentaCobrarItem) {
  return i.cantidad_entregada - i.cantidad_devuelta - i.cantidad_facturada
}

function diasDesde(fecha: string) {
  return Math.floor((Date.now() - new Date(fecha).getTime()) / 86_400_000)
}

export function CuentasCobrarClient({
  cuentas, customers, products, cajas, metodosPago,
  page, pageSize, total, estado, query, conteos, resumen,
}: {
  cuentas: CuentaCobrar[]
  customers: Customer[]
  products: Product[]
  cajas: Pick<Caja, 'id' | 'nombre' | 'tipo'>[]
  metodosPago: MetodoPago[]
  page: number
  pageSize: number
  total: number
  estado: string
  query: string
  conteos: Record<string, number>
  resumen: { pendientes: number; totalPendiente: number; diasMasAntigua: number | null }
}) {
  const router   = useRouter()
  const pathname = usePathname()
  const canWrite = useCanWrite()
  const [navigating, startNavigation] = useTransition()

  // Texto del buscador: local para no perder el foco entre navegaciones
  const [search, setSearch] = useState(query)

  // Crear
  const [showCreate, setShowCreate]   = useState(false)
  const [customerId, setCustomerId]   = useState('')
  const [tier, setTier]               = useState<PriceTier>('precio1')
  const [cart, setCart]               = useState<CartItem[]>([])
  const [notas, setNotas]             = useState('')
  const [selProd, setSelProd]         = useState('')
  const [selQty, setSelQty]           = useState('1')

  // Modales sobre una cuenta existente
  const [verCuenta, setVerCuenta]         = useState<CuentaCobrar | null>(null)
  const [devolCuenta, setDevolCuenta]     = useState<CuentaCobrar | null>(null)
  const [devolQty, setDevolQty]           = useState<Record<string, string>>({})
  const [facturarCuenta, setFacturar]     = useState<CuentaCobrar | null>(null)
  const [facturarQty, setFacturarQty]     = useState<Record<string, string>>({})
  const [facturarDesc, setFacturarDesc]   = useState('0')
  const [metodoPago, setMetodoPago]       = useState('')
  const [cajaId, setCajaId]               = useState('')
  // Se genera al abrir el modal y viaja con el cobro. Si la petición se
  // repite (doble clic, reintento de red), el servidor reconoce la clave
  // y devuelve la factura ya creada en vez de cobrar otra vez.
  const [idemKey, setIdemKey]             = useState('')

  const [error, setError]     = useState('')
  const [busy, setBusy]       = useState(false)
  const [okMsg, setOkMsg]     = useState('')

  // Candado síncrono: setState es asíncrono y dos clics en el mismo tick
  // lo atraviesan antes del re-render que deshabilita el botón. Sin esto
  // se generarían dos facturas y dos ingresos de caja.
  const busyRef = useRef(false)

  useEscKey(() => {
    if (busy) return
    if (facturarCuenta) { setFacturar(null); return }
    if (devolCuenta)    { setDevolCuenta(null); return }
    if (verCuenta)      { setVerCuenta(null); return }
    if (showCreate)     { setShowCreate(false) }
  })

  // ── Helpers ─────────────────────────────────────────────────────────────────

  async function runRpc(fn: string, args: Record<string, unknown>, exito: string) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError('')

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    const { data, error: rpcErr } = await supabase.rpc(fn, { ...args, p_user_id: user?.id ?? null })

    busyRef.current = false
    setBusy(false)

    if (rpcErr || data?.error) {
      setError(rpcErr?.message ?? data.error)
      return false
    }

    setOkMsg(exito)
    setTimeout(() => setOkMsg(''), 5000)
    router.refresh()
    return true
  }

  // ── Crear ───────────────────────────────────────────────────────────────────

  function addToCart() {
    const prod = products.find(p => p.id === selProd)
    if (!prod) return
    const qty = Math.max(1, Number(selQty) || 1)
    setCart(prev => {
      const ex = prev.find(i => i.product.id === prod.id)
      return ex
        ? prev.map(i => i.product.id === prod.id ? { ...i, quantity: i.quantity + qty } : i)
        : [...prev, { product: prod, quantity: qty }]
    })
    setSelProd(''); setSelQty('1')
  }

  // Sin descuento aquí: se pacta al cobrar, porque una cuenta puede
  // liquidarse en varias facturas y un descuento global no sabría a cuál
  // de ellas aplicarse.
  const totalCart = cart.reduce((s, i) => s + i.product[tier] * i.quantity, 0)

  function resetCreate() {
    setCustomerId(''); setCart([]); setNotas('')
    setSelProd(''); setSelQty('1'); setTier('precio1'); setError('')
  }

  async function handleCreate() {
    if (!customerId)      { setError('Selecciona el cliente que recibe la mercancía'); return }
    if (cart.length === 0) { setError('Agrega al menos un producto'); return }

    const ok = await runRpc('crear_cuenta_cobrar', {
      p_customer_id: customerId,
      p_items: cart.map(i => ({
        product_id: i.product.id,
        quantity:   i.quantity,
        unit_price: i.product[tier],
      })),
      p_notas: notas.trim() || null,
    }, 'Cuenta creada. El producto salió del inventario.')

    if (ok) { setShowCreate(false); resetCreate() }
  }

  // ── Devolución ──────────────────────────────────────────────────────────────

  function openDevolucion(c: CuentaCobrar) {
    setDevolCuenta(c)
    setDevolQty({})
    setError('')
  }

  async function handleDevolucion() {
    if (!devolCuenta) return
    const items = Object.entries(devolQty)
      .map(([item_id, v]) => ({ item_id, cantidad: Number(v) || 0 }))
      .filter(i => i.cantidad > 0)

    if (items.length === 0) { setError('Indica cuántas unidades se devuelven'); return }

    const ok = await runRpc('registrar_devolucion', {
      p_cuenta_id: devolCuenta.id,
      p_items: items,
    }, 'Devolución registrada. El producto volvió al inventario.')

    if (ok) setDevolCuenta(null)
  }

  // ── Facturar ────────────────────────────────────────────────────────────────

  function openFacturar(c: CuentaCobrar) {
    setFacturar(c)
    // Arranca con todo lo vigente seleccionado: cobrar la cuenta completa
    // sigue siendo el caso más común, y quitar es más fácil que sumar.
    setFacturarQty(Object.fromEntries(
      (c.items ?? []).filter(i => vigente(i) > 0).map(i => [i.id, String(vigente(i))])
    ))
    setFacturarDesc('0')
    setIdemKey(crypto.randomUUID())
    const metodoInicial = metodosPago[0]?.nombre ?? ''
    setMetodoPago(metodoInicial)
    const cajaInicial = metodoInicial.toLowerCase() === 'efectivo'
      ? cajas.find(c => c.tipo === 'efectivo') ?? cajas[0]
      : cajas[0]
    setCajaId(cajaInicial?.id ?? '')
    setError('')
  }

  async function handleFacturar() {
    if (!facturarCuenta) return
    const items = Object.entries(facturarQty)
      .map(([item_id, v]) => ({ item_id, cantidad: Number(v) || 0 }))
      .filter(i => i.cantidad > 0)

    if (items.length === 0) { setError('Selecciona qué unidades estás cobrando'); return }

    const ok = await runRpc('facturar_cuenta_cobrar', {
      p_cuenta_id:       facturarCuenta.id,
      p_items:           items,
      p_metodo_pago:     metodoPago,
      p_caja_id:         cajaId,
      p_idempotency_key: idemKey,
      p_discount:        Number(facturarDesc) || 0,
    }, `Cobro registrado. Ya aparece en Facturas.`)

    if (ok) setFacturar(null)
  }

  async function handleAnular(c: CuentaCobrar) {
    if (!confirm(`¿Anular la cuenta #${c.numero}? Todo el producto vigente volverá al inventario.`)) return
    await runRpc('anular_cuenta_cobrar', { p_cuenta_id: c.id }, `Cuenta #${c.numero} anulada.`)
  }

  // ── Derivados ───────────────────────────────────────────────────────────────

  // 'pendiente' es la vista por defecto: no cuenta como filtro explícito.
  const hasFilters = !!query || estado !== 'pendiente'

  /** Reescribe la URL con los filtros activos; el servidor devuelve la página. */
  function navigate(next: { estado?: string; q?: string; page?: number }) {
    const params   = new URLSearchParams()
    const nextEst  = next.estado ?? estado
    const nextQ    = (next.q ?? query).trim()
    const nextPage = next.page ?? 1
    if (nextEst !== 'pendiente') params.set('estado', nextEst)
    if (nextQ)               params.set('q', nextQ)
    if (nextPage > 1)        params.set('page', String(nextPage))
    const qs = params.toString()
    startNavigation(() => router.push(qs ? `${pathname}?${qs}` : pathname))
  }

  // Búsqueda con retardo: evita una consulta por cada tecla
  useEffect(() => {
    if (search.trim() === query) return
    const timer = setTimeout(() => navigate({ q: search, page: 1 }), 350)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  return (
    <div className="page-wrapper space-y-6">
      {/* ── Header ── */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Cuentas x Cobrar</h1>
          <p className="page-subtitle">
            {hasFilters
              ? `${total} cuenta(s) coinciden con el filtro`
              : `Mercancía entregada en consignación · ${resumen.pendientes} pendiente(s)`}
          </p>
        </div>
        {canWrite && (
          <button onClick={() => { resetCreate(); setShowCreate(true) }}
            className="btn btn-primary shrink-0">
            <Plus size={16} /> Nueva entrega
          </button>
        )}
      </div>

      {okMsg && (
        <div className="flex items-center gap-2 p-3 rounded-xl text-sm"
          style={{ background: '#d1fae5', color: '#065f46' }}>
          <CheckCircle2 size={16} /> {okMsg}
        </div>
      )}

      {/* ── KPIs ── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <SummaryCard icon={<HandCoins size={18} style={{ color: '#92400e' }} />} bg="#fef3c7"
          label="Pendiente por cobrar" value={formatCOP(resumen.totalPendiente)} valueColor="#92400e" />
        <SummaryCard icon={<Package size={18} style={{ color: '#1e40af' }} />} bg="#dbeafe"
          label="Cuentas abiertas" value={String(resumen.pendientes)} valueColor="var(--foreground)" />
        <SummaryCard icon={<Clock size={18} style={{ color: '#b91c1c' }} />} bg="#fee2e2"
          label="Entrega más antigua"
          value={resumen.diasMasAntigua !== null ? `${resumen.diasMasAntigua} días` : '—'}
          valueColor={resumen.diasMasAntigua !== null && resumen.diasMasAntigua > 60 ? '#dc2626' : 'var(--foreground)'} />
      </div>

      {/* ── Búsqueda y filtros ── */}
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Buscar por # o cliente…"
          className="w-full sm:w-64"
        />
        <div className="flex gap-2 flex-wrap">
          {(['pendiente', 'liquidada', 'anulada', 'todas'] as const).map(f => (
            <button
              key={f}
              onClick={() => navigate({ estado: f, page: 1 })}
              data-active={estado === f}
              className="filter-pill">
              {f === 'todas' ? 'Todas' : ESTADO_CONFIG[f].label}
              <span className="text-xs opacity-70">{conteos[f] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ── Tabla ── */}
      <div className="rounded-xl border" style={{
        background: '#fff', borderColor: 'var(--border)', overflow: 'hidden',
        opacity: navigating ? 0.6 : 1, transition: 'opacity 0.15s ease',
      }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {['#', 'Cliente', 'Entrega', 'Días', 'Total', 'Estado', 'Acciones'].map((h, i) => (
                  <th key={h} className={i === 3 || i === 2 ? 'hidden sm:table-cell' : ''}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cuentas.map(c => {
                const cfg     = ESTADO_CONFIG[c.estado]
                const dias    = diasDesde(c.fecha_entrega)
                const abierta = c.estado === 'pendiente'
                const parcial = abierta && c.total_facturado > 0
                return (
                  <tr key={c.id}>
                    <td className="font-mono font-medium" style={{ color: 'var(--primary)' }}>#{c.numero}</td>
                    <td style={{ color: 'var(--foreground)' }}>
                      {c.customer?.full_name ?? '—'}
                    </td>
                    <td className="text-xs hidden sm:table-cell" style={{ color: 'var(--muted-foreground)' }}>
                      {formatDate(c.fecha_entrega)}
                    </td>
                    <td className="text-xs hidden sm:table-cell" style={{ color: abierta && dias > 60 ? '#dc2626' : 'var(--muted-foreground)', fontWeight: abierta && dias > 60 ? 600 : 400 }}>
                      {abierta ? `${dias}d` : '—'}
                    </td>
                    <td className="font-semibold" style={{ color: 'var(--primary)' }}>{formatCOP(c.total)}</td>
                    <td>
                      {/* Una cuenta pendiente con algo ya cobrado no es lo
                          mismo que una intacta: se distingue como "Parcial". */}
                      {parcial ? (
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap"
                          style={{ background: '#dbeafe', color: '#1e40af' }}
                          title={`Cobrado ${formatCOP(c.total_facturado)} de ${formatCOP(c.total_entregado)}`}>
                          Parcial
                        </span>
                      ) : (
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap"
                          style={{ background: cfg.bg, color: cfg.color }}>
                          {cfg.label}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="flex gap-0.5 items-center">
                        <ActionBtn icon={Eye} label="Ver detalle" variant="neutral"
                          onClick={() => setVerCuenta(c)} />
                        {/* Recordatorio de cobro: solo si hay saldo y teléfono.
                            Enviar no modifica datos, así que no exige permiso de escritura. */}
                        {abierta && c.customer?.phone && (
                          <ActionBtn icon={MessageCircle} label="Enviar recordatorio por WhatsApp" variant="success"
                            onClick={() => void sendCuentaCobrarWhatsApp(c)} />
                        )}
                        {abierta && canWrite && (
                          <>
                            <ActionBtn icon={Undo2} label="Registrar devolución" variant="warning"
                              disabled={busy} onClick={() => openDevolucion(c)} />
                            <ActionBtn icon={Receipt} label="Facturar (cliente pagó)" variant="success"
                              disabled={busy} onClick={() => openFacturar(c)} />
                            <ActionBtn icon={Ban} label="Anular cuenta" variant="danger"
                              disabled={busy} onClick={() => handleAnular(c)} />
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {cuentas.length === 0 && (
          <EmptyState
            icon={HandCoins}
            title={query ? 'Sin resultados' : estado === 'pendiente' ? 'No hay cuentas pendientes' : 'Sin cuentas'}
            description={query
              ? `Ninguna cuenta coincide con «${query}».`
              : estado === 'pendiente'
                ? 'Todo lo entregado en consignación está cobrado.'
                : 'Las entregas en consignación aparecerán aquí.'}
          />
        )}
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          busy={navigating}
          onPageChange={p => navigate({ page: p })}
        />
      </div>

      {/* ══ Modal: nueva entrega ══════════════════════════════ */}
      {showCreate && (
        <Modal onClose={() => !busy && setShowCreate(false)} title="Nueva entrega en consignación"
          subtitle="El producto sale del inventario ahora; el cobro se registra cuando el cliente pague.">
          <div className="space-y-4">
            <Field label="Cliente">
              <select value={customerId} onChange={e => setCustomerId(e.target.value)} className="input-field">
                <option value="">Selecciona un cliente...</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.full_name}</option>)}
              </select>
            </Field>

            <Field label="Lista de precios">
              <div className="flex gap-2">
                {([['precio1', 'Distribuidor'], ['precio2', 'Público']] as const).map(([v, l]) => (
                  <button key={v} type="button" onClick={() => setTier(v)}
                    className="flex-1 py-2 rounded-lg text-xs font-medium transition-all"
                    style={{
                      background: tier === v ? 'var(--primary)' : 'var(--secondary)',
                      color: tier === v ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                    }}>{l}</button>
                ))}
              </div>
            </Field>

            <Field label="Agregar producto">
              <div className="flex gap-2">
                <select value={selProd} onChange={e => setSelProd(e.target.value)} className="input-field flex-1">
                  <option value="">Producto...</option>
                  {products.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatCOP(p[tier])} (stock {p.stock})
                    </option>
                  ))}
                </select>
                {/* `.input-field` trae width:100%, que le gana a `w-20`. El ancho
                    se fija en el contenedor para no depender del orden del CSS. */}
                <div className="w-20 shrink-0">
                  <input type="number" min="1" value={selQty} onChange={e => setSelQty(e.target.value)}
                    className="input-field" />
                </div>
                <button type="button" onClick={addToCart} disabled={!selProd}
                  className="btn btn-primary">
                  <Plus size={16} />
                </button>
              </div>
            </Field>

            {cart.length > 0 && (
              <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)' }}>
                {cart.map(i => (
                  <div key={i.product.id} className="flex items-center gap-2 p-2.5 text-sm">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate" style={{ color: 'var(--foreground)' }}>{i.product.name}</p>
                      <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                        {i.quantity} × {formatCOP(i.product[tier])}
                      </p>
                    </div>
                    <span className="font-semibold" style={{ color: 'var(--primary)' }}>
                      {formatCOP(i.product[tier] * i.quantity)}
                    </span>
                    <button type="button" onClick={() => setCart(prev => prev.filter(x => x.product.id !== i.product.id))}
                      className="p-1 rounded hover:bg-red-50">
                      <Trash2 size={14} style={{ color: '#dc2626' }} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between rounded-xl p-3"
              style={{ background: 'var(--secondary)' }}>
              <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Valor entregado
              </span>
              <span className="text-xl font-bold" style={{ color: 'var(--primary)' }}>
                {formatCOP(totalCart)}
              </span>
            </div>

            <Field label="Notas">
              <textarea value={notas} onChange={e => setNotas(e.target.value)} rows={2}
                className="input-field resize-none" placeholder="Opcional..." />
            </Field>

            {error && <ErrorBox msg={error} />}

            <ModalActions onCancel={() => setShowCreate(false)} busy={busy}
              confirmLabel="Registrar entrega" onConfirm={handleCreate} />
          </div>
        </Modal>
      )}

      {/* ══ Modal: devolución ═════════════════════════════════ */}
      {devolCuenta && (
        <Modal onClose={() => !busy && setDevolCuenta(null)}
          title={`Devolución · cuenta #${devolCuenta.numero}`}
          subtitle="Producto que el cliente no logró vender. Vuelve al inventario y baja el monto a cobrar.">
          <div className="space-y-4">
            <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)' }}>
              {(devolCuenta.items ?? []).map(it => {
                const disp  = vigente(it)
                const usado = Math.min(Number(devolQty[it.id]) || 0, disp)
                const agotado = disp === 0
                return (
                  <div key={it.id} className="p-3 space-y-2">
                    {/* Nombre y precio en su propia línea: en pantallas
                        angostas no hay ancho para ponerlos junto al input. */}
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-medium text-sm truncate min-w-0" style={{ color: 'var(--foreground)' }}>
                        {it.product_name}
                      </p>
                      <span className="text-xs shrink-0" style={{ color: 'var(--muted-foreground)' }}>
                        {formatCOP(it.unit_price)} c/u
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="w-20 shrink-0">
                        <input type="number" min="0" max={disp} disabled={agotado}
                          value={devolQty[it.id] ?? ''} placeholder="0"
                          onChange={e => setDevolQty(p => ({ ...p, [it.id]: e.target.value }))}
                          className="input-field disabled:opacity-40" />
                      </div>
                      <span className="text-xs shrink-0" style={{ color: 'var(--muted-foreground)' }}>
                        {agotado ? 'ya devuelto' : `de ${disp} vigente${disp !== 1 ? 's' : ''}`}
                      </span>
                      {!agotado && usado < disp && (
                        <button type="button"
                          onClick={() => setDevolQty(p => ({ ...p, [it.id]: String(disp) }))}
                          className="ml-auto text-xs px-2 py-1 rounded-md shrink-0"
                          style={{ background: 'var(--secondary)', color: 'var(--muted-foreground)' }}>
                          Todo
                        </button>
                      )}
                      {usado > 0 && (
                        <span className="ml-auto text-xs font-medium shrink-0" style={{ color: '#c4832a' }}>
                          −{formatCOP(usado * it.unit_price)}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Impacto de la devolución antes de confirmarla. El pendiente
                es la suma de lo vigente, sin descuento: ese se pacta al
                cobrar, no en la cuenta. */}
            {(() => {
              const items    = devolCuenta.items ?? []
              const unidades = items.reduce((s, it) => s + Math.min(Number(devolQty[it.id]) || 0, vigente(it)), 0)
              if (unidades === 0) return null
              const nuevoTot = items.reduce((s, it) =>
                s + (vigente(it) - Math.min(Number(devolQty[it.id]) || 0, vigente(it))) * it.unit_price, 0)
              return (
                <div className="rounded-xl p-3 flex items-center justify-between gap-3"
                  style={{ background: 'var(--secondary)' }}>
                  <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    Vuelven {unidades} unidad{unidades !== 1 ? 'es' : ''} al inventario
                  </span>
                  <span className="text-sm font-semibold whitespace-nowrap" style={{ color: 'var(--foreground)' }}>
                    {formatCOP(devolCuenta.total)} → <span style={{ color: 'var(--primary)' }}>{formatCOP(nuevoTot)}</span>
                  </span>
                </div>
              )
            })()}

            {error && <ErrorBox msg={error} />}

            <ModalActions onCancel={() => setDevolCuenta(null)} busy={busy}
              confirmLabel="Registrar devolución" onConfirm={handleDevolucion} />
          </div>
        </Modal>
      )}

      {/* ══ Modal: facturar ═══════════════════════════════════ */}
      {facturarCuenta && (
        <Modal onClose={() => !busy && setFacturar(null)}
          title={`Cobrar cuenta #${facturarCuenta.numero}`}
          subtitle="Indica cuántas unidades vendió el cliente. Lo que no cobres sigue abierto en la cuenta.">
          <div className="space-y-4">
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              {facturarCuenta.customer?.full_name ?? 'Sin cliente'} · entregado {formatDate(facturarCuenta.fecha_entrega)}
            </p>

            <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)' }}>
              {(facturarCuenta.items ?? []).filter(it => vigente(it) > 0).map(it => {
                const disp  = vigente(it)
                const usado = Math.min(Number(facturarQty[it.id]) || 0, disp)
                return (
                  <div key={it.id} className="p-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-medium text-sm truncate min-w-0" style={{ color: 'var(--foreground)' }}>
                        {it.product_name}
                      </p>
                      <span className="text-xs shrink-0" style={{ color: 'var(--muted-foreground)' }}>
                        {formatCOP(it.unit_price)} c/u
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="w-20 shrink-0">
                        <input type="number" min="0" max={disp}
                          value={facturarQty[it.id] ?? ''} placeholder="0"
                          onChange={e => setFacturarQty(p => ({ ...p, [it.id]: e.target.value }))}
                          className="input-field" />
                      </div>
                      <span className="text-xs shrink-0" style={{ color: 'var(--muted-foreground)' }}>
                        de {disp} vigente{disp !== 1 ? 's' : ''}
                      </span>
                      {usado > 0 && (
                        <span className="ml-auto text-xs font-medium shrink-0" style={{ color: 'var(--primary)' }}>
                          {formatCOP(usado * it.unit_price)}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <Field label="Descuento de este cobro">
              <input type="number" min="0" step="100" value={facturarDesc}
                onChange={e => setFacturarDesc(e.target.value)} className="input-field" />
            </Field>

            <Field label="Método de pago usado">
              <select value={metodoPago} onChange={e => {
                const nuevo = e.target.value
                setMetodoPago(nuevo)
                // Efectivo entra a la caja de efectivo por defecto; el resto
                // conserva la caja que ya estaba elegida.
                if (nuevo.toLowerCase() === 'efectivo') {
                  const cajaEfectivo = cajas.find(c => c.tipo === 'efectivo')
                  if (cajaEfectivo) setCajaId(cajaEfectivo.id)
                }
              }} className="input-field">
                {metodosPago.map(m => <option key={m.id} value={m.nombre}>{m.nombre}</option>)}
              </select>
            </Field>

            <Field label="Caja donde entra el dinero">
              <select value={cajaId} onChange={e => setCajaId(e.target.value)} className="input-field">
                {cajas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            </Field>

            {(() => {
              const items = (facturarCuenta.items ?? []).filter(it => vigente(it) > 0)
              const sub   = items.reduce((s, it) =>
                s + Math.min(Number(facturarQty[it.id]) || 0, vigente(it)) * it.unit_price, 0)
              const desc  = Math.min(Math.max(Number(facturarDesc) || 0, 0), sub)
              const total = sub - desc
              const resta = facturarCuenta.total - sub
              return (
                <div className="rounded-xl p-4 space-y-1" style={{ background: 'var(--secondary)' }}>
                  {desc > 0 && (
                    <div className="flex justify-between text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      <span>Subtotal · descuento</span>
                      <span>{formatCOP(sub)} · −{formatCOP(desc)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-baseline">
                    <span className="text-sm" style={{ color: 'var(--foreground)' }}>Se cobra ahora</span>
                    <span className="text-2xl font-bold" style={{ color: 'var(--primary)' }}>{formatCOP(total)}</span>
                  </div>
                  <div className="flex justify-between text-xs pt-1" style={{ color: 'var(--muted-foreground)' }}>
                    <span>{resta > 0 ? 'Queda abierto en la cuenta' : 'La cuenta queda liquidada'}</span>
                    <span>{resta > 0 ? formatCOP(resta) : '—'}</span>
                  </div>
                </div>
              )
            })()}

            <p className="text-xs flex items-start gap-1.5" style={{ color: 'var(--muted-foreground)' }}>
              <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: '#c4832a' }} />
              El inventario no se mueve: el producto ya salió cuando se entregó.
            </p>

            {error && <ErrorBox msg={error} />}

            <ModalActions onCancel={() => setFacturar(null)} busy={busy}
              confirmLabel="Confirmar cobro" onConfirm={handleFacturar} />
          </div>
        </Modal>
      )}

      {/* ══ Modal: detalle ════════════════════════════════════ */}
      {verCuenta && (
        <Modal onClose={() => setVerCuenta(null)}
          title={`Cuenta #${verCuenta.numero}`}
          subtitle={`${verCuenta.customer?.full_name ?? 'Sin cliente'} · entregado ${formatDateTime(verCuenta.fecha_entrega)}`}>
          <div className="space-y-4">
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-sm">
                <thead>
                  <tr style={{ background: 'var(--secondary)' }}>
                    {['Producto', 'Entreg.', 'Devuel.', 'Cobrado', 'Vigente'].map(h => (
                      <th key={h} className="px-3 py-2 text-left font-medium text-xs whitespace-nowrap"
                        style={{ color: 'var(--muted-foreground)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {(verCuenta.items ?? []).map(it => (
                    <tr key={it.id}>
                      <td className="px-3 py-2" style={{ color: 'var(--foreground)' }}>{it.product_name}</td>
                      <td className="px-3 py-2" style={{ color: 'var(--muted-foreground)' }}>{it.cantidad_entregada}</td>
                      <td className="px-3 py-2" style={{ color: it.cantidad_devuelta > 0 ? '#c4832a' : 'var(--muted-foreground)' }}>
                        {it.cantidad_devuelta}
                      </td>
                      <td className="px-3 py-2" style={{ color: it.cantidad_facturada > 0 ? '#065f46' : 'var(--muted-foreground)' }}>
                        {it.cantidad_facturada}
                      </td>
                      <td className="px-3 py-2 font-medium" style={{ color: 'var(--primary)' }}>
                        {vigente(it)} · {formatCOP(it.subtotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              {[
                ['Entregado', verCuenta.total_entregado, 'var(--muted-foreground)'],
                ['Cobrado',   verCuenta.total_facturado, '#065f46'],
                ['Pendiente', verCuenta.total,           'var(--primary)'],
              ].map(([label, val, color]) => (
                <div key={label as string} className="rounded-xl p-2.5" style={{ background: 'var(--secondary)' }}>
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{label as string}</p>
                  <p className="text-sm font-bold" style={{ color: color as string }}>{formatCOP(val as number)}</p>
                </div>
              ))}
            </div>

            {(verCuenta.facturas ?? []).length > 0 && (
              <div>
                <p className="text-xs font-medium mb-1.5" style={{ color: 'var(--muted-foreground)' }}>
                  Facturas generadas
                </p>
                <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)' }}>
                  {(verCuenta.facturas ?? []).map(f => (
                    <div key={f.id} className="flex justify-between items-center px-3 py-2 text-sm">
                      <span style={{ color: 'var(--foreground)' }}>
                        Factura #{f.order?.order_number ?? '—'}
                      </span>
                      <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                        {formatDateTime(f.created_at)}
                      </span>
                      <span className="font-semibold" style={{ color: 'var(--primary)' }}>
                        {formatCOP(f.monto)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {verCuenta.estado === 'liquidada' && verCuenta.fecha_pago && (
              <p className="text-sm p-3 rounded-lg" style={{ background: '#d1fae5', color: '#065f46' }}>
                Liquidada el {formatDateTime(verCuenta.fecha_pago)}
              </p>
            )}

            {verCuenta.notas && (
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{verCuenta.notas}</p>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

// ── Componentes auxiliares ────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--foreground)' }}>{label}</label>
      {children}
    </div>
  )
}

function ErrorBox({ msg }: { msg: string }) {
  return (
    <p className="text-sm p-3 rounded-lg" style={{ background: '#fef2f2', color: '#dc2626' }}>{msg}</p>
  )
}

function ModalActions({ onCancel, onConfirm, confirmLabel, busy }: {
  onCancel: () => void; onConfirm: () => void; confirmLabel: string; busy: boolean
}) {
  return (
    <div className="flex gap-3 pt-1">
      <button onClick={onCancel} disabled={busy}
        className="flex-1 py-2.5 rounded-lg text-sm font-medium disabled:opacity-60"
        style={{ background: 'var(--secondary)', color: 'var(--foreground)' }}>
        Cancelar
      </button>
      <button onClick={onConfirm} disabled={busy}
        className="btn btn-primary flex-1">
        {busy && <Loader2 size={14} className="animate-spin" />}
        {busy ? 'Procesando...' : confirmLabel}
      </button>
    </div>
  )
}

function Modal({ title, subtitle, onClose, children }: {
  title: string; subtitle?: string; onClose: () => void; children: React.ReactNode
}) {
  return (
    <div
      className="modal-overlay"
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-box" style={{ maxWidth: '34rem' }}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold" style={{ color: 'var(--foreground)' }}>{title}</h2>
            {subtitle && (
              <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>{subtitle}</p>
            )}
          </div>
          <button onClick={onClose} className="btn-icon shrink-0">
            <X size={16} style={{ color: 'var(--muted-foreground)' }} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

function SummaryCard({ icon, bg, label, value, valueColor }: {
  icon: React.ReactNode; bg: string; label: string; value: string; valueColor: string
}) {
  return (
    <div className="rounded-2xl border p-4 flex items-center gap-3"
      style={{ background: '#fff', borderColor: 'var(--border)' }}>
      <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: bg }}>
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-xs truncate" style={{ color: 'var(--muted-foreground)' }}>{label}</p>
        <p className="text-base font-bold" style={{ color: valueColor }}>{value}</p>
      </div>
    </div>
  )
}
