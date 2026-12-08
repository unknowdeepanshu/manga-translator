export interface ImageMetadata {
  image_id: string
  filename: string
  content_type: string
  size_bytes: number
  width: number
  height: number
  source_lang: string
  target_lang: string
  original_url: string
  updated_at: string
}

export interface HealthModule {
  id: string
  name: string
  ready: boolean
  lazy?: boolean
}

export interface HealthResponse {
  status: string
  backend: string
  ocr: {
    loaded: boolean
    device: string
    engines: string[]
    cached_langs: string[]
    error?: string | null
  }
  modules: HealthModule[]
  stats: {
    images: number
    ocr_success: number
    ocr_failed: number
    average_ms: Record<string, number>
  }
}

export interface PreprocessResponse {
  image_id: string
  options: Record<string, unknown>
  width: number
  height: number
  elapsed_ms: number
  original_url: string
  processed_url: string
}

export interface Region {
  region_id: string
  polygon: number[][]
  bbox: number[]
  confidence: number
  orientation: string
  enabled: boolean
  text?: string
  language?: string
  status?: string
  preprocess_variant?: string
}

export interface DetectionResponse {
  image_id: string
  regions: Region[]
  count: number
  elapsed_ms: number
  tiled: boolean
  visualization_url?: string | null
  warnings: string[]
  language?: string
}

export interface BubbleRefinementResponse {
  enabled: boolean
  language: string
  bubbles_considered: number
  bubbles_refined: number
  regions_updated: number
  regions_added: number
  elapsed_ms: number
  skipped_for_budget: boolean
  details: Array<Record<string, unknown>>
}

export interface OcrResponse {
  image_id: string
  regions: Region[]
  elapsed_ms: number
  engine: string
  language: string
  language_detection?: LanguageDetectionResponse | null
  low_confidence_count: number
  warnings: string[]
  bubble_refinement?: BubbleRefinementResponse | null
  visualization_url?: string | null
  json_url?: string | null
}

export interface LanguageDetectionResponse {
  language: string
  relative_confidence: number
  candidates: Array<{
    language: string
    score: number
    recognized_characters: number
    mean_ocr_confidence: number
  }>
  warnings: string[]
  elapsed_ms: number
}

export interface BubbleRegion extends Region {
  bubble_id: string | null
  bubble_type?: 'speech_bubble' | 'narration_box' | 'sound_effect' | 'unknown'
  panel_id?: string | null
  layout_type?: 'speech_bubble' | 'floating_text' | 'narration_box' | 'sound_effect' | 'unknown'
  semantic_type?: 'dialogue' | 'internal_monologue' | 'narration' | 'sound_effect' | 'unknown'
  matching_confidence?: number | null
  intersection_over_text?: number | null
  center_inside?: boolean
}

export interface Bubble {
  bubble_id: string
  polygon: number[][]
  bbox: number[]
  interior_bbox: number[]
  interior_polygon?: number[][] | null
  area?: number
  circularity?: number
  kind: 'speech_bubble' | 'narration_box' | 'sound_effect' | 'unknown'
  bubble_type?: 'speech_bubble' | 'narration_box' | 'sound_effect' | 'unknown'
  confidence: number | null
  confidence_basis?: string
  evidence?: Record<string, number | boolean>
  matched_region_ids?: string[]
  source?: 'detected' | 'manual'
}

export interface BubbleResponse {
  image_id: string
  bubbles: Bubble[]
  matched_regions: BubbleRegion[]
  warnings: string[]
  elapsed_ms: number
  visualization_url?: string
}

export interface PanelRegion extends Region {
  panel_id?: string | null
  bubble_id?: string | null
  bubble_type?: string | null
  layout_type?: 'speech_bubble' | 'floating_text' | 'narration_box' | 'sound_effect' | 'unknown'
  semantic_type?: 'dialogue' | 'internal_monologue' | 'narration' | 'sound_effect' | 'unknown'
}

export interface Panel {
  panel_id: string
  polygon: number[][]
  bbox: number[]
  bounding_box?: number[]
  confidence: number | null
  ocr_region_ids: string[]
  source?: 'detected' | 'manual'
}

export interface PanelResponse {
  image_id: string
  panels: Panel[]
  regions: PanelRegion[]
  warnings: string[]
  elapsed_ms: number
  visualization_url?: string | null
  region_panel_overrides?: Record<string, string | null>
}

export interface TextRemovalResponse {
  image_id: string
  method: string
  requested_method?: string
  method_status?: string
  fallback_reason?: string | null
  restoration_status?: string | null
  expand_px: number
  mask_url: string
  mask_overlay_url?: string | null
  removed_url: string
  original_url: string
  elapsed_ms: number
  warnings: string[]
  region_count: number
  adaptive_expansion?: boolean
  protect_bubble_boundaries?: boolean
  mask_polarity?: string
  mask_width?: number
  mask_height?: number
  mask_pixels?: number
  mask_coverage?: number
  compare_methods?: boolean
  comparison?: InpaintComparisonEntry[]
  recommended_method?: string | null
  diagnostics?: Array<Record<string, unknown>>
  region_diagnostics?: Array<Record<string, unknown>>
}

export interface InpaintComparisonEntry {
  method: string
  actual_method?: string | null
  available: boolean
  method_status?: string | null
  fallback_reason?: string | null
  restoration_status?: string | null
  residual_ink_fraction?: number
  ghosting_fraction?: number
  score?: number | null
  score_note?: string
  elapsed_ms?: number
  warnings?: string[]
  url?: string | null
}

export interface TranslationLine {
  region_id: string
  source_text: string
  translated_text: string
  provider: string
  edited: boolean
}

export interface TranslationResponse {
  image_id: string
  source_lang: string
  target_lang: string
  provider: string
  lines: TranslationLine[]
  elapsed_ms: number
  warnings: string[]
}

export interface RenderedRegion {
  region_id: string
  region_ids?: string[]
  bubble_id?: string | null
  panel_id?: string | null
  bubble_type?: string | null
  layout_type?: string | null
  semantic_type?: string | null
  placement_strategy?: string | null
  text?: string
  fitted_font_size: number
  overflow: boolean
  lines: string[]
  line_count?: number
  bbox: number[]
  bubble_bbox?: number[] | null
  panel_bbox?: number[] | null
  interior_polygon?: number[][] | null
  font_family?: string
  script?: string
  writing_mode?: string
  text_direction?: string
  direction_source?: string
  merged_regions?: boolean
  available_height?: number | null
  required_height?: number | null
  available_width?: number | null
  required_width?: number | null
  warnings?: string[]
}

export interface RenderResponse {
  image_id: string
  final_url: string
  preview_url?: string | null
  target_language?: string
  source_language?: string
  writing_mode?: string
  text_direction?: string
  overflow_count: number
  regions: RenderedRegion[]
  elapsed_ms: number
  warnings: string[]
  fonts?: string[]
}

export interface PipelineStage {
  status: 'ok' | 'skipped' | 'error'
  elapsed_ms?: number | null
  error?: string
  data?: Record<string, unknown> | null
}

export interface PipelineResponse {
  image_id: string
  elapsed_ms: number
  stages: Record<string, PipelineStage>
  failed_stages: string[]
  history_id: string
  final_url?: string | null
}
