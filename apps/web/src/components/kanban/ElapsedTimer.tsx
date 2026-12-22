import React, { useEffect, useState } from 'react';

interface ElapsedTimerProps {
  startedAt: number | null | undefined;
}

function formatElapsed(startedAt: number | null | undefined, nowMs: number): string {
  if (!startedAt) return '0:00';
  const totalSec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Isolated 1-second timer component so ticking elapsed durations never force
 * re-renders across the parent Kanban board or inspector drawer.
 */
export const ElapsedTimer: React.FC<ElapsedTimerProps> = ({ startedAt }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!startedAt) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  return <span className="font-mono tabular-nums">{formatElapsed(startedAt, nowMs)}</span>;
};
