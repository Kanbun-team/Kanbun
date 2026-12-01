import { apiRoute, pageParams, paginate } from "@/server/api/http";
import { search } from "@/server/api/search";

export const dynamic = "force-dynamic";

export const GET = apiRoute("read", async (ctx, req) => {
  const page = pageParams(req);
  return paginate(await search(ctx, req.nextUrl.searchParams, page), page);
});
