// 卡片设置浮层：智能贴靠卡片外侧（零暗色全屏遮罩，实时预览卡片变化）+ 统一分区化样式 + 磁贴尺寸与主题化预览
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Settings, X } from "lucide-react";
import type { SchemaField } from "../shared/types";
import type { CardInstance, OrganizerTileSize } from "../shared/types";
import { SchemaForm } from "../shared/schemaForm";
import {
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import { useDesktopOutsideDismiss } from "../shared/useDesktopOutsideDismiss";
import { TileSizeEditor } from "./TileSizeEditor";
import { ModalPortal } from "./ModalPortal";

export interface PopoverRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface Props {
  card: CardInstance;
  /** 插件声明的配置 schema；为空则不渲染配置区 */
  schema?: Record<string, SchemaField>;
  /** 是否渲染磁贴尺寸编辑与预览（仅磁贴类卡片） */
  withTileSize?: boolean;
  /** 卡片专属扩展设置区（如桌面快捷整理的布局、视图与快捷操作） */
  extraContent?: ReactNode;
  /** 可选锚点矩形（未传时自动定位当前卡片 DOM 边界，停靠在卡片外侧避免遮挡） */
  anchorRect?: PopoverRectLike | null;
  onClose: () => void;
  onChange: (patch: Pick<CardInstance, "pluginConfig" | "tileSize">) => void;
}

/** 修改后的落盘防抖间隔，避免拖动滑杆时高频写盘 */
const PATCH_DEBOUNCE_MS = 150;
/** 磁贴流样例缩放比例 */
const FLOW_PREVIEW_SCALE = 0.72;
/** 方格墙样例缩放比例 */
const GRID_PREVIEW_SCALE = 0.64;
/** 预览区可用内宽，尺寸过大时用于等比收窄 */
const PREVIEW_INNER_WIDTH = 272;
/** 设置浮层默认宽度与视口安全边距 */
const PANEL_WIDTH = 348;
const VIEWPORT_MARGIN = 14;
const CARD_GAP = 12;

export interface PopoverPlacement {
  left: number;
  top: number;
  side: "right" | "left" | "center";
  transformOrigin: string;
}

/**
 * 纯函数计算卡片设置浮层坐标：
 * 1. 优先停靠在目标卡片右侧外沿（调整尺寸/视图时不遮挡卡片本身）
 * 2. 右侧放不下则翻转停靠在卡片左侧
 * 3. 左右都不足（如窄屏抽屉或超宽卡片）或无有效卡片矩形时安全居中于视口内
 */
export function computeCardSettingsPlacement(
  cardRect: PopoverRectLike | null,
  panelSize: { width: number; height: number },
  viewport: { width: number; height: number },
): PopoverPlacement {
  const vpW = Math.max(viewport.width, 320);
  const vpH = Math.max(viewport.height, 240);
  const w = Math.min(panelSize.width || PANEL_WIDTH, Math.max(260, vpW - VIEWPORT_MARGIN * 2));
  const h = Math.min(panelSize.height || 420, Math.max(200, vpH - VIEWPORT_MARGIN * 2));

  const clampY = (rawTop: number) =>
    Math.round(
      Math.max(VIEWPORT_MARGIN, Math.min(vpH - h - VIEWPORT_MARGIN, rawTop)),
    );
  const clampX = (rawLeft: number) =>
    Math.round(
      Math.max(VIEWPORT_MARGIN, Math.min(vpW - w - VIEWPORT_MARGIN, rawLeft)),
    );

  const hasValidRect =
    cardRect !== null &&
    Number.isFinite(cardRect.width) &&
    Number.isFinite(cardRect.height) &&
    cardRect.width > 0 &&
    cardRect.height > 0;

  if (hasValidRect && vpW >= 620) {
    // 1. 优先卡片右侧外侧停靠
    if (cardRect.right + CARD_GAP + w <= vpW - VIEWPORT_MARGIN) {
      return {
        left: Math.round(cardRect.right + CARD_GAP),
        top: clampY(cardRect.top),
        side: "right",
        transformOrigin: "left top",
      };
    }
    // 2. 右侧空间不足则尝试卡片左侧外侧停靠
    if (cardRect.left - CARD_GAP - w >= VIEWPORT_MARGIN) {
      return {
        left: Math.round(cardRect.left - CARD_GAP - w),
        top: clampY(cardRect.top),
        side: "left",
        transformOrigin: "right top",
      };
    }
    // 3. 左右皆不足时，贴近卡片顶部偏下居中，避免远离操作点
    return {
      left: clampX(cardRect.left + (cardRect.width - w) / 2),
      top: clampY(cardRect.top + 44),
      side: "center",
      transformOrigin: "top center",
    };
  }

  return {
    left: clampX((vpW - w) / 2),
    top: clampY((vpH - h) / 2),
    side: "center",
    transformOrigin: "center center",
  };
}

/**
 * 卡片统一设置浮层：智能停靠卡片外侧 + 配置表单 + 扩展设置 + 磁贴尺寸与主题化实时预览
 */
export function CardSettingsModal({
  card,
  schema,
  withTileSize = false,
  extraContent,
  anchorRect = null,
  onClose,
  onChange,
}: Props) {
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>(
    card.pluginConfig ?? {},
  );
  const [tileSizeDraft, setTileSizeDraft] = useState<OrganizerTileSize>(
    clampOrganizerTileSize(card.tileSize),
  );
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const latestCardRef = useRef(card);
  latestCardRef.current = card;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pendingRef = useRef<Pick<
    CardInstance,
    "pluginConfig" | "tileSize"
  > | null>(null);
  const timerRef = useRef<number | null>(null);

  const hasSchema = Boolean(schema && Object.keys(schema).length > 0);

  useEffect(() => {
    setConfigDraft(card.pluginConfig ?? {});
  }, [card.pluginConfig]);

  useEffect(() => {
    setTileSizeDraft(clampOrganizerTileSize(card.tileSize));
  }, [card.tileSize]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) {
      onChangeRef.current(pending);
    }
  }, []);

  const queuePatch = (next: Pick<CardInstance, "pluginConfig" | "tileSize">) => {
    pendingRef.current = next;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(flush, PATCH_DEBOUNCE_MS);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleClose = useCallback(() => {
    flush();
    onCloseRef.current();
  }, [flush]);

  // 点击浮层外部、穿透桌面空白区、窗口失焦或按 Esc 自动落盘并关闭，保持通透无全屏暗遮罩
  useDesktopOutsideDismiss({
    active: true,
    containerRef: panelRef,
    onDismiss: handleClose,
    closeOnEscape: true,
  });

  const updatePlacement = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    const vpW = window.innerWidth || 1280;
    const vpH = window.innerHeight || 720;
    const panelBox = panelRef.current?.getBoundingClientRect();
    const panelW = panelBox && panelBox.width > 0 ? panelBox.width : PANEL_WIDTH;
    const panelH = panelBox && panelBox.height > 0 ? panelBox.height : 420;

    // 优先定位所属卡片整体边界，让浮层优雅贴靠在卡片外侧不遮挡预览
    let targetRect: PopoverRectLike | null = anchorRect;
    if (!targetRect && typeof document !== "undefined") {
      // 避免依赖 CSS.escape（jsdom 等无该 API 的环境也能工作）
      const cardEl = Array.from(
        document.querySelectorAll<HTMLElement>("[data-card-id]"),
      ).find((node) => node.dataset.cardId === card.id);
      if (cardEl) {
        const rect = cardEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          targetRect = rect;
        }
      }
    }

    setPlacement(
      computeCardSettingsPlacement(
        targetRect,
        { width: panelW, height: panelH },
        { width: vpW, height: vpH },
      ),
    );
  }, [anchorRect, card.id]);

  useLayoutEffect(() => {
    updatePlacement();
    window.addEventListener("resize", updatePlacement);
    const panelEl = panelRef.current;
    let observer: ResizeObserver | null = null;
    if (panelEl && typeof ResizeObserver !== "undefined") {
      // 浮层内部展开子区（如切换 3D 轮播/自由分区）时同步重算坐标，防止贴近底边时溢出视口
      observer = new ResizeObserver(() => {
        updatePlacement();
      });
      observer.observe(panelEl);
    }
    return () => {
      window.removeEventListener("resize", updatePlacement);
      observer?.disconnect();
    };
  }, [updatePlacement]);

  const buildPatch = (
    nextConfig: Record<string, unknown>,
    nextTile: OrganizerTileSize,
  ): Pick<CardInstance, "pluginConfig" | "tileSize"> => {
    const latestCard = latestCardRef.current;
    // 仅将 schema 管理的字段覆盖到最新 pluginConfig，避免覆盖 extraContent 刚写入的布局/视图配置
    let mergedConfig = latestCard.pluginConfig;
    if (hasSchema && schema) {
      mergedConfig = { ...(latestCard.pluginConfig ?? {}) };
      for (const key of Object.keys(schema)) {
        if (key in nextConfig) {
          mergedConfig[key] = nextConfig[key];
        }
      }
    }
    return {
      pluginConfig: mergedConfig,
      tileSize: withTileSize ? clampOrganizerTileSize(nextTile) : latestCard.tileSize,
    };
  };

  const handleConfigChange = (next: Record<string, unknown>) => {
    setConfigDraft(next);
    queuePatch(buildPatch(next, tileSizeDraft));
  };

  const handleTileSizeChange = (next: OrganizerTileSize) => {
    setTileSizeDraft(next);
    queuePatch(buildPatch(configDraft, next));
  };

  const flow = resolveFlowTileMetrics(tileSizeDraft.flow);
  const grid = resolveGridTileMetrics(tileSizeDraft.grid);
  const flowPreviewWidth = flow.minWidth * FLOW_PREVIEW_SCALE;
  const gridPreviewWidth = grid.minWidth * GRID_PREVIEW_SCALE;
  const previewFit = Math.min(
    1,
    PREVIEW_INNER_WIDTH / (flowPreviewWidth + gridPreviewWidth + 16),
  );

  const panelStyle: CSSProperties = placement
    ? {
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        transformOrigin: placement.transformOrigin,
      }
    : {
        left: "50%",
        top: "50%",
        transform: "translate(-50%, -50%)",
      };

  return (
    <ModalPortal>
      <div
        ref={panelRef}
        role="dialog"
        aria-label={`${card.title} · 设置`}
        data-hit-region="modal"
        data-testid="card-settings-modal"
        data-placement={placement?.side ?? "center"}
        style={panelStyle}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="td-settings-popover td-modal-surface fixed z-[82] w-[348px] max-w-[calc(100vw-24px)] max-h-[min(84vh,640px)] flex flex-col overflow-hidden rounded-2xl text-[var(--td-text-primary)]"
      >
        {/* 顶部固定页眉：图标徽标 + 卡片名 + 实时生效提示 + 关闭按钮 */}
        <header className="flex items-center justify-between gap-2.5 px-4 py-3 border-b td-border-subtle shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="td-settings-accent-badge w-7 h-7 rounded-xl flex items-center justify-center shrink-0">
              <Settings size={14} strokeWidth={2.1} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[0.8125rem] font-semibold leading-tight truncate">
                {card.title} · 设置
              </h3>
              <p className="text-[0.625rem] text-[var(--td-text-muted)] leading-tight mt-0.5">
                修改即时生效，点击外部自动保存
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭设置"
            title="关闭设置 (Esc)"
            onClick={handleClose}
            className="w-7 h-7 rounded-xl flex items-center justify-center text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] hover:td-surface-hover transition-colors shrink-0 cursor-pointer"
          >
            <X size={15} strokeWidth={2} />
          </button>
        </header>

        {/* 分区化可滚动内容体 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-2.5">
          {hasSchema && schema && (
            <div className="td-settings-section rounded-xl p-3">
              <SchemaForm
                schema={schema}
                value={configDraft}
                onChange={handleConfigChange}
              />
            </div>
          )}

          {extraContent}

          {withTileSize && (
            <>
              <div className="td-settings-section rounded-xl p-3">
                <TileSizeEditor
                  value={tileSizeDraft}
                  onChange={handleTileSizeChange}
                />
              </div>

              <div className="td-settings-section rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[0.6875rem] font-semibold text-[var(--td-text-primary)]">
                    尺寸预览
                  </span>
                  <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
                    按真实比例缩放示意
                  </span>
                </div>
                <div className="td-settings-preview-stage rounded-xl px-3 py-3 flex items-end justify-center gap-4">
                  <div className="flex flex-col items-center gap-1.5">
                    <div
                      data-testid="tile-size-preview-flow"
                      style={
                        {
                          "--tile-rgb": "var(--td-accent-rgb, 37 99 235)",
                          width: Math.round(flowPreviewWidth * previewFit),
                          height: Math.round(flow.height * FLOW_PREVIEW_SCALE * previewFit),
                        } as CSSProperties
                      }
                      className="td-metro-tile flex items-center gap-1.5 px-2 pointer-events-none"
                    >
                      <span className="td-settings-accent-badge h-[18px] w-[18px] shrink-0 rounded-md" />
                      <span className="truncate text-[0.5625rem] font-semibold text-[var(--td-text-primary)]">
                        示例磁贴
                      </span>
                    </div>
                    <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
                      磁贴流
                    </span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <div
                      data-testid="tile-size-preview-grid"
                      style={
                        {
                          "--tile-rgb": "var(--td-accent-rgb, 37 99 235)",
                          width: Math.round(gridPreviewWidth * previewFit),
                          height: Math.round(grid.height * GRID_PREVIEW_SCALE * previewFit),
                        } as CSSProperties
                      }
                      className="td-metro-tile flex flex-col justify-between p-1.5 pointer-events-none"
                    >
                      <span className="td-settings-accent-badge h-[18px] w-[18px] rounded-md" />
                      <span className="truncate text-[0.53125rem] font-semibold text-[var(--td-text-primary)]">
                        示例方格
                      </span>
                    </div>
                    <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
                      方格墙
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}
