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

// One status observer for the session, independent of the current page.
export function ImportProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const selected = useSyncExternalStore(
    subscribeOrganizationScope,
    readOrganizationScope,
    () => null,
  );
  const scope = user
    ? [user.id, user.organizationId, user.role === "SUPER_ADMIN" ? selected : null].join(":")
    : null;
  const previous = useRef(scope);
  const job = useImport({
    mode: "full",
    readScope: user?.role === "SUPER_ADMIN" ? readOrganizationScope : undefined,
  });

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
