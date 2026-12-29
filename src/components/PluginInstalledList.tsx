// 已安装插件卡片网格（设置窗「插件管理 → 已安装」）
//
// 图片与说明遵循「本地 tdplugin:// / plugin_local_detail 优先 → 市场索引缓存静默回退 → 占位兜底」。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CORE_CARD_TEMPLATES } from "../shared/cardTemplates";
import {
  pluginLocalDetail,
  pluginMarketDetail,
  pluginMarketIndex,
  type LoadedPlugin,
  type MarketIndexPayload,
  type MarketPlugin,
} from "../shared/ipc";
import { pluginHasBusContract } from "../shared/cardBus";
import { compareVersions } from "../shared/version";
import {
  buildTagLabelMap,
  displayMarketVersion,
  formatContributes,
  formatPublishedDate,
  inferLoadedCapabilities,
  inferLoadedContributes,
  installedIconCandidates,
  installedScreenshotGroups,
  localizedText,
} from "../shared/pluginMarketMeta";
import { PluginMarketCard } from "./PluginMarketCard";
import {
  PluginMarketDetailModal,
  type DetailEntryState,
} from "./PluginMarketDetailModal";

/**
 * 插件是否落在用户数据目录（市场安装的位置，可以删除）。
 *
 * 判据来自宿主扫描时打的 `source` 标记：
 * `builtin` = 随应用安装目录分发；`dev` = 本地调试目录只读加载。
 */
function isUserInstalled(plugin: LoadedPlugin): boolean {
  return plugin.source !== "builtin" && plugin.source !== "dev";
}

export interface PluginInstalledListProps {
  plugins: LoadedPlugin[];
  enabledPlugins: string[];
  onToggle: (pluginId: string) => void;
  onUninstall: (pluginId: string, name: string) => void;
}

export function PluginInstalledList({
  plugins,
  enabledPlugins,
  onToggle,
  onUninstall,
}: PluginInstalledListProps) {
  // 「应用自带」（随应用分发的插件 + 宿主核心卡片）默认折叠，突出上方用户/市场扩展插件
  const [builtinExpanded, setBuiltinExpanded] = useState(false);
  const [marketPayload, setMarketPayload] = useState<MarketIndexPayload | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, DetailEntryState>>({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    // 仅读缓存作回退增强 source，失败静默忽略，确保「已安装」页离线秒开
    void pluginMarketIndex(false)
      .then((next) => {
        if (mountedRef.current && next?.index?.plugins) {
          setMarketPayload(next);
        }
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const marketByPluginId = useMemo(() => {
    const map = new Map<string, MarketPlugin>();
    for (const item of marketPayload?.index.plugins ?? []) {
      if (item.pluginId) {
        map.set(item.pluginId, item);
      }
    }
    return map;
  }, [marketPayload]);

  const tagLabelMap = useMemo(
    () => buildTagLabelMap(marketPayload?.index.tags),
    [marketPayload],
  );

  /** 本地 DETAIL.md 优先，缺失时再回退市场索引远端说明 */
  const loadDetail = useCallback(
    (plugin: LoadedPlugin, marketPlugin?: MarketPlugin) => {
      const id = plugin.manifest.id;
      if (details[id]) return;
      setDetails((prev) => ({ ...prev, [id]: { loading: true } }));

      void pluginLocalDetail(id)
        .then((markdown) => {
          if (!mountedRef.current) return;
          if (markdown) {
            setDetails((prev) => ({
              ...prev,
              [id]: { loading: false, markdown },
            }));
            return;
          }
          throw new Error("本地无说明文件");
        })
        .catch(() => {
          const remoteVersion = marketPlugin
            ? displayMarketVersion(marketPlugin)
            : "";
          if (!marketPlugin || !remoteVersion) {
            if (!mountedRef.current) return;
            setDetails((prev) => ({
              ...prev,
              [id]: { loading: false, error: "本地未提供 DETAIL.md" },
            }));
            return;
          }
          void pluginMarketDetail(marketPlugin.name, remoteVersion)
            .then((markdown) => {
              if (!mountedRef.current) return;
              setDetails((prev) => ({
                ...prev,
                [id]: { loading: false, markdown },
              }));
            })
            .catch((err: unknown) => {
              if (!mountedRef.current) return;
              const message =
                err && typeof err === "object" && "message" in err
                  ? String((err as { message: unknown }).message)
                  : "读取插件说明失败";
              setDetails((prev) => ({
                ...prev,
                [id]: { loading: false, error: message },
              }));
            });
        });
    },
    [details],
  );

  const openDetail = (plugin: LoadedPlugin) => {
    setSelectedId(plugin.manifest.id);
    loadDetail(plugin, marketByPluginId.get(plugin.manifest.id));
  };

  const renderCardActions = (plugin: LoadedPlugin, enabled: boolean) => {
    const uninstallable = isUserInstalled(plugin);
    return (
      <>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
          <span
            className="text-[0.6875rem]"
            style={{ color: "var(--td-text-secondary)" }}
          >
            {enabled ? "已启用" : "已禁用"}
          </span>
          <input
            type="checkbox"
            data-testid={`plugin-toggle-${plugin.manifest.id}`}
            checked={enabled}
            onChange={() => onToggle(plugin.manifest.id)}
            className="td-switch"
          />
        </label>
        {uninstallable ? (
          <button
            type="button"
            data-testid={`plugin-uninstall-${plugin.manifest.id}`}
            onClick={() => onUninstall(plugin.manifest.id, plugin.manifest.name)}
            className="shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 text-[0.6875rem]"
            style={{
              borderColor: "var(--td-card-border)",
              color: "var(--td-text-secondary)",
            }}
          >
            卸载
          </button>
        ) : (
          // 随应用分发或本地调试目录挂载的插件不能走 UI 卸载，避免覆盖回弹或误删源码
          <span
            data-testid={
              plugin.source === "dev"
                ? `plugin-dev-${plugin.manifest.id}`
                : `plugin-bundled-${plugin.manifest.id}`
            }
            title={
              plugin.source === "dev"
                ? `本地调试目录只读加载（${plugin.pluginDir}），仅支持禁用或热重载`
                : "随应用安装目录分发，只能禁用；彻底移除需关掉应用后删除该目录"
            }
            className="shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-[0.625rem]"
            style={{
              borderColor:
                plugin.source === "dev"
                  ? "var(--td-accent)"
                  : "var(--td-card-border)",
              color:
                plugin.source === "dev"
                  ? "var(--td-accent)"
                  : "var(--td-text-muted)",
            }}
          >
            {plugin.source === "dev" ? "本地调试" : "随应用分发"}
          </span>
        )}
      </>
    );
  };

  const builtinAssetsMap = marketPayload?.index.builtinAssets;

  const renderPluginCard = (plugin: LoadedPlugin) => {
    const enabled = enabledPlugins.includes(plugin.manifest.id);
    const market = marketByPluginId.get(plugin.manifest.id);
    const builtinAssets = builtinAssetsMap?.[plugin.manifest.id];
    const shots = installedScreenshotGroups(plugin, market, builtinAssets);
    const iconUrls = installedIconCandidates(plugin, market, builtinAssets);
    const caps = inferLoadedCapabilities(plugin);
    const latestMarketVersion = market ? displayMarketVersion(market) : "";
    const hasUpdate =
      Boolean(latestMarketVersion) &&
      (compareVersions(latestMarketVersion, plugin.manifest.version) ?? 0) > 0;
    const cardTags = (market?.tags ?? []).map((id) => ({
      id,
      label: tagLabelMap[id] ?? id,
    }));

    return (
      <PluginMarketCard
        key={plugin.manifest.id}
        testId={`plugin-row-${plugin.manifest.id}`}
        title={plugin.manifest.name}
        subtitle={plugin.manifest.id}
        version={plugin.manifest.version}
        description={
          market ? localizedText(market.description, "") : plugin.manifest.id
        }
        iconName={market?.name ?? plugin.manifest.id}
        iconUrls={iconUrls}
        screenshots={shots}
        capabilities={caps}
        hasBusContract={pluginHasBusContract(plugin)}
        tags={cardTags}
        metaRow={
          <div className="flex flex-wrap items-center gap-1">
            {plugin.manifest.permissions.length === 0 ? (
              <span
                className="rounded px-1.5 py-0.5 text-[0.625rem]"
                style={{
                  background: "var(--td-item-bg)",
                  color: "var(--td-text-muted)",
                }}
              >
                无权限
              </span>
            ) : (
              plugin.manifest.permissions.map((permission) => (
                <span
                  key={permission}
                  className="rounded px-1.5 py-0.5 font-mono text-[0.625rem]"
                  style={{
                    background: "var(--td-item-bg)",
                    color: "var(--td-warning)",
                  }}
                >
                  {permission}
                </span>
              ))
            )}
          </div>
        }
        badges={
          hasUpdate ? (
            <span
              className="rounded px-1.5 py-0.5 text-[0.625rem] font-medium"
              style={{
                background: "rgba(var(--td-accent-rgb) / 0.16)",
                color: "var(--td-accent)",
              }}
            >
              可更新 v{latestMarketVersion}
            </span>
          ) : undefined
        }
        footerMeta={
          plugin.manifest.permissions.length === 0
            ? "无特殊权限"
            : `${plugin.manifest.permissions.length} 项权限`
        }
        actions={renderCardActions(plugin, enabled)}
        onOpenDetail={() => openDetail(plugin)}
      />
    );
  };

  const externalPlugins = plugins.filter((plugin) => plugin.source !== "builtin");
  const builtinPlugins = plugins.filter((plugin) => plugin.source === "builtin");
  const coreCards = CORE_CARD_TEMPLATES.filter((tpl) => !tpl.deprecated);
  const builtinTotal = builtinPlugins.length + coreCards.length;

  const selectedPlugin = selectedId
    ? plugins.find((item) => item.manifest.id === selectedId) ?? null
    : null;
  const selectedMarket = selectedPlugin
    ? marketByPluginId.get(selectedPlugin.manifest.id)
    : undefined;
  const selectedBuiltinAssets = selectedPlugin
    ? builtinAssetsMap?.[selectedPlugin.manifest.id]
    : undefined;
  const selectedVersionEntry = selectedMarket?.versions?.find(
    (item) => item.version === displayMarketVersion(selectedMarket),
  );

  return (
    <div className="space-y-4">
      <section className="space-y-2.5" data-testid="plugin-group-external">
        <div className="flex items-center gap-2 px-1">
          <h3
            className="text-xs font-semibold"
            style={{ color: "var(--td-text-primary)" }}
          >
            扩展插件
          </h3>
          <span
            className="rounded-full px-1.5 py-0.5 font-mono text-[0.625rem]"
            style={{
              background: "var(--td-item-bg)",
              color: "var(--td-text-secondary)",
            }}
          >
            {externalPlugins.length}
          </span>
          <span
            className="text-[0.6875rem]"
            style={{ color: "var(--td-text-muted)" }}
          >
            来自插件市场或本地目录
          </span>
        </div>

        {externalPlugins.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed py-8 text-center text-[0.75rem]"
            style={{
              borderColor: "var(--td-card-border)",
              color: "var(--td-text-muted)",
            }}
          >
            还没有安装扩展插件：点上方「发现」从市场安装，或把插件目录放到{" "}
            <code style={{ color: "var(--td-text-secondary)" }}>
              &lt;安装目录&gt;\plugins
            </code>{" "}
            后点「热重载插件」
          </div>
        ) : (
          <div
            data-testid="plugin-installed-grid"
            className="columns-[260px] gap-x-3.5"
          >
            {externalPlugins.map(renderPluginCard)}
          </div>
        )}
      </section>

      <section className="space-y-2.5" data-testid="plugin-group-builtin">
        <button
          type="button"
          data-testid="plugin-group-builtin-toggle"
          aria-expanded={builtinExpanded}
          onClick={() => setBuiltinExpanded((prev) => !prev)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition"
          style={{
            borderColor: "var(--td-card-border)",
            background: "var(--td-item-bg)",
          }}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className={`inline-block text-[0.625rem] transition-transform ${
                builtinExpanded ? "rotate-90" : ""
              }`}
              style={{ color: "var(--td-text-secondary)" }}
            >
              ▸
            </span>
            <span
              className="shrink-0 text-xs font-semibold"
              style={{ color: "var(--td-text-primary)" }}
            >
              应用自带
            </span>
            <span
              className="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[0.625rem]"
              style={{
                borderColor: "var(--td-card-border)",
                color: "var(--td-text-secondary)",
              }}
            >
              {builtinTotal}
            </span>
            <span
              className="truncate text-[0.6875rem]"
              style={{ color: "var(--td-text-muted)" }}
            >
              基础卡片与预置扩展
            </span>
          </span>
          <span
            className="shrink-0 text-[0.6875rem]"
            style={{ color: "var(--td-text-muted)" }}
          >
            {builtinExpanded ? "收起" : "展开"}
          </span>
        </button>

        {builtinExpanded && (
          <div className="space-y-3">
            {builtinPlugins.length > 0 && (
              <div className="columns-[260px] gap-x-3.5">
                {builtinPlugins.map(renderPluginCard)}
              </div>
            )}

            <div
              data-testid="core-card-grid"
              className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5"
            >
              {coreCards.map((tpl) => (
                <div
                  key={tpl.kind}
                  data-testid={`core-card-row-${tpl.kind}`}
                  className="flex flex-col justify-between gap-2.5 rounded-2xl border p-3"
                  style={{
                    borderColor: "var(--td-card-border)",
                    background: "var(--td-item-bg)",
                  }}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-base leading-none"
                        style={{
                          background: "rgba(var(--td-card-rgb) / 0.72)",
                        }}
                      >
                        {tpl.icon}
                      </span>
                      <div className="min-w-0">
                        <div
                          className="truncate text-[0.8125rem] font-semibold"
                          style={{ color: "var(--td-text-primary)" }}
                        >
                          {tpl.title}
                        </div>
                        <div
                          className="truncate font-mono text-[0.625rem]"
                          style={{ color: "var(--td-text-muted)" }}
                        >
                          {tpl.kind}
                        </div>
                      </div>
                    </div>
                    <p
                      className="line-clamp-2 text-[0.6875rem] leading-relaxed"
                      style={{ color: "var(--td-text-secondary)" }}
                    >
                      {tpl.desc}
                    </p>
                  </div>

                  <div
                    className="flex items-center justify-between gap-2 border-t pt-2"
                    style={{ borderColor: "var(--td-card-border)" }}
                  >
                    <span
                      className="whitespace-nowrap text-[0.625rem]"
                      style={{ color: "var(--td-text-muted)" }}
                    >
                      始终启用
                    </span>
                    <span
                      className="shrink-0 whitespace-nowrap rounded-lg border px-2 py-0.5 text-[0.625rem]"
                      style={{
                        borderColor: "var(--td-card-border)",
                        color: "var(--td-text-muted)",
                      }}
                    >
                      基础卡片
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 已安装插件详情弹窗 */}
      {selectedPlugin && (
        <PluginMarketDetailModal
          title={selectedPlugin.manifest.name}
          subtitle={selectedPlugin.manifest.id}
          version={selectedPlugin.manifest.version}
          description={
            selectedMarket
              ? localizedText(selectedMarket.description, "")
              : undefined
          }
          iconName={selectedMarket?.name ?? selectedPlugin.manifest.id}
          iconUrls={installedIconCandidates(
            selectedPlugin,
            selectedMarket,
            selectedBuiltinAssets,
          )}
          screenshots={installedScreenshotGroups(
            selectedPlugin,
            selectedMarket,
            selectedBuiltinAssets,
          )}
          capabilities={inferLoadedCapabilities(selectedPlugin)}
          hasBusContract={pluginHasBusContract(selectedPlugin)}
          tags={(selectedMarket?.tags ?? []).map((id) => ({
            id,
            label: tagLabelMap[id] ?? id,
          }))}
          author={selectedPlugin.manifest.author ?? selectedMarket?.author}
          maintainer={selectedMarket?.maintainer}
          license={selectedMarket?.license}
          repository={selectedMarket?.repository}
          contributesSummary={formatContributes(
            selectedMarket?.contributes ??
              inferLoadedContributes(selectedPlugin),
          )}
          updatedAt={formatPublishedDate(selectedVersionEntry?.publishedAt)}
          hostRequires={
            selectedMarket?.hostRequires ??
            selectedPlugin.manifest.minAppVersion ??
            null
          }
          permissions={selectedPlugin.manifest.permissions}
          headerActions={renderCardActions(
            selectedPlugin,
            enabledPlugins.includes(selectedPlugin.manifest.id),
          )}
          detail={details[selectedPlugin.manifest.id]}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
