import { createContext, useContext, useEffect, type ReactNode } from "react";
import { Platform } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../lib/AppProvider";
import { fetchAfter } from "./api";
import type { AfterContent } from "./domain";
const Context = createContext<{
  content: AfterContent | null;
  loading: boolean;
  refresh: () => Promise<unknown>;
} | null>(null);
export function AfterProvider({ children }: { children: ReactNode }) {
  const app = useApp(),
    client = useQueryClient(),
    profile = app.data?.profile_confirmation;
  const eligible =
    app.online &&
    !app.isDemo &&
    (app.data?.role === "ADMIN" ||
      (app.data?.role === "GUEST" &&
        !!profile?.guest_id &&
        !!profile.confirmed_at));
  const query = useQuery({
    queryKey: [
      "after-space",
      app.scope,
      app.data?.role,
      profile?.guest_id || null,
    ],
    queryFn: ({ signal }) => fetchAfter(signal),
    enabled: eligible,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: () =>
      Platform.OS === "web" && document.hidden ? false : 30000,
  });
  useEffect(() => {
    if (!eligible) {
      void client.cancelQueries({ queryKey: ["after-space"] });
      client.removeQueries({ queryKey: ["after-space"] });
    }
  }, [eligible, client]);
  const refetch = query.refetch;
  useEffect(() => {
    if (!eligible || Platform.OS !== "web") return;
    const visible = () => {
      if (!document.hidden) void refetch();
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [eligible, refetch]);
  const content = eligible && !query.isError ? (query.data ?? null) : null;
  return (
    <Context.Provider
      value={{
        content,
        loading: eligible && query.isPending,
        refresh: query.refetch,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useAfter() {
  const c = useContext(Context);
  if (!c) throw Error("AfterProvider required");
  return c;
}
