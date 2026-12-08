import axios from "axios";
import type {
  DetectionResponse,
  Bubble,
  BubbleResponse,
  HealthResponse,
  ImageMetadata,
  LanguageDetectionResponse,
  OcrResponse,
  Panel,
  PanelResponse,
  PipelineResponse,
  PreprocessResponse,
  RenderResponse,
  Region,
  TextRemovalResponse,
  TranslationResponse,
} from "../types/api";

const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001"
).replace(/\/+$/, "");
const client = axios.create({
  baseURL: apiBaseUrl,
  timeout: 120000,
});

export function imageUrl(path: string | null | undefined) {
  if (!path) return "";
  return /^https?:\/\//i.test(path) ? path : (
      `${apiBaseUrl}/${path.replace(/^\/+/, "")}`
    );
}

export function errorMessage(error: unknown) {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (typeof error.message === "string" && error.message)
      return error.message;
  }
  return error instanceof Error ? error.message : "The API request failed.";
}

export function isNotFoundError(error: unknown) {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

export async function getHealth() {
  const { data } = await client.get<HealthResponse>("/api/v1/health");
  return data;
}

export async function getImages() {
  const { data } = await client.get<{ images: ImageMetadata[] }>(
    "/api/v1/images",
  );
  return data.images;
}

export async function getImage(imageId: string) {
  const { data } = await client.get<ImageMetadata>(
    `/api/v1/images/${encodeURIComponent(imageId)}`,
  );
  return data;
}

export async function detectLanguage(imageId: string) {
  const { data } = await client.post<LanguageDetectionResponse>(
    "/api/v1/language/detect",
    { image_id: imageId },
  );
  return data;
}

export async function uploadImage(
  file: File,
  sourceLang: string,
  targetLang: string,
) {
  const form = new FormData();
  form.append("file", file);
  form.append("source_lang", sourceLang);
  form.append("target_lang", targetLang);
  const { data } = await client.post<ImageMetadata>(
    "/api/v1/image/upload",
    form,
  );
  return data;
}

export async function runDetection(
  imageId: string,
  language: string,
  minConfidence: number,
) {
  const { data } = await client.post<DetectionResponse>("/api/v1/detection", {
    image_id: imageId,
    language,
    min_confidence: minConfidence,
    use_tiling: true,
  });
  return data;
}

export async function updateDetection(imageId: string, regions: Region[]) {
  const { data } = await client.post<DetectionResponse>(
    "/api/v1/detection/update",
    {
      image_id: imageId,
      regions,
    },
  );
  return data;
}

export async function runOcr(
  imageId: string,
  language: string,
  usePreprocessed: boolean,
  retryLowConfidence: boolean,
  bubbleRefinement: boolean,
) {
  const { data } = await client.post<OcrResponse>("/api/v1/ocr", {
    image_id: imageId,
    language,
    use_preprocessed: usePreprocessed,
    retry_low_confidence: retryLowConfidence,
    bubble_refinement: bubbleRefinement,
  });
  return data;
}

export async function addOcrRegion(
  imageId: string,
  language: string,
  polygon: number[][],
) {
  const { data } = await client.post<OcrResponse>("/api/v1/ocr/region", {
    image_id: imageId,
    language,
    polygon,
  });
  return data;
}

export async function updateOcr(imageId: string, regions: Region[]) {
  const { data } = await client.post<OcrResponse>("/api/v1/ocr/update", {
    image_id: imageId,
    regions,
  });
  return data;
}

export async function correctOcr(
  imageId: string,
  regionId: string,
  text: string,
) {
  const { data } = await client.post<OcrResponse>("/api/v1/ocr/correct", {
    image_id: imageId,
    region_id: regionId,
    text,
  });
  return data;
}

export async function getHistory() {
  const { data } = await client.get<{ history: Record<string, unknown>[] }>(
    "/api/v1/history",
  );
  return data.history;
}

export async function getSavedArtifact<T>(imageId: string, filename: string) {
  const { data } = await client.get<T>(
    `/files/outputs/${encodeURIComponent(imageId)}/${encodeURIComponent(filename)}`,
  );
  return data;
}

export async function runPreprocess(
  imageId: string,
  options: Record<string, unknown>,
) {
  const { data } = await client.post<PreprocessResponse>(
    "/api/v1/image/preprocess",
    { image_id: imageId, options },
  );
  return data;
}

export async function runBubbles(imageId: string) {
  const { data } = await client.post<BubbleResponse>("/api/v1/bubbles/detect", {
    image_id: imageId,
  });
  return data;
}

export async function updateBubbles(imageId: string, bubbles: Bubble[]) {
  const { data } = await client.post<BubbleResponse>("/api/v1/bubbles/update", {
    image_id: imageId,
    bubbles,
  });
  return data;
}

export async function runPanels(imageId: string) {
  const { data } = await client.post<PanelResponse>("/api/v1/panels/detect", {
    image_id: imageId,
  });
  return data;
}

export async function updatePanels(
  imageId: string,
  panels: Panel[],
  regionPanelAssignments?: Record<string, string | null>,
) {
  const { data } = await client.post<PanelResponse>("/api/v1/panels/update", {
    image_id: imageId,
    panels,
    ...(regionPanelAssignments ? { region_panel_assignments: regionPanelAssignments } : {}),
  });
  return data;
}

export async function runTextRemoval(
  imageId: string,
  regionIds: string[],
  expandPx: number,
  method: string,
  radius: number,
  adaptiveExpansion: boolean,
  protectBubbleBoundaries: boolean,
  compareMethods = true,
) {
  const { data } = await client.post<TextRemovalResponse>(
    "/api/v1/text-removal",
    {
      image_id: imageId,
      region_ids: regionIds,
      expand_px: expandPx,
      method,
      inpaint_radius: radius,
      adaptive_expansion: adaptiveExpansion,
      protect_bubble_boundaries: protectBubbleBoundaries,
      compare_methods: compareMethods,
    },
  );
  return data;
}

export async function translateImage(payload: {
  image_id: string;
  source_lang: string;
  target_lang: string;
  provider: string;
  edits: Record<string, string>;
  context?: string;
  glossary: { source: string; target: string }[];
}) {
  const { data } = await client.post<TranslationResponse>(
    "/api/v1/translate",
    payload,
  );
  return data;
}

export async function updateTranslation(
  imageId: string,
  edits: Record<string, string>,
) {
  const { data } = await client.post<TranslationResponse>(
    "/api/v1/translate/update",
    { image_id: imageId, edits },
  );
  return data;
}

export async function getFonts() {
  const { data } = await client.get<{ fonts: string[] }>(
    "/api/v1/render/fonts",
  );
  return data.fonts;
}

export async function renderImage(payload: {
  image_id: string;
  font_family?: string | null;
  target_language?: string | null;
  source_language?: string | null;
  writing_mode?: string;
  text_direction?: string;
  placement_strategy?: string;
  merge_bubble_regions?: boolean;
  min_font_size: number;
  max_font_size: number;
  font_size: number | null;
  line_spacing: number;
  align: string;
  valign: string;
  padding: number;
  text_color: string;
  use_removed_image: boolean;
}) {
  const { data } = await client.post<RenderResponse>("/api/v1/render", payload);
  return data;
}

export async function runPipeline(payload: {
  image_id: string;
  source_lang: string;
  target_lang: string;
  provider: string;
  preprocess_options?: Record<string, unknown>;
  [key: string]: unknown;
}) {
  const { data } = await client.post<PipelineResponse>(
    "/api/v1/process",
    payload,
  );
  return data;
}

export async function rerunPipelineStage(
  imageId: string,
  stage: string,
  payload: Record<string, unknown>,
) {
  const { data } = await client.post<PipelineResponse>(
    "/api/v1/process/stage",
    {
      ...payload,
      image_id: imageId,
      stage,
    },
  );
  return data;
}
