import { useEffect, useRef, useState } from "react";
import { ImagePlus, Trash2, X } from "lucide-react";
import { loadOrganizerWallpaper, saveOrganizerWallpaper } from "../shared/ipc";
import stars from "../assets/organizer/stars.webp";
import meadow from "../assets/organizer/meadow.webp";
import ocean from "../assets/organizer/ocean.webp";
import { isOrbitScene, ORBIT_SCENES } from "../shared/organizerLayout";
import type { AreaWallpaper, OrganizerArea } from "../shared/organizerLayout";

// 只保留适合卡片的静态缩略图，不在卡片、快照和事件里传递原图。
async function thumbnail(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("请选择 JPG、PNG 或 WebP 图片");
  }
  if (file.size > 16 * 1024 * 1024) throw new Error("请选择 16 MB 以内的图片");
  const image = await createImageBitmap(file);
  try {
    const surface = document.createElement("canvas");
    const context = surface.getContext("2d");
    if (!context) throw new Error("无法处理图片");
    for (const limit of [960, 640, 384]) {
      const ratio = Math.min(1, limit / Math.max(image.width, image.height));
      surface.width = Math.max(1, Math.round(image.width * ratio));
      surface.height = Math.max(1, Math.round(image.height * ratio));
      context.drawImage(image, 0, 0, surface.width, surface.height);
      const url = surface.toDataURL("image/webp", 0.82);
      if (url.startsWith("data:image/webp;base64,") && url.length < 340000)
        return url;
    }
    throw new Error("图片过大，请换一张尺寸较小的图片");
  } finally {
    image.close();
  }
}

const scenes = { stars, meadow, ocean };

function useWallpaper(id?: string) {
  const [loaded, setLoaded] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!id || isOrbitScene(id)) return;
    let active = true;
    void loadOrganizerWallpaper(id).then(
      (url) => {
        if (active) setLoaded({ id, url });
      },
      () => {
        if (active) setLoaded({ id, url: "" });
      },
    );
    return () => {
      active = false;
    };
  }, [id]);
  if (id && isOrbitScene(id)) return scenes[id];
  return loaded && loaded.id === id ? loaded.url : undefined;
}

export function OrbitBackground({ wallpaper }: { wallpaper: AreaWallpaper }) {
  const url = useWallpaper(wallpaper.id);
  if (!url) return null;
  return (
    <div
      className="organizer-wall orbit-background absolute inset-0 pointer-events-none overflow-hidden"
      aria-hidden="true"
      style={{ opacity: wallpaper.opacity / 100 }}
    >
      <img
        alt=""
        draggable={false}
        src={url}
        className="w-full h-full object-cover"
      />
    </div>
  );
}

export function AreaBackground({ wallpaper }: { wallpaper: AreaWallpaper }) {
  const url = useWallpaper(wallpaper.id);
  return url ? (
    <img
      alt=""
      draggable={false}
      src={url}
      className="organizer-wall absolute inset-0 w-full h-full object-cover pointer-events-none"
      style={{ opacity: wallpaper.opacity / 100 }}
    />
  ) : null;
}

export function WallpaperEditor({
  area,
  background,
  onApply,
  onClose,
}: {
  area?: OrganizerArea;
  background?: AreaWallpaper;
  onApply: (wallpaper?: AreaWallpaper) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const initial = area ? area.wallpaper : background;
  const [selected, setSelected] = useState(initial?.id);
  const saved = useWallpaper(selected);
  const [picked, setPicked] = useState<string>();
  const [opacity, setOpacity] = useState(initial?.opacity ?? (area ? 40 : 85));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = picked ?? saved;
  async function choose(file: File) {
    setBusy(true);
    setError("");
    try {
      setPicked(await thumbnail(file));
      setSelected(undefined);
    } catch (err) {
      setError(
        err instanceof Error && err.name === "Error"
          ? err.message
          : "图片无法读取，请重新选择",
      );
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!url || busy) return;
    setBusy(true);
    try {
      const id = picked
        ? await saveOrganizerWallpaper(picked.split(",")[1])
        : selected;
      if (id) onApply({ id, opacity });
    } catch {
      setError("保存失败，请检查本地数据目录是否可写");
      setBusy(false);
    }
  }
  return (
    <div
      role="dialog"
      data-hit-region="modal"
      aria-label={area ? "设置分区壁纸" : "设置 3D 整卡背景"}
      className="organizer-wall-editor absolute inset-0 rounded-xl p-2 flex flex-col gap-2 text-[0.6875rem] overflow-y-auto"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex items-center justify-between gap-1">
        <strong className="truncate">
          {area ? "分区壁纸 · " + area.name : "桌面快捷整理 · 3D 整卡背景"}
        </strong>
        <button type="button" title="取消" disabled={busy} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {!area && (
        <div
          className="grid grid-cols-3 gap-2 shrink-0"
          role="group"
          aria-label="预设背景"
        >
          {Object.entries(ORBIT_SCENES).map(([id, name]) => (
            <button
              key={id}
              type="button"
              aria-pressed={selected === id}
              disabled={busy}
              className="orbit-scene relative rounded-lg overflow-hidden"
              onClick={() => {
                setSelected(id);
                setPicked(undefined);
                setError("");
              }}
            >
              <img
                src={scenes[id as keyof typeof scenes]}
                alt=""
                className="w-full h-full object-cover"
              />
              <span className="absolute bottom-0 inset-x-0 py-1 font-medium text-white">
                {name}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="td-surface-item relative flex-1 min-h-[64px] rounded-lg overflow-hidden flex items-center justify-center">
        {url && (
          <img
            alt=""
            src={url}
            className="absolute inset-0 w-full h-full object-cover"
            style={{ opacity: opacity / 100 }}
          />
        )}
        <input
          hidden
          type="file"
          accept="image/jpeg,image/png,image/webp"
          ref={input}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void choose(file);
          }}
        />
        <button
          autoFocus
          type="button"
          className="relative td-surface-tab rounded-lg inline-flex gap-1 items-center px-2 py-1"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <ImagePlus size={14} />
          {!area ? "自选图片" : url ? "更换图片" : "选择图片"}
        </button>
      </div>
      {(error || url === "") && (
        <div role="alert" className="text-[var(--td-danger)]">
          {error || "壁纸缺失，请重新选择"}
        </div>
      )}
      <label className="flex items-center gap-2">
        不透明度
        <input
          type="range"
          min="0"
          max="100"
          aria-label="壁纸不透明度"
          value={opacity}
          className="flex-1 min-w-0"
          disabled={!url || busy}
          onChange={(e) => setOpacity(Number(e.target.value))}
        />
        <span className="font-mono w-8 text-right">{opacity}%</span>
      </label>
      <div className="flex items-center gap-2">
        {initial && (
          <button
            type="button"
            className="flex gap-1 items-center"
            disabled={busy}
            onClick={() => onApply(undefined)}
          >
            <Trash2 size={12} />
            {area ? "移除壁纸" : "清除背景"}
          </button>
        )}
        <button
          type="button"
          className="td-surface-tab ml-auto px-2 py-1 rounded-lg"
          disabled={busy}
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          data-active="true"
          className="td-surface-tab px-3 py-1 rounded-lg disabled:opacity-50"
          disabled={!url || busy}
          onClick={() => void apply()}
        >
          {busy ? "处理中" : "应用"}
        </button>
      </div>
    </div>
  );
}
