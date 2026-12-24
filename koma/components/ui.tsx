import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { IMAGE_SOURCE_LABELS, type ImageSource } from '~/types/image';
import { GlobeIcon, ImageIcon } from './icons';

const KOMA_ICON_URL = chrome.runtime.getURL('/icons/128_round.png');

/** Koma mark rendered from the packaged PNG icon (public/icons). */
export function KomaLogo({ size = 20 }: { size?: number }) {
  return (
    <img
      src={KOMA_ICON_URL}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className="shrink-0 select-none object-fill"
      style={{ width: size, height: size }}
    />
  );
}

type Variant = 'primary' | 'secondary' | 'ghost';
const variants: Record<Variant, string> = {
  primary: 'bg-koma-accent text-white hover:bg-koma-accent-dark disabled:opacity-50',
  secondary: 'bg-koma-sand text-koma-ink hover:bg-koma-border disabled:opacity-50',
  ghost: 'text-koma-ink hover:bg-koma-sand-soft disabled:opacity-50',
};

export function KButton({ variant = 'secondary', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed ${variants[variant]} ${className}`}
    />
  );
}

export function IconButton({ label, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      {...rest}
      aria-label={label} title={label}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink transition-colors cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

/**
 * Source identification for an image: website-detected vs Koma-captured.
 * `overlay` sits on the preview image (solid, high contrast); `inline` is
 * for rows/headers (tinted). Koma images carry the purple accent.
 */
export function SourceBadge({
  source,
  variant = 'overlay',
  className = '',
}: {
  source: ImageSource;
  variant?: 'overlay' | 'inline';
  className?: string;
}) {
  const koma = source === 'koma';
  const Icon = koma ? ImageIcon : GlobeIcon;
  const palette =
    variant === 'overlay'
      ? koma
        ? 'bg-koma-accent-dark text-white shadow-sm'
        : 'bg-koma-ink/70 text-white'
      : koma
        ? 'bg-koma-accent-dark/20 text-koma-accent ring-1 ring-koma-accent-dark/40'
        : 'bg-koma-sand text-koma-muted ring-1 ring-koma-border';
  return (
    <span
      title={koma ? 'Koma Image — captured with Koma Screenshot' : 'From Website — detected on this page'}
      className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${palette} ${className}`}
    >
      <Icon size={11} />
      {IMAGE_SOURCE_LABELS[source]}
    </span>
  );
}

export function CheckMark() {
  return (
    <img
      src={chrome.runtime.getURL('/icons/check.png')}
      width={12}
      height={12}
      alt=""
      aria-hidden="true"
      draggable={false}
      className="select-none"
    />
  );
}
