import React from "react";
import { providerCopy as copy } from "../../lib/i18n/messages/providers.js";
import ProviderModelDetails from "./ProviderModelDetails.jsx";
export default function SessionProviderConfiguration({
  configuration,
  requiresRestart,
  tool,
}) {
  if (!configuration) return null;
  return (
    <div className="session-provider-configuration">
      {/* One line above the composer; the model itself is on the model button. */}
      <details>
        <summary>{copy.modelDetails}</summary>
        <p>
          {copy.configuredModel(configuration.requestedModelId || configuration.modelId)}
        </p>
        {requiresRestart && <p>{copy.restart}</p>}
        <ProviderModelDetails model={configuration} tool={tool} />
      </details>
    </div>
  );
}
