// The connection to a Grafeno server, and small helpers shared by the views.

import { type About, Grafeno, GrafenoError, type Node } from "@grafenodb/client";
import { desktopFetch, isDesktop } from "./desktop.ts";

export type { AlgorithmInfo, Edge, NamespaceInfo, Node, NodeWithText, QueryResult, Trace, Transaction } from "@grafenodb/client";
export { Grafeno, GrafenoError };

export interface Connection {
  url: string;
  /** A token or API key, or a session's access token. */
  token: string;
  /** A signed-in user's refresh token and name (14.1). */
  refresh?: string;
  user?: string;
}

/** Keeps a session's new tokens wherever the connection was kept. */
function keepTokens(url: string, tokens: { access_token: string; refresh_token: string } | null): void {
  for (const storage of storages()) {
    try {
      const saved = storage.getItem(STORAGE_KEY);
      if (!saved) continue;
      const connection = JSON.parse(saved) as Connection;
      if (connection.url !== url || !connection.refresh) continue;
      if (tokens) storage.setItem(STORAGE_KEY, JSON.stringify({ ...connection, token: tokens.access_token, refresh: tokens.refresh_token }));
      else storage.removeItem(STORAGE_KEY);
    } catch {
      // Not kept: the session still works for this page.
    }
  }
}

const STORAGE_KEY = "grafeno.studio.connection";

function storages(): Storage[] {
  const found: Storage[] = [];
  for (const name of ["sessionStorage", "localStorage"] as const) {
    try {
      found.push(window[name]);
    } catch {
      // Storage can be blocked; the connection is then asked for each time.
    }
  }
  return found;
}

export function loadConnection(): Connection | null {
  for (const storage of storages()) {
    try {
      const saved = storage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved) as Connection;
    } catch {
      // Ignore unreadable or invalid saved connections.
    }
  }
  return null;
}

/** Keeps the connection for this tab, or for every visit with `remember`. */
export function saveConnection(connection: Connection, remember: boolean): void {
  const [session, local] = storages();
  try {
    session?.setItem(STORAGE_KEY, JSON.stringify(connection));
    if (remember) local?.setItem(STORAGE_KEY, JSON.stringify(connection));
    else local?.removeItem(STORAGE_KEY);
  } catch {
    // Not saved: the connection still works for this page.
  }
}

export function forgetConnection(): void {
  for (const storage of storages()) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to forget.
    }
  }
}

/** A server kept in the list of the start screen. */
export interface SavedServer {
  name: string;
  /** One address, or a cluster's members separated by commas. */
  url: string;
  /** A token or API key, if one is kept. */
  token: string;
}

const SERVERS_KEY = "grafeno.studio.servers";

/** The servers kept on this computer, most recently used first. */
export function loadServers(): SavedServer[] {
  try {
    const saved = window.localStorage.getItem(SERVERS_KEY);
    const list = saved ? (JSON.parse(saved) as SavedServer[]) : [];
    return Array.isArray(list) ? list.filter((server) => typeof server?.url === "string") : [];
  } catch {
    return [];
  }
}

/** Keeps a server (replacing one with the same address) at the top of the list. */
export function saveServer(server: SavedServer): SavedServer[] {
  const list = [server, ...loadServers().filter((other) => other.url !== server.url)].slice(0, 20);
  try {
    window.localStorage.setItem(SERVERS_KEY, JSON.stringify(list));
  } catch {
    // Not kept: the connection still works for this window.
  }
  return list;
}

export function forgetServer(url: string): SavedServer[] {
  const list = loadServers().filter((other) => other.url !== url);
  try {
    window.localStorage.setItem(SERVERS_KEY, JSON.stringify(list));
  } catch {
    // Nothing to forget.
  }
  return list;
}

/** The address of the Grafeno service installed on this computer. */
export const LOCAL_SERVICE = "http://127.0.0.1:7810";

/**
 * The installed service, if it answers on its default address: what it is
 * (`GET /v1/about`, public), or null.
 */
export async function findLocalService(): Promise<About | null> {
  try {
    return await clientFor({ url: LOCAL_SERVICE, token: "" }).about();
  } catch {
    return null;
  }
}

/** The server that served the Studio, when it was `grafeno serve`. */
export function defaultUrl(): string {
  return window.location.origin;
}

/** The members of a cluster are given as one address each, separated by commas. */
export function memberUrls(url: string): string[] {
  return url.split(",").map((member) => member.trim().replace(/\/+$/, "")).filter((member) => member !== "");
}

/**
 * While set, every request the Studio sends carries `X-Grafeno-Quiet`, so
 * its own reads stay out of the live traversal it is watching.
 */
let quietReads = false;

export function setQuietReads(quiet: boolean): void {
  quietReads = quiet;
}

/** `fetch`, with the quiet header added while the Studio watches live traversal. */
export function quietFetch(base: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (input, init) => {
    if (!quietReads) return base(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("x-grafeno-quiet", "1");
    return base(input, { ...init, headers });
  };
}

export function clientFor(connection: Connection): Grafeno {
  // In the desktop app, requests go through the app (no CORS; a database
  // file answers from the engine the app started for it).
  const members = memberUrls(connection.url);
  return new Grafeno({
    url: members.length > 1 ? members : connection.url,
    token: connection.refresh ? undefined : connection.token || undefined,
    session: connection.refresh ? { access_token: connection.token, refresh_token: connection.refresh } : undefined,
    onSession: connection.refresh ? (tokens) => keepTokens(connection.url, tokens) : undefined,
    fetch: quietFetch(isDesktop ? desktopFetch : undefined),
  });
}

/** Checks that the server answers and accepts the token. */
/**
 * Checks a server before using it: what it is and can do (`connect()`,
 * which refuses an engine speaking no API version of the client), and
 * that the credentials work.
 */
export async function probe(connection: Connection): Promise<{ version: string; about: About }> {
  const client = clientFor(connection);
  const about = await client.connect();
  await client.namespaces();
  return { version: about.version, about };
}

export function describeError(error: unknown): string {
  if (error instanceof GrafenoError) {
    if (error.status === 401 && (error.code === "session_expired" || error.message.includes("session"))) return "The session ended: sign in again.";
    if (error.status === 401) return error.message || "The server needs a valid token.";
    if (error.code === "incompatible") return `This Studio cannot work with this engine: ${error.message}.`;
    if (error.status === 0) return `Cannot reach the server: ${error.message}`;
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** A short name: the `name`, `title` or `label` property, or label and id. */
export function displayName(node: Pick<Node, "id" | "labels" | "props">): string {
  for (const key of ["name", "title", "label"]) {
    const value = node.props?.[key];
    if (typeof value === "string" && value) return value;
  }
  return `${node.labels[0] ?? "Node"} ${node.id.slice(-8)}`;
}

const PALETTE = ["#3fd0a8", "#6fd6b5", "#22a888", "#8fe3c5", "#4fbf9f", "#74dcbb", "#1f9c80", "#a7ecd2", "#5aa894", "#86c9b3"];

/** A stable color per label. */
export function labelColor(label: string): string {
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function formatTime(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return "—";
  return new Date(micros / 1000).toISOString().replace(".000Z", "Z");
}

/** Navigates within the Studio (`#/view/param`). */
export function go(view: string, param?: string): void {
  window.location.hash = param ? `#/${view}/${encodeURIComponent(param)}` : `#/${view}`;
}

export type { About };
