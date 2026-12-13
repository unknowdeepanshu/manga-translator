import { useRef } from 'react';
import { KomaLogo } from './ui';

const SIZE = 52;

interface Pos { x: number; y: number }

interface Props {
  visible: boolean;
  open: boolean;
  /** Absolute launcher position, controlled by KomaRoot (group anchor). */
  pos: Pos | null;
  onToggle: () => void;
  /** Drag delta in px; KomaRoot moves launcher + panel together. */
  onMove: (dx: number, dy: number) => void;
  onDragEnd: () => void;
}

export function FloatingLauncher({ visible, open, pos, onToggle, onMove, onDragEnd }: Props) {
  const drag = useRef<{ startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(null);

  if (!visible || !pos) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    if (!d.moved && Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 4) d.moved = true;
    if (!d.moved) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    onMove(dx, dy);
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) onDragEnd();
    else onToggle();
  };

  return (
    <button
      type="button"
      aria-label={open ? 'Close Koma panel' : 'Open Koma — Manga translator'}
      title="Koma — Manga translator"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={(e) => e.preventDefault()}
      className="fixed z-[2147483647] flex items-center justify-center rounded-full shadow-[0_2px_10px_rgba(36,35,33,0.25)] transition-transform hover:scale-105 active:scale-95 cursor-grab touch-none"
      style={{ left: pos.x, top: pos.y, width: SIZE, height: SIZE, pointerEvents: 'auto' }}
    >

      <KomaLogo size={60} />

      {open && <span className="absolute inset-0 rounded-full ring-2 ring-koma-accent" aria-hidden="true" />}
    </button>
  );
}
