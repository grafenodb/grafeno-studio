import { useState } from "react";

import { describeError } from "../api.ts";
import { useStudio } from "../context.ts";
import { Icon } from "../icons.tsx";
import { formToPolicy, type PolicyForm, policyToForm } from "../storage-api.ts";
import { Modal } from "../ui.tsx";
import { PolicyEditor } from "./IndexingPolicyPanel.tsx";

/** Creates a namespace: its name, description and, on engines with policies, its indexing policy. */
export function NamespaceForm({ onClose }: { onClose: () => void }) {
  const { namespaces, createNamespace, setNamespace, toast, supports } = useStudio();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [policy, setPolicy] = useState<PolicyForm>(() => policyToForm({ mode: "default" }));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const policies = supports("indexing");
  const existing = namespaces.some((info) => info.name === name.trim());

  const save = async () => {
    const value = name.trim();
    if (!value) return;
    if (existing) {
      setProblem(`“${value}” already exists.`);
      return;
    }
    let indexing;
    if (policies && (policy.mode !== "default" || policy.rules.length > 0 || policy.exclusions.length > 0 || policy.maxPerLabel)) {
      const built = formToPolicy(policy);
      if ("error" in built) {
        setProblem(built.error);
        return;
      }
      indexing = built.policy;
    }
    setSaving(true);
    try {
      await createNamespace(value, description.trim() || undefined, indexing);
      toast(`Created namespace “${value}” and switched to it.`, "ok");
      onClose();
    } catch (error) {
      setProblem(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="New namespace"
      wide={policies}
      onClose={onClose}
      footer={
        <>
          {problem && <span className="error-text small">{problem}</span>}
          {existing && (
            <button type="button" className="link-button" onClick={() => { setNamespace(name.trim()); onClose(); }}>
              Switch to it
            </button>
          )}
          <div className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" className="primary" disabled={saving || !name.trim()} onClick={() => void save()}>
            <Icon name="check" /> Create namespace
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          Name
          <input
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
            placeholder="catalog"
            maxLength={128}
            autoFocus
          />
        </label>
        <label className="field">
          Description <span className="hint">optional</span>
          <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What it holds" />
        </label>
        {policies && (
          <div className="field">
            Indexing <span className="hint">which properties get indexes as they are written; it can be changed later in Administration</span>
            <PolicyEditor form={policy} onChange={(next) => { setPolicy(next); setProblem(null); }} />
          </div>
        )}
      </form>
    </Modal>
  );
}
