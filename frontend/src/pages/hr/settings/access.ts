import { permissionLevel, type PermissionLevel } from "@/contexts/AuthContext";
import { SETTINGS_TAB_MODULE, subtabKeysOf, SUPER_ADMIN_ONLY_TABS, TABS_OF_SUBTABS } from "./constants";

type SettingsUser = Parameters<typeof permissionLevel>[0];

/**
 * What the signed-in login may do in one Settings tab. A tab that is a role permission follows the role; a super-admin-only
 * tab (SUPER_ADMIN_ONLY_TABS) is editable for the super admin and hidden for everybody else, whatever their role says. The
 * answer for "nobody signed in yet" is hidden, so a deep link never shows such a tab before the login is known.
 */
export function settingsTabLevel(user: SettingsUser, tab: string): PermissionLevel {
  if (SUPER_ADMIN_ONLY_TABS.has(tab)) {
    return user && user.role === "hr" && user.isSuperAdmin === true ? "edit" : "hidden";
  }
  const level = permissionLevel(user, SETTINGS_TAB_MODULE[tab] ?? "settings");
  if (TABS_OF_SUBTABS.has(tab)) {
    // a tab of sub-tabs only (Bonus): hidden when every sub-tab is; a role that set the tab's own key gets that;
    // otherwise the most open level of its sub-tabs (each follows the old sub-tab it came from)
    const parts = subtabKeysOf(tab).map((k) => permissionLevel(user, k));
    if (parts.every((l) => l === "hidden")) return "hidden";
    const own = SETTINGS_TAB_MODULE[tab] ? user?.permissions?.[SETTINGS_TAB_MODULE[tab]] : undefined;
    if (own && !user?.isSuperAdmin) return own;
    return parts.includes("edit") ? "edit" : "view";
  }
  return level;
}
