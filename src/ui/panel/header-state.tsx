import type { ReactNode } from "react";

interface FactoryHeader {
  projectState: ReactNode;
  action: ReactNode;
  banner: ReactNode;
  refresh(): void;
}

const inactive: FactoryHeader = { projectState: null, action: null, banner: null, refresh() {} };

/** F11.4 supplies the confirmed state, controls and banner for this project. */
export function useFactoryHeader(_projectId: string | null): FactoryHeader {
  return inactive;
}
