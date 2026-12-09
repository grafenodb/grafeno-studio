import { useCallback, useEffect, useMemo, useState } from "react";

import { type Edge, type Node, describeError, displayName, formatTime, go, labelColor } from "../api.ts";
import { useStudio } from "../context.ts";
import { Icon } from "../icons.tsx";
import { Empty } from "../ui.tsx";

const PAGE = 100;

/** The facts (edges) of the namespace: a list, and the one chosen with its two nodes. */
export function FactsView({ selected }: { selected?: string }) {
  const { client, namespace, schema, revision } = useStudio();
  const [label, setLabel] = useState<string | undefined>(undefined);
  const [facts, setFacts] = useState<Edge[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [names, setNames] = useState(new Map<string, Node>());
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (after?: string) => {
      try {
        const page = await client.namespace(namespace).listEdges({ label, after, limit: PAGE });
        setFacts((current) => (after ? [...current, ...page.items] : page.items));
        setNext(page.next);
        setError(null);
      } catch (problem) {
        setError(describeError(problem));
      }
    },
    [client, namespace, label],
  );

  useEffect(() => {
    void loadPage();
  }, [loadPage, revision]);

  // The fact chosen may be past the pages read: read it on its own.
  const [chosen, setChosen] = useState<Edge | null>(null);
  useEffect(() => {
    if (!selected) {
      setChosen(null);
      return;
    }
    const known = facts.find((fact) => fact.id === selected);
    if (known) {
      setChosen(known);
      return;
    }
    let current = true;
    client
      .namespace(namespace)
      .getEdge(selected)
      .then((edge) => current && setChosen(edge))
      .catch(() => current && setChosen(null));
    return () => {
      current = false;
    };
  }, [client, namespace, selected, facts]);

  // The names of both ends of every fact listed, in one request.
  const ends = useMemo(
    () => [...new Set([...facts, ...(chosen ? [chosen] : [])].flatMap((fact) => [fact.from, fact.to]))].sort(),
    [facts, chosen],
  );
  const endsKey = ends.join(",");
  useEffect(() => {
    if (ends.length === 0) return;
    let current = true;
    client
      .namespace(namespace)
      .readMany({ nodes: ends })
      .then((found) => {
        if (!current) return;
        const map = new Map<string, Node>();
        for (const node of found.nodes) if (node) map.set(node.id, node);
        setNames(map);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
    // `endsKey` stands for `ends`.
  }, [client, namespace, endsKey]);

  const nameOf = (id: string) => {
    const node = names.get(id);
    return node ? displayName(node) : id.slice(-8);
  };
  const total = Object.values(schema.edgeLabels).reduce((sum, count) => sum + count, 0);
  const now = Date.now() * 1000;

  if (total === 0 && facts.length === 0 && !error) {
    return (
      <div className="page">
        <Empty title={`“${namespace}” has no facts`}>Facts connect two nodes: “Ana works at Acme”. Create them in the Graph view or from a node.</Empty>
      </div>
    );
  }

  return (
    <div className="explorer">
      <section className="explorer-list">
        <div className="chips scroll">
          <button className={label === undefined ? "chip active" : "chip"} onClick={() => setLabel(undefined)}>
            All <span className="faint">{total}</span>
          </button>
          {Object.entries(schema.edgeLabels)
            .sort((a, b) => b[1] - a[1])
            .map(([name, count]) => (
              <button key={name} className={label === name ? "chip active" : "chip"} onClick={() => setLabel(label === name ? undefined : name)}>
                {name} <span className="faint">{count}</span>
              </button>
            ))}
        </div>
        {error && <div className="error">{error}</div>}
        <div className="node-list">
          {facts.length === 0 && <div className="muted small pad">No facts{label ? ` labeled ${label}` : ""}.</div>}
          {facts.map((fact) => {
            const ended = fact.valid_to !== null && fact.valid_to <= now;
            return (
              <div key={fact.id} className={fact.id === selected ? "node-row selected" : "node-row"} onClick={() => go("facts", fact.id)}>
                <Icon name="link" size={14} />
                <span className="node-row-text">
                  <span className="node-name">
                    {nameOf(fact.from)} <span className="mono accent">{fact.label}</span> {nameOf(fact.to)}
                  </span>
                  <span className="faint small">
                    {ended ? "ended · " : fact.expired_at !== null ? "retracted · " : ""}
                    <span className="mono">{fact.id.slice(-8)}</span>
                  </span>
                </span>
              </div>
            );
          })}
          {next && (
            <button className="ghost load-more" onClick={() => void loadPage(next)}>
              Load more
            </button>
          )}
        </div>
      </section>
      <section className="explorer-detail">
        {chosen ? (
          <FactDetail fact={chosen} names={names} />
        ) : (
          <Empty title="Choose a fact">Its label, properties, time and the two nodes it connects appear here; a node opens in the Explorer tab.</Empty>
        )}
      </section>
    </div>
  );
}

function FactDetail({ fact, names }: { fact: Edge; names: Map<string, Node> }) {
  const end = (role: string, id: string) => {
    const node = names.get(id);
    return (
      <li key={role}>
        <span className="muted small role">{role}</span>
        <a href={`#/explorer/${encodeURIComponent(id)}`} title="Open this node in the Explorer tab">
          {node && <span className="hex" style={{ background: labelColor(node.labels[0] ?? "") }} />} {node ? displayName(node) : id}
        </a>
        {node && <span className="faint small"> {node.labels.join(" · ")}</span>}
      </li>
    );
  };
  return (
    <div className="page">
      <h2 className="mono">{fact.label}</h2>
      <p className="faint small mono">{fact.id}</p>
      <ul className="participants">
        {end("from", fact.from)}
        {end("to", fact.to)}
      </ul>
      {Object.keys(fact.props).length > 0 && <pre className="small">{JSON.stringify(fact.props, null, 2)}</pre>}
      <dl className="muted small">
        <dt>Valid</dt>
        <dd>
          {fact.valid_from !== null ? formatTime(fact.valid_from) : "always"} → {fact.valid_to !== null ? formatTime(fact.valid_to) : "now"}
        </dd>
        <dt>Recorded</dt>
        <dd>{formatTime(fact.recorded_at)}</dd>
        {fact.expired_at !== null && (
          <>
            <dt>Retracted</dt>
            <dd>{formatTime(fact.expired_at)}</dd>
          </>
        )}
      </dl>
      <div className="row">
        <button onClick={() => go("graph", fact.from)}>
          <Icon name="graph" size={14} /> Show in the graph
        </button>
      </div>
    </div>
  );
}
