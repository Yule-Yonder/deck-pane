// 插件包内静态资源（icon / 截图）的取址规则
//
// 我们不自建图床：索引里存的是**包内相对路径**，客户端按「本地 tdplugin://（已安装）→ CDN → 镜像」取。
// 主源 jsDelivr，失败回退 npmmirror 的文件服务，再失败由 UI 用令牌底色占位。
import { convertFileSrc } from "@tauri-apps/api/core";

const RASTER_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

/** 判断相对路径是否为允许的位图资源路径（`icon.png` 或 `screenshots/<file>`） */
export function isSafeRasterAssetPath(input: string): string | null {
  const safe = sanitizeAssetPath(input);
  if (!safe) return null;
  if (safe === "icon.png") return safe;
  const parts = safe.split("/");
  if (parts.length !== 2 || parts[0] !== "screenshots") return null;
  const file = parts[1];
  if (!file || file.startsWith(".") || !RASTER_EXT_RE.test(file)) return null;
  return safe;
}

/** 包内路径清洗：只允许相对路径，拒绝绝对路径与穿越 */
export function sanitizeAssetPath(input: string): string | null {
  const trimmed = input.trim().replace(/^\/+/, "");
  if (!trimmed) return null;
  if (trimmed.includes("..") || trimmed.includes("\\")) return null;
  if (/^[a-z]+:/i.test(trimmed)) return null;
  return trimmed;
}

/** 生成本地已安装插件只读协议 URL（`tdplugin://`） */
export function localPluginAssetUrl(
  pluginId: string,
  path: string,
): string | null {
  const safeId = pluginId.trim();
  const safePath = isSafeRasterAssetPath(path);
  if (!safeId || !safePath) return null;
  if (
    safeId.includes("/") ||
    safeId.includes("\\") ||
    safeId.includes("..") ||
    safeId.includes(":")
  ) {
    return null;
  }
  const encodedPath = `${encodeURIComponent(safeId)}/${safePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
  try {
    return convertFileSrc(encodedPath, "tdplugin");
  } catch {
    return null;
  }
}

/** 依次尝试的候选地址；顺序即优先级 */
export function pluginAssetUrls(
  name: string,
  version: string,
  path: string,
): string[] {
  const safe = sanitizeAssetPath(path);
  if (!safe || !name || !version) return [];
  return [
    `https://cdn.jsdelivr.net/npm/${name}@${version}/${safe}`,
    `https://registry.npmmirror.com/${name}/${version}/files/${safe}`,
  ];
}

/** 构建单张资源的完整候选列表（本地优先，其次 CDN 与镜像） */
export function buildAssetCandidates(options: {
  pluginId?: string | null;
  localPath?: string | null;
  packageName?: string | null;
  version?: string | null;
  remotePath?: string | null;
}): string[] {
  const urls: string[] = [];
  if (options.pluginId && options.localPath) {
    const local = localPluginAssetUrl(options.pluginId, options.localPath);
    if (local) urls.push(local);
  }
  if (options.packageName && options.version && options.remotePath) {
    for (const remote of pluginAssetUrls(
      options.packageName,
      options.version,
      options.remotePath,
    )) {
      if (!urls.includes(remote)) urls.push(remote);
    }
  }
  return urls;
}

/** 校验外链 URL：仅放行 http / https，拒绝 javascript: 等危险协议 */
export function isSafeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** 内置插件云端视觉资产候选地址：GitHub Pages 主源 → jsDelivr 回退 */
export function builtinCloudAssetUrls(relativePath: string): string[] {
  const safe = sanitizeAssetPath(relativePath);
  if (!safe) return [];
  return [
    `https://lylyuanliang.github.io/deck-pane-plugins/${safe}`,
    `https://cdn.jsdelivr.net/gh/lylyuanliang/deck-pane-plugins@main/${safe}`,
  ];
}

/** 便于测试与文档引用：默认主源 */
export function primaryAssetUrl(
  name: string,
  version: string,
  path: string,
): string | null {
  return pluginAssetUrls(name, version, path)[0] ?? null;
}
