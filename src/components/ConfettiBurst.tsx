import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

interface ConfettiBurstProps {
  trigger: number;
}

interface ConfettiPiece {
  id: number;
  left: number;
  delay: number;
  duration: number;
  drift: number;
  spin: number;
  size: number;
  color: string;
  round: boolean;
}

const COLORS = [
  '#FF6B6B',
  '#FFD166',
  '#3B82F6',
  '#10B981',
  '#8B5CF6',
  '#F472B6',
  '#F59E0B',
  '#06B6D4',
];

function makePieces(seed: number): ConfettiPiece[] {
  const pieces: ConfettiPiece[] = [];
  const count = 52;
  let state = ((seed + 1) * 9301 + 49297) % 233280;
  const rand = () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
  for (let i = 0; i < count; i++) {
    pieces.push({
      id: i,
      left: rand() * 100,
      delay: rand() * 0.35,
      duration: 1.9 + rand() * 1.1,
      drift: (rand() - 0.5) * 240,
      spin: (rand() > 0.5 ? 1 : -1) * (360 + rand() * 720),
      size: 8 + rand() * 10,
      color: COLORS[Math.floor(rand() * COLORS.length)],
      round: rand() > 0.55,
    });
  }
  return pieces;
}

export default function ConfettiBurst({ trigger }: ConfettiBurstProps) {
  const [pieces, setPieces] = useState<ConfettiPiece[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (trigger <= 0) return;
    setPieces(makePieces(trigger));
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setPieces([]);
      timerRef.current = null;
    }, 3200);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [trigger]);

  if (pieces.length === 0) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {pieces.map((piece) => {
        const style: CSSProperties = {
          left: `${piece.left}%`,
          top: 0,
          width: piece.size,
          height: piece.round ? piece.size : piece.size * 1.7,
          backgroundColor: piece.color,
          borderRadius: piece.round ? '9999px' : '3px',
          ['--confetti-drift' as string]: `${piece.drift}px`,
          ['--confetti-spin' as string]: `${piece.spin}deg`,
          ['--confetti-duration' as string]: `${piece.duration}s`,
          ['--confetti-delay' as string]: `${piece.delay}s`,
        };
        return (
          <span
            key={`${trigger}-${piece.id}`}
            className="animate-confetti-fall absolute block opacity-90"
            style={style}
          />
        );
      })}
    </div>
  );
}
