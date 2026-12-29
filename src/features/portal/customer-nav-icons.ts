import { Bell, type LucideIcon } from "lucide-react";

/**
 * The customer nav's Lucide icon. The dock draws every other customer item itself (`DOCK_ICONS`), so Bell is the only
 * one; `nav-icons.ts` holds the staff's too and stays out of the customer pages. A unit test keeps this true.
 */
export const CUSTOMER_NAV_ICON = "Bell";
export const customerNavIcon = (): LucideIcon => Bell;
