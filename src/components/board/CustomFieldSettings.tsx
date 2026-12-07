"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useUi } from "@/components/ui/UiProvider";
import { blockedOffline, sendOrWarn } from "@/components/ui/offline";
import { useSyncedState } from "@/lib/use-synced-state";
import { ArrowDown, ArrowUp } from "lucide-react";
import ActionForm from "@/components/ui/ActionForm";
import { buttonClass, iconButtonClass } from "@/components/ui/button";
import { t, type Locale } from "@/lib/i18n";
import { fieldTypeLabel } from "@/lib/labels";
import { FIELD_NAME_MAX, FIELD_OPTION_MAX, FIELD_TYPES, type FieldDef, type FieldType } from "@/lib/custom-fields";
import {
  createCustomFieldAction,
  deleteCustomFieldAction,
  moveCustomFieldAction,
  setCustomFieldShowOnCardAction,
  updateCustomFieldAction,
} from "@/server/custom-field-actions";

// Board settings: custom fields (docs/CUSTOM_FIELDS.md). Only rendered for
// board owners and admins; the actions check that again.

const card = "bg-surface border border-line rounded-panel p-4";
const label = "text-sm text-ink-muted";

export default function CustomFieldSettings({
  boardId,
  fields,
  max,
  locale,
}: {
  boardId: string;
  fields: FieldDef[];
  max: number;
  locale: Locale;
}) {
  const [type, setType] = useState<FieldType>("text");
  const fill = (key: Parameters<typeof t>[0], vars: Record<string, string | number>) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), t(key, locale));

  return (
    <section id="custom-fields" aria-labelledby="custom-fields-title" className={`${card} space-y-3 scroll-mt-20`}>
      <h2 id="custom-fields-title" className="text-md font-semibold">
        {t("customFieldsTitle", locale)}
      </h2>
      <p className="text-sm text-ink-muted max-w-prose">{t("customFieldsHelp", locale)}</p>
      {fields.length > 0 && (
        <p className="text-sm text-ink-muted max-w-prose">
          <strong className="font-medium text-ink">{t("customFieldShowOnCard", locale)}</strong>:{" "}
          {t("customFieldShowOnCardHint", locale)}
        </p>
      )}

      {fields.length === 0 ? (
        <p className="text-ink-muted">{t("customFieldsEmpty", locale)}</p>
      ) : (
        <ul className="divide-y divide-line" aria-label={t("customFieldsTitle", locale)}>
          {fields.map((field, index) => (
            <li key={field.id} className="py-2 space-y-2" data-field-id={field.id}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{field.name}</span>
                <span className="text-xs px-2 py-0.5 rounded-control bg-ink/5 text-ink-muted">
                  {fieldTypeLabel(field.type, locale)}
                </span>
                {field.type === "dropdown" && (
                  <span className="text-xs text-ink-muted truncate max-w-[16rem]">
                    {field.options.map((o) => o.name).join(", ")}
                  </span>
                )}
                <span className="flex-1" />
                <ShowOnCardToggle field={field} locale={locale} label={fill("customFieldShowOnCardA11y", { name: field.name })} />
                <ActionForm action={moveCustomFieldAction}>
                  <input type="hidden" name="fieldId" value={field.id} />
                  <input type="hidden" name="direction" value="up" />
                  <button
                    disabled={index === 0}
                    aria-label={fill("customFieldMoveUp", { name: field.name })}
                    title={fill("customFieldMoveUp", { name: field.name })}
                    className={iconButtonClass("w-8 h-8 disabled:opacity-40")}
                  >
                    <ArrowUp size={16} aria-hidden />
                  </button>
                </ActionForm>
                <ActionForm action={moveCustomFieldAction}>
                  <input type="hidden" name="fieldId" value={field.id} />
                  <input type="hidden" name="direction" value="down" />
                  <button
                    disabled={index === fields.length - 1}
                    aria-label={fill("customFieldMoveDown", { name: field.name })}
                    title={fill("customFieldMoveDown", { name: field.name })}
                    className={iconButtonClass("w-8 h-8 disabled:opacity-40")}
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                </ActionForm>
                <ActionForm
                  action={deleteCustomFieldAction}
                  success={t("customFieldDeleted", locale)}
                  confirm={{
                    title: fill("confirmDeleteField", { name: field.name }),
                    body: t("confirmDeleteFieldBody", locale),
                    confirmLabel: t("delete", locale),
                    danger: true,
                  }}
                >
                  <input type="hidden" name="fieldId" value={field.id} />
                  <button
                    aria-label={fill("customFieldDelete", { name: field.name })}
                    className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}
                  >
                    {t("delete", locale)}
                  </button>
                </ActionForm>
              </div>
              <details className="group">
                <summary className="text-sm text-ink-muted hover:text-ink cursor-pointer w-fit">
                  {fill("customFieldEdit", { name: field.name })}
                </summary>
                <ActionForm action={updateCustomFieldAction} success={t("savedToast", locale)} className="space-y-3 pt-2">
                  <input type="hidden" name="fieldId" value={field.id} />
                  <label className="block space-y-1">
                    <span className={label}>{t("customFieldName", locale)}</span>
                    <input name="name" required maxLength={FIELD_NAME_MAX} defaultValue={field.name} />
                  </label>
                  {field.type === "dropdown" && (
                    <fieldset className="space-y-2">
                      <legend className={label}>{t("customFieldOptions", locale)}</legend>
                      <p className="text-xs text-ink-muted">{t("customFieldOptionsEditHint", locale)}</p>
                      {field.options.map((o, i) => (
                        <input
                          key={o.id}
                          name={`option:${o.id}`}
                          defaultValue={o.name}
                          maxLength={FIELD_OPTION_MAX}
                          aria-label={fill("customFieldOptionN", { n: i + 1 })}
                        />
                      ))}
                      <label className="block space-y-1">
                        <span className={label}>{t("customFieldNewOptions", locale)}</span>
                        <textarea name="newOptions" rows={2} aria-describedby={`field-${field.id}-hint`} />
                      </label>
                      <p id={`field-${field.id}-hint`} className="text-xs text-ink-muted">
                        {t("customFieldOptionsHint", locale)}
                      </p>
                    </fieldset>
                  )}
                  <button className={buttonClass("primary")}>{t("save", locale)}</button>
                </ActionForm>
              </details>
            </li>
          ))}
        </ul>
      )}

      {fields.length < max ? (
        <ActionForm
          action={createCustomFieldAction}
          resetOnSuccess
          success={t("customFieldAdded", locale)}
          className="space-y-3 pt-2 border-t border-line"
        >
          <input type="hidden" name="boardId" value={boardId} />
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className={label}>{t("customFieldName", locale)}</span>
              <input name="name" required maxLength={FIELD_NAME_MAX} />
            </label>
            <label className="block space-y-1">
              <span className={label}>{t("customFieldType", locale)}</span>
              <select name="type" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
                {FIELD_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {fieldTypeLabel(ft, locale)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {type === "dropdown" && (
            <div className="space-y-1">
              <label className="block space-y-1">
                <span className={label}>{t("customFieldOptions", locale)}</span>
                <textarea name="options" rows={3} required aria-describedby="new-field-options-hint" />
              </label>
              <p id="new-field-options-hint" className="text-xs text-ink-muted">
                {t("customFieldOptionsHint", locale)}
              </p>
            </div>
          )}
          <button className={buttonClass("primary")}>{t("customFieldAdd", locale)}</button>
        </ActionForm>
      ) : (
        <p className="text-sm text-ink-muted">{fill("customFieldsLimit", { max })}</p>
      )}
    </section>
  );
}

/**
 * "Show on card" for one field, saved as soon as it changes. Shows the new
 * state right away and goes back to the saved one if the server refuses.
 */
function ShowOnCardToggle({ field, locale, label }: { field: FieldDef; locale: Locale; label: string }) {
  const ui = useUi();
  const router = useRouter();
  const [checked, setChecked] = useSyncedState(field.showOnCard === true);
  const [pending, startTransition] = useTransition();

  function change(next: boolean) {
    if (blockedOffline(ui)) return;
    setChecked(next);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("fieldId", field.id);
      fd.set("showOnCard", String(next));
      const raw = await sendOrWarn(ui, () => setCustomFieldShowOnCardAction(fd));
      const result = raw ? ui.report(raw) : null;
      if (!result?.ok) {
        setChecked(!next);
        return;
      }
      ui.toast({ message: t("savedToast", locale) });
      router.refresh();
    });
  }

  return (
    <label className="inline-flex items-center gap-1.5 min-h-8 px-1 cursor-pointer text-sm" aria-busy={pending || undefined}>
      <input type="checkbox" checked={checked} disabled={pending} aria-label={label} onChange={(e) => change(e.target.checked)} />
      <span aria-hidden>{t("customFieldShowOnCard", locale)}</span>
    </label>
  );
}
