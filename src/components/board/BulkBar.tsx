"use client";

import { useRef, useState } from "react";
import { Archive, ArrowRightLeft, CalendarDays, Flag, Tag, Trash2, UserRound, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { DatePickerPopover } from "@/components/ui/DatePicker";
import { MenuButton, MenuItem, MenuSeparator, Submenu } from "@/components/ui/Menu";
import { buttonClass, iconButtonClass } from "@/components/ui/button";
import { PRIORITIES, priorityClass, priorityLabel } from "@/lib/labels";
import { t, tn, type Locale } from "@/lib/i18n";
import type { BulkOp } from "@/server/bulk-cards";
import type { ColumnDTO, MemberOption, TagOption } from "./types";

// The bar for several selected cards (docs/BULK_EDIT.md): what to do with
// all of them at once. Board.tsx owns the selection and runs the step.

const trigger = buttonClass("ghost", "sm", "outline-none focus-visible:ring-2 focus-visible:ring-accent pressed:bg-ink/10");

export default function BulkBar({
  count,
  columns,
  members,
  boardTags,
  locale,
  busy,
  onRun,
  onClear,
}: {
  count: number;
  columns: ColumnDTO[];
  members: MemberOption[];
  boardTags: TagOption[];
  locale: Locale;
  busy: boolean;
  onRun: (op: BulkOp) => void;
  onClear: () => void;
}) {
  const deadlineButton = useRef<HTMLButtonElement>(null);
  const [datePicker, setDatePicker] = useState(false);
  const label = (key: Parameters<typeof t>[0]) => t(key, locale);
  const text = (icon: React.ReactNode, key: Parameters<typeof t>[0]) => (
    <>
      {icon}
      <span className="hidden sm:inline">{label(key)}</span>
    </>
  );

  return (
    <div
      role="region"
      aria-label={label("bulkRegion")}
      aria-busy={busy || undefined}
      className="fixed z-30 inset-x-2 bottom-2 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:bottom-4 sm:w-max max-w-[calc(100vw-1rem)] bg-raised border border-line-strong rounded-panel shadow-float px-2 py-1.5 flex flex-wrap items-center gap-1"
    >
      <button type="button" onClick={onClear} aria-label={label("bulkClear")} title={label("bulkClear")} className={iconButtonClass("shrink-0")}>
        <X size={16} aria-hidden />
      </button>
      <p aria-live="polite" className="text-sm font-medium tabular-nums px-1 mr-1">
        {tn("bulkSelected", count, locale)}
      </p>

      <MenuButton label={label("bulkMove")} triggerClass={trigger} icon={text(<ArrowRightLeft size={16} aria-hidden />, "bulkMove")}>
        {columns.map((c) => (
          <MenuItem key={c.id} textValue={c.name} onAction={() => onRun({ kind: "move", columnId: c.id })}>
            <span className="truncate">{c.name}</span>
          </MenuItem>
        ))}
      </MenuButton>

      <MenuButton label={label("bulkAssignees")} triggerClass={trigger} icon={text(<UserRound size={16} aria-hidden />, "bulkAssignees")}>
        {members.length === 0 ? (
          <MenuItem isDisabled>{label("noResults")}</MenuItem>
        ) : (
          <>
            <Submenu label={label("bulkAssign")}>
              {members.map((u) => (
                <MenuItem key={u.id} textValue={u.displayName ?? u.username} onAction={() => onRun({ kind: "assign", userId: u.id, on: true })}>
                  <Avatar src={u.avatarUrl} name={u.displayName ?? u.username} size={20} />
                  <span className="truncate">{u.displayName ?? u.username}</span>
                </MenuItem>
              ))}
            </Submenu>
            <Submenu label={label("bulkUnassign")}>
              {members.map((u) => (
                <MenuItem key={u.id} textValue={u.displayName ?? u.username} onAction={() => onRun({ kind: "assign", userId: u.id, on: false })}>
                  <Avatar src={u.avatarUrl} name={u.displayName ?? u.username} size={20} />
                  <span className="truncate">{u.displayName ?? u.username}</span>
                </MenuItem>
              ))}
            </Submenu>
          </>
        )}
      </MenuButton>

      <MenuButton label={label("bulkTags")} triggerClass={trigger} icon={text(<Tag size={16} aria-hidden />, "bulkTags")}>
        {boardTags.length === 0 ? (
          <MenuItem isDisabled>{label("noResults")}</MenuItem>
        ) : (
          <>
            <Submenu label={label("bulkTagAdd")}>
              {boardTags.map((tg) => (
                <MenuItem key={tg.id} textValue={tg.name} onAction={() => onRun({ kind: "tag", tagId: tg.id, on: true })}>
                  <span aria-hidden className="w-3 h-3 rounded-full shrink-0" style={{ background: tg.color }} />
                  <span className="truncate">{tg.name}</span>
                </MenuItem>
              ))}
            </Submenu>
            <Submenu label={label("bulkTagRemove")}>
              {boardTags.map((tg) => (
                <MenuItem key={tg.id} textValue={tg.name} onAction={() => onRun({ kind: "tag", tagId: tg.id, on: false })}>
                  <span aria-hidden className="w-3 h-3 rounded-full shrink-0" style={{ background: tg.color }} />
                  <span className="truncate">{tg.name}</span>
                </MenuItem>
              ))}
            </Submenu>
          </>
        )}
      </MenuButton>

      <MenuButton label={label("cardPriority")} triggerClass={trigger} icon={text(<Flag size={16} aria-hidden />, "cardPriority")}>
        {PRIORITIES.map((p) => (
          <MenuItem key={p} textValue={priorityLabel(p, locale)} onAction={() => onRun({ kind: "priority", priority: p })}>
            <span aria-hidden className={`w-2.5 h-2.5 rounded-full shrink-0 ${priorityClass(p)}`} />
            {priorityLabel(p, locale)}
          </MenuItem>
        ))}
      </MenuButton>

      <button
        ref={deadlineButton}
        type="button"
        onClick={() => setDatePicker(true)}
        aria-label={label("bulkDeadline")}
        className={trigger}
      >
        {text(<CalendarDays size={16} aria-hidden />, "bulkDeadline")}
      </button>
      <DatePickerPopover
        triggerRef={deadlineButton}
        isOpen={datePicker}
        onOpenChange={setDatePicker}
        title={tn("bulkDeadlineTitle", count, locale)}
        value={null}
        onChange={(value) => {
          setDatePicker(false);
          onRun({ kind: "deadline", deadline: value });
        }}
        locale={locale}
      />

      <span aria-hidden className="w-px h-5 bg-line mx-0.5" />
      <button type="button" onClick={() => onRun({ kind: "archive" })} aria-label={label("bulkArchive")} className={trigger}>
        {text(<Archive size={16} aria-hidden />, "bulkArchive")}
      </button>
      <MenuButton label={label("bulkDelete")} triggerClass={buttonClass("ghost", "sm", "text-danger hover:text-danger outline-none focus-visible:ring-2 focus-visible:ring-accent")} icon={text(<Trash2 size={16} aria-hidden />, "bulkDelete")}>
        <MenuItem danger onAction={() => onRun({ kind: "delete" })}>
          {tn("bulkDeleteConfirm", count, locale)}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onAction={() => {}}>{label("cancel")}</MenuItem>
      </MenuButton>
    </div>
  );
}
