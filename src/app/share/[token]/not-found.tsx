import { t } from "@/lib/i18n";
import { getLocale } from "@/lib/get-locale";
import StatusPage from "@/components/StatusPage";

// Unknown, revoked, replaced and expired share links all end here, the same
// way, so a share URL never tells whether a board exists.
export default async function ShareNotFound() {
  const locale = await getLocale();
  return (
    <main>
      <StatusPage title={t("shareViewNotFoundTitle", locale)} body={t("shareViewNotFoundBody", locale)}>
        {null}
      </StatusPage>
    </main>
  );
}
