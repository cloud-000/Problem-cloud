import { redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ url }) => {
    const query = url.searchParams.get("q")?.trim() || url.searchParams.get("search")?.trim();
    const target = query ? `/library?search=${encodeURIComponent(query)}` : "/library";
    redirect(302, target);
};
