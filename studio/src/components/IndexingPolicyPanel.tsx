import { useEffect, useState } from "react";

import { describeError } from "../api.ts";
import { useStudio } from "../context.ts";
import { Icon } from "../icons.tsx";
import {
  type IndexKind,
  type IndexingMode,
  type PolicyForm,
  formToPolicy,
  policyToForm,
  setNamespaceIndexing,
} from "../storage-api.ts";

const MODES: { mode: IndexingMode; title: string; help: string }[] = [
  { mode: "default", title: "Server default", help: "What the server is set to for namespaces without a mode of their own (automatic unless it says otherwise)." },
  { mode: "automatic", title: "Automatic", help: "The first value of a label's property decides its index as it is written: short strings, numbers and booleans get a property index, long strings a full-text one." },
  { mode: "hybrid", title: "Hybrid", help: "Automatic, with rules and exclusions: a rule for the label's property, then an exclusion, then a rule for the property in any label, then the automatic decision." },
  { mode: "manual", title: "Manual", help: "Only what CREATE INDEX makes (and the indexes a write names)." },
];

const KINDS: { kind: IndexKind; title: string }[] = [
  { kind: "exact", title: "exact" },
  { kind: "range", title: "range" },
  { kind: "fulltext", title: "full-text" },
  { kind: "none", title: "none" },
];

/** Edits a policy as rows: its mode, rules per label and property, exclusions. */
export function PolicyEditor({ form, onChange }: { form: PolicyForm; onChange: (form: PolicyForm) => void }) {
  const { schema } = useStudio();
  const labels = Object.keys(schema.labels);
  // Rules and exclusions are hybrid's; ones a policy already has stay in sight.
  const rulesAllowed = form.mode === "hybrid" || form.rules.length > 0 || form.exclusions.length > 0;
  const setRule = (index: number, change: Partial<PolicyForm["rules"][number]>) =>
    onChange({ ...form, rules: form.rules.map((rule, at) => (at === index ? { ...rule, ...change } : rule)) });
  const setExclusion = (index: number, change: Partial<PolicyForm["exclusions"][number]>) =>
    onChange({ ...form, exclusions: form.exclusions.map((exclusion, at) => (at === index ? { ...exclusion, ...change } : exclusion)) });
  const toggleKind = (index: number, kind: IndexKind) => {
    const kinds = form.rules[index].kinds;
    const next = kinds.includes(kind) ? kinds.filter((item) => item !== kind) : kind === "none" ? ["none" as IndexKind] : [...kinds.filter((item) => item !== "none"), kind];
    setRule(index, { kinds: next });
  };
  return (
    <div className="policy-editor stack tight">
      <div className="segmented" role="radiogroup" aria-label="Indexing mode">
        {MODES.map((item) => (
          <button key={item.mode} type="button" role="radio" aria-checked={form.mode === item.mode} className={form.mode === item.mode ? "active" : ""} title={item.help} onClick={() => onChange({ ...form, mode: item.mode })}>
            {item.title}
          </button>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{MODES.find((item) => item.mode === form.mode)?.help}</p>
      <datalist id="policy-labels">{labels.map((label) => <option key={label} value={label} />)}</datalist>
      {rulesAllowed && (
        <>
          <div className="policy-rows">
            <div className="policy-head small muted">Rules <span className="hint">a property of a label (or of any label) and what it is indexed for</span></div>
            {form.rules.map((rule, index) => (
              <div className="policy-row" key={`rule-${index}`}>
                <input list="policy-labels" value={rule.label} placeholder="any label" onChange={(event) => setRule(index, { label: event.target.value })} aria-label="Label" />
                <input value={rule.property} placeholder="property" onChange={(event) => setRule(index, { property: event.target.value })} aria-label="Property" />
                <div className="chips">
                  {KINDS.map((item) => (
                    <button key={item.kind} type="button" className={rule.kinds.includes(item.kind) ? "chip active" : "chip"} onClick={() => toggleKind(index, item.kind)}>
                      {item.title}
                    </button>
                  ))}
                </div>
                <button type="button" className="ghost icon-button danger" title="Remove the rule" onClick={() => onChange({ ...form, rules: form.rules.filter((_, at) => at !== index) })}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
            <button type="button" className="ghost small-button" onClick={() => onChange({ ...form, rules: [...form.rules, { label: "", property: "", kinds: ["exact"] }] })}>
              <Icon name="plus" size={14} /> Add a rule
            </button>
          </div>
          <div className="policy-rows">
            <div className="policy-head small muted">Exclusions <span className="hint">properties never indexed automatically</span></div>
            {form.exclusions.map((exclusion, index) => (
              <div className="policy-row" key={`exclusion-${index}`}>
                <input list="policy-labels" value={exclusion.label} placeholder="every label" onChange={(event) => setExclusion(index, { label: event.target.value })} aria-label="Label" />
                <input value={exclusion.property} placeholder="property" onChange={(event) => setExclusion(index, { property: event.target.value })} aria-label="Property" />
                <span />
                <button type="button" className="ghost icon-button danger" title="Remove the exclusion" onClick={() => onChange({ ...form, exclusions: form.exclusions.filter((_, at) => at !== index) })}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
            <button type="button" className="ghost small-button" onClick={() => onChange({ ...form, exclusions: [...form.exclusions, { label: "", property: "" }] })}>
              <Icon name="plus" size={14} /> Add an exclusion
            </button>
          </div>
          <label className="field small policy-max">
            Automatic indexes per label, at most
            <input type="number" min={1} value={form.maxPerLabel} placeholder="32" onChange={(event) => onChange({ ...form, maxPerLabel: event.target.value })} />
          </label>
        </>
      )}
    </div>
  );
}

/** The current namespace's indexing policy, to read and change. */
export function IndexingPolicyPanel() {
  const { client, namespace, namespaces, changed, toast } = useStudio();
  const info = namespaces.find((item) => item.name === namespace);
  const [form, setForm] = useState<PolicyForm>(() => policyToForm(info?.indexing));
  const [busy, setBusy] = useState(false);
  const saved = JSON.stringify(info?.indexing ?? null);

  useEffect(() => {
    setForm(policyToForm(info?.indexing));
  }, [namespace, saved]);

  // A namespace without a policy can always be given one.
  const dirty = !info?.indexing || JSON.stringify(form) !== JSON.stringify(policyToForm(info.indexing));

  const save = async () => {
    const built = formToPolicy(form);
    if ("error" in built) {
      toast(built.error, "error");
      return;
    }
    setBusy(true);
    try {
      await setNamespaceIndexing(client, namespace, built.policy);
      toast(`Indexing policy of “${namespace}” saved. Properties it has not seen get indexes by it; nothing is built now.`, "ok");
      changed();
    } catch (problem) {
      toast(describeError(problem), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel stack">
      <h2>Indexing policy of “{namespace}”</h2>
      {!info ? (
        <p className="muted small" style={{ margin: 0 }}>“{namespace}” has not been created.</p>
      ) : (
        <>
          <p className="muted small" style={{ margin: 0 }}>
            {info.indexing
              ? "Which properties get indexes as they are written. Automatic indexes are ordinary ones named auto_Label_property; one dropped is not made again. Changing the policy builds nothing: only properties the namespace has not seen get indexes (a storage migration builds them for the data there)."
              : "This namespace was made by an earlier release and has no policy: it is manual until it gets one, here or by a storage migration that also builds the indexes it wants for the data there."}
          </p>
          <PolicyEditor form={form} onChange={setForm} />
          <div className="row">
            <button className="primary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? "Saving…" : "Save policy"}
            </button>
            <button className="ghost" disabled={busy || !dirty} onClick={() => setForm(policyToForm(info.indexing))}>
              Discard changes
            </button>
          </div>
        </>
      )}
    </div>
  );
}
