import { useOutletContext } from 'react-router-dom'
import type { HealthResponse, ImageMetadata } from './types/api'

export interface WorkbenchContext {
  currentImage: ImageMetadata | null
  setCurrentImage: (image: ImageMetadata | null) => void
  health: HealthResponse | null
  healthError: string
  refreshHealth: () => Promise<void>
}

export function useWorkbench() {
  return useOutletContext<WorkbenchContext>()
}
