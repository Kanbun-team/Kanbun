import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db-local";
import Avatar from "@/components/Avatar";
import ColorPicker from "@/components/ColorPicker";
import { getLocale } from "@/lib/get-locale";
import ActionForm from "@/components/ui/ActionForm";
import { buttonClass } from "@/components/ui/button";
import TagChip from "@/components/ui/TagChip";
import TemplateSettings from "@/components/board/TemplateSettings";
import CustomFieldSettings from "@/components/board/CustomFieldSettings";
import { MAX_FIELDS_PER_BOARD, toFieldDefs } from "@/lib/custom-fields";
import WebhookSettings from "@/components/board/WebhookSettings";
import ChatNotificationSettings from "@/components/board/ChatNotificationSettings";
import EmailToCardSettings from "@/components/board/EmailToCardSettings";
import InboundAddressSettings from "@/components/board/InboundAddressSettings";
import { inboundAddress, inboundConfig } from "@/lib/inbound-email";
import { DEFAULT_PORT, EMAIL_FAILURE_LIMIT, isMailboxSecurity } from "@/lib/email-to-card";
import { isMailOauthProvider, mailOauthProviders } from "@/lib/mail-oauth";
import { MAIL_OAUTH_RESULTS } from "@/server/mail-oauth-connect";
import { CHAT_EVENTS, CHAT_FAILURE_LIMIT, CHAT_HISTORY, CHAT_PROVIDERS, MAX_CHAT_WEBHOOKS_PER_BOARD, parseChatEvents } from "@/lib/chat-notifications";
import AutomationSettings from "@/components/board/AutomationSettings";
import { isAutomationTrigger, parseActions } from "@/lib/automations";
import { WEBHOOK_EVENTS, WEBHOOK_FAILURE_LIMIT, WEBHOOK_HISTORY, parseEvents } from "@/lib/webhooks";
import CsvImport from "@/components/transfer/CsvImport";
import { Download } from "lucide-react";
import { maxImportBytes } from "@/server/transfer/http";
import { t } from "@/lib/i18n";
import { boardRoleLabel } from "@/lib/labels";
import { asBoardRole, BOARD_ROLES, can, GUEST_BOARD_ROLES } from "@/lib/permissions";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import {
  addBoardMemberAction,
  archiveBoardAction,
  createBoardTagAction,
  deleteBoardAction,
  deleteBoardTagAction,
  removeBoardMemberAction,
  updateBoardAction,
  updateBoardMemberAction,
} from "@/server/tasks-actions";
import { boardPageTitle } from "@/server/page-title";
import { updateAutoArchiveAction } from "@/server/archive-actions";
import { copyBoardAction } from "@/server/copy-actions";
import { AUTO_ARCHIVE_MAX_DAYS, AUTO_ARCHIVE_MIN_DAYS } from "@/lib/card-archive";

export const dynamic = "force-dynamic";

const deliverySelect = {
  id: true,
  event: true,
  status: true,
  success: true,
  statusCode: true,
  durationMs: true,
  error: true,
  attempts: true,
  createdAt: true,
} as const;

type DeliverySelected = {
  id: string;
  event: string;
  status: string;
  success: boolean;
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
  attempts: number;
  createdAt: Date;
};

const deliveryRow = (d: DeliverySelected) => ({
  id: d.id,
  event: d.event,
  status: d.status === "pending" ? ("pending" as const) : d.success ? ("success" as const) : ("failed" as const),
  statusCode: d.statusCode,
  durationMs: d.durationMs,
  error: d.error,
  attempts: d.attempts,
  createdAt: d.createdAt.toISOString(),
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return boardPageTitle(id, "boardSettings");
}

export default async function BoardSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ mailbox?: string }>;
}) {
  const { id } = await params;
  // Set by the callback of a mailbox sign-in (/api/mail-oauth/callback).
  const { mailbox: signInResult } = await searchParams;
  let access;
  try {
    access = await loadBoardAccess(id, "view");
  } catch {
    notFound();
  }
  if (!canManageBoard(access)) redirect(`/tasks/${id}`);
  const locale = await getLocale();

  const board = await prisma.board.findUnique({
    where: { id },
    include: {
      members: {
        include: {
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true, deactivatedAt: true, role: true } },
        },
        orderBy: { addedAt: "asc" },
      },
      scimGroups: {
        select: { group: { select: { displayName: true, members: { select: { userId: true } } } } },
        orderBy: { group: { displayNameKey: "asc" } },
      },
      tags: { orderBy: { position: "asc" } },
      customFields: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, name: true, type: true, options: true, showOnCard: true },
      },
      columns: { orderBy: { position: "asc" }, select: { id: true, name: true } },
      cardTemplates: { orderBy: { name: "asc" } },
      cardRecurrences: {
        orderBy: { createdAt: "asc" },
        include: { template: { select: { name: true } }, column: { select: { name: true } } },
      },
      automationRules: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      // Never the URL (`urlEnc`): only its hint leaves the server.
      chatWebhooks: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          provider: true,
          name: true,
          urlHint: true,
          events: true,
          active: true,
          failureCount: true,
          deliveries: { orderBy: { createdAt: "desc" }, take: CHAT_HISTORY * 2, select: deliverySelect },
        },
      },
      // Never the password (`passwordEnc`): only whether polling works.
      mailbox: {
        select: {
          host: true,
          port: true,
          security: true,
          username: true,
          authType: true,
          folder: true,
          columnId: true,
          enabled: true,
          lastCheckedAt: true,
          lastSuccessAt: true,
          lastError: true,
          failureCount: true,
        },
      },
      inboundAddress: { select: { token: true, columnId: true, enabled: true, lastReceivedAt: true } },
      webhooks: {
        orderBy: { createdAt: "asc" },
        include: {
          // Pending deliveries and the finished history (pruned to
          // WEBHOOK_HISTORY); capped in case a receiver is down for long.
          deliveries: { orderBy: { createdAt: "desc" }, take: WEBHOOK_HISTORY * 2, select: deliverySelect },
        },
      },
    },
  });
  if (!board) notFound();

  // The board's own email address needs an inbound domain on the instance.
  const inbound = inboundConfig();

  const card = "bg-surface border border-line rounded-panel p-4";
  const label = "text-sm text-ink-muted";

  return (
    <div className="space-y-6 max-w-3xl">
      <Link href={`/tasks/${id}`} className="text-sm text-ink-muted hover:text-ink">
        &larr; {board.name}
      </Link>
      <h1 className="text-xl font-semibold">{t("boardSettings", locale)}</h1>

      <ActionForm action={updateBoardAction} success={t("savedToast", locale)} className={`${card} space-y-3`}>
        <input type="hidden" name="boardId" value={board.id} />
        <label className="block space-y-1">
          <span className={label}>{t("boardName", locale)}</span>
          <input name="name" defaultValue={board.name} required maxLength={120} />
        </label>
        <label className="block space-y-1">
          <span className={label}>{t("boardDescription", locale)}</span>
          <textarea name="description" defaultValue={board.description ?? ""} rows={3} maxLength={2000} />
        </label>
        <div>
          <span className={`${label} block mb-1.5`}>{t("boardColor", locale)}</span>
          <ColorPicker name="color" defaultValue={board.color} />
        </div>
        <button className={buttonClass("primary")}>{t("save", locale)}</button>
      </ActionForm>

      <div className="grid sm:grid-cols-2 gap-4">
        <ActionForm action={archiveBoardAction} className={`${card} flex items-center justify-between gap-3`}>
          <input type="hidden" name="boardId" value={board.id} />
          <input type="hidden" name="archived" value={String(!board.archived)} />
          <span>{board.archived ? t("boardArchived", locale) : t("boardArchive", locale)}</span>
          <button className={buttonClass("secondary")}>
            {board.archived ? t("boardUnarchive", locale) : t("boardArchive", locale)}
          </button>
        </ActionForm>

        <ActionForm
          action={deleteBoardAction}
          undo
          success={t("boardDeleted", locale)}
          redirectTo="/tasks"
          className={`${card} flex items-center justify-between gap-3`}
        >
          <input type="hidden" name="boardId" value={board.id} />
          <span>{t("boardDelete", locale)}</span>
          <button className={buttonClass("danger")}>{t("delete", locale)}</button>
        </ActionForm>
      </div>

      <ActionForm
        action={copyBoardAction}
        id="copy-board"
        aria-labelledby="copy-board-title"
        className={`${card} space-y-3 scroll-mt-20`}
      >
        <h2 id="copy-board-title" className="text-md font-semibold">
          {t("boardCopyTitle", locale)}
        </h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("boardCopyBody", locale)}</p>
        <input type="hidden" name="boardId" value={board.id} />
        <label className="block space-y-1">
          <span className={label}>{t("boardCopyName", locale)}</span>
          <input
            name="name"
            defaultValue={t("boardCopyDefaultName", locale).replace("{name}", () => board.name).slice(0, 120)}
            required
            maxLength={120}
          />
        </label>
        <label className="flex items-center gap-2 min-h-6 w-fit cursor-pointer text-sm">
          <input type="checkbox" name="withCards" />
          {t("boardCopyWithCards", locale)}
        </label>
        <button className={buttonClass("secondary")}>{t("boardCopyTitle", locale)}</button>
      </ActionForm>

      <ActionForm
        action={updateAutoArchiveAction}
        success={t("savedToast", locale)}
        id="auto-archive"
        aria-labelledby="auto-archive-title"
        className={`${card} space-y-3 scroll-mt-20`}
      >
        <h2 id="auto-archive-title" className="text-md font-semibold">
          {t("autoArchiveTitle", locale)}
        </h2>
        <p className="text-sm text-ink-muted max-w-prose">
          {t("autoArchiveHelp", locale).replace("{column}", board.columns.at(-1)?.name ?? "")}{" "}
          <Link href={`/tasks/${board.id}/archive`} className="underline hover:text-ink">
            {t("archiveTitle", locale)}
          </Link>
        </p>
        <input type="hidden" name="boardId" value={board.id} />
        <label className="block space-y-1 max-w-xs">
          <span className={label}>{t("autoArchiveDays", locale)}</span>
          <input
            name="autoArchiveAfterDays"
            type="number"
            inputMode="numeric"
            min={AUTO_ARCHIVE_MIN_DAYS}
            max={AUTO_ARCHIVE_MAX_DAYS}
            step={1}
            defaultValue={board.autoArchiveAfterDays ?? ""}
            placeholder={t("autoArchiveOff", locale)}
            aria-describedby="auto-archive-hint"
          />
        </label>
        <p id="auto-archive-hint" className="text-sm text-ink-muted">
          {t("autoArchiveHint", locale)
            .replace("{min}", String(AUTO_ARCHIVE_MIN_DAYS))
            .replace("{max}", String(AUTO_ARCHIVE_MAX_DAYS))}
        </p>
        <button className={buttonClass("primary")}>{t("save", locale)}</button>
      </ActionForm>

      <section className={`${card} space-y-3`}>
        <h2 className="text-md font-semibold">{t("boardMembers", locale)}</h2>
        <ul className="divide-y divide-line">
          {board.members.map((m) => {
            const name = m.user.displayName ?? m.user.username;
            const guest = can.isGuest(m.user.role);
            // Guests are members or observers, never owners (docs/ROLES.md).
            const roles = guest ? GUEST_BOARD_ROLES : BOARD_ROLES;
            const groups = m.viaGroup
              ? board.scimGroups.filter((g) => g.group.members.some((x) => x.userId === m.userId)).map((g) => g.group.displayName)
              : null;
            const current = guest && m.role === "owner" ? "member" : asBoardRole(m.role);
            return (
              <li key={m.userId} className="py-2 flex flex-wrap items-center gap-3">
                <Avatar src={m.user.avatarUrl} name={name} size={28} />
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{name}</div>
                  <div className="text-xs text-ink-muted truncate">
                    @{m.user.username}
                    {m.user.deactivatedAt && `, ${t("userDeactivated", locale).toLowerCase()}`}
                  </div>
                  {groups && (
                    <div className="text-xs text-ink-muted break-words">
                      {t("boardMemberViaGroup", locale).replace("{groups}", groups.join(", "))}
                    </div>
                  )}
                </div>
                {guest && (
                  <span className="text-xs px-2 py-0.5 rounded-control font-medium bg-warning/10 text-warning">
                    {t("roleGuest", locale)}
                  </span>
                )}
                {groups ? (
                  <span className="text-sm text-ink-muted">{boardRoleLabel(current, locale)}</span>
                ) : (
                <>
                <ActionForm action={updateBoardMemberAction} success={t("savedToast", locale)} className="flex items-center gap-1.5">
                  <input type="hidden" name="boardId" value={board.id} />
                  <input type="hidden" name="userId" value={m.userId} />
                  <select
                    name="role"
                    defaultValue={current}
                    aria-label={t("boardRoleFor", locale).replace("{name}", name)}
                    className="h-8 py-0 text-sm w-auto"
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {boardRoleLabel(r, locale)}
                      </option>
                    ))}
                  </select>
                  <button className={buttonClass("secondary", "sm")}>{t("boardRoleChange", locale)}</button>
                </ActionForm>
                <ActionForm
                  action={removeBoardMemberAction}
                  confirm={{
                    title: t("confirmRemoveMember", locale).replace("{name}", name),
                    body: t("confirmRemoveMemberBody", locale),
                    confirmLabel: t("boardRemoveMember", locale),
                    danger: true,
                  }}
                >
                  <input type="hidden" name="boardId" value={board.id} />
                  <input type="hidden" name="userId" value={m.userId} />
                  <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>
                    {t("boardRemoveMember", locale)}
                  </button>
                </ActionForm>
                </>
                )}
              </li>
            );
          })}
        </ul>
        <ActionForm action={addBoardMemberAction} resetOnSuccess className="flex flex-wrap gap-2 pt-2">
          <input type="hidden" name="boardId" value={board.id} />
          <input
            name="username"
            required
            placeholder={t("authUsername", locale)}
            aria-label={t("authUsername", locale)}
            className="flex-1 min-w-[10rem]"
          />
          <select name="role" defaultValue="member" aria-label={t("boardRoleLabel", locale)} className="w-auto">
            <option value="member">{boardRoleLabel("member", locale)}</option>
            <option value="observer">{boardRoleLabel("observer", locale)}</option>
          </select>
          <button className={buttonClass("primary", "md", "h-auto")}>{t("boardAddMember", locale)}</button>
        </ActionForm>
        <p className="text-xs text-ink-muted">
          {t("boardRolesHelp", locale)}
          {board.members.some((m) => m.viaGroup) && ` ${t("boardMemberViaGroupHelp", locale)}`}
        </p>
      </section>

      <section className={`${card} space-y-3`}>
        <h2 className="text-md font-semibold">{t("boardTags", locale)}</h2>
        <ul className="space-y-1">
          {board.tags.map((tag) => (
            <li key={tag.id} className="flex items-center gap-2">
              <TagChip name={tag.name} color={tag.color} />
              <span className="flex-1" />
              <ActionForm
                action={deleteBoardTagAction}
                confirm={{
                  title: t("confirmDeleteTag", locale).replace("{name}", tag.name),
                  body: t("confirmDeleteTagBody", locale),
                  confirmLabel: t("delete", locale),
                  danger: true,
                }}
              >
                <input type="hidden" name="tagId" value={tag.id} />
                <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>
                  {t("delete", locale)}
                </button>
              </ActionForm>
            </li>
          ))}
          {board.tags.length === 0 && <li className="text-ink-muted">{t("none", locale)}</li>}
        </ul>
        <ActionForm action={createBoardTagAction} resetOnSuccess className="space-y-3 pt-2">
          <input type="hidden" name="boardId" value={board.id} />
          <label className="block space-y-1">
            <span className={label}>{t("tagName", locale)}</span>
            <input name="name" required maxLength={40} />
          </label>
          <div>
            <span className={`${label} block mb-1.5`}>{t("boardColor", locale)}</span>
            <ColorPicker name="color" />
          </div>
          <button className={buttonClass("primary")}>{t("add", locale)}</button>
        </ActionForm>
      </section>

      <CustomFieldSettings
        boardId={board.id}
        fields={toFieldDefs(board.customFields)}
        max={MAX_FIELDS_PER_BOARD}
        locale={locale}
      />

      <TemplateSettings
        boardId={board.id}
        templates={board.cardTemplates}
        recurrences={board.cardRecurrences}
        columns={board.columns}
        tags={board.tags.map((tg) => ({ id: tg.id, name: tg.name, color: tg.color }))}
        locale={locale}
      />

      <AutomationSettings
        boardId={board.id}
        rules={board.automationRules.flatMap((r) =>
          isAutomationTrigger(r.trigger)
            ? [{ id: r.id, name: r.name, trigger: r.trigger, columnId: r.columnId, actions: parseActions(r.actions), enabled: r.enabled }]
            : []
        )}
        columns={board.columns}
        tags={board.tags.map((tg) => ({ id: tg.id, name: tg.name }))}
        members={board.members
          .filter((m) => !m.user.deactivatedAt)
          .map((m) => ({ id: m.userId, name: m.user.displayName ?? m.user.username }))}
        locale={locale}
      />

      <EmailToCardSettings
        boardId={board.id}
        columns={board.columns}
        failureLimit={EMAIL_FAILURE_LIMIT}
        defaultPorts={DEFAULT_PORT}
        providers={mailOauthProviders()}
        signInResult={MAIL_OAUTH_RESULTS.find((r) => r === signInResult) ?? null}
        locale={locale}
        mailbox={
          board.mailbox
            ? {
                ...board.mailbox,
                security: isMailboxSecurity(board.mailbox.security) ? board.mailbox.security : "tls",
                authType: isMailOauthProvider(board.mailbox.authType) ? board.mailbox.authType : "password",
                lastCheckedAt: board.mailbox.lastCheckedAt?.toISOString() ?? null,
                lastSuccessAt: board.mailbox.lastSuccessAt?.toISOString() ?? null,
              }
            : null
        }
      />

      {inbound && (
        <InboundAddressSettings
          boardId={board.id}
          columns={board.columns}
          locale={locale}
          row={
            board.inboundAddress
              ? {
                  address: inboundAddress(board.inboundAddress.token, inbound.domain),
                  columnId: board.inboundAddress.columnId,
                  enabled: board.inboundAddress.enabled,
                  lastReceivedAt: board.inboundAddress.lastReceivedAt?.toISOString() ?? null,
                }
              : null
          }
        />
      )}

      <ChatNotificationSettings
        boardId={board.id}
        providers={[...CHAT_PROVIDERS]}
        events={[...CHAT_EVENTS]}
        max={MAX_CHAT_WEBHOOKS_PER_BOARD}
        failureLimit={CHAT_FAILURE_LIMIT}
        locale={locale}
        targets={board.chatWebhooks.map((c) => ({
          id: c.id,
          provider: c.provider,
          name: c.name,
          urlHint: c.urlHint,
          events: parseChatEvents(c.events),
          active: c.active,
          failureCount: c.failureCount,
          deliveries: c.deliveries.map(deliveryRow),
        }))}
      />

      <WebhookSettings
        boardId={board.id}
        events={[...WEBHOOK_EVENTS]}
        failureLimit={WEBHOOK_FAILURE_LIMIT}
        locale={locale}
        webhooks={board.webhooks.map((w) => ({
          id: w.id,
          url: w.url,
          events: parseEvents(w.events),
          active: w.active,
          failureCount: w.failureCount,
          deliveries: w.deliveries.map(deliveryRow),
        }))}
      />
      <section className={`${card} space-y-4`} aria-labelledby="transfer-title">
        <h2 id="transfer-title" className="text-md font-semibold">{t("transferTitle", locale)}</h2>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t("exportBoardTitle", locale)}</h3>
          <p className="text-sm text-ink-muted max-w-prose">{t("exportBoardBody", locale)}</p>
          <div className="flex flex-wrap gap-2">
            <a href={`/api/boards/${board.id}/export?format=json`} download className={buttonClass("secondary", "md")}>
              <Download size={16} aria-hidden />
              {t("exportJson", locale)}
            </a>
            <a href={`/api/boards/${board.id}/export?format=json&activity=1`} download className={buttonClass("secondary", "md")}>
              <Download size={16} aria-hidden />
              {t("exportJsonHistory", locale)}
            </a>
            <a href={`/api/boards/${board.id}/export?format=csv`} download className={buttonClass("secondary", "md")}>
              <Download size={16} aria-hidden />
              {t("exportCsv", locale)}
            </a>
          </div>
        </div>
        <div className="space-y-2 border-t border-line pt-4">
          <h3 className="text-sm font-semibold">{t("csvImportTitle", locale)}</h3>
          <p className="text-sm text-ink-muted max-w-prose">{t("csvImportBody", locale)}</p>
          <CsvImport
            boardId={board.id}
            columns={board.columns.map((c) => c.name)}
            tags={board.tags.map((tg) => tg.name)}
            members={board.members.filter((m) => !m.user.deactivatedAt).map((m) => m.user.username)}
            fields={toFieldDefs(board.customFields)}
            maxBytes={maxImportBytes()}
            locale={locale}
          />
        </div>
        <div className="space-y-2 border-t border-line pt-4">
          <h3 className="text-sm font-semibold">{t("jiraTitle", locale)}</h3>
          <p className="text-sm text-ink-muted max-w-prose">{t("jiraSettingsBody", locale)}</p>
          <Link href={`/tasks/import?board=${encodeURIComponent(board.id)}#jira`} className="text-sm text-accent hover:underline">
            {t("jiraSettingsLink", locale)}
          </Link>
        </div>
      </section>
    </div>
  );
}
