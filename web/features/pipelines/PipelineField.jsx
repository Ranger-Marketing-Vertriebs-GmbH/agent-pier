import React from "react";
import AnchoredSelect from "../../components/AnchoredSelect.jsx";
import Segment from "../../components/Segment.jsx";
import { pipelineCopy as copy } from "../../lib/i18n/messages/pipelines.js";
import { segmentLimit } from "./ProjectFields.jsx";

/** The choice of a pipeline definition in a start, queue or schedule dialog. */
export default function PipelineField({ definitions, value, onChange, disabled }) {
  const pipelines = definitions.data?.pipelines || [];
  if (pipelines.length > segmentLimit)
    return (
      <label>
        {copy.runPipeline}
        <AnchoredSelect
          label={copy.runPipeline}
          required
          value={value}
          disabled={disabled}
          onChange={onChange}
          options={[
            { value: "", label: copy.definitions },
            ...pipelines.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </label>
    );
  return (
    <div className="run-dialog-field">
      <span>{copy.runPipeline}</span>
      {pipelines.length ? (
        <Segment
          label={copy.runPipeline}
          className="run-dialog-segment"
          required
          value={value}
          disabled={disabled}
          onChange={onChange}
          options={pipelines.map((p) => ({ value: p.id, label: p.name }))}
        />
      ) : (
        definitions.data && <p className="run-dialog-empty">{copy.noDefinitions}</p>
      )}
    </div>
  );
}
