import {
  weeklyUnsubscribeGet,
  weeklyUnsubscribePost,
} from "@/server/services/weekly-unsubscribe-route";

export const dynamic = "force-dynamic";

/** The weekly owner email's RFC 8058 one-click unsubscribe (POST) and its link fallback (GET → 303 to the page). */
export const POST = weeklyUnsubscribePost;
export const GET = weeklyUnsubscribeGet;
