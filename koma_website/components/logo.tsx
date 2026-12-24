import Image from "next/image";
import Link from "next/link";

/** Koma mark — the same packaged extension icon (128_round.png). */
export function KomaLogo({ size = 28 }: { size?: number }) {
  return (
    <Image
      src="/icons/logo.png"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="shrink-0 rounded-[22%] object-fill"
      priority
    />
  );
}

export function LogoLink() {
  return (
    <Link href="/" className="flex items-center gap-2.5" aria-label="Koma home">
      <KomaLogo />
      <span className="text-lg font-semibold tracking-tight text-koma-ink">Koma</span>
    </Link>
  );
}
