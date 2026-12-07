import { useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { Region } from '../types/api'

type Point = [number, number]

export function RegionCanvas({
  src,
  width,
  height,
  regions,
  drawing = false,
  onDraw,
  editableRegionId = null,
  onEdit,
}: {
  src: string
  width: number
  height: number
  regions: Region[]
  drawing?: boolean
  onDraw?: (polygon: number[][]) => void
  editableRegionId?: string | null
  onEdit?: (regionId: string, polygon: number[][]) => void
}) {
  const start = useRef<Point | null>(null)
  const activeVertex = useRef<{ regionId: string; index: number } | null>(null)
  const editDraftRef = useRef<{ regionId: string; polygon: Point[] } | null>(null)
  const [draft, setDraft] = useState<Point[] | null>(null)
  const [editDraft, setEditDraft] = useState<{ regionId: string; polygon: Point[] } | null>(null)

  const updateEditDraft = (value: { regionId: string; polygon: Point[] } | null) => {
    editDraftRef.current = value
    setEditDraft(value)
  }

  const pointFromClient = (clientX: number, clientY: number, svg: SVGSVGElement): Point => {
    const bounds = svg.getBoundingClientRect()
    return [
      Math.max(0, Math.min(width, Math.round((clientX - bounds.left) * width / bounds.width))),
      Math.max(0, Math.min(height, Math.round((clientY - bounds.top) * height / bounds.height))),
    ]
  }

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (!drawing) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointFromClient(event.clientX, event.clientY, event.currentTarget)
    start.current = point
    setDraft([point, point])
  }

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (activeVertex.current) {
      const current = editDraftRef.current
      if (!current) return
      const polygon = current.polygon.map((point) => [...point] as Point)
      polygon[activeVertex.current.index] = pointFromClient(
        event.clientX,
        event.clientY,
        event.currentTarget,
      )
      updateEditDraft({ ...current, polygon })
      return
    }
    if (!drawing || !start.current) return
    setDraft([start.current, pointFromClient(event.clientX, event.clientY, event.currentTarget)])
  }

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    if (activeVertex.current && editDraftRef.current) {
      const edited = {
        ...editDraftRef.current,
        polygon: editDraftRef.current.polygon.map((point) => [...point] as Point),
      }
      activeVertex.current = null
      updateEditDraft(null)
      onEdit?.(edited.regionId, edited.polygon)
      return
    }
    if (!drawing || !start.current) return
    const from = start.current
    const to = pointFromClient(event.clientX, event.clientY, event.currentTarget)
    start.current = null
    setDraft(null)
    if (Math.abs(to[0] - from[0]) < 3 || Math.abs(to[1] - from[1]) < 3) return
    onDraw?.([
      [from[0], from[1]],
      [to[0], from[1]],
      [to[0], to[1]],
      [from[0], to[1]],
    ])
  }

  return (
    <div className="region-canvas">
      <img src={src} alt="Comic page with region overlays" style={{ maxHeight: 'min(66vh, 760px)' }} />
      <svg
        className={`region-overlay${drawing ? ' drawing' : ''}${editableRegionId ? ' editing' : ''}`}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        role={drawing ? 'application' : undefined}
        aria-label={drawing ? 'Drag to draw a text region' : 'Text region overlays'}
      >
        {regions.map((region, index) => {
          const polygon = editDraft?.regionId === region.region_id
            ? editDraft.polygon
            : region.polygon
          const editable = region.region_id === editableRegionId
          return (
          <g
            key={region.region_id}
            className={[
              region.enabled === false ? 'region-disabled' : '',
              `region-type-${region.orientation}`,
            ].filter(Boolean).join(' ')}
          >
            <polygon
              points={polygon.map(([x, y]) => `${x},${y}`).join(' ')}
              className="region-polygon"
            />
            <text x={region.bbox[0]} y={Math.max(14, region.bbox[1] - 4)} className="region-label">
              {region.region_id || `region ${index + 1}`}
            </text>
            {editable && polygon.map(([x, y], vertexIndex) => (
              <circle
                key={`${region.region_id}-${vertexIndex}`}
                cx={x}
                cy={y}
                r="7"
                className="region-vertex-handle"
                onPointerDown={(event) => {
                  event.stopPropagation()
                  const svg = event.currentTarget.ownerSVGElement
                  if (!svg) return
                  svg.setPointerCapture(event.pointerId)
                  activeVertex.current = { regionId: region.region_id, index: vertexIndex }
                  updateEditDraft({
                    regionId: region.region_id,
                    polygon: polygon.map((point) => [...point] as Point),
                  })
                }}
              />
            ))}
          </g>
          )
        })}
        {draft && (
          <rect
            x={Math.min(draft[0][0], draft[1][0])}
            y={Math.min(draft[0][1], draft[1][1])}
            width={Math.abs(draft[1][0] - draft[0][0])}
            height={Math.abs(draft[1][1] - draft[0][1])}
            className="region-draft"
          />
        )}
      </svg>
    </div>
  )
}
