export const PERSONAL_DASHBOARD = import.meta.env.VITE_TOKENTRACKER_PERSONAL !== "0";
export const PERSONAL_NAV_PATHS = new Set(["/", "/dashboard", "/sessions", "/limits", "/widgets", "/settings"]);
export const DASHBOARD_TOOL_PATHS = {
  pet: "/pet-settings",
  skills: "/skills",
  ipCheck: "/ip-check",
  serviceStatus: "/service-status",
};
export const PERSONAL_DASHBOARD_PATHS = new Set([...PERSONAL_NAV_PATHS, ...Object.values(DASHBOARD_TOOL_PATHS)]);

export function isProductionHost(hostname: string): boolean {
  return hostname === "www.tokentracker.cc" || hostname === "tokentracker.cc";
}

/** True when the dashboard is served from loopback, i.e. the local CLI/app is backing it. */
export function isLocalDashboardHost(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

/** Path to open the dashboard from marketing: loopback keeps `/` as dashboard; public deploy uses `/dashboard` while `/` stays landing. */
export function getDashboardEntryPath(): string {
  return isLocalDashboardHost() ? "/" : "/dashboard";
}
