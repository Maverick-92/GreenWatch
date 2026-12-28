import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AnimatePresence, motion, useInView } from 'motion/react';
import NumberFlow from '@number-flow/react';
import { getInitialTheme, toggleThemeWithWipe } from '../../lib/themeWipe';
import type { ThemeMode } from '../../lib/themeWipe';
import './motion.css';

/* 1. Dark Mode Wipe Toggle */
export function ThemeWipeToggle({ className = '' }: { className?: string }) {
  const [mode, setMode] = useState<ThemeMode>(getInitialTheme);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const next: ThemeMode = mode === 'dark' ? 'light' : 'dark';
    setMode(next);
    toggleThemeWithWipe(next, { x: e.clientX, y: e.clientY });
  };

  return (
    <button
      type="button"
      className={`gw-theme-btn ${className}`.trim()}
      onClick={handleClick}
      aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={mode === 'dark' ? 'Light mode' : 'Dark mode'}
    >
      {mode === 'dark' ? (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      ) : (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      )}
    </button>
  );
}

/* 2. Number Odometer */
export function OdometerNumber({
  value,
  suffix = '',
  prefix = '',
  decimals = 0,
  className = '',
}: {
  value: number;
  suffix?: string;
  prefix?: string;
  decimals?: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInView(ref, { once: true, amount: 0.3 });
  const display = inView ? value : 0;

  return (
    <span ref={ref} className={`gw-odometer ${className}`.trim()}>
      <NumberFlow
        value={display}
        prefix={prefix}
        suffix={suffix}
        format={{
          maximumFractionDigits: decimals,
          minimumFractionDigits: decimals,
        }}
      />
    </span>
  );
}

/* 3. Text Decode */
const DECODE_GLYPHS = '0123456789ABCDEF°NEWS·';

export function TextDecode({
  text,
  className = '',
  durationMs = 520,
}: {
  text: string;
  className?: string;
  durationMs?: number;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInView(ref, { once: true, amount: 0.4 });
  const [rendered, setRendered] = useState(text);

  useEffect(() => {
    if (!inView) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setRendered(text);
      return;
    }

    const start = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const locked = Math.floor(progress * text.length);
      let out = '';
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (i < locked || ch === ' ') {
          out += ch;
        } else {
          out += DECODE_GLYPHS[(i * 7 + Math.floor(now / 36)) % DECODE_GLYPHS.length];
        }
      }
      setRendered(out);
      if (progress < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        setRendered(text);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, text, durationMs]);

  return (
    <span ref={ref} className={`gw-decode ${className}`.trim()}>
      {rendered}
    </span>
  );
}

/* 4. Checkmark Draw */
export function CheckmarkDraw({
  size = 44,
  color = '#1e8e54',
}: {
  size?: number;
  color?: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <motion.circle
        cx="24"
        cy="24"
        r="20"
        stroke={color}
        strokeWidth="2.8"
        initial={{ pathLength: 0, opacity: 0.3 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.38, ease: 'easeOut' }}
      />
      <motion.path
        d="M15 24.5L21.5 31L33.5 18"
        stroke={color}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.32, delay: 0.22, ease: 'easeOut' }}
      />
    </svg>
  );
}

/* 5. Avatar Fan Out (hover on desktop, tap on mobile) */
export interface AvatarItem {
  id: string;
  label: string;
  bg?: string;
}

export function AvatarFanOut({ items }: { items: AvatarItem[] }) {
  const [fanned, setFanned] = useState(false);

  return (
    <div
      className="gw-avatar-fan"
      onMouseEnter={() => setFanned(true)}
      onMouseLeave={() => setFanned(false)}
      onClick={() => setFanned((v) => !v)}
      role="group"
      aria-label="Contributors"
    >
      {items.map((item, idx) => (
        <motion.div
          key={item.id}
          className="gw-avatar-chip"
          title={item.label}
          style={{
            background: item.bg || '#1e6b45',
            zIndex: items.length - idx,
          }}
          animate={{
            marginLeft: idx === 0 ? 0 : fanned ? 6 : -11,
            y: fanned ? -2 : 0,
            scale: fanned ? 1.05 : 1,
          }}
          transition={{ type: 'spring', stiffness: 360, damping: 26 }}
        >
          {item.label.slice(0, 2).toUpperCase()}
        </motion.div>
      ))}
    </div>
  );
}

/* 6. Drag Lift Card */
export function DragLiftCard({
  children,
  className = '',
  onDragCommit,
}: {
  children: ReactNode;
  className?: string;
  onDragCommit?: (offsetX: number, offsetY: number) => void;
}) {
  return (
    <motion.div
      className={className}
      drag
      dragSnapToOrigin
      dragElastic={0.18}
      whileDrag={{
        scale: 1.03,
        rotate: -0.8,
        boxShadow: '0 22px 44px rgba(10, 24, 17, 0.22)',
        zIndex: 40,
      }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      onDragEnd={(_, info) => onDragCommit?.(info.offset.x, info.offset.y)}
    >
      {children}
    </motion.div>
  );
}

/* 7. Swipe Actions Row (right = confirm/verify, left = dismiss/flag) */
export function SwipeActionRow({
  children,
  leftLabel = 'Verify',
  rightLabel = 'Flag',
  onSwipeRight,
  onSwipeLeft,
  threshold = 88,
}: {
  children: ReactNode;
  leftLabel?: string;
  rightLabel?: string;
  onSwipeRight?: () => void;
  onSwipeLeft?: () => void;
  threshold?: number;
}) {
  return (
    <div className="gw-swipe-shell">
      <div className="gw-swipe-bg">
        <span className="gw-swipe-bg-left">{leftLabel}</span>
        <span className="gw-swipe-bg-right">{rightLabel}</span>
      </div>
      <motion.div
        className="gw-swipe-fg"
        drag="x"
        dragConstraints={{ left: -120, right: 120 }}
        dragElastic={0.2}
        dragSnapToOrigin
        onDragEnd={(_, info) => {
          if (info.offset.x >= threshold && onSwipeRight) onSwipeRight();
          else if (info.offset.x <= -threshold && onSwipeLeft) onSwipeLeft();
        }}
      >
        {children}
      </motion.div>
    </div>
  );
}

/* 8. Delete Collapse Wrapper (wrap list in <AnimatePresence>) */
export function DeleteCollapseItem({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      layout
      className={className}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0, overflow: 'hidden' }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}

export { AnimatePresence };

/* 9. Carousel Depth Deck */
export function DepthCarousel<T>({
  items,
  keyExtractor,
  renderItem,
}: {
  items: T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T, isActive: boolean) => ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const count = items.length;
  if (count === 0) return null;

  const step = (delta: number) => setIndex((prev) => (prev + delta + count) % count);

  return (
    <div>
      <div className="gw-carousel-stage">
        {items.map((item, i) => {
          let offset = i - index;
          if (offset > count / 2) offset -= count;
          if (offset < -count / 2) offset += count;
          const abs = Math.abs(offset);
          if (abs > 2) return null;

          return (
            <motion.div
              key={keyExtractor(item, i)}
              style={{
                position: abs === 0 ? 'relative' : 'absolute',
                width: '100%',
                maxWidth: 420,
                zIndex: 10 - abs,
                cursor: abs === 0 ? 'grab' : 'pointer',
              }}
              animate={{
                x: offset * 56,
                scale: 1 - abs * 0.08,
                opacity: abs === 0 ? 1 : abs === 1 ? 0.62 : 0.25,
                rotateY: offset * -6,
              }}
              transition={{ type: 'spring', stiffness: 320, damping: 30 }}
              drag={abs === 0 ? 'x' : false}
              dragConstraints={{ left: 0, right: 0 }}
              onDragEnd={(_, info) => {
                if (info.offset.x < -50) step(1);
                else if (info.offset.x > 50) step(-1);
              }}
              onClick={() => {
                if (offset !== 0) setIndex(i);
              }}
            >
              {renderItem(item, abs === 0)}
            </motion.div>
          );
        })}
      </div>
      {count > 1 && (
        <div className="gw-carousel-controls">
          <button type="button" className="gw-carousel-btn" onClick={() => step(-1)} aria-label="Previous slide">
            ‹
          </button>
          <span className="gw-decode" style={{ fontSize: 12, color: 'var(--gw-ink-muted)' }}>
            {index + 1} / {count}
          </span>
          <button type="button" className="gw-carousel-btn" onClick={() => step(1)} aria-label="Next slide">
            ›
          </button>
        </div>
      )}
    </div>
  );
}

export * from './playground';
