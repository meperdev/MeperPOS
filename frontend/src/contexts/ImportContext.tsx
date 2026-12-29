"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useImport } from "@/hooks/useImport";
import { readOrganizationScope, subscribeOrganizationScope } from "@/lib/organizationScope";

const ImportContext = createContext<ReturnType<typeof useImport<"full">> | null>(null);

/**
 * Who is signed in and for which organization. `read` answers at the moment it
 * is called: a SUPER_ADMIN's switch is stored before React renders it.
 */
export function useSessionScope() {
  const { user } = useAuth();
  const selected = useSyncExternalStore(
    subscribeOrganizationScope,
    readOrganizationScope,
    () => null,
  );
  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const scopeFor = (selection: string | null) =>
    user ? [user.id, user.organizationId, isSuperAdmin ? selection : null].join(":") : null;
  const scope = scopeFor(selected);
  return {
    scope,
    read: () => (isSuperAdmin ? scopeFor(readOrganizationScope()) : scope),
  };
}

// One status observer for the session, independent of the current page.
export function ImportProvider({ children }: { children: ReactNode }) {
  const { scope, read } = useSessionScope();
  const previous = useRef(scope);
  // Disable the old observer on the first signed-out render, before reset runs.
  const job = useImport({ mode: "full", readScope: read });

  useLayoutEffect(() => {
    if (previous.current !== scope) {
      previous.current = scope;
      job.reset();
    }
  }, [job, scope]);

  return <ImportContext.Provider value={job}>{children}</ImportContext.Provider>;
}

export function useFullImport() {
  const job = useContext(ImportContext);
  if (!job) throw new Error("useFullImport must be used within ImportProvider");
  return job;
}
