import { useCallback, useEffect, useState } from "react";

import { describeError, formatTime } from "../api.ts";
import { useStudio } from "../context.ts";
import { Icon } from "../icons.tsx";
import { type Alias, aliases, dropAlias, setAlias } from "../storage-api.ts";

/** Names that stand for one namespace each, moved to another in one commit. */
export function AliasesPanel() {
  const { client, namespace, namespaces, confirm, toast, revision } = useStudio();
  const [list, setList] = useState<Alias[]>([]);
  const [name, setName] = useState("");
  const [target, setTarget] = useState(namespace);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await aliases(client));
    } catch (problem) {
      toast(describeError(problem), "error");
    }
  }, [client, toast]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  useEffect(() => setTarget(namespace), [namespace]);

  const point = async (alias: string, to: string) => {
    if (!/^[A-Za-z_][\w-]*$/.test(alias)) {
      toast("An alias is a name of letters, digits, _ and -.", "error");
      return;
    }
    setBusy(true);
    try {
      const result = await setAlias(client, alias, to);
      toast(result.previous ? `“${alias}” moved from “${result.previous}” to “${to}”.` : `“${alias}” now stands for “${to}”.`, "ok");
      setName("");
      await load();
    } catch (problem) {
      toast(describeError(problem), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (alias: Alias) => {
    if (!(await confirm({ title: `Drop the alias “${alias.name}”?`, message: `The namespace “${alias.namespace}” stays; requests through the alias stop working.`, confirm: "Drop alias", danger: true }))) return;
    try {
      await dropAlias(client, alias.name);
      await load();
    } catch (problem) {
      toast(describeError(problem), "error");
    }
  };

  return (
    <div className="panel stack">
      <h2>Aliases</h2>
      <p className="muted small" style={{ margin: 0 }}>
        An alias stands for one namespace in every route, in GQ and in the shell, and moves to another in one commit: build a new version of a namespace, then switch to it with no pause.
      </p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Alias</th><th>Namespace</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {list.length === 0 && <tr><td colSpan={4} className="muted">No aliases.</td></tr>}
            {list.map((alias) => (
              <tr key={alias.name}>
                <td className="mono">{alias.name}</td>
                <td>
                  <select value={alias.namespace} disabled={busy} onChange={(event) => void point(alias.name, event.target.value)} aria-label={`Namespace of ${alias.name}`}>
                    {[...new Set([alias.namespace, ...namespaces.map((info) => info.name)])].map((item) => <option key={item}>{item}</option>)}
                  </select>
                </td>
                <td className="muted small">{typeof alias.updated_at === "number" ? formatTime(alias.updated_at) : alias.updated_at}</td>
                <td><button className="ghost icon-button danger" title="Drop" onClick={() => void remove(alias)}><Icon name="trash" size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="row" onSubmit={(event) => { event.preventDefault(); void point(name.trim(), target); }}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="people" aria-label="Alias" />
        <span className="muted small">stands for</span>
        <select value={target} onChange={(event) => setTarget(event.target.value)} aria-label="Namespace">
          {namespaces.map((info) => <option key={info.name}>{info.name}</option>)}
        </select>
        <button className="primary" type="submit" disabled={busy || !name.trim() || !target}><Icon name="plus" /> Create alias</button>
      </form>
    </div>
  );
}
