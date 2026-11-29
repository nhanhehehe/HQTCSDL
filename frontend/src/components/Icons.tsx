import type { ReactNode } from 'react'

type IconProps = {
  size?: number
  className?: string
}

function Svg({
  size = 18,
  className,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={{ flexShrink: 0 }}
    >
      {children}
    </svg>
  )
}

export function BrandLeafIcon({ size = 20 }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
      <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
    </Svg>
  )
}

export function ExternalIcon({ size = 13 }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M7 17 17 7" />
      <path d="M7 7h10v10" />
    </Svg>
  )
}

export function EyeIcon({ size = 16 }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  )
}

export function EyeOffIcon({ size = 16 }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </Svg>
  )
}

export function UserIcon({ size = 15 }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </Svg>
  )
}

export function NavIcon({ path, size = 18 }: { path: string; size?: number }) {
  switch (path) {
    case '/dashboard':
      return (
        <Svg size={size}>
          <rect width="7" height="9" x="3" y="3" rx="1.5" />
          <rect width="7" height="5" x="14" y="3" rx="1.5" />
          <rect width="7" height="9" x="14" y="12" rx="1.5" />
          <rect width="7" height="5" x="3" y="16" rx="1.5" />
        </Svg>
      )
    case '/measurements':
      return (
        <Svg size={size}>
          <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
        </Svg>
      )
    case '/alerts':
      return (
        <Svg size={size}>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </Svg>
      )
    case '/reports':
      return (
        <Svg size={size}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 18v-4" />
          <path d="M12 18v-6" />
          <path d="M16 18v-2" />
        </Svg>
      )
    case '/monitoring':
      return (
        <Svg size={size}>
          <line x1="4" x2="4" y1="21" y2="14" />
          <line x1="4" x2="4" y1="10" y2="3" />
          <line x1="12" x2="12" y1="21" y2="12" />
          <line x1="12" x2="12" y1="8" y2="3" />
          <line x1="20" x2="20" y1="21" y2="16" />
          <line x1="20" x2="20" y1="12" y2="3" />
          <line x1="2" x2="6" y1="14" y2="14" />
          <line x1="10" x2="14" y1="8" y2="8" />
          <line x1="18" x2="22" y1="16" y2="16" />
        </Svg>
      )
    case '/areas':
      return (
        <Svg size={size}>
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 12 12 17 22 12" />
          <polyline points="2 17 12 22 22 17" />
        </Svg>
      )
    case '/devices':
      return (
        <Svg size={size}>
          <rect width="14" height="14" x="5" y="5" rx="2" />
          <rect width="6" height="6" x="9" y="9" rx="1" />
          <path d="M15 2v3" />
          <path d="M9 2v3" />
          <path d="M15 19v3" />
          <path d="M9 19v3" />
          <path d="M2 15h3" />
          <path d="M2 9h3" />
          <path d="M19 15h3" />
          <path d="M19 9h3" />
        </Svg>
      )
    case '/simulator':
    default:
      return (
        <Svg size={size}>
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" x2="20" y1="19" y2="19" />
        </Svg>
      )
  }
}

export type MetricThemeKey = 'temperature' | 'airHumidity' | 'pressure' | 'light' | 'soilMoisture'

const METRIC_THEME_CLASSES: Record<MetricThemeKey, string> = {
  temperature: 'metric-temp',
  airHumidity: 'metric-humid',
  pressure: 'metric-press',
  light: 'metric-light',
  soilMoisture: 'metric-soil',
}

export function resolveMetricKey(
  code?: string,
  label?: string,
  unit?: string,
): MetricThemeKey {
  if (
    code === 'temperature' ||
    code === 'airHumidity' ||
    code === 'pressure' ||
    code === 'light' ||
    code === 'soilMoisture'
  ) {
    return code
  }
  const combined = `${label ?? ''} ${unit ?? ''}`.toLowerCase()
  if (combined.includes('nhiệt') || combined.includes('°c')) return 'temperature'
  if (combined.includes('không khí') || combined.includes('%rh')) return 'airHumidity'
  if (combined.includes('áp suất') || combined.includes('hpa')) return 'pressure'
  if (combined.includes('ánh sáng') || combined.includes('lux') || combined.includes('lx')) return 'light'
  return 'soilMoisture'
}

export function getMetricThemeClass(
  code?: string,
  label?: string,
  unit?: string,
): string {
  return METRIC_THEME_CLASSES[resolveMetricKey(code, label, unit)]
}

export function MetricIcon({
  code,
  label,
  unit,
  size = 17,
}: {
  code?: string
  label?: string
  unit?: string
  size?: number
}) {
  const key = resolveMetricKey(code, label, unit)
  switch (key) {
    case 'temperature':
      return (
        <Svg size={size}>
          <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />
        </Svg>
      )
    case 'airHumidity':
      return (
        <Svg size={size}>
          <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
        </Svg>
      )
    case 'pressure':
      return (
        <Svg size={size}>
          <path d="m12 14 4-4" />
          <path d="M3.34 19a10 10 0 1 1 17.32 0" />
        </Svg>
      )
    case 'light':
      return (
        <Svg size={size}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </Svg>
      )
    case 'soilMoisture':
      return (
        <Svg size={size}>
          <path d="M7 20h10" />
          <path d="M10 20c5.5-2.5.8-6.4 3-10" />
          <path d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z" />
          <path d="M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z" />
        </Svg>
      )
  }
}
