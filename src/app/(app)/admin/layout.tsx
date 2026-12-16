import { redirect } from "next/navigation";
import { requirePageUser } from "@/auth";
import AdminTabs from "@/components/AdminTabs";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { scimConfig } from "@/lib/scim";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/tasks");
  const locale = await getLocale();
  // Groups left from before SCIM was turned off can still be unlinked.
  const showGroups = !!scimConfig() || (await prisma.scimGroup.count()) > 0;
  return (
    <div className="space-y-6">
      <AdminTabs locale={locale} showGroups={showGroups} />
      {children}
    </div>
  );
}
