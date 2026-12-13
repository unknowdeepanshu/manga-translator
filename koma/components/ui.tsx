import type { ButtonHTMLAttributes, ReactNode } from 'react';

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
