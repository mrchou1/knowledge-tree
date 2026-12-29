import React, { useMemo } from 'react';
import type { StageKey, TreeCounts } from '../../shared/types';

interface LivingTreeSvgProps {
  counts: TreeCounts;
  hasRoot: boolean;
  highlight?: StageKey | null;
  interactive?: boolean;
  compact?: boolean;
  soilWords?: string[];
  onSelectStage?: (stage: StageKey) => void;
}

const DEFAULT_SOIL_WORDS = ['物理', '历史', '设计', '生物', '音乐', '经济', '心理学', '烹饪'];

function mulberry32(seed: number) {
  let a = seed;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BRANCH_LINES: Array<[number, number, number, number, number]> = [
  [260, 198, 180, 132, 10],
  [260, 198, 340, 132, 10],
  [260, 192, 260, 98, 9],
  [180, 132, 142, 84, 5.5],
  [340, 132, 378, 84, 5.5],
  [180, 132, 212, 76, 5.5],
  [340, 132, 316, 74, 5.5],
  [260, 98, 234, 54, 4.5],
  [260, 98, 286, 52, 4.5],
];

const ROOT_LINES: Array<[number, number, number, number, number]> = [
  [260, 294, 198, 352, 8.5],
  [260, 294, 322, 352, 8.5],
  [260, 294, 260, 386, 7.5],
  [198, 352, 162, 396, 5],
  [198, 352, 228, 402, 4.5],
  [322, 352, 356, 396, 5],
  [322, 352, 294, 404, 4.5],
  [260, 386, 240, 418, 4],
];

const LEAF_CLUSTERS: Array<[number, number]> = [
  [146, 84],
  [212, 76],
  [234, 54],
  [286, 52],
  [316, 74],
  [376, 84],
  [260, 72],
  [188, 108],
  [334, 108],
  [260, 118],
];

export const LivingTreeSvg: React.FC<LivingTreeSvgProps> = ({
  counts,
  hasRoot,
  highlight = null,
  interactive = true,
  compact = false,
  soilWords,
  onSelectStage,
}) => {
  const visibleBranches = Math.min(BRANCH_LINES.length, Math.max(2, counts.branches + 2));
  const visibleRoots = hasRoot ? ROOT_LINES.length : 3;
  const trunkRatio = counts.trunks > 0 ? counts.trunksVerified / counts.trunks : 0;
  const trunkFill =
    highlight === 'trunk'
      ? '#2E6B3C'
      : trunkRatio >= 0.99 && counts.trunks > 0
        ? '#2E6B3C'
        : trunkRatio > 0
          ? '#36583E'
          : '#2A332E';

  const leaves = useMemo(() => {
    const r = mulberry32(17 + counts.leaves * 7);
    const total = compact
      ? Math.min(48, Math.max(6, counts.leaves * 6))
      : Math.min(110, Math.max(10, counts.leaves * 11));
    const palette = ['#3F8C4E', '#5CA867', '#7DBB86', '#A6CFAA'];
    const items: Array<{ cx: number; cy: number; rot: number; fill: string; pruned: boolean }> = [];
    for (let i = 0; i < total; i++) {
      const c = LEAF_CLUSTERS[i % LEAF_CLUSTERS.length];
      const cx = c[0] + (r() + r() - 1) * 34;
      const cy = c[1] + (r() + r() - 1) * 24;
      const rot = Math.round(r() * 180);
      const dx = (cx - 356) / 60;
      const dy = (cy - 78) / 44;
      const pruned = dx * dx + dy * dy <= 1;
      items.push({ cx, cy, rot, fill: palette[i % palette.length], pruned });
    }
    return items;
  }, [counts.leaves, compact]);

  const rays = useMemo(() => {
    const list: Array<[number, number, number, number]> = [];
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      list.push([
        74 + Math.cos(a) * 33,
        62 + Math.sin(a) * 33,
        74 + Math.cos(a) * 46,
        62 + Math.sin(a) * 46,
      ]);
    }
    return list;
  }, []);

  const words = (soilWords && soilWords.length > 0 ? soilWords : DEFAULT_SOIL_WORDS).slice(0, 6);
  const wordPositions: Array<[number, number]> = [
    [98, 336],
    [82, 386],
    [130, 424],
    [412, 336],
    [432, 388],
    [388, 424],
  ];

  const handleClick = (stage: StageKey) => {
    if (interactive && onSelectStage) onSelectStage(stage);
  };

  return (
    <svg
      className="tree-svg"
      viewBox="0 0 520 450"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="交互式活知识树"
      data-hl={highlight ?? undefined}
    >
      {/* Soil */}
      <g className="part p-soil">
        <rect x="30" y="294" width="460" height="146" rx="10" fill="#E9E1D0" />
        {!compact &&
          words.map((w, idx) => {
            const pos = wordPositions[idx % wordPositions.length];
            return (
              <text
                key={`${w}-${idx}`}
                x={pos[0]}
                y={pos[1]}
                textAnchor="middle"
                fill={highlight === 'soil' ? '#2E6B3C' : '#8AA58C'}
                fontSize="14"
                fontFamily="Georgia, serif"
                fontStyle="italic"
              >
                {w.slice(0, 5)}
              </text>
            );
          })}
      </g>

      {/* Sun */}
      <g className="part p-sun" opacity={counts.sunItems > 0 || highlight === 'sun' ? 1 : 0.42}>
        <circle cx="74" cy="62" r="24" fill={counts.sunItems > 0 || highlight === 'sun' ? '#D9A441' : '#8FA994'} />
        {rays.map(([x1, y1, x2, y2], idx) => (
          <line
            key={idx}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={counts.sunItems > 0 || highlight === 'sun' ? '#D9A441' : '#8FA994'}
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        ))}
      </g>

      {/* Branches */}
      <g className="part p-branches" strokeLinecap="round">
        {BRANCH_LINES.slice(0, visibleBranches).map(([x1, y1, x2, y2, w], idx) => (
          <line
            key={idx}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={highlight === 'branches' ? '#2E6B3C' : '#2A332E'}
            strokeWidth={w}
          />
        ))}
      </g>

      {/* Trunk */}
      <g className="part p-trunk">
        <path
          d={
            counts.trunks >= 3
              ? 'M224 294 L239 188 L281 188 L296 294 Z'
              : 'M234 294 L245 192 L275 192 L286 294 Z'
          }
          fill={trunkFill}
        />
        <path
          d="M253 224 l-3 42 M268 212 l2 34 M262 248 l-1 40"
          fill="none"
          stroke="#F6F5EF"
          strokeWidth="1.6"
          opacity="0.55"
          strokeLinecap="round"
        />
      </g>

      {/* Roots */}
      <g className="part p-roots" strokeLinecap="round">
        {ROOT_LINES.slice(0, visibleRoots).map(([x1, y1, x2, y2, w], idx) => (
          <line
            key={idx}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={highlight === 'roots' ? '#2E6B3C' : hasRoot ? '#2A332E' : '#78847B'}
            strokeWidth={w}
          />
        ))}
      </g>

      {/* Leaves */}
      <g className="part p-leaves">
        {leaves.map((l, idx) => (
          <ellipse
            key={idx}
            cx={l.cx.toFixed(1)}
            cy={l.cy.toFixed(1)}
            rx={compact ? 7 : 8.5}
            ry={compact ? 3.2 : 3.8}
            fill={l.fill}
            opacity={counts.leaves === 0 ? 0.3 : 0.95}
            transform={`rotate(${l.rot} ${l.cx.toFixed(1)} ${l.cy.toFixed(1)})`}
          />
        ))}
      </g>

      {/* Ground line */}
      <line x1="30" y1="294" x2="490" y2="294" stroke="#2A332E" strokeWidth="2" />

      {/* Pruning indicator */}
      {(counts.openPrunings > 0 || highlight === 'pruning') && (
        <g className="part p-pruning">
          <ellipse
            cx="356"
            cy="78"
            rx="62"
            ry="44"
            fill="rgba(181, 72, 58, 0.08)"
            stroke="#B5483A"
            strokeWidth="2.2"
            strokeDasharray="7 5"
          />
          {!compact && (
            <text
              x="356"
              y="22"
              textAnchor="middle"
              fill="#B5483A"
              fontSize="13"
              fontWeight="700"
            >
              ✂ {counts.openPrunings > 0 ? `${counts.openPrunings} 处待修剪` : '修剪纠偏区'}
            </text>
          )}
        </g>
      )}

      {/* Interactive click targets */}
      {interactive && onSelectStage && (
        <g>
          <rect className="hit" x="30" y="296" width="460" height="144" onClick={() => handleClick('soil')} />
          <polygon className="hit" points="160,296 360,296 390,425 130,425" onClick={() => handleClick('roots')} />
          <ellipse className="hit" cx="260" cy="148" rx="140" ry="40" onClick={() => handleClick('branches')} />
          <ellipse className="hit" cx="250" cy="78" rx="145" ry="64" onClick={() => handleClick('leaves')} />
          <polygon className="hit" points="218,294 232,184 288,184 302,294" onClick={() => handleClick('trunk')} />
          <circle className="hit" cx="74" cy="62" r="54" onClick={() => handleClick('sun')} />
          <ellipse className="hit" cx="356" cy="78" rx="64" ry="48" onClick={() => handleClick('pruning')} />
        </g>
      )}
    </svg>
  );
};
