"use client";

import { useId, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useUi } from "@/components/ui/UiProvider";
import { blockedOffline, sendOrWarn } from "@/components/ui/offline";
import { iconButtonClass } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSyncedState } from "@/lib/use-synced-state";
import { t, type Locale } from "@/lib/i18n";
import { FIELD_CHECKED, FIELD_LINK_MAX, FIELD_TEXT_MAX, formatFieldValue, type FieldDef } from "@/lib/custom-fields";
import { setCardFieldValueAction } from "@/server/custom-field-actions";

// The card panel's custom fields (docs/CUSTOM_FIELDS.md). Observers and
// guests with an observer role get the values as text; everyone who can edit
// the card gets one input per field, saved when it changes.

export default function CardCustomFields({
  cardId,
  fields,
  values,
  readOnly,
  locale,
}: {
  cardId: string;
  fields: FieldDef[];
  /** Stored values by field id. */
  values: Record<string, string>;
  readOnly: boolean;
  locale: Locale;
}) {
  if (fields.length === 0) return null;
  return (
    <section aria-labelledby={`card-fields-${cardId}`} className="bg-surface border border-line rounded-panel divide-y divide-line">
      <h3 id={`card-fields-${cardId}`} className="sr-only">
        {t("cardCustomFields", locale)}
      </h3>
      {readOnly ? (
        <dl className="divide-y divide-line">
          {fields.map((field) => {
            const text = formatFieldValue(field, values[field.id], locale);
            return (
              <div key={field.id} className="p-4 space-y-1" data-field-id={field.id}>
                <dt className="text-sm font-medium text-ink-muted">{field.name}</dt>
                <dd className={text ? "break-words" : "text-sm text-ink-muted"}>
                  {text && field.type === "link" ? (
                    <a href={values[field.id]} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline underline-offset-2">
                      {text}
                    </a>
                  ) : (
                    text || t("customFieldNoValue", locale)
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        fields.map((field) => (
          <FieldEditor key={field.id} cardId={cardId} field={field} stored={values[field.id] ?? ""} locale={locale} />
        ))
      )}
    </section>
  );
}

function FieldEditor({ cardId, field, stored, locale }: { cardId: string; field: FieldDef; stored: string; locale: Locale }) {
  const id = useId();
  const router = useRouter();
  const ui = useUi();
  const [pending, startTransition] = useTransition();
  const [value, setValue] = useSyncedState(stored);
  // What is typed in a text or number input, saved on blur or Enter.
  const [draft, setDraft] = useSyncedState(stored);

  function save(next: string) {
    const trimmed = next.trim();
    if (trimmed === value) {
      setDraft(value);
      return;
    }
    if (blockedOffline(ui)) return setDraft(value);
    const before = value;
    setValue(trimmed); // optimistic
    setDraft(trimmed);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("cardId", cardId);
      fd.set("fieldId", field.id);
      fd.set("value", trimmed);
      const raw = await sendOrWarn(ui, () => setCardFieldValueAction(fd));
      if (!raw || !ui.report(raw).ok) {
        setValue(before);
        setDraft(before);
        return;
      }
      router.refresh();
    });
  }

  const clear =
    value !== "" ? (
      <button
        type="button"
        onClick={() => save("")}
        aria-label={t("customFieldClear", locale).replace("{name}", field.name)}
        title={t("customFieldClear", locale).replace("{name}", field.name)}
        className={iconButtonClass("w-7 h-7 shrink-0 hover:text-danger")}
      >
        &times;
      </button>
    ) : null;

  let input;
  switch (field.type) {
    case "checkbox":
      // The label sits above, like every field; the box saves at once.
      input = (
        <input
          id={id}
          type="checkbox"
          checked={value === FIELD_CHECKED}
          onChange={(e) => save(e.target.checked ? FIELD_CHECKED : "")}
          className="w-5 h-5"
        />
      );
      break;
    case "link":
      input = (
        <>
          <input
            id={id}
            type="url"
            inputMode="url"
            value={draft}
            maxLength={FIELD_LINK_MAX}
            placeholder="https://"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => save(draft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save(draft);
              } else if (e.key === "Escape") {
                setDraft(value);
              }
            }}
            className="!py-1 !text-sm w-full min-w-0"
          />
          {value !== "" && (
            <a
              href={value}
              target="_blank"
              rel="noopener noreferrer nofollow"
              aria-label={t("customFieldOpenLink", locale).replace("{name}", field.name)}
              title={t("customFieldOpenLink", locale).replace("{name}", field.name)}
              className={iconButtonClass("w-7 h-7 shrink-0")}
            >
              <span aria-hidden="true">&#8599;</span>
            </a>
          )}
          {clear}
        </>
      );
      break;
    case "person":
    case "dropdown":
      input = (
        <select id={id} value={value} onChange={(e) => save(e.target.value)} className="!py-1 !text-sm w-full">
          <option value="">{t("customFieldNoValue", locale)}</option>
          {/* A person who has left the board: shown, so the select does not pretend the value is empty. */}
          {value !== "" && !field.options.some((o) => o.id === value) && <option value={value} disabled hidden />}
          {field.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
      break;
    case "date":
      input = (
        <>
          <input id={id} type="date" value={value} onChange={(e) => save(e.target.value)} className="!py-1 !text-sm w-auto" />
          {clear}
        </>
      );
      break;
    default:
      input = (
        <>
          <input
            id={id}
            type="text"
            inputMode={field.type === "number" ? "decimal" : undefined}
            value={draft}
            maxLength={field.type === "text" ? FIELD_TEXT_MAX : 32}
            placeholder={t("customFieldNoValue", locale)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => save(draft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save(draft);
              } else if (e.key === "Escape") {
                setDraft(value);
              }
            }}
            className="!py-1 !text-sm w-full"
          />
          {clear}
        </>
      );
  }

  return (
    <div className={cn("p-4 space-y-2", pending && "opacity-60")} data-field-id={field.id}>
      <label htmlFor={id} className="block text-sm font-medium text-ink-muted">
        {field.name}
      </label>
      <div className="flex items-center gap-2">{input}</div>
    </div>
  );
}
