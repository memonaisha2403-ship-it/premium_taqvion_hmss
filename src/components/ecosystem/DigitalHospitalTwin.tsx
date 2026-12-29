import { useMemo, useState } from 'react';
import { ExternalLink, Layers, List } from 'lucide-react';
import {
  DIGITAL_TWIN_DEPARTMENTS,
  type DigitalTwinDepartment,
  type TwinFloor,
} from '../../data/ecosystemData';
import { Button, StatusChip } from '../ui';

interface DigitalHospitalTwinProps {
  onNavigate?: (route: string) => void;
}

const FLOOR_FILTERS: { id: 'all' | TwinFloor; label: string }[] = [
  { id: 'all', label: 'All 14 Departments' },
  { id: 'level2', label: 'Level 2 · Inpatient' },
  { id: 'level1', label: 'Level 1 · Clinical' },
  { id: 'ground', label: 'Ground · Frontline' },
  { id: 'digital', label: 'Digital Layer' },
];

export function DigitalHospitalTwin({ onNavigate }: DigitalHospitalTwinProps) {
  const [selectedId, setSelectedId] = useState<string>('opd');
  const [floorFilter, setFloorFilter] = useState<'all' | TwinFloor>('all');
  const [viewMode, setViewMode] = useState<'map' | 'list'>('map');

  const selected = useMemo(
    () =>
      DIGITAL_TWIN_DEPARTMENTS.find((d) => d.id === selectedId) ??
      DIGITAL_TWIN_DEPARTMENTS[0],
    [selectedId]
  );

  const visibleDepartments = useMemo(
    () =>
      floorFilter === 'all'
        ? DIGITAL_TWIN_DEPARTMENTS
        : DIGITAL_TWIN_DEPARTMENTS.filter((d) => d.floor === floorFilter),
    [floorFilter]
  );

  const connections = useMemo(() => {
    const pairs: { from: DigitalTwinDepartment; to: DigitalTwinDepartment; key: string }[] = [];
    const seen = new Set<string>();
    for (const dept of DIGITAL_TWIN_DEPARTMENTS) {
      for (const targetId of dept.connectedTo) {
        const key = [dept.id, targetId].sort().join('::');
        if (seen.has(key)) continue;
        const target = DIGITAL_TWIN_DEPARTMENTS.find((d) => d.id === targetId);
        if (!target) continue;
        seen.add(key);
        pairs.push({ from: dept, to: target, key });
      }
    }
    return pairs;
  }, []);

  const isHighlighted = (dept: DigitalTwinDepartment) =>
    dept.id === selected.id || selected.connectedTo.includes(dept.id);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[#020B2D]">
              TAQVION Digital Hospital Twin (14 Connected Departments)
            </h2>
            <StatusChip tone="blue" label="Interactive SVG · Synthetic Demo" />
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Click any department node to highlight live workflow connections across outpatient,
            diagnostics, inpatient, critical care, billing, and digital layers.
          </p>
        </div>

        <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setViewMode('map')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 cursor-pointer ${
              viewMode === 'map' ? 'bg-[#020B2D] text-white' : 'text-slate-600'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Twin Map
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 cursor-pointer ${
              viewMode === 'list' ? 'bg-[#020B2D] text-white' : 'text-slate-600'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            Accessible List
          </button>
        </div>
      </div>

      {/* Floor filter */}
      <div className="flex flex-wrap gap-1.5">
        {FLOOR_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFloorFilter(f.id)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
              floorFilter === f.id
                ? 'border-[#020B2D] bg-[#020B2D] text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
        <div className="xl:col-span-2">
          {viewMode === 'map' ? (
            <div className="rounded-xl border border-[#0F1D4A]/20 bg-[#020B2D] p-3 sm:p-4 overflow-x-auto">
              <svg
                viewBox="0 0 820 500"
                className="w-full min-w-[600px] h-auto"
                role="img"
                aria-label="Interactive 14-department TAQVION Digital Hospital Twin ecosystem map"
              >
                {/* Layered isometric floor bands */}
                <rect x="20" y="30" width="780" height="110" rx="14" fill="#0F1D4A" fillOpacity="0.65" stroke="#12D9FF" strokeOpacity="0.22" />
                <text x="36" y="50" fill="#12D9FF" fontSize="10" fontWeight="700" fontFamily="monospace">
                  LEVEL 2 · INPATIENT, CRITICAL CARE &amp; OT
                </text>

                <rect x="20" y="150" width="780" height="105" rx="14" fill="#0F1D4A" fillOpacity="0.52" stroke="#12D9FF" strokeOpacity="0.2" />
                <text x="36" y="170" fill="#12D9FF" fontSize="10" fontWeight="700" fontFamily="monospace">
                  LEVEL 1 · CLINICAL, DIAGNOSTICS &amp; TELEMEDICINE
                </text>

                <rect x="20" y="265" width="780" height="150" rx="14" fill="#0F1D4A" fillOpacity="0.4" stroke="#12D9FF" strokeOpacity="0.18" />
                <text x="36" y="285" fill="#12D9FF" fontSize="10" fontWeight="700" fontFamily="monospace">
                  GROUND · FRONTLINE, ER, QUEUE, PHARMACY &amp; BILLING
                </text>

                <rect x="20" y="425" width="780" height="60" rx="14" fill="#0B1940" stroke="#12D9FF" strokeOpacity="0.35" strokeDasharray="5 4" />
                <text x="36" y="445" fill="#12D9FF" fontSize="10" fontWeight="700" fontFamily="monospace">
                  DIGITAL CLOUD LAYER · PATIENT PORTAL &amp; COMMAND CENTER
                </text>

                {/* Workflow connections */}
                {connections.map(({ from, to, key }) => {
                  const active = from.id === selected.id || to.id === selected.id;
                  return (
                    <line
                      key={key}
                      x1={from.x}
                      y1={from.y}
                      x2={to.x}
                      y2={to.y}
                      stroke={active ? '#12D9FF' : '#94A3B8'}
                      strokeOpacity={active ? 0.95 : 0.2}
                      strokeWidth={active ? 2.5 : 1}
                    />
                  );
                })}

                {/* 14 clickable department nodes */}
                {DIGITAL_TWIN_DEPARTMENTS.map((dept) => {
                  const inFilter =
                    floorFilter === 'all' || dept.floor === floorFilter;
                  const isSel = dept.id === selected.id;
                  const isNeighbor = selected.connectedTo.includes(dept.id);
                  const opacity = inFilter ? (isSel || isNeighbor ? 1 : 0.72) : 0.25;
                  return (
                    <g
                      key={dept.id}
                      transform={`translate(${dept.x}, ${dept.y})`}
                      opacity={opacity}
                      className="cursor-pointer"
                      onClick={() => setSelectedId(dept.id)}
                      role="button"
                      tabIndex={0}
                      aria-label={`${dept.name} (${dept.floorLabel})`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedId(dept.id);
                        }
                      }}
                    >
                      {/* Subtle 3D shadow plate */}
                      <rect
                        x="-58"
                        y="-17"
                        width="116"
                        height="38"
                        rx="9"
                        fill="#010619"
                        opacity="0.7"
                      />
                      {/* Main clickable card */}
                      <rect
                        x="-60"
                        y="-21"
                        width="116"
                        height="38"
                        rx="9"
                        fill={isSel ? '#12D9FF' : isNeighbor ? '#0F2557' : '#FFFFFF'}
                        stroke={isSel ? '#FFFFFF' : isNeighbor ? '#12D9FF' : '#CBD5E1'}
                        strokeWidth={isSel ? 2 : 1.2}
                      />
                      <text
                        x="-2"
                        y="2"
                        textAnchor="middle"
                        fontSize="11"
                        fontWeight="700"
                        fill={isSel ? '#020B2D' : isNeighbor ? '#FFFFFF' : '#020B2D'}
                      >
                        {dept.shortLabel}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          ) : (
            /* Mobile-friendly static list fallback */
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {visibleDepartments.map((dept) => (
                <button
                  key={dept.id}
                  type="button"
                  onClick={() => setSelectedId(dept.id)}
                  className={`text-left rounded-xl border p-3.5 cursor-pointer transition-colors ${
                    dept.id === selected.id
                      ? 'border-[#020B2D] bg-[#020B2D] text-white'
                      : isHighlighted(dept)
                        ? 'border-[#12D9FF] bg-cyan-50/60 text-[#020B2D]'
                        : 'border-slate-200 bg-white text-[#020B2D] hover:bg-slate-50'
                  }`}
                >
                  <div className="text-[10px] font-mono uppercase opacity-75">
                    {dept.floorLabel}
                  </div>
                  <div className="text-xs font-bold mt-0.5">{dept.name}</div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Selected Department Inspector */}
        <aside className="rounded-xl border border-slate-200 bg-slate-50 p-5 space-y-4">
          <div className="space-y-1">
            <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">
              {selected.floorLabel}
            </div>
            <h3 className="text-base font-bold text-[#020B2D]">{selected.name}</h3>
            <p className="text-xs text-slate-600 leading-relaxed">{selected.description}</p>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {selected.syntheticMetrics.map((m) => (
              <div key={m.label} className="rounded-lg border border-slate-200 bg-white p-2.5">
                <div className="text-[10px] text-slate-500">{m.label}</div>
                <div className="text-xs font-bold text-[#020B2D] mt-0.5">{m.value}</div>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Connected Workflows ({selected.connectedTo.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selected.connectedTo.map((cid) => {
                const target = DIGITAL_TWIN_DEPARTMENTS.find((d) => d.id === cid);
                if (!target) return null;
                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => setSelectedId(cid)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-[#020B2D] hover:border-[#020B2D] cursor-pointer"
                  >
                    → {target.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {onNavigate && (
            <Button
              variant="primary"
              size="sm"
              className="w-full"
              leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
              onClick={() => onNavigate(selected.route)}
            >
              Open {selected.shortLabel} Module
            </Button>
          )}
        </aside>
      </div>
    </section>
  );
}
