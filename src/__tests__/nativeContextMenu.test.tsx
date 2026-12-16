// Windows 原生右键菜单前端桥接、主题化右键菜单宿主与卡片条目右键联动测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { EntryRow } from "../components/EntryRow";
import { FolderMirrorCard } from "../components/FolderMirrorCard";
import * as ipc from "../shared/ipc";
import {
  closeDeckContextMenu,
  installNativeContextMenuGuard,
  isNativeContextMenuOpen,
  openNativeShellContextMenu,
  resolveCardItemLocalPath,
  splitEditableFileName,
  validateLocalFileName,
} from "../shared/nativeContextMenu";
import { renameOrganizerLayoutPath } from "../shared/organizerLayout";
import type { CardInstance, CardItem } from "../shared/types";

describe("nativeContextMenu helpers & guard", () => {
  afterEach(() => {
    cleanup();
    closeDeckContextMenu();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.nativeContextMenuOpen;
  });

  it("extracts local paths only for tool, folder, and file items", () => {
    const base = { id: "1", createdAt: "", updatedAt: "" };
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "tool",
        title: "Code",
        toolConfig: { path: " C:\\Tools\\Code.exe ", subtype: "exe" },
      }),
    ).toBe("C:\\Tools\\Code.exe");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "folder",
        title: "Work",
        targetPath: "D:\\Work",
      }),
    ).toBe("D:\\Work");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "file",
        title: "notes.txt",
        targetPath: "D:\\notes.txt",
      }),
    ).toBe("D:\\notes.txt");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "url",
        title: "Docs",
        url: "https://example.com",
      }),
    ).toBeNull();
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "vault",
        title: "Secret",
        vaultId: "v1",
      }),
    ).toBeNull();
  });

  it("blocks default browser menu on non-editable elements and allows text inputs", () => {
    const cleanup = installNativeContextMenuGuard();
    try {
      render(
        <div>
          <div data-testid="plain-box">卡片空白区</div>
          <input data-testid="text-input" type="text" defaultValue="abc" />
          <input data-testid="check-input" type="checkbox" />
          <textarea data-testid="note-area" defaultValue="hello" />
        </div>,
      );

      const plainEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("plain-box").dispatchEvent(plainEvent);
      expect(plainEvent.defaultPrevented).toBe(true);

      const checkboxEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("check-input").dispatchEvent(checkboxEvent);
      expect(checkboxEvent.defaultPrevented).toBe(true);

      const textEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("text-input").dispatchEvent(textEvent);
      expect(textEvent.defaultPrevented).toBe(false);

      const textareaEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("note-area").dispatchEvent(textareaEvent);
      expect(textareaEvent.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("tracks open state while native shell menu is active to prevent drawer auto-hide", async () => {
    let resolveMenu!: (val: { invoked: boolean }) => void;
    const spy = vi.spyOn(ipc, "showNativeContextMenu").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMenu = resolve;
        }),
    );

    expect(isNativeContextMenuOpen()).toBe(false);
    const pending = openNativeShellContextMenu("D:\\Projects", {
      extended: true,
    });
    expect(isNativeContextMenuOpen()).toBe(true);
    expect(spy).toHaveBeenCalledWith("D:\\Projects", true);

    resolveMenu({ invoked: true });
    const result = await pending;
    expect(result).toEqual({ invoked: true });
    expect(isNativeContextMenuOpen()).toBe(false);
  });

  it("opens themed context menu with hit-region=modal, executes native actions, and supports Shift+right-click bypass", async () => {
    const showSpy = vi
      .spyOn(ipc, "showNativeContextMenu")
      .mockResolvedValue({ invoked: true });
    const execSpy = vi
      .spyOn(ipc, "executeContextMenuAction")
      .mockResolvedValue({ invoked: true });
    const onExecuted = vi.fn();

    const exeItem: CardItem = {
      id: "item-exe",
      type: "tool",
      title: "VS Code",
      toolConfig: { path: "C:\\Tools\\Code.exe", subtype: "exe" },
      createdAt: "",
      updatedAt: "",
    };
    const fileItem: CardItem = {
      id: "item-file",
      type: "file",
      title: "notes.txt",
      targetPath: "D:\\Docs\\notes.txt",
      createdAt: "",
      updatedAt: "",
    };
    const mirrorCard: CardInstance = {
      id: "card-mirror",
      kind: "folder_mirror",
      title: "工作目录",
      mirrorFolderPath: "D:\\Workspace",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 0,
    };

    render(
      <div>
        <EntryRow
          item={exeItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
          onRemove={vi.fn()}
          onNativeContextMenuExecuted={onExecuted}
        />
        <EntryRow
          item={fileItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <FolderMirrorCard
          card={mirrorCard}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // 右键可执行程序：弹出主题化菜单并展示「以管理员身份运行」与顶部快捷按钮
    fireEvent.contextMenu(screen.getByText("VS Code"), {
      clientX: 120,
      clientY: 160,
    });
    const menu = await screen.findByTestId("deck-context-menu");
    expect(menu).toHaveAttribute("data-hit-region", "modal");
    expect(isNativeContextMenuOpen()).toBe(true);
    expect(screen.getByTestId("ctx-item-runAsAdmin")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-revealInExplorer")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-removeFromCard")).toBeInTheDocument();

    // 点击顶部快捷操作「复制路径」调用原生执行通道并提示反馈
    fireEvent.click(screen.getByTestId("ctx-quick-copyPath"));
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith("C:\\Tools\\Code.exe", "copyPath");
      expect(onExecuted).toHaveBeenCalledWith(exeItem);
      expect(screen.getByTestId("deck-context-menu-toast")).toHaveTextContent(
        "已复制文件地址",
      );
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
    expect(isNativeContextMenuOpen()).toBe(false);

    // 右键普通文件：不应显示「以管理员身份运行」，点击「显示更多系统选项」直通经典菜单
    fireEvent.contextMenu(screen.getByText("notes.txt"), {
      clientX: 80,
      clientY: 90,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    expect(screen.queryByTestId("ctx-item-runAsAdmin")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("ctx-item-moreOptions"));
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith("D:\\Docs\\notes.txt", true);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 右键文件夹镜像：展示「在终端中打开」，支持 Escape 取消关闭
    fireEvent.contextMenu(screen.getByText("D:\\Workspace"), {
      clientX: 200,
      clientY: 220,
    });
    expect(await screen.findByTestId("ctx-item-openTerminal")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // Shift + 右键直接绕过主题化菜单唤起完整系统 Shell 菜单
    fireEvent.contextMenu(screen.getByText("VS Code"), { shiftKey: true });
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith("C:\\Tools\\Code.exe", true);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
  });

  it("supports keyboard navigation and themed custom menu for URL entries", async () => {
    const showSpy = vi.spyOn(ipc, "showNativeContextMenu");
    const execSpy = vi
      .spyOn(ipc, "executeContextMenuAction")
      .mockResolvedValue({ invoked: true });
    const onLaunch = vi.fn();

    const urlItem: CardItem = {
      id: "item-url",
      type: "url",
      title: "GitHub",
      url: "https://github.com",
      createdAt: "",
      updatedAt: "",
    };
    const fileItem: CardItem = {
      id: "item-file",
      type: "file",
      title: "readme.md",
      targetPath: "D:\\readme.md",
      createdAt: "",
      updatedAt: "",
    };

    render(
      <div>
        <EntryRow
          item={urlItem}
          onLaunch={onLaunch}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <EntryRow
          item={fileItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // URL 条目弹出自定义主题菜单，方向键 + Enter 可执行首项「打开网页」
    fireEvent.contextMenu(screen.getByText("GitHub"), {
      clientX: 60,
      clientY: 80,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-open-url")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-copy-url")).toBeInTheDocument();
    expect(showSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(screen.getByTestId("ctx-item-open-url")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.keyDown(document, { key: "Enter" });
    await waitFor(() => {
      expect(onLaunch).toHaveBeenCalledWith(urlItem);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 键盘遍历本地文件菜单并点击遮罩关闭
    fireEvent.contextMenu(screen.getByText("readme.md"), {
      clientX: 100,
      clientY: 100,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(screen.getByTestId("ctx-quick-cut")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.keyDown(document, { key: "Enter" });
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith("D:\\readme.md", "cut");
    });

    // 再次打开后点击遮罩关闭
    fireEvent.contextMenu(screen.getByText("readme.md"), {
      clientX: 100,
      clientY: 100,
    });
    fireEvent.mouseDown(await screen.findByTestId("deck-context-menu-backdrop"));
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
  });

  it("supports inline rename (F2 / button), .lnk suffix preservation, and new common actions", async () => {
    const renameSpy = vi
      .spyOn(ipc, "renameLocalPath")
      .mockImplementation(async (oldPath, newName) => ({
        oldPath,
        newPath: oldPath.replace(/[^\\/]+$/, newName),
        newName,
      }));
    const execSpy = vi
      .spyOn(ipc, "executeContextMenuAction")
      .mockResolvedValue({ invoked: true });
    const onRenameLocalPath = vi.fn();
    const onUpdateCard = vi.fn();

    const lnkItem: CardItem = {
      id: "item-lnk",
      type: "tool",
      title: "微信",
      toolConfig: { path: "C:\\Users\\admin\\Desktop\\微信.lnk", subtype: "exe" },
      createdAt: "",
      updatedAt: "",
    };
    const mirrorCard: CardInstance = {
      id: "card-mirror-rename",
      kind: "folder_mirror",
      title: "笔记本性能修复",
      mirrorFolderPath: "C:\\Users\\admin\\Desktop\\笔记本性能修复",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 0,
    };

    render(
      <div>
        <EntryRow
          item={lnkItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
          onRenameLocalPath={onRenameLocalPath}
        />
        <FolderMirrorCard
          card={mirrorCard}
          layoutLocked={false}
          onUpdateCard={onUpdateCard}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // 1. 右键 .lnk 快捷方式：包含重命名、打开方式、复制名称、创建副本、压缩为 ZIP
    fireEvent.contextMenu(screen.getByText("微信"), { clientX: 100, clientY: 120 });
    expect(await screen.findByTestId("ctx-quick-rename")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-openWith")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-openTerminal")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-copyName")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-duplicate")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-compressZip")).toBeInTheDocument();

    // 按 F2 进入就地重命名，自动隐藏 .lnk 扩展名保护快捷方式
    fireEvent.keyDown(document, { key: "F2" });
    const input = (await screen.findByTestId(
      "deck-context-menu-rename-input",
    )) as HTMLInputElement;
    expect(input.value).toBe("微信");

    // 非法字符拦截不触发后端 IPC
    fireEvent.change(input, { target: { value: "坏:名字" } });
    fireEvent.submit(screen.getByTestId("deck-context-menu-rename-form"));
    expect(screen.getByTestId("deck-context-menu-rename-error")).toBeInTheDocument();
    expect(renameSpy).not.toHaveBeenCalled();

    // 提交合法新名称：自动保留 .lnk 后缀并同步回调 EntryRow
    fireEvent.change(input, { target: { value: "微信工作版" } });
    fireEvent.submit(screen.getByTestId("deck-context-menu-rename-form"));
    await waitFor(() => {
      expect(renameSpy).toHaveBeenCalledWith(
        "C:\\Users\\admin\\Desktop\\微信.lnk",
        "微信工作版.lnk",
      );
      expect(onRenameLocalPath).toHaveBeenCalledWith(
        lnkItem,
        "C:\\Users\\admin\\Desktop\\微信工作版.lnk",
        "微信工作版",
      );
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 2. 右键目录：有「在资源管理器中定位」无「打开方式...」，点击「创建副本」触发 duplicate
    fireEvent.contextMenu(screen.getByText("C:\\Users\\admin\\Desktop\\笔记本性能修复"), {
      clientX: 140,
      clientY: 160,
    });
    expect(await screen.findByTestId("ctx-item-revealInExplorer")).toHaveTextContent(
      "在资源管理器中定位",
    );
    expect(screen.queryByTestId("ctx-item-openWith")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("ctx-item-duplicate"));
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith(
        "C:\\Users\\admin\\Desktop\\笔记本性能修复",
        "duplicate",
      );
    });

    // 3. 验证重命名工具函数与自定义整理布局路径迁移
    expect(splitEditableFileName("report.docx", false)).toEqual({
      editableName: "report.docx",
      hiddenExt: "",
      selectionEnd: 6,
    });
    expect(validateLocalFileName("CON")).not.toBeNull();
    expect(validateLocalFileName("合法名称")).toBeNull();

    const migrated = renameOrganizerLayoutPath(
      {
        areas: [
          {
            id: "g1",
            name: "工作",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            paths: ["c:\\users\\admin\\desktop\\旧目录"],
          },
        ],
        loose: [],
        sizes: { "c:\\users\\admin\\desktop\\旧目录": "large" },
      },
      "C:\\Users\\admin\\Desktop\\旧目录",
      "C:\\Users\\admin\\Desktop\\新目录",
    );
    expect(migrated?.areas[0].paths).toEqual(["c:\\users\\admin\\desktop\\新目录"]);
    expect(migrated?.sizes?.["c:\\users\\admin\\desktop\\新目录"]).toBe("large");
  });

  it("links FolderMirrorCard rename to onUpdateCard, surfaces Rust string errors, isolates pending rename from new menu, and stops arrow key bubbling", async () => {
    const renameSpy = vi.spyOn(ipc, "renameLocalPath");
    const onUpdateCard = vi.fn();

    const mirrorCard: CardInstance = {
      id: "card-mirror-sync",
      kind: "folder_mirror",
      title: "笔记本性能修复",
      mirrorFolderPath: "C:\\Users\\admin\\Desktop\\笔记本性能修复",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 0,
    };
    const fileItemA: CardItem = {
      id: "item-a",
      type: "file",
      title: "alpha.txt",
      targetPath: "D:\\Docs\\alpha.txt",
      createdAt: "",
      updatedAt: "",
    };
    const fileItemB: CardItem = {
      id: "item-b",
      type: "file",
      title: "beta.txt",
      targetPath: "D:\\Docs\\beta.txt",
      createdAt: "",
      updatedAt: "",
    };

    render(
      <div>
        <FolderMirrorCard
          card={mirrorCard}
          layoutLocked={false}
          onUpdateCard={onUpdateCard}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <EntryRow
          item={fileItemA}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <EntryRow
          item={fileItemB}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // 1. FolderMirrorCard 重命名：自动联动 onUpdateCard 更新 mirrorFolderPath 与标题
    renameSpy.mockResolvedValueOnce({
      oldPath: "C:\\Users\\admin\\Desktop\\笔记本性能修复",
      newPath: "C:\\Users\\admin\\Desktop\\性能工具箱",
      newName: "性能工具箱",
    });
    fireEvent.contextMenu(screen.getByText("C:\\Users\\admin\\Desktop\\笔记本性能修复"), {
      clientX: 120,
      clientY: 140,
    });
    fireEvent.click(await screen.findByTestId("ctx-quick-rename"));
    const mirrorInput = (await screen.findByTestId(
      "deck-context-menu-rename-input",
    )) as HTMLInputElement;
    fireEvent.change(mirrorInput, { target: { value: "性能工具箱" } });
    fireEvent.submit(screen.getByTestId("deck-context-menu-rename-form"));
    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "card-mirror-sync",
          mirrorFolderPath: "C:\\Users\\admin\\Desktop\\性能工具箱",
          title: "性能工具箱",
        }),
      );
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 2. 重命名失败时透传 Tauri Rust 返回的纯字符串错误
    renameSpy.mockRejectedValueOnce("目标目录已被其他程序占用");
    fireEvent.contextMenu(screen.getByText("alpha.txt"), { clientX: 90, clientY: 100 });
    fireEvent.click(await screen.findByTestId("ctx-quick-rename"));
    const errInput = (await screen.findByTestId(
      "deck-context-menu-rename-input",
    )) as HTMLInputElement;
    fireEvent.change(errInput, { target: { value: "alpha-v2.txt" } });
    fireEvent.submit(screen.getByTestId("deck-context-menu-rename-form"));
    expect(await screen.findByTestId("deck-context-menu-rename-error")).toHaveTextContent(
      "目标目录已被其他程序占用",
    );

    // 3. 异步重命名提交期间打开新菜单：旧请求完成后不得误关新菜单
    let resolvePendingRename!: (value: ipc.RenameLocalPathResult) => void;
    renameSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePendingRename = resolve;
        }),
    );
    fireEvent.change(errInput, { target: { value: "alpha-v3.txt" } });
    fireEvent.submit(screen.getByTestId("deck-context-menu-rename-form"));
    await waitFor(() => {
      expect(renameSpy).toHaveBeenCalledWith("D:\\Docs\\alpha.txt", "alpha-v3.txt");
    });

    // 在首个重命名未结束时，右键第二个条目打开新菜单
    fireEvent.contextMenu(screen.getByText("beta.txt"), { clientX: 200, clientY: 180 });
    const newMenu = await screen.findByTestId("deck-context-menu");
    expect(newMenu).toHaveAttribute("aria-label", "beta.txt 右键操作菜单");

    // 此时 resolve 旧重命名：新打开的 beta.txt 菜单必须保持打开状态
    resolvePendingRename({
      oldPath: "D:\\Docs\\alpha.txt",
      newPath: "D:\\Docs\\alpha-v3.txt",
      newName: "alpha-v3.txt",
    });
    await waitFor(() => {
      expect(screen.getByTestId("deck-context-menu-toast")).toHaveTextContent("alpha-v3.txt");
    });
    expect(screen.getByTestId("deck-context-menu")).toHaveAttribute(
      "aria-label",
      "beta.txt 右键操作菜单",
    );

    // 4. 菜单打开期间按左右方向键阻止冒泡，不触发外层 window 翻页监听
    const windowFlipHandler = vi.fn();
    window.addEventListener("keydown", windowFlipHandler);
    try {
      const activeMenu = screen.getByTestId("deck-context-menu");
      fireEvent.keyDown(activeMenu, { key: "ArrowRight" });
      expect(screen.getByTestId("ctx-quick-cut")).toHaveAttribute("data-active", "true");
      fireEvent.keyDown(activeMenu, { key: "ArrowLeft" });
      expect(windowFlipHandler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", windowFlipHandler);
    }
  });
});
