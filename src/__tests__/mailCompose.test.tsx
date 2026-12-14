// 写信弹窗测试：校验、发送载荷（内嵌图片 / Message-ID）、错误文案与拖入附件
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposeModal } from "../components/mail/ComposeModal";
import type { MailAccountSummary } from "../shared/ipc";
import type { IndexedContact } from "../shared/mailContacts";

/* 只打桩 IPC 与编辑器：编辑器换成 textarea，避免在 jsdom 里跑 ProseMirror */
const ipcMocks = vi.hoisted(() => ({
  sendMail: vi.fn(),
  saveMailDraft: vi.fn(),
  deleteMailDraft: vi.fn(),
  resolveExchangeContacts: vi.fn(),
  getMailChannelSettings: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, ...ipcMocks };
});

vi.mock("../components/mail/RichTextEditor", () => ({
  RichTextEditor: ({
    initialHtml,
    onChange,
    disabled,
    testId,
  }: {
    initialHtml: string;
    onChange: (html: string, text: string) => void;
    disabled?: boolean;
    testId?: string;
  }) => (
    <textarea
      data-testid={testId ?? "mail-compose-editor"}
      disabled={disabled}
      value={initialHtml}
      onChange={(event) => onChange(`<p>${event.target.value}</p>`, event.target.value)}
    />
  ),
}));

const ACCOUNT: MailAccountSummary = {
  id: "acc-1",
  provider: "enterprise",
  label: "企业邮箱",
  email: "me@example.com",
  username: "me@example.com",
  imapHost: "mail.example.com",
  imapPort: 993,
  tlsMode: "ssl",
  authType: "password",
  webmailUrl: "",
  colorHex: "#0f766e",
  enabled: true,
  unreadCount: 0,
  lastSyncAt: null,
  lastError: null,
};

const CONTACTS: IndexedContact[] = [
  {
    id: "c1",
    accountId: "acc-1",
    email: "zhang.san@example.com",
    displayName: "张三",
    department: "研发部",
    title: "",
    phone: "",
    mobile: "",
    office: "",
    source: "ldap",
    pinyinFull: "zhangsan",
    pinyinInitials: "zs",
    avatarIndex: 2,
  },
];

/** 渲染写信弹窗 */
function renderCompose(overrides: Partial<React.ComponentProps<typeof ComposeModal>> = {}) {
  const onClose = vi.fn();
  const onSent = vi.fn();
  render(
    <ComposeModal
      accounts={[ACCOUNT]}
      defaultAccountId={ACCOUNT.id}
      contacts={CONTACTS}
      onClose={onClose}
      onSent={onSent}
      {...overrides}
    />,
  );
  return { onClose, onSent };
}

/** 填入收件人 */
function fillRecipient(address = "you@example.com") {
  const input = screen.getByTestId("mail-compose-to").querySelector("input");
  if (!input) {
    throw new Error("找不到收件人输入框");
  }
  fireEvent.change(input, { target: { value: address } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("写信弹窗", () => {
  beforeEach(() => {
    ipcMocks.sendMail.mockReset();
    ipcMocks.saveMailDraft.mockReset();
    ipcMocks.deleteMailDraft.mockReset();
    ipcMocks.getMailChannelSettings.mockReset();
    ipcMocks.getMailChannelSettings.mockImplementation(async (accountId: string) => ({
      accountId,
      smtpHost: "",
      smtpPort: 587,
      smtpTlsMode: "starttls",
      smtpAuth: "plain",
      smtpLogin: "",
      ldapHost: "",
      ldapPort: 389,
      ldapBaseDn: "",
      ldapBindName: "",
      ldapLastSyncAt: null,
      ldapLastError: null,
      signatureEnabled: false,
      signatureHtml: "",
      signatureOnReply: true,
    }));
    ipcMocks.saveMailDraft.mockResolvedValue({
      id: "draft-1",
      accountId: ACCOUNT.id,
      toAddrs: [],
      ccAddrs: [],
      bccAddrs: [],
      subject: "",
      bodyHtml: "",
      bodyText: "",
      createdAt: 1,
      updatedAt: 1,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("没有收件人时拦截发送并提示", async () => {
    renderCompose();

    fireEvent.click(screen.getByTestId("mail-compose-send"));

    expect(await screen.findByTestId("mail-compose-error")).toHaveTextContent(
      "请至少填写一个收件人",
    );
    expect(ipcMocks.sendMail).not.toHaveBeenCalled();
  });

  it("发送时携带稳定的 Message-ID、内联样式正文与内嵌图片数组", async () => {
    ipcMocks.sendMail.mockResolvedValue({
      messageId: "x@deck-pane.local",
      accepted: ["you@example.com"],
      rejected: [],
      savedToSent: true,
      sentFolder: "Sent",
      warning: null,
    });
    const sent = vi.fn();
    renderCompose({ onSent: sent });

    fillRecipient();
    fireEvent.change(screen.getByTestId("mail-compose-subject"), {
      target: { value: "季度汇报" },
    });
    fireEvent.change(screen.getByTestId("mail-compose-editor"), {
      target: { value: "正文内容" },
    });
    fireEvent.click(screen.getByTestId("mail-compose-send"));

    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(1));
    const payload = ipcMocks.sendMail.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.accountId).toBe("acc-1");
    expect(payload.to).toEqual(["you@example.com"]);
    expect(payload.subject).toBe("季度汇报");
    expect(String(payload.messageId)).toMatch(/@deck-pane\.local$/);
    expect(payload.inlineImages).toEqual([]);
    // 正文已注入内联样式，邮件客户端可直接渲染
    expect(String(payload.bodyHtml)).toContain("font-size:14px");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("重试同一封邮件时 Message-ID 保持不变", async () => {
    ipcMocks.sendMail
      .mockRejectedValueOnce({
        kind: "serverTemp",
        message: "451 4.3.0 try later",
        retryable: true,
        serverReply: "451",
      })
      .mockResolvedValueOnce({
        messageId: "ok@deck-pane.local",
        accepted: ["you@example.com"],
        rejected: [],
        savedToSent: false,
        sentFolder: null,
        warning: null,
      });
    renderCompose();

    fillRecipient();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("mail-compose-error")).toHaveTextContent(
      "服务器暂时不可用：451 4.3.0 try later",
    );

    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(2));
    const first = ipcMocks.sendMail.mock.calls[0][0] as Record<string, unknown>;
    const second = ipcMocks.sendMail.mock.calls[1][0] as Record<string, unknown>;
    expect(second.messageId).toBe(first.messageId);
  });

  it("认证失败按 kind 给出可判断的文案", async () => {
    ipcMocks.sendMail.mockRejectedValue({
      kind: "auth",
      message: "535 5.7.8 用户名或密码错误",
      retryable: false,
      serverReply: "535",
    });
    renderCompose();

    fillRecipient();
    fireEvent.click(screen.getByTestId("mail-compose-send"));

    expect(await screen.findByTestId("mail-compose-error")).toHaveTextContent(
      "认证失败：535 5.7.8 用户名或密码错误",
    );
  });

  it("拖入文件成为附件，超过 10 MB 直接拦下", async () => {
    renderCompose();
    const panel = screen.getByTestId("mail-compose").firstElementChild as HTMLElement;

    const small = new File(["hello"], "说明.txt", { type: "text/plain" });
    fireEvent.drop(panel, { dataTransfer: { files: [small] } });
    expect(await screen.findByText("说明.txt")).toBeInTheDocument();

    const big = new File(["x"], "超大.bin", { type: "application/octet-stream" });
    Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
    fireEvent.drop(panel, { dataTransfer: { files: [big] } });
    expect(await screen.findByTestId("mail-compose-error")).toHaveTextContent(
      "超出剩余额度",
    );
  });

  it("关闭弹窗时把已填内容存成本地草稿", async () => {
    renderCompose();

    fillRecipient();
    fireEvent.change(screen.getByTestId("mail-compose-subject"), {
      target: { value: "未完成" },
    });
    fireEvent.click(screen.getByLabelText("关闭"));

    await waitFor(() => expect(ipcMocks.saveMailDraft).toHaveBeenCalledTimes(1));
    const draft = ipcMocks.saveMailDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(draft.subject).toBe("未完成");
    expect(draft.toAddrs).toEqual(["you@example.com"]);
  });

  it("Exchange 账号输入关键字时触发 GAL 实时查询并显示协议徽标", async () => {
    ipcMocks.resolveExchangeContacts.mockResolvedValue([
      {
        id: "acc-ews:li@example.com",
        accountId: "acc-ews",
        email: "li@example.com",
        displayName: "李明(技术部)",
        department: "技术部",
        title: "工程师",
        phone: "",
        mobile: "",
        office: "",
        source: "ews_gal",
      },
    ]);
    const ewsAccount: MailAccountSummary = {
      ...ACCOUNT,
      id: "acc-ews",
      protocol: "exchange",
      authType: "ntlm",
    };
    renderCompose({ accounts: [ewsAccount], defaultAccountId: ewsAccount.id });
    expect(screen.getByTestId("mail-protocol-badge-exchange")).toBeInTheDocument();

    const input = screen.getByTestId("mail-compose-to").querySelector("input")!;
    fireEvent.change(input, { target: { value: "lim" } });

    await waitFor(
      () => {
        expect(ipcMocks.resolveExchangeContacts).toHaveBeenCalledWith("acc-ews", "lim");
      },
      { timeout: 1500 },
    );
    expect(await screen.findByText("李明(技术部)")).toBeInTheDocument();
  });

  it("图文签名默认折叠展示且可展开预览，切换发件账号同步切换，发送时附带横线与 cid 内嵌图", async () => {
    const secondAccount: MailAccountSummary = {
      ...ACCOUNT,
      id: "acc-2",
      label: "个人 QQ",
      email: "me@qq.com",
    };
    const bannerSrc =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    ipcMocks.getMailChannelSettings.mockImplementation(async (accountId: string) => ({
      accountId,
      smtpHost: "",
      smtpPort: 587,
      smtpTlsMode: "starttls",
      smtpAuth: "plain",
      smtpLogin: "",
      ldapHost: "",
      ldapPort: 389,
      ldapBaseDn: "",
      ldapBindName: "",
      ldapLastSyncAt: null,
      ldapLastError: null,
      signatureEnabled: true,
      signatureHtml:
        accountId === "acc-1"
          ? `<p>技术中心 · 运达科技</p><p><img src="${bannerSrc}" alt="yunda.png"></p>`
          : "<p>个人签名</p>",
      signatureOnReply: true,
    }));
    ipcMocks.sendMail.mockResolvedValue({
      messageId: "sig@deck-pane.local",
      accepted: ["you@example.com"],
      rejected: [],
      savedToSent: true,
      sentFolder: "Sent",
      warning: null,
    });

    renderCompose({
      accounts: [ACCOUNT, secondAccount],
      defaultAccountId: ACCOUNT.id,
    });

    // 默认折叠：正文编辑区保持清爽，签名条处于折叠态
    const toggle = await screen.findByTestId("mail-compose-signature-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("企业邮箱");
    expect(screen.queryByTestId("mail-compose-signature-preview")).toBeNull();
    const editor = screen.getByTestId("mail-compose-editor") as HTMLTextAreaElement;
    expect(editor.value).toBe("");

    // 点击展开后可见横线分隔与图文签名预览
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const preview = await screen.findByTestId("mail-compose-signature-preview");
    expect(preview.innerHTML).toContain("<hr");
    expect(preview).toHaveTextContent("技术中心 · 运达科技");

    // 切换发件账号后自动替换为新账号签名
    fireEvent.change(screen.getByTestId("mail-compose-account"), {
      target: { value: "acc-2" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("mail-compose-signature-preview")).toHaveTextContent(
        "个人签名",
      );
    });

    // 切回企业账号发送，签名内横幅图片自动转为 inlineImages cid 引用并带 <hr>
    fireEvent.change(screen.getByTestId("mail-compose-account"), {
      target: { value: "acc-1" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("mail-compose-signature-preview")).toHaveTextContent(
        "技术中心 · 运达科技",
      );
    });
    fillRecipient();
    fireEvent.change(editor, { target: { value: "请查收" } });
    fireEvent.click(screen.getByTestId("mail-compose-send"));

    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(1));
    const req = ipcMocks.sendMail.mock.calls[0][0] as {
      bodyHtml: string;
      inlineImages: Array<{ contentId: string; mime: string; dataBase64: string }>;
    };
    expect(req.bodyHtml).toContain("<hr");
    expect(req.bodyHtml).toContain("技术中心 · 运达科技");
    expect(req.inlineImages).toHaveLength(1);
    expect(req.bodyHtml).toContain(`cid:${req.inlineImages[0].contentId}`);
  });

  it("点击「本次不带」后发送邮件不再附带签名", async () => {
    ipcMocks.getMailChannelSettings.mockResolvedValue({
      accountId: "acc-1",
      smtpHost: "",
      smtpPort: 587,
      smtpTlsMode: "starttls",
      smtpAuth: "plain",
      smtpLogin: "",
      ldapHost: "",
      ldapPort: 389,
      ldapBaseDn: "",
      ldapBindName: "",
      ldapLastSyncAt: null,
      ldapLastError: null,
      signatureEnabled: true,
      signatureHtml: "<p>不该附带的签名</p>",
      signatureOnReply: true,
    });
    ipcMocks.sendMail.mockResolvedValue({
      messageId: "nosig@deck-pane.local",
      accepted: ["you@example.com"],
      rejected: [],
      savedToSent: true,
      sentFolder: "Sent",
      warning: null,
    });

    renderCompose();
    fireEvent.click(await screen.findByTestId("mail-compose-signature-attach-toggle"));
    expect(screen.getByTestId("mail-compose-signature-toggle")).toHaveTextContent(
      "本次发送不附带",
    );

    fillRecipient();
    fireEvent.change(screen.getByTestId("mail-compose-editor"), {
      target: { value: "纯正文" },
    });
    fireEvent.click(screen.getByTestId("mail-compose-send"));

    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(1));
    const req = ipcMocks.sendMail.mock.calls[0][0] as { bodyHtml: string };
    expect(req.bodyHtml).not.toContain("不该附带的签名");
  });

  it("转发带入初始附件与超限提示时正常展示并随邮件发出", async () => {
    ipcMocks.sendMail.mockResolvedValue({
      messageId: "fwd@deck-pane.local",
      accepted: ["you@example.com"],
      rejected: [],
      savedToSent: true,
      sentFolder: "Sent",
      warning: null,
    });

    renderCompose({
      composeMode: "forward",
      initialWarning: "以下附件超出 10 MB 总额度未自动带入：大文件.zip",
      initialAttachments: [
        {
          name: "方案.pdf",
          mime: "application/pdf",
          dataBase64: "JVBERi0=",
          size: 2048,
        },
      ],
    });

    expect(screen.getByTestId("mail-compose-error")).toHaveTextContent("大文件.zip");
    expect(screen.getByText("方案.pdf")).toBeInTheDocument();

    fillRecipient();
    fireEvent.click(screen.getByTestId("mail-compose-send"));

    await waitFor(() => expect(ipcMocks.sendMail).toHaveBeenCalledTimes(1));
    const req = ipcMocks.sendMail.mock.calls[0][0] as {
      attachments: Array<{ name: string; mime: string; dataBase64: string }>;
    };
    expect(req.attachments).toEqual([
      { name: "方案.pdf", mime: "application/pdf", dataBase64: "JVBERi0=" },
    ]);
  });
});
