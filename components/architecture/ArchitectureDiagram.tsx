'use client'

/**
 * Arca Architecture Diagram Canvas (Phase 7)
 *
 * Interactive React Flow graph canvas rendering validated distributed system
 * architectures with automatic ELK layout, pan/zoom, and component selection.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type OnSelectionChangeParams,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'

import type { Architecture } from '@/domain/architecture'
import { mapArchitectureToGraph } from './adapter'
import { ArchitectureNodeComponent } from './ArchitectureNodeComponent'
import { computeGraphLayout } from './layout'
import type { ArchitectureEdge, ArchitectureNode } from './types'

export interface ArchitectureDiagramProps {
  readonly architecture: Architecture | null
  readonly selectedComponentId?: string | null
  readonly onSelectComponent?: (id: string | null) => void
  readonly className?: string
}

const nodeTypes = {
  architectureComponent: ArchitectureNodeComponent,
}

export function ArchitectureDiagram({
  architecture,
  selectedComponentId,
  onSelectComponent,
  className = '',
}: ArchitectureDiagramProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<ArchitectureNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<ArchitectureEdge>([])
  const [isLayoutCalculating, setIsLayoutCalculating] = useState(false)
  const selectedComponentIdRef = useRef(selectedComponentId)

  useEffect(() => {
    selectedComponentIdRef.current = selectedComponentId
  }, [selectedComponentId])

  // Compute graph layout whenever architecture changes
  useEffect(() => {
    let isCancelled = false

    async function layoutGraph() {
      if (!architecture || !architecture.components || architecture.components.length === 0) {
        setNodes([])
        setEdges([])
        return
      }

      setIsLayoutCalculating(true)
      const { nodes: rawNodes, edges: rawEdges } = mapArchitectureToGraph(
        architecture,
        selectedComponentIdRef.current
      )

      try {
        const { nodes: layoutedNodes, edges: layoutedEdges } = await computeGraphLayout(
          rawNodes,
          rawEdges
        )

        if (!isCancelled) {
          setNodes(layoutedNodes)
          setEdges(layoutedEdges)
        }
      } finally {
        if (!isCancelled) {
          setIsLayoutCalculating(false)
        }
      }
    }

    layoutGraph()

    return () => {
      isCancelled = true
    }
  }, [architecture, setNodes, setEdges])

  // Synchronize selection state onto rendered nodes when selectedComponentId updates
  useEffect(() => {
    setNodes((currentNodes) =>
      currentNodes.map((node) => ({
        ...node,
        selected: node.id === selectedComponentId,
        data: {
          ...node.data,
          isSelected: node.id === selectedComponentId,
        },
      }))
    )
  }, [selectedComponentId, setNodes])

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: ArchitectureNode) => {
      onSelectComponent?.(node.id)
    },
    [onSelectComponent]
  )

  const handlePaneClick = useCallback(() => {
    onSelectComponent?.(null)
  }, [onSelectComponent])

  const handleSelectionChange = useCallback(
    (params: OnSelectionChangeParams) => {
      const selectedNode = params.nodes[0]
      if (selectedNode) {
        onSelectComponent?.(selectedNode.id)
      }
    },
    [onSelectComponent]
  )

  const defaultEdgeOptions = useMemo(
    () => ({
      type: 'smoothstep',
      style: { stroke: '#58423c', strokeWidth: 1.5 },
    }),
    []
  )

  return (
    <div
      data-testid="architecture-diagram-canvas"
      className={`w-full h-full relative select-none bg-surface-container-lowest ${className}`}
    >
      {isLayoutCalculating && (
        <div className="absolute top-3 right-3 z-10 flex items-center gap-2 bg-surface-container px-3 py-1.5 border border-outline-variant font-label-sm text-[10px] text-secondary tracking-wider uppercase">
          <span className="w-1.5 h-1.5 bg-primary-container inline-block animate-pulse"></span>
          COMPUTING TOPOLOGY...
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onPaneClick={handlePaneClick}
        onSelectionChange={handleSelectionChange}
        defaultEdgeOptions={defaultEdgeOptions}
        fitView
        fitViewOptions={{ padding: 0.15, minZoom: 0.65, maxZoom: 1.1 }}
        minZoom={0.2}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        className="arca-diagram-flow"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1}
          color="rgba(88, 66, 60, 0.4)"
        />
        <Controls
          position="bottom-left"
          showInteractive={false}
          className="!bg-surface-container !border !border-outline-variant !rounded-none !shadow-md mb-14 sm:mb-2 ml-2 [&>button]:!bg-surface-container [&>button]:!border-outline-variant [&>button]:!fill-on-surface [&>button:hover]:!bg-surface-container-high"
        />
      </ReactFlow>
    </div>
  )
}
