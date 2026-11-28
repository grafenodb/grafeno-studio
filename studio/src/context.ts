import { createContext, useContext } from "react";

import type { Connection, Grafeno } from "./api.ts";
import type { IndexingPolicy, Namespace } from "./storage-api.ts";

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirm?: string;
  danger?: boolean;
}

export interface NewNodeOptions {
  labels?: string[];
  onCreated?: (id: string) => void;
}

export interface NewEdgeOptions {
  from?: { id: string; name: string };
  to?: { id: string; name: string };
  onCreated?: (id: string) => void;
}

export interface Studio {
  client: Grafeno;
  connection: Connection;
  /** Whether the engine can do this (`GET /v1/about`); views and actions it lacks are hidden. */
  supports: (capability: string) => boolean;
  namespace: string;
  setNamespace: (name: string) => void;
  /** Every namespace, empty ones included. */
  namespaces: Namespace[];
  /** Creates a namespace (with an indexing policy, on engines with policies) and switches to it; throws if it exists. */
  createNamespace: (name: string, description?: string, indexing?: IndexingPolicy) => Promise<void>;
  /** Node and edge labels of the namespace, with their counts. */
  schema: { labels: Record<string, number>; edgeLabels: Record<string, number> };
  /** Changes whenever data was written from the Studio. */
  revision: number;
  /** Call after a write: reloads namespaces and labels, and tells the views. */
  changed: () => void;
  toast: (message: string, kind?: "ok" | "error" | "info") => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  newNode: (options?: NewNodeOptions) => void;
  newEdge: (options?: NewEdgeOptions) => void;
  /** Opens the form that creates a namespace. */
  newNamespace: () => void;
}

export const StudioContext = createContext<Studio | null>(null);

export function useStudio(): Studio {
  const studio = useContext(StudioContext);
  if (!studio) throw new Error("useStudio outside the Studio");
  return studio;
}
