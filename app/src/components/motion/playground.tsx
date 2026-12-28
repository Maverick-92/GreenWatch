import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AnimatePresence, motion, useInView, useScroll, useTransform } from 'motion/react';
import './playground.css';

/* 1. Code Slots (OTP input that morphs cleanly into a glowing checkmark pill) */
export type CodeSlotsStatus = 'idle' | 'verifying' | 'verified' | 'error';

export function CodeSlots({
  value,
  onChange,
  length = 6,
  status = 'idle',
  verifiedLabel = 'Verified',
  charset = 'numeric',
  onComplete,
}: {
  value: string;
  onChange: (next: string) => void;
  length?: number;
  status?: CodeSlotsStatus;
  verifiedLabel?: string;
  charset?: 'numeric' | 'key';
  onComplete?: (code: string) => void;
}) {
  const [focused, setFocused] = useState(false);

  const handleInput = (raw: string) => {
    const clean =
      charset === 'key'
        ? raw.replace(/[^\x21-\x7E]/g, '').slice(0, length)
        : raw.replace(/\D/g, '').slice(0, length);
    onChange(clean);
    if (clean.length === length && onComplete) onComplete(clean);
  };

  return (
    <div className="gw-slots-wrap">
      <AnimatePresence mode="wait">
        {status === 'verified' ? (
          <motion.div
            key="verified"
            className="gw-slots-pill"
            initial={{ scale: 0.72, opacity: 0, borderRadius: 12 }}
            animate={{ scale: 1, opacity: 1, borderRadius: 14 }}
            exit={{ scale: 0.85, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 26 }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <motion.path
                d="M5 12.5L9.5 17L19 7.5"
                stroke="#5ce0a0"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.32, ease: 'easeOut' }}
              />
            </svg>
            <span>{verifiedLabel}</span>
          </motion.div>
        ) : (
          <motion.div
            key="slots"
            className="gw-slots-row"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{
              opacity: 1,
              scale: 1,
              x: status === 'error' ? [0, -7, 7, -4, 4, 0] : 0,
            }}
            exit={{ opacity: 0, scale: 0.84 }}
            transition={{ duration: status === 'error' ? 0.34 : 0.2 }}
          >
            <input
              type="text"
              inputMode={charset === 'key' ? 'text' : 'numeric'}
              autoComplete={charset === 'key' ? 'off' : 'one-time-code'}
              autoCapitalize="none"
              spellCheck={false}
              maxLength={length}
              value={value}
              aria-label="Verification code"
              className="gw-slots-hidden-input"
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChange={(e) => handleInput(e.target.value)}
            />
            {Array.from({ length }).map((_, i) => {
              const ch = value[i] || '';
              const isActive = focused && i === Math.min(value.length, length - 1);
              return (
                <div
                  key={i}
                  className={`gw-slot ${length > 6 ? 'compact' : ''} ${ch ? 'filled' : ''} ${isActive ? 'active' : ''} ${status === 'error' ? 'error' : ''}`.trim()}
                >
                  {ch ? (
                    <motion.span
                      key={`${i}-${ch}`}
                      initial={{ y: 8, opacity: 0, scale: 0.7 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                    >
                      {ch}
                    </motion.span>
                  ) : status === 'verifying' ? (
                    <span style={{ opacity: 0.4 }}>·</span>
                  ) : null}
                </div>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* 2. Lattice Loader (3x3 pulsing dot matrix + label + elapsed 0.0s timer) */
const LATTICE_DELAYS = [0, 0.14, 0.28, 0.1, 0.24, 0.38, 0.2, 0.34, 0.48];

export function LatticeLoader({
  label = 'Thinking',
  showTimer = true,
  className = '',
}: {
  label?: string;
  showTimer?: boolean;
  className?: string;
}) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!showTimer) return;
    const start = performance.now();
    const id = window.setInterval(() => {
      setElapsed((performance.now() - start) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [showTimer]);

  return (
    <div className={`gw-lattice-pill ${className}`.trim()} role="status" aria-live="polite">
      <div className="gw-lattice-grid" aria-hidden="true">
        {LATTICE_DELAYS.map((d, idx) => (
          <span
            key={idx}
            className="gw-lattice-dot"
            style={{ animationDelay: `${d}s` }}
          />
        ))}
      </div>
      <span>{label}</span>
      {showTimer && <span className="gw-lattice-timer">{elapsed.toFixed(1)}s</span>}
    </div>
  );
}

/* 3. Status Mark (morphing idle / loading / success / error pill) */
export type StatusState = 'idle' | 'loading' | 'success' | 'error';

export function StatusMark({
  status,
  labels,
}: {
  status: StatusState;
  labels?: Partial<Record<StatusState, string>>;
}) {
  const text =
    labels?.[status] ??
    (status === 'loading'
      ? 'Syncing...'
      : status === 'success'
      ? 'Verified'
      : status === 'error'
      ? 'Action needed'
      : 'Ready');

  return (
    <AnimatePresence mode="wait">
      <motion.span
        key={status}
        className={`gw-status-mark ${status}`}
        initial={{ opacity: 0, y: 6, scale: 0.92 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.92 }}
        transition={{ duration: 0.18 }}
      >
        {status === 'loading' && <span className="gw-spin-arc" />}
        {status === 'success' && (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <motion.path
              d="M5 12.5L9.5 17L19 7.5"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.28 }}
            />
          </svg>
        )}
        {status === 'error' && (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <motion.path
              d="M7 7L17 17M17 7L7 17"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.24 }}
            />
          </svg>
        )}
        {status === 'idle' && (
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#22a05e' }} />
        )}
        <span>{text}</span>
      </motion.span>
    </AnimatePresence>
  );
}

/* 4. Fold Text Animation (3D rotateX fold reveal on page load) */
export function FoldText({
  text,
  className = '',
  delay = 0,
}: {
  text: string;
  className?: string;
  delay?: number;
}) {
  const words = text.split(' ');
  return (
    <span className={`gw-fold-wrap ${className}`.trim()}>
      {words.map((word, idx) => (
        <motion.span
          key={`${word}-${idx}`}
          className="gw-fold-word"
          initial={{ rotateX: -88, opacity: 0, y: -12 }}
          animate={{ rotateX: 0, opacity: 1, y: 0 }}
          transition={{
            duration: 0.56,
            delay: delay + idx * 0.055,
            ease: [0.22, 1, 0.36, 1],
          }}
        >
          {word}
        </motion.span>
      ))}
    </span>
  );
}

/* 5. Masked Heading (overflow-hidden slide-up line reveal) */
export function MaskedHeading({
  lines,
  className = '',
  as = 'h2',
}: {
  lines: string[];
  className?: string;
  as?: 'h1' | 'h2' | 'h3';
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const inView = useInView(ref, { once: true, amount: 0.3 });
  const Tag = as;

  return (
    <div ref={ref}>
      <Tag className={`gw-mask-heading ${className}`.trim()}>
        {lines.map((line, idx) => (
          <span key={idx} className="gw-mask-line">
            <motion.span
              className="gw-mask-inner"
              initial={{ y: '110%', opacity: 0 }}
              animate={inView ? { y: '0%', opacity: 1 } : { y: '110%', opacity: 0 }}
              transition={{
                duration: 0.62,
                delay: idx * 0.09,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {line}
            </motion.span>
          </span>
        ))}
      </Tag>
    </div>
  );
}

/* 6. Scroll Expand Animation (scales & un-rounds cleanly as user scrolls into it) */
export function ScrollExpand({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start end', 'center center'],
  });
  const scale = useTransform(scrollYProgress, [0, 1], [0.88, 1]);
  const borderRadius = useTransform(scrollYProgress, [0, 1], [34, 18]);

  return (
    <div ref={ref} style={{ overflow: 'hidden', padding: '10px 0' }}>
      <motion.div
        className={className}
        style={{ scale, borderRadius, transformOrigin: 'center center' }}
      >
        {children}
      </motion.div>
    </div>
  );
}

/* 7. Split Flap Text (airport departure-board flip characters) */
const FLAP_POOL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789·°';

export function SplitFlapText({
  text,
  className = '',
}: {
  text: string;
  className?: string;
}) {
  const upper = text.toUpperCase();
  const [chars, setChars] = useState<string[]>(upper.split(''));

  useEffect(() => {
    const target = text.toUpperCase().split('');
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setChars(target);
      return;
    }

    let frame = 0;
    const maxFrames = 14;
    const id = window.setInterval(() => {
      frame += 1;
      setChars(
        target.map((ch, idx) => {
          if (ch === ' ') return ' ';
          if (frame > Math.floor((idx / Math.max(1, target.length)) * 8) + 5 || frame >= maxFrames) {
            return ch;
          }
          return FLAP_POOL[(idx * 5 + frame * 7) % FLAP_POOL.length];
        })
      );
      if (frame >= maxFrames) {
        window.clearInterval(id);
        setChars(target);
      }
    }, 45);

    return () => window.clearInterval(id);
  }, [text]);

  return (
    <span className={`gw-flap-row ${className}`.trim()} aria-label={text}>
      {chars.map((ch, idx) => (
        <motion.span
          key={idx}
          className={`gw-flap-tile ${ch === ' ' ? 'space' : ''}`}
          initial={false}
          animate={{ rotateX: ch === upper[idx] ? 0 : [-45, 0] }}
          transition={{ duration: 0.14 }}
        >
          {ch === ' ' ? '\u00A0' : ch}
        </motion.span>
      ))}
    </span>
  );
}

/* 8. Elastic / Squish Mesh (press, poke & pull springy glossy letters) */
export function ElasticMesh({
  text = 'GREENWATCH',
  hint = 'Press, poke & pull the letters',
}: {
  text?: string;
  hint?: string;
}) {
  const chars = text.split('');

  return (
    <div className="gw-elastic-stage">
      <div className="gw-elastic-row" aria-label={text}>
        {chars.map((ch, idx) => (
          <motion.span
            key={`${ch}-${idx}`}
            className="gw-elastic-char"
            drag
            dragSnapToOrigin
            dragElastic={0.45}
            whileHover={{
              scaleX: 1.18,
              scaleY: 0.84,
              y: 3,
              rotate: idx % 2 === 0 ? -4 : 4,
              transition: { type: 'spring', stiffness: 520, damping: 14 },
            }}
            whileTap={{
              scaleX: 1.32,
              scaleY: 0.68,
              y: 8,
              transition: { type: 'spring', stiffness: 600, damping: 10 },
            }}
            whileDrag={{
              scaleX: 1.12,
              scaleY: 1.12,
              zIndex: 20,
            }}
            transition={{ type: 'spring', stiffness: 320, damping: 14 }}
          >
            {ch === ' ' ? '\u00A0' : ch}
          </motion.span>
        ))}
      </div>
      {hint && <span className="gw-elastic-hint">{hint}</span>}
    </div>
  );
}

/* 9. Leaf Swarm Cursor (lightweight desktop canvas flock of tiny leaves chasing pointer) */
export function LeafSwarmCursor() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let w = (canvas.width = window.innerWidth);
    let h = (canvas.height = window.innerHeight);

    const onResize = () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    };

    const mouse = { x: w * 0.5, y: h * 0.35, active: false };
    const palette = ['#22c55e', '#52b788', '#74c69d', '#95d5b2', '#40916c'];

    const leaves = Array.from({ length: 24 }, (_, i) => ({
      x: mouse.x + (Math.random() - 0.5) * 140,
      y: mouse.y + (Math.random() - 0.5) * 100,
      vx: (Math.random() - 0.5) * 1.2,
      vy: (Math.random() - 0.5) * 1.2,
      size: 4.5 + (i % 4) * 1.6,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.08,
      orbit: 26 + (i % 6) * 13,
      phase: (i / 24) * Math.PI * 2,
      color: palette[i % palette.length],
    }));

    const onMove = (e: MouseEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.active = true;
    };

    const onBurst = () => {
      for (const leaf of leaves) {
        const dx = leaf.x - mouse.x;
        const dy = leaf.y - mouse.y;
        const dist = Math.hypot(dx, dy) || 1;
        leaf.vx += (dx / dist) * (6 + Math.random() * 4);
        leaf.vy += (dy / dist) * (6 + Math.random() * 4);
      }
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mousedown', onBurst);

    let raf = 0;
    let tick = 0;

    const draw = () => {
      tick += 0.025;
      ctx.clearRect(0, 0, w, h);

      for (const leaf of leaves) {
        const targetX = mouse.x + Math.cos(tick * 1.4 + leaf.phase) * leaf.orbit;
        const targetY = mouse.y + Math.sin(tick * 1.1 + leaf.phase * 1.3) * (leaf.orbit * 0.72);

        const pull = mouse.active ? 0.032 : 0.008;
        leaf.vx = (leaf.vx + (targetX - leaf.x) * pull) * 0.87;
        leaf.vy = (leaf.vy + (targetY - leaf.y) * pull) * 0.87;
        leaf.x += leaf.vx;
        leaf.y += leaf.vy;
        leaf.angle = Math.atan2(leaf.vy, leaf.vx) + Math.sin(tick * 2 + leaf.phase) * 0.4;

        ctx.save();
        ctx.translate(leaf.x, leaf.y);
        ctx.rotate(leaf.angle);
        ctx.globalAlpha = mouse.active ? 0.68 : 0.25;
        ctx.fillStyle = leaf.color;
        ctx.beginPath();
        ctx.moveTo(leaf.size, 0);
        ctx.quadraticCurveTo(0, leaf.size * 0.72, -leaf.size, 0);
        ctx.quadraticCurveTo(0, -leaf.size * 0.72, leaf.size, 0);
        ctx.fill();
        ctx.restore();
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousedown', onBurst);
    };
  }, []);

  return <canvas ref={canvasRef} className="gw-leaf-canvas" aria-hidden="true" />;
}

/* 10. Accordion Gallery (expandable vertical strip showcase) */
export interface AccordionGalleryItem {
  id: string;
  tag: string;
  title: string;
  description: string;
  stat: string;
  gradient: string;
  imageUrl?: string;
}

export function AccordionGallery({ items }: { items: AccordionGalleryItem[] }) {
  const [activeId, setActiveId] = useState(items[0]?.id ?? '');

  return (
    <div className="gw-acc-gallery" role="list">
      {items.map((item) => {
        const isActive = item.id === activeId;
        return (
          <div
            key={item.id}
            role="listitem"
            className={`gw-acc-panel ${isActive ? 'active' : ''}`}
            style={{
              flex: isActive ? 3.5 : 0.85,
              background: item.gradient,
              filter: isActive ? 'saturate(1.08)' : 'saturate(0.55) brightness(0.84)',
            }}
            onMouseEnter={() => setActiveId(item.id)}
            onClick={() => setActiveId(item.id)}
          >
            {item.imageUrl && <img src={item.imageUrl} alt={item.title} loading="lazy" />}
            <div className="gw-acc-body">
              <span className="gw-acc-tag">{item.tag}</span>
              <h3 className="gw-acc-title">{item.title}</h3>
              <AnimatePresence initial={false}>
                {isActive && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.25 }}
                  >
                    <p className="gw-acc-desc">{item.description}</p>
                    <span className="gw-acc-stat">{item.stat}</span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* 11. Line Sidebar (sliding vertical indicator bar for badges / sections) */
export interface LineSidebarItem {
  id: string;
  label: string;
  badge?: string;
}

export function LineSidebar({
  items,
  activeId,
  onSelect,
  layoutId = 'gw-line-sidebar-bar',
}: {
  items: LineSidebarItem[];
  activeId: string;
  onSelect: (id: string) => void;
  layoutId?: string;
}) {
  return (
    <div className="gw-line-sidebar" role="tablist">
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`gw-line-item ${active ? 'active' : ''}`}
            onClick={() => onSelect(item.id)}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                className="gw-line-bar"
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
              />
            )}
            <span>{item.label}</span>
            {item.badge && <span className="gw-line-badge">{item.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* 12. Variable Proximity Text (cursor-distance responsive scale & weight) */
export function VariableProximity({
  text,
  className = '',
  radius = 130,
}: {
  text: string;
  className?: string;
  radius?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const charRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    setPointer({ x: e.clientX, y: e.clientY });
  };

  return (
    <div
      ref={containerRef}
      className={`gw-var-prox ${className}`.trim()}
      onMouseMove={handleMove}
      onMouseLeave={() => setPointer(null)}
    >
      {text.split('').map((ch, idx) => {
        let influence = 0;
        const el = charRefs.current[idx];
        if (pointer && el) {
          const rect = el.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const dist = Math.hypot(pointer.x - cx, pointer.y - cy);
          influence = Math.max(0, 1 - dist / radius);
        }

        return (
          <span
            key={idx}
            ref={(node) => {
              charRefs.current[idx] = node;
            }}
            className="gw-var-char"
            style={{
              transform: `translateY(${(-influence * 6).toFixed(1)}px) scale(${(1 + influence * 0.24).toFixed(3)})`,
              fontWeight: influence > 0.35 ? 800 : 600,
              color: influence > 0.2 ? 'var(--gw-accent)' : 'inherit',
            }}
          >
            {ch === ' ' ? '\u00A0' : ch}
          </span>
        );
      })}
    </div>
  );
}