'use client'

/**
 * Arca Architecture Node Component (Phase 7)
 *
 * Custom React Flow node rendering an architectural component with
 * strict fidelity to the Stitch design aesthetic:
 * - Architectural brutalist framing with technical typography.
 * - Dynamic color accents distinguishing gateways, services, and databases.
 * - Left/Right target/source connection handles.
 * - Active selection highlights.
 */

import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import type { ArchitectureNode } from './types'

function getBadgeColors(variant: string): { bg: string; text: string; border: string } {
  switch (variant) {
    case 'gateway':
      return {
        bg: 'rgba(235, 104, 69, 0.12)',
        text: '#ffb5a1',
        border: 'rgba(235, 104, 69, 0.3)',
      }
    case 'database':
    case 'cache':
      return {
        bg: 'rgba(109, 212, 238, 0.12)',
        text: '#6dd4ee',
        border: 'rgba(109, 212, 238, 0.3)',
      }
    case 'queue':
      return {
        bg: 'rgba(255, 219, 209, 0.12)',
        text: '#ffdbd1',
        border: 'rgba(255, 219, 209, 0.3)',
      }
    case 'external':
      return {
        bg: 'rgba(207, 197, 187, 0.08)',
        text: '#cfc5bb',
        border: 'rgba(207, 197, 187, 0.25)',
      }
    default:
      return {
        bg: 'rgba(88, 66, 60, 0.2)',
        text: '#cfc5bb',
        border: '#58423c',
      }
  }
}

export const ArchitectureNodeComponent = memo(function ArchitectureNodeComponent({
  data,
  selected,
}: NodeProps<ArchitectureNode>) {
  const isSelected = selected || data.isSelected
  const badgeColors = getBadgeColors(data.presentationVariant)
  const citationCount = data.citationIds?.length ?? 0

  return (
    <div
      data-testid={`architecture-node-${data.id}`}
      data-selected={isSelected ? 'true' : 'false'}
      className={`w-[240px] text-left transition-all duration-150 relative select-none rounded-none border ${
        isSelected
          ? 'border-primary ring-1 ring-primary-container shadow-[0_0_16px_rgba(235,104,69,0.3)] bg-surface-container'
          : 'border-outline-variant hover:border-secondary bg-surface-container-low'
      }`}
      style={{
        background: isSelected
          ? 'linear-gradient(180deg, #2b2a28 0%, #211f1e 100%)'
          : 'linear-gradient(180deg, #211f1e 0%, #1c1b1a 100%)',
      }}
    >
      {/* Target Connection Handle (Input from Left) */}
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-outline-variant !border !border-surface !rounded-none -left-1"
      />

      {/* Node Header Tray */}
      <div className="flex items-center justify-between border-b border-outline-variant px-3 py-1.5 bg-surface-container-lowest">
        {/* Component Typology Tag */}
        <span
          className="font-label-sm text-[9px] uppercase tracking-wider px-1 py-0.5 border"
          style={{
            backgroundColor: badgeColors.bg,
            color: badgeColors.text,
            borderColor: badgeColors.border,
          }}
        >
          {data.componentType}
        </span>

        {/* Grounding Citation Indicator or Technical ID */}
        <div className="flex items-center gap-1">
          {citationCount > 0 ? (
            <span
              title={`${citationCount} grounded citation(s)`}
              className="font-label-sm text-[9px] text-primary flex items-center gap-0.5 tracking-wider"
            >
              <span className="w-1 h-1 bg-primary rounded-none inline-block"></span>
              CITE:{citationCount}
            </span>
          ) : (
            <span className="font-label-sm text-[9px] text-outline tracking-widest">
              [NODE]
            </span>
          )}
        </div>
      </div>

      {/* Node Body */}
      <div className="p-3">
        <h3
          title={data.name}
          className="font-display text-[13px] font-semibold text-on-surface leading-tight tracking-tight mb-1 truncate"
        >
          {data.name}
        </h3>
        <p
          title={data.description}
          className="font-body-sm text-[11px] text-secondary leading-snug line-clamp-2"
        >
          {data.description}
        </p>
      </div>

      {/* Source Connection Handle (Output to Right) */}
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-primary-container !border !border-surface !rounded-none -right-1"
      />
    </div>
  )
})
