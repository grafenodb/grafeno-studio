import { useCallback, useEffect, useState } from "react";
import type { HyperEdge } from "@grafenodb/client";

import { describeError, go } from "../api.ts";
import { HyperedgeCard, useParticipantNames } from "../components/Hyperedges.tsx";
import { useStudio } from "../context.ts";
import { ENGRAM, engramStrength } from "../graph/engram.ts";
import { Icon } from "../icons.tsx";
import { Empty } from "../ui.tsx";

const PAGE = 100;

/**
 * The hyperedges of the namespace (facts relating several nodes, each in a
 * role), or only its engrams: a list, and the one chosen with its participants.
 */
export function HyperedgesView({ selected, engrams = false }: { selected?: string; engrams?: boolean }) {
  const { client, namespace, revision, supports } = useStudio();
  const [label, setLabel] = useState("");
  const [items, setItems] = useState<HyperEdge[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<HyperEdge | null>(null);
  const wanted = engrams ? ENGRAM : label.trim() || undefined;
  const view = engrams ? "engrams" : "hyperedges";

  const loadPage = useCallback(
    async (after?: string) => {
      try {
        const page = await client.namespace(namespace).listHyperedges({ label: wanted, after, limit: PAGE });
        // Engrams have a list of their own.
        const shown = engrams || wanted ? page.items : page.items.filter((item) => item.label !== ENGRAM);
        setItems((current) => (after ? [...current, ...shown] : shown));
        setNext(page.next);
        setError(null);
      } catch (problem) {
        setError(describeError(problem));
      }
    },
    [client, namespace, wanted, engrams],
  );

  useEffect(() => {
    if (supports("hyperedges")) void loadPage();
  }, [loadPage, revision, supports]);

  useEffect(() => {
    if (!selected) {
      setChosen(null);
      return;
    }
    const known = items.find((item) => item.id === selected);
    if (known) {
      setChosen(known);
      return;
    }
    let current = true;
    client
      .namespace(namespace)
      .getHyperedge(selected)
      .then((found) => current && setChosen(found))
      .catch(() => current && setChosen(null));
    return () => {
      current = false;
    };
  }, [client, namespace, selected, items]);

  const names = useParticipantNames(chosen ? [...items, chosen] : items);
  const now = Date.now();
  const sorted = engrams ? [...items].sort((a, b) => engramStrength(b, now) - engramStrength(a, now)) : items;

  if (!supports("hyperedges")) {
    return (
      <div className="page">
        <Empty title="This engine has no hyperedges">Hyperedges and engrams need an engine with `hyperedges` (0.5.0 and later).</Empty>
      </div>
    );
  }

  const nameOf = (id: string) => {
    const node = names.get(id);
    return node ? String(node.props.name ?? node.labels[0] ?? id.slice(-8)) : id.slice(-8);
  };

  return (
    <div className="explorer">
      <section className="explorer-list">
        {!engrams && (
          <div className="list-tools">
            <div className="input-icon">
              <Icon name="search" />
              <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Label, such as Meeting…" />
            </div>
          </div>
        )}
        {error && <div className="error">{error}</div>}
        <div className="node-list">
          {sorted.length === 0 && (
            <div className="muted small pad">
              {engrams ? "No engrams yet: memories used together become one (or state one with engram_create)." : "No hyperedges."}
            </div>
          )}
          {sorted.map((item) => {
            const strength = item.label === ENGRAM ? engramStrength(item, now) : null;
            const reason = typeof item.props.reason === "string" ? item.props.reason : null;
            return (
              <div key={item.id} className={item.id === selected ? "node-row selected" : "node-row"} onClick={() => go(view, item.id)}>
                <Icon name={strength !== null ? "memory" : "link"} size={14} />
                <span className="node-row-text">
                  <span className="node-name">
                    {strength !== null ? (reason ?? "engram") : item.label}
                    {strength !== null && <span className="faint small"> · strength {strength.toFixed(2)}</span>}
                  </span>
                  <span className="faint small">
                    {item.participants
                      .slice(0, 4)
                      .map((participant) => nameOf(participant.node))
                      .join(", ")}
                    {item.participants.length > 4 && ` +${item.participants.length - 4}`}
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
          <div className="page">
            {chosen.label === ENGRAM && (
              <p className="muted small">
                Memories used together. Strength now {engramStrength(chosen, now).toFixed(2)} (it halves every 90 days unused)
                {typeof chosen.props.origin === "string" && `, origin ${chosen.props.origin}`}.
              </p>
            )}
            <HyperedgeCard edge={chosen} names={names} onChanged={() => void loadPage()} />
            <div className="row">
              <button onClick={() => go("graph", `hyperedge:${chosen.id}`)}>
                <Icon name="graph" size={14} /> Show in the graph
              </button>
            </div>
          </div>
        ) : (
          <Empty title={engrams ? "Choose an engram" : "Choose a hyperedge"}>
            Its participants appear here, each in its role; a participant opens in the Explorer tab.
          </Empty>
        )}
      </section>
    </div>
  );
}
