// 邮箱图文签名设置面板（邮箱卡片设置弹窗的「签名」页签）：
// 参考 Foxmail 签名体验，按账号独立配置开关、富文本联系方式与底部横幅图片，
// 保存到 mail_channel_settings；发信时随正文内的 cid 内嵌图一并投递。
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Save, Trash2 } from "lucide-react";
import type { MailAccountSummary, MailChannelSettings } from "../../shared/ipc";
import { getMailChannelSettings, saveMailChannelSettings } from "../../shared/ipc";
import { hasSignatureContent, toEmailHtml } from "../../shared/mailHtml";
import { AccountProtocolBadge } from "./AccountProtocolBadge";

const RichTextEditor = lazy(() =>
  import("./RichTextEditor").then((module) => ({ default: module.RichTextEditor })),
);

interface Props {
  accounts: MailAccountSummary[];
  defaultAccountId: string | null;
}

const SELECT_CLASS =
  "w-full rounded-lg border td-border-soft td-input-surface px-2 py-1 text-[0.71875rem] text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]";
const BUTTON_CLASS =
  "inline-flex h-7 items-center gap-1 rounded-lg border td-border-soft px-2 text-[0.6875rem] text-[var(--td-text-primary)] hover:td-surface-hover disabled:opacity-50";

/** 提取命令错误消息文本 */
function readErrorText(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }
  return error instanceof Error && error.message ? error.message : String(error);
}

/** 图文签名设置面板 */
export function SignaturePanel({ accounts, defaultAccountId }: Props) {
  const [accountId, setAccountId] = useState(defaultAccountId ?? accounts[0]?.id ?? "");
  const [settings, setSettings] = useState<MailChannelSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncToken, setSyncToken] = useState(0);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(
    null,
  );

  const selectedAccount = useMemo(
    () => accounts.find((item) => item.id === accountId) ?? null,
    [accounts, accountId],
  );

  const loadAccountSignature = useCallback(async (id: string) => {
    if (!id) {
      setSettings(null);
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const channel = await getMailChannelSettings(id);
      setSettings(channel);
      setSyncToken((value) => value + 1);
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccountSignature(accountId);
  }, [accountId, loadAccountSignature]);

  const patch = (changes: Partial<MailChannelSettings>) => {
    setSettings((previous) => (previous ? { ...previous, ...changes } : previous));
  };

  const handleSave = async () => {
    if (!settings || saving) {
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const saved = await saveMailChannelSettings(settings);
      setSettings(saved);
      setMessage({ tone: "success", text: "图文签名已保存，新写与回复邮件将自动带入" });
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setSaving(false);
    }
  };

  const handleClear = () => {
    if (!settings) {
      return;
    }
    setSettings({ ...settings, signatureHtml: "" });
    setSyncToken((value) => value + 1);
  };

  if (accounts.length === 0) {
    return (
      <div className="rounded-xl px-3 py-4 text-center text-[0.6875rem] text-[var(--td-text-muted)] td-surface-item">
        请先在「账户管理」中绑定至少一个邮箱账号
      </div>
    );
  }

  const hasContent = hasSignatureContent(settings?.signatureHtml ?? "");

  return (
    <div className="space-y-2.5" data-testid="mail-signature-panel">
      <div className="space-y-1">
        <label className="block space-y-0.5 text-[0.625rem] text-[var(--td-text-muted)]">
          <span>配置账号</span>
          <select
            data-testid="mail-signature-account"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            className={SELECT_CLASS}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} · {account.email}
              </option>
            ))}
          </select>
        </label>
        {selectedAccount && (
          <div className="flex items-center gap-1.5 text-[0.625rem] text-[var(--td-text-muted)]">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: selectedAccount.colorHex }}
            />
            <span className="truncate">{selectedAccount.email}</span>
            <AccountProtocolBadge account={selectedAccount} showLabel />
          </div>
        )}
      </div>

      {loading || !settings ? (
        <div className="flex items-center justify-center gap-1.5 py-6 text-[0.6875rem] text-[var(--td-text-muted)]">
          <Loader2 size={13} className="animate-spin" />
          正在读取账号签名配置…
        </div>
      ) : (
        <>
          <div className="space-y-1.5 rounded-xl border td-border-soft td-surface-item p-2.5 text-[0.6875rem]">
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>写信时自动插入签名</span>
              <input
                type="checkbox"
                data-testid="mail-signature-enabled"
                checked={settings.signatureEnabled}
                onChange={(event) => patch({ signatureEnabled: event.target.checked })}
                className="td-switch"
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-[var(--td-text-muted)]">回复与转发时也插入签名</span>
              <input
                type="checkbox"
                data-testid="mail-signature-on-reply"
                checked={settings.signatureOnReply}
                disabled={!settings.signatureEnabled}
                onChange={(event) => patch({ signatureOnReply: event.target.checked })}
                className="td-switch"
              />
            </label>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[0.625rem] text-[var(--td-text-muted)]">
              <span>图文签名内容（支持文字排版、链接与工具栏/粘贴插入企业横幅图片）</span>
              {hasContent && (
                <button
                  type="button"
                  data-testid="mail-signature-clear"
                  onClick={handleClear}
                  className="inline-flex items-center gap-0.5 hover:text-[var(--td-danger)]"
                >
                  <Trash2 size={11} />
                  清空
                </button>
              )}
            </div>
            <Suspense
              fallback={
                <div className="flex h-[160px] items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
                  正在加载签名编辑器…
                </div>
              }
            >
              <RichTextEditor
                key={accountId}
                initialHtml={settings.signatureHtml}
                syncToken={syncToken}
                compact
                testId="mail-signature-editor"
                placeholder="例如：姓名 / 部门 / 电话 / 网址，点击上方图片图标或直接粘贴图片作为底部横幅…"
                onChange={(html) => patch({ signatureHtml: html })}
              />
            </Suspense>
          </div>

          {hasContent && (
            <div className="space-y-1">
              <div className="text-[0.625rem] text-[var(--td-text-muted)]">发信效果预览</div>
              <div
                data-testid="mail-signature-preview"
                className="max-h-44 overflow-y-auto rounded-xl border td-border-soft bg-white p-3 text-slate-900"
                dangerouslySetInnerHTML={{
                  __html: toEmailHtml(`<p></p><hr>${settings.signatureHtml}`),
                }}
              />
            </div>
          )}

          {message && (
            <div
              className={`rounded-lg px-2 py-1 text-[0.625rem] ${
                message.tone === "success" ? "td-success-surface" : "td-error-surface"
              }`}
              data-testid="mail-signature-message"
            >
              {message.text}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              data-testid="mail-signature-save"
              disabled={saving}
              onClick={() => void handleSave()}
              className={`${BUTTON_CLASS} bg-[var(--td-accent)] text-white border-transparent hover:brightness-110 hover:bg-[var(--td-accent)]`}
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              保存签名
            </button>
          </div>
        </>
      )}
    </div>
  );
}
