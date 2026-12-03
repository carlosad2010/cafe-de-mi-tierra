'use client'

// Botón de icono para columnas de acciones: el color de acento se resuelve en
// CSS (.action-btn en globals.css), sin estado de React por fila.

export type ActionVariant = 'success' | 'danger' | 'primary' | 'warning' | 'neutral'

const ACTION_COLORS: Record<ActionVariant, { color: string; fg?: string }> = {
  success: { color: '#16a34a' },
  danger: { color: '#dc2626' },
  primary: { color: 'var(--primary)' },
  warning: { color: '#d97706' },
  neutral: { color: '#d6d7d8ff', fg: '#374151' },
}

export function ActionBtn({
  icon: Icon, label, onClick, variant = 'neutral', disabled = false, iconColor,
}: {
  icon: React.ElementType
  label: string
  onClick?: () => void
  variant?: ActionVariant
  disabled?: boolean
  /** Color del icono en reposo (por defecto, gris tenue). */
  iconColor?: string
}) {
  const v = ACTION_COLORS[variant]
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      disabled={disabled}
      className="action-btn"
      style={{
        '--action-color': v.color,
        '--action-fg': v.fg ?? '#fff',
        ...(iconColor ? { '--action-rest': iconColor } : {}),
      } as React.CSSProperties}>
      <Icon size={14} />
    </button>
  )
}
