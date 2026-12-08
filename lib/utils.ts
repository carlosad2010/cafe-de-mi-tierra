import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { NumerosALetras } from 'numero-a-letras'
import type { CuentaCobrar, Order } from './types'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatCOP(amount: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount)
}

export function calcMargin(salePrice: number, costPrice: number): number {
  if (salePrice === 0) return 0
  return ((salePrice - costPrice) / salePrice) * 100
}

export function calcProfit(salePrice: number, costPrice: number): number {
  return salePrice - costPrice
}

export function formatDate(date: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(date))
}

/**
 * "23 de septiembre de 2026" — para documentos formales (cuentas de cobro).
 *
 * `fecha_emision` en la BD es columna `date` (sin hora), así que llega como
 * "2026-10-15" a secas. `new Date("2026-10-15")` la interpreta como
 * medianoche UTC (así lo define el estándar ECMAScript para fechas sin
 * hora) — y como Colombia es UTC-5, al formatear en hora local esa
 * medianoche UTC cae en las 7pm del día ANTERIOR: se veía "14 de octubre"
 * en vez de "15". Agregar 'T00:00:00' (sin 'Z') hace que se interprete como
 * medianoche LOCAL, no UTC, y el día nunca se corre.
 */
export function formatDateLarga(date: string | Date): string {
  const d = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(`${date}T00:00:00`)
    : new Date(date)
  return new Intl.DateTimeFormat('es-CO', {
    day: 'numeric', month: 'long', year: 'numeric',
  }).format(d)
}

/**
 * "Ciento setenta y siete mil pesos" — numero-a-letras solo soporta pesos
 * mexicanos con sufijo de centavos ("00/100 M.N."); se descarta esa parte
 * porque acá se cobra en pesos enteros y el formato local no la usa.
 */
export function montoEnLetras(monto: number): string {
  const texto = NumerosALetras(Math.round(monto))
    .replace(/\s+\d{2}\/100\s*M\.N\.$/i, '')
    .trim()
  return texto.charAt(0).toUpperCase() + texto.slice(1).toLowerCase()
}

export function formatDateTime(date: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(date))
}

/**
 * Escapa texto para insertarlo en HTML armado como string (plantillas de
 * factura y de correo). Sin esto, un nombre de cliente con `<script>` o un
 * atributo `onerror=` se ejecutaría al imprimirse o al abrirse el correo.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function getWhatsAppLink(phone: string, message: string): string {
  const cleaned = phone.replace(/\D/g, '')
  const number = cleaned.startsWith('57') ? cleaned : `57${cleaned}`
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`
}

/**
 * Cuenta para pagos por transferencia. Se muestra al final de la factura en
 * PDF y del mensaje de WhatsApp; cámbiala aquí si el negocio cambia de banco.
 */
export const CUENTA_PAGO = {
  banco: 'Nu Bank',
  tipo: 'Ahorros - Llave Bre-B',
  numero: '@WHV474',
}

/** QR de pago servido desde /public (excluido del proxy de auth, es público). */
export const QR_PAGO_PATH = '/qr-pago.png'

/**
 * Copia la imagen del QR de pago al portapapeles. WhatsApp (wa.me) solo
 * acepta texto en el enlace, así que la imagen se pega a mano en el chat.
 * Devuelve false si el navegador no permite copiar imágenes.
 */
async function copyQrPagoToClipboard(): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false
    // Se pasa la promesa (no el blob ya resuelto) para que Safari acepte la escritura.
    const blob = fetch(QR_PAGO_PATH).then(r => {
      if (!r.ok) throw new Error(`QR no disponible (${r.status})`)
      return r.blob()
    })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

/** Aviso flotante breve, sin depender del estado de React del módulo que lo llama. */
function showNotice(text: string, ms = 7000): void {
  const el = document.createElement('div')
  el.setAttribute('role', 'status')
  el.textContent = text
  Object.assign(el.style, {
    position: 'fixed', bottom: '1.25rem', left: '50%', transform: 'translateX(-50%)',
    zIndex: '9999', maxWidth: '90vw', padding: '0.75rem 1rem', borderRadius: '0.75rem',
    background: '#14532d', color: '#fff', fontSize: '0.875rem', fontWeight: '500',
    boxShadow: '0 8px 24px rgba(0,0,0,0.18)', transition: 'opacity 0.3s ease',
  } satisfies Partial<CSSStyleDeclaration>)
  document.body.appendChild(el)
  setTimeout(() => { el.style.opacity = '0' }, ms)
  setTimeout(() => el.remove(), ms + 400)
}

export async function sendOrderWhatsApp(order: Order): Promise<void> {
  const customer = order.customer
  if (!customer?.phone) {
    alert('Este cliente no tiene teléfono registrado')
    return
  }
  const items = (order.items ?? [])
    .map(i => `  • ${i.product_presentation} ${i.product_type} x${i.quantity} = ${formatCOP(i.subtotal)}`)
    .join('\n')
  const discountBlock = order.discount > 0
    ? `Subtotal: ${formatCOP(order.subtotal)}\nDescuento: -${formatCOP(order.discount)}\n`
    : ''
  const message =
    `🌿 *Café de mi Tierra*\n` +
    `*Pedido #${order.order_number}*\n` +
    `Fecha: ${formatDate(order.created_at)}\n\n` +
    `*Productos:*\n${items}\n\n` +
    `${discountBlock}` +
    `*Total: ${formatCOP(order.total)}*\n` +
    `Pago: ${PAYMENT_METHODS[order.payment_method] ?? order.payment_method}\n\n` +
    pagoBlock() +
    `¡Gracias por tu compra! ☕`

  await openWhatsAppWithQr(customer.phone, message)
}

/**
 * Recordatorio de una cuenta por cobrar (consignación): lo que el cliente
 * tiene aún en su poder sin pagar, con los datos de pago y el QR.
 */
export async function sendCuentaCobrarWhatsApp(cuenta: CuentaCobrar): Promise<void> {
  const customer = cuenta.customer
  if (!customer?.phone) {
    alert('Este cliente no tiene teléfono registrado')
    return
  }
  // Solo lo vigente: ni devuelto ni ya facturado.
  const items = (cuenta.items ?? [])
    .map(i => ({ i, qty: i.cantidad_entregada - i.cantidad_devuelta - i.cantidad_facturada }))
    .filter(({ qty }) => qty > 0)
    .map(({ i, qty }) =>
      `  • ${i.product_presentation} ${i.product_type} x${qty} = ${formatCOP(qty * i.unit_price)}`)
    .join('\n')
  const abonado = cuenta.total_facturado > 0
    ? `Valor entregado: ${formatCOP(cuenta.total_entregado)}\nYa pagado: -${formatCOP(cuenta.total_facturado)}\n`
    : ''
  const message =
    `🌿 *Café de mi Tierra*\n` +
    `*Cuenta por cobrar #${cuenta.numero}*\n` +
    `Fecha de entrega: ${formatDate(cuenta.fecha_entrega)}\n\n` +
    (items ? `*Productos pendientes de pago:*\n${items}\n\n` : '') +
    abonado +
    `*Saldo pendiente: ${formatCOP(cuenta.total)}*\n\n` +
    pagoBlock() +
    `¡Gracias por tu confianza! ☕`

  await openWhatsAppWithQr(customer.phone, message)
}

/** Bloque común con los datos de transferencia y el enlace al QR. */
function pagoBlock(): string {
  return (
    `💳 *Pagos por transferencia:*\n` +
    `${CUENTA_PAGO.banco} ${CUENTA_PAGO.tipo}\n` +
    `No. ${CUENTA_PAGO.numero}\n` +
    `📲 QR de pago: ${window.location.origin}${QR_PAGO_PATH}\n\n`
  )
}

async function openWhatsAppWithQr(phone: string, message: string): Promise<void> {
  // Primero se copia el QR (requiere que esta pestaña tenga el foco) y
  // después se abre WhatsApp; la activación del clic sigue vigente.
  const qrCopied = await copyQrPagoToClipboard()
  window.open(getWhatsAppLink(phone, message), '_blank', 'noopener,noreferrer')
  showNotice(qrCopied
    ? '📋 QR de pago copiado: pégalo en el chat de WhatsApp con Ctrl+V (o "Pegar" en el celular).'
    : 'No se pudo copiar el QR; el mensaje incluye el enlace al QR de pago.')
}

export const PAYMENT_METHODS: Record<string, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  nequi: 'Nequi',
  daviplata: 'Daviplata',
  otro: 'Otro',
}

export const ORDER_STATUS: Record<string, { label: string; color: string }> = {
  pendiente: { label: 'Pendiente', color: 'bg-yellow-100 text-yellow-800' },
  completado: { label: 'Completado', color: 'bg-green-100 text-green-800' },
  cancelado: { label: 'Cancelado', color: 'bg-red-100 text-red-800' },
}
