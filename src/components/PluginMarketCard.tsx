// 插件市场与已安装页共用的统一卡片壳（方案 A：先标题身份 → 简介/权限/标签 → 铺满预览图 → 底部操作）
import type { ReactNode } from "react";
import { BusBadge } from "./BusBadge";
import { PluginCardCover } from "./PluginCardCover";
import { PluginIcon } from "./PluginIcon";
import {
  capabilityLabel,
  type ImageCandidateGroup,
} from "../shared/pluginMarketMeta";

export interface PluginCardTag {
  id: string;
  label: string;
}

export interface PluginMarketCardProps {
  /** 用于 testid 标识 */
  testId?: string;
  titleTestId?: string;
  title: string;
  subtitle?: string;
  version?: string;
  description: string;
  iconName: string;
  iconUrls: string[];
  /** 截图候选组（为空时彻底隐藏图片区，绝不拿 icon 充当封面图） */
  screenshots: ImageCandidateGroup[];
  capabilities: string[];
  hasBusContract?: boolean;
  tags?: PluginCardTag[];
  /** 标题行附加状态徽标（如「需要 >=2.0」「已下架」「可更新」） */
  badges?: ReactNode;
  /** 简介与标签下方的补充元信息行（如已安装卡片的权限标签） */
  metaRow?: ReactNode;
  /** 底部左侧简短元信息（如作者或权限数量） */
  footerMeta?: ReactNode;
  /** 底部操作区（按钮 / 开关 / 进度条），点击会自动阻止冒泡到卡片详情 */
  actions: ReactNode;
  /** 点击头部或预览图打开详情弹窗 */
  onOpenDetail: () => void;
  /** 可选：点击标签直接筛选 */
  onSelectTag?: (tagId: string) => void;
}

export function PluginMarketCard({
  testId,
  titleTestId,
  title,
  subtitle,
  version,
  description,
  iconName,
  iconUrls,
  screenshots,
  capabilities,
  hasBusContract = false,
  tags = [],
  badges,
  metaRow,
  footerMeta,
  actions,
  onOpenDetail,
  onSelectTag,
}: PluginMarketCardProps) {
  const visibleTags = tags.slice(0, 3);
  const overflowCount = Math.max(0, tags.length - visibleTags.length);

  return (
    <article
      data-testid={testId}
      className="mb-3.5 flex w-full break-inside-avoid flex-col gap-2.5 rounded-2xl border p-3.5 transition-colors"
      style={{
        borderColor: "var(--td-card-border)",
        background: "rgba(var(--td-card-rgb) / 0.58)",
      }}
    >
      {/* 1. 头部：方形小图标 + 标题 + 版本与能力徽标 */}
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={onOpenDetail}
          className="shrink-0 cursor-pointer focus:outline-none"
          tabIndex={-1}
          aria-hidden
        >
          <PluginIcon
            name={iconName}
            urls={iconUrls}
            fallbackText={title}
            size={36}
          />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid={titleTestId}
              aria-label={`查看 ${title} 详情`}
              onClick={onOpenDetail}
              className="cursor-pointer truncate text-left text-[0.84375rem] font-semibold hover:underline"
              style={{ color: "var(--td-text-primary)" }}
            >
              {title}
            </button>
            {hasBusContract && <BusBadge size="md" />}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            {version && (
              <span
                className="font-mono text-[0.625rem]"
                style={{ color: "var(--td-text-secondary)" }}
              >
                v{version}
              </span>
            )}
            {capabilities.map((cap) => (
              <span
                key={cap}
                className="rounded px-1.5 py-0.5 text-[0.625rem]"
                style={{
                  background: "var(--td-item-bg)",
                  color: "var(--td-text-secondary)",
                }}
              >
                {capabilityLabel(cap)}
              </span>
            ))}
            {badges}
          </div>
        </div>
      </div>

      {/* 2. 简介、权限与标签 */}
      <p
        className="line-clamp-2 text-[0.71875rem] leading-relaxed"
        style={{ color: "var(--td-text-secondary)" }}
      >
        {description || subtitle || "暂无简介，点击查看详情。"}
      </p>

      {metaRow}

      {visibleTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {visibleTags.map((tag) =>
            onSelectTag ? (
              <button
                key={tag.id}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectTag(tag.id);
                }}
                className="cursor-pointer rounded-full border px-2 py-0.5 text-[0.625rem] transition-colors"
                style={{
                  borderColor: "var(--td-card-border)",
                  color: "var(--td-text-secondary)",
                }}
              >
                {tag.label}
              </button>
            ) : (
              <span
                key={tag.id}
                className="rounded-full border px-2 py-0.5 text-[0.625rem]"
                style={{
                  borderColor: "var(--td-card-border)",
                  color: "var(--td-text-secondary)",
                }}
              >
                {tag.label}
              </span>
            ),
          )}
          {overflowCount > 0 && (
            <span
              className="rounded-full px-1 text-[0.625rem]"
              style={{ color: "var(--td-text-muted)" }}
            >
              +{overflowCount}
            </span>
          )}
        </div>
      )}

      {/* 3. 铺满预览图区（无截图时内部直接返回 null，不占任何高度） */}
      {screenshots.length > 0 && (
        <div
          role="button"
          tabIndex={0}
          onClick={onOpenDetail}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenDetail();
            }
          }}
          className="cursor-pointer focus:outline-none"
          aria-label={`预览 ${title} 截图详情`}
        >
          <PluginCardCover groups={screenshots} title={title} mode="cover" />
        </div>
      )}

      {/* 4. 底部操作栏 */}
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex items-center justify-between gap-2 border-t pt-2.5"
        style={{ borderColor: "var(--td-card-border)" }}
      >
        <div
          className="min-w-0 truncate text-[0.625rem]"
          style={{ color: "var(--td-text-muted)" }}
        >
          {footerMeta}
        </div>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </div>
    </article>
  );
}
